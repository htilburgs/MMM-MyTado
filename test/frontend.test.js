"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const vm = require("node:vm");
const fs = require("node:fs");
const path = require("node:path");

class FakeElement {
    constructor(tag) {
        this.tag = tag;
        this.className = "";
        this.children = [];
        this.attributes = {};
        this.textContent = "";
        this.classList = { add: name => this.className += " " + name };
    }
    appendChild(child) { this.children.push(child); return child; }
    setAttribute(key, value) { this.attributes[key] = value; }
    set innerHTML(_) { throw new Error("Unsafe innerHTML"); }
}
const all = (node, tag) => [ ...(node.tag === tag ? [node] : []), ...node.children.flatMap(child => all(child, tag)) ];
const text = node => [node.textContent, ...node.children.map(text)].join(" ");
function moduleInstance(config = {}) {
    let definition;
    const context = {
        Module: { register(name, object) { assert.equal(name, "MMM-MyTado"); definition = object; } },
        document: { createElement: tag => new FakeElement(tag) }
    };
    vm.runInNewContext(fs.readFileSync(path.join(__dirname, "..", "MMM-MyTado.js"), "utf8"), context);
    const instance = {
        ...definition, identifier: "module_1", config: { ...definition.defaults, ...config },
        sendSocketNotification(name, payload) { this.sent = { name, payload }; },
        updateDom() {}
    };
    instance.start();
    return instance;
}

const zone = (name, state, type = "HEATING") => ({ name, state, type });
const state = { currentTemperature: 19.5, targetTemperature: 21, humidity: 0, power: "ON", heatingPower: 25, windowOpen: true };
const push = (instance, zones, status = "ready") => instance.socketNotificationReceived("NEW_DATA", { status, lastUpdate: Date.now(), tadoHomes: [{ name: "Home", zones }] });

test("loading and auth instructions render safely", () => {
    const instance = moduleInstance();
    assert.match(text(instance.getDom()), /Loading/);
    instance.socketNotificationReceived("NEW_DATA", { status: "auth", tadoHomes: null });
    assert.match(text(instance.getDom()), /authentication required/);
    assert.equal(instance.sent.payload.identifier, "module_1");
    assert.equal(instance.sent.payload.config.dailyRequestBudget, 80);
});

test("safe text rendering, zero humidity, correct temperature, two icons", () => {
    const instance = moduleInstance();
    push(instance, [zone("<img src=x onerror=alert(1)>", state)]);
    const dom = instance.getDom();
    const row = all(dom, "tbody")[0].children[0];
    assert.equal(row.children[0].textContent, "<img src=x onerror=alert(1)>");
    assert.equal(row.children[1].textContent, "19.5° / 21.0°");
    assert.equal(row.children[2].textContent, "💦 0%");
    assert.equal(all(row, "span").length, 2);
    assert.equal(all(dom, "img").length, 0);
});

test("per-instance filters and existing display options work", () => {
    const a = moduleInstance({ showZones: ["Office"], showHomeName: false, showColumnHeaders: false, useColors: false, showLastUpdate: false });
    push(a, [zone("Kitchen", state), zone("Office", state)]);
    const dom = a.getDom();
    assert.doesNotMatch(text(dom), /Kitchen|Home|Last update/);
    assert.match(text(dom), /Office/);
    assert.equal(all(dom, "th").length, 0);
    assert.doesNotMatch(all(dom, "td")[1].className, /temp-ok/);
});

test("HOT_WATER type, missing sensors and unavailable zones", () => {
    const instance = moduleInstance();
    push(instance, [zone("Boiler", { power: "ON", targetTemperature: 55 }, "HOT_WATER"), zone("Unknown", null), zone("Offline", { ...state, online: false })]);
    const dom = instance.getDom();
    const rows = all(dom, "tbody")[0].children;
    assert.equal(rows[0].children[1].textContent, "55.0°");
    assert.equal(rows[0].children[2].textContent, "");
    assert.match(text(rows[0]), /🩸/);
    assert.match(text(rows[1]), /⚠️/);
    assert.match(text(rows[2]), /⚠️/);
    assert.doesNotMatch(text(rows[2]), /19.5/);
});

test("OFF is shown without a degree sign; missing values do not produce NaN", () => {
    const instance = moduleInstance();
    push(instance, [zone("Off", { power: "OFF", currentTemperature: 19, heatingPower: 0 }), zone("Missing", {})]);
    const dom = instance.getDom();
    assert.match(text(dom), /19\.0° \/ OFF/);
    assert.doesNotMatch(text(dom), /NaN|undefined|OFF°/);
    assert.match(text(dom), /❄️/);
});

