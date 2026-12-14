/**
 * @file Implements the CANopen Network Managements (NMT) protocol.
 * @author Wilkins White
 * @copyright 2024 Daxbot
 */

const { Protocol } = require('./protocol');
const { NmtState, NmtCommand } = require('./constants/nmt');
const { EmcyCode } = require('./constants/emcy');
const { HeartbeatConsumer } = require('./hb_consumer');
const { NodeGuardingMaster, NodeGuardingSlave } = require('./node_guarding');
const { DataObject, ObjectDictionary } = require('../od');
const { codedError } = require('../errors');

/** @import { CanFrame, Fault } from './protocol' */

/**
 * The events of Nmt. Each property gives the arguments of the
 * listener of one event.
 *
 * @typedef {object} NmtEvents
 * @property {Parameters<function(): void>} start - Protocol#start.
 * @property {Parameters<function(): void>} stop - Protocol#stop.
 * @property {Parameters<function(CanFrame): void>} message -
 * Protocol#message.
 * @property {Parameters<function(Fault): void>} fault -
 * Protocol#fault.
 * @property {Parameters<function(Fault): void>} faultCleared -
 * Protocol#faultCleared.
 * @property {Parameters<function(Error): void>} warning - Protocol#warning.
 * @property {Parameters<function(NmtState): void>} changeState -
 * Nmt#changeState.
 * @property {Parameters<function(boolean): void>} reset - Nmt#reset.
 * @property {Parameters<function({ nodeId: number }): void>} bootUp -
 * Nmt#bootUp.
 * @property {Parameters<function({ nodeId: number, state: ('occurred' | 'resolved'),
 *     reason: ('timeout' | 'stateChange'), nmtState: (NmtState | null) }): void>} heartbeatEvent
 * - Nmt#heartbeatEvent.
 * @property {Parameters<function({ nodeId: number, state: ('occurred' | 'resolved'),
 *     reason: ('timeout' | 'stateChange'), nmtState: (NmtState | null) }): void>} nodeGuardingEvent
 * - Nmt#nodeGuardingEvent.
 * @property {Parameters<function({ state: ('occurred' | 'resolved') }): void>} lifeGuardingEvent
 * - Nmt#lifeGuardingEvent.
 */

/**
 * CANopen NMT protocol handler.
 *
 * The network management (NMT) protocol follows a producer-consumer structure
 * where NMT objects are used to initialze, start, monitor, reset, or stop
 * nodes. All CANopen devices are considered NMT consumers with one device
 * fulfilling the role of NMT producer.
 *
 * This class implements the NMT node control services and tracks the device's
 * current NMT consumer state. It also implements the error control services:
 * the heartbeat producer and consumer, the node guarding slave with life
 * guarding, and the node guarding master.
 *
 * @see CiA301 "Network management" (§7.2.8)
 * @augments {Protocol<NmtEvents>}
 * @implements {Protocol<NmtEvents>}
 */
