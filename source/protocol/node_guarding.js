/**
 * @file Implements the node guarding slave and the node guarding master.
 * @author Wilkins White
 * @copyright 2026 Daxbot
 */

const { EmcyCode } = require('./emcy');

/** @import { Nmt } from './nmt' */

/**
 * The NMT state of the boot-up message (NmtState.INITIALIZING). This file
 * cannot require nmt.js, because nmt.js requires this file.
 *
 * @see CiA301 "Protocol boot-up" (§7.2.8.3.3)
 * @since 8.0.0
 * @private
 */
const BOOT_UP = 0;

/**
 * The node guarding slave, with life guarding. Nmt makes one instance. The
 * slave answers a node guarding request with the NMT state of Nmt.
 *
 * @see CiA301 "Protocol node guarding" (§7.2.8.3.2.1)
 * @since 8.0.0
 * @private
 */
class NodeGuardingSlave {
    /**
     * @param {Nmt} nmt - the Nmt module that owns this object.
     */
    constructor(nmt) {
        this._nmt = nmt;
        /**
         * The toggle bit of the next response.
         *
         * @since 7.0.0
         */
        this.toggle = 0;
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
        const guardTime = this._nmt.od.getGuardTime() || 0;
        const lifeTimeFactor = this._nmt.od.getLifeTimeFactor() || 0;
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
            this._nmt.emit('lifeGuardingEvent', { state: 'occurred' });
            this._nmt.reportFault(EmcyCode.HEARTBEAT);
        }, this._lifeTime);
    }

    /**
     * Stop life guarding, and clear its fault.
     *
     * @fires Protocol#faultCleared
     * @since 7.0.0
     */
    stop() {
        clearTimeout(this._lifeTimer);
        this._lifeTimer = null;

        if (this._lifeFault) {
            this._lifeFault = false;
            this._nmt.clearFault(EmcyCode.HEARTBEAT);
        }
    }

    /**
     * Answer a node guarding request (node guarding slave). The node does
     * not answer while it produces the heartbeat.
     *
     * @fires Protocol#message
     * @fires Nmt#lifeGuardingEvent
     * @fires Protocol#faultCleared
     * @see CiA301 "Protocol node guarding" (§7.2.8.3.2.1)
     * @since 7.0.0
     */
    receive() {
        if (!this._nmt.started)
            return;

        // A node must not use node guarding and the heartbeat together. If
        // the producer heartbeat time is not 0, the heartbeat is used.
        if (this._nmt.heartbeatTimer !== null)
            return;

        this._nmt.send(0x700 + this._nmt.nodeId,
            Buffer.from([this._nmt.state | this.toggle]));

        this.toggle ^= 0x80;

        // Life guarding starts with the first request.
        if (this._lifeTime > 0) {
            if (this._lifeTimer === null)
                this._startLifeTimer();
            else
                this._lifeTimer.refresh();
        }

        if (this._lifeFault) {
            this._lifeFault = false;
            this._nmt.emit('lifeGuardingEvent', { state: 'resolved' });
            this._nmt.clearFault(EmcyCode.HEARTBEAT);
        }
    }
}

/**
 * The node guarding master. Nmt makes one instance. The master guards the
 * nodes that Nmt#startNodeGuarding() adds.
 *
 * @see CiA301 "Protocol node guarding" (§7.2.8.3.2.1)
 * @since 8.0.0
 * @private
 */
class NodeGuardingMaster {
    /**
     * @param {Nmt} nmt - the Nmt module that owns this object.
     * @param {function(number, string, string, ?number): void} emitEvent -
     * called to emit the node guarding event, with the node-ID, the event
     * state, the event reason and the NMT state.
     */
    constructor(nmt, emitEvent) {
        this._nmt = nmt;
        this._emitEvent = emitEvent;
        /**
         * The guarded nodes by node-ID.
         *
         * @since 7.0.0
         */
        this.guards = new Map();
    }

    /**
     * Start to guard each node.
     *
     * @fires Protocol#message
     * @since 8.0.0
     */
    start() {
        for (const [nodeId, guard] of this.guards)
            this.startGuard(nodeId, guard);
    }

    /**
     * Stop to guard each node.
     *
     * @fires Protocol#faultCleared
     * @since 8.0.0
     */
    stop() {
        for (const [nodeId, guard] of this.guards)
            this.stopGuard(nodeId, guard);
    }

    /**
     * Start to guard a node (node guarding master).
     *
     * @param {number} nodeId - node-ID of the NMT slave.
     * @param {object} guard - guarding data.
     * @fires Protocol#message
     * @since 7.0.0
     */
    startGuard(nodeId, guard) {
        const request = () => {
            this._nmt.send(0x700 + nodeId, Buffer.alloc(1), { rtr: true });
        };

        guard.guardTimer = setInterval(request, guard.guardTime);
        guard.lifeTimer = setTimeout(
            () => this._guardTimeout(nodeId, guard), guard.lifeTime);

        request();
    }

    /**
     * Stop to guard a node (node guarding master).
     *
     * @param {number} nodeId - node-ID of the NMT slave.
     * @param {object} guard - guarding data.
     * @fires Protocol#faultCleared
     * @since 7.0.0
     */
    stopGuard(nodeId, guard) {
        clearInterval(guard.guardTimer);
        clearTimeout(guard.lifeTimer);
        guard.guardTimer = null;
        guard.lifeTimer = null;
        guard.state = null;
        guard.toggle = null;

        // A node that is not guarded has no fault.
        if (guard.fault) {
            guard.fault = false;
            this._nmt.clearFault(EmcyCode.HEARTBEAT, Buffer.from([nodeId]));
        }
    }

    /**
     * Called when a guarded node did not answer within its life time.
     *
     * @param {number} nodeId - node-ID of the NMT slave.
     * @param {object} guard - guarding data.
     * @fires Nmt#nodeGuardingEvent
     * @fires Protocol#fault
     * @since 7.0.0
     * @private
     */
    _guardTimeout(nodeId, guard) {
        guard.lifeTimer = null;
        guard.state = null;
        guard.toggle = null;
        guard.fault = true;

        this._emitEvent(nodeId, 'occurred', 'timeout', null);
        this._nmt.reportFault(EmcyCode.HEARTBEAT, Buffer.from([nodeId]));
    }

    /**
     * Handle a frame from a guarded node (node guarding master).
     *
     * @param {number} nodeId - node-ID of the NMT slave.
     * @param {number} value - first data byte: the toggle bit and the NMT
     * state.
     * @fires Nmt#nodeGuardingEvent
     * @fires Protocol#faultCleared
     * @since 7.0.0
     */
    receive(nodeId, value) {
        const guard = this.guards.get(nodeId);
        if (!guard || guard.guardTimer === null)
            return;

        // A boot-up message is not a response. The node starts again with
        // the toggle bit 0.
        if (value === BOOT_UP) {
            guard.toggle = null;
            return;
        }

        // A response with the same toggle bit as the one before is handled
        // as if it was not received.
        const toggle = value & 0x80;
        if (guard.toggle !== null && toggle !== guard.toggle)
            return;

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
            this._nmt.clearFault(EmcyCode.HEARTBEAT, Buffer.from([nodeId]));
        }

        if (state !== guard.state) {
            guard.state = state;
            this._emitEvent(nodeId, 'occurred', 'stateChange', state);
        }

        const waiters = this._nmt._waiters.get(nodeId);
        if (waiters !== undefined) {
            this._nmt._waiters.delete(nodeId);
            for (const waiter of waiters)
                waiter(state);
        }
    }
}

module.exports = { NodeGuardingSlave, NodeGuardingMaster };
