#!/usr/bin/env node

const { Device, DataType, AccessType } = require('../../../index.js');
const fs = require('fs/promises');

/* eslint no-console: "off" */

/**
 * SDO server example.
 *
 * This example shows how to create a CANopen device that serves a file
 * using the SDO protocol.
 *
 * @param {Device} device - Device object.
 * @param {number} clientId - node-ID of the SDO client.
 */
async function main(device, clientId) {
    return new Promise(() => {
        // Add the SDO server parameters. The COB-IDs of the default SDO
        // contain the node-ID of the server.
        const cobIdTx = 0x580 | device.nodeId; // server to client
        const cobIdRx = 0x600 | device.nodeId; // client to server
        device.od.addSdoServerParameter(clientId, cobIdTx, cobIdRx);
        device.start();

        const obj2000 = device.od.addEntry(0x2000, {
            parameterName: 'File path',
            dataType: DataType.VISIBLE_STRING,
            defaultValue: '',
            accessType: AccessType.READ_WRITE,
        });

        const obj2001 = device.od.addEntry(0x2001, {
            parameterName: 'File size',
            dataType: DataType.UNSIGNED32,
            defaultValue: 0,
            accessType: AccessType.READ_ONLY,
        });

        const obj2002 = device.od.addEntry(0x2002, {
            parameterName: 'File data',
            dataType: DataType.DOMAIN,
            accessType: AccessType.READ_WRITE,
        });

        // Do the file operations one at a time, in the order of the
        // requests.
        let queue = Promise.resolve();

        // True while the server itself sets the file data.
        let loading = false;

        const setData = (file) => {
            loading = true;
            obj2002.raw = file;
            obj2001.value = file.length;
            loading = false;
        };

        obj2000.addListener('update', (data) => {
            const path = data.value;
            queue = queue.then(async () => {
                if (!path) {
                    // An empty path closes the file.
                    setData(Buffer.alloc(0));
                    return;
                }

                try {
                    // If the file exists, then make it available.
                    const file = await fs.readFile(path);
                    console.log('Read', file.length, 'bytes from', path);
                    setData(file);
                }
                catch {
                    // The file does not exist. The client can write it.
                    setData(Buffer.alloc(0));
                }
            });
        });

        obj2002.addListener('update', (data) => {
            const path = obj2000.value;
            if (loading || !path)
                return;

            const file = data.raw;
            queue = queue.then(async () => {
                try {
                    console.log('Writing', file.length, 'bytes to', path);
                    await fs.writeFile(path, file);
                }
                catch (e) {
                    console.error('Error writing file', e);
                }
            });
        });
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

module.exports = main;