class Nmt extends Protocol {
    /**
     * @param {ObjectDictionary} od - ObjectDictionary object.
     */
    constructor(od) {
        super(od);

        /**
         * The node-ID of this node, or null or undefined if it has none.
         *
         * @type {number | null | undefined}
         */
        this.nodeId = null;
        /** @private */
        this._waiters = new Map();
        /** @private */
        this._heartbeatTimer = null;
        /** @private */
        this._state = NmtState.INITIALIZING;

        // The parts below do not know Nmt. They emit events, and Nmt
        // sends the frames, emits the public events and reports the
        // faults. The error info of a fault is the node-ID of the node.
        const info = (nodeId) => {
            return (nodeId === undefined) ? undefined : Buffer.from([nodeId]);
        };

        const reportFault = (nodeId) => {
            this.reportFault(EmcyCode.HEARTBEAT, info(nodeId));
        };

        const clearFault = (nodeId) => {
            this.clearFault(EmcyCode.HEARTBEAT, info(nodeId));
        };

        // Node guarding slave (life guarding).
        /** @private */
        this._guardingSlave = new NodeGuardingSlave(od);
        this._guardingSlave.on('response', (value) => {
            this.send(0x700 + this.nodeId, Buffer.from([value]));
        });

        this._guardingSlave.on('event', (event) => {
            /**
             * A life guarding error occurred or was resolved. The node
             * guarding slave was not guarded within its life time, or a
             * guarding request arrived after the error.
             *
             * @event Nmt#lifeGuardingEvent
             * @type {object}
             * @property {'occurred' | 'resolved'} state - event state.
             * @see CiA301 "Service life guarding event" (§7.2.8.2.2.2)
             * @since 7.0.0
             */
            this.emit('lifeGuardingEvent', event);
        });

        this._guardingSlave.on('fault', reportFault);
        this._guardingSlave.on('faultCleared', clearFault);

        // Heartbeat consumer.
        /** @private */
        this._heartbeatConsumer = new HeartbeatConsumer(od);
        this._heartbeatConsumer.on('event', (event) => {
            /**
             * A heartbeat error occurred or was resolved, or the NMT state
             * of a heartbeat producer changed. The event is only for the
             * nodes in object 0x1016 (Consumer heartbeat time).
             *
             * @event Nmt#heartbeatEvent
             * @type {object}
             * @property {number} nodeId - node-ID of the heartbeat
             * producer.
             * @property {'occurred' | 'resolved'} state - event state.
             * @property {'timeout' | 'stateChange'} reason - event reason.
             * @property {NmtState | null} nmtState - NMT state of the
             * producer, or null if a time-out occurred.
             * @see CiA301 "Service heartbeat event" (§7.2.8.2.2.3)
             * @since 7.0.0
             */
            this.emit('heartbeatEvent', event);
        });

        this._heartbeatConsumer.on('fault', reportFault);
        this._heartbeatConsumer.on('faultCleared', clearFault);

        // Node guarding master.
        /** @private */
        this._guardingMaster = new NodeGuardingMaster();
        this._guardingMaster.on('request', (nodeId) => {
            this.send(0x700 + nodeId, Buffer.alloc(1), { rtr: true });
        });

        this._guardingMaster.on('event', (event) => {
            /**
             * A node guarding error occurred or was resolved, or the NMT
             * state of a guarded node changed. The event is only for the
             * nodes that startNodeGuarding() guards.
             *
             * @event Nmt#nodeGuardingEvent
             * @type {object}
             * @property {number} nodeId - node-ID of the NMT slave.
             * @property {'occurred' | 'resolved'} state - event state.
             * @property {'timeout' | 'stateChange'} reason - event reason.
             * @property {NmtState | null} nmtState - NMT state of the
             * slave, or null if a time-out occurred.
             * @see CiA301 "Service node guarding event" (§7.2.8.2.2.1)
             * @since 7.0.0
             */
            this.emit('nodeGuardingEvent', event);
        });

        this._guardingMaster.on('fault', reportFault);
        this._guardingMaster.on('faultCleared', clearFault);
    }

    /**
     * Device NMT state.
     *
     * @type {NmtState}
     */
    get state() {
        return this._state;
    }

    /**
     * Set the Nmt state.
     *
     * @param {NmtState} state - new state.
     * @fires Nmt#changeState
     */
    setState(state) {
        if (state !== this._state) {
            this._state = state;

            /**
             * The Nmt state changed.
             *
             * @event Nmt#changeState
             * @type {NmtState}
             */
            this.emit('changeState', state);
        }
    }

    /**
     * Get the consumer heartbeat time for a node.
     *
     * @param {number} nodeId - node-ID of the heartbeat producer.
     * @returns {number | undefined} the consumer heartbeat time in ms, or
     * undefined if object 0x1016 has no entry for the node.
     * @since 5.1.0
     */
    getConsumerTime(nodeId) {
        const consumer = this.od.getHeartbeatConsumers()
            .find((item) => item.nodeId === nodeId);

        return consumer ? consumer.heartbeatTime : undefined;
    }

