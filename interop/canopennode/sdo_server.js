#!/usr/bin/env node

/**
 * Pair sdo_server: the CANopenNode SDO server and the node-canopen SDO
 * client.
 *
 * The device 0x0A reads the EDS file of canopend 0x0B, and maps it with
 * Device.mapRemoteNode(). It uploads each readable entry and compares the
 * value with the default value of the file. Then it downloads new values
 * with expedited, segmented and block transfers, and canopend reads its
 * own dictionary with gateway commands. It also checks the abort codes of
 * refused transfers.
 */

const {
    AccessType, DataType, ObjectDictionary, ObjectType, SdoError,
} = require('../../index.js');
const {
    NODE_ID, CANOPEND_ID, CANOPEND_EDS, Canopend, openDevice, run,
} = require('./common');

const C = `0x${CANOPEND_ID.toString(16)}`;

// Entries that canopend changes at run time. canopend starts with no
// storage files, so it reports an error: 0x1001 and 0x1003 have the error.
const changing = new Set([0x1001, 0x1003]);

// Index, data type, value, gateway data type, gateway text.
const writes = [
    [0x2000, DataType.BOOLEAN, false, 'b', '0'],
    [0x2001, DataType.INTEGER8, 99, 'i8', '99'],
    [0x2002, DataType.INTEGER16, -1234, 'i16', '-1234'],
    [0x2004, DataType.INTEGER32, 123456789, 'i32', '123456789'],
    [0x2008, DataType.INTEGER64, 1234567890123456789n, 'i64',
        '1234567890123456789'],
    [0x2009, DataType.UNSIGNED8, 1, 'u8', '1'],
    [0x200A, DataType.UNSIGNED16, 2, 'u16', '2'],
    [0x200C, DataType.UNSIGNED32, 4294967295, 'u32', '4294967295'],
    [0x2010, DataType.UNSIGNED64, 18446744073709551615n, 'u64',
        '18446744073709551615'],
    [0x2011, DataType.REAL32, -0.25, 'r32', '-0.25'],
    [0x2012, DataType.REAL64, 3.5e-200, 'r64', '3.5e-200'],
    [0x2013, DataType.VISIBLE_STRING, 'A string of 32 characters ......',
        'vs', '"A string of 32 characters ......"'],
    [0x2014, DataType.OCTET_STRING, Buffer.from('cafe0102ff', 'hex'), 'os',
        Buffer.from('cafe0102ff', 'hex').toString('base64')],
];

// Name, download arguments, abort code.
const refused = [
    ['write_read_only', { index: 0x2100, dataType: DataType.UNSIGNED32,
        data: 5 }, 0x06010002],
    ['write_constant', { index: 0x2102, dataType: DataType.UNSIGNED16,
        data: 5 }, 0x06010002],
    ['no_object', { index: 0x5FFF, dataType: DataType.UNSIGNED8, data: 1 },
        0x06020000],
    ['no_sub_index', { index: 0x2300, subIndex: 9,
        dataType: DataType.UNSIGNED16, data: 1 }, 0x06090011],
    ['too_long', { index: 0x2009, dataType: DataType.UNSIGNED16, data: 5 },
        0x06070012],
    ['string_too_long', { index: 0x2013, dataType: DataType.VISIBLE_STRING,
        data: 'x'.repeat(33) }, 0x06070012],
];

/**
 * List the readable VAR objects and sub-objects of a dictionary.
 *
 * @param {ObjectDictionary} od - the dictionary.
 * @returns {Array<object>} the DataObjects.
 */
function readable(od) {
    const list = [];
    const add = (obj) => {
        if (obj.objectType === ObjectType.VAR
            && obj.accessType !== AccessType.WRITE_ONLY)
            list.push(obj);
    };

    for (const entry of od.values()) {
        if (entry.subNumber) {
            for (let i = 0; i < 256; ++i) {
                const sub = entry.at(i);
                if (sub)
                    add(sub);
            }
        }
        else {
            add(entry);
        }
    }
    return list;
}

