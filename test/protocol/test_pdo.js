const {
    DataType, EmcyCode, NmtCommand, ObjectType,
} = require('../../index');
const {
    expect, createBus, stopAll, waitFor, settle, record,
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

const notMapped = 'ERR_PDO_NOT_MAPPED';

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
        bus = record(producer, 'message');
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

            producer.nmt.sendInternalCommand(NmtCommand.ENTER_OPERATIONAL);
            consumer.nmt.sendInternalCommand(NmtCommand.ENTER_OPERATIONAL);
        });

        it('should copy mapped values to the consumer', async function () {
            const received = waitFor(consumer.pdo, 'pdo');

            producer.od.setRaw(0x2002, 1, Buffer.from([4, 3, 2, 1]));
            producer.od.setValue(0x2001, 0, -2);

            const pdo = await received;
            expect(pdo.cobId).to.equal(0x18A);
            expect(pdo.dataObjects.map((obj) => obj.key))
                .to.deep.equal(['2000', '2001', '2002sub1']);

            expect(consumer.od.getValue(0x2000)).to.equal(0);
            expect(consumer.od.getValue(0x2001)).to.equal(-2);
            expect(consumer.od.getValue(0x2002, 1)).to.equal(0x01020304);
        });

        it('should emit update for each value that an RPDO changes',
            async function () {
                const updates = record(consumer.od, 'update');
                const word = record(consumer.od.getEntry(0x2001), 'update');
                const received = waitFor(consumer.pdo, 'pdo');

                producer.od.setValue(0x2001, 0, -2);
                producer.od.setValue(0x2002, 1, 5);
                await received;

                // The byte at 0x2000 did not change.
                expect(updates.map((obj) => obj.key))
                    .to.deep.equal(['2001', '2002sub1']);
                expect(word).to.have.lengthOf(1);
                expect(word[0].value).to.equal(-2);

                // The same values again are not a change.
                producer.pdo.write(1);
                await settle();
                expect(updates).to.have.lengthOf(2);
            });

        it('should send changes made together in one message',
            async function () {
                producer.od.setValue(0x2000, 0, 1);
                producer.od.setValue(0x2001, 0, 2);
                producer.od.setValue(0x2002, 1, 3);
                await settle();

                expect(sent(0x18A)).to.equal(1);
                expect(consumer.od.getValue(0x2000)).to.equal(1);
                expect(consumer.od.getValue(0x2001)).to.equal(2);
                expect(consumer.od.getValue(0x2002, 1)).to.equal(3);
            });

        it('should send each later change', async function () {
            producer.od.setValue(0x2000, 0, 1);
            await settle();
            producer.od.setValue(0x2000, 0, 2);
            await settle();

            expect(sent(0x18A)).to.equal(2);
        });

        it('should not send a change made just before removal',
            async function () {
                producer.od.setValue(0x2000, 0, 1);
                producer.od.removeTransmitPdo(0x18A);
                await settle();

                expect(sent(0x18A)).to.equal(0);
            });

        it('should send on request', async function () {
            // The argument of the service is the PDO number (CiA 301).
            // TPDO 1 has the parameter object 0x1800.
            expect(producer.od.getTransmitPdos()[0].pdoNumber).to.equal(1);

            producer.pdo.write(1);
            producer.pdo.write({ cobId: 0x18A });
            await settle();

            expect(sent(0x18A)).to.equal(2);
        });

        it('should not send a TPDO that is not mapped', function () {
            expect(() => producer.pdo.write(2)).to.throw().with.property('code', notMapped);
            expect(() => producer.pdo.write({ cobId: 0x18B }))
                .to.throw().with.property('code', notMapped);

            // In version 6 the argument was the COB-ID.
            expect(() => producer.pdo.write(0x18A)).to.throw().with.property('code', notMapped);

            expect(() => producer.pdo.write(0)).to.throw(TypeError);
            expect(() => producer.pdo.write(513)).to.throw(TypeError);
            expect(() => producer.pdo.write()).to.throw(TypeError);
            expect(() => producer.pdo.write({})).to.throw(TypeError);
        });

        it('should stop when the TPDO is removed', async function () {
            producer.od.removeTransmitPdo(0x18A);
            producer.od.setValue(0x2000, 0, 1);
            await settle();

            expect(sent(0x18A)).to.equal(0);
            expect(() => producer.pdo.write(1)).to.throw().with.property('code', notMapped);
        });

        it('should stop when the RPDO is removed', async function () {
            consumer.od.removeReceivePdo(0x18A);

            const received = record(consumer.pdo, 'pdo');
            producer.od.setValue(0x2000, 0, 1);
            await settle();

            // The TPDO is on the bus, but the consumer does not use it.
            expect(sent(0x18A)).to.equal(1);
            expect(received).to.be.empty;
            expect(consumer.od.getValue(0x2000)).to.equal(0);
        });

        it('should send only in the OPERATIONAL state', async function () {
            producer.nmt.sendInternalCommand(NmtCommand.ENTER_PRE_OPERATIONAL);
            producer.od.setValue(0x2000, 0, 1);
            await settle();
            expect(sent(0x18A)).to.equal(0);

            const received = waitFor(consumer.pdo, 'pdo');
            producer.nmt.sendInternalCommand(NmtCommand.ENTER_OPERATIONAL);
            producer.od.setValue(0x2000, 0, 2);
            await received;
            expect(consumer.od.getValue(0x2000)).to.equal(2);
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

            consumer.nmt.sendInternalCommand(NmtCommand.ENTER_OPERATIONAL);
            consumer.receive({
                id: 0x28A,
                data: Buffer.from([0x11, 0xEE, 0xEE, 0x22, 0x33]),
            });

            expect(consumer.od.getValue(0x2000)).to.equal(0x11);
            expect(consumer.od.getValue(0x2001)).to.equal(0x3322);
        });

        it('should not warn while a PDO is added', async function () {
            const warnings = record(producer, 'warning');
            producer.nmt.sendInternalCommand(NmtCommand.ENTER_OPERATIONAL);

            producer.od.addTransmitPdo({
                cobId: 0x18A,
                dataObjects: addDataObjects(producer),
            });

            producer.od.setValue(0x2000, 0, 1);
            await settle();

            expect(warnings).to.be.empty;
            expect(sent(0x18A)).to.equal(1);
        });

        it('should not process an RPDO that is too short', function () {
            consumer.nmt.sendInternalCommand(NmtCommand.ENTER_OPERATIONAL);

            // The mapping has 7 bytes.
            consumer.receive({ id: 0x18A, data: Buffer.from([1, 2, 3]) });
            expect(consumer.od.getValue(0x2000)).to.equal(0);
            expect(consumer.od.getValue(0x2001)).to.equal(0);

            // Bytes after the mapping are ignored.
            consumer.receive({ id: 0x18A, data: Buffer.alloc(8, 1) });
            expect(consumer.od.getValue(0x2000)).to.equal(1);
        });

        it('should report a short RPDO once, then clear it', function () {
            consumer.nmt.sendInternalCommand(NmtCommand.ENTER_OPERATIONAL);

            const faults = record(consumer.pdo, 'fault');
            const cleared = record(consumer.pdo, 'faultCleared');

            // The fault stays active, so the second RPDO is not a new fault.
            const short = { id: 0x18A, data: Buffer.from([1, 2, 3]) };
            consumer.receive(short);
            consumer.receive(short);

            // The error info is the COB-ID of the PDO.
            expect(faults).to.have.lengthOf(1);
            expect(faults[0].code).to.equal(EmcyCode.PDO_LENGTH);
            expect(faults[0].info.readUInt16LE()).to.equal(0x18A);
            expect(cleared).to.be.empty;

            // A good PDO ends the fault.
            consumer.receive({ id: 0x18A, data: Buffer.alloc(7) });
            expect(cleared).to.deep.equal(faults);

            // The fault also ends when the PDO stops.
            consumer.receive(short);
            consumer.nmt.sendInternalCommand(NmtCommand.ENTER_PRE_OPERATIONAL);
            expect(faults).to.have.lengthOf(2);
            expect(cleared).to.have.lengthOf(2);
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

            producer.nmt.sendInternalCommand(NmtCommand.ENTER_OPERATIONAL);
            consumer.nmt.sendInternalCommand(NmtCommand.ENTER_OPERATIONAL);
        });

        it('should stop a TPDO when bit 31 is set', async function () {
            producer.od.setValue(0x1800, 1, off);
            producer.od.setValue(0x2000, 0, 1);
            await settle();

            expect(sent(0x18A)).to.equal(0);
            expect(() => producer.pdo.write(1)).to.throw().with.property('code', notMapped);
        });

        it('should start a TPDO when bit 31 is cleared', async function () {
            producer.od.setValue(0x1800, 1, off);
            producer.od.setValue(0x1800, 1, 0x18A);

            const received = waitFor(consumer.pdo, 'pdo');
            producer.od.setValue(0x2000, 0, 1);

            await received;
            expect(sent(0x18A)).to.equal(1);
            expect(consumer.od.getValue(0x2000)).to.equal(1);
        });

        it('should stop and start an RPDO with bit 31', async function () {
            consumer.od.setValue(0x1400, 1, off);

            const received = record(consumer.pdo, 'pdo');
            producer.od.setValue(0x2000, 0, 1);
            await settle();
            expect(sent(0x18A)).to.equal(1);
            expect(received).to.be.empty;
            expect(consumer.od.getValue(0x2000)).to.equal(0);

            consumer.od.setValue(0x1400, 1, 0x18A);

            producer.od.setValue(0x2000, 0, 2);
            await settle();
            expect(received).to.have.lengthOf(1);
            expect(consumer.od.getValue(0x2000)).to.equal(2);
        });

        it('should use the new mapping when the TPDO is turned on',
            async function () {
                producer.od.setValue(0x1800, 1, off);
                producer.od.setValue(0x1A00, 0, 1);
                producer.od.setValue(0x1800, 1, 0x18A);

                producer.od.setValue(0x2000, 0, 3);
                await settle();

                const messages = bus.filter((m) => m.id === 0x18A);
                expect(messages).to.have.lengthOf(1);
                expect(messages[0].data).to.deep.equal(Buffer.from([3]));
            });

        it('should follow a write to bit 31 over SDO', async function () {
            producer.od.addSdoServerParameter(consumer.nodeId, 0x58A, 0x60A);
            consumer.od.addSdoClientParameter(producer.nodeId, 0x60A, 0x58A);

            await consumer.sdoClient.download({
                nodeId: producer.nodeId,
                index: 0x1800,
                subIndex: 1,
                dataType: DataType.UNSIGNED32,
                data: off,
                timeout: 1000,
            });

            producer.od.setValue(0x2000, 0, 1);
            await settle();
            expect(sent(0x18A)).to.equal(0);

            await consumer.sdoClient.download({
                nodeId: producer.nodeId,
                index: 0x1800,
                subIndex: 1,
                dataType: DataType.UNSIGNED32,
                data: 0x18A,
                timeout: 1000,
            });

            const received = waitFor(consumer.pdo, 'pdo');
            producer.od.setValue(0x2000, 0, 2);
            await received;
            expect(consumer.od.getValue(0x2000)).to.equal(2);
        });

        it('should not start a TPDO when bit 31 is set before start',
            async function () {
                producer.stop();
                producer.od.setValue(0x1800, 1, off);
                producer.start();
                producer.nmt.sendInternalCommand(NmtCommand.ENTER_OPERATIONAL);

                producer.od.setValue(0x2000, 0, 1);
                await settle();
                expect(sent(0x18A)).to.equal(0);

                producer.od.setValue(0x1800, 1, 0x18A);
                producer.od.setValue(0x2000, 0, 2);
                await settle();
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

            // The value does not change, so only the timer sends.
            const second = waitFor(
                producer, 'message', () => sent(0x18A) === 2);

            producer.nmt.sendInternalCommand(NmtCommand.ENTER_OPERATIONAL);
            await second;
        });

        it('should send a change before the event timer ends',
            async function () {
                // Transmission type 255 is event-driven too.
                producer.od.addTransmitPdo({
                    cobId: 0x18A,
                    transmissionType: 255,
                    eventTime: 10000,
                    dataObjects: addDataObjects(producer),
                });

                producer.nmt.sendInternalCommand(NmtCommand.ENTER_OPERATIONAL);
                producer.od.setValue(0x2000, 0, 1);
                await settle();

                expect(sent(0x18A)).to.equal(1);
            });

        it('should hold back changes for the inhibit time', async function () {
            producer.od.addTransmitPdo({
                cobId: 0x18A,
                transmissionType: 254,
                inhibitTime: 500, // 50 ms, the unit is 100 μs
                dataObjects: addDataObjects(producer),
            });

            producer.nmt.sendInternalCommand(NmtCommand.ENTER_OPERATIONAL);
            consumer.nmt.sendInternalCommand(NmtCommand.ENTER_OPERATIONAL);

            // The first change does not wait.
            producer.od.setValue(0x2000, 0, 1);
            await settle();
            expect(sent(0x18A)).to.equal(1);

            // The changes in the inhibit time become one PDO, which has
            // the last value.
            const received = waitFor(consumer.pdo, 'pdo');
            for (let i = 2; i <= 5; ++i)
                producer.od.setValue(0x2000, 0, i);

            await received;
            await settle();
            expect(sent(0x18A)).to.equal(2);
            expect(consumer.od.getValue(0x2000)).to.equal(5);
        });

        it('should start on the SYNC start value', async function () {
            producer.od.setSyncCobId(0x80);
            producer.od.addTransmitPdo({
                cobId: 0x18A,
                transmissionType: 2,
                syncStart: 3,
                dataObjects: addDataObjects(producer),
            });

            producer.nmt.sendInternalCommand(NmtCommand.ENTER_OPERATIONAL);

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

            producer.nmt.sendInternalCommand(NmtCommand.ENTER_OPERATIONAL);
            consumer.nmt.sendInternalCommand(NmtCommand.ENTER_OPERATIONAL);

            // No change, so the SYNC sends nothing.
            consumer.sync.write();
            await settle();
            expect(sent(0x18A)).to.equal(0);

            // A change waits for the next SYNC.
            producer.od.setValue(0x2000, 0, 1);
            producer.od.setValue(0x2000, 0, 2);
            await settle();
            expect(sent(0x18A)).to.equal(0);

            consumer.sync.write();
            consumer.sync.write();
            await settle();

            expect(sent(0x18A)).to.equal(1);
            expect(consumer.od.getValue(0x2000)).to.equal(2);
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

            producer.nmt.sendInternalCommand(NmtCommand.ENTER_OPERATIONAL);
            consumer.nmt.sendInternalCommand(NmtCommand.ENTER_OPERATIONAL);

            for (let i = 0; i < 6; ++i)
                consumer.sync.write();

            await settle();
            expect(sent(0x80)).to.equal(6);
            expect(sent(0x18A)).to.equal(3);
        });

        it('should send on the SYNC that the device produces', async function () {
            producer.od.setSyncCobId(0x80);
            producer.od.setSyncGenerationEnable(true);
            producer.od.addTransmitPdo({
                cobId: 0x18A,
                transmissionType: 1,
                dataObjects: addDataObjects(producer),
            });

            producer.nmt.sendInternalCommand(NmtCommand.ENTER_OPERATIONAL);

            for (let i = 0; i < 3; ++i)
                producer.sync.write();

            await settle();
            expect(sent(0x18A)).to.equal(3);
        });
    });

    describe('Bit mapping', function () {
        /**
         * Add two 1-bit flags and a 32-bit integer, and map them with their
         * bit lengths.
         *
         * @param {object} device - device to change.
         * @param {string} add - addReceivePdo or addTransmitPdo.
         * @param {number} index - communication parameter index.
         */
        function addBitPdo(device, add, index) {
            const od = device.od;
            const objects = [0x2104, 0x2105].map((i) => od.addEntry(i, {
                parameterName: 'Flag',
                dataType: DataType.BOOLEAN,
            }));

            objects.push(od.addEntry(0x2102, {
                parameterName: 'Long',
                dataType: DataType.INTEGER32,
            }));

            od[add]({ cobId: 0x28A, dataObjects: objects }, { index });

            const mapping = od.getEntry(index + 0x200);
            mapping[1].value = 0x21040001;
            mapping[2].value = 0x21050001;
            mapping[3].value = 0x21020020;
        }

        it('should read objects that are not whole bytes', function () {
            addBitPdo(consumer, 'addReceivePdo', 0x1410);
            consumer.nmt.sendInternalCommand(NmtCommand.ENTER_OPERATIONAL);

            // (true, true, -7): -7 starts at bit 2.
            consumer.receive({
                id: 0x28A,
                data: Buffer.from([0xE7, 0xFF, 0xFF, 0xFF, 0x03]),
            });

            expect(consumer.od.getValue(0x2104)).to.equal(true);
            expect(consumer.od.getValue(0x2105)).to.equal(true);
            expect(consumer.od.getValue(0x2102)).to.equal(-7);

            // (false, true, 5)
            consumer.receive({
                id: 0x28A,
                data: Buffer.from([0x16, 0x00, 0x00, 0x00, 0x00]),
            });

            expect(consumer.od.getValue(0x2104)).to.equal(false);
            expect(consumer.od.getValue(0x2105)).to.equal(true);
            expect(consumer.od.getValue(0x2102)).to.equal(5);
        });

        it('should write objects that are not whole bytes', async function () {
            addBitPdo(producer, 'addTransmitPdo', 0x1810);
            producer.nmt.sendInternalCommand(NmtCommand.ENTER_OPERATIONAL);

            producer.od.setValue(0x2104, 0, true);
            producer.od.setValue(0x2105, 0, true);
            producer.od.setValue(0x2102, 0, -7);
            await settle();

            const frames = bus.filter((m) => m.id === 0x28A);
            expect(frames).to.have.lengthOf(1);
            expect(frames[0].data).to.deep.equal(
                Buffer.from([0xE7, 0xFF, 0xFF, 0xFF, 0x03]));

            producer.od.setValue(0x2104, 0, false);
            await settle();
            expect(bus.filter((m) => m.id === 0x28A)[1].data).to.deep.equal(
                Buffer.from([0xE6, 0xFF, 0xFF, 0xFF, 0x03]));
        });
    });

    describe('Remote request', function () {
        /**
         * Count the data frames on the bus with a COB-ID.
         *
         * @param {number} cobId - COB-ID to count.
         * @returns {number} data frame count.
         */
        function sentData(cobId) {
            return bus.filter((m) => m.id === cobId && !m.rtr).length;
        }

        /**
         * Add a TPDO to the producer, and enter OPERATIONAL.
         *
         * @param {number} transmissionType - transmission type.
         * @param {number} [cobId] - COB-ID of the TPDO.
         */
        function addTpdo(transmissionType, cobId = 0x18A) {
            producer.od.addTransmitPdo({
                cobId,
                transmissionType,
                dataObjects: addDataObjects(producer),
            });

            producer.nmt.sendInternalCommand(NmtCommand.ENTER_OPERATIONAL);
            consumer.nmt.sendInternalCommand(NmtCommand.ENTER_OPERATIONAL);
        }

        it('should send an RTR-only TPDO on request', async function () {
            addTpdo(253);

            // A change does not send the TPDO.
            producer.od.setValue(0x2000, 0, 7);
            await settle();
            expect(sentData(0x18A)).to.equal(0);

            const received = waitFor(consumer.pdo, 'pdo');
            consumer.pdo.request(1);
            await received;

            const request = bus.find((m) => m.rtr);
            expect(request.id).to.equal(0x18A);
            expect(request.data).to.have.lengthOf(7);
            expect(sentData(0x18A)).to.equal(1);
            expect(consumer.od.getValue(0x2000)).to.equal(7);
        });

        it('should send the data of the last SYNC for type 252',
            async function () {
                addTpdo(252);
                consumer.od.setSyncCobId(0x80);
                consumer.od.setSyncGenerationEnable(true);
                consumer.nmt.sendInternalCommand(
                    NmtCommand.ENTER_PRE_OPERATIONAL);
                consumer.nmt.sendInternalCommand(NmtCommand.ENTER_OPERATIONAL);

                producer.od.setValue(0x2000, 0, 1);
                consumer.sync.write();
                await settle();
                producer.od.setValue(0x2000, 0, 2);
                await settle();

                // The SYNC does not send the TPDO.
                expect(sentData(0x18A)).to.equal(0);

                consumer.pdo.request({ cobId: 0x18A });
                await settle();
                expect(sentData(0x18A)).to.equal(1);
                expect(consumer.od.getValue(0x2000)).to.equal(1);
            });

        it('should answer a request for an event-driven TPDO',
            async function () {
                addTpdo(254);

                consumer.pdo.request(1);
                await settle();
                expect(sentData(0x18A)).to.equal(1);
            });

        it('should not answer when bit 30 of the COB-ID is set',
            async function () {
                const warnings = record(producer, 'warning');
                addTpdo(253, 0x4000018A);
                expect(warnings.map((w) => w.code))
                    .to.deep.equal(['ERR_PDO_RTR']);

                consumer.pdo.request(1);
                await settle();
                expect(bus.filter((m) => m.rtr)).to.have.lengthOf(1);
                expect(sentData(0x18A)).to.equal(0);
            });

        it('should ignore a remote frame that is not for a TPDO', function () {
            addTpdo(253);
            const errors = record(producer, 'error');
            const before = bus.length;

            producer.receive({ id: 0x60A, data: Buffer.alloc(8), rtr: true });
            producer.receive({ id: 0x18B, data: Buffer.alloc(0), rtr: true });
            producer.receive({
                id: 0x18A, data: Buffer.alloc(0), rtr: true, ext: true,
            });

            expect(errors).to.be.empty;
            expect(bus).to.have.lengthOf(before);
        });

        it('should not request an RPDO that is not mapped', function () {
            expect(() => consumer.pdo.request(1))
                .to.throw().with.property('code', notMapped);

            consumer.nmt.sendInternalCommand(NmtCommand.ENTER_OPERATIONAL);
            expect(() => consumer.pdo.request(2))
                .to.throw().with.property('code', notMapped);
            expect(() => consumer.pdo.request({ cobId: 0x18B }))
                .to.throw().with.property('code', notMapped);
            expect(() => consumer.pdo.request(0)).to.throw(TypeError);
        });
    });

    describe('Synchronous RPDO', function () {
        beforeEach(function () {
            consumer.od.addReceivePdo({
                cobId: 0x28A,
                transmissionType: 1,
                dataObjects: [consumer.od.getEntry(0x2000)],
            }, { index: 0x1410 });

            consumer.nmt.sendInternalCommand(NmtCommand.ENTER_OPERATIONAL);
        });

        it('should write the data at the next SYNC', function () {
            const received = record(consumer.pdo, 'pdo');
            const sync = () => consumer.receive({
                id: 0x80,
                data: Buffer.alloc(0),
            });

            consumer.receive({ id: 0x28A, data: Buffer.from([5]) });
            consumer.receive({ id: 0x28A, data: Buffer.from([6]) });
            expect(consumer.od.getValue(0x2000)).to.equal(0);
            expect(received).to.be.empty;

            // The last RPDO before the SYNC is used.
            sync();
            expect(consumer.od.getValue(0x2000)).to.equal(6);
            expect(received).to.have.lengthOf(1);

            // A SYNC with no new RPDO changes nothing.
            consumer.od.setValue(0x2000, 0, 1);
            sync();
            expect(consumer.od.getValue(0x2000)).to.equal(1);
            expect(received).to.have.lengthOf(1);
        });

        it('should drop the data when the RPDO stops', function () {
            consumer.receive({ id: 0x28A, data: Buffer.from([5]) });
            consumer.nmt.sendInternalCommand(NmtCommand.ENTER_PRE_OPERATIONAL);
            consumer.nmt.sendInternalCommand(NmtCommand.ENTER_OPERATIONAL);

            consumer.receive({ id: 0x80, data: Buffer.alloc(0) });
            expect(consumer.od.getValue(0x2000)).to.equal(0);
        });

        it('should warn when COB-ID SYNC is missing', function () {
            const warnings = record(consumer, 'warning');
            consumer.nmt.sendInternalCommand(NmtCommand.ENTER_PRE_OPERATIONAL);
            consumer.od.removeEntry(0x1005);
            consumer.nmt.sendInternalCommand(NmtCommand.ENTER_OPERATIONAL);

            expect(warnings.map((w) => w.code))
                .to.deep.equal(['ERR_PDO_NO_SYNC']);
        });
    });
});
