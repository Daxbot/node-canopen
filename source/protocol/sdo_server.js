/**
 * @file Implements the CANopen Service Data Object (SDO) protocol server.
 * @author Wilkins White
 * @copyright 2024 Daxbot
 */

const { Protocol } = require('./protocol');
const { AccessType, dataTypeSize } = require('canopen-eds');
const { ObjectDictionary } = require('../object_dictionary');
const {
    SdoCode, SdoError, SdoTransfer, ClientCommand, ServerCommand,
} = require('./sdo');
const calculateCrc = require('../functions/crc');
const rawToType = require('../functions/raw_to_type');

/** @import { CanFrame } from './protocol' */
/** @import { DataObject } from '../object_dictionary' */

/**
 * The events of SdoServer. Each property gives the arguments of the
 * listener of one event.
 *
 * @typedef {object} SdoServerEvents
 * @property {Parameters<function(): void>} start - Protocol#start.
 * @property {Parameters<function(): void>} stop - Protocol#stop.
 * @property {Parameters<function(CanFrame): void>} message -
 * Protocol#message.
 * @property {Parameters<function({ code: number, info: (Buffer | undefined) }): void>} fault
 * - Protocol#fault.
 * @property {Parameters<function({ code: number, info: (Buffer | undefined) }): void>} faultCleared
 * - Protocol#faultCleared.
 * @property {Parameters<function(Error): void>} warning - Protocol#warning.
 * @property {Parameters<function({ subIndex: number }): void>} storeParameters
 * - SdoServer#storeParameters.
 * @property {Parameters<function({ subIndex: number }): void>} restoreDefaultParameters
 * - SdoServer#restoreDefaultParameters.
 */

/**
 * CANopen SDO protocol handler (Server).
 *
 * The service data object (SDO) protocol uses a client-server structure where
 * a client can initiate the transfer of data from the server's object
 * dictionary. An SDO is transfered as a sequence of segments with basic
 * error checking.
 *
 * @see CiA301 'Service data object (SDO)' (§7.2.4)
 * @augments {Protocol<SdoServerEvents>}
 * @implements {Protocol<SdoServerEvents>}
 */
class SdoServer extends Protocol {
    /**
     * @param {ObjectDictionary} od - ObjectDictionary object.
     */
    constructor(od) {
        super(od);
        this.transfers = {};
        /** @private */
        this._blockSize = 127;
        /** @private */
        this._blockInterval = null;
    }

    /**
     * Number of segments per block when serving block transfers.
     *
     * @type {number}
     */
    get blockSize() {
        return this._blockSize;
    }

    /**
     * Time delay between each segment during a block transfer in ms, or
     * null for the default of 1 ms.
     *
     * @type {number | null}
     * @since 6.2.0
     */
    get blockInterval() {
        return this._blockInterval;
    }

    /**
     * Set the number of segments per block when serving block transfers.
     *
     * @param {number} value - block size [1-127].
     * @throws {RangeError} if the value is not in the range.
     * @since 6.0.0
     */
    setBlockSize(value) {
        if (value < 1 || value > 127)
            throw new RangeError('blockSize must be in range [1-127]');

        this._blockSize = value;
    }

    /**
     * Set the time delay between each segment during a block transfer.
     *
     * @param {number} value - block interval in milliseconds. The value 0
     * sends the segments with no delay.
     * @throws {RangeError} if the value is less than 0.
     * @since 6.2.0
     */
    setBlockInterval(value) {
        if(value < 0)
            throw new RangeError('blockInterval must be positive or zero');

        this._blockInterval = value;
    }

    /**
     * Start the module.
     *
     * @override
     */
    start() {
        if(!this.started) {
            this.transfers = {};
            for (const client of this.od.getSdoServerParameters())
                this._addClient(client);

            this.addOdCallback('newSdoServerParameter',
                (client) => this._addClient(client));

            this.addOdCallback('removeSdoServerParameter',
                (client) => this._removeClient(client));

            super.start();
        }
    }

    /**
     * Stop the module.
     *
     * @override
     */
    stop() {
        if(this.started) {
            this.removeOdCallback('newSdoServerParameter');
            this.removeOdCallback('removeSdoServerParameter');

            for (const client of this.od.getSdoServerParameters())
                this._removeClient(client);

            super.stop();
        }
    }