run(async (report, atExit) => {
    const remote = ObjectDictionary.fromFile(CANOPEND_EDS);

    const { device, close } = openDevice({ nodeId: NODE_ID });
    atExit(close);
    device.mapRemoteNode({ nodeId: CANOPEND_ID, od: remote, skipPdo: true });

    // The command specifier of each SDO response that canopend sends.
    const responses = [];
    const receive = device.receive.bind(device);
    device.receive = (frame) => {
        if (frame.id === (0x580 | CANOPEND_ID))
            responses.push(frame.data[0] >> 5);
        receive(frame);
    };
    device.start();

    const canopend = await Canopend.start({ name: 'sdo_server' });
    atExit(() => canopend.stop());
    const sdo = device.sdoClient;
    const base = { nodeId: CANOPEND_ID, timeout: 2000 };

    // Each readable entry of the EDS file has its default value.
    const objects = readable(remote).filter((o) => !changing.has(o.index));
    let same = 0;
    for (const obj of objects) {
        const name = `eds_default.${obj.key}`;
        await report.attempt(name, async () => {
            const value = await sdo.upload({
                ...base,
                index: obj.index,
                subIndex: obj.subIndex ?? 0,
                dataType: obj.dataType,
            });
            const text = (v) => (Buffer.isBuffer(v) ? v.toString('hex')
                : String(v));
            if (text(value) === text(obj.value))
                same += 1;
            else
                report.equal(name, value, obj.value);
        });
    }
    report.check('eds_default', same === objects.length,
        `${same} of ${objects.length} entries`);

    for (const [index, dataType, data, type, want] of writes) {
        const name = `download.0x${index.toString(16)}`;
        await report.attempt(name, async () => {
            await sdo.download({ ...base, index, dataType, data });
            report.equal(name,
                await canopend.command(
                    `${C} r 0x${index.toString(16)} 0 ${type}`),
                want);
            report.equal(`${name}.upload`,
                await sdo.upload({ ...base, index, dataType }), data);
        });
    }

    for (const [name, args, code] of refused) {
        await report.attempt(`abort.${name}`, async () => {
            try {
                await sdo.download({ ...base, ...args });
                report.check(`abort.${name}`, false, 'no abort');
            }
            catch (e) {
                report.check(`abort.${name}`,
                    e instanceof SdoError && e.code === code,
                    `code=0x${(e.code >>> 0).toString(16)}`);
            }
        });
    }

    // 0x2200 is a VISIBLE_STRING of up to 1000 characters. Each mode
    // writes a new text, and then reads it back.
    await report.attempt('upload.0x2200', async () => {
        report.equal('upload.0x2200', await sdo.upload({
            ...base, index: 0x2200, dataType: DataType.VISIBLE_STRING,
        }), remote.getEntry(0x2200).value);
    });

    for (const block of [false, true]) {
        const mode = block ? 'block' : 'segmented';
        const args = {
            ...base,
            index: 0x2200,
            dataType: DataType.VISIBLE_STRING,
            blockTransfer: block,
        };
        const text = Array.from({ length: 1000 }, (_, i) =>
            String.fromCharCode(0x61 + ((i + (block ? 3 : 0)) % 26))).join('');

        await report.attempt(`${mode}_download`, async () => {
            responses.length = 0;
            await sdo.download({ ...args, data: text });
            report.equal(`${mode}_download.protocol`, responses[0],
                block ? 5 : 3);
            const back = await canopend.command(`${C} r 0x2200 0 vs`);
            report.equal(`${mode}_download.0x2200`, back, `"${text}"`);
        });

        await report.attempt(`${mode}_upload`, async () => {
            responses.length = 0;
            report.equal(`${mode}_upload.0x2200`, await sdo.upload(args), text);
            report.equal(`${mode}_upload.protocol`, responses[0],
                block ? 6 : 2);
        });
    }
});
