#!/usr/bin/env node

const path = require('node:path');
const { Device, NmtCommand, ObjectDictionary } = require('../../index.js');

/**
 * EDS device example.
 *
 * This example shows a device that gets its object dictionary from an EDS
 * file. The file sensor.eds describes a temperature sensor that has a
 * heartbeat, an SDO server and one TPDO. Run eds_remote.js first, then
 * this example.
 *
 * @param {Device} device - Device object made from sensor.eds.
 */
async function main(device) {
    await new Promise((resolve) => {
        // The EDS file enables the heartbeat, the SDO server and the TPDO,
        // so the device needs no more configuration.
        device.start();
        device.nmt.sendInternalCommand(NmtCommand.ENTER_OPERATIONAL);

        let count = 0;
        const timer = setInterval(() => {
            if (count >= 3) {
                clearInterval(timer);
                device.stop();
                resolve();
                return;
            }

            // The TPDO is event-driven. The device sends it one time for
            // the changes that this task makes.
            count += 1;
            device.od.setValue(0x2000, 0, 200 + count);    // Temperature
            device.od.setValue(0x2001, 0, 1);              // Status
        }, 100);
    });
}

if (require.main === module) {
    // Connect the Device with a socketcan RawChannel object.
    const can = require('socketcan');
    const channel = can.createRawChannel('can0');

    // ObjectDictionary.fromFile() reads EDS files and XDD files.
    const device = new Device({
        nodeId: 0xA,
        od: ObjectDictionary.fromFile(path.join(__dirname, 'sensor.eds')),
        send: (m) => channel.send(m),
    });

    channel.addListener('onMessage', (m) => device.receive(m));
    channel.start();

    main(device).then(() => channel.stop());
}

module.exports = main;
