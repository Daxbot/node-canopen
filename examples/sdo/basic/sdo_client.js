#!/usr/bin/env node

const { Device, DataType } = require('../../../index.js');

/* eslint no-console: "off" */

/**
 * SDO client example.
 *
 * This example shows how to create a CANopen device that downloads (writes)
 * and uploads (reads) data from an SDO server.
 *
 * @param {Device} device - Device object.
 * @param {number} nodeId - node-ID of the SDO server.
 */
async function main(device, nodeId) {
    // Add the SDO client parameters. These are the COB-IDs of the default
    // SDO of the server, which contain the node-ID of the server.
    const cobIdTx = 0x600 | nodeId; // client to server
    const cobIdRx = 0x580 | nodeId; // server to client
    device.od.addSdoClientParameter(nodeId, cobIdTx, cobIdRx);
    device.start();

    // Write date to the server then read it back.
    const date = new Date();
    await device.sdoClient.download({
        nodeId,
        data: date.toString(),
        dataType: DataType.VISIBLE_STRING,
        index: 0x2000,
    });

    const value = await device.sdoClient.upload({
        nodeId,
        dataType: DataType.VISIBLE_STRING,
        index: 0x2000,
    });

    console.log(value);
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

    main(device, 0xA).then(() => channel.stop());
}

module.exports = main;