    /**
     * Get the NMT state of a node.
     *
     * For this node, the result is the local NMT state. For another node,
     * the result is the state of its last heartbeat or node guarding
     * response. If that state is not known, or if you give a time-out, then
     * the call waits for the next heartbeat or response of the node.
     *
     * @param {number} [nodeId] - node-ID (defaults to this node).
     * @param {object} [options] - optional arguments.
     * @param {number} [options.timeout] - wait for a new heartbeat or
     * response for this time in ms. The default is two times the consumer
     * heartbeat time, or two times the node life time if only node guarding
     * monitors the node.
     * @returns {Promise<NmtState>} the NMT state of the node. The promise
     * is rejected with the code ERR_NMT_TIMEOUT if no heartbeat or response
     * arrives, and with the code ERR_NMT_NO_CONSUMER if object 0x1016 has
     * no entry for the node and node guarding does not monitor it.
     * @since 6.0.0
     */
    async getNodeState(nodeId, options = {}) {
        if (nodeId !== undefined && typeof nodeId !== 'number') {
            throw new TypeError(
                'nodeId must be a number (call getNodeState(nodeId, options))');
        }

        if (options === null || typeof options !== 'object') {
            throw new TypeError(
                'options must be an object (call getNodeState(nodeId, '
                + '{ timeout }))');
        }

        if (nodeId === undefined || nodeId === this.nodeId)
            return this.state;

        const interval = this.getConsumerTime(nodeId);
        const lifeTime = this._guardingMaster.getLifeTime(nodeId);
        if (interval === undefined && lifeTime === undefined) {
            throw codedError('ERR_NMT_NO_CONSUMER',
                `heartbeat consumer for node ${nodeId} does not exist, `
                + 'and node guarding does not monitor it');
        }

        let timeout = options.timeout;
        if (timeout === undefined) {
            const state = this._heartbeatConsumer.getState(nodeId);
            if (state !== null)
                return state;

            const guardState = this._guardingMaster.getState(nodeId);
            if (guardState !== null)
                return guardState;

            timeout = (interval !== undefined)
                ? interval * 2 : lifeTime * 2;
        }

        return new Promise((resolve, reject) => {
            let waiters = this._waiters.get(nodeId);
            if (waiters === undefined) {
                waiters = new Set();
                this._waiters.set(nodeId, waiters);
            }

            let timer = null;
            const waiter = (state) => {
                clearTimeout(timer);
                resolve(state);
            };

            timer = setTimeout(() => {
                waiters.delete(waiter);
                reject(codedError('ERR_NMT_TIMEOUT',
                    `no heartbeat or node guarding response from node `
                    + `${nodeId} in ${timeout} ms`));
            }, timeout);

            waiters.add(waiter);
        });
    }

    /**
     * Local service: do an NMT command on this node only. No message is
     * sent.
     *
     * @param {NmtCommand} command - NMT command.
     * @throws {RangeError} if the command is not an NmtCommand.
     * @fires Nmt#changeState
     * @fires Nmt#reset
     * @see CiA301 "Node control services" (§7.2.8.2.1)
     * @since 7.0.0
     */
    sendInternalCommand(command) {
        if (!Object.values(NmtCommand).includes(command))
            throw new RangeError(`unknown NMT command (${command})`);

        this._handleNmt(command);
    }

    /**
     * Service: start remote node.
     *
     * Change the state of NMT consumer(s) to NMT state operational.
     *
     * @param {number} nodeId - node-ID of the NMT slave, or 0 for all
     * nodes. The command is also done on this node if the value is 0 or
     * the node-ID of this node.
     * @see CiA301 "Service start remote node" (§7.2.8.2.1.2)
     */
    startNode(nodeId) {
        this._sendNmt(nodeId, NmtCommand.ENTER_OPERATIONAL);
    }

    /**
     * Service: stop remote node.
     *
     * Change the state of NMT consumer(s) to NMT state stopped.
     *
     * @param {number} nodeId - node-ID of the NMT slave, or 0 for all
     * nodes. The command is also done on this node if the value is 0 or
     * the node-ID of this node.
     * @see CiA301 "Service stop remote node" (§7.2.8.2.1.3)
     */
    stopNode(nodeId) {
        this._sendNmt(nodeId, NmtCommand.ENTER_STOPPED);
    }

    /**
     * Service: enter pre-operational.
     *
     * Change the state of NMT consumer(s) to NMT state pre-operational.
     *
     * @param {number} nodeId - node-ID of the NMT slave, or 0 for all
     * nodes. The command is also done on this node if the value is 0 or
     * the node-ID of this node.
     * @see CiA301 "Service enter pre-operational" (§7.2.8.2.1.4)
     */
    enterPreOperational(nodeId) {
        this._sendNmt(nodeId, NmtCommand.ENTER_PRE_OPERATIONAL);
    }

