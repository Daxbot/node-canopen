const { NmtState } = require('../../index');
const {
    expect, createBus, stopAll, waitFor, collect,
} = require('../helpers');

describe('Nmt', function () {
    let master;
    let nodeA;
    let nodeB;

    beforeEach(function () {
        [master, nodeA, nodeB] = createBus(0x1, 0xA, 0xB);
        master.start();
        nodeA.start();
        nodeB.start();
    });

    afterEach(stopAll);

    describe('Node control', function () {
        it('should enter PRE_OPERATIONAL on start', function () {
            expect(master.state).to.equal(NmtState.PRE_OPERATIONAL);
            expect(nodeA.state).to.equal(NmtState.PRE_OPERATIONAL);
        });

        it('should command one node', async function () {
            const commands = [
                ['startNode', NmtState.OPERATIONAL],
                ['stopNode', NmtState.STOPPED],
                ['enterPreOperational', NmtState.PRE_OPERATIONAL],
            ];

            for (const [command, expected] of commands) {
                const changed = waitFor(nodeA.nmt, 'changeState');
                master.nmt[command](nodeA.id);

                expect(await changed).to.equal(expected);
                expect(nodeA.state).to.equal(expected);
            }

            // The command was only for node A.
            expect(master.state).to.equal(NmtState.PRE_OPERATIONAL);
            expect(nodeB.state).to.equal(NmtState.PRE_OPERATIONAL);
        });

        it('should command all nodes with id 0', async function () {
            const changed = Promise.all([
                waitFor(nodeA.nmt, 'changeState'),
                waitFor(nodeB.nmt, 'changeState'),
            ]);

            master.nmt.startNode(0);
            await changed;

            for (const device of [master, nodeA, nodeB])
                expect(device.state).to.equal(NmtState.OPERATIONAL);
        });

        it('should command only itself with no id', async function () {
            const messages = collect(master, 'message', 20);
            master.nmt.startNode();

            expect(master.state).to.equal(NmtState.OPERATIONAL);
            expect(await messages).to.be.empty;
            expect(nodeA.state).to.equal(NmtState.PRE_OPERATIONAL);
        });

        it('should request a reset of the commanded node', async function () {
            const reset = waitFor(nodeA.nmt, 'reset');
            master.nmt.resetNode(nodeA.id);
            await reset;

            // The device restarts after a reset.
            await waitFor(nodeA.nmt, 'changeState',
                (state) => state === NmtState.PRE_OPERATIONAL);
        });
    });

    describe('Heartbeat', function () {
        it('should report the state of a heartbeat producer', async function () {
            master.od.addHeartbeatConsumer(nodeA.id, 100);
            nodeA.od.setHeartbeatProducerTime(5);

            let heartbeat = await waitFor(master.nmt, 'heartbeat');
            expect(heartbeat).to.deep.equal({
                deviceId: nodeA.id,
                state: NmtState.PRE_OPERATIONAL,
            });

            // A new event comes when the state of the producer changes.
            master.nmt.startNode(nodeA.id);
            heartbeat = await waitFor(master.nmt, 'heartbeat');
            expect(heartbeat).to.deep.equal({
                deviceId: nodeA.id,
                state: NmtState.OPERATIONAL,
            });
        });

        it('should ignore a producer that is not in 0x1016', async function () {
            master.od.addHeartbeatConsumer(nodeA.id, 100);
            nodeB.od.setHeartbeatProducerTime(5);

            expect(await collect(master.nmt, 'heartbeat', 30)).to.be.empty;
        });

        it('should time out when the heartbeat stops', async function () {
            master.od.addHeartbeatConsumer(nodeA.id, 50);
            nodeA.od.setHeartbeatProducerTime(5);
            await waitFor(master.nmt, 'heartbeat');

            // No timeout while the heartbeat arrives.
            expect(await collect(master.nmt, 'timeout', 100)).to.be.empty;

            // A producer time of 0 stops the heartbeat.
            const timeout = waitFor(master.nmt, 'timeout');
            nodeA.od.setHeartbeatProducerTime(0);
            expect(await timeout).to.equal(nodeA.id);
        });

        it('should stop the heartbeat when 0x1017 is removed', async function () {
            master.od.addHeartbeatConsumer(nodeA.id, 20);
            nodeA.od.setHeartbeatProducerTime(5);
            await waitFor(master.nmt, 'heartbeat');

            const timeout = waitFor(master.nmt, 'timeout');
            nodeA.od.removeEntry(0x1017);
            expect(await timeout).to.equal(nodeA.id);
        });

        it('should report a producer again after a timeout', async function () {
            master.od.addHeartbeatConsumer(nodeA.id, 20);
            nodeA.od.setHeartbeatProducerTime(5);
            await waitFor(master.nmt, 'heartbeat');

            nodeA.od.setHeartbeatProducerTime(0);
            await waitFor(master.nmt, 'timeout');

            const heartbeat = waitFor(master.nmt, 'heartbeat');
            nodeA.od.setHeartbeatProducerTime(5);
            expect((await heartbeat).deviceId).to.equal(nodeA.id);
        });
    });

    describe('getNodeState', function () {
        it('should return the state of this device', async function () {
            expect(await master.nmt.getNodeState())
                .to.equal(NmtState.PRE_OPERATIONAL);
            expect(await master.nmt.getNodeState({ deviceId: master.id }))
                .to.equal(NmtState.PRE_OPERATIONAL);
        });

        it('should return the state of a heartbeat producer', async function () {
            master.od.addHeartbeatConsumer(nodeA.id, 100);
            nodeA.od.setHeartbeatProducerTime(5);
            nodeA.nmt.startNode();
            await waitFor(master.nmt, 'heartbeat');

            expect(await master.nmt.getNodeState(nodeA.id))
                .to.equal(NmtState.OPERATIONAL);
            expect(await master.nmt.getNodeState({ deviceId: nodeA.id }))
                .to.equal(NmtState.OPERATIONAL);

            // With a timeout, wait for the next heartbeat.
            expect(await master.nmt.getNodeState(
                { deviceId: nodeA.id, timeout: 50 }))
                .to.equal(NmtState.OPERATIONAL);
        });

        it('should return null if no heartbeat arrives', async function () {
            master.od.addHeartbeatConsumer(nodeA.id, 10);
            expect(await master.nmt.getNodeState(nodeA.id)).to.equal(null);
        });

        it('should reject a device that is not in 0x1016', async function () {
            await expect(master.nmt.getNodeState(nodeA.id))
                .to.be.rejectedWith(ReferenceError);
        });
    });
});
