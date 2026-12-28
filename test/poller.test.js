"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const { Poller, normalizeConfig, sanitizeState, summarizeBattery, retryAt, DAY, MINUTE } = require("../lib/poller");
const { Tado, AuthError } = require("node-tado-client");

const flush = () => new Promise(resolve => setImmediate(resolve));

function setup(overrides = {}) {
    const calls = [];
    const snapshots = [];
    const warnings = [];
    const saved = [];
    const logs = [];
    let now = 100 * DAY;
    let timer = null;
    const client = {
        setTokenCallback(callback) { this.callback = callback; },
        async authenticate(token) { calls.push(["auth", token]); return [undefined, Promise.resolve({})]; },
        async getMe() { calls.push(["me"]); return { email: "private@example.test", mobileDevices: [{ secret: 1 }], homes: [{ id: 1, name: "Home" }] }; },
        async getZones(id) { calls.push(["zones", id]); return [{ id: 2, name: "Kitchen", type: "HEATING" }, { id: 3, name: "Office", type: "HEATING" }]; },
        async getZoneStates(id) {
            calls.push(["states", id]);
            return { zoneStates: { "2": { setting: { power: "ON", temperature: { celsius: 21 } }, sensorDataPoints: { insideTemperature: { celsius: 19 }, humidity: { percentage: 0 } } }, "3": { activityDataPoints: { heatingPower: { percentage: 0 } }, setting: { power: "OFF" } } } };
        },
        ...overrides.client
    };
    const storage = {
        loadToken: () => "existing",
        saveToken: token => saved.push(["token", token]),
        loadBudget: () => null,
        saveBudget: data => saved.push(["budget", structuredClone(data)]),
        ...overrides.storage
    };
    const poller = new Poller({
        client, storage,
        publish: data => snapshots.push(structuredClone(data)),
        log: { warn: message => warnings.push(message), info: message => logs.push(message), debug: message => logs.push(message) },
        now: () => now,
        setTimer: (fn, delay) => { assert.equal(timer, null); timer = { fn, delay }; return timer; },
        clearTimer: id => { assert.equal(id, timer); timer = null; },
        isAuthError: error => error instanceof AuthError
    });
    return {
        poller, calls, client, snapshots, warnings, saved, logs,
        timer: () => timer,
        now: () => now,
        start: async (config = {}) => { poller.configure("one", config); await flush(); },
        tick: async () => { const current = timer; assert.ok(current); timer = null; now += current.delay; current.fn(); await flush(); },
        last: () => snapshots.at(-1)
    };
}

test("actual pinned dependency supports bulk states and rate-limit inspection", async () => {
    const tado = new Tado();
    tado.apiCall = async url => url;
    assert.equal(await tado.getZoneStates(123), "/api/v2/homes/123/zoneStates");
    assert.equal(typeof tado.getRatelimit, "function");
});

test("normalizes invalid settings, preserves paid opt-in", () => {
    assert.deepEqual(normalizeConfig({ updateInterval: NaN, dailyRequestBudget: "80", debug: 1 }),
        { updateInterval: 1800000, dailyRequestBudget: 80, showBatteryStatus: false, batteryUpdateInterval: 21600000, debug: false });
    assert.deepEqual(normalizeConfig({ updateInterval: 100, dailyRequestBudget: 50000, debug: true }),
        { updateInterval: MINUTE, dailyRequestBudget: 20000, showBatteryStatus: false, batteryUpdateInterval: 21600000, debug: true });
});

test("initial refresh uses one batch per home and exposes no account data", async () => {
    const s = setup();
    await s.start();
    assert.deepEqual(s.calls, [["auth","existing"], ["me"], ["zones",1], ["states",1]]);
    assert.equal(s.last().status, "ready");
    assert.equal(s.last().tadoHomes[0].zones[0].state.humidity, 0);
    assert.doesNotMatch(JSON.stringify(s.last()), /private@example|mobileDevices|existing|secret/);
    assert.equal(s.timer().delay, 30 * MINUTE);
    s.poller.stop();
});

