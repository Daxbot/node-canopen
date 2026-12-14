const {
    expect, createBus, stopAll, waitForCount, heartbeats, settle, record,
} = require('../helpers');

describe('Sync', function () {
    let producer;
    let consumer;

    beforeEach(function () {
        [producer, consumer] = createBus(0xA, 0xB);
        producer.od.setSyncCobId(0x80);
        producer.od.setSyncGenerationEnable(true);
        consumer.od.setSyncCobId(0x80);

        producer.start();
        consumer.start();
    });

    afterEach(stopAll);

    /**
     * Collect SYNC counter values from the consumer.
     *
     * @param {number} count - number of SYNC objects to wait for.
     * @returns {Promise<Array>} the counter values.
     */
    function nextSyncs(count) {
        return waitForCount(consumer.sync, 'sync', count);
    }

    it('should produce SYNC on the cycle period', async function () {
        const syncs = nextSyncs(3);
        producer.od.setSyncCyclePeriod(2000); // 2 ms

        // There is no counter without 0x1019.
        expect(await syncs).to.deep.equal([undefined, undefined, undefined]);
    });

    it('should count from 1 to the overflow value', async function () {
        const syncs = nextSyncs(5);
        producer.od.setSyncOverflow(3);
        producer.od.setSyncCyclePeriod(2000);

        expect(await syncs).to.deep.equal([1, 2, 3, 1, 2]);
    });

    it('should accept the cycle period 0, which means not used', function () {
        producer.od.setSyncCyclePeriod(2000);
        producer.od.setSyncCyclePeriod(0);
        expect(producer.od.getSyncCyclePeriod()).to.equal(0);
    });

    it('should produce SYNC on request', async function () {
        const syncs = nextSyncs(2);
        producer.sync.write();
        producer.sync.write(7);

        expect(await syncs).to.deep.equal([undefined, 7]);
    });

    it('should not write if generation is not configured', function () {
        // The consumer has the COB-ID, but does not generate SYNC.
        expect(() => consumer.sync.write())
            .to.throw().with.property('code', 'ERR_SYNC_DISABLED');

        producer.od.removeEntry(0x1005);
        expect(() => producer.sync.write())
            .to.throw().with.property('code', 'ERR_SYNC_DISABLED');
    });

    it('should ignore SYNC on a different COB-ID', async function () {
        consumer.od.setSyncCobId(0x81);

        const syncs = record(consumer.sync, 'sync');
        producer.sync.write();
        await settle();

        expect(syncs).to.be.empty;
    });

    it('should stop when the object dictionary disables it', async function () {
        const stops = [
            () => producer.od.setSyncGenerationEnable(false),
            () => producer.od.removeEntry(0x1006),
        ];

        // The heartbeat of the producer is the clock.
        producer.od.setHeartbeatProducerTime(5);

        for (const stop of stops) {
            producer.od.setSyncGenerationEnable(true);
            producer.od.setSyncCyclePeriod(2000);
            await nextSyncs(1);

            stop();

            // Let a SYNC that is on the bus arrive.
            await settle();

            // This number of heartbeats takes longer than 5 SYNC periods.
            const syncs = record(consumer.sync, 'sync');
            await heartbeats(producer, 4);
            expect(syncs).to.be.empty;
        }
    });
});
