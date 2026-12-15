/**
 * @file Implements the heartbeat consumer.
 * @author Wilkins White
 * @copyright 2026 Daxbot
 */

const EventEmitter = require('node:events');
const { NmtState } = require('./constants/nmt');

/** @import { ObjectDictionary } from '../od' */

/**
 * The heartbeat consumer. Nmt makes one instance. The consumer monitors
 * the heartbeat producers in object 0x1016 (Consumer heartbeat time).
 *
 * The consumer does not know Nmt. It emits these events, and Nmt does the
 * work:
 * - event ({ nodeId, state, reason, nmtState }): the data of
 *   Nmt#heartbeatEvent.
 * - fault (nodeId) and faultCleared (nodeId): a heartbeat error of a node
 *   started or ended.
 *
 * @see CiA301 "Protocol heartbeat" (§7.2.8.3.2.2)
 * @since 8.0.0
 * @private
 */
class HeartbeatConsumer extends EventEmitter {
    /**
     * @param {ObjectDictionary} od - the object dictionary that has object
     * 0x1016.
     */
    constructor(od) {
        super();
        this._od = od;
        // The monitored heartbeat producers by node-ID.
        this._consumers = {};
    }

    /**
     * Called when 0x1016 (Consumer heartbeat time) is added or updated.
     *
     * @since 8.0.0
     */
    parse() {
        const consumers = {};
        for (const item of this._od.getHeartbeatConsumers()) {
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
            this.emit('faultCleared', nodeId);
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

                this.emit('fault', nodeId);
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
     * @since 7.0.0
     * @private
     */
    _remove(nodeId, consumer) {
        clearTimeout(consumer.timer);
        consumer.timer = null;

        // A producer that is not monitored has no fault.
        if (consumer.fault) {
            consumer.fault = false;
            this.emit('faultCleared', nodeId);
        }
    }

    /**
     * Emit the data of the heartbeat event.
     *
     * @param {number} nodeId - node-ID of the heartbeat producer.
     * @param {'occurred' | 'resolved'} state - event state.
     * @param {'timeout' | 'stateChange'} reason - event reason.
     * @param {NmtState | null} nmtState - NMT state of the producer.
     * @since 7.0.0
     * @private
     */
    _emitEvent(nodeId, state, reason, nmtState) {
        this.emit('event', { nodeId, state, reason, nmtState });
    }
}

module.exports = { HeartbeatConsumer };