    /**
     * Call when a new CAN message is received.
     *
     * @param {CanFrame} message - CAN frame.
     * @override
     */
    receive({ id, data }) {
        // Handle transfers as a server (local object dictionary)
        const client = this.transfers[id];
        if (client === undefined)
            return;

        // An SDO message always has 8 bytes.
        if (data.length !== 8) {
            this.reportWarning('ERR_FRAME_LENGTH',
                `SDO 0x${id.toString(16)} has ${data.length} bytes, not 8`);
            return;
        }

        if (client.blockTransfer) {
            // Block download, sub-block in progress
            this._blockDownloadSegment(client, data);
            return;
        }

        switch (data[0] >> 5) {
            case ClientCommand.DOWNLOAD_SEGMENT:
                this._downloadSegment(client, data);
                break;
            case ClientCommand.DOWNLOAD_INITIATE:
                this._downloadInitiate(client, data);
                break;
            case ClientCommand.UPLOAD_INITIATE:
                this._uploadInitiate(client, data);
                break;
            case ClientCommand.UPLOAD_SEGMENT:
                this._uploadSegment(client, data);
                break;
            case ClientCommand.ABORT:
                this._reportAbort(client, data.readUInt32LE(4), 'client');
                client.reject();
                break;
            case ClientCommand.BLOCK_UPLOAD:
                switch (data[0] & 0x3) {
                    case 0:
                        // Initiate upload
                        this._blockUploadInitiate(client, data);
                        break;
                    case 1:
                        // End upload
                        this._blockUploadEnd(client);
                        break;
                    case 2:
                        // Confirm block
                        this._blockUploadConfirm(client, data);
                        break;
                    case 3:
                        // Start upload
                        this._blockUploadProcess(client);
                        break;
                }
                break;
            case ClientCommand.BLOCK_DOWNLOAD:
                if (data[0] & 0x1)
                    this._blockDownloadEnd(client, data);
                else
                    this._blockDownloadInitiate(client, data);
                break;
            default:
                this._abortTransfer(client, SdoCode.BAD_COMMAND);
                break;
        }
    }

    /**
     * Add an SDO client.
     *
     * @param {object} args - SDO client parameters.
     * @param {number} args.cobIdTx - COB-ID server -> client.
     * @param {number} args.cobIdRx - COB-ID client -> server.
     * @private
     */
    _addClient({ cobIdTx, cobIdRx }) {
        this.transfers[cobIdRx] = new SdoTransfer({ cobId: cobIdTx });
    }

    /**
     * Remove an SDO client.
     *
     * @param {object} args - SDO client parameters.
     * @param {number} args.cobIdRx - COB-ID client -> server.
     * @private
     */
    _removeClient({ cobIdRx }) {
        const transfer = this.transfers[cobIdRx];
        if(transfer) {
            if (transfer.active)
                this._abortTransfer(transfer, SdoCode.DEVICE_STATE);

            delete this.transfers[cobIdRx];
        }
    }

    /**
     * Find the entry that a transfer addresses. If there is no such entry,
     * then abort the transfer.
     *
     * @param {SdoTransfer} client - SDO context.
     * @returns {DataObject | null} the entry, or null after an abort.
     * @fires Protocol#message
     * @since 7.0.0
     * @private
     */
    _findEntry(client) {
        let entry = this.od.getEntry(client.index);
        if (entry === undefined) {
            this._abortTransfer(client, SdoCode.OBJECT_UNDEFINED);
            return null;
        }

        if (entry.subNumber > 0) {
            entry = entry.at(client.subIndex);
            if (entry === undefined) {
                this._abortTransfer(client, SdoCode.BAD_SUB_INDEX);
                return null;
            }
        }
        else if (client.subIndex !== 0) {
            // A VAR has only sub-index 0
            this._abortTransfer(client, SdoCode.BAD_SUB_INDEX);
            return null;
        }

        return entry;
    }

