"use strict";

const DAY = 24 * 60 * 60 * 1000;
const MINUTE = 60000;
const DEFAULT_INTERVAL = 30 * MINUTE;
const DEFAULT_BUDGET = 80;
const HOUR = 60 * MINUTE;
const DEFAULT_BATTERY_INTERVAL = 6 * HOUR;
const MAX_BUDGET = 20000;

function boundedNumber(value, fallback, min, max) {
    return typeof value === "number" && Number.isFinite(value)
        ? Math.max(min, Math.min(max, Math.floor(value))) : fallback;
}

function normalizeConfig(config = {}) {
    return {
        updateInterval: boundedNumber(config?.updateInterval, DEFAULT_INTERVAL, MINUTE, DAY),
        dailyRequestBudget: boundedNumber(config?.dailyRequestBudget, DEFAULT_BUDGET, 10, MAX_BUDGET),
        showBatteryStatus: config?.showBatteryStatus === true,
        batteryUpdateInterval: boundedNumber(config?.batteryUpdateInterval, DEFAULT_BATTERY_INTERVAL, HOUR, DAY),
        debug: config?.debug === true
    };
}

const object = value => value !== null && typeof value === "object" && !Array.isArray(value);
// Tado may assign ID 0 to the hot-water zone; home IDs remain positive.
const validHomeId = id => Number.isSafeInteger(id) && id > 0;
const validZoneId = id => Number.isSafeInteger(id) && id >= 0;
const finite = value => typeof value === "number" && Number.isFinite(value) ? value : null;

function isWindowOpen(value) {
    if (value === true) return true;
    if (Array.isArray(value)) return value.length > 0;
    return object(value) && Object.keys(value).length > 0;
}

// getZones already contains the devices and their categorical batteryState.
function summarizeBattery(devices, updatedAt) {
    if (!Array.isArray(devices)) return null;
    const counts = { normal: 0, low: 0, unknown: 0, updatedAt };
    for (const device of devices) {
        if (!object(device)) continue;
        // A missing value does not mean a battery is healthy. For known battery-powered
        // device families, retain a useful unknown state even when batteryState is absent.
        const batteryFamily = typeof device.deviceType === "string" && /^(VA|RU|SU)\d+/i.test(device.deviceType);
        if (!Object.hasOwn(device, "batteryState") && !batteryFamily) continue;
        const state = typeof device.batteryState === "string" ? device.batteryState.trim().toUpperCase() : "";
        if (state === "LOW") counts.low++;
        else if (state === "NORMAL" && device.connectionState?.value !== false) counts.normal++;
        else counts.unknown++;
    }
    return counts.normal + counts.low + counts.unknown > 0 ? counts : null;
}

// Only data required for the display goes to the MagicMirror browser.
function sanitizeState(state) {
    if (!object(state)) return null;
    return {
        currentTemperature: finite(state.sensorDataPoints?.insideTemperature?.celsius),
        targetTemperature: finite(state.setting?.temperature?.celsius),
        humidity: finite(state.sensorDataPoints?.humidity?.percentage),
        heatingPower: finite(state.activityDataPoints?.heatingPower?.percentage),
        power: typeof state.setting?.power === "string" ? state.setting.power : null,
        windowOpen: isWindowOpen(state.openWindow) || isWindowOpen(state.openWindowDetected),
        online: typeof state.link?.state === "string" ? state.link.state === "ONLINE" : null
    };
}

// Only our own fixed validation messages may appear in server diagnostics.
class ResponseError extends Error {}

class QuotaError extends Error {
    constructor(until) {
        super("Tado request budget reached");
        this.until = until;
    }
}

function retryAt(error, now) {
    const headers = error?.response?.headers || {};
    const header = name => headers.get?.(name) ?? headers[name];
    const limit = String(header("ratelimit") || "");
    const reset = /(?:^|;)\s*t=(\d+)/i.exec(limit);
    const retry = header("retry-after");
    const seconds = Number(retry);
    const candidates = [];
    if (reset) candidates.push(now + Number(reset[1]) * 1000);
    if (retry != null && Number.isFinite(seconds) && seconds >= 0) candidates.push(now + seconds * 1000);
    else if (retry != null && Number.isFinite(Date.parse(retry))) candidates.push(Date.parse(retry));
    return candidates.length ? Math.max(now + MINUTE, ...candidates) + 1000 : now + DAY;
}

