#!/usr/bin/env node

const path = require('path');
const { Device, DataType, NmtCommand, ObjectDictionary }
    = require('../../index.js');

/* eslint no-console: "off" */

/**
 * Remote node example.
 *
 * This example shows how to talk to another node from its EDS file.
 * Device.mapRemoteNode() reads the object dictionary of the other node and
 * adds the matching entries to this device: an EMCY consumer, a heartbeat
 * consumer, an SDO client parameter and an RPDO for each TPDO. The example
 * ends when the heartbeat of the other node stops.
 *
 * @param {Device} device - Device object.
 * @param {number} nodeId - node-ID of the other node.
 */
async function main(device, nodeId) {
    const od = ObjectDictionary.fromFile(path.join(__dirname, 'sensor.eds'));
    device.mapRemoteNode({ nodeId, od });

    // The RPDO writes to copies of the mapped objects. mapRemoteNode() adds
    // the copies to the object dictionary of this device, from index 0x2000.
    device.pdo.addListener('pdo', ({ dataObjects }) => {
        for (const obj of dataObjects)
            console.log(`${obj.parameterName}: ${obj.value}`);
    });

    device.emcy.addListener('emergency', ({ em }) => {
        console.log('Emergency:', em.toString());
    });

    // Read the device name with SDO when the other node starts.
    device.nmt.addListener('bootUp', async (event) => {
        if (event.nodeId !== nodeId)
            return;

        try {
            const name = await device.sdoClient.upload({
                nodeId,
                index: 0x1008,
                dataType: DataType.VISIBLE_STRING,
            });

            console.log('Device name:', name);
        }
        catch (e) {
            console.log('SDO upload failed:', e.message);
        }
    });

    await new Promise((resolve) => {
        device.nmt.addListener('heartbeatEvent', ({ reason, state }) => {
            if (reason === 'timeout' && state === 'occurred') {
                console.log('Heartbeat time-out');
                resolve();
            }
        });

        // Enter NmtState.OPERATIONAL to receive PDOs.
        device.start();
        device.nmt.sendInternalCommand(NmtCommand.ENTER_OPERATIONAL);
    });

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
