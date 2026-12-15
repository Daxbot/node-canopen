#!/usr/bin/env node

/* eslint no-console: "off" */

/**
 * Peer for test A (python SdoClient) and test J (python NodeScanner).
 *
 * The device is an SDO server with the dictionary of test_od.js. The
 * script also writes that dictionary to OUT/node_sdo_server.eds, which
 * test A reads with import_od.
 *
 * Usage: sdo_server.js [nodeId]   (default 0x0A)
 */

const { buildOd } = require('../test_od');
const { openDevice, writeEds, runUntilStopped } = require('../common');

const nodeId = Number(process.argv[2] || 0x0A);
const clientId = 0x0B;

const od = buildOd();
writeEds(od, 'node_sdo_server.eds');
od.addSdoServerParameter(clientId, 0x580 | nodeId, 0x600 | nodeId);

const { device, close } = openDevice({ nodeId, od });
device.start();
console.log(`READY sdo_server node 0x${nodeId.toString(16)}`);
runUntilStopped(close);