class Poller {
    constructor({ client, storage, publish, log, now = Date.now, setTimer = setTimeout, clearTimer = clearTimeout,
        isAuthError = () => false }) {
        Object.assign(this, { client, storage, publish, log, now, setTimer, clearTimer, isAuthError });
        this.configs = new Map();
        this.active = true;
        this.running = false;
        this.authenticated = false;
        this.timer = null;
        this.homes = null;
        this.metadataAt = 0;
        this.data = null;
        this.status = "loading";
        this.failures = 0;
        this.storageWarning = false;
        this.refreshToken = storage.loadToken();
        const budget = storage.loadBudget();
        this.requests = Array.isArray(budget?.requests) ? budget.requests.filter(Number.isFinite) : [];
        this.blockedUntil = Number.isFinite(budget?.blockedUntil) ? budget.blockedUntil : 0;
        this.client.setTokenCallback(token => {
            if (typeof token?.refresh_token !== "string" || !token.refresh_token) return;
            this.refreshToken = token.refresh_token;
            try { this.storage.saveToken(this.refreshToken); }
            catch { this.warnStorage(); }
        });
    }

    warnStorage() {
        if (!this.storageWarning) {
            this.storageWarning = true;
            this.log.warn("Private state could not be saved; check file permissions. Request budget is in memory only until storage works.");
        }
    }

    configure(identifier, config) {
        if (!this.active) return;
        this.configs.set(identifier, normalizeConfig(config));
        this.emit();
        // One scheduler for all MagicMirror instances. Repeated CONFIG never forces a fetch.
        if (!this.running && this.timer === null) void this.run();
    }

    get budget() {
        return Math.min(...Array.from(this.configs.values(), config => config.dailyRequestBudget));
    }

    get metadataInterval() {
        const requested = [...this.configs.values()].filter(config => config.showBatteryStatus)
            .map(config => config.batteryUpdateInterval);
        return Math.min(DAY, ...requested);
    }

    get interval() {
        const requested = Math.min(...Array.from(this.configs.values(), config => config.updateInterval));
        const count = this.homes?.length || 1;
        const metadataRequests = Math.ceil(DAY / this.metadataInterval) * (1 + count);
        const available = Math.max(1, this.budget - metadataRequests);
        return Math.min(DAY, Math.max(requested, Math.ceil(DAY * count / available)));
    }

    debug(message) {
        if ([...this.configs.values()].some(config => config.debug)) this.log.debug(message);
    }

    emit() {
        if (!this.active) return;
        this.publish({ tadoHomes: this.data?.tadoHomes ?? null, lastUpdate: this.data?.lastUpdate ?? null, status: this.status });
    }

    prune() {
        const now = this.now();
        this.requests = this.requests.filter(timestamp => timestamp > now - DAY && timestamp <= now).sort((a, b) => a - b);
    }

    persistBudget() {
        try { this.storage.saveBudget({ requests: this.requests, blockedUntil: this.blockedUntil }); }
        catch { this.warnStorage(); }
    }

    checkBudget() {
        this.prune();
        const now = this.now();
        if (this.blockedUntil > now) throw new QuotaError(this.blockedUntil);
        if (this.requests.length >= this.budget) {
            throw new QuotaError(this.requests[this.requests.length - this.budget] + DAY + 1000);
        }
    }

    async request(call) {
        if (!this.active) throw new Error("Stopped");
        this.checkBudget();
        this.requests.push(this.now());
        this.persistBudget();
        try {
            const result = await call();
            const info = this.client.getRatelimit?.();
            const remaining = info?.current?.remaining;
            const reset = info?.current?.resetsIn;
            // v1.1.1 reports zero when headers are missing. Require evidence of a real quota.
            if (remaining === 0 && (info?.policy?.quota > 0 || info?.policy?.window > 0 || Number.isFinite(reset))) {
                this.blockedUntil = this.now() + (Number.isFinite(reset) && reset >= 0 ? Math.max(MINUTE, reset * 1000) + 1000 : DAY);
                this.persistBudget();
            }
            return result;
        } catch (error) {
            if (error?.response?.status === 429) {
                this.blockedUntil = retryAt(error, this.now());
                this.persistBudget();
                throw new QuotaError(this.blockedUntil);
            }
            throw error;
        }
    }

    async authenticate() {
        const [verify, futureToken] = await this.client.authenticate(this.refreshToken || undefined);
        if (verify) {
            this.status = "auth";
            this.emit();
            // The one-time device URL belongs in server logs only.
            if (this.active) this.log.info("Device authentication required. Open: " + verify.verification_uri_complete);
        }
        await futureToken;
        this.authenticated = true;
        this.debug("Successfully authenticated");
    }

