export = Protocol;
/**
 * A base class extended by the protocol modules.
 *
 * @param {ObjectDictionary} od - ObjectDictionary object.
 * @interface
 * @since 6.0.0
 */
declare class Protocol extends EventEmitter {
    constructor(od: any);
    od: ObjectDictionary;
    started: boolean;
    callbacks: {};
    /**
     * Start the module.
     *
     * @fires Protocol#start
     * @abstract
     */
    start(): void;
    /**
     * Stop the module.
     *
     * @fires Protocol#stop
     * @abstract
     */
    stop(): void;
    /**
     * Call when a new CAN message is received.
     *
     * @param {object} message - CAN frame.
     * @param {number} message.id - CAN message identifier.
     * @param {Buffer} message.data - CAN message data;
     * @abstract
     */
    receive(message: {
        id: number;
        data: Buffer;
    }): void;
    /**
     * Emit a CAN message.
     *
     * @param {number} id - CAN message identifier.
     * @param {Buffer} data - CAN message data;
     * @fires Protocol#message
     */
    send(id: number, data: Buffer): void;
    /**
     * Report a fault that the module found.
     *
     * A module does not know the other modules. It reports a fault as an
     * event, and the owner of the module decides what to do. A Device
     * sets the error register and sends the fault as an emergency object.
     * Call clearFault() when the fault ends.
     *
     * @param {number} code - emergency error code.
     * @param {Buffer} [info] - error info (up to 5 bytes).
     * @fires Protocol#fault
     * @see CiA301 "Emergency object (EMCY)" (§7.2.7)
     * @since 7.0.0
     */
    reportFault(code: number, info?: Buffer): void;
    /**
     * Report that a fault ended.
     *
     * Use the code and the info of the reportFault() call, so that the
     * owner of the module can find the fault.
     *
     * @param {number} code - emergency error code of the fault.
     * @param {Buffer} [info] - error info of the fault.
     * @fires Protocol#faultCleared
     * @see CiA301 "Emergency object (EMCY)" (§7.2.7)
     * @since 7.0.0
     */
    clearFault(code: number, info?: Buffer): void;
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
    reportWarning(code: string, message: string, cause?: Error): void;
    /**
     * Add a listener to the ObjectDictionary.
     *
     * @param {string} eventName - the name of the event.
     * @param {Function} listener - the callback function.
     */
    addEdsCallback(eventName: string, listener: Function): void;
    /**
     * Remove a listener from the ObjectDictionary.
     *
     * @param {string} eventName - the name of the event.
     */
    removeEdsCallback(eventName: string): void;
    /**
     * Add an 'update' listener to a DataObject.
     *
     * @param {DataObject} entry - event emitter.
     * @param {Function} listener - event listener.
     * @param {string} [key] - event key.
     */
    addUpdateCallback(entry: DataObject, listener: Function, key?: string): void;
    /**
     * Remove an 'update' listener from a DataObject.
     *
     * @param {DataObject} entry - event emitter.
     * @param {string} [key] - event key.
     */
    removeUpdateCallback(entry: DataObject, key?: string): void;
}
import EventEmitter = require("events");
import { ObjectDictionary } from "../object_dictionary";
