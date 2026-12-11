declare const _exports: typeof Device;
export = _exports;
/**
 * A CANopen device.
 *
 * This class represents a single addressable device (or node) on the bus.
 *
 * @param {object} args - arguments.
 * @param {ObjectDictionary | string} [args.od] - the object dictionary, or
 *   the path to an EDS or XDD file.
 * @param {number} [args.id] - device identifier [1-127].
 * @param {boolean} [args.loopback] - enable loopback mode.
 * @param {boolean} [args.enableLss] - enable layer setting services.
 */
declare class Device extends EventEmitter {
    constructor(args?: {});
    _stateListener: (state: any) => void;
    _resetListener: (resetOd: any) => void;
    _lssEnabled: boolean;
    _pendingId: {
        id: any;
    };
    _faults: Map<any, any>;
    od: any;
    protocol: {
        emcy: Emcy;
        lss: Lss;
        nmt: Nmt;
        pdo: Pdo;
        sdoClient: SdoClient;
        sdoServer: SdoServer;
        sync: Sync;
        time: Time;
    };
    set id(value: number);
    /**
     * The device id.
     *
     * @type {number}
     */
    get id(): number;
    _id: number;
    /**
     * The Nmt state.
     *
     * @type {NmtState}
     */
    get state(): NmtState;
    /**
     * The Emcy module.
     *
     * @type {Emcy}
     */
    get emcy(): Emcy;
    /**
     * The Lss module.
     *
     * @type {Lss}
     */
    get lss(): Lss;
    /**
     * The Nmt module.
     *
     * @type {Nmt}
     */
    get nmt(): Nmt;
    /**
     * The Pdo module.
     *
     * @type {Pdo}
     */
    get pdo(): Pdo;
    /**
     * The Sdo (client) module.
     *
     * @type {SdoClient}
     */
    get sdo(): SdoClient;
    /**
     * The Sdo (server) module.
     *
     * @type {SdoClient}
     */
    get sdoServer(): SdoClient;
    /**
     * The Sync module.
     *
     * @type {Sync}
     */
    get sync(): Sync;
    /**
     * The Time module.
     *
     * @type {Time}
     */
    get time(): Time;
    /**
     * Manufacturer hardware version (Object 0x)
     */
    /**
     * Call with each incoming CAN message.
     *
     * @param {object} message - CAN frame.
     * @param {number} message.id - CAN message identifier.
     * @param {Buffer} message.data - CAN message data;
     * @param {number} message.len - CAN message length in bytes.
     * @param {boolean} [message.rtr] - true for a remote frame.
     * @param {boolean} [message.ext] - true for an extended frame.
     * @fires Device#error
     */
    receive(message: {
        id: number;
        data: Buffer;
        len: number;
        rtr?: boolean;
        ext?: boolean;
    }): void;
    /**
     * Initialize the device and audit the object dictionary.
     *
     * @since 6.0.0
     */
    start(): void;
    /**
     * Cleanup timers and shutdown the device.
     *
     * @since 6.0.0
     */
    stop(): void;
    /**
     * Report a fault of the application, for example a manufacturer
     * specific error.
     *
     * The device sets the error register (0x1001) and sends an emergency
     * object, if it produces them. The fault stays active until a call to
     * clearFault() with the same code and info. A fault that is active is
     * not sent again.
     *
     * The device sets the generic flag of the error register, and the flag
     * for an error code of the classes current (0x2xxx), voltage (0x3xxx),
     * temperature (0x4xxx) and communication (0x81xx, 0x82xx). Use the
     * register option to set other flags.
     *
     * @param {number} code - emergency error code.
     * @param {object} [options] - optional arguments.
     * @param {Buffer} [options.info] - error info (up to 5 bytes).
     * @param {object} [options.register] - more error register flags to set
     * while the fault is active.
     * @param {boolean} [options.register.current] - current error.
     * @param {boolean} [options.register.voltage] - voltage error.
     * @param {boolean} [options.register.temperature] - temperature error.
     * @param {boolean} [options.register.communication] - communication
     * error.
     * @param {boolean} [options.register.device] - device profile specific
     * error.
     * @param {boolean} [options.register.manufacturer] - manufacturer
     * specific error.
     * @fires Device#fault
     * @see CiA301 "Emergency object (EMCY)" (§7.2.7)
     * @see CiA301 "Object 1001h: Error register" (§7.5.2.2)
     * @since 7.0.0
     */
    raiseFault(code: number, options?: {
        info?: Buffer;
        register?: {
            current?: boolean;
            voltage?: boolean;
            temperature?: boolean;
            communication?: boolean;
            device?: boolean;
            manufacturer?: boolean;
        };
    }): void;
    /**
     * Report that a fault of the application ended.
     *
     * The device clears the error register flags that no other active
     * fault uses, and sends an emergency object with the error reset code.
     *
     * @param {number} code - emergency error code of the fault.
     * @param {object} [options] - optional arguments.
     * @param {Buffer} [options.info] - error info of the fault.
     * @fires Device#faultCleared
     * @see CiA301 "Emergency object (EMCY)" (§7.2.7)
     * @since 7.0.0
     */
    clearFault(code: number, options?: {
        info?: Buffer;
    }): void;
    /**
     * Map a remote node's object dictionary on to this Device.
     *
     * This method provides an easy way to set up communication with another
     * device. Most remote transmit/producer entries will be mapped to their
     * local receive/consumer analogues. Note that this method will heavily
     * modify the Device's object dictionary.
     *
     * This may be called multiple times to map more than one remote node.
     *
     * @param {object} args - method arguments.
     * @param {number} args.id - the remote node's CAN identifier.
     * @param {ObjectDictionary | string} args.od - the remote node's object
     * dictionary, or the path to its EDS or XDD file.
     * @param {number} [args.dataStart] - start index for SDO entries.
     * @param {boolean} [args.skipEmcy] - Skip EMCY producer -> consumer.
     * @param {boolean} [args.skipNmt] - Skip NMT producer -> consumer.
     * @param {boolean} [args.skipPdo] - Skip PDO transmit -> receive.
     * @param {boolean} [args.skipSdo] - Skip SDO server -> client.
     * @since 6.0.0
     */
    mapRemoteNode(args?: {
        id: number;
        od: ObjectDictionary | string;
        dataStart?: number;
        skipEmcy?: boolean;
        skipNmt?: boolean;
        skipPdo?: boolean;
        skipSdo?: boolean;
    }): void;
    /**
     * Get the value of an object dictionary entry.
     *
     * @param {number | string} index - index or name of the entry.
     * @returns {number | bigint | string | Date} entry value.
     */
    getValue(index: number | string): number | bigint | string | Date;
    /**
     * Get the value of an object dictionary sub-entry.
     *
     * @param {number | string} index - index or name of the entry.
     * @param {number} subIndex - sub-object index.
     * @returns {number | bigint | string | Date} entry value.
     */
    getValueArray(index: number | string, subIndex: number): number | bigint | string | Date;
    /**
     * Get the raw value of an object dictionary entry.
     *
     * @param {number | string} index - index or name of the entry.
     * @returns {Buffer} entry data.
     */
    getRaw(index: number | string): Buffer;
    /**
     * Get the raw value of an object dictionary sub-entry.
     *
     * @param {number | string} index - index or name of the entry.
     * @param {number} subIndex - sub-object index.
     * @returns {Buffer} entry data.
     */
    getRawArray(index: number | string, subIndex: number): Buffer;
    /**
     * Get the scale factor of an object dictionary entry.
     *
     * @param {number | string} index - index or name of the entry.
     * @returns {number | bigint | string | Date} entry value.
     */
    getScale(index: number | string): number | bigint | string | Date;
    /**
     * Get the scale factor of an object dictionary sub-entry.
     *
     * @param {number | string} index - index or name of the entry.
     * @param {number} subIndex - sub-object index.
     * @returns {number | bigint | string | Date} entry value.
     */
    getScaleArray(index: number | string, subIndex: number): number | bigint | string | Date;
    /**
     * Set the value of an object dictionary entry.
     *
     * @param {number | string} index - index or name of the entry.
     * @param {number | bigint | string | Date} value - value to set.
     */
    setValue(index: number | string, value: number | bigint | string | Date): void;
    /**
     * Set the value of an object dictionary sub-entry.
     *
     * @param {number | string} index - index or name of the entry.
     * @param {number} subIndex - array sub-index to set;
     * @param {number | bigint | string | Date} value - value to set.
     */
    setValueArray(index: number | string, subIndex: number, value: number | bigint | string | Date): void;
    /**
     * Set the raw value of an object dictionary entry.
     *
     * @param {number | string} index - index or name of the entry.
     * @param {Buffer} raw - raw Buffer to set.
     */
    setRaw(index: number | string, raw: Buffer): void;
    /**
     * Set the raw value of an object dictionary sub-entry.
     *
     * @param {number | string} index - index or name of the entry.
     * @param {number} subIndex - sub-object index.
     * @param {Buffer} raw - raw Buffer to set.
     */
    setRawArray(index: number | string, subIndex: number, raw: Buffer): void;
    /**
     * Set the scale factor of an object dictionary entry.
     *
     * @param {number | string} index - index or name of the entry.
     * @param {number} scaleFactor - value to set.
     * @since 6.0.0
     */
    setScale(index: number | string, scaleFactor: number): void;
    /**
     * Set the scale factor of an object dictionary sub-entry.
     *
     * @param {number | string} index - index or name of the entry.
     * @param {number} subIndex - array sub-index to set;
     * @param {number} scaleFactor - value to set.
     * @since 6.0.0
     */
    setScaleArray(index: number | string, subIndex: number, scaleFactor: number): void;
    /**
     * Reset the Device.
     *
     * @param {boolean} [resetNode] - if true, then reset the complete
     * ObjectDictionary. If false, then reset only the communication profile
     * area.
     * @listens Nmt#reset
     * @private
     */
    private _reset;
    /**
     * Get the error register flags of an emergency error code.
     *
     * @param {number} code - emergency error code.
     * @returns {object} flags for ObjectDictionary#setErrorRegister. The
     * generic flag is always set.
     * @see CiA301 "Object 1001h: Error register" (§7.5.2.2)
     * @private
     */
    private _faultFlags;
    /**
     * Set the error register (0x1001) for the faults that are active.
     *
     * The device changes only the flags of its own faults. It clears the
     * flags of a fault that ended, if no other active fault uses them. The
     * generic flag stays set while another flag is set, because the
     * application can set flags too.
     *
     * @param {object} [ended] - flags of a fault that ended.
     * @private
     */
    private _updateErrorRegister;
    /**
     * Send an emergency object, if the device produces them.
     *
     * @param {number} code - emergency error code.
     * @param {Buffer} [info] - error info.
     * @private
     */
    private _sendEmcy;
    /**
     * Emit a warning.
     *
     * @param {Error} warning - warning to emit.
     * @fires Device#warning
     * @private
     */
    private _emitWarning;
    /**
     * Emit an error that the device caught where the application cannot.
     *
     * @param {Error} error - error to emit.
     * @param {string} module - class name of the source.
     * @fires Device#error
     * @private
     */
    private _emitError;
    /**
     * Called on Protocol#fault
     *
     * The device sets the error register and sends the fault as an
     * emergency object, if it can. A fault that is active is not sent again.
     *
     * A heartbeat time-out is also a communication error. The device then
     * changes its NMT state as object 0x1029 (Error behavior) tells it to.
     * If the object does not exist, then a device in NMT state operational
     * enters NMT state pre-operational.
     *
     * @param {object} fault - fault data.
     * @param {number} fault.code - emergency error code.
     * @param {Buffer} [fault.info] - error info.
     * @param {object} [fault.register] - more error register flags.
     * @param {boolean} [module] - true for a fault that a module found.
     * @listens Protocol#fault
     * @fires Device#fault
     * @see CiA301 "Emergency object (EMCY)" (§7.2.7)
     * @see CiA301 "Object 1029h: Error behavior object" (§7.5.2.32)
     * @private
     */
    private _handleFault;
    /**
     * Called on Protocol#faultCleared
     *
     * The device clears the error register flags of the fault and sends an
     * emergency object with the error reset code. The error register of
     * that object shows the errors that stay.
     *
     * @param {object} fault - fault data.
     * @param {number} fault.code - emergency error code of the fault.
     * @param {Buffer} [fault.info] - error info of the fault.
     * @listens Protocol#faultCleared
     * @fires Device#faultCleared
     * @see CiA301 "Emergency object (EMCY)" (§7.2.7)
     * @private
     */
    private _handleFaultCleared;
    /**
     * Called on Nmt#changeState
     *
     * @param {NmtState} state - new nmt state.
     * @listens Nmt#changeState
     * @private
     */
    private _changeState;
}
import EventEmitter = require("events");
import { Emcy } from "./protocol/emcy";
import { Lss } from "./protocol/lss";
import { Nmt } from "./protocol/nmt";
import { Pdo } from "./protocol/pdo";
import { SdoClient } from "./protocol/sdo_client";
import { SdoServer } from "./protocol/sdo_server";
import { Sync } from "./protocol/sync";
import { Time } from "./protocol/time";
import { NmtState } from "./protocol/nmt";
import { ObjectDictionary } from "./object_dictionary";
