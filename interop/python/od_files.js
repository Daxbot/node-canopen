#!/usr/bin/env node

/* eslint no-console: "off" */

/**
 * Peer for test I (object dictionary files). No CAN bus is used.
 *
 *   read DIR   Read DIR/py_full_patched.eds and .dcf, which python wrote
 *              with test_i_od_files.py export, and compare each entry with
 *              DIR/py_expected.json. The raw py_full files have values that
 *              CiA 306 does not allow, such as 0x-64, so the script only
 *              reports what it does with them.
 *   write DIR  Write DIR/node_full.eds and DIR/node_full.dcf, each with a
 *              JSON sidecar that test_i_od_files.py import compares with.
 *
 * Usage: od_files.js read|write DIR
 */

const fs = require('fs');
const path = require('path');
const { serializeEds } = require('canopen-eds');
const {
    AccessType, DataType, ObjectDictionary, ObjectType,
} = require('../../index.js');

const [cmd, dir] = process.argv.slice(2);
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
 * Get a VAR entry or a sub-entry.
 *
 * @param {ObjectDictionary} od - dictionary.
 * @param {number} index - index.
 * @param {number} subIndex - sub-index.
 * @returns {object | undefined} the DataObject.
 */
function getObject(od, index, subIndex) {
    const entry = od.getEntry(index);
    if (!entry)
        return undefined;
    if (entry.subNumber === undefined)
        return subIndex === 0 ? entry : undefined;
    return od.getSubEntry(index, subIndex);
}

/**
 * Make a value comparable with a JSON value from python.
 *
 * @param {*} value - value from node-canopen.
 * @returns {*} a number, string, boolean or null.
 */
function plain(value) {
    if (value === undefined || value === null)
        return null;
    if (Buffer.isBuffer(value))
        return value.length ? value.toString('hex') : null;
    if (typeof value === 'bigint')
        return value.toString();
    return value;
}

/**
 * Compare a node value with a python value.
 *
 * @param {*} got - value from node-canopen (after plain()).
 * @param {*} want - value from python.
 * @returns {boolean} true if they are the same.
 */
function same(got, want) {
    if (typeof want === 'number' && typeof got === 'number')
        return Math.abs(got - want) <= Math.abs(want) * 1e-6;
    if (typeof want === 'number' && typeof got === 'string')
        return BigInt(got) === BigInt(want);
    if (typeof want === 'boolean')
        return got === want || got === Number(want);
    return got === want;
}

/** Read the python files. */
function read() {
    const expected = JSON.parse(
        fs.readFileSync(path.join(dir, 'py_expected.json'), 'utf-8'));

    for (const name of ['py_full.eds', 'py_full.dcf']) {
        try {
            ObjectDictionary.fromFile(path.join(dir, name));
            console.log(`INFO ${name} was read`);
        }
        catch (e) {
            console.log(`INFO ${name} was refused: ${e.name}: ${e.message}`);
        }
    }

    for (const name of ['py_full_patched.eds', 'py_full_patched.dcf']) {
        const dcf = name.endsWith('.dcf');
        let od;
        try {
            od = ObjectDictionary.fromFile(path.join(dir, name));
            report(`${name}.read`, true);
        }
        catch (e) {
            report(`${name}.read`, false, `${e.name}: ${e.message}`);
            continue;
        }

        for (const [key, want] of Object.entries(expected)) {
            if (key.startsWith('_'))
                continue;

            const index = parseInt(key.slice(0, 4), 16);
            const subIndex = parseInt(key.slice(7), 10);
            const obj = getObject(od, index, subIndex);
            if (!obj) {
                report(`${name}.${key}`, false, 'missing');
                continue;
            }

            const got = {
                name: obj.parameterName,
                type: obj.dataType,
                access: obj.accessType,
                min: plain(obj.lowLimit),
                max: plain(obj.highLimit),
                pdo: !!obj.pdoMapping,
            };
            // A $NODEID default resolves to the node-ID of the file.
            got.default = want.relative
                ? plain(obj.value) - (dcf ? od.nodeId : 0)
                : plain(obj.defaultValue);

            const diffs = Object.keys(got)
                .filter((k) => want[k] !== null && want[k] !== undefined)
                .filter((k) => !same(got[k], want[k]))
                .map((k) => `${k}: got=${JSON.stringify(got[k])} `
                    + `want=${JSON.stringify(want[k])}`);
            report(`${name}.${key}`, diffs.length === 0, diffs.join(' '));
        }

        if (dcf) {
            const d = expected._dcf;
            report(`${name}.node_id`, od.nodeId === d.node_id,
                `nodeId=${od.nodeId}`);
            for (const [key, want] of Object.entries(d.ParameterValue)) {
                const index = parseInt(key.slice(0, 4), 16);
                const subIndex = parseInt(key.slice(7), 10);
                const got = plain(getObject(od, index, subIndex).value);
                report(`${name}.value.${key}`, same(got, want),
                    `got=${JSON.stringify(got)} want=${JSON.stringify(want)}`);
            }
            for (const [key, index] of [
                ['1200sub1_resolved', 0x1200], ['1800sub1_resolved', 0x1800],
            ]) {
                const got = od.getSubEntry(index, 1).value;
                report(`${name}.${key}`, got === d[key],
                    `got=0x${got.toString(16)} want=0x${d[key].toString(16)}`);
            }
        }
    }
}

