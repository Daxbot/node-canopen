const {
    AccessType, DataType, EmcyCode, NmtCommand, NmtState, ObjectType,
} = require('../../index');
const {
    expect, connect, createBus, createDevice, stopAll, waitFor, settle,
    record, collect,
} = require('../helpers');

/**
 * Wait for a heartbeat event that reports a change of the NMT state.
 *
 * @param {object} nmt - Nmt module.
 * @returns {Promise<object>} the event.
 */
function stateChange(nmt) {
    return waitFor(nmt, 'heartbeatEvent', (e) => e.reason === 'stateChange');
}

/**
 * Wait for a heartbeat event that reports a time-out.
 *
 * @param {object} nmt - Nmt module.
 * @param {string} [state] - 'occurred' or 'resolved'.
 * @returns {Promise<object>} the event.
 */
function timeoutEvent(nmt, state = 'occurred') {
    return waitFor(nmt, 'heartbeatEvent',
        (e) => e.reason === 'timeout' && e.state === state);
}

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
            const node = createDevice({ nodeId: 0xC });
            const log = connect(master, node);

            node.start();
            expect(log).to.have.lengthOf(1);
            expect(log[0].id).to.equal(0x70C);
            expect(log[0].data).to.deep.equal(Buffer.from([0]));

            // A reset gives a new boot-up message.
            log.length = 0;
            node.nmt.sendInternalCommand(NmtCommand.RESET_COMMUNICATION);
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
                master.nmt[command](nodeA.nodeId);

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

        it('should require the node-ID or 0 for all nodes', function () {
            // The argument of a node control service is a selection of a
            // node-ID or all nodes (CiA 301, Table 28).
            const services = ['startNode', 'stopNode', 'enterPreOperational',
                'resetNode', 'resetCommunication'];

            for (const service of services) {
                expect(() => master.nmt[service]()).to.throw(TypeError);
                expect(() => master.nmt[service](128)).to.throw(TypeError);
            }

            expect(master.state).to.equal(NmtState.PRE_OPERATIONAL);
        });

        it('should also command itself with its own node-ID', async function () {
            const messages = record(master, 'message');
            master.nmt.startNode(master.nodeId);
            await settle();

            // The command is sent, as CANopenNode does.
            expect(master.state).to.equal(NmtState.OPERATIONAL);
            expect(messages).to.have.lengthOf(1);
            expect(messages[0].data).to.deep.equal(
                Buffer.from([NmtCommand.ENTER_OPERATIONAL, master.nodeId]));
            expect(nodeA.state).to.equal(NmtState.PRE_OPERATIONAL);
        });

        it('should command only itself with a local service', async function () {
            const messages = record(master, 'message');
            master.nmt.sendInternalCommand(NmtCommand.ENTER_OPERATIONAL);
            await settle();

            expect(master.state).to.equal(NmtState.OPERATIONAL);
            expect(messages).to.be.empty;
            expect(nodeA.state).to.equal(NmtState.PRE_OPERATIONAL);

            expect(() => master.nmt.sendInternalCommand(3))
                .to.throw(RangeError);
        });

        it('should request a reset of the commanded node', async function () {
            const reset = waitFor(nodeA.nmt, 'reset');
            master.nmt.resetNode(nodeA.nodeId);
            await reset;

            // The device restarts after a reset.
            await waitFor(nodeA.nmt, 'changeState',
                (state) => state === NmtState.PRE_OPERATIONAL);
        });
    });

    describe('Heartbeat', function () {
        it('should report the state of a heartbeat producer', async function () {
            master.od.addHeartbeatConsumer(nodeA.nodeId, 100);
            nodeA.od.setHeartbeatProducerTime(5);

            // The event has the parameters of the service heartbeat
            // event (CiA 301, Table 35).
            let heartbeat = await waitFor(master.nmt, 'heartbeatEvent');
            expect(heartbeat).to.deep.equal({
                nodeId: nodeA.nodeId,
                state: 'occurred',
                reason: 'stateChange',
                nmtState: NmtState.PRE_OPERATIONAL,
            });

            // A new event comes when the state of the producer changes.
            master.nmt.startNode(nodeA.nodeId);
            heartbeat = await waitFor(master.nmt, 'heartbeatEvent');
            expect(heartbeat).to.deep.equal({
                nodeId: nodeA.nodeId,
                state: 'occurred',
                reason: 'stateChange',
                nmtState: NmtState.OPERATIONAL,
            });
        });

        it('should report only the producers that it monitors', function () {
            // A heartbeat time of 0 means that the entry is not in use.
            master.od.addHeartbeatConsumer(0x20, 0);
            master.od.addHeartbeatConsumer(100, 100);

            const heartbeats = record(master.nmt, 'heartbeatEvent');
            const data = Buffer.alloc(8, NmtState.OPERATIONAL);

            // Not in 0x1016, then the entry that is not in use
            master.receive({ id: 0x721, data });
            master.receive({ id: 0x720, data });

            // 0x7E4 is an LSS identifier, and 0x7E4 & 0x7F is 100.
            master.receive({ id: 0x7E4, data });
            expect(heartbeats).to.be.empty;

            master.receive({ id: 0x764, data });
            expect(heartbeats).to.have.lengthOf(1);
            expect(heartbeats[0]).to.include(
                { nodeId: 100, nmtState: NmtState.OPERATIONAL });
        });

        it('should ignore the reserved bit of the state', async function () {
            master.od.addHeartbeatConsumer(0x20, 100);

            const heartbeat = stateChange(master.nmt);
            master.receive({ id: 0x720, data: Buffer.from([0x85]) });
            expect((await heartbeat).nmtState).to.equal(NmtState.OPERATIONAL);
        });

        it('should report a boot-up message', async function () {
            master.od.addHeartbeatConsumer(nodeA.nodeId, 20);
            nodeA.od.setHeartbeatProducerTime(5);
            await stateChange(master.nmt);

            const heartbeat = stateChange(master.nmt);
            const bootUp = waitFor(master.nmt, 'bootUp');
            master.nmt.resetCommunication(nodeA.nodeId);
            expect((await heartbeat).nmtState).to.equal(NmtState.INITIALIZING);
            expect(await bootUp).to.deep.equal({ nodeId: nodeA.nodeId });
        });

        it('should report the boot-up of a node that it does not monitor', async function () {
            // The boot-up event is for each node (CiA 301, Table 36).
            const bootUp = waitFor(master.nmt, 'bootUp');
            master.nmt.resetCommunication(nodeB.nodeId);
            expect(await bootUp).to.deep.equal({ nodeId: nodeB.nodeId });
        });

        it('should time out when the heartbeat stops', async function () {
            master.od.addHeartbeatConsumer(nodeA.nodeId, 50);
            nodeA.od.setHeartbeatProducerTime(5);
            await stateChange(master.nmt);

            // No timeout while the heartbeat arrives.
            const events = await collect(master.nmt, 'heartbeatEvent', 100);
            expect(events.filter((e) => e.reason === 'timeout')).to.be.empty;

            // A producer time of 0 stops the heartbeat.
            const timeout = timeoutEvent(master.nmt);
            nodeA.od.setHeartbeatProducerTime(0);
            expect(await timeout).to.deep.equal({
                nodeId: nodeA.nodeId,
                state: 'occurred',
                reason: 'timeout',
                nmtState: null,
            });

            // The time-out is resolved when the heartbeat is back.
            const resolved = timeoutEvent(master.nmt, 'resolved');
            nodeA.od.setHeartbeatProducerTime(5);
            expect(await resolved).to.deep.equal({
                nodeId: nodeA.nodeId,
                state: 'resolved',
                reason: 'timeout',
                nmtState: NmtState.PRE_OPERATIONAL,
            });
        });

        it('should stop the heartbeat when 0x1017 is removed', async function () {
            master.od.addHeartbeatConsumer(nodeA.nodeId, 20);
            nodeA.od.setHeartbeatProducerTime(5);
            await stateChange(master.nmt);

            const timeout = timeoutEvent(master.nmt);
            nodeA.od.removeEntry(0x1017);
            expect((await timeout).nodeId).to.equal(nodeA.nodeId);
        });
    });

    describe('Heartbeat time-out', function () {
        beforeEach(async function () {
            master.od.addHeartbeatConsumer(nodeA.nodeId, 20);
            nodeA.od.setHeartbeatProducerTime(5);
            await stateChange(master.nmt);
        });

        it('should leave OPERATIONAL by default', async function () {
            master.nmt.sendInternalCommand(NmtCommand.ENTER_OPERATIONAL);
            expect(master.state).to.equal(NmtState.OPERATIONAL);

            nodeA.od.setHeartbeatProducerTime(0);
            await timeoutEvent(master.nmt);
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
            master.nmt.sendInternalCommand(NmtCommand.ENTER_OPERATIONAL);
            nodeA.od.setHeartbeatProducerTime(0);
            await timeoutEvent(master.nmt);
            expect(master.state).to.equal(NmtState.OPERATIONAL);

            // 2: change to NMT state stopped
            behavior.value = 2;
            nodeA.od.setHeartbeatProducerTime(5);
            await stateChange(master.nmt);
            nodeA.od.setHeartbeatProducerTime(0);
            await timeoutEvent(master.nmt);
            expect(master.state).to.equal(NmtState.STOPPED);
        });

        it('should report a fault until the heartbeat is back', async function () {
            // The error info is the node-ID of the producer.
            const expected = {
                code: EmcyCode.HEARTBEAT,
                info: Buffer.from([nodeA.nodeId]),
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
            expect(await master.nmt.getNodeState(master.nodeId))
                .to.equal(NmtState.PRE_OPERATIONAL);
        });

        it('should return the state of a heartbeat producer', async function () {
            master.od.addHeartbeatConsumer(nodeA.nodeId, 100);
            nodeA.od.setHeartbeatProducerTime(5);
            nodeA.nmt.sendInternalCommand(NmtCommand.ENTER_OPERATIONAL);
            await stateChange(master.nmt);

            expect(await master.nmt.getNodeState(nodeA.nodeId))
                .to.equal(NmtState.OPERATIONAL);

            // With a timeout, wait for the next heartbeat.
            expect(await master.nmt.getNodeState(
                nodeA.nodeId, { timeout: 50 }))
                .to.equal(NmtState.OPERATIONAL);
        });

        it('should wait for the first heartbeat', async function () {
            master.od.addHeartbeatConsumer(nodeA.nodeId, 100);
            const state = master.nmt.getNodeState(nodeA.nodeId);

            nodeA.od.setHeartbeatProducerTime(5);
            expect(await state).to.equal(NmtState.PRE_OPERATIONAL);
        });

        it('should reject if no heartbeat arrives', async function () {
            master.od.addHeartbeatConsumer(nodeA.nodeId, 10);
            await expect(master.nmt.getNodeState(nodeA.nodeId))
                .to.be.rejected.and.eventually.include(
                    { code: 'ERR_NMT_TIMEOUT' });
        });

        it('should reject a device that is not in 0x1016', async function () {
            await expect(master.nmt.getNodeState(nodeA.nodeId))
                .to.be.rejected.and.eventually.include(
                    { code: 'ERR_NMT_NO_CONSUMER' });
        });

        it('should take the node-ID, then the options', async function () {
            // The call forms of version 6
            await expect(master.nmt.getNodeState({ nodeId: nodeA.nodeId }))
                .to.be.rejectedWith(TypeError);
            await expect(master.nmt.getNodeState(nodeA.nodeId, 50))
                .to.be.rejectedWith(TypeError, 'options');
        });
    });
});
