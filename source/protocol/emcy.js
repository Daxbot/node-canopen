/**
 * @file Implements the CANopen Emergency (EMCY) protocol.
 * @author Wilkins White
 * @copyright 2024 Daxbot
 */

const { Protocol } = require('./protocol');
const { codedError } = require('../errors');
const { DataObject, ObjectDictionary } = require('../od');

/** @import { CanFrame } from './protocol' */
/** @import { ErrorRegisterFlags } from '../od' */

/**
 * CANopen emergency error code classes.
 *
 * @enum {number}
 * @see CiA301 "Emergency object (EMCY)" (§7.2.7)
 */
const EmcyType = {
    /** Error reset or no error. */
    ERROR_RESET: 0x0000,

    /** Generic error. */
    GENERIC_ERROR: 0x1000,

    /** Current error. */
    CURRENT_GENERAL: 0x2000,

    /** Current error, CANopen device input side. */
    CURRENT_INPUT: 0x2100,

    /** Current error inside the CANopen device. */
    CURRENT_INTERNAL: 0x2200,

    /** Current error, CANopen device output side. */
    CURRENT_OUTPUT: 0x2300,

    /** Voltage error. */
    VOLTAGE_GENERAL: 0x3000,

    /** Voltage error, mains. */
    VOLTAGE_MAINS: 0x3100,

    /** Voltage error inside the CANopen device. */
    VOLTAGE_INTERNAL: 0x3200,

    /** Voltage error, CANopen device output side. */
    VOLTAGE_OUTPUT: 0x3300,

    /** Temperature error. */
    TEMPERATURE_GENERAL: 0x4000,

    /** Temperature error, ambient. */
    TEMPERATURE_AMBIENT: 0x4100,

    /** Temperature error, CANopen device. */
    TEMPERATURE_DEVICE: 0x4200,

    /** CANopen device hardware error. */
    HARDWARE: 0x5000,

    /** CANopen device software error. */
    SOFTWARE_GENERAL: 0x6000,

    /** Internal software error. */
    SOFTWARE_INTERNAL: 0x6100,

    /** User software error. */
    SOFTWARE_USER: 0x6200,

    /** Data set error. */
    SOFTWARE_DATA: 0x6300,

    /** Additional modules error. */
    MODULES: 0x7000,

    /** Monitoring error. */
    MONITORING: 0x8000,

    /** Monitoring error, communication. */
    COMMUNICATION: 0x8100,

    /** Monitoring error, protocol. */
    PROTOCOL: 0x8200,

    /** External error. */
    EXTERNAL: 0x9000,

    /** Additional functions error. */
    ADDITIONAL_FUNCTIONS: 0xf000,

    /** CANopen device specific error. */
    DEVICE_SPECIFIC: 0xff00,
};

/**
 * CANopen emergency error codes.
 *
 * @enum {number}
 * @see CiA301 "Emergency object (EMCY)" (§7.2.7)
 */
const EmcyCode = {
    /** CAN overrun (objects lost). */
    CAN_OVERRUN: EmcyType.COMMUNICATION | 0x10,

    /** CAN in error passive mode. */
    BUS_PASSIVE: EmcyType.COMMUNICATION | 0x20,

    /** Life guard or heartbeat error. */
    HEARTBEAT: EmcyType.COMMUNICATION | 0x30,

    /** CAN recovered from bus off. */
    BUS_OFF_RECOVERED: EmcyType.COMMUNICATION | 0x40,

    /** CAN-ID collision. */
    CAN_ID_COLLISION: EmcyType.COMMUNICATION | 0x50,

    /** PDO not processed due to length error. */
    PDO_LENGTH: EmcyType.PROTOCOL | 0x10,

    /** PDO length exceeded. */
    PDO_LENGTH_EXCEEDED: EmcyType.PROTOCOL | 0x20,

    /** DAM MPDO not processed, destination object not available. */
    DAM_MPDO: EmcyType.PROTOCOL | 0x30,

    /** Unexpected SYNC data length. */
    SYNC_LENGTH: EmcyType.PROTOCOL | 0x40,

    /** RPDO timed out. */
    RPDO_TIMEOUT: EmcyType.PROTOCOL | 0x50,

    /** Unexpected TIME data length. */
    TIME_LENGTH: EmcyType.PROTOCOL | 0x60,
};