test("hot-water zone ID 0 is accepted and delivered alongside heating zones", async () => {
    const s = setup({ client: {
        getZones: async () => [
            { id: 0, name: "Hot Water", type: "HOT_WATER" },
            { id: 1, name: "Living room", type: "HEATING" }
        ],
        getZoneStates: async () => ({ zoneStates: {
            "0": { setting: { power: "ON", temperature: { celsius: 55 } } },
            "1": { sensorDataPoints: { insideTemperature: { celsius: 20 } } }
        } })
    } });
    await s.start();
    assert.equal(s.last().status, "ready");
    assert.equal(s.last().tadoHomes[0].zones[0].id, 0);
    assert.equal(s.last().tadoHomes[0].zones[0].state.targetTemperature, 55);
    assert.equal(s.last().tadoHomes[0].zones[1].state.currentTemperature, 20);
    s.poller.stop();
});

test("negative zone IDs are rejected with safe validation diagnostics", async () => {
    const s = setup({ client: {
        getZones: async () => [{ id: -1, name: "private-name", type: "HEATING" }]
    } });
    await s.start();
    assert.equal(s.last().status, "error");
    assert.match(s.warnings.join(" "), /Invalid zone metadata/);
    assert.doesNotMatch(s.warnings.join(" "), /private-name/);
    s.poller.stop();
});

test("later polls reuse metadata and cache; daily metadata refresh", async () => {
    const s = setup();
    await s.start();
    for (let i = 0; i < 48; i++) await s.tick();
    assert.equal(s.calls.filter(c => c[0] === "me").length, 2);
    assert.equal(s.calls.filter(c => c[0] === "zones").length, 2);
    assert.equal(s.calls.filter(c => c[0] === "states").length, 49);
    assert.equal(s.calls.length - 1, 53);
    s.poller.stop();
});

test("multiple CONFIG messages share cache, schedule, and strictest budget", async () => {
    const s = setup();
    await s.start();
    const before = s.last().lastUpdate;
    const timer = s.timer();
    s.poller.configure("two", { dailyRequestBudget: 50, updateInterval: 60000 });
    s.poller.configure("two", { dailyRequestBudget: 50, updateInterval: 60000 });
    assert.equal(s.last().lastUpdate, before);
    assert.equal(s.calls.length, 4);
    assert.equal(s.timer(), timer);
    assert.equal(s.poller.budget, 50);
    s.poller.stop();
    assert.equal(s.timer(), null);
});

test("initial fetch immediately follows delayed device authorization", async () => {
    let finish;
    const future = new Promise(resolve => { finish = resolve; });
    const s = setup({ client: { authenticate: async () => [{ verification_uri_complete: "https://example.test/one-time" }, future] } });
    await s.start();
    assert.equal(s.last().status, "auth");
    assert.equal(s.calls.length, 0);
    assert.doesNotMatch(JSON.stringify(s.last()), /one-time/);
    assert.ok(s.logs[0].includes("one-time"));
    finish();
    await flush();
    assert.equal(s.last().status, "ready");
    assert.equal(s.calls.length, 3);
    s.poller.stop();
});

test("refresh-token callback persists only the rotated refresh token", async () => {
    const s = setup();
    s.client.callback({ refresh_token: "new", access_token: "private" });
    assert.deepEqual(s.saved, [["token", "new"]]);
    assert.equal(s.poller.refreshToken, "new");
    s.poller.stop();
});

test("network failure keeps original data and schedules retry", async () => {
    const s = setup();
    await s.start();
    const before = s.last();
    s.client.getZoneStates = async () => { throw new Error("secret data"); };
    await s.tick();
    assert.equal(s.last().status, "error");
    assert.deepEqual(s.last().tadoHomes, before.tadoHomes);
    assert.equal(s.last().lastUpdate, before.lastUpdate);
    assert.equal(s.timer().delay, 5 * MINUTE);
    assert.doesNotMatch(s.warnings.join(" "), /secret data/);
    s.poller.stop();
});

test("missing zone remains visible as unavailable", async () => {
    const s = setup({ client: { getZoneStates: async () => ({ zoneStates: { "2": {} } }) } });
    await s.start();
    assert.equal(s.last().status, "partial");
    assert.equal(s.last().tadoHomes[0].zones[1].state, null);
    s.poller.stop();
});

test("malformed bulk response does not replace last successful snapshot", async () => {
    const s = setup();
    await s.start();
    const before = s.last().lastUpdate;
    s.client.getZoneStates = async () => null;
    await s.tick();
    assert.equal(s.last().status, "error");
    assert.equal(s.last().lastUpdate, before);
    assert.match(s.warnings.join(" "), /Invalid zoneStates response/);
    s.poller.stop();
});