    /**
     * Service: reset node.
     *
     * Reset the application of NMT consumer(s).
     *
     * @param {number} nodeId - node-ID of the NMT slave, or 0 for all
     * nodes. The command is also done on this node if the value is 0 or
     * the node-ID of this node.
     * @fires Protocol#message
     * @see CiA301 "Service reset node" (§7.2.8.2.1.5)
     */
    resetNode(nodeId) {
        this._sendNmt(nodeId, NmtCommand.RESET_NODE);
    }

    /**
     * Service: reset communication.
     *
     * Reset communication of NMT consumer(s).
     *
     * @param {number} nodeId - node-ID of the NMT slave, or 0 for all
     * nodes. The command is also done on this node if the value is 0 or
     * the node-ID of this node.
     * @fires Protocol#message
     * @see CiA301 "Service reset communication" (§7.2.8.2.1.6)
     */
    resetCommunication(nodeId) {
        this._sendNmt(nodeId, NmtCommand.RESET_COMMUNICATION);
    }

    /**
     * Start to guard a remote node (node guarding master).
     *
     * The module sends a remote frame (RTR) to the node each guard time.
     * The node answers with its NMT state. If no valid answer arrives
     * within the node life time, the module emits the node guarding event
     * and reports the fault 0x8130 (life guard error or heartbeat error)
     * with the node-ID as the error info. Guarding runs while the module
     * is started, and it starts again after a restart.
     *
     * Node guarding is not recommended for new designs. Use the heartbeat
     * if the node supports it.
     *
     * @param {number} nodeId - node-ID of the NMT slave [1-127].
     * @param {number} guardTime - guard time in ms [1-65535].
     * @param {number} [lifeTimeFactor] - life time factor [1-255]. The node
     * life time is the guard time multiplied by this factor. The default
     * is 1.
     * @throws {TypeError} if an argument is out of range.
     * @fires Protocol#message
     * @see CiA301 "Protocol node guarding" (§7.2.8.3.2.1)
     * @since 7.0.0
     */
    startNodeGuarding(nodeId, guardTime, lifeTimeFactor = 1) {
        if (!Number.isInteger(nodeId) || nodeId < 1 || nodeId > 0x7F)
            throw new TypeError('nodeId must be an integer in [1-127]');

        if (!Number.isInteger(guardTime) || guardTime < 1
            || guardTime > 0xFFFF)
            throw new TypeError('guardTime must be an integer in [1-65535]');

        if (!Number.isInteger(lifeTimeFactor) || lifeTimeFactor < 1
            || lifeTimeFactor > 0xFF) {
            throw new TypeError(
                'lifeTimeFactor must be an integer in [1-255]');
        }

        this._guardingMaster.add(
            nodeId, guardTime, guardTime * lifeTimeFactor);
    }

    /**
     * Stop to guard a remote node (node guarding master).
     *
     * An active fault for the node is cleared.
     *
     * @param {number} nodeId - node-ID of the NMT slave.
     * @fires Protocol#faultCleared
     * @since 7.0.0
     */
    stopNodeGuarding(nodeId) {
        this._guardingMaster.remove(nodeId);
    }

    /**
     * Start the module.
     *
     * The device sends the boot-up message and enters NMT state
     * pre-operational.
     *
     * @fires Nmt#changeState
     * @fires Protocol#message
     * @see CiA301 "Protocol boot-up" (§7.2.8.3.3)
     * @override
     */
    start() {
        if(!this.started) {
            const obj1016 = this.od.getEntry(0x1016);
            if(obj1016)
                this._addEntry(obj1016);

            const obj1017 = this.od.getEntry(0x1017);
            if(obj1017)
                this._addEntry(obj1017);

            for (const index of [0x100C, 0x100D]) {
                const obj = this.od.getEntry(index);
                if (obj)
                    this._addEntry(obj);
            }

            this._guardingSlave.parseLifeTime();

            // The toggle bit starts at 0 after reset communication.
            this._guardingSlave.reset();

            this.addOdCallback('newEntry', (obj) => this._addEntry(obj));
            this.addOdCallback('removeEntry', (obj) => this._removeEntry(obj));

            super.start();

            this._guardingMaster.start();

            // Initialization is complete. Send the boot-up object.
            // See CiA301 "Protocol boot-up" (§7.2.8.3.3).
            if (this.nodeId && this.nodeId < 0x80)
                this.send(0x700 + this.nodeId, Buffer.from([0]));
            this.setState(NmtState.PRE_OPERATIONAL);
        }
    }

