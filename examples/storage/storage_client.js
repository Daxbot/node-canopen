#!/usr/bin/env node

const { Device, DataType } = require('../../index.js');

/* eslint no-console: "off" */

/**
 * Storage client example.
 *
 * This example shows how an SDO client tells a device to store its
 * parameters, or to restore the default values. Each command is an SDO
 * download of a signature of four characters. Run storage_device.js first,
 * then this example.
 *
 * @param {Device} device - Device object.
 * @param {number} nodeId - node-ID of the SDO server.
 * @param {boolean} [restore] - if true, then restore the default values.
 */
async function main(device, nodeId, restore = false) {
    device.od.addSdoClientParameter(nodeId, 0x600 | nodeId, 0x580 | nodeId);
    device.start();

    if (restore) {
        // Restore the default values of all parameters (sub-index 1). The
        // default values become valid after the next reset of the node.
        await device.sdoClient.download({
            nodeId,
            index: 0x1011,
            subIndex: 1,
            data: Buffer.from('load'),
        });

        console.log('The node restores its default values at the next reset');
        device.stop();
        return;
    }

    // Change a parameter of the node.
    const counter = await device.sdoClient.upload({
        nodeId,
        index: 0x2000,
        dataType: DataType.UNSIGNED32,
    });

    await device.sdoClient.download({
        nodeId,
        index: 0x2000,
        data: counter + 1,
        dataType: DataType.UNSIGNED32,
    });

    // Store all parameters (sub-index 1). The node sends the response
    // after it stored the parameters, so give it more time than for a
    // normal download.
    await device.sdoClient.download({
        nodeId,
        index: 0x1010,
        subIndex: 1,
        data: Buffer.from('save'),
        timeout: 1000,
    });

    console.log(`The node stored the counter value ${counter + 1}`);
    device.stop();
}

if (require.main === module) {
    // Connect the Device with a socketcan RawChannel object.
    const can = require('socketcan');
    const channel = can.createRawChannel('can0');
    const device = new Device({
        nodeId: 0xB,
        send: (m) => channel.send(m),
    });

    channel.addListener('onMessage', (m) => device.receive(m));
    channel.start();

    // To restore the default values, run "storage_client.js restore".
    main(device, 0xA, process.argv[2] === 'restore')
        .then(() => channel.stop());
}

module.exports = main;