/**
 * Make the dictionary that node-canopen writes.
 *
 * @returns {ObjectDictionary} the dictionary.
 */
function buildOd() {
    const od = new ObjectDictionary();
    const types = [
        ['BOOLEAN', DataType.BOOLEAN, true],
        ['INTEGER8', DataType.INTEGER8, -100],
        ['INTEGER16', DataType.INTEGER16, -30000],
        ['INTEGER24', DataType.INTEGER24, -8000000],
        ['INTEGER32', DataType.INTEGER32, -2000000000],
        ['INTEGER40', DataType.INTEGER40, -500000000000],
        ['INTEGER48', DataType.INTEGER48, -100000000000000],
        ['INTEGER56', DataType.INTEGER56, -30000000000000000n],
        ['INTEGER64', DataType.INTEGER64, -9000000000000000000n],
        ['UNSIGNED8', DataType.UNSIGNED8, 200],
        ['UNSIGNED16', DataType.UNSIGNED16, 60000],
        ['UNSIGNED24', DataType.UNSIGNED24, 16000000],
        ['UNSIGNED32', DataType.UNSIGNED32, 4000000000],
        ['UNSIGNED40', DataType.UNSIGNED40, 1000000000000],
        ['UNSIGNED48', DataType.UNSIGNED48, 200000000000000],
        ['UNSIGNED56', DataType.UNSIGNED56, 60000000000000000n],
        ['UNSIGNED64', DataType.UNSIGNED64, 18000000000000000000n],
        ['REAL32', DataType.REAL32, 1.5],
        ['REAL64', DataType.REAL64, -2.25e100],
        ['VISIBLE_STRING', DataType.VISIBLE_STRING, 'Hello interop'],
        ['UNICODE_STRING', DataType.UNICODE_STRING, 'Uni'],
    ];
    types.forEach(([parameterName, dataType, defaultValue], i) => {
        od.addEntry(0x2000 + i, {
            parameterName,
            dataType,
            accessType: AccessType.READ_WRITE,
            defaultValue,
            pdoMapping: i < 17,
        });
    });

    const access = [
        [0x2100, 'RO U32', DataType.UNSIGNED32, AccessType.READ_ONLY, 0x12345678],
        [0x2101, 'WO U32', DataType.UNSIGNED32, AccessType.WRITE_ONLY, 0],
        [0x2102, 'CONST U16', DataType.UNSIGNED16, AccessType.CONSTANT, 0xBEEF],
        [0x2103, 'RWR U8', DataType.UNSIGNED8, AccessType.READ_WRITE_INPUT, 1],
        [0x2104, 'RWW U8', DataType.UNSIGNED8, AccessType.READ_WRITE_OUTPUT, 2],
    ];
    for (const [index, parameterName, dataType, accessType, defaultValue]
        of access) {
        od.addEntry(index, {
            parameterName, dataType, accessType, defaultValue,
        });
    }

    od.addEntry(0x2200, {
        parameterName: 'Limited',
        dataType: DataType.INTEGER16,
        accessType: AccessType.READ_WRITE,
        defaultValue: 5,
        lowLimit: -10,
        highLimit: 100,
    });

    od.addEntry(0x2300, {
        parameterName: 'U16 array', objectType: ObjectType.ARRAY,
    });
    [11, 22, 33, 44].forEach((defaultValue, i) => {
        od.addSubEntry(0x2300, i + 1, {
            parameterName: `Element ${i + 1}`,
            dataType: DataType.UNSIGNED16,
            accessType: AccessType.READ_WRITE,
            defaultValue,
        });
    });

    od.addEntry(0x2301, {
        parameterName: 'Mixed record', objectType: ObjectType.RECORD,
    });
    const record = [
        ['u8', DataType.UNSIGNED8, 7],
        ['str', DataType.VISIBLE_STRING, 'rec'],
        ['i32', DataType.INTEGER32, -5],
    ];
    record.forEach(([parameterName, dataType, defaultValue], i) => {
        od.addSubEntry(0x2301, i + 1, {
            parameterName,
            dataType,
            accessType: AccessType.READ_WRITE,
            defaultValue,
        });
    });

    od.addSdoServerParameter(0, '$NODEID+0x580', '$NODEID+0x600',
        { index: 0x1200, saveDefault: true });
    od.addTransmitPdo({
        cobId: '$NODEID+0x180',
        transmissionType: 254,
        eventTime: 500,
        dataObjects: [od.getEntry(0x2009), od.getEntry(0x200A)],
    }, { saveDefault: true });

    return od;
}