    /**
     * Stop the module.
     *
     * @fires Nmt#changeState
     * @override
     */
    stop() {
        if(this.started) {
            this.removeOdCallback('newEntry');
            this.removeOdCallback('removeEntry');

            const obj1016 = this.od.getEntry(0x1016);
            if(obj1016)
                this._removeEntry(obj1016);

            const obj1017 = this.od.getEntry(0x1017);
            if(obj1017)
                this._removeEntry(obj1017);

            for (const index of [0x100C, 0x100D]) {
                const obj = this.od.getEntry(index);
                if (obj)
                    this.removeUpdateCallback(obj);
            }

            this._guardingSlave.stop();
            this._guardingMaster.stop();

            this.setState(NmtState.INITIALIZING);

            super.stop();
        }
    }

    /**
     * Call when a new CAN message is received.
     *
     * @param {CanFrame} message - CAN frame.
     * @fires Nmt#changeState
     * @fires Nmt#bootUp
     * @fires Nmt#heartbeatEvent
     * @fires Nmt#nodeGuardingEvent
     * @fires Nmt#lifeGuardingEvent
     * @fires Protocol#fault
     * @fires Protocol#faultCleared
     * @fires Protocol#message
     * @fires Protocol#warning
     * @override
     */
    receive({ id, data, rtr }) {
        if (rtr) {
            // Node guarding request for this node.
            // A node must not use node guarding and the heartbeat
            // together. If the producer heartbeat time is not 0, the
            // heartbeat is used.
            if (this.started && this.nodeId && id === 0x700 + this.nodeId
                && this._heartbeatTimer === null)
                this._guardingSlave.receive(this.state);

            return;
        }

        if ((id & 0x7FF) === 0x0) {
            if (data.length < 2) {
                this.reportWarning('ERR_FRAME_LENGTH',
                    `NMT command has ${data.length} bytes, not 2`);
                return;
            }

            const nodeId = data[1];
            if (nodeId === 0 || nodeId === this.nodeId)
                this._handleNmt(data[0]);
        }
        else if ((id & 0x780) === 0x700 && data.length > 0) {
            // Heartbeat or boot-up [0x701-0x77F]
            const nodeId = id & 0x7F;
            if (nodeId === 0)
                return;

            const guardState = this._guardingMaster.receive(nodeId, data[0]);
            if (guardState !== null)
                this._resolveWaiters(nodeId, guardState);

            // Bit 7 is reserved
            const state = data[0] & 0x7F;
            if (state === NmtState.INITIALIZING) {
                /**
                 * A node sent the boot-up message.
                 *
                 * @event Nmt#bootUp
                 * @type {object}
                 * @property {number} nodeId - node-ID of the node.
                 * @see CiA301 "Service boot-up event" (§7.2.8.2.3.1)
                 * @since 7.0.0
                 */
                this.emit('bootUp', { nodeId });
            }

            if (this._heartbeatConsumer.receive(nodeId, state))
                this._resolveWaiters(nodeId, state);
        }
    }

    /**
     * Listens for new ObjectDictionary entries.
     *
     * @param {DataObject} entry - new entry.
     * @listens ObjectDictionary#newEntry
     * @private
     */
    _addEntry(entry) {
        switch(entry.index) {
            case 0x1016:
                this.addUpdateCallback(entry,
                    () => this._heartbeatConsumer.parse());
                this._heartbeatConsumer.parse();
                break;
            case 0x1017:
                this.addUpdateCallback(entry, (obj) => this._parse1017(obj));
                this._parse1017(entry);
                break;
            case 0x100C:
            case 0x100D:
                this.addUpdateCallback(entry,
                    () => this._guardingSlave.parseLifeTime());
                this._guardingSlave.parseLifeTime();
                break;
        }
    }

