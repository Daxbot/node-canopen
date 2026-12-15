#!/usr/bin/env node

/**
 * Pair lss_master: the CANopenNode LSS master and the node-canopen LSS
 * slave.
 *
 * The device has no node-ID. canopend 0x0B finds it with Fastscan,
 * inquires its LSS address, and configures the node-ID 0x0C and the bit
 * timing with gateway commands. After the switch to the waiting state,
 * the device must boot with the new node-ID. Then canopend selects the
 * device with switch state selective and activates the bit timing.
 */

const { LssMode } = require('../../index.js');
const { Canopend, openDevice, run, waitEvent } = require('./common');

const identity = {
    vendorId: 0x1234,
    productCode: 0x5678,
    revisionNumber: 0x0102,
    serialNumber: 0xABCD0001,
};
const address = Object.values(identity)
    .map((v) => `0x${v.toString(16).toUpperCase().padStart(8, '0')}`);

run(async (report, atExit) => {
    const { device, close } = openDevice({ enableLss: true });
    atExit(close);
    device.od.setIdentity(identity, { saveDefault: true });
    const slave = device.lssSlave;
    device.start();

    const canopend = await Canopend.start({ name: 'lss_master' });
    atExit(() => canopend.stop());

    /**
     * Send a gateway command and compare the response.
     *
     * @param {string} name - check name.
     * @param {string} command - gateway command.
     * @param {string} want - expected response.
     * @param {number} [ms] - time limit.
     */
    async function step(name, command, want, ms) {
        await report.attempt(name, async () => {
            report.equal(name, await canopend.command(command, ms), want);
        });
    }

    // Fastscan with a 20 ms time-out for each step.
    await step('fastscan', '_lss_fastscan 20', address.join(' '), 30000);
    report.equal('fastscan.mode', slave.mode, LssMode.CONFIGURATION);

    await step('inquire_address', 'lss_inquire_addr', address.join(' '));
    for (let i = 0; i < 4; ++i)
        await step(`inquire_address.${i}`, `lss_inquire_addr ${i}`, address[i]);
    await step('inquire_node_id', 'lss_get_node', '0xFF');

    const nodeId = waitEvent(slave, 'changeNodeId');
    await step('configure_node_id', 'lss_set_node 0x0C', 'OK');
    report.equal('configure_node_id.event', await nodeId, 0x0C);
    await step('inquire_node_id.after', 'lss_get_node', '0x0C');

    const bitTiming = waitEvent(slave, 'changeBitTiming');
    await step('configure_bit_timing', 'lss_conf_bitrate 0 2', 'OK');
    const timing = await bitTiming;
    report.equal('configure_bit_timing.event', timing && timing.bitRate, 500);

    const store = waitEvent(slave, 'storeConfiguration');
    await step('store', 'lss_store', 'OK');
    const stored = await store;
    report.equal('store.event', stored && [stored.nodeId, stored.bitRate],
        [0x0C, 500]);

    // The new node-ID becomes active after the switch to waiting.
    const bootUp = waitEvent(device, 'message',
        ({ id, data }) => id === 0x70C && data[0] === 0);
    await step('switch_global_waiting', 'lss_switch_glob 0', 'OK');
    report.check('boot_up', Boolean(await bootUp));
    report.equal('node_id', device.nodeId, 0x0C);

    const selected = waitEvent(slave, 'changeMode',
        (m) => m === LssMode.CONFIGURATION);
    await step('switch_selective', `lss_switch_sel ${address.join(' ')}`,
        'OK');
    report.check('switch_selective.mode', (await selected) !== undefined);
    await step('switch_selective.node_id', 'lss_get_node', '0x0C');
    await step('switch_selective.waiting', 'lss_switch_glob 0', 'OK');

    // CANopenNode sends activate bit timing only after switch state global
    // to the configuration state.
    //
    // The gateway of CANopenNode v4.1 and older cannot read the command
    // lss_activate_bitrate, because its token buffer is too small. The
    // fix is on the master branch (commit cf85a4c).
    const activate = waitEvent(slave, 'activateBitTiming');
    await step('activate.configuration', 'lss_switch_glob 1', 'OK');
    const res = await canopend.command('lss_activate_bitrate 100');
    if (res.startsWith('ERROR:101')) {
        report.skip('activate', 'the gateway cannot read the command');
    }
    else {
        report.check('activate', res === 'OK', res);
        const active = await activate;
        report.equal('activate.event', active && active.switchDelay, 100);
    }
    await step('activate.waiting', 'lss_switch_glob 0', 'OK');
});
