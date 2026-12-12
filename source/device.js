/**
 * @file Implements a CANopen device
 * @author Wilkins White
 * @copyright 2024 Daxbot
 */

const EventEmitter = require('events');
const { Emcy, EmcyCode, EmcyType } = require('./protocol/emcy');
const { Lss, LssMode } = require('./protocol/lss');
const { Nmt, NmtState } = require('./protocol/nmt');
const { Pdo } = require('./protocol/pdo');
const { SdoClient } = require('./protocol/sdo_client');
const { SdoServer } = require('./protocol/sdo_server');
const { Sync } = require('./protocol/sync');
const { Time } = require('./protocol/time');
const { AccessType, EdsError, ObjectType } = require('canopen-eds');
const { ObjectDictionary } = require('./object_dictionary');
const { codedError } = require('./errors');

/** @import { CanFrame } from './protocol/protocol' */
/** @import { DataObject, DataValue, ErrorRegisterFlags } from './object_dictionary' */

/**
 * Return true if an SDO client can write a data object.
 *
 * @param {DataObject} obj - data object.
 * @returns {boolean} true if the access type permits a write.
 * @private
 */
function isWritable(obj) {
    return obj.accessType !== AccessType.READ_ONLY
        && obj.accessType !== AccessType.CONSTANT;
}

/**
 * Get the VAR objects of an entry of an object dictionary.
 *
 * @param {DataObject | undefined} entry - entry of the object dictionary.
 * @returns {Array<DataObject>} the entry if it is a VAR, or its sub-objects
 * in the sequence of the sub-index.
 * @private
 */
function variablesOf(entry) {
    if (entry === undefined)
        return [];

    if (!entry.subNumber)
        return (entry.objectType === ObjectType.VAR) ? [entry] : [];

    const variables = [];
    for (let subIndex = 0; subIndex <= 0xFF; ++subIndex) {
        const sub = entry.at(subIndex);
        if (sub !== undefined && sub.objectType === ObjectType.VAR)
            variables.push(sub);
    }

    return variables;
}

/**
 * The events of Device. Each property gives the arguments of the
 * listener of one event.
 *
 * @typedef {object} DeviceEvents
 * @property {Parameters<function(CanFrame): void>} message -
 * Device#message.
 * @property {Parameters<function(Error): void>} warning - Device#warning.
 * @property {Parameters<function(Error): void>} error - Device#error.
 * @property {Parameters<function({ code: number, info: (Buffer | undefined) }): void>} fault
 * - Device#fault.
 * @property {Parameters<function({ code: number, info: (Buffer | undefined) }): void>} faultCleared
 * - Device#faultCleared.
 */

/**
 * A CANopen device.
 *
 * This class represents a single addressable device (or node) on the bus.
 *
 * The device does not open a CAN interface. Give each received CAN frame
 * to receive(), and give a send function that writes a CAN frame to the
 * bus.
 *
 * @fires Device#message
 * @augments {EventEmitter<DeviceEvents>}
 */
