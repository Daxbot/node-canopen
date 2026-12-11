#!/usr/bin/env node

const { Device, LssMode } = require('../../index.js');

/* eslint no-console: "off" */

/**
 * LSS slave example.
 *
 * This example shows how to create an LSS slave. An LSS master can give a
 * node-ID to the device.
 *
 * @param {Device} device - Device object.
 */
async function main(device) {
    await new Promise((resolve) => {
        // Set the device identity. If your device is registered with CiA, then
        // these numbers will be provided by them. However, if your goal is to
        // use LSS to configure multiple custom nodes you can set this to whatever
        // you want.
        device.od.setIdentity({
            vendorId: Math.floor(Math.random() * 0xffffffff),
            productCode: Math.floor(Math.random() * 0xffffffff),
            revisionNumber: Math.floor(Math.random() * 0xffffffff),
            serialNumber: Math.floor(Math.random() * 0xffffffff),
        });

        device.lss.addListener('changeMode', (mode) => {
            if (mode === LssMode.CONFIGURATION) {
                console.log('Changed mode to CONFIGURATION');
                return;
            }

            console.log('Changed mode to OPERATION');

            // A device that was in the LSS init state and now has a
            // node-ID starts NMT by itself. It sends the boot-up message
            // and starts the other modules. A device that already runs
            // uses a new node-ID after the NMT reset communication.
            if (device.nodeId && !device.nmt.started) {
                device.nmt.once('changeState', () => {
                    console.log('Started with node-ID', device.nodeId);
                    resolve();
                });
                return;
            }

            resolve();
        });

        device.lss.addListener('changeNodeId', (nodeId) => {
            console.log('Changed node-ID to', nodeId);
        });

        // A device that has no node-ID starts only the layer setting
        // services and waits for an LSS master.
        device.start();
    });

    device.stop();
}

if (require.main === module) {
    // Connect the Device with a socketcan RawChannel object.
    const can = require('socketcan');
    const channel = can.createRawChannel('can0');
    const device = new Device({
        enableLss: true,
        send: (m) => channel.send(m),
    });

    channel.addListener('onMessage', (m) => device.receive(m));
    channel.start();

    main(device).then(() => channel.stop());
}

module.exports = main;
