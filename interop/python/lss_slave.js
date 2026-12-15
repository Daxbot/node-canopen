#!/usr/bin/env node

/* eslint no-console: "off" */

/**
 * Peer for test H (python LssMaster).
 *
 * Mode "unconfigured": the device has no node-ID and waits for an LSS
 * master. Mode "configured": the device has the node-ID 0x0A. Both have
 * the LSS address 0x1234, 0x5678, 0x0102, 0xABCD0001 and a 100 ms
 * heartbeat. The device accepts each bit timing and store service.
 *
 * Usage: lss_slave.js unconfigured|configured
 */

const { openDevice, runUntilStopped } = require('../common');

const mode = process.argv[2];
if (mode !== 'unconfigured' && mode !== 'configured') {
    console.error('usage: lss_slave.js unconfigured|configured');
    process.exit(2);
}

const { device, close } = openDevice({
    nodeId: mode === 'configured' ? 0x0A : undefined,
    enableLss: true,
});

device.od.setIdentity({
    vendorId: 0x1234,
    productCode: 0x5678,
    revisionNumber: 0x0102,
    serialNumber: 0xABCD0001,
}, { saveDefault: true });
device.od.setHeartbeatProducerTime(100, { saveDefault: true });

device.lssSlave.addListener('changeMode', (lssMode) => {
    console.log(`INFO changeMode ${lssMode}`);
});
device.lssSlave.addListener('changeNodeId', (nodeId) => {
    console.log(`INFO changeNodeId 0x${nodeId.toString(16)}`);
});
device.lssSlave.addListener('changeBitTiming', ({ bitRate }) => {
    console.log(`INFO changeBitTiming ${bitRate} kbit/s`);
});
device.lssSlave.addListener('activateBitTiming', ({ bitRate, switchDelay }) => {
    console.log(`INFO activateBitTiming ${bitRate} kbit/s `
        + `delay ${switchDelay} ms`);
});
device.lssSlave.addListener('storeConfiguration', ({ nodeId, bitRate }) => {
    console.log(`INFO storeConfiguration node-ID ${nodeId} `
        + `bit rate ${bitRate}`);
});

device.start();
console.log(`READY lss_slave ${mode}`);
runUntilStopped(close);