test("HTTP 429 stops polling until reset header and persists pause", async () => {
    const s = setup({ client: { getZoneStates: async () => { throw { response: { status: 429, headers: { ratelimit: '"perday";r=0;t=123' } } }; } } });
    await s.start();
    assert.equal(s.last().status, "rateLimit");
    assert.equal(s.timer().delay, 124000);
    assert.equal(s.saved.at(-1)[1].blockedUntil, s.now() + 124000);
    s.poller.stop();
});

test("real zero-remaining quota prevents another API request", async () => {
    const s = setup({ client: { getRatelimit: () => ({ policy: { quota: 100, window: 86400 }, current: { remaining: 0, resetsIn: 123 } }) } });
    await s.start();
    assert.deepEqual(s.calls, [["auth","existing"], ["me"]]);
    assert.equal(s.last().status, "rateLimit");
    assert.equal(s.timer().delay, 124000);
    s.poller.stop();
});

test("missing rate-limit headers do not falsely signal quota exhaustion", async () => {
    const s = setup({ client: { getRatelimit: () => ({ policy: { quota: 0, window: 0 }, current: { remaining: 0 } }) } });
    await s.start();
    assert.equal(s.last().status, "ready");
    s.poller.stop();
});

test("persisted local request budget prevents requests after restart", async () => {
    const now = 100 * DAY;
    const s = setup({ storage: { loadBudget: () => ({ requests: Array.from({ length: 10 }, (_, i) => now - i * MINUTE) }) } });
    await s.start({ dailyRequestBudget: 10 });
    assert.equal(s.last().status, "rateLimit");
    assert.equal(s.calls.length, 0);
    assert.ok(s.timer().delay > 23 * 60 * MINUTE);
    s.poller.stop();
});

test("auth errors trigger reauthentication without clearing displayed data", async () => {
    const s = setup();
    await s.start();
    const before = s.last().lastUpdate;
    const original = s.client.getZoneStates;
    s.client.getZoneStates = async () => { throw new AuthError("bad refresh token"); };
    await s.tick();
    assert.equal(s.last().status, "authError");
    assert.equal(s.last().lastUpdate, before);
    s.client.getZoneStates = original;
    await s.tick();
    assert.equal(s.last().status, "ready");
    assert.equal(s.calls.filter(call => call[0] === "auth").length, 2);
    s.poller.stop();
});

test("stop during an in-flight authentication does not start API polling", async () => {
    let finish;
    const future = new Promise(resolve => { finish = resolve; });
    const s = setup({ client: { authenticate: async () => [undefined, future] } });
    await s.start();
    s.poller.stop();
    finish();
    await flush();
    assert.equal(s.calls.length, 0);
    assert.equal(s.timer(), null);
});

test("state normalization handles zero, unavailable sensors, open-window object, and offline links", () => {
    assert.equal(sanitizeState(null), null);
    const state = sanitizeState({ setting: { power: "OFF" }, activityDataPoints: { heatingPower: { percentage: 0 } },
        sensorDataPoints: { humidity: { percentage: 0 }, insideTemperature: { celsius: null } },
        openWindowDetected: { detectedTime: "date" }, link: { state: "OFFLINE" } });
    assert.deepEqual(state, { currentTemperature: null, targetTemperature: null, humidity: 0, heatingPower: 0, power: "OFF", windowOpen: true, online: false });
});

test("retry fallback and HTTP-date Retry-After supported", () => {
    const now = Date.UTC(2026, 0, 1);
    assert.equal(retryAt({ response: { headers: {} } }, now), now + DAY);
    assert.equal(retryAt({ response: { headers: { "retry-after": new Date(now + 120000).toUTCString() } } }, now), now + 121000);
});

test("battery summaries prioritize low and do not invent percentages or leak device IDs", () => {
    const devices = [
        { deviceType: "VA02", batteryState: "NORMAL", serialNo: "private-serial" },
        { deviceType: "RU01", batteryState: "LOW", connectionState: { value: false } },
        { deviceType: "SU02", batteryState: "NORMAL", connectionState: { value: false } },
        { deviceType: "VA02" },
        { deviceType: "BU01" },
        { batteryState: "UNKNOWN" },
        { batteryState: null },
        null
    ];
    const summary = summarizeBattery(devices, 123);
    assert.deepEqual(summary, { normal: 1, low: 1, unknown: 4, updatedAt: 123 });
    assert.doesNotMatch(JSON.stringify(summary), /serial|private|percentage/);
    assert.equal(summarizeBattery([{ deviceType: "BU01" }], 123), null);
    assert.equal(summarizeBattery(undefined, 123), null);
});

