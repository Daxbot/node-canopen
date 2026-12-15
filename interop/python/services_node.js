#!/usr/bin/env node

/* eslint no-console: "off" */

/**
 * Peer for tests E/F/G (SYNC, TIME and EMCY).
 *
 * Mode "consume": python produces SYNC, TIME and EMCY, and the device 0x0A
 * consumes them. At exit, the script compares what it received with the
 * EXPECT line of the python log (INTEROP_PY_LOG), and prints PASS and FAIL
 * lines.
 *
 * Mode "produce": the device produces SYNC (100 ms, overflow 10), one
 * TIME object, two emergency objects and an error reset. The python
 * script checks the frames, and reads 0x1001 and 0x1003 with SDO.
 *
 * Usage: services_node.js consume|produce
 */

const fs = require('fs');
const { openDevice, runUntilStopped } = require('../common');

const nodeId = 0x0A;
const pythonId = 0x0B;
const mode = process.argv[2];

const { device, close } = openDevice({ nodeId });
const od = device.od;
od.addSdoServerParameter(pythonId, 0x580 | nodeId, 0x600 | nodeId);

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
 * Compare two arrays of values.
 *
 * @param {Array} a - first array.
 * @param {Array} b - second array.
 * @returns {boolean} true if they are equal.
 */
function same(a, b) {
    return JSON.stringify(a) === JSON.stringify(b);
}

/**
 * Read the EXPECT line from the python log.
 *
 * @returns {object | null} the expected values, or null.
 */
function readExpect() {
    const file = process.env.INTEROP_PY_LOG;
    if (!file || !fs.existsSync(file))
        return null;
    const line = fs.readFileSync(file, 'utf-8').split('\n')
        .find((l) => l.startsWith('EXPECT '));
    return line ? JSON.parse(line.slice(7)) : null;
}

if (mode === 'consume') {
    const syncs = [];
    const times = [];
    const emcys = [];

    od.setSyncCobId(0x80);
    od.setTimeCobId(0x100);
    od.setTimeConsumerEnable(true);
    od.addEmcyConsumer(0x80 + pythonId);

    device.sync.on('sync', (counter) => syncs.push(counter ?? null));
    device.time.on('time', (date) => times.push(date.toISOString()));
    device.emcy.on('emergency', ({ cobId, em }) => {
        emcys.push({
            cobId,
            code: em.code,
            register: em.register,
            info: Buffer.from(em.info || []).toString('hex'),
        });
    });

    device.start();
    console.log('READY services_node consume');

    runUntilStopped(() => {
        // The python script prints an EXPECT line with what it sent. The
        // times in it are decoded from the frames on the bus.
        const expect = readExpect();
        if (!expect) {
            report('expect_line', false, 'no EXPECT line in the python log');
        }
        else {
            const wantSyncs = expect.sync;
            report('sync.counters', same(syncs, wantSyncs),
                `received=${JSON.stringify(syncs)} `
                + `expected=${JSON.stringify(wantSyncs)}`);
            report('time.decode', same(times, expect.time),
                `received=${JSON.stringify(times)} `
                + `expected=${JSON.stringify(expect.time)}`);
            report('emcy.decode', same(emcys, expect.emcy),
                `received=${JSON.stringify(emcys)} `
                + `expected=${JSON.stringify(expect.emcy)}`);
        }

        console.log(`SUMMARY node failed=${failed}`);
        close();
    });
}
else if (mode === 'produce') {
    od.setSyncCobId(0x80);
    od.setSyncGenerationEnable(true);
    od.setSyncCyclePeriod(100000); // 100 ms
    od.setSyncOverflow(10);
    od.setTimeCobId(0x100);
    od.setTimeProducerEnable(true);
    od.setEmcyCobId(0x80 + nodeId);
    od.setErrorHistoryLength(8);

    device.start();
    console.log('READY services_node produce');

    const steps = [
        [500, () => device.time.write(new Date('2026-01-02T03:04:05.678Z'))],
        [700, () => device.raiseFault(0x2310, {
            info: Buffer.from([1, 2, 3, 4, 5]),
        })],
        [1000, () => device.emcy.write(0x5000, {
            info: Buffer.from([0xAA, 0xBB]),
        })],
        [1300, () => device.clearFault(0x2310)],
    ];
    const timers = steps.map(([ms, fn]) => setTimeout(fn, ms));

    runUntilStopped(() => {
        timers.forEach(clearTimeout);
        close();
    });
}
else {
    console.error('usage: services_node.js consume|produce');
    process.exit(2);
}