    /**
     * Find the entry that a download addresses. If the entry does not exist
     * or the client cannot write it, then abort the transfer.
     *
     * @param {SdoTransfer} client - SDO context.
     * @returns {DataObject | null} the entry, or null after an abort.
     * @fires Protocol#message
     * @since 7.0.0
     * @private
     */
    _findWriteEntry(client) {
        const entry = this._findEntry(client);
        if (entry === null)
            return null;

        if (entry.accessType === AccessType.CONSTANT
            || entry.accessType === AccessType.READ_ONLY) {
            this._abortTransfer(client, SdoCode.READ_ONLY);
            return null;
        }

        // A client can only clear the pre-defined error field.
        if (client.index === 0x1003 && client.subIndex !== 0) {
            this._abortTransfer(client, SdoCode.READ_ONLY);
            return null;
        }

        return entry;
    }

    /**
     * Read the data that an upload addresses. If the entry does not exist
     * or the client cannot read it, then abort the transfer.
     *
     * @param {SdoTransfer} client - SDO context.
     * @returns {Buffer | null} the data, or null after an abort.
     * @fires Protocol#message
     * @since 7.0.0
     * @private
     */
    _readEntry(client) {
        const entry = this._findEntry(client);
        if (entry === null)
            return null;

        if (client.index === 0x1003) {
            // Sub-index 0 of the pre-defined error field is the number
            // of errors. A sub-index after the last error has no data.
            const count = this.od.getErrorHistory().length;
            if (client.subIndex === 0)
                return Buffer.from([count]);

            if (client.subIndex > count) {
                this._abortTransfer(client, SdoCode.NO_DATA);
                return null;
            }
        }

        if (entry.accessType === AccessType.WRITE_ONLY) {
            this._abortTransfer(client, SdoCode.WRITE_ONLY);
            return null;
        }

        if (!Buffer.isBuffer(entry.raw)) {
            // For example a DOMAIN that was never written
            this._abortTransfer(client, SdoCode.NO_DATA);
            return null;
        }

        return entry.raw;
    }

    /**
     * Write downloaded data to an entry. If the data does not fit the entry,
     * then abort the transfer.
     *
     * @param {SdoTransfer} client - SDO context.
     * @param {Buffer} raw - downloaded data.
     * @returns {boolean} true if the data was written.
     * @fires Protocol#message
     * @since 7.0.0
     * @private
     */
    _writeEntry(client, raw) {
        const entry = this._findWriteEntry(client);
        if (entry === null)
            return false;

        // The length must match a data type of fixed length.
        const size = dataTypeSize(entry.dataType);
        if (size !== null) {
            if (raw.length > size) {
                this._abortTransfer(client, SdoCode.DATA_LONG);
                return false;
            }

            if (raw.length < size) {
                this._abortTransfer(client, SdoCode.DATA_SHORT);
                return false;
            }
        }

        const value = rawToType(raw, entry.dataType);
        if (entry.highLimit !== undefined && value > entry.highLimit) {
            this._abortTransfer(client, SdoCode.VALUE_HIGH);
            return false;
        }

        if (entry.lowLimit !== undefined && value < entry.lowLimit) {
            this._abortTransfer(client, SdoCode.VALUE_LOW);
            return false;
        }

        if (client.index === 0x1003) {
            // A write of 0 to sub-index 0 clears the pre-defined error
            // field. No other value is permitted.
            if (value !== 0) {
                this._abortTransfer(client, SdoCode.BAD_VALUE);
                return false;
            }

            this.od.clearErrorHistory();
            return true;
        }

        if ((client.index === 0x1010 || client.index === 0x1011)
            && client.subIndex !== 0)
            return this._writeStorage(client, raw);

        entry.raw = Buffer.from(raw);
        return true;
    }