/**
 * Structure for storing and parsing CANopen emergency objects.
 *
 */
class EmcyMessage {
    /**
     * @param {object} args - arguments.
     * @param {number} args.code - emergency error code [0-0xFFFF], for
     * example a value of EmcyCode or EmcyType.
     * @param {number} [args.register] - error register (Object 0x1001). The
     * default is 0.
     * @param {Buffer} [args.info] - manufacturer specific error field (up
     * to 5 bytes).
     */
    constructor(args) {
        if (args === null || typeof args !== 'object') {
            throw new TypeError(
                'args must be an object { code, register, info }');
        }

        if (!Number.isInteger(args.code)
            || args.code < 0 || args.code > 0xFFFF)
            throw new TypeError('code must be an integer in [0-0xFFFF]');

        /**
         * Emergency error code.
         *
         * @type {number}
         */
        this.code = args.code;

        /**
         * Error register (Object 0x1001).
         *
         * @type {number}
         */
        this.register = args.register || 0;

        /**
         * Manufacturer specific error field (5 bytes).
         *
         * @type {Buffer}
         */
        this.info = Buffer.alloc(5);

        if (args.info) {
            if (!Buffer.isBuffer(args.info) || args.info.length > 5)
                throw new TypeError('info must be a Buffer of length [0-5]');

            args.info.copy(this.info);
        }
    }

    /**
     * Convert to a string.
     *
     * @returns {string} string representation.
     */
    toString() {
        // Check codes
        switch (this.code) {
            case EmcyCode.CAN_OVERRUN:
                return 'CAN overrun';
            case EmcyCode.BUS_PASSIVE:
                return 'CAN in error passive mode';
            case EmcyCode.HEARTBEAT:
                return 'Life guard or heartbeat error';
            case EmcyCode.BUS_OFF_RECOVERED:
                return 'Recovered from bus off';
            case EmcyCode.CAN_ID_COLLISION:
                return 'CAN-ID collision';
            case EmcyCode.PDO_LENGTH:
                return 'PDO not processed due to length error';
            case EmcyCode.PDO_LENGTH_EXCEEDED:
                return 'PDO length exceeded';
            case EmcyCode.DAM_MPDO:
                return 'DAM MPDO not processed, destination object not available';
            case EmcyCode.SYNC_LENGTH:
                return 'Unexpected SYNC data length';
            case EmcyCode.RPDO_TIMEOUT:
                return 'RPDO timeout';
            case EmcyCode.TIME_LENGTH:
                return 'Unexpected TIME data length';
        }

        // Check class
        switch (this.code & 0xff00) {
            case EmcyType.ERROR_RESET:
                return 'Error reset';
            case EmcyType.GENERIC_ERROR:
                return 'Generic error';
            case EmcyType.CURRENT_GENERAL:
                return 'Current error';
            case EmcyType.CURRENT_INPUT:
                return 'Current, CANopen device input side';
            case EmcyType.CURRENT_INTERNAL:
                return 'Current inside the CANopen device';
            case EmcyType.CURRENT_OUTPUT:
                return 'Current, CANopen device output side';
            case EmcyType.VOLTAGE_GENERAL:
                return 'Voltage error';
            case EmcyType.VOLTAGE_MAINS:
                return 'Voltage mains';
            case EmcyType.VOLTAGE_INTERNAL:
                return 'Voltage inside the CANopen device';
            case EmcyType.VOLTAGE_OUTPUT:
                return 'Voltage output';
            case EmcyType.TEMPERATURE_GENERAL:
                return 'Temperature error';
            case EmcyType.TEMPERATURE_AMBIENT:
                return 'Ambient temperature';
            case EmcyType.TEMPERATURE_DEVICE:
                return 'CANopen device temperature';
            case EmcyType.HARDWARE:
                return 'CANopen device hardware';
            case EmcyType.SOFTWARE_GENERAL:
                return 'CANopen device software';
            case EmcyType.SOFTWARE_INTERNAL:
                return 'Internal software';
            case EmcyType.SOFTWARE_USER:
                return 'User software';
            case EmcyType.SOFTWARE_DATA:
                return 'Data set';
            case EmcyType.MODULES:
                return 'Additional modules';
            case EmcyType.MONITORING:
                return 'Monitoring error';
            case EmcyType.COMMUNICATION:
                return 'Communication error';
            case EmcyType.PROTOCOL:
                return 'Protocol error';
            case EmcyType.EXTERNAL:
                return 'External error';
            case EmcyType.ADDITIONAL_FUNCTIONS:
                return 'Additional functions';
            case EmcyType.DEVICE_SPECIFIC:
                return 'CANopen device specific';
        }

        return `Unknown error (0x${this.code.toString(16)})`;
    }

