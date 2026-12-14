/**
 * @file Implements the node guarding slave and the node guarding master.
 * @author Wilkins White
 * @copyright 2026 Daxbot
 */

const EventEmitter = require('node:events');
const { NmtState } = require('./constants/nmt');

/** @import { ObjectDictionary } from '../od' */

/**
 * The node guarding slave, with life guarding. Nmt makes one instance.
 *
 * The slave does not know Nmt. It emits these events, and Nmt does the
 * work:
 * - response (number): the data byte of a node guarding response to send.
 * - event ({ state }): the data of Nmt#lifeGuardingEvent.
 * - fault and faultCleared: a life guarding error started or ended.
 *
 * @see CiA301 "Protocol node guarding" (§7.2.8.3.2.1)
 * @since 8.0.0
 * @private
 */
class NodeGuardingSlave extends EventEmitter {
    /**
     * @param {ObjectDictionary} od - the object dictionary that has the
     * guard time and the life time factor.
     */
    constructor(od) {
        super();
        this._od = od;
        // The toggle bit of the next response.
        this._toggle = 0;
        this._lifeTime = 0;
        this._lifeTimer = null;
        this._lifeFault = false;
    }

    /**
     * Called when 0x100C (Guard time) or 0x100D (Life time factor) is
     * added, updated or removed.
     *
     * @since 7.0.0
     */
    parseLifeTime() {
        const guardTime = this._od.getGuardTime() || 0;
        const lifeTimeFactor = this._od.getLifeTimeFactor() || 0;
        this._lifeTime = guardTime * lifeTimeFactor;

        if (this._lifeTimer === null)
            return;

        // Guarding is active: use the new life time.
        clearTimeout(this._lifeTimer);
        this._lifeTimer = null;
        if (this._lifeTime > 0)
            this._startLifeTimer();
        else
            this.stop();
    }

    /**
     * Start the life guarding timer of the node guarding slave.
     *
     * @since 7.0.0
     * @private
     */
    _startLifeTimer() {
        this._lifeTimer = setTimeout(() => {
            this._lifeTimer = null;
            this._lifeFault = true;
            this.emit('event', { state: 'occurred' });
            this.emit('fault');
        }, this._lifeTime);
    }

    /**
     * Stop life guarding, and clear its fault.
     *
     * @since 7.0.0
     */
    stop() {
        clearTimeout(this._lifeTimer);
        this._lifeTimer = null;

        if (this._lifeFault) {
            this._lifeFault = false;
            this.emit('faultCleared');
        }
    }

    /**
     * Stop life guarding, and start the toggle bit again at 0.
     *
     * Call it after reset communication, and when the node starts to
     * produce the heartbeat.
     *
     * @see CiA301 "Protocol node guarding" (§7.2.8.3.2.1)
     * @since 8.0.0
     */
    reset() {
        this.stop();
        this._toggle = 0;
    }

    /**
     * Answer a node guarding request (node guarding slave). Nmt calls it
     * only while Nmt is started and the node does not produce the
     * heartbeat.
     *
     * @param {NmtState} state - the NMT state of this node.
     * @see CiA301 "Protocol node guarding" (§7.2.8.3.2.1)
     * @since 7.0.0
     */
    receive(state) {
        this.emit('response', state | this._toggle);

        this._toggle ^= 0x80;

        // Life guarding starts with the first request.
        if (this._lifeTime > 0) {
            if (this._lifeTimer === null)
                this._startLifeTimer();
            else
                this._lifeTimer.refresh();
        }

        if (this._lifeFault) {
            this._lifeFault = false;
            this.emit('event', { state: 'resolved' });
            this.emit('faultCleared');
        }
    }
}

/**
 * The node guarding master. Nmt makes one instance. The master guards the
 * nodes that Nmt#startNodeGuarding() adds.
 *
 * The master does not know Nmt. It emits these events, and Nmt does the
 * work:
 * - request (nodeId): send a node guarding request to a node.
 * - event ({ nodeId, state, reason, nmtState }): the data of
 *   Nmt#nodeGuardingEvent.
 * - fault (nodeId) and faultCleared (nodeId): a node guarding error of a
 *   node started or ended.
 *
 * @see CiA301 "Protocol node guarding" (§7.2.8.3.2.1)
 * @since 8.0.0
 * @private
 */
class NodeGuardingMaster extends EventEmitter {
    constructor() {
        super();
        this._started = false;
        // The guarded nodes by node-ID.
        this._guards = new Map();
    }

    /**
     * Guard a node. If a node is already guarded, its old guard is removed
     * first. Guarding starts now if the master is started, or else when it
     * starts.
     *
     * @param {number} nodeId - node-ID of the NMT slave.
     * @param {number} guardTime - guard time in ms.
     * @param {number} lifeTime - node life time in ms.
     * @since 8.0.0
     */
    add(nodeId, guardTime, lifeTime) {
        this.remove(nodeId);

        const guard = {
            guardTime,
            lifeTime,
            state: null,
            toggle: null,
            fault: false,
            guardTimer: null,
            lifeTimer: null,
        };

        this._guards.set(nodeId, guard);
        if (this._started)
            this._startGuard(nodeId, guard);
    }

