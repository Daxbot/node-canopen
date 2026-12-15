#!/usr/bin/env node

/* eslint no-console: "off" */

/**
 * Peer for test C2 (python LocalNode NmtSlave).
 *
 * The device 0x0A is the NMT master of the python node 0x0B. It sends each
 * node control command, and after each one waits for the new state in the
 * heartbeat of the python node. The last command is a stop that follows a
 * reset node command, which ends the python script.
 *
 * Usage: nmt_master.js
 */

const { NmtState } = require('../../index.js');
const { openDevice } = require('../common');

const nodeId = 0x0A;
const slaveId = 0x0B;

const names = {
    [NmtState.INITIALIZING]: 'INITIALIZING',
    [NmtState.PRE_OPERATIONAL]: 'PRE-OPERATIONAL',
    [NmtState.OPERATIONAL]: 'OPERATIONAL',
    [NmtState.STOPPED]: 'STOPPED',
};

let failed = 0;

const { device, close } = openDevice({ nodeId });
device.od.addHeartbeatConsumer(slaveId, 500);

/**
 * Wait until the heartbeat of the slave has a state.
 *
 * @param {number} want - NMT state.
 * @param {number} seconds - time limit.
 * @returns {Promise<number | null>} the last state, or null if none.
 */
async function waitState(want, seconds) {
    const end = Date.now() + seconds * 1000;
    let state = null;
    while (Date.now() < end) {
        try {
            state = await device.nmt.getNodeState(slaveId, { timeout: 500 });
        }
        catch {
            continue;
        }
        if (state === want)
            break;
    }
    return state;
}

/**
 * Send one command and check the state that follows.
 *
 * @param {string} name - check name.
 * @param {function(number): void} command - NMT service.
 * @param {number} want - expected NMT state.
 */
async function step(name, command, want) {
    command.call(device.nmt, slaveId);
    const state = await waitState(want, 2);
    const ok = state === want;
    if (!ok)
        failed += 1;
    console.log(`${ok ? 'PASS' : 'FAIL'} node.state_after_${name} `
        + `state=${names[state] || state} expected=${names[want]}`);
}

/** Run the command sequence. */
async function main() {
    const first = await waitState(NmtState.PRE_OPERATIONAL, 15);
    if (first !== NmtState.PRE_OPERATIONAL) {
        failed += 1;
        console.log('FAIL node.slave_heartbeat no heartbeat from 0x0B');
        return;
    }

    const { nmt } = device;
    await step('start', nmt.startNode, NmtState.OPERATIONAL);
    await step('stop', nmt.stopNode, NmtState.STOPPED);
    await step('preop', nmt.enterPreOperational, NmtState.PRE_OPERATIONAL);
    await step('start2', nmt.startNode, NmtState.OPERATIONAL);
    await step('reset_comm', nmt.resetCommunication,
        NmtState.PRE_OPERATIONAL);
    await step('start3', nmt.startNode, NmtState.OPERATIONAL);
    await step('reset_node', nmt.resetNode, NmtState.PRE_OPERATIONAL);

    // The python node stops its heartbeat after this command, so do not
    // wait for the state.
    nmt.stopNode(slaveId);
}

device.start();
console.log('READY nmt_master');

main().then(() => {
    console.log(`SUMMARY node failed=${failed}`);
    setTimeout(() => {
        close();
        process.exit(failed ? 1 : 0);
    }, 500);
});