    /**
     * Convert to a Buffer.
     *
     * @returns {Buffer} encoded data.
     */
    toBuffer() {
        const data = Buffer.alloc(8);
        data.writeUInt16LE(this.code);
        data.writeUInt8(this.register, 2);
        this.info.copy(data, 3);

        return data;
    }

    /**
     * Returns true if the object is an instance of EmcyMessage.
     *
     * @param {*} obj - object to test.
     * @returns {boolean} true if obj is an EmcyMessage.
     */
    static isMessage(obj) {
        return obj instanceof EmcyMessage;
    }
}

/**
 * The events of Emcy. Each property gives the arguments of the
 * listener of one event.
 *
 * @typedef {object} EmcyEvents
 * @property {Parameters<function(): void>} start - Protocol#start.
 * @property {Parameters<function(): void>} stop - Protocol#stop.
 * @property {Parameters<function(CanFrame): void>} message -
 * Protocol#message.
 * @property {Parameters<function({ code: number, info: (Buffer | undefined) }): void>} fault
 * - Protocol#fault.
 * @property {Parameters<function({ code: number, info: (Buffer | undefined) }): void>} faultCleared
 * - Protocol#faultCleared.
 * @property {Parameters<function(Error): void>} warning - Protocol#warning.
 * @property {Parameters<function({ cobId: number, em: EmcyMessage }): void>} emergency
 * - Emcy#emergency.
 */

/**
 * CANopen EMCY protocol handler.
 *
 * The emergency (EMCY) protocol follows a producer-consumer structure where
 * emergency objects are used to indicate CANopen device errors. An emergency
 * object should be transmitted only once per error event.
 *
 * This class implements the EMCY write service for producing emergency objects.
 *
 * @see CiA301 "Emergency object" (§7.2.7)
 * @augments {Protocol<EmcyEvents>}
 * @implements {Protocol<EmcyEvents>}
 */
class Emcy extends Protocol {
    /**
     * @param {ObjectDictionary} od - ObjectDictionary object.
     */
    constructor(od) {
        super(od);

        /** @private */
        this.sendQueue = [];
        /** @private */
        this.sendTimer = null;
        /** @private */
        this._inhibitTime = 0;
        /** @private */
        this.consumers = [];
        /** @private */
        this._valid = false;
        /** @private */
        this._cobId = null;
        // The active faults, by code and info.
        /** @private */
        this._faults = new Map();
    }

    /**
     * Service: EMCY write.
     *
     * The error is also added to object 0x1003 (Pre-defined error field),
     * if the object exists. The first 2 bytes of the error info are the
     * additional information of that entry.
     *
     * The error register of the emergency object is the value of object
     * 0x1001 (Error register).
     *
     * @param {number} code - emergency error code.
     * @param {object} [options] - optional arguments.
     * @param {Buffer} [options.info] - manufacturer specific error field
     * (up to 5 bytes).
     * @throws {Error} with the code ERR_EMCY_DISABLED if the device does
     * not produce emergency objects.
     * @fires Protocol#message
     * @see CiA301 "Service EMCY write" (§7.2.7.2.2)
     */
    write(code, options = {}) {
        if (typeof code !== 'number') {
            throw new TypeError(
                'code must be a number (call write(code, { info }))');
        }

        if (options === null || typeof options !== 'object'
            || Buffer.isBuffer(options)) {
            throw new TypeError(
                'options must be an object (call write(code, { info }))');
        }

        if(!this._valid) {
            throw codedError('ERR_EMCY_DISABLED',
                'EMCY production is disabled');
        }

        if (!this._cobId)
            throw codedError('ERR_EMCY_DISABLED', 'COB-ID EMCY may not be 0');

        const info = options.info;
        const register = this.od.getErrorRegister();
        const em = new EmcyMessage({ code, register, info });

        // An error reset is not an error.
        if (em.code && this.od.getEntry(0x1003))
            this.od.pushErrorHistory(em.code, em.info.subarray(0, 2));

        this.sendQueue.push([ this._cobId, em.toBuffer() ]);
        this._sendQueued();
    }

