#!/usr/bin/env node

const { Device, NmtState } = require('../../index.js');

/* eslint no-console: "off" */

/**
 * NMT slave example.
 *
 * This example shows a device that an NMT master commands. The device
 * changes its NMT state when a command arrives, and reports the state in
 * its heartbeat. The example ends after the NMT master stops the node.
 *
 * @param {Device} device - Device object.
 */
async function main(device) {
    await new Promise((resolve) => {
        device.nmt.addListener('changeState', (state) => {
            const name = Object.keys(NmtState).find(
                (key) => NmtState[key] === state);

            console.log('Changed NMT state to', name);

            if (state === NmtState.STOPPED) {
                // Send some heartbeats in the new state before the end.
                setTimeout(() => {
                    device.stop();
                    resolve();
                }, 200);
            }
        });

        device.od.setHeartbeatProducerTime(50);
        device.start();
    });
}

if (require.main === module) {
    // Connect the Device with a socketcan RawChannel object.
    const can = require('socketcan');
    const channel = can.createRawChannel('can0');
    const device = new Device({
        nodeId: 0xA,
        send: (m) => channel.send(m),
    });

    channel.addListener('onMessage', (m) => device.receive(m));
    channel.start();

    main(device).then(() => channel.stop());
}

module.exports = main;
