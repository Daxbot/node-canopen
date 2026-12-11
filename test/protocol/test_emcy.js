const { EmcyCode, EmcyMessage, EmcyType } = require('../../index');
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
        producer.emcy.write(
            EmcyType.VOLTAGE_MAINS, { info: Buffer.from([1, 2, 3]) });

        const { cobId, em } = await received;
        expect(cobId).to.equal(0x8A);
        expect(em).to.be.an.instanceof(EmcyMessage);
        expect(em.code).to.equal(EmcyType.VOLTAGE_MAINS);
        expect(em.register).to.equal(producer.od.getErrorRegister());
        expect([...em.info]).to.deep.equal([1, 2, 3, 0, 0]);
    });

    it('should add the error to the history (0x1003)', function () {
        producer.od.setErrorHistoryLength(2);

        producer.emcy.write(0x1000, { info: Buffer.from([1, 2, 3, 4, 5]) });
        producer.emcy.write(0x2000);

        // An error reset is not an error.
        producer.emcy.write(0x0000);

        expect(producer.od.getErrorHistory()).to.deep.equal([
            { code: 0x2000, info: 0 },
            { code: 0x1000, info: 0x0201 },
        ]);
    });

    it('should take the error code, then the options', function () {
        // The error code is the argument of the service. One call form
        // only.
        expect(() => producer.emcy.write({ code: EmcyCode.HEARTBEAT }))
            .to.throw(TypeError);
        expect(() => producer.emcy.write(0x1000, Buffer.from([1])))
            .to.throw(TypeError);
        expect(() => producer.emcy.write()).to.throw(TypeError);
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
            .to.throw().with.property('code', 'ERR_EMCY_DISABLED');

        producer.od.setEmcyCobId(0x8A);
        producer.od.setEmcyValid(false);
        expect(() => producer.emcy.write(EmcyType.GENERIC_ERROR))
            .to.throw().with.property('code', 'ERR_EMCY_DISABLED');
    });

    it('should reject info that does not fit the message', function () {
        expect(() => producer.emcy.write(0x1000, { info: Buffer.alloc(6) }))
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
        const describe = (code) => new EmcyMessage({ code }).toString();

        expect(describe(EmcyCode.CAN_OVERRUN)).to.equal('CAN overrun');
        expect(describe(EmcyType.TEMPERATURE_GENERAL | 0x12))
            .to.equal('Temperature error');
        expect(describe(0xA000)).to.match(/Unknown.*a000/);

        expect(() => new EmcyMessage(0x1000)).to.throw(TypeError);
    });
});
