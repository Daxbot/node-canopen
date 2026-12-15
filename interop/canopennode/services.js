#!/usr/bin/env node

/**
 * Pair services: SYNC, TIME and EMCY between CANopenNode and node-canopen.
 *
 * canopend 0x0B starts without storage files, so it sends an EMCY for the
 * storage error. The device 0x0A decodes it, and compares it with the log
 * line of canopend and with 0x1001 and 0x1003 of canopend. Then canopend
 * produces SYNC with a counter and TIME, and the device consumes them.
 * At the end the device sends an EMCY and an error reset, and canopend
 * logs them.
 *
 * The SYNC of the device and its effect on canopend are in the pair pdo.
 * canopend gives no sign of a TIME that it receives, so TIME is tested in
 * one direction only.
 */

const { DataType } = require('../../index.js');
const {
    NODE_ID, CANOPEND_ID, Canopend, openDevice, run, waitEvent,
} = require('./common');

const C = `0x${CANOPEND_ID.toString(16)}`;

/**
 * Find the log line of canopend for an EMCY.
 *
 * @param {Canopend} canopend - canopend.
 * @param {number} nodeId - node-ID of the EMCY producer.
 * @param {number} code - error code.
 * @param {number} from - first log line to search.
 * @returns {Promise<object | undefined>} the fields of the line.
 */
async function emcyLog(canopend, nodeId, code, from) {
    const hex = (v, n) => v.toString(16).toUpperCase().padStart(n, '0');
    const m = await canopend.waitLog(new RegExp(
        `Emergency message from node 0x${hex(nodeId, 2)}: `
        + `errorCode=0x${hex(code, 4)}, errorRegister=0x([0-9A-F]+), `
        + 'errorBit=0x([0-9A-F]+), infoCode=0x([0-9A-F]+)'), { from });
    return m && {
        register: parseInt(m[1], 16),
        errorBit: parseInt(m[2], 16),
        infoCode: parseInt(m[3], 16),
    };
}

run(async (report, atExit) => {
    const { device, close } = openDevice({ nodeId: NODE_ID });
    atExit(close);
    const od = device.od;
    od.addSdoClientParameter(CANOPEND_ID, 0x600 + CANOPEND_ID,
        0x580 + CANOPEND_ID);
    od.addEmcyConsumer(0x80 + CANOPEND_ID);
    od.setEmcyCobId(0x80 + NODE_ID);
    od.setSyncCobId(0x80);
    od.setTimeCobId(0x100);
    od.setTimeConsumerEnable(true);
    device.start();

    // EMCY of canopend: the storage error at start.
    const storageEmcy = waitEvent(device.emcy, 'emergency',
        ({ cobId }) => cobId === 0x80 + CANOPEND_ID);
    const canopend = await Canopend.start({ name: 'services', stored: false });
    atExit(() => canopend.stop());
    const gw = (cmd) => canopend.command(`${C} ${cmd}`);

    await report.attempt('emcy_consume', async () => {
        const e = await storageEmcy;
        if (!report.check('emcy_consume', Boolean(e)))
            return;

        const { em } = e;
        const log = await emcyLog(canopend, CANOPEND_ID, em.code, 0);
        report.check('emcy_consume.log', Boolean(log),
            `code=0x${em.code.toString(16)}`);
        if (!log)
            return;

        // CANopenNode puts its error bit and a 32-bit info code into the
        // five manufacturer-specific bytes.
        const info = Buffer.alloc(5);
        info[0] = log.errorBit;
        info.writeUInt32LE(log.infoCode, 1);
        report.equal('emcy_consume.register', em.register, log.register);
        report.equal('emcy_consume.info', Buffer.from(em.info), info);

        const upload = (index, subIndex, dataType) => device.sdoClient.upload({
            nodeId: CANOPEND_ID, index, subIndex, dataType,
        });
        report.equal('emcy_consume.0x1001',
            await upload(0x1001, 0, DataType.UNSIGNED8), em.register);
        report.equal('emcy_consume.0x1003.0',
            await upload(0x1003, 0, DataType.UNSIGNED8), 1);
        const history = await upload(0x1003, 1, DataType.UNSIGNED32);
        report.equal('emcy_consume.0x1003.1', history & 0xFFFF, em.code);
    });

    // SYNC of canopend with a counter that overflows at 10. CANopenNode
    // accepts 0x1019 only while 0x1006 is 0.
    await report.attempt('sync_consume', async () => {
        const counters = [];
        const onSync = (counter) => counters.push(counter);
        device.sync.on('sync', onSync);
        await gw('w 0x1019 0 u8 10');
        await gw('w 0x1005 0 u32 0x40000080');
        await gw('w 0x1006 0 u32 10000');
        while (counters.length < 25)
            await waitEvent(device.sync, 'sync');
        await gw('w 0x1006 0 u32 0');
        await gw('w 0x1005 0 u32 0x80');
        device.sync.off('sync', onSync);

        // Each counter is the last one plus 1, and 10 is followed by 1.
        const steps = counters.slice(1).every((c, i) =>
            c === (counters[i] % 10) + 1);
        report.check('sync_consume.counter', steps && counters[0] >= 1
            && counters[0] <= 10, JSON.stringify(counters));
    });

    // TIME of canopend. canopend sends its clock each 10 s.
    await report.attempt('time_consume', async () => {
        const time = waitEvent(device.time, 'time', () => true, 12000);
        await gw('w 0x1012 0 u32 0x40000100');
        const date = await time;
        if (report.check('time_consume', Boolean(date))) {
            const diff = Math.abs(date.getTime() - Date.now());
            report.check('time_consume.clock', diff < 2000,
                `${date.toISOString()} differs by ${diff} ms`);
        }
        await gw('w 0x1012 0 u32 0x100');
    });

    // EMCY of the device, then the error reset.
    await report.attempt('emcy_produce', async () => {
        let from = canopend.lines.length;
        device.raiseFault(0x2310, { info: Buffer.from([1, 2, 3, 4, 5]) });
        const log = await emcyLog(canopend, NODE_ID, 0x2310, from);
        if (report.check('emcy_produce', Boolean(log))) {
            report.equal('emcy_produce.register', log.register,
                od.getValue(0x1001, 0));
            report.equal('emcy_produce.info',
                [log.errorBit, log.infoCode], [1, 0x05040302]);
        }

        from = canopend.lines.length;
        device.clearFault(0x2310);
        const reset = await emcyLog(canopend, NODE_ID, 0, from);
        report.check('emcy_produce.reset', Boolean(reset));
    });
});