test("stale data flagged and empty filter has clear feedback", () => {
    const instance = moduleInstance();
    push(instance, [zone("Kitchen", state)], "error");
    assert.match(text(instance.getDom()), /Showing last available data/);
    instance.config.showZones = ["Unknown"];
    assert.match(text(instance.getDom()), /No matching Tado zones/);
});

const battery = (normal, low, unknown) => ({ normal, low, unknown, updatedAt: Date.now() });
const withBattery = (name, value, zoneState = state) => ({ ...zone(name, zoneState), battery: value });

test("battery status is opt-in and does not change the number of columns", () => {
    const hidden = moduleInstance();
    push(hidden, [withBattery("Room", battery(0, 1, 0))]);
    const hiddenDom = hidden.getDom();
    assert.equal(all(hiddenDom, "th").length, 4);
    assert.doesNotMatch(text(hiddenDom), /🪫/);
    const shown = moduleInstance({ showBatteryStatus: true, showLowBatteryOnly: false });
    push(shown, [withBattery("Room", battery(1, 0, 0))]);
    const dom = shown.getDom();
    assert.equal(all(dom, "th").length, 4);
    assert.equal(all(dom, "th")[3].textContent, "STATUS");
    assert.match(text(dom), /🔋/);
    assert.equal(shown.sent.payload.config.showBatteryStatus, true);
    assert.equal(shown.sent.payload.config.batteryUpdateInterval, 21600000);
    assert.equal(Object.hasOwn(shown.defaults, "batteryPosition"), false);
    assert.equal(Object.hasOwn(shown.defaults, "batteryColumnName"), false);
});

test("battery status shows count, unknown, and unavailable data without claiming every device is healthy", () => {
    const shown = moduleInstance({ showBatteryStatus: true, showLowBatteryOnly: false });
    push(shown, [
        withBattery("Mixed", battery(2, 2, 1)),
        withBattery("Unknown", battery(1, 0, 1)),
        withBattery("Offline", battery(1, 0, 0), { ...state, online: false }),
        withBattery("Offline low", battery(0, 1, 0), null),
        withBattery("None", null)
    ]);
    const rows = all(shown.getDom(), "tbody")[0].children;
    const cell = row => row.children[3];
    assert.match(text(cell(rows[0])), /🪫 2/);
    const indicator = all(cell(rows[0]), "span").find(span => span.className.includes("tado-battery-low"));
    assert.ok(indicator);
    assert.match(indicator.title, /2 normal, 2 low, 1 unknown/);
    assert.match(text(cell(rows[1])), /\?/);
    assert.match(text(cell(rows[2])), /\?/);
    assert.match(text(cell(rows[3])), /🪫/);
    assert.doesNotMatch(text(cell(rows[4])), /🔋|🪫|\?|–/);
});

test("low-only status hides normal, unknown and absent battery states", () => {
    const shown = moduleInstance({ showBatteryStatus: true, showLowBatteryOnly: true });
    push(shown, [
        withBattery("Normal", battery(1, 0, 0)),
        withBattery("Low", battery(0, 1, 0)),
        withBattery("Unknown", battery(0, 0, 1)),
        withBattery("None", null)
    ]);
    const rows = all(shown.getDom(), "tbody")[0].children;
    assert.doesNotMatch(text(rows[0].children[3]), /🔋|🪫|\?/);
    assert.match(text(rows[1].children[3]), /🪫/);
    assert.doesNotMatch(text(rows[2].children[3]), /🔋|🪫|\?/);
    assert.doesNotMatch(text(rows[3].children[3]), /🔋|🪫|\?|–/);
});

test("low battery alerts preserve heating and window icons and the four-column layout", () => {
    const instance = moduleInstance({ showBatteryStatus: true });
    push(instance, [
        withBattery("Kitchen", battery(1, 0, 0)),
        withBattery("Office", battery(0, 2, 0)),
        withBattery("Bathroom", battery(0, 0, 1)),
        withBattery("Boiler", null)
    ]);
    const dom = instance.getDom();
    const rows = all(dom, "tbody")[0].children;
    assert.equal(all(dom, "th").length, 4);
    for (const row of rows) {
        assert.equal(row.children.length, 4);
        assert.match(row.children[3].children[0].className, /tado-status-icons-compact/);
    }
    assert.match(text(rows[1].children[3]), /🔥/);
    assert.match(text(rows[1].children[3]), /🪟/);
    assert.match(text(rows[1].children[3]), /🪫 2/);
    assert.doesNotMatch(text(rows[0].children[3]), /🔋|🪫|\?/);
    assert.doesNotMatch(text(rows[2].children[3]), /\?/);
    assert.doesNotMatch(text(rows[3].children[3]), /–/);
});

