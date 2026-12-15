/**
 * @file Base class for protocol modules.
 * @author Wilkins White
 * @copyright 2024 Daxbot
 */

const EventEmitter = require('node:events');
const { ObjectDictionary } = require('../od');
const { codedWarning } = require('../errors');

/** @import { DataObject } from '../od' */

/**
 * A CAN frame. The modules use only frames with an 11-bit identifier.
 *
 * @typedef {object} CanFrame
 * @property {number} id - CAN message identifier.
 * @property {Buffer} data - CAN message data. In a remote frame, the
 * length of the data gives the data length code (DLC), and the bytes have
 * no meaning.
 * @property {boolean} [rtr] - true for a remote frame (RTR). The PDO module
 * (a request for a TPDO) and the NMT module (node guarding) use remote
 * frames.
 * @property {boolean} [ext] - true for an extended frame, which has a
 * 29-bit identifier. A device ignores extended frames, and never sends
 * one.
 */

/**
 * A fault that a module or the application found. The emergency error
 * code identifies the fault.
 *
 * @typedef {object} Fault
 * @property {number} code - emergency error code.
 * @property {Buffer} [info] - error info (up to 5 bytes). It is only data
 * that the emergency object carries.
 * @see CiA301 "Emergency object (EMCY)" (§7.2.7)
 * @since 8.0.0
 */

/**
 * The events of a protocol module. Each property gives the arguments of
 * the listener of one event.
 *
 * A subclass that emits more events has its own map. That map must also
 * have all the properties of this map.
 *
 * @typedef {object} ProtocolEvents
 * @property {Parameters<function(): void>} start - Protocol#start.
 * @property {Parameters<function(): void>} stop - Protocol#stop.
 * @property {Parameters<function(CanFrame): void>} message -
 * Protocol#message.
 * @property {Parameters<function(Fault): void>} fault -
 * Protocol#fault.
 * @property {Parameters<function(Fault): void>} faultCleared -
 * Protocol#faultCleared.
 * @property {Parameters<function(Error): void>} warning - Protocol#warning.
 */

/**
 * A base class extended by the protocol modules.
 *
 * @interface
 * @template {Record<string, Array<*>>} [T=ProtocolEvents] - the events of
 * the module, for example NmtEvents.
 * @augments {EventEmitter<T>}
 * @since 6.0.0
 */
class Protocol extends EventEmitter {
    /**
     * @param {ObjectDictionary} od - ObjectDictionary object.
     */
    constructor(od) {
        super();

        if (!(od instanceof ObjectDictionary))
            throw new TypeError('not an ObjectDictionary');

        /**
         * The object dictionary of the module.
         *
         * @type {ObjectDictionary}
         */
        this.od = od;

        /**
         * True after start(), and false after stop().
         *
         * @type {boolean}
         */
        this.started = false;

        /**
         * The listeners that the module added, by event name or key.
         *
         * @type {Record<string, function(...*): void>}
         * @protected
         */
        this.callbacks = {};

        // The active instances of each fault code, by the info of the
        // instance, for example the node-ID of a lost heartbeat.
        /** @private */
        this._faultInstances = new Map();
    }

    /**
     * Start the module.
     *
     * @fires Protocol#start
     * @abstract
     */
    start() {
        this.started = true;

        /**
         * The module has been started.
         *
         * @event Protocol#start
         * @since 6.0.0
         */
        this.emit('start');
    }

    /**
     * Stop the module.
     *
     * @fires Protocol#stop
     * @abstract
     */
    stop() {
        this.started = false;

        // A stopped module does not watch for faults. The owner of the
        // module removes the faults that stay.
        this._faultInstances.clear();

        /**
         * The module has been stopped.
         *
         * @event Protocol#stop
         * @since 6.0.0
         */
        this.emit('stop');
    }

    /**
     * Call when a new CAN message is received.
     *
     * @param {CanFrame} message - CAN frame.
     * @abstract
     */
    receive(message) {
        (message);
    }

    /**
     * Emit a CAN message.
     *
     * @param {number} id - CAN message identifier.
     * @param {Buffer} [data] - CAN message data. The default is no data.
     * @param {object} [options] - optional arguments.
     * @param {boolean} [options.rtr] - send a remote frame. The length of
     * data gives the data length code.
     * @fires Protocol#message
     */
    send(id, data, options = {}) {
        if(data === undefined)
            data = Buffer.alloc(0);

        const message = { id, data };
        if (options.rtr)
            message.rtr = true;

        /**
         * A CAN message is ready to send.
         *
         * @event Protocol#message
         * @type {CanFrame}
         * @since 6.0.0
         */
        this.emit('message', message);
    }