    /**
     * Do a download to object 0x1010 (store parameters) or object 0x1011
     * (restore default parameters). The application owns the storage, so
     * the SDO server reports the command as an event. The object keeps its
     * value, which tells a client what the device can do.
     *
     * @param {SdoTransfer} client - SDO context.
     * @param {Buffer} raw - downloaded data.
     * @returns {boolean} true if the application did the command.
     * @fires SdoServer#storeParameters
     * @fires SdoServer#restoreDefaultParameters
     * @fires Protocol#message
     * @fires Protocol#warning
     * @see CiA301 "Object 1010h: Store parameters" (§7.5.2.13)
     * @see CiA301 "Object 1011h: Restore default parameters" (§7.5.2.14)
     * @since 7.0.0
     * @private
     */
    _writeStorage(client, raw) {
        const store = client.index === 0x1010;
        const eventName = store ? 'storeParameters' : 'restoreDefaultParameters';

        // With no listener, the device cannot do the command.
        if (this.listenerCount(eventName) === 0) {
            this._abortTransfer(client, SdoCode.READ_ONLY);
            return false;
        }

        if (!raw.equals(Buffer.from(store ? 'save' : 'load'))) {
            this._abortTransfer(client, SdoCode.DATA_TRANSFER);
            return false;
        }

        const subIndex = client.subIndex;
        try {
            if (store) {
                /**
                 * An SDO client wrote the signature "save" to object
                 * 0x1010. The application stores the parameters of the
                 * group in memory that keeps its content without power.
                 * The SDO server sends the response when the listener
                 * returns. A listener that throws makes the download
                 * fail. If the event has no listener, the SDO server
                 * rejects the download.
                 *
                 * @event SdoServer#storeParameters
                 * @type {object}
                 * @property {number} subIndex - group of parameters: 1
                 * for all parameters, 2 for the communication parameters
                 * (0x1000 to 0x1FFF), 3 for the application parameters
                 * (0x6000 to 0x9FFF). The groups 4 and higher are
                 * manufacturer-specific.
                 * @see CiA301 "Object 1010h: Store parameters" (§7.5.2.13)
                 * @since 7.0.0
                 */
                this.emit('storeParameters', { subIndex });
                this.od._storeParameters(subIndex);
            }
            else {
                /**
                 * An SDO client wrote the signature "load" to object
                 * 0x1011. The application removes the stored parameters
                 * of the group. The default values become valid after
                 * the next reset or power cycle. The SDO server sends
                 * the response when the listener returns. A listener
                 * that throws makes the download fail. If the event has
                 * no listener, the SDO server rejects the download.
                 *
                 * @event SdoServer#restoreDefaultParameters
                 * @type {object}
                 * @property {number} subIndex - group of parameters: 1
                 * for all parameters, 2 for the communication parameters
                 * (0x1000 to 0x1FFF), 3 for the application parameters
                 * (0x6000 to 0x9FFF). The groups 4 and higher are
                 * manufacturer-specific.
                 * @see CiA301 "Object 1011h: Restore default parameters"
                 * (§7.5.2.14)
                 * @since 7.0.0
                 */
                this.emit('restoreDefaultParameters', { subIndex });
                this.od._restoreDefaultParameters(subIndex);
            }
        }
        catch (e) {
            this._abortTransfer(client, SdoCode.HARDWARE_ERROR);
            this.reportWarning('ERR_SDO_STORAGE',
                `the ${eventName} listener failed`, e);
            return false;
        }

        return true;
    }

    /**
     * Handle ClientCommand.DOWNLOAD_INITIATE.
     *
     * @param {SdoTransfer} client - SDO context.
     * @param {Buffer} data - message data.
     * @fires Protocol#message
     * @see CiA301 "Protocol SDO download initiate" (§7.2.4.3.3)
     * @private
     */
    _downloadInitiate(client, data) {
        client.reset();
        client.index = data.readUInt16LE(1);
        client.subIndex = data.readUInt8(3);

        const entry = this._findWriteEntry(client);
        if (entry === null)
            return;

        const sizeIndicated = !!(data[0] & 0x01);
        if (data[0] & 0x02) {
            // Expedited transfer
            let count = 4;
            if (sizeIndicated) {
                count = 4 - ((data[0] >> 2) & 3);
            }
            else {
                // The size is not indicated, so use the size of the type.
                const size = dataTypeSize(entry.dataType);
                if (size !== null && size < 4)
                    count = size;
            }

            if (!this._writeEntry(client, data.subarray(4, 4 + count)))
                return;
        }
        else {
            // Segmented transfer
            client.data = Buffer.alloc(0);
            client.sizeIndicated = sizeIndicated;
            client.size = sizeIndicated ? data.readUInt32LE(4) : 0;
            client.toggle = 0;
            client.start();
        }

        const sendBuffer = Buffer.alloc(8);
        sendBuffer.writeUInt8(ServerCommand.DOWNLOAD_INITIATE << 5);
        sendBuffer.writeUInt16LE(client.index, 1);
        sendBuffer.writeUInt8(client.subIndex, 3);

        this.send(client.cobId, sendBuffer);
    }

