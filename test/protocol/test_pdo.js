const {
    DataType, EdsError, EmcyCode, ObjectType,
} = require('../../index');
const {
    expect, createBus, stopAll, waitFor, collect, sleep,
} = require('../helpers');

/**
 * Add the data objects that the PDO tests map: an 8-bit entry, a 16-bit
 * entry, and a record with a 32-bit sub-entry.
 *
 * @param {object} device - device to change.
 * @returns {Array<DataObject>} the objects in mapping order.
 */
function addDataObjects(device) {
    const od = device.od;

    const obj2000 = od.addEntry(0x2000, {
        parameterName: 'Byte',
        dataType: DataType.UNSIGNED8,
    });

    const obj2001 = od.addEntry(0x2001, {
        parameterName: 'Word',
        dataType: DataType.INTEGER16,
    });

    od.addEntry(0x2002, {
        parameterName: 'Record',
        objectType: ObjectType.RECORD,
    });

    const obj2002sub1 = od.addSubEntry(0x2002, 1, {
        parameterName: 'Long',
        dataType: DataType.UNSIGNED32,
    });

    return [obj2000, obj2001, obj2002sub1];
}

describe('Pdo', function () {
    let producer;
    let consumer;
    let bus;

    /**
     * Count the messages on the bus with a COB-ID.
     *
     * @param {number} cobId - COB-ID to count.
     * @returns {number} message count.
     */
    function sent(cobId) {
        return bus.filter((m) => m.id === cobId).length;
    }

    beforeEach(function () {
        [producer, consumer] = createBus(0xA, 0xB);
        bus = [];
        producer.on('message', (m) => bus.push(m));
        consumer.on('message', (m) => bus.push(m));

        consumer.od.addReceivePdo({
            cobId: 0x18A,
            dataObjects: addDataObjects(consumer),
        });

        producer.start();
        consumer.start();
    });

    afterEach(stopAll);

    describe('Event-driven', function () {
        beforeEach(function () {
            producer.od.addTransmitPdo({
                cobId: 0x18A,
                transmissionType: 254,
                dataObjects: addDataObjects(producer),
            });

            producer.nmt.startNode();
            consumer.nmt.startNode();
        });

        it('should copy mapped values to the consumer', async function () {
            const received = waitFor(consumer.pdo, 'pdo');

            producer.setRawArray(0x2002, 1, Buffer.from([4, 3, 2, 1]));
            producer.setValue(0x2001, -2);

            const pdo = await received;
            expect(pdo.cobId).to.equal(0x18A);
            expect(pdo.dataObjects.map((obj) => obj.key))
                .to.deep.equal(['2000', '2001', '2002sub1']);

            expect(consumer.getValue(0x2000)).to.equal(0);
            expect(consumer.getValue(0x2001)).to.equal(-2);
            expect(consumer.getValueArray(0x2002, 1)).to.equal(0x01020304);
        });

        it('should send when a mapped sub-entry changes', async function () {
            const received = waitFor(consumer.pdo, 'pdo');
            producer.setValueArray(0x2002, 1, 7);

            await received;
            expect(consumer.getValueArray(0x2002, 1)).to.equal(7);
        });

        it('should send changes made together in one message',
            async function () {
                producer.setValue(0x2000, 1);
                producer.setValue(0x2001, 2);
                producer.setValueArray(0x2002, 1, 3);
                await sleep(20);

                expect(sent(0x18A)).to.equal(1);
                expect(consumer.getValue(0x2000)).to.equal(1);
                expect(consumer.getValue(0x2001)).to.equal(2);
                expect(consumer.getValueArray(0x2002, 1)).to.equal(3);
            });

        it('should send each later change', async function () {
            producer.setValue(0x2000, 1);
            await sleep(5);
            producer.setValue(0x2000, 2);
            await sleep(20);

            expect(sent(0x18A)).to.equal(2);
        });

        it('should not send a change made just before removal',
            async function () {
                producer.setValue(0x2000, 1);
                producer.od.removeTransmitPdo(0x18A);
                await sleep(20);

                expect(sent(0x18A)).to.equal(0);
            });

        it('should send on request', async function () {
            producer.pdo.write(0x18A);
            producer.pdo.write(0x18A);
            await sleep(20);

            expect(sent(0x18A)).to.equal(2);
        });

        it('should not send a TPDO that is not mapped', function () {
            expect(() => producer.pdo.write(0x18B)).to.throw(EdsError);
        });

        it('should stop when the TPDO is removed', async function () {
            producer.od.removeTransmitPdo(0x18A);
            producer.setValue(0x2000, 1);
            await sleep(20);

            expect(sent(0x18A)).to.equal(0);
            expect(() => producer.pdo.write(0x18A)).to.throw(EdsError);
        });

        it('should stop when the RPDO is removed', async function () {
            consumer.od.removeReceivePdo(0x18A);

            const received = collect(consumer.pdo, 'pdo', 20);
            producer.setValue(0x2000, 1);

            expect(await received).to.be.empty;
            expect(consumer.getValue(0x2000)).to.equal(0);
        });

        it('should send only in the OPERATIONAL state', async function () {
            producer.nmt.enterPreOperational();
            producer.setValue(0x2000, 1);
            await sleep(20);
            expect(sent(0x18A)).to.equal(0);

            const received = waitFor(consumer.pdo, 'pdo');
            producer.nmt.startNode();
            producer.setValue(0x2000, 2);
            await received;
            expect(consumer.getValue(0x2000)).to.equal(2);
        });
    });

    describe('Mapping', function () {
        it('should keep the place of a dummy mapping', function () {
            const od = consumer.od;
            od.addReceivePdo({
                cobId: 0x28A,
                dataObjects: [od.getEntry(0x2000), od.getEntry(0x2001)],
            }, { index: 0x1410 });

            // Map 0x2000, then 16 bits of UNSIGNED16 (0x0006) as a gap,
            // then 0x2001.
            const map = od.getEntry(0x1610);
            const word = map.at(2).value;
            map.at(2).value = 0x00060010;
            od.addSubEntry(0x1610, 3, {
                parameterName: 'Mapped object 3',
                dataType: DataType.UNSIGNED32,
                defaultValue: word,
            });

            consumer.nmt.startNode();
            consumer.receive({
                id: 0x28A,
                data: Buffer.from([0x11, 0xEE, 0xEE, 0x22, 0x33]),
            });

            expect(consumer.getValue(0x2000)).to.equal(0x11);
            expect(consumer.getValue(0x2001)).to.equal(0x3322);
        });

        it('should not process an RPDO that is too short', function () {
            consumer.nmt.startNode();

            // The mapping has 7 bytes.
            consumer.receive({ id: 0x18A, data: Buffer.from([1, 2, 3]) });
            expect(consumer.getValue(0x2000)).to.equal(0);
            expect(consumer.getValue(0x2001)).to.equal(0);

            // Bytes after the mapping are ignored.
            consumer.receive({ id: 0x18A, data: Buffer.alloc(8, 1) });
            expect(consumer.getValue(0x2000)).to.equal(1);
        });

        it('should report an RPDO that is too short', async function () {
            consumer.od.setEmcyCobId(0x8B);
            producer.od.addEmcyConsumer(0x8B);
            consumer.nmt.startNode();

            const fault = waitFor(consumer.pdo, 'fault');
            const emergency = waitFor(producer.emcy, 'emergency');
            consumer.receive({ id: 0x18A, data: Buffer.from([1, 2, 3]) });

            expect((await fault).code).to.equal(EmcyCode.PDO_LENGTH);

            // The device sends the fault as an emergency object.
            const { em } = await emergency;
            expect(em.code).to.equal(EmcyCode.PDO_LENGTH);
            expect(em.info.readUInt16LE()).to.equal(0x18A);
        });

        it('should report a short RPDO once, then clear it', async function () {
            consumer.nmt.startNode();

            const faults = [];
            const cleared = [];
            consumer.pdo.on('fault', (fault) => faults.push(fault));
            consumer.pdo.on('faultCleared', (fault) => cleared.push(fault));

            const short = { id: 0x18A, data: Buffer.from([1, 2, 3]) };
            consumer.receive(short);
            consumer.receive(short);
            expect(faults).to.have.lengthOf(1);
            expect(consumer.od.getErrorRegister()).to.equal(0x11);

            // A good PDO ends the fault.
            consumer.receive({ id: 0x18A, data: Buffer.alloc(7) });
            expect(cleared).to.deep.equal(faults);
            expect(consumer.od.getErrorRegister()).to.equal(0);

            // The fault also ends when the PDO stops.
            consumer.receive(short);
            expect(consumer.od.getErrorRegister()).to.equal(0x11);
            consumer.nmt.enterPreOperational();
            expect(cleared).to.have.lengthOf(2);
            expect(consumer.od.getErrorRegister()).to.equal(0);
        });

        it('should not give an RPDO a SYNC start value', function () {
            expect(consumer.od.getEntry(0x1400).at(5)).to.exist;
            expect(consumer.od.getEntry(0x1400).at(6)).to.equal(undefined);
        });
    });

    describe('Valid bit', function () {
        // Bit 31 of the COB-ID turns a PDO off. The PDOs are in the first
        // slots: the TPDO at 0x1800 and the RPDO at 0x1400.
        const off = 0x8000018A;

        beforeEach(function () {
            producer.od.addTransmitPdo({
                cobId: 0x18A,
                transmissionType: 254,
                dataObjects: addDataObjects(producer),
            });

            producer.nmt.startNode();
            consumer.nmt.startNode();
        });

        it('should stop a TPDO when bit 31 is set', async function () {
            producer.setValueArray(0x1800, 1, off);
            producer.setValue(0x2000, 1);
            await sleep(20);

            expect(sent(0x18A)).to.equal(0);
            expect(() => producer.pdo.write(0x18A)).to.throw(EdsError);
        });

        it('should start a TPDO when bit 31 is cleared', async function () {
            producer.setValueArray(0x1800, 1, off);
            producer.setValueArray(0x1800, 1, 0x18A);

            const received = waitFor(consumer.pdo, 'pdo');
            producer.setValue(0x2000, 1);

            await received;
            expect(sent(0x18A)).to.equal(1);
            expect(consumer.getValue(0x2000)).to.equal(1);
        });

        it('should stop and start an RPDO with bit 31', async function () {
            consumer.setValueArray(0x1400, 1, off);

            let received = collect(consumer.pdo, 'pdo', 20);
            producer.setValue(0x2000, 1);
            expect(await received).to.be.empty;
            expect(consumer.getValue(0x2000)).to.equal(0);

            consumer.setValueArray(0x1400, 1, 0x18A);

            received = waitFor(consumer.pdo, 'pdo');
            producer.setValue(0x2000, 2);
            await received;
            expect(consumer.getValue(0x2000)).to.equal(2);
        });

        it('should use the new mapping when the TPDO is turned on',
            async function () {
                producer.setValueArray(0x1800, 1, off);
                producer.setValueArray(0x1A00, 0, 1);
                producer.setValueArray(0x1800, 1, 0x18A);

                producer.setValue(0x2000, 3);
                await sleep(20);

                const messages = bus.filter((m) => m.id === 0x18A);
                expect(messages).to.have.lengthOf(1);
                expect(messages[0].data).to.deep.equal(Buffer.from([3]));
            });

        it('should follow a write to bit 31 over SDO', async function () {
            producer.od.addSdoServerParameter(consumer.id, 0x58A, 0x60A);
            consumer.od.addSdoClientParameter(producer.id, 0x60A, 0x58A);

            await consumer.sdo.download({
                serverId: producer.id,
                index: 0x1800,
                subIndex: 1,
                dataType: DataType.UNSIGNED32,
                data: off,
            });

            producer.setValue(0x2000, 1);
            await sleep(20);
            expect(sent(0x18A)).to.equal(0);

            await consumer.sdo.download({
                serverId: producer.id,
                index: 0x1800,
                subIndex: 1,
                dataType: DataType.UNSIGNED32,
                data: 0x18A,
            });

            const received = waitFor(consumer.pdo, 'pdo');
            producer.setValue(0x2000, 2);
            await received;
            expect(consumer.getValue(0x2000)).to.equal(2);
        });

        it('should not start a TPDO when bit 31 is set before start',
            async function () {
                producer.stop();
                producer.setValueArray(0x1800, 1, off);
                producer.start();
                producer.nmt.startNode();

                producer.setValue(0x2000, 1);
                await sleep(20);
                expect(sent(0x18A)).to.equal(0);

                producer.setValueArray(0x1800, 1, 0x18A);
                producer.setValue(0x2000, 2);
                await sleep(20);
                expect(sent(0x18A)).to.equal(1);
            });
    });

    describe('Timing', function () {
        it('should send on the event timer', async function () {
            producer.od.addTransmitPdo({
                cobId: 0x18A,
                transmissionType: 254,
                eventTime: 5,
                dataObjects: addDataObjects(producer),
            });

            producer.nmt.startNode();
            await sleep(100);

            // The value did not change, so only the timer sends.
            expect(sent(0x18A)).to.be.at.least(2);
        });

        it('should limit the send rate to the inhibit time', async function () {
            producer.od.addTransmitPdo({
                cobId: 0x18A,
                transmissionType: 254,
                inhibitTime: 30,
                dataObjects: addDataObjects(producer),
            });

            producer.nmt.startNode();
            consumer.nmt.startNode();

            const received = waitFor(consumer.pdo, 'pdo');
            for (let i = 1; i <= 5; ++i)
                producer.setValue(0x2000, i);

            // One PDO has the last value.
            await received;
            expect(sent(0x18A)).to.equal(1);
            expect(consumer.getValue(0x2000)).to.equal(5);
        });

        it('should send on a change and on the event timer', async function () {
            producer.od.addTransmitPdo({
                cobId: 0x18A,
                transmissionType: 254,
                eventTime: 1000,
                dataObjects: addDataObjects(producer),
            });

            producer.nmt.startNode();
            producer.setValue(0x2000, 1);
            await sleep(20);

            // The change does not wait for the event timer.
            expect(sent(0x18A)).to.equal(1);
        });

        it('should use an inhibit time in units of 100 μs', async function () {
            producer.od.addTransmitPdo({
                cobId: 0x18A,
                transmissionType: 254,
                inhibitTime: 500, // 50 ms
                dataObjects: addDataObjects(producer),
            });

            producer.nmt.startNode();
            producer.setValue(0x2000, 1);
            await sleep(10);
            expect(sent(0x18A)).to.equal(1);

            // A change in the inhibit time waits for its end.
            producer.setValue(0x2000, 2);
            await sleep(10);
            expect(sent(0x18A)).to.equal(1);

            await sleep(60);
            expect(sent(0x18A)).to.equal(2);

            // 500 ms did not go by.
            producer.setValue(0x2000, 3);
            await sleep(80);
            expect(sent(0x18A)).to.equal(3);
        });

        it('should send transmission type 255 on a change', async function () {
            producer.od.addTransmitPdo({
                cobId: 0x18A,
                transmissionType: 255,
                dataObjects: addDataObjects(producer),
            });

            producer.nmt.startNode();
            producer.setValue(0x2000, 1);
            await sleep(20);
            expect(sent(0x18A)).to.equal(1);
        });

        it('should start on the SYNC start value', async function () {
            producer.od.setSyncCobId(0x80);
            producer.od.addTransmitPdo({
                cobId: 0x18A,
                transmissionType: 2,
                syncStart: 3,
                dataObjects: addDataObjects(producer),
            });

            producer.nmt.startNode();

            const sync = (counter) => producer.receive({
                id: 0x80,
                data: Buffer.from([counter]),
            });

            // The SYNC with counter 3 is the first SYNC, so the second
            // SYNC has counter 4.
            for (let counter = 1; counter <= 3; ++counter)
                sync(counter);

            expect(sent(0x18A)).to.equal(0);

            sync(4);
            expect(sent(0x18A)).to.equal(1);

            sync(5);
            sync(6);
            expect(sent(0x18A)).to.equal(2);
        });

        it('should send on SYNC only after a change', async function () {
            producer.od.setSyncCobId(0x80);
            producer.od.addTransmitPdo({
                cobId: 0x18A,
                transmissionType: 0,
                dataObjects: addDataObjects(producer),
            });

            consumer.od.setSyncCobId(0x80);
            consumer.od.setSyncGenerationEnable(true);

            producer.nmt.startNode();
            consumer.nmt.startNode();

            // No change, so the SYNC sends nothing.
            consumer.sync.write();
            await sleep(20);
            expect(sent(0x18A)).to.equal(0);

            // A change waits for the next SYNC.
            producer.setValue(0x2000, 1);
            producer.setValue(0x2000, 2);
            await sleep(20);
            expect(sent(0x18A)).to.equal(0);

            const received = waitFor(consumer.pdo, 'pdo');
            consumer.sync.write();
            consumer.sync.write();
            await received;
            await sleep(20);

            expect(sent(0x18A)).to.equal(1);
            expect(consumer.getValue(0x2000)).to.equal(2);
        });

        it('should send on every n-th SYNC', async function () {
            producer.od.setSyncCobId(0x80);
            producer.od.addTransmitPdo({
                cobId: 0x18A,
                transmissionType: 2,
                dataObjects: addDataObjects(producer),
            });

            consumer.od.setSyncCobId(0x80);
            consumer.od.setSyncGenerationEnable(true);

            producer.nmt.startNode();
            consumer.nmt.startNode();

            for (let i = 0; i < 6; ++i)
                consumer.sync.write();

            await sleep(20);
            expect(sent(0x80)).to.equal(6);
            expect(sent(0x18A)).to.equal(3);
        });
    });
});