    /**
     * Listens for removed ObjectDictionary entries.
     *
     * @param {DataObject} entry - removed entry.
     * @listens ObjectDictionary#removeEntry
     * @private
     */
    _removeEntry(entry) {
        switch(entry.index) {
            case 0x1016:
                this.removeUpdateCallback(entry);
                this._heartbeatConsumer.clear();
                break;
            case 0x1017:
                this.removeUpdateCallback(entry);
                this._clear1017();
                break;
            case 0x100C:
            case 0x100D:
                this.removeUpdateCallback(entry);
                this._guardingSlave.parseLifeTime();
                break;
        }
    }

    /**
     * Called when 0x1017 (Producer heartbeat time) is updated.
     *
     * @param {DataObject} entry - updated DataObject.
     * @listens DataObject#update
     * @private
     */
    _parse1017(entry) {
        // Clear old timer
        this._clear1017();

        // Start new timer
        const producerTime = entry.value;
        if (producerTime > 0) {
            this._heartbeatTimer = setInterval(
                () => this._sendHeartbeat(), producerTime);

            // A node that produces the heartbeat is not a node guarding
            // slave.
            this._guardingSlave.reset();
        }
    }

    /**
     * Called when 0x1017 (Producer heartbeat time) is removed.
     *
     * @private
     */
    _clear1017() {
        clearInterval(this._heartbeatTimer);
        this._heartbeatTimer = null;
    }

    /**
     * Resolve the getNodeState() calls that wait for a node.
     *
     * @param {number} nodeId - node-ID of the remote node.
     * @param {NmtState} state - NMT state of the remote node.
     * @since 8.0.0
     * @private
     */
    _resolveWaiters(nodeId, state) {
        const waiters = this._waiters.get(nodeId);
        if (waiters === undefined)
            return;

        this._waiters.delete(nodeId);
        for (const waiter of waiters)
            waiter(state);
    }

    /**
     * Serve an NMT command object.
     *
     * The argument of a node control service is a selection of a node-ID
     * or all nodes. Use sendInternalCommand() for a local service.
     *
     * @param {number} nodeId - node-ID of the NMT slave, or 0 for all nodes.
     * @param {NmtCommand} command - NMT command to serve.
     * @fires Protocol#message
     * @private
     */
    _sendNmt(nodeId, command) {
        if (!Number.isInteger(nodeId) || nodeId < 0 || nodeId > 0x7F) {
            throw new TypeError('nodeId must be an integer in [0-127] '
                + '(0 selects all nodes, sendInternalCommand() is local)');
        }

        // The command is also for this node.
        if (nodeId === 0 || nodeId === this.nodeId)
            this._handleNmt(command);

        this.send(0x0, Buffer.from([command, nodeId]));
    }

    /**
     * Serve a Heartbeat object.
     *
     * @fires Protocol#message
     * @private
     */
    _sendHeartbeat() {
        if (this.nodeId && this.nodeId < 0x80)
            this.send(0x700 + this.nodeId, Buffer.from([this.state]));
    }

    /**
     * Parse an NMT command.
     *
     * @param {NmtCommand} command - NMT command to handle.
     * @fires Nmt#changeState
     * @fires Nmt#reset
     * @private
     */
    _handleNmt(command) {
        switch (command) {
            case NmtCommand.ENTER_OPERATIONAL:
                this.setState(NmtState.OPERATIONAL);
                break;
            case NmtCommand.ENTER_STOPPED:
                this.setState(NmtState.STOPPED);
                break;
            case NmtCommand.ENTER_PRE_OPERATIONAL:
                this.setState(NmtState.PRE_OPERATIONAL);
                break;
            case NmtCommand.RESET_NODE:
                this.setState(NmtState.INITIALIZING);
                this._emitReset(true);
                break;
            case NmtCommand.RESET_COMMUNICATION:
                this.setState(NmtState.INITIALIZING);
                this._emitReset(false);
                break;
        }
    }

    /**
     * Emit the reset event.
     *
     * @param {boolean} resetNode - true if a full reset was requested.
     * @fires Nmt#reset
     * @private
     */
    _emitReset(resetNode) {
        /**
         * A reset was requested.
         *
         * @event Nmt#reset
         * @type {boolean}
         */
        this.emit('reset', resetNode);
    }
}

module.exports = { Nmt };