    /**
     * Handle ClientCommand.UPLOAD_INITIATE.
     *
     * @param {SdoTransfer} client - SDO context.
     * @param {Buffer} data - message data.
     * @fires Protocol#message
     * @see CiA301 "Protocol SDO upload initiate" (§7.2.4.3.5)
     * @private
     */
    _uploadInitiate(client, data) {
        client.reset();
        client.index = data.readUInt16LE(1);
        client.subIndex = data.readUInt8(3);

        const raw = this._readEntry(client);
        if (raw === null)
            return;

        const sendBuffer = Buffer.alloc(8);
        sendBuffer.writeUInt16LE(client.index, 1);
        sendBuffer.writeUInt8(client.subIndex, 3);

        if (raw.length >= 1 && raw.length <= 4) {
            // Expedited transfer
            const header = (ServerCommand.UPLOAD_INITIATE << 5)
                | ((4 - raw.length) << 2)   // Number of empty bytes
                | (1 << 1)                  // Expedited transfer
                | (1 << 0);                 // Data size indicated

            sendBuffer.writeUInt8(header, 0);
            raw.copy(sendBuffer, 4);
        }
        else {
            // Segmented transfer. Data with a length of 0 cannot use the
            // expedited transfer.
            client.data = Buffer.from(raw);
            client.size = 0;
            client.toggle = 0;
            client.start();

            const header = (ServerCommand.UPLOAD_INITIATE << 5)
                | (1 << 0);                 // Data size indicated

            sendBuffer.writeUInt8(header, 0);
            sendBuffer.writeUInt32LE(client.data.length, 4);
        }

        this.send(client.cobId, sendBuffer);
    }

    /**
     * Handle ClientCommand.UPLOAD_SEGMENT.
     *
     * @param {SdoTransfer} client - SDO context.
     * @param {Buffer} data - message data.
     * @fires Protocol#message
     * @see CiA301 "Protocol SDO upload segment" (§7.2.4.3.6)
     * @private
     */
    _uploadSegment(client, data) {
        if (!client.active) {
            // No upload was initiated
            this._abortTransfer(client, SdoCode.BAD_COMMAND);
            return;
        }

        if ((data[0] & 0x10) !== (client.toggle << 4)) {
            this._abortTransfer(client, SdoCode.TOGGLE_BIT);
            return;
        }

        const sendBuffer = Buffer.alloc(8);
        const count = Math.min(7, (client.data.length - client.size));
        client.data.copy(
            sendBuffer, 1, client.size, client.size + count);

        client.size += count;

        let header = (ServerCommand.UPLOAD_SEGMENT << 5)
            | (client.toggle << 4)
            | ((7 - count) << 1);

        if (client.size === client.data.length) {
            // Last segment
            header |= 1;
            client.resolve();
        }
        else {
            client.toggle ^= 1;
            client.refresh();
        }

        sendBuffer.writeUInt8(header, 0);

        this.send(client.cobId, sendBuffer);
    }

    /**
     * Handle ClientCommand.DOWNLOAD_SEGMENT.
     *
     * @param {SdoTransfer} client - SDO context.
     * @param {Buffer} data - message data.
     * @fires Protocol#message
     * @see CiA301 "Protocol SDO download segment" (§7.2.4.3.4)
     * @private
     */
    _downloadSegment(client, data) {
        if (!client.active) {
            // No download was initiated
            this._abortTransfer(client, SdoCode.BAD_COMMAND);
            return;
        }

        if ((data[0] & 0x10) !== (client.toggle << 4)) {
            this._abortTransfer(client, SdoCode.TOGGLE_BIT);
            return;
        }

        const count = (7 - ((data[0] >> 1) & 0x7));
        const payload = data.subarray(1, count + 1);

        client.data = Buffer.concat([client.data, payload]);

        if (client.sizeIndicated && client.data.length > client.size) {
            this._abortTransfer(client, SdoCode.DATA_LONG);
            return;
        }

        const toggle = client.toggle;
        if (data[0] & 1) {
            // Last segment
            if (client.sizeIndicated && client.data.length < client.size) {
                this._abortTransfer(client, SdoCode.DATA_SHORT);
                return;
            }

            if (!this._writeEntry(client, client.data))
                return;

            client.resolve();
        }
        else {
            client.toggle ^= 1;
            client.refresh();
        }

        const sendBuffer = Buffer.alloc(8);
        const header = (ServerCommand.DOWNLOAD_SEGMENT << 5) | (toggle << 4);

        sendBuffer.writeUInt8(header);

        this.send(client.cobId, sendBuffer);
    }