/**
 * Describe each entry as test_i_od_files.py does.
 *
 * @param {ObjectDictionary} od - dictionary.
 * @param {boolean} dcf - also give the current values.
 * @returns {object} sidecar object.
 */
function describe(od, dcf) {
    const out = {};
    for (const entry of od.values()) {
        if (entry.index < 0x1000)
            continue;
        const subs = entry.subNumber === undefined
            ? [[0, entry]]
            : Array.from({ length: entry.subNumber }, (_, i) => i)
                .filter((i) => entry.at(i))
                .map((i) => [i, entry.at(i)]);
        for (const [subIndex, obj] of subs) {
            const key = entry.index.toString(16).toUpperCase().padStart(4, '0')
                + 'sub' + subIndex;
            const relative = typeof obj.defaultValue === 'string'
                && /\$NODEID/i.test(obj.defaultValue);
            out[key] = {
                name: obj.parameterName,
                type: obj.dataType,
                access: obj.accessType,
                default: relative ? null : plain(obj.defaultValue),
                min: plain(obj.lowLimit),
                max: plain(obj.highLimit),
                pdo: !!obj.pdoMapping,
                relative,
            };
            // A DCF has a ParameterValue only where the value is not the
            // default value. Elsewhere the DefaultValue applies. An empty
            // DefaultValue is not tested: see interop/README.md.
            if (dcf && !relative && obj.defaultValue !== undefined
                && !same(plain(obj.value),
                    plain(obj.defaultValue)))
                out[key].value = plain(obj.value);
        }
    }
    return out;
}

/**
 * Write one file and its sidecar.
 *
 * @param {ObjectDictionary} od - dictionary.
 * @param {string} name - file name.
 * @param {boolean} dcf - the file is a DCF.
 */
function writeFile(od, name, dcf) {
    const file = path.join(dir, name);
    fs.writeFileSync(file, serializeEds(od.toModel()));
    fs.writeFileSync(file + '.json',
        JSON.stringify(describe(od, dcf), null, 1));
    console.log(`INFO wrote ${file}`);
}

/** Write the node files. */
function write() {
    fs.mkdirSync(dir, { recursive: true });
    writeFile(buildOd(), 'node_full.eds', false);

    const od = buildOd();
    od.nodeId = 0x0A;
    od.deviceComissioning = { nodeId: 0x0A, baudrate: 500 };
    od.setValue(0x2009, 0, 201);
    od.setValue(0x2013, 0, 'dcf value');
    od.setValue(0x2300, 2, 222);
    writeFile(od, 'node_full.dcf', true);
}

if (cmd === 'read') {
    read();
}
else if (cmd === 'write') {
    write();
}
else {
    console.error('usage: od_files.js read|write DIR');
    process.exit(2);
}

console.log(`SUMMARY node failed=${failed}`);
process.exit(failed ? 1 : 0);
