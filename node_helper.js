"use strict";

const Log = require("logger");
const NodeHelper = require("node_helper");
const { Tado, AuthError } = require("node-tado-client");
const { Poller } = require("./lib/poller");
const { createStorage } = require("./lib/storage");

module.exports = NodeHelper.create({
    start() {
        const prefix = "MMM-MyTado:";
        const log = {
            debug: message => Log.debug(prefix, message),
            info: message => Log.log(prefix, message),
            warn: message => Log.warn(prefix, message)
        };
        this.poller = new Poller({
            client: new Tado(),
            storage: createStorage({ warn: log.warn }),
            publish: data => this.sendSocketNotification("NEW_DATA", data),
            log,
            isAuthError: error => error instanceof AuthError
        });
    },

    socketNotificationReceived(notification, payload) {
        if (notification !== "CONFIG" || !payload || typeof payload !== "object") return;
        this.poller?.configure(typeof payload.identifier === "string" ? payload.identifier : "default",
            payload.config || payload);
    },

    stop() {
        this.poller?.stop();
    }
});
