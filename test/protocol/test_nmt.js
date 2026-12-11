const {
    AccessType, DataType, EmcyCode, NmtState, ObjectType,
} = require('../../index');
const {
    expect, connect, createBus, createDevice, stopAll, waitFor, collect,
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

        it('should use only the ids 0x701 to 0x77F', async function () {
            // 0x7E4 is an LSS identifier, and 0x7E4 & 0x7F is 100.
            master.od.addHeartbeatConsumer(100, 100);

            const heartbeats = collect(master.nmt, 'heartbeat', 20);
            master.receive({ id: 0x7E4, data: Buffer.alloc(8, 5) });
            expect(await heartbeats).to.be.empty;
        });

        it('should ignore the reserved bit of the state', async function () {
            master.od.addHeartbeatConsumer(0x20, 100);

            const heartbeat = waitFor(master.nmt, 'heartbeat');
            master.receive({ id: 0x720, data: Buffer.from([0x85]) });
            expect((await heartbeat).state).to.equal(NmtState.OPERATIONAL);
        });

        it('should not use an entry with a heartbeat time of 0', function () {
            master.od.addHeartbeatConsumer(nodeA.id, 0);
            master.od.addHeartbeatConsumer(nodeB.id, 100);

            expect(Object.keys(master.nmt.consumers))
                .to.deep.equal([String(nodeB.id)]);
        });

        it('should report a boot-up message', async function () {
            master.od.addHeartbeatConsumer(nodeA.id, 20);
            nodeA.od.setHeartbeatProducerTime(5);
            await waitFor(master.nmt, 'heartbeat');

            const heartbeat = waitFor(master.nmt, 'heartbeat');
            nodeA.nmt.resetCommunication();
            expect((await heartbeat).state).to.equal(NmtState.INITIALIZING);
        });

        it('should make object 0x1017 an UNSIGNED16', function () {
            nodeA.od.setHeartbeatProducerTime(5);
            expect(nodeA.od.getEntry(0x1017).dataType)
                .to.equal(DataType.UNSIGNED16);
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

        it('should report a fault', async function () {
            const fault = waitFor(master.nmt, 'fault');
            nodeA.od.setHeartbeatProducerTime(0);

            const { code, info } = await fault;
            expect(code).to.equal(EmcyCode.HEARTBEAT);
            expect(info).to.deep.equal(Buffer.from([nodeA.id]));
        });

        it('should clear the fault when the heartbeat is back', async function () {
            const fault = waitFor(master.nmt, 'fault');
            nodeA.od.setHeartbeatProducerTime(0);
            await fault;

            const cleared = waitFor(master.nmt, 'faultCleared');
            nodeA.od.setHeartbeatProducerTime(5);

            const { code, info } = await cleared;
            expect(code).to.equal(EmcyCode.HEARTBEAT);
            expect(info).to.deep.equal(Buffer.from([nodeA.id]));
        });

        it('should set the error register during the fault', async function () {
            master.od.setEmcyCobId(0x81);
            nodeB.od.addEmcyConsumer(0x81);

            // The application has an error of its own.
            master.od.setErrorRegister({ generic: true, voltage: true });

            let emergency = waitFor(nodeB.emcy, 'emergency');
            nodeA.od.setHeartbeatProducerTime(0);

            // Generic, voltage and communication
            expect((await emergency).em.register).to.equal(0x15);
            expect(master.od.getErrorRegister()).to.equal(0x15);

            // The error reset shows the errors that stay.
            emergency = waitFor(nodeB.emcy, 'emergency');
            nodeA.od.setHeartbeatProducerTime(5);

            const { em } = await emergency;
            expect(em.code).to.equal(0x0000);
            expect(em.register).to.equal(0x05);
            expect(master.od.getErrorRegister()).to.equal(0x05);
        });

        it('should clear the error register with the last fault', async function () {
            master.od.addHeartbeatConsumer(nodeB.id, 20);
            nodeB.od.setHeartbeatProducerTime(5);
            await waitFor(master.nmt, 'heartbeat');

            let faults = Promise.all([
                waitFor(master.nmt, 'fault'),
                waitFor(master.nmt, 'fault', (f) => f.info[0] === nodeB.id),
            ]);
            nodeA.od.setHeartbeatProducerTime(0);
            nodeB.od.setHeartbeatProducerTime(0);
            await faults;
            expect(master.od.getErrorRegister()).to.equal(0x11);

            // One fault stays.
            faults = waitFor(master.nmt, 'faultCleared');
            nodeA.od.setHeartbeatProducerTime(5);
            await faults;
            expect(master.od.getErrorRegister()).to.equal(0x11);

            faults = waitFor(master.nmt, 'faultCleared');
            nodeB.od.setHeartbeatProducerTime(5);
            await faults;
            expect(master.od.getErrorRegister()).to.equal(0);
        });

        it('should clear the fault of a consumer that is removed', async function () {
            const fault = waitFor(master.nmt, 'fault');
            nodeA.od.setHeartbeatProducerTime(0);
            await fault;

            master.od.removeEntry(0x1016);
            expect(master.od.getErrorRegister()).to.equal(0);
        });

        it('should send an emergency object', async function () {
            master.od.setEmcyCobId(0x81);
            nodeB.od.addEmcyConsumer(0x81);

            const emergency = waitFor(nodeB.emcy, 'emergency');
            nodeA.od.setHeartbeatProducerTime(0);
            expect((await emergency).em.code).to.equal(EmcyCode.HEARTBEAT);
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
