#!/usr/bin/env node

/**
 * Pair lss_slave: the CANopenNode LSS slave and the node-canopen LSS
 * master.
 *
 * canopend starts without a node-ID (-i 0xFF). The device 0x0A finds it
 * with Fastscan, inquires its LSS address, and configures and stores the
 * node-ID 0x0B. canopend has no bit timing service, because a SocketCAN
 * program cannot change the bit rate. After the switch to the waiting
 * state, canopend must boot with the new node-ID. Then the device selects canopend with
 * switch state selective, and checks that canopend refuses a node-ID that
 * is not valid.
 */

const { LssError, LssMode } = require('../../index.js');
const {
    NODE_ID, CANOPEND_ID, Canopend, openDevice, run, waitEvent,
} = require('./common');

// The identity in the EDS file of canopend.
const identity = {
    vendorId: 0x4321,
    productCode: 0x8765,
    revisionNumber: 0x0201,
    serialNumber: 0xDCBA0001,
};

run(async (report, atExit) => {
    const { device, close } = openDevice({ nodeId: NODE_ID });
    atExit(close);
    device.start();
    const lss = device.lssMaster;
    lss.changeTimeout(50);

    const canopend = await Canopend.start({ name: 'lss_slave', nodeId: 0xFF });
    atExit(() => canopend.stop());
    await canopend.waitLog(/node-id not initialized/);

    await report.attempt('fastscan', async () => {
        const found = await lss.fastscan({ timeout: 20 });
        report.equal('fastscan', found, identity);
    });

    await report.attempt('inquire', async () => {
        report.equal('inquire_address', await lss.inquireLssAddress(),
            identity);
        report.equal('inquire_node_id', await lss.inquireNodeId(), 0xFF);
    });

    await report.attempt('configure_node_id', async () => {
        await lss.configureNodeId(CANOPEND_ID);
        report.check('configure_node_id', true);
    });

    await report.attempt('store', async () => {
        await lss.storeConfiguration();
        report.check('store', true);
    });

    // The new node-ID becomes active after the switch to waiting.
    const bootUp = waitEvent(device.nmt, 'bootUp',
        ({ nodeId }) => nodeId === CANOPEND_ID);
    lss.switchModeGlobal(LssMode.OPERATION);
    report.check('boot_up', Boolean(await bootUp));
    const m = await canopend.waitLog(
        /Node ID = 0x0B, communication reset/);
    report.check('boot_up.log', Boolean(m));

    await report.attempt('switch_selective', async () => {
        await lss.switchModeSelective(identity);
        report.equal('switch_selective.node_id', await lss.inquireNodeId(),
            CANOPEND_ID);
    });

    // CiA 305: the slave refuses a node-ID outside 1-127 and 255.
    await report.attempt('configure_node_id.invalid', async () => {
        try {
            await lss.configureNodeId(0x80);
            report.check('configure_node_id.invalid', false, 'no error');
        }
        catch (e) {
            report.check('configure_node_id.invalid', e instanceof LssError,
                `${e.name}: ${e.message}`);
        }
    });

    lss.switchModeGlobal(LssMode.OPERATION);
});