test("status can show all reported battery states without a blank placeholder", () => {
    const instance = moduleInstance({ showBatteryStatus: true, showLowBatteryOnly: false });
    push(instance, [
        withBattery("Normal", battery(1, 0, 0)),
        withBattery("Unknown", battery(0, 0, 1)),
        withBattery("Unavailable low", battery(0, 1, 0), null),
        withBattery("None", null)
    ]);
    const rows = all(instance.getDom(), "tbody")[0].children;
    assert.match(text(rows[0].children[3]), /🔋/);
    assert.match(text(rows[1].children[3]), /\?/);
    assert.match(text(rows[2].children[3]), /⚠️/);
    assert.match(text(rows[2].children[3]), /🪫/);
    assert.doesNotMatch(text(rows[3].children[3]), /–/);
});

test("obsolete battery column configuration is ignored and cannot add a fifth column", () => {
    const instance = moduleInstance({ showBatteryStatus: true, batteryPosition: "column", batteryColumnName: "BATTERY" });
    push(instance, [withBattery("Room", battery(0, 1, 0))]);
    const dom = instance.getDom();
    assert.equal(all(dom, "th").length, 4);
    assert.equal(all(dom, "tbody")[0].children[0].children.length, 4);
    assert.match(text(all(dom, "tbody")[0].children[0].children[3]), /🪫/);
});

test("only heating zones show a battery, even when hot water reports battery data", () => {
    for (const showLowBatteryOnly of [false, true]) {
        const instance = moduleInstance({ showBatteryStatus: true, showLowBatteryOnly });
        const hotWaterState = { power: "ON", targetTemperature: 55 };
        push(instance, [
            { ...zone("Boiler normal", hotWaterState, "HOT_WATER"), battery: battery(1, 0, 0) },
            { ...zone("Boiler low", hotWaterState, "HOT_WATER"), battery: battery(0, 1, 0) },
            { ...zone("Boiler unknown", hotWaterState, "HOT_WATER"), battery: battery(0, 0, 1) },
            { ...zone("Boiler offline", null, "HOT_WATER"), battery: battery(0, 1, 0) },
            { ...zone("Warm Water", hotWaterState, ""), battery: battery(0, 1, 0) },
            { ...zone("Other", state, "OTHER"), battery: battery(0, 1, 0) },
            withBattery("Heating", battery(0, 1, 0))
        ]);
        const dom = instance.getDom();
        const rows = all(dom, "tbody")[0].children;
        for (const row of rows.slice(0, 6)) {
            assert.doesNotMatch(text(row.children[3]), /🔋|🪫|\?/);
            assert.equal(all(row.children[3], "span").some(span => span.className.includes("tado-battery-")), false);
            assert.equal(row.children.length, 4);
        }
        for (const index of [0, 1, 2, 4]) {
            assert.equal(rows[index].children[1].textContent, "55.0°");
            assert.match(text(rows[index].children[3]), /🩸/);
        }
        assert.match(text(rows[3].children[3]), /⚠️/);
        assert.match(text(rows[6].children[3]), /🪫/);
        assert.equal(all(dom, "th").length, 4);
    }
});

test("activity and battery icons use separate slots in the same status cell", () => {
    const instance = moduleInstance({ showBatteryStatus: true, showLowBatteryOnly: false });
    push(instance, [
        withBattery("Heating", battery(1, 0, 0)),
        withBattery("Battery only", battery(0, 1, 0), { power: "ON", heatingPower: 0 }),
        zone("Hot Water", { power: "ON", targetTemperature: 55 }, "HOT_WATER"),
        withBattery("Heating without battery", null)
    ]);
    const dom = instance.getDom();
    const rows = all(dom, "tbody")[0].children;
    const groups = rows.map(row => row.children[3].children[0].children);
    assert.equal(all(dom, "th").length, 4);
    for (const [activity, batterySlot] of groups) {
        assert.equal(activity.className, "tado-activity-icons");
        assert.equal(batterySlot.className, "tado-battery-icons");
    }
    assert.match(text(groups[0][0]), /🔥/);
    assert.match(text(groups[0][0]), /🪟/);
    assert.match(text(groups[0][1]), /🔋/);
    assert.equal(groups[1][0].children.length, 0);
    assert.match(text(groups[1][1]), /🪫/);
    assert.match(text(groups[2][0]), /🩸/);
    assert.equal(groups[2][1].children.length, 0);
    assert.match(text(groups[3][0]), /🔥/);
    assert.equal(groups[3][1].children.length, 0);

    const disabled = moduleInstance({ showBatteryStatus: false });
    push(disabled, [withBattery("Heating", battery(0, 1, 0))]);
    const icons = all(disabled.getDom(), "tbody")[0].children[0].children[3].children[0];
    assert.equal(icons.children.length, 1);
    assert.equal(icons.className, "tado-status-icons");
});
