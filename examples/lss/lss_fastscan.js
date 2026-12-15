#!/usr/bin/env node

const { Device, LssMode } = require('../../index.js');

/* eslint no-console: "off" */

/**
 * LSS fastscan example.
 *
 * This example shows how to configure a network that contains multiple LSS
 * slaves with LSS Fastscan. Call it again for each node, until no node is
 * found. It also shows the two LSS identification services.
 *
 * @param {Device} device - Device object.
 * @param {number} nodeId - node-ID to assign.
 * @param {object} [options] - options for LssMaster#fastscan. The example gives
 * the time-out of the options to the other services too.
 */
async function main(device, nodeId = 0x20, options = {}) {
    // LSS identify non-configured remote slave asks if a node has no
    // node-ID. It takes one time-out, and a scan takes many.
    if (!await device.lssMaster.identifyNonConfiguredRemoteSlave(options)) {
        console.log('All nodes configured!');
        return;
    }

    // Set exactly 1 node into configuration mode. The LSS master waits
    // the complete time-out for each message of the scan, so a scan of
    // all four parts of the LSS address takes about 130 time-outs. To
    // make the scan shorter, give the values that you know, for example
    // fastscan({ vendorId: 0x1234 }).
    const result = await device.lssMaster.fastscan(options);
    if (result === null) {
        console.log('All nodes configured!');
        return;
    }

    console.log('Node found:');
    console.log(`  Vendor id: 0x${result.vendorId.toString(16)}`);
    console.log(`  Product code: 0x${result.productCode.toString(16)}`);
    console.log(`  Revision number: 0x${result.revisionNumber.toString(16)}`);
    console.log(`  Serial number: 0x${result.serialNumber.toString(16)}`);

    // LSS identify remote slave asks if a node has an LSS address in a
    // range. This range is all revisions and all serial-numbers of the
    // product, so the node that the scan found answers too.
    const present = await device.lssMaster.identifyRemoteSlave({
        vendorId: result.vendorId,
        productCode: result.productCode,
        revisionNumberLow: 0,
        revisionNumberHigh: 0xFFFFFFFF,
        serialNumberLow: 0,
        serialNumberHigh: 0xFFFFFFFF,
    }, options);
    console.log(`Nodes of this product are on the bus: ${present}`);

    // Set the new node-ID.
    console.log(`Setting node-ID 0x${nodeId.toString(16)}`);
    await device.lssMaster.configureNodeId(nodeId);

    // Switch the selected node into operation mode.
    device.lssMaster.switchModeGlobal(LssMode.OPERATION);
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

module.exports = main;
