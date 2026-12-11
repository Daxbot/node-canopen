/**
 * @file Implements a CANopen device
 * @author Wilkins White
 * @copyright 2024 Daxbot
 */

const EventEmitter = require('events');
const { EdsError } = require('canopen-eds');

const { Emcy, EmcyCode, EmcyType } = require('./protocol/emcy');
const { Lss } = require('./protocol/lss');
const { Nmt, NmtState } = require('./protocol/nmt');
const { Pdo } = require('./protocol/pdo');
const { SdoClient } = require('./protocol/sdo_client');
const { SdoServer } = require('./protocol/sdo_server');
const { Sync } = require('./protocol/sync');
const { Time } = require('./protocol/time');
const { ObjectDictionary } = require('./object_dictionary');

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
class Device extends EventEmitter {
    constructor(args = {}) {
        super();
        this._stateListener = null;
        this._resetListener = null;
        this._lssEnabled = false;
        this._pendingId = null;
        this._faults = new Map();

        if (args.eds !== undefined)
            throw new TypeError('args.eds was renamed to args.od in version 7');

        if (typeof args.od === 'string')
            this.od = ObjectDictionary.fromFile(args.od);
        else
            this.od = args.od || new ObjectDictionary();

        this.protocol = {
            emcy: new Emcy(this.od),
            lss: new Lss(this.od),
            nmt: new Nmt(this.od),
            pdo: new Pdo(this.od),
            sdoClient: new SdoClient(this.od),
            sdoServer: new SdoServer(this.od),
            sync: new Sync(this.od),
            time: new Time(this.od),
        };

        for (const obj of Object.values(this.protocol)) {
            obj.addListener('message', (m) => this.emit('message', m));
            obj.addListener('fault',
                (fault) => this._handleFault(fault, true));
            obj.addListener('faultCleared',
                (fault) => this._handleFaultCleared(fault));
            obj.addListener('warning', (w) => this._emitWarning(w));
        }

        if (args.id !== undefined) {
            if (args.id < 1 || args.id > 0x7F)
                throw RangeError('id must be in range [1-127]');

            this.id = args.id;
        }

        if (args.loopback) {
            this.addListener('message', (m) => {
                /* We use setImmediate here to decouple the send/receive calls
                 * so that we don't overflow the call stack
                 */
                setImmediate(() => this.receive(m));
            });
        }

        if (args.enableLss === undefined)
            args.enableLss = this.od.lssSupported;

        if (args.enableLss) {
            this._lssEnabled = true;
            this.lss.addListener('changeDeviceId', (id) => {
                // The id 255 means "not configured" (CiA305)
                id = (id === 0xFF) ? undefined : id;

                // A device that is in operation keeps its id until the
                // NMT service reset communication.
                if (this.nmt.started)
                    this._pendingId = { id };
                else
                    this.id = id;
            });
            this.lss.start();
        }
    }

    /**
     * The device id.
     *
     * @type {number}
     */
    get id() {
        return this._id;
    }

    set id(value) {
        this._id = value;
        this.od.nodeId = value;
        this.nmt.deviceId = value;
        this.lss.deviceId = value;
    }

    /**
     * The Nmt state.
     *
     * @type {NmtState}
     */
    get state() {
        return this.nmt.state;
    }

    /**
     * The Emcy module.
     *
     * @type {Emcy}
     */
    get emcy() {
        return this.protocol.emcy;
    }

    /**
     * The Lss module.
     *
     * @type {Lss}
     */
    get lss() {
        return this.protocol.lss;
    }

    /**
     * The Nmt module.
     *
     * @type {Nmt}
     */
    get nmt() {
        return this.protocol.nmt;
    }

    /**
     * The Pdo module.
     *
     * @type {Pdo}
     */
    get pdo() {
        return this.protocol.pdo;
    }

    /**
     * The Sdo (client) module.
     *
     * @type {SdoClient}
     */
    get sdo() {
        return this.protocol.sdoClient;
    }

    /**
     * The Sdo (server) module.
     *
     * @type {SdoClient}
     */
    get sdoServer() {
        return this.protocol.sdoServer;
    }

    /**
     * The Sync module.
     *
     * @type {Sync}
     */
    get sync() {
        return this.protocol.sync;
    }