    /**
     * Report a fault that the module found.
     *
     * A module does not know the other modules. It reports a fault as an
     * event, and the owner of the module decides what to do. A Device
     * sets the error register and sends the fault as an emergency object.
     * Call clearFault() when the fault ends.
     *
     * The emergency error code identifies the fault. The info is data
     * about the fault. A module can report one code for different
     * instances, for example a lost heartbeat of two nodes, with a
     * different info for each instance. The module then emits one fault
     * event, for the first instance, and one faultCleared event, when the
     * last instance ends.
     *
     * @param {number} code - emergency error code.
     * @param {Buffer} [info] - error info (up to 5 bytes).
     * @fires Protocol#fault
     * @see CiA301 "Emergency object (EMCY)" (§7.2.7)
     * @since 7.0.0
     */
    reportFault(code, info) {
        let instances = this._faultInstances.get(code);
        if (instances === undefined) {
            instances = new Set();
            this._faultInstances.set(code, instances);
        }

        instances.add(info ? info.toString('hex') : '');
        if (instances.size > 1)
            return;

        /**
         * The module found a fault.
         *
         * @event Protocol#fault
         * @type {object}
         * @property {number} code - emergency error code.
         * @property {Buffer} [info] - error info (up to 5 bytes).
         * @since 7.0.0
         */
        this.emit('fault', { code, info });
    }

    /**
     * Report that an instance of a fault ended.
     *
     * Use the code and the info of the reportFault() call. The fault ends
     * when its last instance ends.
     *
     * @param {number} code - emergency error code of the fault.
     * @param {Buffer} [info] - error info of the fault.
     * @fires Protocol#faultCleared
     * @see CiA301 "Emergency object (EMCY)" (§7.2.7)
     * @since 7.0.0
     */
    clearFault(code, info) {
        const instances = this._faultInstances.get(code);
        if (!instances || !instances.delete(info ? info.toString('hex') : ''))
            return;

        if (instances.size > 0)
            return;

        this._faultInstances.delete(code);

        /**
         * A fault that the module found ended.
         *
         * @event Protocol#faultCleared
         * @type {object}
         * @property {number} code - emergency error code of the fault.
         * @property {Buffer} [info] - error info of the fault.
         * @since 7.0.0
         */
        this.emit('faultCleared', { code, info });
    }

    /**
     * Report that the module ignored or dropped something, and continues.
     *
     * A warning is not a fault. It does not change the error register and
     * it is not sent as an emergency object. Use it to make a log.
     *
     * @param {string} code - short name of the problem, for example
     * ERR_FRAME_LENGTH.
     * @param {string} message - description of the problem.
     * @param {Error} [cause] - the error that the module caught.
     * @fires Protocol#warning
     * @since 7.0.0
     */
    reportWarning(code, message, cause) {
        const warning = codedWarning(
            code, message, this.constructor.name, cause);

        /**
         * The module ignored or dropped something, and continues.
         *
         * @event Protocol#warning
         * @type {Error}
         * @property {string} code - short name of the problem.
         * @property {string} module - class name of the module.
         * @property {Error} [cause] - the error that the module caught.
         * @since 7.0.0
         */
        this.emit('warning', warning);
    }

    /**
     * Add a listener to the ObjectDictionary.
     *
     * @param {string} eventName - the name of the event.
     * @param {function(...*): void} listener - the callback function.
     * @protected
     */
    addOdCallback(eventName, listener) {
        if(this.callbacks[eventName])
            throw new Error(eventName + ' already exists');

        this.callbacks[eventName] = listener;
        this.od.addListener(eventName, listener);
    }

    /**
     * Remove a listener from the ObjectDictionary.
     *
     * @param {string} eventName - the name of the event.
     * @protected
     */
    removeOdCallback(eventName) {
        this.od.removeListener(eventName, this.callbacks[eventName]);
        delete this.callbacks[eventName];
    }

    /**
     * Add an 'update' listener to a DataObject.
     *
     * @param {DataObject} entry - event emitter.
     * @param {function(DataObject): void} listener - event listener.
     * @param {string} [key] - event key. The default is the key of the
     * entry.
     * @protected
     */
    addUpdateCallback(entry, listener, key='') {
        if(!key)
            key = entry.key;

        if(this.callbacks[key])
            throw new Error(key + ' already exists');

        this.callbacks[key] = listener;
        entry.addListener('update', listener);
    }

    /**
     * Remove an 'update' listener from a DataObject.
     *
     * @param {DataObject} entry - event emitter.
     * @param {string} [key] - event key. The default is the key of the
     * entry.
     * @protected
     */
    removeUpdateCallback(entry, key='') {
        if(!key)
            key = entry.key;

        entry.removeListener('update', this.callbacks[key]);
        delete this.callbacks[key];
    }
}

module.exports = { Protocol };