class Device extends EventEmitter {
    /**
     * @param {object} [args] - arguments.
     * @param {ObjectDictionary} [args.od] - the object dictionary. Use
     * {@link ObjectDictionary.fromFile} to read an EDS or XDD file. The
     * default is a new ObjectDictionary, which has the mandatory entries.
     * @param {number} [args.nodeId] - node-ID [1-127]. The default is the
     * NodeID of the DeviceComissioning section, if the object dictionary
     * comes from a DCF file that has one.
     * @param {function(CanFrame): void} [args.send] - function that sends
     * a CAN frame to the bus. If it throws, then the service that sent the
     * frame fails with that error.
     * @param {boolean} [args.loopback] - enable loopback mode. The device
     * then receives each frame that it sends.
     * @param {boolean} [args.enableLss] - enable layer setting services.
     * The default is the LSS_Supported value of the object dictionary.
     */
    constructor(args = {}) {
        super();
        /** @private */
        this._stateListener = null;
        /** @private */
        this._resetListener = null;
        /** @private */
        this._lssEnabled = false;
        /** @private */
        this._pendingId = null;
        /** @private */
        this._faults = new Map();
        /** @private */
        this._send = null;
        /** @private */
        this._noTransport = false;

        if (args.eds !== undefined)
            throw new TypeError('args.eds was renamed to args.od in version 7');

        if (args.id !== undefined) {
            throw new TypeError(
                'args.id was renamed to args.nodeId in version 7');
        }

        if (typeof args.od === 'string') {
            throw new TypeError('args.od must be an ObjectDictionary '
                + '(use ObjectDictionary.fromFile to read a file)');
        }

        if (args.send !== undefined) {
            if (typeof args.send !== 'function')
                throw new TypeError('args.send must be a function');

            this._send = args.send;
        }

        /**
         * The object dictionary of the device.
         *
         * @type {ObjectDictionary}
         */
        this.od = args.od || new ObjectDictionary();

        /** @private */
        this._protocol = {
            emcy: new Emcy(this.od),
            lss: new Lss(this.od),
            nmt: new Nmt(this.od),
            pdo: new Pdo(this.od),
            sdoClient: new SdoClient(this.od),
            sdoServer: new SdoServer(this.od),
            sync: new Sync(this.od),
            time: new Time(this.od),
        };

        for (const obj of Object.values(this._protocol)) {
            obj.addListener('message', (m) => this._sendMessage(m));
            obj.addListener('fault',
                (fault) => this._handleFault(fault, true));
            obj.addListener('faultCleared',
                (fault) => this._handleFaultCleared(fault));
            obj.addListener('warning', (w) => this._emitWarning(w));
        }

        // A DCF file gives the node-ID in its DeviceComissioning section.
        let initialId = args.nodeId;
        if (initialId === undefined && this.od.deviceComissioning)
            initialId = this.od.deviceComissioning.nodeId;

        if (initialId !== undefined) {
            if (!Number.isInteger(initialId)
                || initialId < 1 || initialId > 0x7F)
                throw new RangeError('nodeId must be in range [1-127]');

            this.nodeId = initialId;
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
            this.lss.addListener('changeNodeId', (nodeId) => {
                // The node-ID 255 means "not configured" (CiA305)
                nodeId = (nodeId === 0xFF) ? undefined : nodeId;

                // A device that is in operation keeps its node-ID until
                // the NMT service reset communication.
                if (this.nmt.started)
                    this._pendingId = { nodeId };
                else
                    this.nodeId = nodeId;
            });

            this.lss.addListener('changeMode', (mode) => {
                // A device in the LSS init state that has a node-ID now
                // goes to the NMT state initialization when the LSS master
                // switches it to the waiting state (CiA305).
                if (mode !== LssMode.OPERATION || this.nmt.started)
                    return;

                setImmediate(() => {
                    if (!this.nodeId || this.nmt.started || !this.lss.started)
                        return;

                    try {
                        this.start();
                    }
                    catch (e) {
                        this._emitError(e, this.constructor.name);
                    }
                });
            });
        }
    }

    /**
     * The node-ID of the device [1-127], or undefined if the device has
     * no node-ID.
     *
     * @type {number | undefined}
     * @since 7.0.0
     */
    get nodeId() {
        return this._nodeId;
    }

    set nodeId(value) {
        /** @private */
        this._nodeId = value;
        this.od.nodeId = value;
        this.nmt.nodeId = value;
        this.lss.nodeId = value;
    }

    /**
     * Removed in version 7. Use nodeId.
     *
     * @type {number}
     * @private
     */
    get id() {
        throw new TypeError(
            'device.id was renamed to device.nodeId in version 7');
    }

    set id(value) {
        throw new TypeError(
            'device.id was renamed to device.nodeId in version 7');
    }

    /**
     * Removed in version 7. Use sdoClient.
     *
     * @type {SdoClient}
     * @private
     */
    get sdo() {
        throw new TypeError(
            'device.sdo was renamed to device.sdoClient in version 7');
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
        return this._protocol.emcy;
    }

    /**
     * The Lss module.
     *
     * @type {Lss}
     */
    get lss() {
        return this._protocol.lss;
    }

    /**
     * The Nmt module.
     *
     * @type {Nmt}
     */
    get nmt() {
        return this._protocol.nmt;
    }

    /**
     * The Pdo module.
     *
     * @type {Pdo}
     */
    get pdo() {
        return this._protocol.pdo;
    }

    /**
     * The Sdo (client) module.
     *
     * @type {SdoClient}
     * @since 7.0.0
     */
    get sdoClient() {
        return this._protocol.sdoClient;
    }

    /**
     * The Sdo (server) module.
     *
     * @type {SdoServer}
     */
    get sdoServer() {
        return this._protocol.sdoServer;
    }

    /**
     * The Sync module.
     *
     * @type {Sync}
     */
    get sync() {
        return this._protocol.sync;
    }

    /**
     * The Time module.
     *
     * @type {Time}
     */
    get time() {
        return this._protocol.time;
    }