    /**
     * Send the emergency objects that wait in the queue.
     *
     * The inhibit time is the minimum time between two emergency objects.
     * An emergency object does not wait if the time since the last one is
     * longer than the inhibit time.
     *
     * @fires Protocol#message
     * @see CiA301 "Communication protocol sequences" (§4.4.1)
     * @since 7.0.0
     * @private
     */
    _sendQueued() {
        if (!this.started || !this._valid)
            return;

        while (this.sendTimer === null && this.sendQueue.length > 0) {
            const [ id, data ] = this.sendQueue.shift();
            this.send(id, data);

            if (this._inhibitTime > 0) {
                // Do not send again before the inhibit time ends.
                this.sendTimer = setTimeout(() => {
                    this.sendTimer = null;
                    this._sendQueued();
                }, this._inhibitTime);
            }
        }
    }

    /**
     * Add a fault to the table of active faults.
     *
     * The module sets the error register and sends the fault as an
     * emergency object, if it can. A fault that is active is not sent again.
     * The key of a fault is the code and the info, so the same code with
     * different info is a second fault.
     *
     * @param {object} fault - fault data.
     * @param {number} fault.code - emergency error code.
     * @param {Buffer} [fault.info] - error info.
     * @param {ErrorRegisterFlags} [fault.register] - more error register
     * flags.
     * @param {boolean} [module] - true for a fault that a module found.
     * @returns {boolean} true if the fault was not active before.
     * @see CiA301 "Emergency object (EMCY)" (§7.2.7)
     * @see CiA301 "Object 1001h: Error register" (§7.5.2.2)
     * @since 8.0.0
     * @private
     */
    _reportError({ code, info, register = {} }, module = false) {
        const key = this._faultKey(code, info);
        if (this._faults.has(key))
            return false;

        // The error register flags of the emergency error code. The
        // generic flag is always set.
        // See CiA301 "Object 1001h: Error register" (§7.5.2.2).
        const flags = { generic: true };
        switch (code & 0xF000) {
            case 0x2000:
                flags.current = true;
                break;
            case 0x3000:
                flags.voltage = true;
                break;
            case 0x4000:
                flags.temperature = true;
                break;
            case 0x8000:
                // Communication (0x81xx) and protocol (0x82xx) errors
                if ((code & 0xFF00) === 0x8100 || (code & 0xFF00) === 0x8200)
                    flags.communication = true;
                break;
        }

        for (const [name, value] of Object.entries(register)) {
            if (value)
                flags[name] = true;
        }

        this._faults.set(key, { code, info, flags, module });
        this._updateErrorRegister();
        this._sendEmcy(code, info);
        return true;
    }

    /**
     * Remove a fault from the table of active faults.
     *
     * The module clears the error register flags of the fault and sends an
     * emergency object with the error reset code. The error register of
     * that object shows the errors that stay.
     *
     * @param {object} fault - fault data.
     * @param {number} fault.code - emergency error code of the fault.
     * @param {Buffer} [fault.info] - error info of the fault.
     * @returns {boolean} true if the fault was active.
     * @see CiA301 "Emergency object (EMCY)" (§7.2.7)
     * @see CiA301 "Object 1001h: Error register" (§7.5.2.2)
     * @since 8.0.0
     * @private
     */
    _resetError({ code, info }) {
        const key = this._faultKey(code, info);
        const fault = this._faults.get(key);
        if (!fault)
            return false;

        this._faults.delete(key);
        this._updateErrorRegister(fault.flags);
        this._sendEmcy(EmcyType.ERROR_RESET);
        return true;
    }

    /**
     * Get the key of a fault in the table of active faults.
     *
     * @param {number} code - emergency error code.
     * @param {Buffer} [info] - error info.
     * @returns {string} the key.
     * @since 8.0.0
     * @private
     */
    _faultKey(code, info) {
        return code + ':' + (info ? info.toString('hex') : '');
    }