test("battery status is read from existing zone metadata without separate device requests", async () => {
    const s = setup();
    let zoneReads = 0;
    s.client.getZones = async () => {
        zoneReads++;
        return [
            { id: 2, name: "Kitchen", type: "HEATING", devices: [{ batteryState: "LOW", serialNo: "secret-id" }] },
            { id: 3, name: "Office", type: "HEATING", devices: [{ batteryState: "NORMAL" }] }
        ];
    };
    await s.start();
    assert.equal(s.last().status, "ready");
    assert.equal(s.last().tadoHomes[0].zones[0].battery.low, 1);
    assert.doesNotMatch(JSON.stringify(s.last()), /secret-id/);
    assert.equal(s.poller.metadataInterval, DAY);
    await s.tick();
    assert.equal(zoneReads, 1);
    assert.equal(s.saved.filter(e => e[0] === "budget").length, 4);
    s.poller.stop();
});

test("enabling battery display refreshes battery metadata after six hours", async () => {
    const s = setup();
    let zoneReads = 0;
    let batteryState = "NORMAL";
    s.client.getZones = async () => {
        zoneReads++;
        return [
            { id: 2, name: "Kitchen", type: "HEATING", devices: [{ batteryState }] },
            { id: 3, name: "Office", type: "HEATING" }
        ];
    };
    await s.start({ showBatteryStatus: true });
    const first = s.last().tadoHomes[0].zones[0].battery;
    assert.equal(first.normal, 1);
    batteryState = "LOW";
    for (let i = 0; i < 11; i++) await s.tick();
    assert.equal(zoneReads, 1);
    assert.deepEqual(s.last().tadoHomes[0].zones[0].battery, first);
    await s.tick();
    assert.equal(zoneReads, 2);
    assert.equal(s.last().tadoHomes[0].zones[0].battery.low, 1);
    assert.equal(s.last().tadoHomes[0].zones[0].battery.updatedAt, s.now());
    assert.equal(s.calls.filter(c => c[0] === "me").length, 2);
    assert.equal(s.calls.filter(c => c[0] === "states").length, 13);
    s.poller.stop();
});

test("battery refresh interval is bounded, shared and reserved in daily budget", async () => {
    assert.equal(normalizeConfig({ batteryUpdateInterval: 1 }).batteryUpdateInterval, 60 * MINUTE);
    assert.equal(normalizeConfig({ batteryUpdateInterval: 2 * DAY }).batteryUpdateInterval, DAY);
    const s = setup();
    await s.start({ showBatteryStatus: true, batteryUpdateInterval: DAY });
    assert.equal(s.poller.metadataInterval, DAY);
    s.poller.configure("two", { showBatteryStatus: true, batteryUpdateInterval: 60 * MINUTE });
    assert.equal(s.poller.metadataInterval, 60 * MINUTE);
    assert.equal(s.poller.interval, 45 * MINUTE);
    s.poller.stop();
});

test("battery metadata is exclusive to heating zones, not hot water or other zones", async () => {
    const devices = [{ batteryState: "LOW", deviceType: "RU01" }];
    const s = setup({ client: {
        getZones: async () => [
            { id: 0, name: "Hot Water", type: "HOT_WATER", devices },
            { id: 1, name: "Living room", type: "HEATING", devices },
            { id: 2, name: "Other", type: "OTHER", devices }
        ],
        getZoneStates: async () => ({ zoneStates: {
            "0": { setting: { power: "ON", temperature: { celsius: 55 } } },
            "1": { sensorDataPoints: { insideTemperature: { celsius: 20 } } },
            "2": {}
        } })
    } });
    await s.start({ showBatteryStatus: true });
    assert.equal(s.last().status, "ready");
    const zones = s.last().tadoHomes[0].zones;
    assert.equal(zones[0].battery, null);
    assert.equal(zones[0].state.targetTemperature, 55);
    assert.equal(zones[1].battery.low, 1);
    assert.equal(zones[2].battery, null);
    assert.equal(s.saved.filter(e => e[0] === "budget").length, 3);
    s.poller.stop();
});
