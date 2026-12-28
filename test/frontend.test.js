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
