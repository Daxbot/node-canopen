#!/usr/bin/env node

/**
 * Pair nmt_master: the CANopenNode NMT master and the node-canopen NMT
 * slave.
 *
 * canopend 0x0B sends each node control command with the gateway, to the
 * device 0x0A and to all nodes. After each command, the script checks the
 * state of the device, and the state that the heartbeat consumer of
 * canopend logs. At the end the device stops its heartbeat, and canopend
 * must send a heartbeat consumer EMCY.
 */

const { NmtState } = require('../../index.js');
const {
    NODE_ID, CANOPEND_ID, Canopend, openDevice, poll, run, waitEvent,
} = require('./common');

const N = `0x${NODE_ID.toString(16)}`;
const C = `0x${CANOPEND_ID.toString(16)}`;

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
    od.setHeartbeatProducerTime(100);
    od.addEmcyConsumer(0x80 + CANOPEND_ID);
    device.start();

    const canopend = await Canopend.start({ name: 'nmt_master' });
    atExit(() => canopend.stop());
    const gw = (cmd) => canopend.command(cmd);

    // canopend consumes the heartbeat of the device, with a 500 ms time.
    const consumer = (0x0A << 16) | 500;
    await report.attempt('hb_consumer_config', async () => {
        const res = await gw(`${C} w 0x1016 1 u32 0x${consumer.toString(16)}`);
        report.check('hb_consumer_config', res === 'OK', res);
    });

    /**
     * Send one NMT command, then check the state of the device and the
     * state that canopend logs.
     *
     * @param {string} name - check name.
     * @param {string} command - gateway command.
     * @param {number} want - expected NMT state of the device.
     * @param {boolean} [logged] - canopend logs a new remote state.
     */
    async function step(name, command, want, logged = true) {
        const from = canopend.lines.length;
        const res = await gw(command);
        report.check(`${name}.response`, res === 'OK', res);

        await poll(() => (device.nmt.state === want ? want : undefined), 2000);
        report.equal(`${name}.state`, names[device.nmt.state], names[want]);

        if (logged) {
            const pattern = new RegExp('Remote node ID = 0x0A .*'
            + `NMT state changed to: "${names[want]}"`);
            const m = await canopend.waitLog(pattern, { from, ms: 2000 });
            report.check(`${name}.hb_consumer`, Boolean(m),
                m ? m[0] : `no log line for ${names[want]}`);
        }
    }

    await step('start', `${N} start`, NmtState.OPERATIONAL);
    await step('stop', `${N} stop`, NmtState.STOPPED);
    await step('preop', `${N} preop`, NmtState.PRE_OPERATIONAL);
    await step('start_all', '0 start', NmtState.OPERATIONAL);

    // After a reset, the device sends a boot-up message and enters
    // PRE-OPERATIONAL.
    for (const [name, command] of [
        ['reset_comm', `${N} reset comm`],
        ['reset_node', `${N} reset node`],
    ]) {
        await step(`${name}.before`, `${N} start`, NmtState.OPERATIONAL,
            device.nmt.state !== NmtState.OPERATIONAL);
        const bootUp = waitEvent(device, 'message',
            ({ id, data }) => id === 0x700 + NODE_ID && data[0] === 0);
        await step(name, command, NmtState.PRE_OPERATIONAL);
        report.check(`${name}.boot_up`, Boolean(await bootUp));
    }

    // The heartbeat consumer of canopend reports a time-out with an EMCY.
    // canopend also sends EMCY 0x8130 when the device resets, and then an
    // error reset (code 0). Wait for the error reset of the last reset.
    await waitEvent(device.emcy, 'emergency', ({ em }) => em.code === 0);
    const emcy = waitEvent(device.emcy, 'emergency',
        ({ cobId, em }) => cobId === 0x80 + CANOPEND_ID && em.code !== 0);
    od.setHeartbeatProducerTime(0);
    const e = await emcy;
    report.check('hb_consumer_timeout.emcy', e && e.em.code === 0x8130,
        e ? `code=0x${e.em.code.toString(16)}` : 'no EMCY');

    // A command to canopend itself.
    await report.attempt('self_stop', async () => {
        const from = canopend.lines.length;
        const res = await gw(`${C} stop`);
        report.check('self_stop.response', res === 'OK', res);
        const m = await canopend.waitLog(/NMT state changed to: "stopped"/,
            { from, ms: 2000 });
        report.check('self_stop.state', Boolean(m));
    });
});
