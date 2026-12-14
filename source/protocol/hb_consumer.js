/**
 * @file Implements the heartbeat consumer.
 * @author Wilkins White
 * @copyright 2026 Daxbot
 */

const { EmcyCode } = require('./constants/emcy');
const { NmtState } = require('./constants/nmt');

/** @import { Nmt } from './nmt' */

/**
 * The heartbeat consumer. Nmt makes one instance. The consumer monitors
 * the heartbeat producers in object 0x1016 (Consumer heartbeat time).
 *
 * @see CiA301 "Protocol heartbeat" (§7.2.8.3.2.2)
 * @since 8.0.0
 * @private
 */
class HeartbeatConsumer {
    /**
     * @param {Nmt} nmt - the Nmt module that owns this object.
     */
    constructor(nmt) {
        this._nmt = nmt;
        // The monitored heartbeat producers by node-ID.
        this._consumers = {};
    }

    /**
     * Called when 0x1016 (Consumer heartbeat time) is added or updated.
     *
     * @fires Protocol#faultCleared
     * @since 8.0.0
     */
    parse() {
        const consumers = {};
        for (const item of this._nmt.od.getHeartbeatConsumers()) {
            const { nodeId, heartbeatTime } = item;

            const old = this._consumers[nodeId];
            if(old && old.interval === heartbeatTime) {
                consumers[nodeId] = old;
            }
            else {
                consumers[nodeId] = {
                    state: null,
                    interval: heartbeatTime,
                    timer: null,
                };
            }
        }

        const removed = [];
        for (const [nodeId, old] of Object.entries(this._consumers)) {
            if(consumers[nodeId] !== old)
                removed.push([nodeId, old]);
        }

        this._consumers = consumers;
        for (const [nodeId, old] of removed)
            this._remove(Number(nodeId), old);
    }

    /**
     * Stop all heartbeat consumers. Call it when 0x1016 (Consumer heartbeat
     * time) is removed, and when Nmt stops.
     *
     * @fires Protocol#faultCleared
     * @since 8.0.0
     */
    clear() {
        const removed = Object.entries(this._consumers);

        this._consumers = {};
        for (const [nodeId, consumer] of removed)
            this._remove(Number(nodeId), consumer);
    }

    /**
     * Get the NMT state of the last heartbeat of a node.
     *
     * @param {number} nodeId - node-ID of the heartbeat producer.
     * @returns {NmtState | null} the NMT state, or null if the state is
     * not known or the node is not monitored.
     * @since 8.0.0
     */
    getState(nodeId) {
        const consumer = this._consumers[nodeId];
        return consumer ? consumer.state : null;
    }

    /**
     * Handle a heartbeat or a boot-up message.
     *
     * @param {number} nodeId - node-ID of the heartbeat producer.
     * @param {NmtState} state - NMT state of the producer.
     * @returns {boolean} true if the node is monitored.
     * @fires Nmt#heartbeatEvent
     * @fires Protocol#fault
     * @fires Protocol#faultCleared
     * @since 8.0.0
     */
    receive(nodeId, state) {
        const consumer = this._consumers[nodeId];
        if (!consumer)
            return false;

        if (state !== NmtState.INITIALIZING && consumer.fault) {
            // The heartbeat is back
            consumer.fault = false;
            this._emitEvent(nodeId, 'resolved', 'timeout', state);
            this._nmt.clearFault(EmcyCode.HEARTBEAT, Buffer.from([nodeId]));
        }

        if (state !== consumer.state) {
            consumer.state = state;
            this._emitEvent(nodeId, 'occurred', 'stateChange', state);
        }

        if (state === NmtState.INITIALIZING) {
            // Boot-up. Monitoring starts with the next heartbeat.
            clearTimeout(consumer.timer);
            consumer.timer = null;
        }
        else if (!consumer.timer) {
            // First heartbeat - start timer.
            consumer.timer = setTimeout(() => {
                consumer.state = null;
                consumer.timer = null;
                consumer.fault = true;
                this._emitEvent(nodeId, 'occurred', 'timeout', null);

                // The error info is the node-ID of the producer.
                this._nmt.reportFault(
                    EmcyCode.HEARTBEAT, Buffer.from([nodeId]));
            }, consumer.interval);
        }
        else {
            consumer.timer.refresh();
        }

        return true;
    }

    /**
     * Stop a heartbeat consumer that is no longer in use.
     *
     * @param {number} nodeId - node-ID of the producer.
     * @param {{ timer: *, fault: (boolean | undefined) }} consumer -
     * consumer data.
     * @fires Protocol#faultCleared
     * @since 7.0.0
     * @private
     */
    _remove(nodeId, consumer) {
        clearTimeout(consumer.timer);
        consumer.timer = null;

        // A producer that is not monitored has no fault.
        if (consumer.fault) {
            consumer.fault = false;
            this._nmt.clearFault(EmcyCode.HEARTBEAT, Buffer.from([nodeId]));
        }
    }

    /**
     * Emit the heartbeat event of Nmt.
     *
     * @param {number} nodeId - node-ID of the heartbeat producer.
     * @param {'occurred' | 'resolved'} state - event state.
     * @param {'timeout' | 'stateChange'} reason - event reason.
     * @param {NmtState | null} nmtState - NMT state of the producer.
     * @fires Nmt#heartbeatEvent
     * @since 7.0.0
     * @private
     */
    _emitEvent(nodeId, state, reason, nmtState) {
        /**
         * A heartbeat error occurred or was resolved, or the NMT state of
         * a heartbeat producer changed. The event is only for the nodes
         * in object 0x1016 (Consumer heartbeat time).
         *
         * @event Nmt#heartbeatEvent
         * @type {object}
         * @property {number} nodeId - node-ID of the heartbeat producer.
         * @property {'occurred' | 'resolved'} state - event state.
         * @property {'timeout' | 'stateChange'} reason - event reason.
         * @property {NmtState | null} nmtState - NMT state of the
         * producer, or null if a time-out occurred.
         * @see CiA301 "Service heartbeat event" (§7.2.8.2.2.3)
         * @since 7.0.0
         */
        this._nmt.emit('heartbeatEvent',
            { nodeId, state, reason, nmtState });
    }
}

module.exports = { HeartbeatConsumer };
