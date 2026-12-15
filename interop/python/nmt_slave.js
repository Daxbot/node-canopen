#!/usr/bin/env node

/* eslint no-console: "off" */

/**
 * Peer for test C1 (python NmtMaster).
 *
 * The device 0x0A is an NMT slave with a 100 ms heartbeat, an SDO server,
 * and a heartbeat consumer for the python node 0x0B with a 500 ms time.
 * It writes its dictionary to OUT/node_nmt_slave.eds.
 *
 * When the python heartbeat stops, the consumer must report a time-out.
 * The script prints a FAIL line at exit if it saw no time-out.
 *
 * Usage: nmt_slave.js
 */

const { openDevice, writeEds, runUntilStopped } = require('../common');

const nodeId = 0x0A;
const masterId = 0x0B;

const { device, close } = openDevice({ nodeId });
const od = device.od;
od.addSdoServerParameter(masterId, 0x580 | nodeId, 0x600 | nodeId);
od.setHeartbeatProducerTime(100, { saveDefault: true });
od.addHeartbeatConsumer(masterId, 500, { saveDefault: true });
writeEds(od, 'node_nmt_slave.eds');

let timeouts = 0;
device.nmt.addListener('heartbeatEvent', ({ nodeId: id, state, reason }) => {
    console.log(`INFO heartbeatEvent node=0x${id.toString(16)} `
        + `state=${state} reason=${reason}`);
    if (id === masterId && reason === 'timeout' && state === 'occurred') {
        timeouts += 1;
        if (timeouts === 1)
            console.log('PASS node.hb_consumer_timeout');
    }
});

device.start();
console.log('READY nmt_slave');

runUntilStopped(() => {
    if (timeouts === 0)
        console.log('FAIL node.hb_consumer_timeout no time-out event');
    close();
});