    /**
     * Call with each incoming CAN message.
     *
     * @param {object} message - CAN frame.
     * @param {number} message.id - CAN message identifier.
     * @param {Buffer} message.data - CAN message data.
     * @param {boolean} [message.rtr] - true for a remote frame. The PDO
     * module (a request for a TPDO) and the NMT module (node guarding) use
     * remote frames.
     * @param {boolean} [message.ext] - true for an extended frame. The
     * device ignores extended frames.
     * @fires Device#error
     */
    receive(message) {
        // The modules use only frames with an 11-bit identifier.
        if (message.ext)
            return;

        // Only the PDO module (a request for a TPDO) and the NMT module
        // (node guarding) use remote frames. Reserve COB-ID 0x0 for NMT.
        let modules;
        if (message.rtr)
            modules = [this.pdo, this.nmt];
        else if (message.id === 0x0)
            modules = [this.nmt];
        else
            modules = Object.values(this._protocol);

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
     * Send a CAN frame of a module to the bus.
     *
     * @param {CanFrame} message - CAN frame.
     * @fires Device#message
     * @fires Device#warning
     * @private
     */
    _sendMessage(message) {
        if (this._send === null && this.listenerCount('message') === 0) {
            // Tell the application once that the frames go nowhere.
            if (!this._noTransport) {
                this._noTransport = true;

                const warning = new Error('a CAN frame was dropped because '
                    + 'the device has no send function');

                warning.name = 'Warning';
                warning.code = 'ERR_NO_TRANSPORT';
                warning.module = this.constructor.name;
                this._emitWarning(warning);
            }

            return;
        }

        if (this._send !== null)
            this._send(message);

        /**
         * The device sent a CAN frame. If the device has no send function,
         * then a listener for this event can send the frame to the bus.
         *
         * @event Device#message
         * @type {CanFrame}
         */
        this.emit('message', message);
    }

    /**
     * Start the device.
     *
     * The device sends the boot-up message and enters NMT state
     * pre-operational. A device that has no node-ID starts only the layer
     * setting services, so that an LSS master can configure the node-ID.
     * The device then starts NMT when the LSS master switches it back to
     * the waiting state.
     *
     * @throws {Error} with the code ERR_NO_NODE_ID if the device has no
     * node-ID and LSS is not enabled.
     * @see CiA305 "LSS Init State" (§3.3)
     * @since 6.0.0
     */
    start() {
        if (!this.nodeId) {
            if (!this._lssEnabled) {
                throw codedError('ERR_NO_NODE_ID',
                    'nodeId must be set, or LSS must be enabled');
            }

            // LSS init state: wait for an LSS master.
            this.lss.start();
            return;
        }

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

        for (const obj of Object.values(this._protocol))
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
     * @param {ErrorRegisterFlags} [options.register] - more error register
     * flags to set while the fault is active.
     * @throws {RangeError} if the code is not in the range [1-0xFFFF].
     * @throws {TypeError} if the info is not a Buffer of 5 bytes or less.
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
     * @param {number} args.nodeId - the node-ID of the remote node.
     * @param {ObjectDictionary} args.od - the object dictionary of the remote
     * node. Use {@link ObjectDictionary.fromFile} to read an EDS or XDD file.
     * @param {number} [args.dataStart] - start index for SDO entries.
     * @param {boolean} [args.skipEmcy] - Skip EMCY producer -> consumer.
     * @param {boolean} [args.skipNmt] - Skip NMT producer -> consumer.
     * @param {boolean} [args.skipPdo] - Skip PDO transmit -> receive.
     * @param {boolean} [args.skipSdo] - Skip SDO server -> client.
     * @throws {TypeError} if args.od is not an ObjectDictionary, or if
     * args.nodeId is necessary and not given.
     * @since 6.0.0
     */
    mapRemoteNode(args = {}) {
        if (args.id !== undefined) {
            throw new TypeError(
                'args.id was renamed to args.nodeId in version 7');
        }

        const remote = args.od;
        if (!(remote instanceof ObjectDictionary)) {
            throw new TypeError('args.od must be an ObjectDictionary '
                + '(use ObjectDictionary.fromFile to read a file)');
        }

        // The remote default values can have a $NODEID term.
        if (args.nodeId)
            remote.nodeId = args.nodeId;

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
                if (!args.nodeId)
                    throw new TypeError('nodeId required to map NMT');

                this.od.addHeartbeatConsumer(args.nodeId, ms * 2);
            }
        }

        if (!args.skipSdo) {
            for (const client of remote.getSdoServerParameters()) {

                const clientId = client.nodeId;
                if (clientId > 0 && clientId !== this.nodeId)
                    continue;

                if (!args.nodeId)
                    throw new TypeError('nodeId required to map SDO');

                const cobIdTx = client.cobIdRx; // client -> server
                const cobIdRx = client.cobIdTx; // server -> client

                this.od.addSdoClientParameter(args.nodeId, cobIdTx, cobIdRx);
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
     * Configure a remote node from its device configuration file (DCF).
     *
     * The function downloads each ParameterValue of the object dictionary
     * to the remote node with SDO. It writes only the VAR objects and the
     * sub-objects that have a ParameterValue and that an SDO client can
     * write. An object that has only a default value is not written. This
     * device must have an SDO client parameter for the remote node, for
     * example from {@link Device#mapRemoteNode}.
     *
     * The PDOs are written first. For each PDO that has a ParameterValue,
     * the function writes the COB-ID with bit 31 set, then the other
     * communication parameters, then 0 to the number of mapped objects,
     * then the mapping, then the number of mapped objects, and then the
     * COB-ID. All other objects follow, from the lowest index to the
     * highest.
     *
     * @param {object} args - method arguments.
     * @param {number} args.nodeId - the node-ID of the remote node.
     * @param {ObjectDictionary} args.od - the object dictionary of the remote
     * node. Use {@link ObjectDictionary.fromFile} to read a DCF file.
     * @param {number} [args.timeout] - time in ms before an SDO download is
     * aborted. The default is the time-out of {@link SdoClient#download}.
     * @param {AbortSignal} [args.signal] - signal that aborts the SDO
     * download in progress and stops the configuration.
     * @returns {Promise<void>} resolves when all downloads are complete.
     * The promise is rejected with the SdoError of the first download that
     * fails. The error has the index and the sub-index of the object.
     * @throws {TypeError} if args.od is not an ObjectDictionary.
     * @throws {RangeError} if args.nodeId is not in the range [1-127].
     * @see CiA306 "Parameter value in standard description" (§5.3.1)
     * @see CiA DSP 302 v3.2.1 "Concise configuration storage" (§6.2)
     * @since 7.0.0
     */
    async configureRemoteNode(args = {}) {
        const remote = args.od;
        if (!(remote instanceof ObjectDictionary)) {
            throw new TypeError('args.od must be an ObjectDictionary '
                + '(use ObjectDictionary.fromFile to read a file)');
        }

        const nodeId = args.nodeId;
        if (!Number.isInteger(nodeId) || nodeId < 1 || nodeId > 0x7F)
            throw new RangeError('nodeId must be in range [1-127]');

        // The remote values can have a $NODEID term.
        remote.nodeId = nodeId;

        const download = (obj, data) => this.sdoClient.download({
            nodeId,
            index: obj.index,
            subIndex: obj.subIndex,
            data,
            dataType: obj.dataType,
            timeout: args.timeout,
            signal: args.signal,
        });

        const configured = (obj) => {
            return obj.parameterValue !== undefined && isWritable(obj);
        };

        // The value that the file gives to an object.
        const valueOf = (obj) => {
            return (obj.parameterValue !== undefined)
                ? obj.parameterValue : obj.value;
        };

        // A PDO is a communication object and the mapping object that is
        // 0x200 above it.
        const isPdo = (index) => index >= 0x1400 && index <= 0x1BFF;
        const pdoIndexes = new Set();
        for (const index of remote.keys()) {
            if (isPdo(index))
                pdoIndexes.add(index & ~0x200);
        }

        for (const index of [...pdoIndexes].sort((a, b) => a - b)) {
            const communication = variablesOf(remote.getEntry(index));
            const mapping = variablesOf(remote.getEntry(index + 0x200));
            if (!communication.some(configured) && !mapping.some(configured))
                continue;

            // Delete the PDO while its parameters change. If the file
            // gives no value to the COB-ID, the COB-ID is not written.
            let cobId = communication.find((obj) => obj.subIndex === 1);
            if (cobId !== undefined && (!isWritable(cobId)
                || (cobId.parameterValue === undefined
                    && cobId.defaultValue === undefined)))
                cobId = undefined;

            if (cobId !== undefined)
                await download(cobId, (valueOf(cobId) | 0x80000000) >>> 0);

            for (const obj of communication) {
                if (obj.subIndex >= 2 && configured(obj))
                    await download(obj, obj.parameterValue);
            }

            if (mapping.some(configured)) {
                // Deactivate the mapping while its entries change.
                let count = mapping.find((obj) => obj.subIndex === 0);
                if (count !== undefined && !isWritable(count))
                    count = undefined;

                if (count !== undefined)
                    await download(count, 0);

                for (const obj of mapping) {
                    if (obj.subIndex >= 1 && configured(obj))
                        await download(obj, obj.parameterValue);
                }

                if (count !== undefined && valueOf(count) !== 0)
                    await download(count, valueOf(count));
            }

            // Create the PDO again, if the file makes it valid.
            if (cobId !== undefined && !(valueOf(cobId) & 0x80000000))
                await download(cobId, valueOf(cobId));
        }

        for (const entry of remote.values()) {
            if (isPdo(entry.index))
                continue;

            for (const obj of variablesOf(entry)) {
                if (configured(obj))
                    await download(obj, obj.parameterValue);
            }
        }
    }

    /**
     * Get the value of a data object.
     *
     * @param {number} index - index of the data object.
     * @param {number} [subIndex] - sub-index of the data object. Use 0, the
     * default, for an entry that has no sub-entries.
     * @returns {DataValue} the value.
     * @throws {EdsError} if the data object does not exist.
     * @see ObjectDictionary#getValue
     */
    getValue(index, subIndex = 0) {
        return this.od.getValue(index, subIndex);
    }

    /**
     * Set the value of a data object.
     *
     * @param {number} index - index of the data object.
     * @param {number} subIndex - sub-index of the data object. Use 0 for an
     * entry that has no sub-entries.
     * @param {DataValue} value - value to set.
     * @throws {EdsError} if the data object does not exist.
     * @see ObjectDictionary#setValue
     */
    setValue(index, subIndex, value) {
        this.od.setValue(index, subIndex, value);
    }

    /**
     * Get the raw data of a data object.
     *
     * @param {number} index - index of the data object.
     * @param {number} [subIndex] - sub-index of the data object. Use 0, the
     * default, for an entry that has no sub-entries.
     * @returns {Buffer} the raw data.
     * @throws {EdsError} if the data object does not exist.
     * @see ObjectDictionary#getRaw
     */
    getRaw(index, subIndex = 0) {
        return this.od.getRaw(index, subIndex);
    }

    /**
     * Set the raw data of a data object.
     *
     * @param {number} index - index of the data object.
     * @param {number} subIndex - sub-index of the data object. Use 0 for an
     * entry that has no sub-entries.
     * @param {Buffer} raw - raw data to set.
     * @throws {EdsError} if the data object does not exist.
     * @see ObjectDictionary#setRaw
     */
    setRaw(index, subIndex, raw) {
        this.od.setRaw(index, subIndex, raw);
    }

    /**
     * Get the scale factor of a data object.
     *
     * @param {number} index - index of the data object.
     * @param {number} [subIndex] - sub-index of the data object. Use 0, the
     * default, for an entry that has no sub-entries.
     * @returns {number | undefined} the scale factor.
     * @throws {EdsError} if the data object does not exist.
     * @see ObjectDictionary#getScale
     */
    getScale(index, subIndex = 0) {
        return this.od.getScale(index, subIndex);
    }

    /**
     * Set the scale factor of a data object.
     *
     * @param {number} index - index of the data object.
     * @param {number} subIndex - sub-index of the data object. Use 0 for an
     * entry that has no sub-entries.
     * @param {number} scaleFactor - scale factor to set.
     * @throws {EdsError} if the data object does not exist.
     * @see ObjectDictionary#setScale
     * @since 6.0.0
     */
    setScale(index, subIndex, scaleFactor) {
        this.od.setScale(index, subIndex, scaleFactor);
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

                // Use the node-ID that LSS configured
                if (this._pendingId) {
                    this.nodeId = this._pendingId.nodeId;
                    this._pendingId = null;
                }

                // Re-start Nmt and transition to PRE_OPERATIONAL. A
                // device that has no node-ID starts only LSS.
                if (this.nodeId || this._lssEnabled)
                    this.start();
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
     * @returns {ErrorRegisterFlags} flags for
     * ObjectDictionary#setErrorRegister. The generic flag is always set.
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
     * @param {ErrorRegisterFlags} [ended] - flags of a fault that ended.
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
                this.emcy.write(code, { info });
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
     * @param {ErrorRegisterFlags} [fault.register] - more error register
     * flags.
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
                this.sdoClient.start();
                this.sdoServer.start();
                this.sync.start();
                this.time.start();

                // ... except Pdo
                this.pdo.stop();
                break;

            case NmtState.OPERATIONAL:
                // Start all
                this.emcy.start();
                this.sdoClient.start();
                this.sdoServer.start();
                this.sync.start();
                this.time.start();
                this.pdo.start();
                break;

            case NmtState.INITIALIZING:
            case NmtState.STOPPED:
                // Stop all except Nmt
                this.emcy.stop();
                this.sdoClient.stop();
                this.sdoServer.stop();
                this.sync.stop();
                this.time.stop();
                this.pdo.stop();
                break;
        }
    }
}

module.exports = Device;