    /**
     * Get the active faults that clearFault() ends when it has no info: the
     * faults of the application that have the code, and a fault of a
     * module that has the code and no info.
     *
     * @param {number} code - emergency error code.
     * @returns {Array<{code: number, info: (Buffer | undefined)}>} the
     * faults.
     * @since 8.0.0
     * @private
     */
    _findErrors(code) {
        const faults = [];
        for (const fault of this._faults.values()) {
            if (fault.code === code && (!fault.module || !fault.info))
                faults.push({ code, info: fault.info });
        }

        return faults;
    }

    /**
     * Remove the faults that the modules found, and keep the faults of the
     * application. No emergency object is sent.
     *
     * @see CiA301 "Object 1001h: Error register" (§7.5.2.2)
     * @since 8.0.0
     * @private
     */
    _resetModuleErrors() {
        const ended = {};
        for (const [key, fault] of this._faults) {
            if (fault.module) {
                Object.assign(ended, fault.flags);
                this._faults.delete(key);
            }
        }

        this._updateErrorRegister(ended);
    }

    /**
     * Set the error register (0x1001) for the faults that are active.
     *
     * The module changes only the flags of its own faults. It clears the
     * flags of a fault that ended, if no other active fault uses them. The
     * generic flag stays set while another flag is set, because the
     * application can set flags too.
     *
     * @param {ErrorRegisterFlags} [ended] - flags of a fault that ended.
     * @see CiA301 "Object 1001h: Error register" (§7.5.2.2)
     * @since 7.0.0
     * @private
     */
    _updateErrorRegister(ended = {}) {
        const flags = {};
        for (const name of Object.keys(ended))
            flags[name] = false;

        for (const fault of this._faults.values())
            Object.assign(flags, fault.flags);

        const generic = flags.generic;
        delete flags.generic;
        this.od.setErrorRegister(flags);

        if (generic)
            this.od.setErrorRegister({ generic: true });
        else if (generic === false && !(this.od.getErrorRegister() & 0xFE))
            this.od.setErrorRegister({ generic: false });
    }

    /**
     * Send an emergency object, if the module is started.
     *
     * A fault can start in a timer, where nothing catches an exception. So
     * if the send fails, for example because the device does not produce
     * emergency objects or the 'message' listener throws, the module emits
     * a warning and continues.
     *
     * @param {number} code - emergency error code.
     * @param {Buffer} [info] - error info.
     * @fires Protocol#warning
     * @see CiA301 "Emergency object (EMCY)" (§7.2.7)
     * @since 7.0.0
     * @private
     */
    _sendEmcy(code, info) {
        try {
            if (this.started)
                this.write(code, { info });
        }
        catch (e) {
            this.reportWarning('ERR_EMCY_NOT_SENT',
                `EMCY 0x${code.toString(16)} was not sent: ${e.message}`, e);
        }
    }

    /**
     * Start the module.
     *
     * @override
     */
    start() {
        if(!this.started) {
            const obj1014 = this.od.getEntry(0x1014);
            if(obj1014)
                this._addEntry(obj1014);

            const obj1015 = this.od.getEntry(0x1015);
            if(obj1015)
                this._addEntry(obj1015);

            const obj1028 = this.od.getEntry(0x1028);
            if(obj1028)
                this._addEntry(obj1028);

            this.addOdCallback('newEntry', (obj) => this._addEntry(obj));
            this.addOdCallback('removeEntry', (obj) => this._removeEntry(obj));

            super.start();

            // Send the emergency objects that were waiting at the last stop.
            this._sendQueued();
        }
    }

    /**
     * Stop the module.
     *
     * @override
     */
    stop() {
        if(this.started) {
            this.removeOdCallback('newEntry');
            this.removeOdCallback('removeEntry');

            const obj1014 = this.od.getEntry(0x1014);
            if(obj1014)
                this._removeEntry(obj1014);

            const obj1015 = this.od.getEntry(0x1015);
            if(obj1015)
                this._removeEntry(obj1015);

            const obj1028 = this.od.getEntry(0x1028);
            if(obj1028)
                this._removeEntry(obj1028);

            super.stop();
        }
    }


