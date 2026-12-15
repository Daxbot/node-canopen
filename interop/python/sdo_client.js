#!/usr/bin/env node

/* eslint no-console: "off" */

/**
 * Peer for test B (python LocalNode SdoServer).
 *
 * The device 0x0A writes new values to the python node 0x0B with
 * expedited and segmented downloads. The python server has no block
 * download. It also writes values that
 * the server must refuse. Then the device stops, and the python script
 * reads the values that it stored.
 *
 * Usage: sdo_client.js
 */

const { DataType, SdoCode, SdoError } = require('../../index.js');
const { openDevice } = require('../common');

const nodeId = 0x0A;
const serverId = 0x0B;

const writes = [
    [0x2000, DataType.BOOLEAN, false],
    [0x2001, DataType.INTEGER8, 99],
    [0x2002, DataType.INTEGER16, 1234],
    [0x2003, DataType.INTEGER24, 7000000],
    [0x2004, DataType.INTEGER32, 123456789],
    [0x2005, DataType.INTEGER40, 400000000000],
    [0x2006, DataType.INTEGER48, -99999999999999],
    [0x2007, DataType.INTEGER56, 12345678901234567n],
    [0x2008, DataType.INTEGER64, 1234567890123456789n],
    [0x2009, DataType.UNSIGNED8, 1],
    [0x200A, DataType.UNSIGNED16, 2],
    [0x200B, DataType.UNSIGNED24, 3],
    [0x200C, DataType.UNSIGNED32, 4],
    [0x200D, DataType.UNSIGNED40, 5],
    [0x200E, DataType.UNSIGNED48, 6],
    [0x200F, DataType.UNSIGNED56, 7n],
    [0x2010, DataType.UNSIGNED64, 8n],
    [0x2011, DataType.REAL32, -0.25],
    [0x2012, DataType.REAL64, 3.5e-200],
    [0x2013, DataType.VISIBLE_STRING,
        'A much longer string that needs a segmented transfer'],
    [0x2014, DataType.OCTET_STRING, Buffer.from('deadbeefcafe', 'hex')],
    [0x2015, DataType.UNICODE_STRING, 'Unicode ok'],
];

// Writes that the server must refuse with an SDO abort. The python server
// does not check value limits, so the limits of 0x2400 are not tested.
const refused = [
    ['read_only', 0x2100, DataType.UNSIGNED32, 0],
    ['constant', 0x2102, DataType.UNSIGNED16, 0],
];

let failed = 0;

/**
 * Print one result line.
 *
 * @param {string} name - check name.
 * @param {boolean} ok - result.
 * @param {string} [detail] - more text.
 */
function report(name, ok, detail = '') {
    if (!ok)
        failed += 1;
    console.log(`${ok ? 'PASS' : 'FAIL'} node.${name} ${detail}`.trimEnd());
}

/**
 * Poll an SDO upload of 0x1000 until the python node answers.
 *
 * @param {object} device - the Device.
 * @param {number} seconds - time limit.
 * @returns {Promise<boolean>} true if the server answered.
 */
async function waitForServer(device, seconds) {
    const end = Date.now() + seconds * 1000;
    while (Date.now() < end) {
        try {
            await device.sdoClient.upload({
                nodeId: serverId,
                index: 0x1000,
                dataType: DataType.UNSIGNED32,
                timeout: 200,
            });
            return true;
        }
        catch (e) {
            // An abort other than a timeout is an answer.
            if (e instanceof SdoError && e.code !== SdoCode.TIMEOUT)
                return true;
        }
    }
    return false;
}

/**
 * Run the downloads.
 *
 * @param {object} device - the Device.
 */
async function main(device) {
    const sdo = device.sdoClient;
    const base = { nodeId: serverId, timeout: 2000 };

    for (const [index, dataType, data] of writes) {
        const name = `download.0x${index.toString(16)}`;
        try {
            await sdo.download({ ...base, index, dataType, data });
            report(name, true);
        }
        catch (e) {
            report(name, false, `${e.name} ${e.message}`);
        }
    }

    // 3000 bytes with a segmented download.
    const big = Buffer.alloc(3000);
    for (let i = 0; i < big.length; ++i)
        big[i] = (i * 7) & 0xFF;

    try {
        await sdo.download({
            ...base,
            index: 0x2201,
            dataType: DataType.DOMAIN,
            data: big,
        });
        report('segmented_download.0x2201', true);
    }
    catch (e) {
        report('segmented_download.0x2201', false, `${e.name} ${e.message}`);
    }

    for (const [name, index, dataType, data] of refused) {
        try {
            await sdo.download({ ...base, index, dataType, data });
            report(`refused.${name}`, false, 'no abort');
        }
        catch (e) {
            report(`refused.${name}`, e instanceof SdoError,
                `${e.name} ${e.message}`);
        }
    }
}

const { device, close } = openDevice({ nodeId });
device.od.addSdoClientParameter(serverId, 0x600 | serverId, 0x580 | serverId);
device.start();
console.log('READY sdo_client');

waitForServer(device, 15)
    .then((ok) => {
        report('server_reachable', ok);
        return ok ? main(device) : undefined;
    })
    .then(() => {
        console.log(`SUMMARY node failed=${failed}`);
        close();
        process.exit(failed ? 1 : 0);
    });
