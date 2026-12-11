const { EdsError, EmcyCode, EmcyMessage, EmcyType } = require('../../index');
const {
    expect, createBus, stopAll, waitFor, settle, record,
} = require('../helpers');

describe('Emcy', function () {
    let producer;
    let consumer;

    beforeEach(function () {
        [producer, consumer] = createBus(0xA, 0xB);
        producer.od.setEmcyCobId(0x8A);
        consumer.od.addEmcyConsumer(0x8A);

        producer.start();
        consumer.start();
    });

    afterEach(stopAll);

    it('should deliver an emergency to its consumer', async function () {
        producer.od.setErrorRegister({ generic: true, voltage: true });

        const received = waitFor(consumer.emcy, 'emergency');
        producer.emcy.write(EmcyType.VOLTAGE_MAINS, Buffer.from([1, 2, 3]));

        const { cobId, em } = await received;
        expect(cobId).to.equal(0x8A);
        expect(em).to.be.an.instanceof(EmcyMessage);
        expect(em.code).to.equal(EmcyType.VOLTAGE_MAINS);
        expect(em.register).to.equal(producer.od.getErrorRegister());
        expect([...em.info]).to.deep.equal([1, 2, 3, 0, 0]);
    });

    it('should add the error to the history (0x1003)', function () {
        producer.od.setErrorHistoryLength(2);

        producer.emcy.write(0x1000, Buffer.from([1, 2, 3, 4, 5]));
        producer.emcy.write(0x2000);

        // An error reset is not an error.
        producer.emcy.write(0x0000);

        expect(producer.od.getErrorHistory()).to.deep.equal([
            { code: 0x2000, info: 0 },
            { code: 0x1000, info: 0x0201 },
        ]);
    });

    it('should accept the arguments of write as an object', async function () {
        const received = waitFor(consumer.emcy, 'emergency');
        producer.emcy.write({
            code: EmcyCode.HEARTBEAT,
            info: Buffer.from([0xB]),
        });

        const { em } = await received;
        expect(em.code).to.equal(EmcyCode.HEARTBEAT);
        expect(em.info[0]).to.equal(0xB);
    });

    it('should ignore a producer that is not in 0x1028', async function () {
        producer.od.setEmcyCobId(0x8C);

        const received = record(consumer.emcy, 'emergency');
        producer.emcy.write(EmcyType.GENERIC_ERROR);
        await settle();

        expect(received).to.be.empty;
    });

    it('should not write if production is not configured', function () {
        producer.od.removeEntry(0x1014);
        expect(() => producer.emcy.write(EmcyType.GENERIC_ERROR))
            .to.throw(EdsError);

        producer.od.setEmcyCobId(0x8A);
        producer.od.setEmcyValid(false);
        expect(() => producer.emcy.write(EmcyType.GENERIC_ERROR))
            .to.throw(EdsError);
    });

    it('should reject info that does not fit the message', function () {
        expect(() => producer.emcy.write(0x1000, Buffer.alloc(6)))
            .to.throw(TypeError);
    });

    it('should hold back messages for the inhibit time', async function () {
        producer.od.setEmcyInhibitTime(500); // 50 ms

        const times = [];
        consumer.emcy.on('emergency', () => times.push(Date.now()));

        const received = waitFor(
            consumer.emcy, 'emergency', ({ em }) => em.code === 0x2000);

        producer.emcy.write(0x1000);
        producer.emcy.write(0x2000);
        await received;

        // Both messages arrive, and not closer than the inhibit time. Allow
        // some error in the timers.
        expect(times).to.have.lengthOf(2);
        expect(times[1] - times[0]).to.be.at.least(40);
    });

    it('should follow object dictionary changes while it runs', async function () {
        // Move the producer to a new COB-ID and add the matching consumer.
        producer.od.setEmcyCobId(0x9A);
        consumer.od.addEmcyConsumer(0x9A);

        const received = waitFor(consumer.emcy, 'emergency');
        producer.emcy.write(EmcyType.GENERIC_ERROR);

        expect((await received).cobId).to.equal(0x9A);
    });

    it('should describe an emergency code', function () {
        // An exact code, then the code class, then an unknown code.
        expect(new EmcyMessage(EmcyCode.CAN_OVERRUN).toString())
            .to.equal('CAN overrun');
        expect(new EmcyMessage(EmcyType.TEMPERATURE_GENERAL | 0x12).toString())
            .to.equal('Temperature error');
        expect(new EmcyMessage(0xA000).toString()).to.match(/Unknown.*a000/);
    });
});
