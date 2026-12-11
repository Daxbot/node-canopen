#!/usr/bin/env node

const { Device, DataType } = require('../../../index.js');
const fs = require('fs/promises');

/* eslint no-console: "off" */

/**
 * SDO client example.
 *
 * This example shows how to create a CANopen device that uploads (reads) data
 * from an SDO server.
 *
 * @param {Device} device - Device object.
 * @param {number} nodeId - node-ID of the SDO server.
 * @param {string} infile - path on the server to read from.
 * @param {string} outfile - path on the client to write to.
 */
async function main(device, nodeId, infile, outfile) {
    // Add the SDO client parameters. These are the COB-IDs of the default
    // SDO of the server, which contain the node-ID of the server.
    const cobIdTx = 0x600 | nodeId; // client to server
    const cobIdRx = 0x580 | nodeId; // server to client
    device.od.addSdoClientParameter(nodeId, cobIdTx, cobIdRx);
    device.start();

    // First write the path to 0x2000
    await device.sdoClient.download({
        nodeId,
        data: infile,
        dataType: DataType.VISIBLE_STRING,
        index: 0x2000,
    });

    // Wait until data is available by reading the length
    let length = 0;
    for (let i = 0; i < 100 && length === 0; ++i) {
        length = await device.sdoClient.upload({
            nodeId,
            dataType: DataType.UNSIGNED32,
            index: 0x2001,
        });

        if (length === 0) {
            await new Promise((resolve) => {
                setTimeout(resolve, 10);
            });
        }
    }

    if (length === 0) {
        device.stop();
        throw new Error('Timeout waiting for file transfer');
    }

    console.log('The file is', length, 'bytes');

    // Read the file
    const data = await device.sdoClient.upload({
        nodeId,
        dataType: DataType.DOMAIN,
        index: 0x2002,
    });

    console.log('Got', data.length, 'bytes');

    // Write an empty path to close the file on the server.
    await device.sdoClient.download({
        nodeId,
        data: '',
        dataType: DataType.VISIBLE_STRING,
        index: 0x2000,
    });

    await fs.writeFile(outfile, data);

    device.stop();
}

if (require.main === module) {
    const infile = process.argv[2];
    const outfile = process.argv[3] || 'output.txt';
    if (!infile)
        throw ReferenceError('Please provide an input file path');

    // Connect the Device with a socketcan RawChannel object.
    const can = require('socketcan');
    const channel = can.createRawChannel('can0');
    const device = new Device({
        nodeId: 0xB,
        send: (m) => channel.send(m),
    });

    channel.addListener('onMessage', (m) => device.receive(m));
    channel.start();

    main(device, 0xA, infile, outfile).then(() => channel.stop());
}

module.exports = main;
