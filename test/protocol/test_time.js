const {
    expect, createBus, stopAll, waitFor, settle, record,
} = require('../helpers');

describe('Time', function () {
    let producer;
    let consumer;

    beforeEach(function () {
        [producer, consumer] = createBus(0xA, 0xB);
        producer.od.setTimeCobId(0x100);
        producer.od.setTimeProducerEnable(true);
        consumer.od.setTimeCobId(0x100);
        consumer.od.setTimeConsumerEnable(true);

        producer.start();
        consumer.start();
    });

    afterEach(stopAll);

    it('should deliver a time stamp to the consumer', async function () {
        const date = new Date('2024-02-29T12:34:56.789Z');

        const received = waitFor(consumer.time, 'time');
        producer.time.write(date);

        expect(await received).to.deep.equal(date);
    });

    it('should send the current time by default', async function () {
        const before = Date.now();

        const received = waitFor(consumer.time, 'time');
        producer.time.write();

        expect((await received).getTime())
            .to.be.within(before, Date.now());
    });

    it('should not write if production is not configured', function () {
        // The consumer has the COB-ID, but does not produce TIME.
        expect(() => consumer.time.write())
            .to.throw().with.property('code', 'ERR_TIME_DISABLED');

        producer.od.removeEntry(0x1012);
        expect(() => producer.time.write())
            .to.throw().with.property('code', 'ERR_TIME_DISABLED');
    });

    it('should follow object dictionary changes while it runs', async function () {
        consumer.od.setTimeConsumerEnable(false);

        const received = record(consumer.time, 'time');
        producer.time.write();
        await settle();
        expect(received).to.be.empty;

        consumer.od.setTimeConsumerEnable(true);

        producer.time.write();
        await settle();
        expect(received).to.have.lengthOf(1);
    });
});
