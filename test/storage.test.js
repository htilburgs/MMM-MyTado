"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const os = require("node:os");
const { createStorage } = require("../lib/storage");

test("moves legacy OAuth token out of module and stores refresh token only", t => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "mytado-test-"));
    t.after(() => fs.rmSync(root, { recursive: true, force: true }));
    const directory = path.join(root, "private");
    const legacyFile = path.join(root, "legacy.json");
    fs.writeFileSync(legacyFile, JSON.stringify({ refresh_token: "old", access_token: "private" }));
    const storage = createStorage({ directory, legacyFile });
    assert.equal(storage.loadToken(), "old");
    assert.equal(fs.existsSync(legacyFile), false);
    const file = path.join(directory, "refresh-token.json");
    assert.deepEqual(JSON.parse(fs.readFileSync(file, "utf8")), { refresh_token: "old" });
    assert.equal(fs.statSync(directory).mode & 0o777, 0o700);
    assert.equal(fs.statSync(file).mode & 0o777, 0o600);
    storage.saveToken("rotated");
    assert.equal(storage.loadToken(), "rotated");
    storage.saveBudget({ requests: [100], blockedUntil: 200 });
    assert.deepEqual(storage.loadBudget(), { requests: [100], blockedUntil: 200 });
    assert.equal(fs.statSync(path.join(directory, "request-budget.json")).mode & 0o777, 0o600);
});

test("missing or corrupted state safely returns no token", t => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "mytado-test-"));
    t.after(() => fs.rmSync(root, { recursive: true, force: true }));
    const warnings = [];
    const storage = createStorage({ directory: root, legacyFile: path.join(root, "legacy.json"), warn: m => warnings.push(m) });
    assert.equal(storage.loadToken(), null);
    fs.writeFileSync(path.join(root, "refresh-token.json"), "invalid json");
    assert.equal(storage.loadToken(), null);
    assert.equal(warnings.length, 1);
});
