/**
 * *
 */
export type NmtState = number;
export namespace NmtState {
    let INITIALIZING: number;
    let PRE_OPERATIONAL: number;
    let OPERATIONAL: number;
    let STOPPED: number;
}
/**
 * CANopen NMT protocol handler.
 *
 * The network management (NMT) protocol follows a producer-consumer structure
 * where NMT objects are used to initialze, start, monitor, reset, or stop
 * nodes. All CANopen devices are considered NMT consumers with one device
 * fulfilling the role of NMT producer.
 *
 * This class implements the NMT node control services and tracks the device's
 * current NMT consumer state.
 *
 * @param {ObjectDictionary} od - ObjectDictionary object.
 * @see CiA301 "Network management" (§7.2.8)
 * @implements {Protocol}
 */
export class Nmt extends Protocol implements Protocol {
    deviceId: any;
    consumers: {};
    heartbeatTimer: NodeJS.Timeout & number;
    _state: number;
    /**
     * Device NMT state.
     *
     * @type {NmtState}
     */
    get state(): NmtState;
    /**
     * Set the Nmt state.
     *
     * @param {NmtState} state - new state.
     * @fires Nmt#changeState
     */
    setState(state: NmtState): void;
    /**
     * Get the consumer heartbeat time for a device.
     *
     * @param {number} deviceId - device COB-ID to get.
     * @returns {number | null} the consumer heartbeat time or null.
     * @since 5.1.0
     */
    getConsumerTime(deviceId: number): number | null;
    /**
     * Get a device's NMT state.
     *
     * @param {object} args - arguments.
     * @param {number} args.deviceId - CAN identifier (defaults to this device).
     * @param {number} args.timeout - How long to wait for a new heartbeat (ms).
     * @returns {Promise<NmtState | null>} The node NMT state or null.
     * @since 6.0.0
     */
    getNodeState(...args: {
        deviceId: number;
        timeout: number;
    }): Promise<NmtState | null>;
    /**
     * Service: start remote node.
     *
     * Change the state of NMT consumer(s) to NMT state operational.
     *
     * @param {number} [nodeId] - id of node or 0 for broadcast.
     * @see CiA301 "Service start remote node" (§7.2.8.2.1.2)
     */
    startNode(nodeId?: number): void;
    /**
     * Service: stop remote node.
     *
     * Change the state of NMT consumer(s) to NMT state stopped.
     *
     * @param {number} [nodeId] - id of node or 0 for broadcast.
     * @see CiA301 "Service stop remote node" (§7.2.8.2.1.3)
     */
    stopNode(nodeId?: number): void;
    /**
     * Service: enter pre-operational.
     *
     * Change the state of NMT consumer(s) to NMT state pre-operational.
     *
     * @param {number} [nodeId] - id of node or 0 for broadcast.
     * @see CiA301 "Service enter pre-operational" (§7.2.8.2.1.4)
     */
    enterPreOperational(nodeId?: number): void;
    /**
     * Service: reset node.
     *
     * Reset the application of NMT consumer(s).
     *
     * @param {number} [nodeId] - id of node or 0 for broadcast.
     * @fires Protocol#message
     * @see CiA301 "Service reset node" (§7.2.8.2.1.5)
     */
    resetNode(nodeId?: number): void;
    /**
     * Service: reset communication.
     *
     * Reset communication of NMT consumer(s).
     *
     * @param {number} [nodeId] - id of node or 0 for broadcast.
     * @fires Protocol#message
     * @see CiA301 "Service reset communication" (§7.2.8.2.1.6)
     */
    resetCommunication(nodeId?: number): void;
    /**
     * Listens for new ObjectDictionary entries.
     *
     * @param {DataObject} entry - new entry.
     * @listens ObjectDictionary#newEntry
     * @private
     */
    private _addEntry;
    /**
     * Listens for removed ObjectDictionary entries.
     *
     * @param {DataObject} entry - removed entry.
     * @listens ObjectDictionary#newEntry
     * @private
     */
    private _removeEntry;
    /**
     * Called when 0x1016 (Consumer heartbeat time) is updated.
     *
     * @param {DataObject} entry - updated DataObject.
     * @listens DataObject#update
     * @private
     */
    private _parse1016;
    /**
     * Called when 0x1016 (Consumer heartbeat time) is removed.
     *
     * @private
     */
    private _clear1016;
    /**
     * Stop a heartbeat consumer that is no longer in use.
     *
     * @param {number} deviceId - node-ID of the producer.
     * @param {object} consumer - consumer data.
     * @fires Protocol#faultCleared
     * @private
     */
    private _removeConsumer;
    /**
     * Called when 0x1017 (Producer heartbeat time) is updated.
     *
     * @param {DataObject} entry - updated DataObject.
     * @listens DataObject#update
     * @private
     */
    private _parse1017;
    /**
     * Called when 0x1017 (Producer heartbeat time) is removed.
     *
     * @private
     */
    private _clear1017;
    /**
     * Serve an NMT command object.
     *
     * @param {number} nodeId - id of node or 0 for broadcast.
     * @param {NmtCommand} command - NMT command to serve.
     * @fires Protocol#message
     * @private
     */
    private _sendNmt;
    /**
     * Serve the boot-up object.
     *
     * @fires Protocol#message
     * @see CiA301 "Protocol boot-up" (§7.2.8.3.3)
     * @private
     */
    private _sendBootUp;
    /**
     * Serve a Heartbeat object.
     *
     * @fires Protocol#message
     * @private
     */
    private _sendHeartbeat;
    /**
     * Parse an NMT command.
     *
     * @param {NmtCommand} command - NMT command to handle.
     * @fires Nmt#changeState
     * @fires Nmt#reset
     * @private
     */
    private _handleNmt;
    /**
     * Emit the reset event.
     *
     * @param {boolean} resetNode - true if a full reset was requested.
     * @fires Nmt#reset
     * @private
     */
    private _emitReset;
}
import Protocol = require("./protocol");