    async refreshMetadata() {
        const me = await this.request(() => this.client.getMe());
        if (!Array.isArray(me?.homes)) throw new ResponseError("Invalid home response");
        const homes = [];
        for (const home of me.homes) {
            if (!validHomeId(home?.id) || typeof home.name !== "string") throw new ResponseError("Invalid home metadata");
            const zones = await this.request(() => this.client.getZones(home.id));
            if (!Array.isArray(zones)) throw new ResponseError("Invalid zones response");
            const updatedAt = this.now();
            homes.push({
                id: home.id, name: home.name,
                zones: zones.map(zone => {
                    if (!validZoneId(zone?.id) || typeof zone.name !== "string") throw new ResponseError("Invalid zone metadata");
                    return { id: zone.id, name: zone.name, type: typeof zone.type === "string" ? zone.type : "",
                        // Hot-water settings may share devices with heating zones.
                        battery: zone.type === "HEATING" ? summarizeBattery(zone.devices, updatedAt) : null };
                })
            });
        }
        this.homes = homes;
        this.metadataAt = this.now();
    }

    async fetch() {
        if (!this.homes || this.now() - this.metadataAt >= this.metadataInterval) await this.refreshMetadata();
        const homes = [];
        let incomplete = false;
        for (const home of this.homes) {
            if (!home.zones.length) {
                homes.push({ id: home.id, name: home.name, zones: [] });
                continue;
            }
            const result = await this.request(() => this.client.getZoneStates(home.id));
            if (!object(result?.zoneStates)) throw new ResponseError("Invalid zoneStates response");
            const states = result.zoneStates;
            homes.push({
                id: home.id, name: home.name,
                zones: home.zones.map(zone => {
                    const state = sanitizeState(states[String(zone.id)]);
                    if (!state) incomplete = true;
                    return { ...zone, state };
                })
            });
            // New/removed zones trigger metadata refresh on the next regular poll.
            if (home.zones.some(zone => !Object.hasOwn(states, String(zone.id))) ||
                Object.keys(states).some(id => !home.zones.some(zone => String(zone.id) === id))) {
                // Refresh sooner, but at most once per hour in case a zone is temporarily absent.
                if (this.now() - this.metadataAt >= 60 * MINUTE) this.metadataAt = this.now() - DAY;
            }
        }
        this.data = { tadoHomes: homes, lastUpdate: this.now() };
        this.status = incomplete ? "partial" : "ready";
    }

    async run() {
        if (!this.active || this.running || !this.configs.size) return;
        this.running = true;
        let delay;
        try {
            this.checkBudget();
            if (!this.authenticated) await this.authenticate();
            if (!this.active) return;
            await this.fetch();
            this.failures = 0;
            this.debug("Tado data updated");
        } catch (error) {
            if (!this.active) return;
            if (error instanceof QuotaError) {
                this.status = "rateLimit";
                delay = Math.max(MINUTE, error.until - this.now());
                this.log.warn("Tado API budget reached; polling paused.");
            } else {
                this.failures++;
                if (this.isAuthError(error) || error?.response?.status === 401) {
                    this.authenticated = false;
                    this.status = "authError";
                } else {
                    this.status = this.authenticated ? "error" : "authError";
                }
                // Do not log request objects or arbitrary upstream messages: they may contain credentials.
                const code = error?.response?.status;
                const detail = error instanceof ResponseError ? " (" + error.message + ")" :
                    Number.isInteger(code) ? " (HTTP " + code + ")" : "";
                this.log.warn("Tado update failed" + detail + "; retry scheduled.");
                delay = Math.min(60 * MINUTE, Math.pow(2, Math.min(7, this.failures - 1)) * 5 * MINUTE);
            }
        } finally {
            this.running = false;
            if (this.active) {
                this.emit();
                this.schedule(delay ?? this.interval);
            }
        }
    }

    schedule(delay) {
        if (!this.active || this.timer !== null) return;
        this.timer = this.setTimer(() => {
            this.timer = null;
            void this.run();
        }, Math.min(2147483647, Math.max(MINUTE, delay)));
    }

    stop() {
        this.active = false;
        if (this.timer !== null) this.clearTimer(this.timer);
        this.timer = null;
    }
}

module.exports = { Poller, normalizeConfig, sanitizeState, summarizeBattery, retryAt, DAY, MINUTE };
