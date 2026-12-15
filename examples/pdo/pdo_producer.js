#!/usr/bin/env node

const { Device, DataType, NmtCommand } = require('../../index');

/**
 * TPDO example.
 *
 * This example shows how to map data objects to be transmitted via PDO.
 *
 * @param {Device} device - Device object.
 */
async function main(device) {
    await new Promise((resolve) => {
        // Create a new TPDO entry that sends the value of object 0x2000
        const obj2000 = device.od.addEntry(0x2000, {
            parameterName: 'Test object',
            dataType: DataType.UNSIGNED8,
        });

        device.od.addTransmitPdo({
            cobId: 0x180,               // Send with ID 0x180
            transmissionType: 254,      // Send on value change
            dataObjects: [obj2000],     // Map the value of 0x2000
        });

        // Start the device and enter NmtState.OPERATIONAL.
        device.start();
        device.nmt.sendInternalCommand(NmtCommand.ENTER_OPERATIONAL);

        // Send the PDO
        let count = 0;
        const timer = setInterval(() => {
            if (count >= 3) {
                // Cleanup. The device sends the TPDO after the task that
                // changed the value, so do not stop in that same task.
                clearInterval(timer);
                device.stop();
                resolve();
                return;
            }

            device.od.setValue(0x2000, 0, ++count);
        }, 100);
    });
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

    main(device).then(() => channel.stop());
}

module.exports = main;