    /**
     * Stop to guard a node, and clear its fault.
     *
     * @param {number} nodeId - node-ID of the NMT slave.
     * @since 8.0.0
     */
    remove(nodeId) {
        const guard = this._guards.get(nodeId);
        if (guard === undefined)
            return;

        this._guards.delete(nodeId);
        this._stopGuard(nodeId, guard);
    }

    /**
     * Get the last NMT state that a guarded node gave.
     *
     * @param {number} nodeId - node-ID of the NMT slave.
     * @returns {NmtState | null} the NMT state, or null if it is not known.
     * @since 8.0.0
     */
    getState(nodeId) {
        const guard = this._guards.get(nodeId);
        return (guard === undefined) ? null : guard.state;
    }

    /**
     * Get the node life time of a guarded node.
     *
     * @param {number} nodeId - node-ID of the NMT slave.
     * @returns {number | undefined} the node life time in ms, or undefined
     * if the node is not guarded.
     * @since 8.0.0
     */
    getLifeTime(nodeId) {
        const guard = this._guards.get(nodeId);
        return (guard === undefined) ? undefined : guard.lifeTime;
    }

    /**
     * Start to guard each node.
     *
     * @since 8.0.0
     */
    start() {
        this._started = true;
        for (const [nodeId, guard] of this._guards)
            this._startGuard(nodeId, guard);
    }

    /**
     * Stop to guard each node. The nodes stay in the list, and guarding
     * starts again with start().
     *
     * @since 8.0.0
     */
    stop() {
        this._started = false;
        for (const [nodeId, guard] of this._guards)
            this._stopGuard(nodeId, guard);
    }

    /**
     * Start to guard a node.
     *
     * @param {number} nodeId - node-ID of the NMT slave.
     * @param {object} guard - guarding data.
     * @since 7.0.0
     * @private
     */
    _startGuard(nodeId, guard) {
        const request = () => this.emit('request', nodeId);

        guard.guardTimer = setInterval(request, guard.guardTime);
        guard.lifeTimer = setTimeout(
            () => this._guardTimeout(nodeId, guard), guard.lifeTime);

        request();
    }

    /**
     * Stop to guard a node.
     *
     * @param {number} nodeId - node-ID of the NMT slave.
     * @param {object} guard - guarding data.
     * @since 7.0.0
     * @private
     */
    _stopGuard(nodeId, guard) {
        clearInterval(guard.guardTimer);
        clearTimeout(guard.lifeTimer);
        guard.guardTimer = null;
        guard.lifeTimer = null;
        guard.state = null;
        guard.toggle = null;

        // A node that is not guarded has no fault.
        if (guard.fault) {
            guard.fault = false;
            this.emit('faultCleared', nodeId);
        }
    }

    /**
     * Called when a guarded node did not answer within its life time.
     *
     * @param {number} nodeId - node-ID of the NMT slave.
     * @param {object} guard - guarding data.
     * @since 7.0.0
     * @private
     */
    _guardTimeout(nodeId, guard) {
        guard.lifeTimer = null;
        guard.state = null;
        guard.toggle = null;
        guard.fault = true;

        this._emitEvent(nodeId, 'occurred', 'timeout', null);
        this.emit('fault', nodeId);
    }

    /**
     * Handle a frame from a node.
     *
     * @param {number} nodeId - node-ID of the NMT slave.
     * @param {number} value - first data byte: the toggle bit and the NMT
     * state.
     * @returns {NmtState | null} the NMT state of a response that the
     * master accepted, or null for a node that is not guarded, a boot-up
     * message, or a response with the wrong toggle bit.
     * @since 7.0.0
     */
    receive(nodeId, value) {
        const guard = this._guards.get(nodeId);
        if (!guard || guard.guardTimer === null)
            return null;

        // A boot-up message is not a response. The node starts again with
        // the toggle bit 0.
        if (value === NmtState.INITIALIZING) {
            guard.toggle = null;
            return null;
        }

        // A response with the same toggle bit as the one before is handled
        // as if it was not received.
        const toggle = value & 0x80;
        if (guard.toggle !== null && toggle !== guard.toggle)
            return null;

        guard.toggle = toggle ^ 0x80;

        if (guard.lifeTimer === null) {
            guard.lifeTimer = setTimeout(
                () => this._guardTimeout(nodeId, guard), guard.lifeTime);
        }
        else {
            guard.lifeTimer.refresh();
        }

        const state = value & 0x7F;
        if (guard.fault) {
            guard.fault = false;
            this._emitEvent(nodeId, 'resolved', 'timeout', state);
            this.emit('faultCleared', nodeId);
        }

        if (state !== guard.state) {
            guard.state = state;
            this._emitEvent(nodeId, 'occurred', 'stateChange', state);
        }

        return state;
    }

    /**
     * Emit the data of the node guarding event.
     *
     * @param {number} nodeId - node-ID of the NMT slave.
     * @param {'occurred' | 'resolved'} state - event state.
     * @param {'timeout' | 'stateChange'} reason - event reason.
     * @param {NmtState | null} nmtState - NMT state of the slave.
     * @since 7.0.0
     * @private
     */
    _emitEvent(nodeId, state, reason, nmtState) {
        this.emit('event', { nodeId, state, reason, nmtState });
    }
}

module.exports = { NodeGuardingSlave, NodeGuardingMaster };
