#!/usr/bin/env node

/**
 * Pair pdo: CANopenNode PDOs and node-canopen PDOs.
 *
 * The device 0x0A reads the EDS file of canopend 0x0B, sets new PDO
 * parameters in it and writes it as a DCF file. It downloads the DCF to
 * canopend with Device.configureRemoteNode(), and maps the TPDOs of
 * canopend with Device.mapRemoteNode().
 *
 *   canopend TPDO1  0x18B  type 254, event timer 50 ms  0x2009, 0x2002, 0x2004
 *   canopend TPDO2  0x28B  type 1 (each SYNC)          0x2300 sub-index 1-4
 *   canopend RPDO1  0x20B  type 254                    0x2001, 0x200A, 0x200C
 *
 * The device is the SYNC producer, and sends an event-driven TPDO 0x20B
 * that canopend receives. canopend reads the received values with
 * gateway commands.
 */

const fs = require('fs');
const path = require('path');
const { serializeEds } = require('canopen-eds');
const {
    AccessType, DataType, NmtState, ObjectDictionary,
} = require('../../index.js');
const { OUT } = require('../node/common');
const {
    NODE_ID, CANOPEND_ID, CANOPEND_EDS, Canopend, delay, openDevice, poll,
    run, waitEvent,
} = require('./common');

const C = `0x${CANOPEND_ID.toString(16)}`;

/**
 * A mapping entry.
 *
 * @param {number} index - index.
 * @param {number} subIndex - sub-index.
 * @param {number} bits - length in bits.
 * @returns {number} the mapping value.
 */
function map(index, subIndex, bits) {
    return ((index << 16) | (subIndex << 8) | bits) >>> 0;
}

// Index, sub-index, value. These are the new parameters of canopend.
const parameters = [
    [0x1800, 1, 0x40000180 + CANOPEND_ID],
    [0x1800, 2, 254],
    [0x1800, 5, 50],
    [0x1A00, 0, 3],
    [0x1A00, 1, map(0x2009, 0, 8)],
    [0x1A00, 2, map(0x2002, 0, 16)],
    [0x1A00, 3, map(0x2004, 0, 32)],
    [0x1801, 1, 0x40000280 + CANOPEND_ID],
    [0x1801, 2, 1],
    [0x1A01, 0, 4],
    [0x1A01, 1, map(0x2300, 1, 16)],
    [0x1A01, 2, map(0x2300, 2, 16)],
    [0x1A01, 3, map(0x2300, 3, 16)],
    [0x1A01, 4, map(0x2300, 4, 16)],
    [0x1400, 1, 0x200 + CANOPEND_ID],
    [0x1400, 2, 254],
    [0x1600, 0, 3],
    [0x1600, 1, map(0x2001, 0, 8)],
    [0x1600, 2, map(0x200A, 0, 16)],
    [0x1600, 3, map(0x200C, 0, 32)],
];

/**
 * Write the DCF file of canopend.
 *
 * @returns {string} the path of the file.
 */
function writeDcf() {
    const od = ObjectDictionary.fromFile(CANOPEND_EDS);
    od.nodeId = CANOPEND_ID;
    od.deviceComissioning = { nodeId: CANOPEND_ID, baudrate: 500 };
    for (const [index, subIndex, value] of parameters)
        od.setValue(index, subIndex, value);

    const file = path.join(OUT, 'canopend_pdo.dcf');
    fs.writeFileSync(file, serializeEds(od.toModel()));
    return file;
}