    /**
     * Upload a data block.
     *
     * Sub-blocks are scheduled on the event loop to avoid blocking during
     * large transfers.
     *
     * @param {SdoTransfer} client - SDO context.
     * @fires Protocol#message
     * @see CiA301 "Protocol SDO block upload sub-block" (§7.2.4.3.14)
     * @private
     */
    _blockUploadProcess(client) {
        if (!client.active || !client.blockUpload) {
            // Transfer was interrupted
            return;
        }

        client.cancelBlock();

        const sendBuffer = Buffer.alloc(8);
        const offset = client.blockOffset + (7 * client.blockSequence);

        sendBuffer[0] = ++client.blockSequence;
        if ((offset + 7) >= client.data.length) {
            sendBuffer[0] |= 0x80; // Last segment
            client.blockFinished = true;
        }

        client.data.copy(sendBuffer, 1, offset, offset + 7);
        client.refresh();

        // Schedule next call
        if (!client.blockFinished && client.blockSequence < client.blockSize) {
            if(this._blockInterval === 0) {
                // Fire segments as fast as possible
                client.blockImmediate = setImmediate(
                    () => this._blockUploadProcess(client));
            }
            else {
                // If blockInterval is undefined, then default to 1 ms
                client.blockTimer = setTimeout(
                    () => this._blockUploadProcess(client),
                    this._blockInterval || 1);
            }
        }

        this.send(client.cobId, sendBuffer);
    }

    /**
     * Handle ClientCommand.BLOCK_UPLOAD (initiate).
     *
     * @param {SdoTransfer} client - SDO context.
     * @param {Buffer} data - message data.
     * @fires Protocol#message
     * @see CiA301 "Protocol SDO block upload initiate" (§7.2.4.3.13)
     * @private
     */
    _blockUploadInitiate(client, data) {
        client.reset();
        client.index = data.readUInt16LE(1);
        client.subIndex = data.readUInt8(3);

        // Byte 4 is the block size. Byte 5 is the protocol switch
        // threshold, which this server does not use.
        const blockSize = data.readUInt8(4);
        if (blockSize < 1 || blockSize > 127) {
            this._abortTransfer(client, SdoCode.BAD_BLOCK_SIZE);
            return;
        }

        const raw = this._readEntry(client);
        if (raw === null)
            return;

        client.data = Buffer.from(raw);
        client.size = 0;
        client.blockUpload = true;
        client.blockSize = blockSize;
        client.blockCrc = !!(data[0] & (1 << 2));
        client.blockOffset = 0;
        client.blockSequence = 0;
        client.blockFinished = false;
        client.start();

        // Confirm transfer
        const header = (ServerCommand.BLOCK_UPLOAD << 5)
            | (1 << 2)      // CRC supported
            | (1 << 1);     // Data size indicated

        const sendBuffer = Buffer.alloc(8);
        sendBuffer.writeUInt8(header);
        sendBuffer.writeUInt16LE(client.index, 1);
        sendBuffer.writeUInt8(client.subIndex, 3);
        sendBuffer.writeUInt32LE(client.data.length, 4);

        this.send(client.cobId, sendBuffer);
    }

