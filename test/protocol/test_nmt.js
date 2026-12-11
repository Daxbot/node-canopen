const {
    AccessType, DataType, EmcyCode, NmtState, ObjectType,
} = require('../../index');
const {
    expect, connect, createBus, createDevice, stopAll, waitFor, settle,
    record, collect,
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

        it('should send the boot-up message on start', async function () {
            const node = createDevice({ id: 0xC });
            const log = connect(master, node);

            node.start();
            expect(log).to.have.lengthOf(1);
            expect(log[0].id).to.equal(0x70C);
            expect(log[0].data).to.deep.equal(Buffer.from([0]));

            // A reset gives a new boot-up message.
            log.length = 0;
            node.nmt.resetCommunication();
            await waitFor(node.nmt, 'changeState',
                (state) => state === NmtState.PRE_OPERATIONAL);

            expect(log).to.have.lengthOf(1);
            expect(log[0].id).to.equal(0x70C);
            expect(log[0].data).to.deep.equal(Buffer.from([0]));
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
            const messages = record(master, 'message');
            master.nmt.startNode();
            await settle();

            expect(master.state).to.equal(NmtState.OPERATIONAL);
            expect(messages).to.be.empty;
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

        it('should report only the producers that it monitors', function () {
            // A heartbeat time of 0 means that the entry is not in use.
            master.od.addHeartbeatConsumer(0x20, 0);
            master.od.addHeartbeatConsumer(100, 100);

            const heartbeats = record(master.nmt, 'heartbeat');
            const data = Buffer.alloc(8, NmtState.OPERATIONAL);

            // Not in 0x1016, then the entry that is not in use
            master.receive({ id: 0x721, data });
            master.receive({ id: 0x720, data });

            // 0x7E4 is an LSS identifier, and 0x7E4 & 0x7F is 100.
            master.receive({ id: 0x7E4, data });
            expect(heartbeats).to.be.empty;

            master.receive({ id: 0x764, data });
            expect(heartbeats).to.deep.equal(
                [{ deviceId: 100, state: NmtState.OPERATIONAL }]);
        });

        it('should ignore the reserved bit of the state', async function () {
            master.od.addHeartbeatConsumer(0x20, 100);

            const heartbeat = waitFor(master.nmt, 'heartbeat');
            master.receive({ id: 0x720, data: Buffer.from([0x85]) });
            expect((await heartbeat).state).to.equal(NmtState.OPERATIONAL);
        });

        it('should report a boot-up message', async function () {
            master.od.addHeartbeatConsumer(nodeA.id, 20);
            nodeA.od.setHeartbeatProducerTime(5);
            await waitFor(master.nmt, 'heartbeat');

            const heartbeat = waitFor(master.nmt, 'heartbeat');
            nodeA.nmt.resetCommunication();
            expect((await heartbeat).state).to.equal(NmtState.INITIALIZING);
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
    });

    describe('Heartbeat time-out', function () {
        beforeEach(async function () {
            master.od.addHeartbeatConsumer(nodeA.id, 20);
            nodeA.od.setHeartbeatProducerTime(5);
            await waitFor(master.nmt, 'heartbeat');
        });

        it('should leave OPERATIONAL by default', async function () {
            master.nmt.startNode();
            expect(master.state).to.equal(NmtState.OPERATIONAL);

            nodeA.od.setHeartbeatProducerTime(0);
            await waitFor(master.nmt, 'timeout');
            expect(master.state).to.equal(NmtState.PRE_OPERATIONAL);
        });

        it('should obey the error behavior object (0x1029)', async function () {
            master.od.addEntry(0x1029, {
                parameterName: 'Error behavior',
                objectType: ObjectType.ARRAY,
            });
            const behavior = master.od.addSubEntry(0x1029, 1, {
                parameterName: 'Communication error',
                dataType: DataType.UNSIGNED8,
                accessType: AccessType.READ_WRITE,
            });

            // 1: no change of the NMT state
            behavior.value = 1;
            master.nmt.startNode();
            nodeA.od.setHeartbeatProducerTime(0);
            await waitFor(master.nmt, 'timeout');
            expect(master.state).to.equal(NmtState.OPERATIONAL);

            // 2: change to NMT state stopped
            behavior.value = 2;
            nodeA.od.setHeartbeatProducerTime(5);
            await waitFor(master.nmt, 'heartbeat');
            nodeA.od.setHeartbeatProducerTime(0);
            await waitFor(master.nmt, 'timeout');
            expect(master.state).to.equal(NmtState.STOPPED);
        });

        it('should report a fault until the heartbeat is back', async function () {
            // The error info is the node-ID of the producer.
            const expected = {
                code: EmcyCode.HEARTBEAT,
                info: Buffer.from([nodeA.id]),
            };

            const fault = waitFor(master.nmt, 'fault');
            nodeA.od.setHeartbeatProducerTime(0);
            expect(await fault).to.deep.equal(expected);

            const cleared = waitFor(master.nmt, 'faultCleared');
            nodeA.od.setHeartbeatProducerTime(5);
            expect(await cleared).to.deep.equal(expected);
        });

        it('should clear the fault of a consumer that is removed', async function () {
            const fault = waitFor(master.nmt, 'fault');
            nodeA.od.setHeartbeatProducerTime(0);
            await fault;

            const cleared = record(master.nmt, 'faultCleared');
            master.od.removeEntry(0x1016);
            expect(cleared).to.have.lengthOf(1);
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
