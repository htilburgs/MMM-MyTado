"use strict";

const fs = require("node:fs");
const path = require("node:path");
const os = require("node:os");
const crypto = require("node:crypto");

function createStorage({ directory = path.join(os.homedir(), ".config", "MMM-MyTado"),
    legacyFile = path.join(__dirname, "..", "tado_refresh_token.json"), warn = () => {} } = {}) {
    function prepare() {
        fs.mkdirSync(directory, { recursive: true, mode: 0o700 });
        fs.chmodSync(directory, 0o700);
    }

    function read(file) {
        try {
            fs.chmodSync(file, 0o600);
            return JSON.parse(fs.readFileSync(file, "utf8"));
        } catch (error) {
            if (error.code !== "ENOENT") warn("Could not read private state; check file permissions or contents.");
            return null;
        }
    }

    function write(name, data) {
        prepare();
        const file = path.join(directory, name);
        const temporary = file + "." + crypto.randomBytes(8).toString("hex") + ".tmp";
        try {
            fs.writeFileSync(temporary, JSON.stringify(data), { mode: 0o600, flag: "wx" });
            fs.renameSync(temporary, file);
        } finally {
            try { fs.unlinkSync(temporary); } catch (error) {
                if (error.code !== "ENOENT") throw error;
            }
        }
    }

    const tokenFile = path.join(directory, "refresh-token.json");
    function saveToken(token) {
        if (typeof token !== "string" || !token) throw new Error("Missing refresh token");
        write("refresh-token.json", { refresh_token: token });
    }

    function loadToken() {
        const saved = read(tokenFile);
        if (typeof saved?.refresh_token === "string" && saved.refresh_token) {
            if (fs.existsSync(legacyFile)) {
                warn("Legacy token file still exists. Remove it after confirming private authentication works.");
            }
            return saved.refresh_token;
        }
        // Migrate old installations without requiring a new device login.
        const legacy = read(legacyFile);
        if (typeof legacy?.refresh_token !== "string" || !legacy.refresh_token) return null;
        try {
            saveToken(legacy.refresh_token);
            fs.unlinkSync(legacyFile);
        } catch {
            warn("Could not migrate legacy token completely; check private storage and remove the old file once safe.");
        }
        return legacy.refresh_token;
    }

    return {
        loadToken, saveToken,
        loadBudget: () => read(path.join(directory, "request-budget.json")),
        saveBudget: (data) => write("request-budget.json", data)
    };
}

module.exports = { createStorage };