    /**
     * Handle ClientCommand.BLOCK_UPLOAD (confirm block).
     *
     * @param {SdoTransfer} client - SDO context.
     * @param {Buffer} data - message data.
     * @fires Protocol#message
     * @see CiA301 "Protocol SDO block upload sub-block" (§7.2.4.3.14)
     * @private
     */
    _blockUploadConfirm(client, data) {
        if (!client.active || !client.blockUpload) {
            this._abortTransfer(client, SdoCode.BAD_COMMAND);
            return;
        }

        client.cancelBlock();

        // The client received the segments up to ackseq. The next block
        // starts with the segment that follows.
        const ackseq = data[1];
        if (ackseq > client.blockSequence) {
            this._abortTransfer(client, SdoCode.BAD_BLOCK_SEQUENCE);
            return;
        }

        const complete = (client.blockFinished
            && ackseq === client.blockSequence);

        client.blockOffset += (7 * ackseq);
        client.blockSequence = 0;

        if (complete) {
            // End block upload
            const sendBuffer = Buffer.alloc(8);

            // Number of bytes in the last segment that are not data
            const emptyBytes = (client.data.length === 0)
                ? 7 : (7 - (client.data.length % 7)) % 7;

            const header = (ServerCommand.BLOCK_UPLOAD << 5)
                | (emptyBytes << 2)
                | (1 << 0); // End block upload

            sendBuffer.writeUInt8(header);

            // Write CRC (if supported)
            if (client.blockCrc) {
                const crcValue = calculateCrc(client.data);
                sendBuffer.writeUInt16LE(crcValue, 1);
            }

            client.refresh();

            this.send(client.cobId, sendBuffer);
            return;
        }

        // Update block size for next transfer.
        client.blockFinished = false;
        client.blockSize = data[2];
        if (client.blockSize < 1 || client.blockSize > 127) {
            this._abortTransfer(client, SdoCode.BAD_BLOCK_SIZE);
            return;
        }

        // Upload next block
        this._blockUploadProcess(client);
    }

    /**
     * Handle ClientCommand.BLOCK_UPLOAD (end).
     *
     * @param {SdoTransfer} client - SDO context.
     * @see CiA301 "Protocol SDO block upload end" (§7.2.4.3.15)
     * @private
     */
    _blockUploadEnd(client) {
        client.resolve();
    }

    /**
     * Handle ClientCommand.BLOCK_DOWNLOAD (initiate).
     *
     * @param {SdoTransfer} client - SDO context.
     * @param {Buffer} data - message data.
     * @fires Protocol#message
     * @see CiA301 "Protocol SDO block download initiate" (§7.2.4.3.9)
     * @since 7.0.0
     * @private
     */
    _blockDownloadInitiate(client, data) {
        client.reset();
        client.index = data.readUInt16LE(1);
        client.subIndex = data.readUInt8(3);

        if (this._findWriteEntry(client) === null)
            return;

        client.sizeIndicated = !!(data[0] & (1 << 1));
        client.size = client.sizeIndicated ? data.readUInt32LE(4) : 0;
        client.data = Buffer.alloc(0);
        client.blockTransfer = true;
        client.blockSize = this.blockSize;
        client.blockSequence = 0;
        client.blockFinished = false;
        client.blockCrc = !!(data[0] & (1 << 2));

        // Confirm transfer
        const header = (ServerCommand.BLOCK_DOWNLOAD << 5)
            | (1 << 2); // CRC supported

        const sendBuffer = Buffer.alloc(8);
        sendBuffer.writeUInt8(header);
        sendBuffer.writeUInt16LE(client.index, 1);
        sendBuffer.writeUInt8(client.subIndex, 3);
        sendBuffer.writeUInt8(client.blockSize, 4);
        client.start();
        this.send(client.cobId, sendBuffer);
    }

