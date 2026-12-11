/**
 * *
 */
export type EmcyType = number;
export namespace EmcyType {
    let ERROR_RESET: number;
    let GENERIC_ERROR: number;
    let CURRENT_GENERAL: number;
    let CURRENT_INPUT: number;
    let CURRENT_INTERNAL: number;
    let CURRENT_OUTPUT: number;
    let VOLTAGE_GENERAL: number;
    let VOLTAGE_MAINS: number;
    let VOLTAGE_INTERNAL: number;
    let VOLTAGE_OUTPUT: number;
    let TEMPERATURE_GENERAL: number;
    let TEMPERATURE_AMBIENT: number;
    let TEMPERATURE_DEVICE: number;
    let HARDWARE: number;
    let SOFTWARE_GENERAL: number;
    let SOFTWARE_INTERNAL: number;
    let SOFTWARE_USER: number;
    let SOFTWARE_DATA: number;
    let MODULES: number;
    let MONITORING: number;
    let COMMUNICATION: number;
    let PROTOCOL: number;
    let EXTERNAL: number;
    let ADDITIONAL_FUNCTIONS: number;
    let DEVICE_SPECIFIC: number;
}
/**
 * *
 */
export type EmcyCode = number;
export namespace EmcyCode {
    let CAN_OVERRUN: number;
    let BUS_PASSIVE: number;
    let HEARTBEAT: number;
    let BUS_OFF_RECOVERED: number;
    let CAN_ID_COLLISION: number;
    let PDO_LENGTH: number;
    let PDO_LENGTH_EXCEEDED: number;
    let DAM_MPDO: number;
    let SYNC_LENGTH: number;
    let RPDO_TIMEOUT: number;
    let TIME_LENGTH: number;
}
/**
 * Structure for storing and parsing CANopen emergency objects.
 *
 * @param {object} args - arguments.
 * @param {EmcyCode} args.code - error code.
 * @param {number} args.register - error register (Object 0x1001).
 * @param {Buffer} args.info - error info.
 */
export class EmcyMessage {
    /**
     * Returns true if the object is an instance of EmcyMessage.
     *
     * @param {object} obj - object to test.
     * @returns {boolean} true if obj is an EmcyMessage.
     */
    static isMessage(obj: object): boolean;
    constructor(...args: any[]);
    code: any;
    register: any;
    info: Buffer;
    /**
     * Convert to a string.
     *
     * @returns {string} string representation.
     */
    toString(): string;
    /**
     * Convert to a Buffer.
     *
     * @returns {Buffer} encoded data.
     */
    toBuffer(): Buffer;
}
/**
 * CANopen EMCY protocol handler.
 *
 * The emergency (EMCY) protocol follows a producer-consumer structure where
 * emergency objects are used to indicate CANopen device errors. An emergency
 * object should be transmitted only once per error event.
 *
 * This class implements the EMCY write service for producing emergency objects.
 *
 * @param {ObjectDictionary} od - ObjectDictionary object.
 * @see CiA301 "Emergency object" (§7.2.7)
 * @implements {Protocol}
 */
export class Emcy extends Protocol implements Protocol {
    sendQueue: any[];
    sendTimer: NodeJS.Timeout;
    consumers: any[];
    _valid: boolean;
    _cobId: any;
    /**
     * Service: EMCY write.
     *
     * The error is also added to object 0x1003 (Pre-defined error field),
     * if the object exists. The first 2 bytes of the error info are the
     * additional information of that entry.
     *
     * @param {object} args - arguments.
     * @param {number} args.code - error code.
     * @param {Buffer} [args.info] - error info.
     */
    write(...args: {
        code: number;
        info?: Buffer;
    }): void;
    /**
     * Listens for new ObjectDictionary entries.
     *
     * @param {DataObject} entry - new entry.
     * @private
     */
    private _addEntry;
    /**
     * Listens for removed ObjectDictionary entries.
     *
     * @param {DataObject} entry - removed entry.
     * @private
     */
    private _removeEntry;
    /**
     * Called when 0x1014 (COB-ID EMCY) is updated.
     *
     * @param {DataObject} entry - updated DataObject.
     * @listens DataObject#update
     * @private
     */
    private _parse1014;
    /**
     * Called when 0x1014 (COB-ID EMCY) is removed.
     *
     * @private
     */
    private _clear1014;
    /**
     * Called when 0x1015 (Inhibit time EMCY) is updated.
     *
     * @param {DataObject} entry - updated DataObject.
     * @listens DataObject#update
     * @private
     */
    private _parse1015;
    /**
     * Called when 0x1015 (Inhibit time EMCY) is removed.
     *
     * @private
     */
    private _clear1015;
    /**
     * Called when 0x1028 (Emergency consumer object) is updated.
     *
     * @listens DataObject#update
     * @private
     */
    private _parse1028;
    /**
     * Called when 0x1028 (Emergency consumer object) is removed.
     *
     * @private
     */
    private _clear1028;
}
import Protocol = require("./protocol");
