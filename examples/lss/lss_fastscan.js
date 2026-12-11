#!/usr/bin/env node

const { Device, LssMode } = require('../../index.js');

/* eslint no-console: "off", "no-constant-condition": "off" */

/**
 * LSS fastscan example.
 *
 * This example shows how to configure a network that contains multiple LSS
 * slaves with LSS Fastscan. Call it again for each node, until no node is
 * found.
 *
 * @param {Device} device - Device object.
 * @param {number} nodeId - node-ID to assign.
 * @param {object} [options] - options for Lss#fastscan.
 */
async function main(device, nodeId = 0x20, options = {}) {
    // Set exactly 1 node into configuration mode. The LSS master waits
    // the complete time-out for each message of the scan, so a scan of
    // all four parts of the LSS address takes about 130 time-outs. To
    // make the scan shorter, give the values that you know, for example
    // fastscan({ vendorId: 0x1234 }).
    const result = await device.lss.fastscan(options);
    if (result === null) {
        console.log('All nodes configured!');
        return;
    }

    console.log('Node found:');
    console.log(`  Vendor id: 0x${result.vendorId.toString(16)}`);
    console.log(`  Product code: 0x${result.productCode.toString(16)}`);
    console.log(`  Revision number: 0x${result.revisionNumber.toString(16)}`);
    console.log(`  Serial number: 0x${result.serialNumber.toString(16)}`);

    // Set the new node-ID.
    console.log(`Setting node-ID 0x${nodeId.toString(16)}`);
    await device.lss.configureNodeId(nodeId);

    // Switch the selected node into operation mode.
    device.lss.switchModeGlobal(LssMode.OPERATION);
}

if (require.main === module) {
    // Connect the Device with a socketcan RawChannel object.
    const can = require('socketcan');
    const channel = can.createRawChannel('can0');
    const device = new Device({
        enableLss: true,
        send: (m) => channel.send(m),
    });

    channel.addListener('onMessage', (m) => device.receive(m));
    channel.start();

    main(device).then(() => channel.stop());
}

module.exports = exports = main;