run(async (report, atExit) => {
    const dcf = ObjectDictionary.fromFile(writeDcf());

    const { device, close } = openDevice({ nodeId: NODE_ID });
    atExit(close);
    const od = device.od;
    device.mapRemoteNode({ nodeId: CANOPEND_ID, od: dcf, dataStart: 0x4000 });

    // The mapped copies start with the values of the DCF file, and the
    // pdo event occurs only for a change. Clear the copies, so that the
    // first PDO of canopend changes them.
    for (const pdo of od.getReceivePdos()) {
        for (const obj of pdo.dataObjects)
            obj.value = 0;
    }

    // The event-driven TPDO of the device, for RPDO1 of canopend.
    const add = (index, dataType) => od.addEntry(index, {
        parameterName: `Tx 0x${index.toString(16)}`,
        dataType,
        accessType: AccessType.READ_WRITE,
        pdoMapping: true,
    });
    const tx = [
        add(0x3001, DataType.INTEGER8),
        add(0x300A, DataType.UNSIGNED16),
        add(0x300C, DataType.UNSIGNED32),
    ];
    od.addTransmitPdo({
        cobId: 0x200 + CANOPEND_ID,
        transmissionType: 254,
        dataObjects: tx,
    });

    // Count the SYNC frames that the device sends and the TPDO2 frames
    // that it receives.
    let syncs = 0;
    let tpdo2 = 0;
    device.on('message', ({ id }) => {
        if (id === 0x80)
            syncs += 1;
    });
    const receive = device.receive.bind(device);
    device.receive = (frame) => {
        if (frame.id === 0x280 + CANOPEND_ID)
            tpdo2 += 1;
        receive(frame);
    };

    device.start();
    const canopend = await Canopend.start({ name: 'pdo' });
    atExit(() => canopend.stop());

    // CANopenNode accepts new PDO parameters only in PRE-OPERATIONAL.
    device.nmt.enterPreOperational(CANOPEND_ID);
    await report.attempt('configure', async () => {
        await device.configureRemoteNode({ nodeId: CANOPEND_ID, od: dcf });
        const cobId = await canopend.command(`${C} r 0x1800 1 x32`);
        report.check('configure', /0x4000018B/i.test(cobId), cobId);
    });

    // Start canopend and the device.
    device.nmt.startNode(0);
    await poll(() => (device.nmt.state === NmtState.OPERATIONAL
        ? true : undefined));

    /**
     * Wait for an RPDO of the device that has a COB-ID.
     *
     * @param {number} cobId - COB-ID.
     * @param {function(Array): boolean} [match] - selects the values.
     * @returns {Promise<Array | undefined>} the values of the mapped
     * objects.
     */
    async function rpdo(cobId, match = () => true) {
        const pdo = await waitEvent(device.pdo, 'pdo', (p) => p.cobId === cobId
            && match(p.dataObjects.map((o) => o.value)));
        return pdo && pdo.dataObjects.map((o) => o.value);
    }

    // TPDO1 of canopend, with the event timer.
    report.equal('tpdo1.event_timer', await rpdo(0x180 + CANOPEND_ID),
        [200, -30000, -2000000000]);

    await report.attempt('tpdo1.new_value', async () => {
        const next = rpdo(0x180 + CANOPEND_ID, (v) => v[0] === 77);
        await canopend.command(`${C} w 0x2009 0 u8 77`);
        report.equal('tpdo1.new_value', await next, [77, -30000, -2000000000]);
    });

    // TPDO2 of canopend, one for each SYNC of the device. The RPDO of the
    // device for TPDO2 is synchronous too, so its data goes to the mapped
    // objects at the next SYNC of the device.
    report.equal('tpdo2.before_sync', tpdo2, 0);
    od.setSyncCobId(0x80);
    od.setSyncCyclePeriod(20000); // 20 ms
    od.setSyncGenerationEnable(true);
    report.equal('tpdo2.values', await rpdo(0x280 + CANOPEND_ID),
        [11, 22, 33, 44]);
    await delay(300);
    od.setSyncGenerationEnable(false);
    await delay(50);
    report.check('tpdo2.each_sync', syncs > 5 && Math.abs(syncs - tpdo2) <= 1,
        `syncs=${syncs} tpdo2=${tpdo2}`);

    // The TPDO of the device writes RPDO1 of canopend.
    await report.attempt('rpdo1', async () => {
        const values = [-5, 1234, 0xDEADBEEF];
        tx.forEach((obj, i) => {
            obj.value = values[i];
        });
        const read = async () => [
            await canopend.command(`${C} r 0x2001 0 i8`),
            await canopend.command(`${C} r 0x200A 0 u16`),
            await canopend.command(`${C} r 0x200C 0 u32`),
        ].map(Number);
        let got;
        for (let i = 0; i < 20; ++i) {
            got = await read();
            if (got[0] === values[0])
                break;
            await delay(50);
        }
        report.equal('rpdo1', got, values);
    });
});