    /**
     * Call when a new CAN message is received.
     *
     * @param {CanFrame} message - CAN frame.
     * @fires Emcy#emergency
     * @fires Protocol#warning
     * @override
     */
    receive({ id, data }) {
        if (!this.consumers.includes(id))
            return;

        if (data.length !== 8) {
            this.reportWarning('ERR_FRAME_LENGTH',
                `EMCY 0x${id.toString(16)} has ${data.length} bytes, not 8`);
            return;
        }

        for (const cobId of this.consumers) {
            if (id === cobId) {
                /**
                 * An emergency message was received.
                 *
                 * @event Emcy#emergency
                 * @type {object}
                 * @property {number} cobId - message identifier.
                 * @property {EmcyMessage} em - message object.
                 */
                this.emit('emergency', {
                    cobId: id,
                    em: new EmcyMessage({
                        code: data.readUInt16LE(0),
                        register: data.readUInt8(2),
                        info: data.subarray(3),
                    }),
                });
                break;
            }
        }
    }

    /**
     * Listens for new ObjectDictionary entries.
     *
     * @param {DataObject} entry - new entry.
     * @private
     */
    _addEntry(entry) {
        switch(entry.index) {
            case 0x1014:
                this.addUpdateCallback(entry, (obj) => this._parse1014(obj));
                this._parse1014(entry);
                break;
            case 0x1015:
                this.addUpdateCallback(entry, (obj) => this._parse1015(obj));
                this._parse1015(entry);
                break;
            case 0x1028:
                this.addUpdateCallback(entry, (obj) => this._parse1028(obj));
                this._parse1028(entry);
                break;
        }
    }

    /**
     * Listens for removed ObjectDictionary entries.
     *
     * @param {DataObject} entry - removed entry.
     * @private
     */
    _removeEntry(entry) {
        switch(entry.index) {
            case 0x1014:
                this.removeUpdateCallback(entry);
                this._clear1014();
                break;
            case 0x1015:
                this.removeUpdateCallback(entry);
                this._clear1015();
                this._sendQueued();
                break;
            case 0x1028:
                this.removeUpdateCallback(entry);
                this._clear1028();
                break;
        }
    }

    /**
     * Called when 0x1014 (COB-ID EMCY) is updated.
     *
     * @param {DataObject} entry - updated DataObject.
     * @listens DataObject#update
     * @private
     */
    _parse1014(entry) {
        const value = entry.value;
        const valid = (value >> 31) & 0x1;
        const rtr = (value >> 29) & 0x1;
        const cobId = value & 0x7FF;

        if(rtr !== 0x1) {
            this._valid = !valid;
            this._cobId = cobId;
        }
        else {
            this._clear1014();
        }
    }

    /**
     * Called when 0x1014 (COB-ID EMCY) is removed.
     *
     * @private
     */
    _clear1014() {
        this._valid = false;
        this._cobId = null;
    }

    /**
     * Called when 0x1015 (Inhibit time EMCY) is updated.
     *
     * @param {DataObject} entry - updated DataObject.
     * @listens DataObject#update
     * @private
     */
    _parse1015(entry) {
        const inhibited = (this.sendTimer !== null);
        this._clear1015();

        this._inhibitTime = entry.value / 10; // 100 μs
        if (inhibited && this._inhibitTime > 0) {
            // An emergency object was sent a short time ago. Wait for the
            // new inhibit time.
            this.sendTimer = setTimeout(() => {
                this.sendTimer = null;
                this._sendQueued();
            }, this._inhibitTime);
        }
        else {
            this._sendQueued();
        }
    }

    /**
     * Called when 0x1015 (Inhibit time EMCY) is removed.
     *
     * @private
     */
    _clear1015() {
        clearTimeout(this.sendTimer);
        this.sendTimer = null;
        this._inhibitTime = 0;
    }

    /**
     * Called when 0x1028 (Emergency consumer object) is updated.
     *
     * @listens DataObject#update
     * @private
     */
    _parse1028() {
        this.consumers = this.od.getEmcyConsumers();
    }

    /**
     * Called when 0x1028 (Emergency consumer object) is removed.
     *
     * @private
     */
    _clear1028() {
        this.consumers = [];
    }
}

module.exports = { EmcyType, EmcyCode, EmcyMessage, Emcy };
