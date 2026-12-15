#!/usr/bin/env node

/**
 * Pair sdo_client: the CANopenNode SDO client and the node-canopen SDO
 * server.
 *
 * The device 0x0A serves the dictionary of interop/node/test_od.js.
 * canopend 0x0B reads and writes it with gateway commands, with
 * expedited, segmented and block transfers. The script compares the
 * values on both sides and the abort codes of refused transfers.
 */

const { buildOd } = require('../node/test_od');
const {
    NODE_ID, CANOPEND_ID, Canopend, openDevice, run,
} = require('./common');

const N = `0x${NODE_ID.toString(16)}`;

// Index, gateway data type, response text.
const reads = [
    [0x2000, 'b', '1'],
    [0x2001, 'i8', '-100'],
    [0x2002, 'i16', '-30000'],
    [0x2003, 'hex', '00 EE 85'], // INTEGER24 -8000000
    [0x2004, 'i32', '-2000000000'],
    [0x2008, 'i64', '-9000000000000000000'],
    [0x2009, 'u8', '200'],
    [0x200A, 'u16', '60000'],
    [0x200C, 'u32', '4000000000'],
    [0x2010, 'u64', '18000000000000000000'],
    [0x2011, 'r32', '1.5'],
    [0x2012, 'r64', '-2.25e+100'],
    [0x2013, 'vs', '"Hello interop"'],
    [0x2014, 'os', Buffer.from([1, 2, 3, 4, 5]).toString('base64')],
    [0x2015, 'us', Buffer.from('Uni', 'utf16le').toString('base64')],
    [0x2100, 'u32', '305419896'],
    [0x2102, 'u16', '48879'],
];

// Index, gateway data type, value text, value in the node dictionary.
const writes = [
    [0x2000, 'b', '0', false],
    [0x2001, 'i8', '99', 99],
    [0x2002, 'i16', '-1234', -1234],
    [0x2003, 'hex', '40 42 0F', 1000000], // INTEGER24
    [0x2004, 'i32', '123456789', 123456789],
    [0x2008, 'i64', '1234567890123456789', 1234567890123456789n],
    [0x2009, 'u8', '1', 1],
    [0x200A, 'u16', '2', 2],
    [0x200C, 'u32', '4294967295', 4294967295],
    [0x2010, 'u64', '18446744073709551615', 18446744073709551615n],
    [0x2011, 'r32', '-0.25', -0.25],
    // The gateway reads an r64 value with strtof, so the value must fit
    // in a REAL32.
    [0x2012, 'r64', '-1048576.5', -1048576.5],
    [0x2013, 'vs', '"A much longer string for a segmented transfer"',
        'A much longer string for a segmented transfer'],
    [0x2014, 'os', Buffer.from('deadbeefcafe', 'hex').toString('base64'),
        Buffer.from('deadbeefcafe', 'hex')],
    [0x2015, 'us', Buffer.from('Unicode ok', 'utf16le').toString('base64'),
        'Unicode ok'],
];

// Name, command after the node-ID, abort code.
const refused = [
    ['read_write_only', 'r 0x2101 0 u32', '0x06010001'],
    ['write_read_only', 'w 0x2100 0 u32 5', '0x06010002'],
    ['write_constant', 'w 0x2102 0 u16 5', '0x06010002'],
    ['no_object', 'r 0x5FFF 0 u8', '0x06020000'],
    ['no_sub_index', 'r 0x2300 9 u16', '0x06090011'],
    ['too_high', 'w 0x2400 0 u8 25', '0x06090031'],
    ['too_low', 'w 0x2400 0 u8 5', '0x06090032'],
    ['too_long', 'w 0x2009 0 u16 5', '0x06070012'],
];

run(async (report, atExit) => {
    const od = buildOd();
    od.addSdoServerParameter(CANOPEND_ID, 0x580 | NODE_ID, 0x600 | NODE_ID);
    const { device, close } = openDevice({ nodeId: NODE_ID, od });
    atExit(close);

    // The command specifier of each SDO response that the server sends.
    const responses = [];
    device.on('message', ({ id, data }) => {
        if (id === (0x580 | NODE_ID))
            responses.push(data[0] >> 5);
    });
    device.start();

    const canopend = await Canopend.start({ name: 'sdo_client' });
    atExit(() => canopend.stop());
    const gw = (cmd) => canopend.command(`${N} ${cmd}`);

    for (const [index, type, want] of reads) {
        const name = `upload.0x${index.toString(16)}`;
        await report.attempt(name, async () => {
            report.equal(name, await gw(`r 0x${index.toString(16)} 0 ${type}`),
                want);
        });
    }

    for (const [index, type, text, want] of writes) {
        const name = `download.0x${index.toString(16)}`;
        await report.attempt(name, async () => {
            const res = await gw(`w 0x${index.toString(16)} 0 ${type} ${text}`);
            if (report.check(`${name}.response`, res === 'OK', res))
                report.equal(name, od.getValue(index, 0), want);
        });
    }

    for (const [name, cmd, code] of refused) {
        await report.attempt(`abort.${name}`, async () => {
            const res = await gw(cmd);
            report.check(`abort.${name}`, res.startsWith(`ERROR:${code}`), res);
        });
    }

    // 2048 bytes from 0x2200 and 3000 bytes to 0x2201, first with
    // segmented transfers, then with block transfers. The gateway encodes
    // a DOMAIN with base64.
    const big = Buffer.alloc(3000);
    for (let i = 0; i < big.length; ++i)
        big[i] = (i * 7) & 0xFF;

    for (const block of [false, true]) {
        const mode = block ? 'block' : 'segmented';
        await canopend.command(`set sdo_block ${block ? 1 : 0}`);

        await report.attempt(`${mode}_upload`, async () => {
            responses.length = 0;
            const res = await gw('r 0x2200 0 d');
            report.equal(`${mode}_upload.0x2200`,
                Buffer.from(res, 'base64'), od.getEntry(0x2200).raw);
            report.equal(`${mode}_upload.protocol`, responses[0],
                block ? 6 : 2);
        });

        await report.attempt(`${mode}_download`, async () => {
            responses.length = 0;
            const data = Buffer.from(big.map((b) => b ^ (block ? 0xFF : 0)));
            const res = await gw(`w 0x2201 0 d ${data.toString('base64')}`);
            report.check(`${mode}_download.response`, res === 'OK', res);
            report.equal(`${mode}_download.0x2201`,
                od.getEntry(0x2201).raw, data);
            report.equal(`${mode}_download.protocol`, responses[0],
                block ? 5 : 3);
        });
    }

});
