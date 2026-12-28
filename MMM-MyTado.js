/* global Module, document */
Module.register("MMM-MyTado", {
    defaults: {
        updateInterval: 1800000,
        dailyRequestBudget: 80,
        showZones: [],
        showHomeName: true,
        showColumnHeaders: true,
        useColors: true,
        showLastUpdate: true,
        showBatteryStatus: false,
        showLowBatteryOnly: true,
        batteryUpdateInterval: 21600000,
        debug: false,
        zoneColumnName: "ZONE",
        tempColumnName: "TEMP (°C)",
        humidityColumnName: "",
        statusColumnName: "STATUS",
        lastUpdateName: "Last update"
    },

    getStyles() {
        return ["MMM-MyTado.css"];
    },

    start() {
        this.tadoData = null;
        this.status = "loading";
        this.sendSocketNotification("CONFIG", {
            identifier: this.identifier,
            config: {
                updateInterval: this.config.updateInterval,
                dailyRequestBudget: this.config.dailyRequestBudget,
                showBatteryStatus: this.config.showBatteryStatus,
                batteryUpdateInterval: this.config.batteryUpdateInterval,
                debug: this.config.debug
            }
        });
    },

    socketNotificationReceived(notification, payload) {
        if (notification !== "NEW_DATA" || !payload || typeof payload !== "object") return;
        this.status = typeof payload.status === "string" ? payload.status : "error";
        if (Array.isArray(payload.tadoHomes)) this.tadoData = payload;
        this.updateDom();
    },

    element(tag, className, content) {
        const node = document.createElement(tag);
        if (className) node.className = className;
        if (content !== undefined && content !== null) node.textContent = String(content);
        return node;
    },

    temperature(value) {
        return typeof value === "number" && Number.isFinite(value) ? value.toFixed(1) + "°" : "-";
    },

    isHotWater(zone) {
        return /hotwater/i.test(String(zone.type || "").replace(/[_\s-]/g, "")) ||
            /warm water/i.test(String(zone.name || ""));
    },

    temperatureColor(value) {
        if (!this.config.useColors || typeof value !== "number" || !Number.isFinite(value)) return "";
        return value < 18 ? "temp-cold" : value <= 22 ? "temp-ok" : "temp-hot";
    },

    statusIcon(parent, icon, title) {
        const span = this.element("span", "status-icon", icon);
        span.title = title;
        span.setAttribute("aria-label", title);
        parent.appendChild(span);
    },

    renderBatteryIndicator(zone) {
        const battery = zone.battery;
        const count = key => Number.isSafeInteger(battery?.[key]) && battery[key] > 0 ? battery[key] : 0;
        const low = count("low");
        const normal = count("normal");
        const unknown = count("unknown");
        if (this.config.showLowBatteryOnly === true && !low) return null;
        // A device without battery information does not occupy space in STATUS.
        if (!low && !normal && !unknown) return null;

        // If the zone is currently unavailable, don't show a previously reported
        // healthy battery as if it were current. Preserve any last reported low warning.
        const unavailable = !zone.state || zone.state.online === false;
        const state = low ? "low" : (unknown || unavailable) ? "unknown" : "normal";
        const icon = state === "low" ? "🪫" : state === "normal" ? "🔋" : "?";
        const countText = low > 1 ? " " + low : "";
        const label = "Last reported batteries: " + normal + " normal, " + low + " low, " + unknown + " unknown";
        const time = typeof battery.updatedAt === "number" ? new Date(battery.updatedAt) : null;
        const details = label + (unavailable ? "; zone unavailable" : "") +
            (time && Number.isFinite(time.getTime()) ? "; checked " + time.toLocaleString() : "");
        const indicator = this.element("span", "status-icon tado-battery-" + state, icon + countText);
        indicator.title = details;
        indicator.setAttribute("aria-label", details);
        return indicator;
    },

    renderZone(zone) {
        const row = this.element("tr");
        const hotWater = this.isHotWater(zone);
        const state = zone.state;
        const unavailable = !state || state.online === false;
        const current = unavailable ? null : state.currentTemperature;
        const target = unavailable ? null : state.targetTemperature;
        const power = unavailable ? null : state.power;
        const heating = unavailable ? null : state.heatingPower;
        const humidity = unavailable ? null : state.humidity;
        const tempText = hotWater
            ? (power === "OFF" ? "OFF" : this.temperature(target))
            : (current == null && target == null && power !== "OFF" ? "-" :
                this.temperature(current) + " / " + (power === "OFF" ? "OFF" : this.temperature(target)));

        row.appendChild(this.element("td", "tado-zone", zone.name));
        row.appendChild(this.element("td", "tado-temp " + this.temperatureColor(hotWater ? null : current), tempText));
        row.appendChild(this.element("td", "tado-humidity", hotWater ? "" :
            (typeof humidity === "number" && Number.isFinite(humidity) ? "💦 " + humidity.toFixed(0) + "%" : "-")));

        const compactBattery = this.config.showBatteryStatus === true;

        const statusCell = this.element("td", "tado-status");
        const icons = this.element("div", "tado-status-icons" + (compactBattery ? " tado-status-icons-compact" : ""));
        const activityIcons = this.element("div", "tado-activity-icons");
        if (unavailable) this.statusIcon(activityIcons, "⚠️", "Zone unavailable");
        else {
            if (heating > 0) this.statusIcon(activityIcons, "🔥", "Heating");
            else if (!hotWater && power === "OFF" && heating === 0) this.statusIcon(activityIcons, "❄️", "Frost protection / heating off");
            if (state.windowOpen) this.statusIcon(activityIcons, "🪟", "Open window");
            if (hotWater) this.statusIcon(activityIcons, "🩸", "Hot water");
        }
        icons.appendChild(activityIcons);
        if (compactBattery) {
            // Reserve the right-hand slot even when a zone has no battery indicator.
            const batteryIcons = this.element("div", "tado-battery-icons");
            if (!hotWater && zone.type === "HEATING") {
                const batteryIcon = this.renderBatteryIndicator(zone);
                if (batteryIcon) batteryIcons.appendChild(batteryIcon);
            }
            icons.appendChild(batteryIcons);
        }
        statusCell.appendChild(icons);
        row.appendChild(statusCell);
        return row;
    },

    renderHome(home, zones) {
        const container = this.element("div", "tado-home-block");
        if (this.config.showHomeName) {
            container.appendChild(this.element("div", "tado-home", "🏠 " + home.name));
        }
        const table = this.element("table", "tado-table");
        if (this.config.showColumnHeaders) {
            const thead = this.element("thead");
            const headers = this.element("tr");
            const columns = [
                [this.config.zoneColumnName, "tado-zone"],
                [this.config.tempColumnName, "tado-temp"],
                [this.config.humidityColumnName, "tado-humidity"],
                [this.config.statusColumnName, "tado-status"]
            ];
            for (const [label, className] of columns) {
                const header = this.element("th", className, label ?? "");
                header.setAttribute("scope", "col");
                headers.appendChild(header);
            }
            thead.appendChild(headers);
            table.appendChild(thead);
        }
        const tbody = this.element("tbody");
        for (const zone of zones) tbody.appendChild(this.renderZone(zone));
        table.appendChild(tbody);
        container.appendChild(table);
        return container;
    },

    getDom() {
        const wrapper = this.element("div", "tado-wrapper");
        const messages = {
            loading: "Loading Tado data...",
            auth: "Tado authentication required. Check the MagicMirror logs.",
            authError: "Tado authentication failed. Retrying...",
            error: "Tado unavailable. Retrying...",
            rateLimit: "Tado API limit reached. Updates paused.",
            partial: "Some Tado zones are unavailable."
        };
        if (!this.tadoData) {
            wrapper.appendChild(this.element("div", "tado-message", messages[this.status] || messages.loading));
            return wrapper;
        }

        const filter = Array.isArray(this.config.showZones) ? this.config.showZones.filter(name => typeof name === "string") : [];
        let shown = 0;
        for (const home of this.tadoData.tadoHomes) {
            if (!home || !Array.isArray(home.zones)) continue;
            const zones = home.zones.filter(zone => zone && (!filter.length || filter.includes(zone.name)));
            if (!zones.length) continue;
            wrapper.appendChild(this.renderHome(home, zones));
            shown += zones.length;
        }
        if (!shown) wrapper.appendChild(this.element("div", "tado-message", "No matching Tado zones."));

        if (this.status !== "ready") {
            const message = messages[this.status] || messages.error;
            const stale = this.status !== "partial";
            wrapper.appendChild(this.element("div", "tado-message", message + (stale ? " Showing last available data." : "")));
            if (stale) wrapper.classList.add("tado-stale");
        }

        if (this.config.showLastUpdate && typeof this.tadoData.lastUpdate === "number") {
            const date = new Date(this.tadoData.lastUpdate);
            if (Number.isFinite(date.getTime())) {
                const time = String(date.getHours()).padStart(2, "0") + ":" + String(date.getMinutes()).padStart(2, "0");
                const today = new Date();
                const displayTime = date.toDateString() === today.toDateString() ? time : date.toLocaleDateString() + " " + time;
                wrapper.appendChild(this.element("div", "last-update", (this.config.lastUpdateName ?? "") + ": " + displayTime));
            }
        }
        return wrapper;
    }
});
