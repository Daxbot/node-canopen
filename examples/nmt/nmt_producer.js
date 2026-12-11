#!/usr/bin/env node

const { Device, NmtCommand } = require('../../index.js');

/**
 * NMT producer example.
 *
 * This example shows how to configure the device heartbeat and how to
 * change the NMT state of the device.
 *
 * @param {Device} device - Device object.
 */
async function main(device) {
    await new Promise((resolve) => {
        device.od.setHeartbeatProducerTime(20);
        device.start();

        setTimeout(() => {
            // Enter NmtState.OPERATIONAL. A local command changes only
            // this device. To command other nodes, use for example
            // device.nmt.startNode(nodeId), or startNode(0) for all nodes.
            device.nmt.sendInternalCommand(NmtCommand.ENTER_OPERATIONAL);

            setTimeout(() => {
                // Enter NmtState.STOPPED
                device.nmt.sendInternalCommand(NmtCommand.ENTER_STOPPED);
                device.stop();
                resolve();
            }, 100);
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

module.exports = exports = main;
