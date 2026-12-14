#!/usr/bin/env node

const { Device, LssMode } = require('../../index.js');

/* eslint no-console: "off" */

/**
 * LSS slave example.
 *
 * This example shows how to create an LSS slave. An LSS master can give a
 * node-ID and a bit rate to the device, and tell it to store them.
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

        device.lssSlave.addListener('changeMode', (mode) => {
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

        device.lssSlave.addListener('changeNodeId', (nodeId) => {
            console.log('Changed node-ID to', nodeId);
        });

        // The application owns the CAN channel and the storage, so it
        // does the work of the next three services. If an event has no
        // listener, the LSS slave answers that it does not support the
        // service. A listener that throws makes the service fail.
        device.lssSlave.addListener('changeBitTiming', ({ bitRate }) => {
            // Throw an error here if the CAN channel cannot use the bit
            // rate.
            console.log(`Pending bit rate: ${bitRate} kbit/s`);
        });

        device.lssSlave.addListener('activateBitTiming', (event) => {
            // Stop transmission and wait for the switch delay. Change the
            // bit rate of the CAN channel. Wait for the switch delay
            // again, then start transmission.
            console.log(`Activate ${event.bitRate} kbit/s with a switch`
                + ` delay of ${event.switchDelay} ms`);
        });

        device.lssSlave.addListener('storeConfiguration', ({ nodeId, bitRate }) => {
            // Write the values to a file with fs.writeFileSync(). When
            // the program starts, read the file and give the node-ID to
            // the Device. The listener is synchronous, because the LSS
            // slave sends the response when the listener returns.
            console.log('Store node-ID', nodeId, 'and bit rate', bitRate);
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
