#!/usr/bin/env node

const { Device } = require('../../index.js');

/* eslint no-console: "off" */

/**
 * NMT consumer example.
 *
 * This example shows how to configure a heartbeat consumer.
 *
 * @param {Device} device - Device object.
 * @param {number} consumerId - node-ID of the heartbeat producer.
 */
async function main(device, consumerId) {
    await new Promise((resolve) => {
        // The heartbeat event reports a change of the NMT state and a
        // time-out of the heartbeat.
        device.nmt.addListener('heartbeatEvent', (event) => {
            const { nodeId, state, reason, nmtState } = event;
            const node = '0x' + nodeId.toString(16);

            if (reason === 'stateChange') {
                console.log(`Node ${node} is in NMT state ${nmtState}`);
            }
            else if (state === 'occurred') {
                console.log(`Heartbeat time-out for node ${node}`);
                device.stop();
                resolve();
            }
        });

        device.nmt.addListener('bootUp', ({ nodeId }) => {
            console.log('Boot-up of node 0x' + nodeId.toString(16));
        });

        device.od.addHeartbeatConsumer(consumerId, 200);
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

    main(device, 0xB).then(() => channel.stop());
}

module.exports = exports = main;
