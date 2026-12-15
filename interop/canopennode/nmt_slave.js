#!/usr/bin/env node

/**
 * Pair nmt_slave: the CANopenNode NMT slave and the node-canopen NMT
 * master.
 *
 * The device 0x0A sets the heartbeat producer of canopend 0x0B with SDO,
 * and sends each node control command to it. canopend starts with stored
 * parameters, so it enters OPERATIONAL itself after the boot-up. After each command, the
 * script checks the state in the heartbeat of canopend and in the log of
 * canopend. The NMT command reset node ends canopend, because canopend
 * does an application reset by ending the program. Then the heartbeat
 * consumer of the device must report a time-out.
 */

const { DataType, NmtState } = require('../../index.js');
const {
    NODE_ID, CANOPEND_ID, Canopend, delay, openDevice, run, waitEvent,
} = require('./common');

const names = {
    [NmtState.INITIALIZING]: 'initializing',
    [NmtState.PRE_OPERATIONAL]: 'pre-operational',
    [NmtState.OPERATIONAL]: 'operational',
    [NmtState.STOPPED]: 'stopped',
};

run(async (report, atExit) => {
    const { device, close } = openDevice({ nodeId: NODE_ID });
    atExit(close);
    const od = device.od;
    od.addSdoClientParameter(CANOPEND_ID, 0x600 + CANOPEND_ID,
        0x580 + CANOPEND_ID);
    od.addHeartbeatConsumer(CANOPEND_ID, 500);
    device.start();

    // canopend sends a boot-up message when it starts.
    const firstBootUp = waitEvent(device.nmt, 'bootUp',
        ({ nodeId }) => nodeId === CANOPEND_ID);
    const canopend = await Canopend.start({ name: 'nmt_slave' });
    atExit(() => canopend.stop());
    report.check('boot_up', Boolean(await firstBootUp));

    await report.attempt('hb_producer_config', async () => {
        await device.sdoClient.download({
            nodeId: CANOPEND_ID,
            index: 0x1017,
            dataType: DataType.UNSIGNED16,
            data: 100,
        });
        const state = await device.nmt.getNodeState(CANOPEND_ID,
            { timeout: 1000 });
        // canopend has stored parameters and no error, so it enters
        // OPERATIONAL itself after the boot-up.
        report.equal('hb_producer_config', names[state],
            names[NmtState.OPERATIONAL]);
    });

    /**
     * Wait until the heartbeat of canopend has a state.
     *
     * @param {number} want - NMT state.
     * @returns {Promise<number | null>} the last state.
     */
    async function heartbeatState(want) {
        const end = Date.now() + 2000;
        let state = null;
        while (Date.now() < end) {
            try {
                state = await device.nmt.getNodeState(CANOPEND_ID,
                    { timeout: 500 });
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
     * Send one NMT command, then check the state of canopend.
     *
     * @param {string} name - check name.
     * @param {function(): void} command - sends the command.
     * @param {number} want - expected NMT state.
     */
    async function step(name, command, want) {
        const from = canopend.lines.length;
        command();
        report.equal(`${name}.heartbeat`, names[await heartbeatState(want)],
            names[want]);
        const m = await canopend.waitLog(
            new RegExp(`CANopen NMT state changed to: "${names[want]}"`),
            { from, ms: 2000 });
        report.check(`${name}.log`, Boolean(m));
    }

    const { nmt } = device;
    await step('stop', () => nmt.stopNode(CANOPEND_ID), NmtState.STOPPED);
    await step('preop', () => nmt.enterPreOperational(CANOPEND_ID),
        NmtState.PRE_OPERATIONAL);
    await step('start', () => nmt.startNode(CANOPEND_ID),
        NmtState.OPERATIONAL);
    await step('stop_all', () => nmt.stopNode(0), NmtState.STOPPED);
    await step('start_all', () => nmt.startNode(0), NmtState.OPERATIONAL);

    // After a communication reset, canopend sends a boot-up message and
    // enters OPERATIONAL again. The command goes to canopend only, because
    // the device itself also gets a command for all nodes.
    const bootUp = waitEvent(device.nmt, 'bootUp',
        ({ nodeId }) => nodeId === CANOPEND_ID);
    await step('preop2', () => nmt.enterPreOperational(CANOPEND_ID),
        NmtState.PRE_OPERATIONAL);
    await step('reset_comm', () => nmt.resetCommunication(CANOPEND_ID),
        NmtState.OPERATIONAL);
    report.check('reset_comm.boot_up', Boolean(await bootUp));

    // Reset node ends canopend. The heartbeat consumer of the device then
    // reports a time-out.
    const timeout = waitEvent(nmt, 'heartbeatEvent',
        (e) => e.nodeId === CANOPEND_ID && e.reason === 'timeout'
            && e.state === 'occurred', 3000);
    nmt.resetNode(CANOPEND_ID);
    const code = await Promise.race([canopend.exited,
        delay(3000).then(() => 'running')]);
    report.equal('reset_node.exit', code, 0);
    report.check('hb_consumer_timeout', Boolean(await timeout));
});