    /**
     * The Time module.
     *
     * @type {Time}
     */
    get time() {
        return this.protocol.time;
    }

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
    receive(message) {
        // The modules use only data frames with an 11-bit identifier.
        if (message.rtr || message.ext)
            return;

        // Reserve COB-ID 0x0 for NMT
        const modules = (message.id === 0x0)
            ? [this.nmt] : Object.values(this.protocol);

        // An exception in one module does not stop the other modules.
        for (const obj of modules) {
            try {
                obj.receive(message);
            }
            catch (e) {
                this._emitError(e, obj.constructor.name);
            }
        }
    }

    /**
     * Initialize the device and audit the object dictionary.
     *
     * @since 6.0.0
     */
    start() {
        if (!this.id)
            throw new Error('id must be set');

        if (!this._resetListener) {
            this._resetListener = (resetOd) => this._reset(resetOd);
            this.nmt.addListener('reset', this._resetListener);
        }

        if (!this._stateListener) {
            this._stateListener = (state) => this._changeState(state);
            this.nmt.addListener('changeState', this._stateListener);
        }

        // LSS is available in every NMT state.
        if (this._lssEnabled)
            this.lss.start();

        this.nmt.start();
    }

    /**
     * Cleanup timers and shutdown the device.
     *
     * @since 6.0.0
     */
    stop() {
        try {
            this.nmt.removeListener('reset', this._resetListener);
            this._resetListener = null;

            this.nmt.removeListener('changeState', this._stateListener);
            this._stateListener = null;
        }
        catch (e) { /* ignore */ }

        for (const obj of Object.values(this.protocol))
            obj.stop();

        // The modules do not watch for faults when they are stopped. The
        // faults of the application stay until the application clears them.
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
    raiseFault(code, options = {}) {
        if (!Number.isInteger(code) || code < 1 || code > 0xFFFF)
            throw new RangeError('code must be in range [1-0xFFFF]');

        const info = options.info;
        if (info !== undefined && (!Buffer.isBuffer(info) || info.length > 5))
            throw new TypeError('info must be a Buffer of length [0-5]');

        this._handleFault(
            { code, info, register: options.register }, false);
    }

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
    clearFault(code, options = {}) {
        this._handleFaultCleared({ code, info: options.info });
    }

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
    mapRemoteNode(args = {}) {
        let remote = args.od;
        if (typeof remote === 'string')
            remote = ObjectDictionary.fromFile(remote);

        // The remote default values can have a $NODEID term.
        if (args.id)
            remote.nodeId = args.id;

        if (!args.skipEmcy) {
            // Map EMCY producer -> consumer
            const cobId = remote.getEmcyCobId();
            if (cobId)
                this.od.addEmcyConsumer(cobId);
        }

        if (!args.skipNmt) {
            // Map heartbeat producer -> consumer
            const ms = remote.getHeartbeatProducerTime();
            if (ms) {
                if (!args.id)
                    throw new ReferenceError('id required to map NMT');

                this.od.addHeartbeatConsumer(args.id, ms * 2);
            }
        }

        if (!args.skipSdo) {
            for (const client of remote.getSdoServerParameters()) {

                const clientId = client.deviceId;
                if (clientId > 0 && clientId !== this.id)
                    continue;

                if (!args.id)
                    throw new ReferenceError('id required to map SDO');

                const cobIdTx = client.cobIdRx; // client -> server
                const cobIdRx = client.cobIdTx; // server -> client

                this.od.addSdoClientParameter(args.id, cobIdTx, cobIdRx);
            }
        }

        if (!args.skipPdo) {
            let dataIndex = args.dataStart || 0x2000;
            if (dataIndex < 0x2000)
                throw new RangeError('dataStart must be >= 0x2000');

            const mapped = [];
            for (const pdo of remote.getTransmitPdos()) {

                const dataObjects = [];
                for (let obj of pdo.dataObjects) {
                    // Find the next open SDO index
                    while (this.od.getEntry(dataIndex) !== undefined) {
                        if (dataIndex >= 0xFFFF)
                            throw new RangeError('dataIndex must be <= 0xFFFF');

                        dataIndex += 1;
                    }

                    // If this is a subObject, then get the parent instead
                    const subIndex = obj.subIndex;
                    if (subIndex !== null)
                        obj = remote.getEntry(obj.index);

                    if (!mapped[obj.index]) {
                        mapped[obj.index] = dataIndex;

                        // Add the data object to this object dictionary
                        this.od.addEntry(dataIndex, obj);
                        if (obj.subNumber) {
                            const maxSubIndex = obj.at(0).value;
                            for (let j = 1; j <= maxSubIndex; ++j) {
                                const sub = obj.at(j);
                                if (sub !== undefined)
                                    this.od.addSubEntry(dataIndex, j, sub);
                            }
                        }
                    }

                    // Prepare to map the new data object
                    if (subIndex) {
                        dataObjects.push(
                            this.od.getSubEntry(mapped[obj.index], subIndex));
                    }
                    else {
                        dataObjects.push(
                            this.od.getEntry(mapped[obj.index]));
                    }
                }

                pdo.dataObjects = dataObjects;
                this.od.addReceivePdo(pdo);
            }
        }
    }

    /**
     * Get the value of an object dictionary entry.
     *
     * @param {number | string} index - index or name of the entry.
     * @returns {number | bigint | string | Date} entry value.
     */
    getValue(index) {
        const entry = this.od.getEntry(index);
        if (!entry) {
            if (typeof index === 'number')
                index = '0x' + index.toString(16);

            throw new EdsError(`entry ${index} does not exist`);
        }

        return entry.value;
    }

    /**
     * Get the value of an object dictionary sub-entry.
     *
     * @param {number | string} index - index or name of the entry.
     * @param {number} subIndex - sub-object index.
     * @returns {number | bigint | string | Date} entry value.
     */
    getValueArray(index, subIndex) {
        const entry = this.od.getSubEntry(index, subIndex);
        if (!entry) {
            if (typeof index === 'number')
                index = '0x' + index.toString(16);

            throw new EdsError(`entry ${index}[${subIndex}] does not exist`);
        }

        return entry.value;
    }

    /**
     * Get the raw value of an object dictionary entry.
     *
     * @param {number | string} index - index or name of the entry.
     * @returns {Buffer} entry data.
     */
    getRaw(index) {
        const entry = this.od.getEntry(index);
        if (!entry) {
            if (typeof index === 'number')
                index = '0x' + index.toString(16);

            throw new EdsError(`entry ${index} does not exist`);
        }

        return entry.raw;
    }

    /**
     * Get the raw value of an object dictionary sub-entry.
     *
     * @param {number | string} index - index or name of the entry.
     * @param {number} subIndex - sub-object index.
     * @returns {Buffer} entry data.
     */
    getRawArray(index, subIndex) {
        const entry = this.od.getSubEntry(index, subIndex);
        if (!entry) {
            if (typeof index === 'number')
                index = '0x' + index.toString(16);

            throw new EdsError(`entry ${index}[${subIndex}] does not exist`);
        }

        return entry.raw;
    }

    /**
     * Get the scale factor of an object dictionary entry.
     *
     * @param {number | string} index - index or name of the entry.
     * @returns {number | bigint | string | Date} entry value.
     */
    getScale(index) {
        const entry = this.od.getEntry(index);
        if (!entry) {
            if (typeof index === 'number')
                index = '0x' + index.toString(16);

            throw new EdsError(`entry ${index} does not exist`);
        }

        return entry.scaleFactor;
    }

    /**
     * Get the scale factor of an object dictionary sub-entry.
     *
     * @param {number | string} index - index or name of the entry.
     * @param {number} subIndex - sub-object index.
     * @returns {number | bigint | string | Date} entry value.
     */
    getScaleArray(index, subIndex) {
        const entry = this.od.getSubEntry(index, subIndex);
        if (!entry) {
            if (typeof index === 'number')
                index = '0x' + index.toString(16);

            throw new EdsError(`entry ${index}[${subIndex}] does not exist`);
        }

        return entry.scaleFactor;
    }

    /**
     * Set the value of an object dictionary entry.
     *
     * @param {number | string} index - index or name of the entry.
     * @param {number | bigint | string | Date} value - value to set.
     */
    setValue(index, value) {
        const entry = this.od.getEntry(index);
        if (!entry) {
            if (typeof index === 'number')
                index = '0x' + index.toString(16);

            throw new EdsError(`entry ${index} does not exist`);
        }

        entry.value = value;
    }

    /**
     * Set the value of an object dictionary sub-entry.
     *
     * @param {number | string} index - index or name of the entry.
     * @param {number} subIndex - array sub-index to set;
     * @param {number | bigint | string | Date} value - value to set.
     */
    setValueArray(index, subIndex, value) {
        const entry = this.od.getSubEntry(index, subIndex);
        if (!entry) {
            if (typeof index === 'number')
                index = '0x' + index.toString(16);

            throw new EdsError(`entry ${index}[${subIndex}] does not exist`);
        }

        entry.value = value;
    }

    /**
     * Set the raw value of an object dictionary entry.
     *
     * @param {number | string} index - index or name of the entry.
     * @param {Buffer} raw - raw Buffer to set.
     */
    setRaw(index, raw) {
        const entry = this.od.getEntry(index);
        if (!entry) {
            if (typeof index === 'number')
                index = '0x' + index.toString(16);

            throw new EdsError(`entry ${index} does not exist`);
        }

        entry.raw = raw;
    }

    /**
     * Set the raw value of an object dictionary sub-entry.
     *
     * @param {number | string} index - index or name of the entry.
     * @param {number} subIndex - sub-object index.
     * @param {Buffer} raw - raw Buffer to set.
     */
    setRawArray(index, subIndex, raw) {
        const entry = this.od.getSubEntry(index, subIndex);
        if (!entry) {
            if (typeof index === 'number')
                index = '0x' + index.toString(16);

            throw new EdsError(`entry ${index}[${subIndex}] does not exist`);
        }

        entry.raw = raw;
    }

    /**
     * Set the scale factor of an object dictionary entry.
     *
     * @param {number | string} index - index or name of the entry.
     * @param {number} scaleFactor - value to set.
     * @since 6.0.0
     */
    setScale(index, scaleFactor) {
        const entry = this.od.getEntry(index);
        if (!entry) {
            if (typeof index === 'number')
                index = '0x' + index.toString(16);

            throw new EdsError(`entry ${index} does not exist`);
        }

        entry.scaleFactor = scaleFactor;
    }

    /**
     * Set the scale factor of an object dictionary sub-entry.
     *
     * @param {number | string} index - index or name of the entry.
     * @param {number} subIndex - array sub-index to set;
     * @param {number} scaleFactor - value to set.
     * @since 6.0.0
     */
    setScaleArray(index, subIndex, scaleFactor) {
        const entry = this.od.getSubEntry(index, subIndex);
        if (!entry) {
            if (typeof index === 'number')
                index = '0x' + index.toString(16);

            throw new EdsError(`entry ${index}[${subIndex}] does not exist`);
        }

        entry.scaleFactor = scaleFactor;
    }

    /**
     * Reset the Device.
     *
     * @param {boolean} [resetNode] - if true, then reset the complete
     * ObjectDictionary. If false, then reset only the communication profile
     * area.
     * @listens Nmt#reset
     * @private
     */
    _reset(resetNode = false) {
        this.od.reset({ communication: !resetNode });

        setImmediate(() => {
            try {
                // Stop all modules
                this.stop();

                // Use the id that LSS configured
                if (this._pendingId) {
                    this.id = this._pendingId.id;
                    this._pendingId = null;
                }

                if (this.id) {
                    // Re-start Nmt and transition to PRE_OPERATIONAL
                    this.start();
                }
                else if (this._lssEnabled) {
                    // The device has no id, so only LSS is available.
                    this.lss.start();
                }
            }
            catch (e) {
                this._emitError(e, this.constructor.name);
            }
        });
    }

    /**
     * Get the error register flags of an emergency error code.
     *
     * @param {number} code - emergency error code.
     * @returns {object} flags for ObjectDictionary#setErrorRegister. The
     * generic flag is always set.
     * @see CiA301 "Object 1001h: Error register" (§7.5.2.2)
     * @private
     */
    _faultFlags(code) {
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

        return flags;
    }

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
     * Send an emergency object, if the device produces them.
     *
     * A fault can start in a timer, where nothing catches an exception. So
     * if the send fails, for example because the device does not produce
     * emergency objects or the 'message' listener throws, the device emits
     * a warning and continues.
     *
     * @param {number} code - emergency error code.
     * @param {Buffer} [info] - error info.
     * @private
     */
    _sendEmcy(code, info) {
        try {
            if (this.emcy.started)
                this.emcy.write({ code, info });
        }
        catch (e) {
            const warning = new Error(
                `EMCY 0x${code.toString(16)} was not sent: ${e.message}`);

            warning.name = 'Warning';
            warning.code = 'ERR_EMCY_NOT_SENT';
            warning.module = this.constructor.name;
            warning.cause = e;
            this._emitWarning(warning);
        }
    }

    /**
     * Emit a warning.
     *
     * @param {Error} warning - warning to emit.
     * @fires Device#warning
     * @private
     */
    _emitWarning(warning) {
        /**
         * The device ignored or dropped something, and continues. A warning
         * is not a fault: it does not change the error register and it is
         * not sent as an emergency object.
         *
         * @event Device#warning
         * @type {Error}
         * @property {string} code - short name of the problem, for example
         * ERR_FRAME_LENGTH.
         * @property {string} module - class name of the source, for example
         * SdoServer.
         * @property {Error} [cause] - the error that the device caught.
         * @since 7.0.0
         */
        this.emit('warning', warning);
    }

    /**
     * Emit an error that the device caught where the application cannot.
     *
     * @param {Error} error - error to emit.
     * @param {string} module - class name of the source.
     * @fires Device#error
     * @private
     */
    _emitError(error, module) {
        if (error !== null && typeof error === 'object'
            && error.module === undefined)
            error.module = module;

        /**
         * An exception occurred in the handling of a received message or
         * in an NMT reset. If there is no listener for this event, then
         * the exception is thrown, as Node.js does for all error events.
         *
         * @event Device#error
         * @type {Error}
         * @property {string} module - class name of the source.
         * @since 7.0.0
         */
        this.emit('error', error);
    }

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
    _handleFault({ code, info, register = {} }, module = false) {
        const key = code + ':' + (info ? info.toString('hex') : '');
        if (this._faults.has(key))
            return;

        const flags = this._faultFlags(code);
        for (const [name, value] of Object.entries(register)) {
            if (value)
                flags[name] = true;
        }

        this._faults.set(key, { code, info, flags, module });
        this._updateErrorRegister();
        this._sendEmcy(code, info);

        /**
         * A fault started. The fault is from a module or from a call to
         * Device#raiseFault.
         *
         * @event Device#fault
         * @type {object}
         * @property {number} code - emergency error code.
         * @property {Buffer} [info] - error info.
         * @since 7.0.0
         */
        this.emit('fault', { code, info });

        if (code !== EmcyCode.HEARTBEAT)
            return;

        let behavior = 0;
        const obj1029 = this.od.getEntry(0x1029);
        if (obj1029 && obj1029.subNumber && obj1029.at(1))
            behavior = obj1029.at(1).value;

        switch (behavior) {
            case 0:
                if (this.state === NmtState.OPERATIONAL)
                    this.nmt.setState(NmtState.PRE_OPERATIONAL);
                break;
            case 2:
                if (this.state === NmtState.OPERATIONAL
                    || this.state === NmtState.PRE_OPERATIONAL)
                    this.nmt.setState(NmtState.STOPPED);
                break;
        }
    }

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
    _handleFaultCleared({ code, info }) {
        const key = code + ':' + (info ? info.toString('hex') : '');
        const fault = this._faults.get(key);
        if (!fault)
            return;

        this._faults.delete(key);
        this._updateErrorRegister(fault.flags);
        this._sendEmcy(EmcyType.ERROR_RESET);

        /**
         * A fault ended.
         *
         * @event Device#faultCleared
         * @type {object}
         * @property {number} code - emergency error code of the fault.
         * @property {Buffer} [info] - error info of the fault.
         * @since 7.0.0
         */
        this.emit('faultCleared', { code, info });
    }

    /**
     * Called on Nmt#changeState
     *
     * @param {NmtState} state - new nmt state.
     * @listens Nmt#changeState
     * @private
     */
    _changeState(state) {
        switch (state) {
            case NmtState.PRE_OPERATIONAL:
                // Start all...
                this.emcy.start();
                this.sdo.start();
                this.sdoServer.start();
                this.sync.start();
                this.time.start();

                // ... except Pdo
                this.pdo.stop();
                break;

            case NmtState.OPERATIONAL:
                // Start all
                this.emcy.start();
                this.sdo.start();
                this.sdoServer.start();
                this.sync.start();
                this.time.start();
                this.pdo.start();
                break;

            case NmtState.INITIALIZING:
            case NmtState.STOPPED:
                // Stop all except Nmt
                this.emcy.stop();
                this.sdo.stop();
                this.sdoServer.stop();
                this.sync.stop();
                this.time.stop();
                this.pdo.stop();
                break;
        }
    }
}

module.exports = exports = Device;
