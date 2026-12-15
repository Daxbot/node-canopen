#!/usr/bin/env node

const path = require('node:path');
const { Device, DataType, NmtCommand, ObjectDictionary }
    = require('../../index.js');

/* eslint no-console: "off" */

/**
 * Remote node example.
 *
 * This example shows how to talk to another node from its DCF file. The
 * file sensor.dcf is the EDS file of the sensor, plus the node-ID and the
 * values (ParameterValue) that this application gives to the sensor.
 *
 * Device.mapRemoteNode() reads the object dictionary of the other node and
 * adds the matching entries to this device: an EMCY consumer, a heartbeat
 * consumer, an SDO client parameter and an RPDO for each TPDO.
 * Device.configureRemoteNode() writes each ParameterValue of the file to
 * the other node with SDO. The example ends when the heartbeat of the
 * other node stops.
 *
 * @param {Device} device - Device object.
 * @param {number} nodeId - node-ID of the other node.
 */
async function main(device, nodeId) {
    const od = ObjectDictionary.fromFile(path.join(__dirname, 'sensor.dcf'));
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

    // When the other node starts, write the configuration of the DCF file
    // to it. Then read the device name with SDO.
    device.nmt.addListener('bootUp', async (event) => {
        if (event.nodeId !== nodeId)
            return;

        try {
            await device.configureRemoteNode({ nodeId, od });
            console.log('Configured the node');

            const name = await device.sdoClient.upload({
                nodeId,
                index: 0x1008,
                dataType: DataType.VISIBLE_STRING,
            });

            console.log('Device name:', name);
        }
        catch (e) {
            console.log('SDO transfer failed:', e.message);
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