    /**
     * Handle a segment of a block download.
     *
     * @param {SdoTransfer} client - SDO context.
     * @param {Buffer} data - message data.
     * @fires Protocol#message
     * @see CiA301 "Protocol SDO block download sub-block" (§7.2.4.3.10)
     * @since 7.0.0
     * @private
     */
    _blockDownloadSegment(client, data) {
        if (data[0] === 0x80) {
            // There is no sequence number 0, so this is an abort.
            this._reportAbort(client, data.readUInt32LE(4), 'client');
            client.reject();
            return;
        }

        const sequence = data[0] & 0x7f;
        const last = !!(data[0] & 0x80);

        if (sequence === client.blockSequence + 1) {
            client.data = Buffer.concat([client.data, data.subarray(1)]);
            client.blockSequence = sequence;
            if (last)
                client.blockFinished = true;
        }

        client.refresh();

        // If a segment was lost, then wait for the end of the block and
        // tell the client which segment was the last good one.
        if (!last && sequence < client.blockSize)
            return;

        if (client.blockFinished)
            client.blockTransfer = false;

        // Acknowledge block
        const header = (ServerCommand.BLOCK_DOWNLOAD << 5)
            | (2 << 0); // Block download response

        const sendBuffer = Buffer.alloc(8);
        sendBuffer.writeUInt8(header);
        sendBuffer.writeUInt8(client.blockSequence, 1);

        // The block size can change with each block.
        client.blockSize = this.blockSize;
        sendBuffer.writeUInt8(client.blockSize, 2);
        client.blockSequence = 0; // Reset sequence
        this.send(client.cobId, sendBuffer);
    }

    /**
     * Handle ClientCommand.BLOCK_DOWNLOAD (end).
     *
     * @param {SdoTransfer} client - SDO context.
     * @param {Buffer} data - message data.
     * @fires Protocol#message
     * @see CiA301 "Protocol SDO block download end" (§7.2.4.3.11)
     * @since 7.0.0
     * @private
     */
    _blockDownloadEnd(client, data) {
        if (!client.active || !client.blockFinished) {
            this._abortTransfer(client, SdoCode.BAD_COMMAND);
            return;
        }

        // Number of bytes that do not contain segment data
        const count = (data[0] >> 2) & 7;
        if (count) {
            const size = Math.max(0, client.data.length - count);
            client.data = client.data.subarray(0, size);
        }

        // Check size (if indicated)
        if (client.sizeIndicated) {
            if (client.data.length < client.size) {
                this._abortTransfer(client, SdoCode.DATA_SHORT);
                return;
            }

            if (client.data.length > client.size) {
                this._abortTransfer(client, SdoCode.DATA_LONG);
                return;
            }
        }

        // Check CRC (if supported)
        if (client.blockCrc) {
            const crcValue = data.readUInt16LE(1);
            if (crcValue !== calculateCrc(client.data)) {
                this._abortTransfer(client, SdoCode.BAD_BLOCK_CRC);
                return;
            }
        }

        // Write new data
        if (!this._writeEntry(client, client.data))
            return;

        // End transfer
        const header = (ServerCommand.BLOCK_DOWNLOAD << 5)
            | (1 << 0); // End block download

        const sendBuffer = Buffer.alloc(8);
        sendBuffer.writeUInt8(header);

        this.send(client.cobId, sendBuffer);

        client.resolve(); // Resolve the promise
    }

    /**
     * Abort a transfer.
     *
     * @param {SdoTransfer} transfer - SDO context.
     * @param {SdoCode} code - SDO abort code.
     * @fires Protocol#message
     * @see CiA301 "Protocol SDO abort transfer" (§7.2.4.3.17)
     * @private
     */
    _abortTransfer(transfer, code) {
        const sendBuffer = Buffer.alloc(8);
        sendBuffer.writeUInt8(0x80);
        sendBuffer.writeUInt16LE(transfer.index, 1);
        sendBuffer.writeUInt8(transfer.subIndex, 3);
        sendBuffer.writeUInt32LE(code, 4);
        this.send(transfer.cobId, sendBuffer);
        this._reportAbort(transfer, code, 'server');
        transfer.reject(code);
    }

    /**
     * Report an aborted transfer as a warning. The application has no
     * other way to see a transfer that a client started.
     *
     * @param {SdoTransfer} transfer - SDO context.
     * @param {SdoCode} code - SDO abort code.
     * @param {string} source - who aborted, 'server' or 'client'.
     * @fires Protocol#warning
     * @since 7.0.0
     * @private
     */
    _reportAbort(transfer, code, source) {
        const error = new SdoError(code, transfer.index, transfer.subIndex);
        this.reportWarning('ERR_SDO_ABORT',
            `SDO transfer aborted by the ${source}: ${error.message}`, error);
    }
}

module.exports = { SdoServer };
