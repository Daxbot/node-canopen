#!/usr/bin/env node

const { Device, LssMode } = require('../../index.js');

/* eslint no-console: "off" */

/**
 * LSS global example.
 *
 * This example shows how to configure a network that contains a single LSS
 * slave with LSS switch mode global.
 *
 * @param {Device} device - Device object.
 */
async function main(device) {
    device.lssMaster.switchModeGlobal(LssMode.CONFIGURATION);
    await device.lssMaster.configureNodeId(0x7f);
    device.lssMaster.switchModeGlobal(LssMode.OPERATION);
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
