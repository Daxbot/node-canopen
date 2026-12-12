#!/usr/bin/env node

const { Device, NmtState } = require('../../index.js');

/* eslint no-console: "off" */

/**
 * Get the name of an NMT state.
 *
 * @param {NmtState} state - NMT state.
 * @returns {string} name of the state.
 */
function stateName(state) {
    return Object.keys(NmtState).find((key) => NmtState[key] === state);
}

/**
 * NMT master example.
 *
 * This example shows how to command the NMT state of another node, and how
 * to read that state from the heartbeat of the node.
 *
 * @param {Device} device - Device object.
 * @param {number} nodeId - node-ID of the NMT slave.
 */
async function main(device, nodeId) {
    // The NMT state of a node comes from its heartbeat, so the device must
    // have a heartbeat consumer for the node.
    device.od.addHeartbeatConsumer(nodeId, 200);

    device.nmt.addListener('bootUp', (event) => {
        console.log('Boot-up of node 0x' + event.nodeId.toString(16));
    });

    device.start();

    // Wait for the next heartbeat of the node. If none arrives, the
    // promise rejects with the code ERR_NMT_TIMEOUT. The boot-up message
    // has the state INITIALIZING, so wait for the heartbeat after it.
    const nextState = async () => {
        let state = NmtState.INITIALIZING;
        while (state === NmtState.INITIALIZING) {
            state = await device.nmt.getNodeState(
                nodeId, { timeout: 1000 });
        }

        console.log(`Node 0x${nodeId.toString(16)} is ${stateName(state)}`);
    };

    try {
        await nextState();

        // The node control services take a node-ID. The node-ID 0 commands
        // all nodes, and then also changes the state of this device.
        device.nmt.startNode(nodeId);
        await nextState();

        device.nmt.enterPreOperational(nodeId);
        await nextState();

        device.nmt.stopNode(nodeId);
        await nextState();
    }
    finally {
        device.stop();
    }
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

    main(device, 0xA).finally(() => channel.stop());
}

module.exports = main;
