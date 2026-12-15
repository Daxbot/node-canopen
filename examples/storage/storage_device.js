#!/usr/bin/env node

const fs = require('node:fs');
const path = require('node:path');
const { serializeEds } = require('canopen-eds');
const {
    Device, ObjectDictionary, AccessType, DataType, ObjectType,
} = require('../../index.js');

/* eslint no-console: "off" */

/**
 * Make the object dictionary of the device.
 *
 * If the DCF file is there, the object dictionary comes from the file. The
 * file has the values that the device stored. If the file is not there, the
 * object dictionary has the default values.
 *
 * @param {string} filePath - path of the DCF file.
 * @param {number} nodeId - node-ID of the device.
 * @param {number} clientId - node-ID of the SDO client.
 * @returns {ObjectDictionary} the object dictionary.
 */
function createDictionary(filePath, nodeId, clientId) {
    if (fs.existsSync(filePath))
        return ObjectDictionary.fromFile(filePath);

    const od = new ObjectDictionary();
    od.addSdoServerParameter(clientId, 0x580 | nodeId, 0x600 | nodeId);

    // The value of sub-index 1 tells a client what the device can do. The
    // value 1 means that the device stores or restores on command.
    const commands = [
        [0x1010, 'Store parameters', 'Save all parameters'],
        [0x1011, 'Restore default parameters', 'Restore all parameters'],
    ];

    for (const [index, parameterName, subName] of commands) {
        od.addEntry(index, { parameterName, objectType: ObjectType.ARRAY });
        od.addSubEntry(index, 1, {
            parameterName: subName,
            dataType: DataType.UNSIGNED32,
            accessType: AccessType.READ_WRITE,
            defaultValue: 1,
        });
    }

    // A parameter that an SDO client can change.
    od.addEntry(0x2000, {
        parameterName: 'Counter',
        dataType: DataType.UNSIGNED32,
        accessType: AccessType.READ_WRITE,
        defaultValue: 0,
    });

    // The DeviceComissioning section makes the file a DCF file. Only a DCF
    // file has the current values (ParameterValue) of the objects.
    od.deviceComissioning = { nodeId };

    return od;
}

/**
 * Storage device example.
 *
 * This example shows a device that keeps its parameters when it stops. An
 * SDO client writes the signature "save" to object 0x1010 to store the
 * parameters, and the signature "load" to object 0x1011 to restore the
 * default values. The device stores the parameters in a DCF file. Run this
 * example first, then storage_client.js.
 *
 * @param {Device} device - Device object made with createDictionary().
 * @param {string} filePath - path of the DCF file.
 */
async function main(device, filePath) {
    await new Promise((resolve) => {
        // The listeners are synchronous. The SDO server sends the response
        // when the listener returns. A listener that throws makes the SDO
        // server abort the download.
        device.sdoServer.addListener('storeParameters', ({ subIndex }) => {
            // This device has one group of parameters. A device that has
            // more groups looks at the sub-index.
            fs.writeFileSync(filePath, serializeEds(device.od.toModel()));
            console.log(`Stored the parameters (sub-index ${subIndex})`);
            setTimeout(resolve, 100);
        });

        device.sdoServer.addListener('restoreDefaultParameters', () => {
            // The default values become valid after the next reset or the
            // next start.
            fs.rmSync(filePath, { force: true });
            console.log('Removed the stored parameters');
            setTimeout(resolve, 100);
        });

        device.start();
        console.log('Counter:', device.od.getValue(0x2000));
    });

    device.stop();
}

if (require.main === module) {
    // Connect the Device with a socketcan RawChannel object.
    const can = require('socketcan');
    const channel = can.createRawChannel('can0');
    const filePath = path.join(__dirname, 'storage_device.dcf');
    const device = new Device({
        nodeId: 0xA,
        od: createDictionary(filePath, 0xA, 0xB),
        send: (m) => channel.send(m),
    });

    channel.addListener('onMessage', (m) => device.receive(m));
    channel.start();

    main(device, filePath).then(() => channel.stop());
}

module.exports = main;
module.exports.createDictionary = createDictionary;
