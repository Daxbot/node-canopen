/**
 * @file Implements the CANopen Service Data Object (SDO) protocol client.
 * @author Wilkins White
 * @copyright 2024 Daxbot
 */

const { Protocol } = require('./protocol');
const { DataObject, ObjectDictionary } = require('../od');
const { DataType } = require('canopen-eds');
const {
    SdoCode,
    SdoError,
    SdoTransfer,
    ClientCommand,
    ServerCommand,
} = require('./sdo');
const calculateCrc = require('../functions/crc');
const rawToType = require('../functions/raw_to_type');
const typeToRaw = require('../functions/type_to_raw');
const { codedError } = require('../errors');

/** @import { CanFrame } from './protocol' */
/** @import { DataValue } from '../od' */

/**
 * Queue of pending transfers.
 *
 * @see https://medium.com/@karenmarkosyan/how-to-manage-promises-into-dynamic-queue-with-vanilla-javascript-9d0d1f8d4df5
 * @memberof SdoClient
 * @private
 */
class Queue {
    constructor() {
        this.queue = [];
        this.pending = false;
    }

    /**
     * Add a transfer to the queue.
     *
     * @param {function(): Promise<*>} start - start the transfer.
     * @returns {Promise<*>} resolves with the result of the transfer when
     * it is complete.
     */
    push(start) {
        return new Promise((resolve, reject) => {
            this.queue.push({ start, resolve, reject });
            this.pop();
        });
    }

    /** Run the next transfer in queue. */
    pop() {
        if (this.pending)
            return;

        const transfer = this.queue.shift();
        if (!transfer)
            return;

        this.pending = true;
        transfer.start().then((value) => {
            this.pending = false;
            transfer.resolve(value);
            this.pop();
        })
            .catch((error) => {
                this.pending = false;
                transfer.reject(error);
                this.pop();
            });
    }
}

/**
 * CANopen SDO protocol handler (Client).
 *
 * The service data object (SDO) protocol uses a client-server structure where
 * a client can initiate the transfer of data from the server's object
 * dictionary. An SDO is transfered as a sequence of segments with basic
 * error checking.
 *
 * @see CiA301 'Service data object (SDO)' (§7.2.4)
 * @implements {Protocol}
 */
class SdoClient extends Protocol {
    /**
     * @param {ObjectDictionary} od - ObjectDictionary object.
     */
    constructor(od) {
        super(od);
        /** @private */
        this.sdoServers = [];
        this.transfers = {};
        /** @private */
        this._blockSize = 127;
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
     * Service: SDO upload
     *
     * Read data from an SDO server.
     *
     * Select the SDO with the node-ID of the SDO server or with the SDO
     * number. The SDO must have an SDO client parameter object, see
     * {@link ObjectDictionary#addSdoClientParameter}.
     *
     * @param {object} args - arguments.
     * @param {number} [args.nodeId] - node-ID of the SDO server.
     * @param {number} [args.sdoNumber] - SDO number [1-128], which is the
     * position of the SDO client parameter object (0x1280 is number 1).
     * @param {number} args.index - index of the data to upload.
     * @param {number} [args.subIndex] - sub-index of the data to upload
     * (default 0).
     * @param {DataType} [args.dataType] - expected data type. If it is not
     * given, the result is a Buffer.
     * @param {number} [args.timeout] - time in ms before the transfer is
     * aborted (default 30). The value 0 means no time-out.
     * @param {boolean} [args.blockTransfer] - use block transfer protocol.
     * @param {number} [args.blockInterval] - not used by an upload, because
     * the SDO server sends the segments of a block.
     * @param {number} [args.cobIdRx] - COB-ID server -> client, to select
     * one of several SDOs to the same SDO server.
     * @param {AbortSignal} [args.signal] - signal that aborts the transfer.
     * @returns {Promise<DataValue>} resolves with the data when the upload
     * is complete. The promise is rejected with an SdoError if the
     * transfer is aborted, with an SdoError of the code DEVICE_STATE if
     * the NMT state does not permit SDO (stopped, or during a reset), and
     * with the code ERR_SDO_NOT_MAPPED if the SDO has no SDO client
     * parameter object.
     * @fires Protocol#message
     * @see CiA301 "Service SDO upload" (§7.2.4.2.5)
     */
    async upload(args = {}) {
        const server = this._findServer(args);
        const options = this._transferOptions(args);

        const data = await this._transfer(server, options, (transfer) => {
            if (args.blockTransfer)
                this._blockUploadStart(transfer);
            else
                this._uploadStart(transfer);
        });

        return rawToType(data, args.dataType || null);
    }

    /**
     * Service: SDO download.
     *
     * Write data to an SDO server.
     *
     * Select the SDO with the node-ID of the SDO server or with the SDO
     * number. The SDO must have an SDO client parameter object, see
     * {@link ObjectDictionary#addSdoClientParameter}.
     *
     * @param {object} args - arguments.
     * @param {number} [args.nodeId] - node-ID of the SDO server.
     * @param {number} [args.sdoNumber] - SDO number [1-128], which is the
     * position of the SDO client parameter object (0x1280 is number 1).
     * @param {DataValue | DataObject} args.data - data to download: a
     * Buffer of raw data, a DataObject, or a value of the data type.
     * @param {number} args.index - index of the data to download to.
     * @param {number} [args.subIndex] - sub-index of the data to download
     * to (default 0).
     * @param {DataType} [args.dataType] - type of data to download. It is
     * necessary if the data is not a Buffer or a DataObject.
     * @param {number} [args.timeout] - time in ms before the transfer is
     * aborted (default 30). The value 0 means no time-out.
     * @param {boolean} [args.blockTransfer] - use block transfer protocol.
     * @param {number} [args.blockInterval] - time in ms between two
     * segments of a block download (default 1). The value 0 sends the
     * segments as fast as the event loop permits. Then the send function
     * must queue each frame, because a full transmit queue that drops a
     * frame makes the transfer time out.
     * @param {number} [args.cobIdRx] - COB-ID server -> client, to select
     * one of several SDOs to the same SDO server.
     * @param {AbortSignal} [args.signal] - signal that aborts the transfer.
     * @returns {Promise<void>} resolves when the download is complete. The
     * promise is rejected with an SdoError if the transfer is aborted,
     * with an SdoError of the code DEVICE_STATE if the NMT state does not
     * permit SDO (stopped, or during a reset), and with the code
     * ERR_SDO_NOT_MAPPED if the SDO has no SDO client parameter object.
     * @fires Protocol#message
     * @see CiA301 "Service SDO download" (§7.2.4.2.2)
     */
    async download(args = {}) {
        const server = this._findServer(args);
        const options = this._transferOptions(args);

        let data = args.data;
        if (!Buffer.isBuffer(data)) {
            if (DataObject.isDataObject(data)) {
                data = data.raw;
            }
            else {
                if (!args.dataType)
                    throw new TypeError('dataType must be defined');

                data = typeToRaw(data, args.dataType);
                if (data === undefined)
                    throw new TypeError(`unknown dataType ${args.dataType}`);
            }
        }

        options.data = data;
        await this._transfer(server, options, (transfer) => {
            if (args.blockTransfer)
                this._blockDownloadStart(transfer);
            else
                this._downloadStart(transfer);
        });
    }

    /**
     * Find the SDO that a service call selects.
     *
     * @param {object} args - the arguments of the service.
     * @returns {object} server object.
     * @since 7.0.0
     * @private
     */
    _findServer(args) {
        if (args === null || typeof args !== 'object')
            throw new TypeError('args must be an object');

        if (args.deviceId !== undefined || args.serverId !== undefined) {
            throw new TypeError(
                'deviceId and serverId were renamed to nodeId in version 7');
        }

        const { nodeId, sdoNumber, cobIdRx } = args;
        if (nodeId === undefined && sdoNumber === undefined)
            throw new TypeError('nodeId or sdoNumber must be defined');

        // The device stops the SDO client in the NMT state stopped and
        // during a reset. A transfer that runs then is aborted with the
        // same code.
        if (!this.started) {
            throw new SdoError(SdoCode.DEVICE_STATE,
                args.index, args.subIndex ?? null);
        }

        for (const server of this.sdoServers) {
            if (sdoNumber !== undefined && server.sdoNumber !== sdoNumber)
                continue;

            if (nodeId !== undefined && server.nodeId !== nodeId)
                continue;

            if (cobIdRx && server.cobIdRx !== cobIdRx)
                continue;

            return server;
        }

        // User must call ObjectDictionary#addSdoClientParameter() first.
        const tag = (nodeId !== undefined)
            ? `to node 0x${nodeId.toString(16)}` : `number ${sdoNumber}`;

        throw codedError('ERR_SDO_NOT_MAPPED',
            `SDO ${tag} has no SDO client parameter`);
    }

    /**
     * Get the options of a transfer from the arguments of a service.
     *
     * @param {object} args - the arguments of the service.
     * @returns {object} { index, subIndex, timeout, blockInterval, signal }
     * @since 7.0.0
     * @private
     */
    _transferOptions(args) {
        const { index, blockInterval, signal } = args;
        if (!Number.isInteger(index) || index < 0 || index > 0xFFFF)
            throw new TypeError('index must be an integer in [0-0xFFFF]');

        const subIndex = (args.subIndex === undefined || args.subIndex === null)
            ? 0 : args.subIndex;

        if (!Number.isInteger(subIndex) || subIndex < 0 || subIndex > 0xFF)
            throw new TypeError('subIndex must be an integer in [0-255]');

        const timeout = (args.timeout === undefined) ? 30 : args.timeout;
        if (typeof timeout !== 'number' || !(timeout >= 0))
            throw new RangeError('timeout must be a number of ms, or 0');

        return { index, subIndex, timeout, blockInterval, signal };
    }

    /**
     * Do a transfer when the SDO is free.
     *
     * @param {object} server - server object.
     * @param {object} options - transfer options.
     * @param {function(SdoTransfer): void} start - function that sends the
     * first message.
     * @returns {Promise<Buffer | undefined>} the data of an upload.
     * @since 7.0.0
     * @private
     */
    _transfer(server, options, start) {
        const signal = options.signal;
        const abortReason = () => {
            if (signal.reason !== undefined)
                return signal.reason;

            const reason = new Error('The transfer was aborted');
            reason.name = 'AbortError';
            reason.code = 'ABORT_ERR';
            return reason;
        };

        if (signal && signal.aborted)
            return Promise.reject(abortReason());

        return server.queue.push(() => {
            return new Promise((resolve, reject) => {
                if (signal && signal.aborted) {
                    reject(abortReason());
                    return;
                }

                // The module stopped, or the server was removed, while the
                // transfer waited in the queue.
                if (!this.started || !this.sdoServers.includes(server)) {
                    reject(new SdoError(SdoCode.DEVICE_STATE,
                        options.index, options.subIndex));
                    return;
                }

                let onAbort = null;
                const transfer = new SdoTransfer({
                    resolve: (data) => {
                        if (signal)
                            signal.removeEventListener('abort', onAbort);

                        resolve(data);
                    },
                    reject: (error) => {
                        if (signal)
                            signal.removeEventListener('abort', onAbort);

                        reject(error);
                    },
                    index: options.index,
                    subIndex: options.subIndex,
                    data: options.data,
                    timeout: options.timeout,
                    blockInterval: options.blockInterval,
                    cobId: server.cobIdTx,
                });

                // Tell the server that the transfer ended, then reject
                // with the reason of the signal.
                onAbort = () => this._abortTransfer(
                    transfer, SdoCode.GENERAL_ERROR, abortReason());

                if (signal)
                    signal.addEventListener('abort', onAbort, { once: true });

                this.transfers[server.cobIdRx] = transfer;

                transfer.addListener('abort',
                    (code) => this._abortTransfer(transfer, code));

                transfer.start();
                start(transfer);
            });
        });
    }

    /**
     * Start the module.
     *
     * @override
     */
    start() {
        if(!this.started) {
            this.sdoServers = [];
            for (const server of this.od.getSdoClientParameters())
                this._addServer(server);

            this.addOdCallback('newSdoClientParameter',
                (server) => this._addServer(server));

            this.addOdCallback('removeSdoClientParameter',
                (server) => this._removeServer(server));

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
            this.removeOdCallback('newSdoClientParameter');
            this.removeOdCallback('removeSdoClientParameter');

            for (const server of this.od.getSdoClientParameters())
                this._removeServer(server);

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
        // Handle transfers as a client (remote object dictionary)
        const transfer = this.transfers[id];
        if (transfer === undefined || !transfer.active)
            return;

        // An SDO message always has 8 bytes.
        if (data.length !== 8) {
            this.reportWarning('ERR_FRAME_LENGTH',
                `SDO 0x${id.toString(16)} has ${data.length} bytes, not 8`);
            return;
        }

        if (transfer.blockTransfer) {
            // Block upload, sub-block in progress
            this._blockUploadSegment(transfer, data);
            return;
        }

        switch (data[0] >> 5) {
            case ServerCommand.UPLOAD_SEGMENT:
                this._uploadSegment(transfer, data);
                break;
            case ServerCommand.DOWNLOAD_SEGMENT:
                this._downloadSegment(transfer, data);
                break;
            case ServerCommand.UPLOAD_INITIATE:
                this._uploadInitiate(transfer, data);
                break;
            case ServerCommand.DOWNLOAD_INITIATE:
                this._downloadInitiate(transfer);
                break;
            case ServerCommand.ABORT:
                // The server ended the transfer. There is no reply.
                transfer.reject(data.readUInt32LE(4));
                break;
            case ServerCommand.BLOCK_DOWNLOAD:
                switch (data[0] & 0x3) {
                    case 0:
                        // Initiate download
                        this._blockDownloadInitiate(transfer, data);
                        break;
                    case 1:
                        // End download
                        this._blockDownloadEnd(transfer);
                        break;
                    case 2:
                        // Confirm block
                        this._blockDownloadConfirm(transfer, data);
                        break;
                }
                break;
            case ServerCommand.BLOCK_UPLOAD:
                if (data[0] & 0x1)
                    this._blockUploadEnd(transfer, data);
                else
                    this._blockUploadInitiate(transfer, data);
                break;
            default:
                this._abortTransfer(transfer, SdoCode.BAD_COMMAND);
                break;
        }
    }

    /**
     * Add an SDO server.
     *
     * @param {object} args - SDO client parameters.
     * @param {number} args.nodeId - node-ID of the SDO server.
     * @param {number} args.sdoNumber - SDO number.
     * @param {number} args.cobIdTx - COB-ID client -> server.
     * @param {number} args.cobIdRx - COB-ID server -> client.
     * @private
     */
    _addServer({ nodeId, sdoNumber, cobIdTx, cobIdRx }) {
        this.sdoServers.push({
            nodeId,
            sdoNumber,
            cobIdTx,
            cobIdRx,
            queue: new Queue(),
        });
    }

    /**
     * Remove an SDO server.
     *
     * @param {object} args - SDO client parameters.
     * @param {number} args.nodeId - node-ID of the SDO server.
     * @param {number} args.cobIdRx - COB-ID server -> client.
     * @private
     */
    _removeServer({ nodeId, cobIdRx }) {
        const transfer = this.transfers[cobIdRx];
        if (transfer) {
            if(transfer.active)
                this._abortTransfer(transfer, SdoCode.DEVICE_STATE);

            delete this.transfers[cobIdRx];
        }

        const sdoServers = [];
        for(const server of this.sdoServers) {
            if(server.nodeId === nodeId) {
                if(!cobIdRx || cobIdRx === server.cobIdRx)
                    continue; // Remove server
            }

            sdoServers.push(server);
        }

        this.sdoServers = sdoServers;
    }

    /**
     * Start an SDO upload.
     *
     * @param {SdoTransfer} transfer - SDO context.
     * @fires Protocol#message
     * @private
     */
    _uploadStart(transfer) {
        const sendBuffer = Buffer.alloc(8);
        sendBuffer.writeUInt16LE(transfer.index, 1);
        sendBuffer.writeUInt8(transfer.subIndex, 3);
        sendBuffer.writeUInt8(ClientCommand.UPLOAD_INITIATE << 5);
        this.send(transfer.cobId, sendBuffer);
    }

    /**
     * Handle ServerCommand.UPLOAD_INITIATE.
     *
     * @param {SdoTransfer} transfer - SDO context.
     * @param {Buffer} data - message data.
     * @fires Protocol#message
     * @private
     */
    _uploadInitiate(transfer, data) {
        if (data[0] & 0x02) {
            // Expedited transfer
            const size = (data[0] & 1) ? (4 - ((data[0] >> 2) & 3)) : 4;
            transfer.resolve(data.slice(4, 4 + size));
        }
        else {
            // Segmented transfer
            const sendBuffer = Buffer.alloc(8);
            sendBuffer.writeUInt8(ClientCommand.UPLOAD_SEGMENT << 5);

            if (data[0] & 0x1) {
                transfer.sizeIndicated = true;
                transfer.size = data.readUInt32LE(4);
            }

            transfer.refresh();

            this.send(transfer.cobId, sendBuffer);
        }
    }

    /**
     * Handle ServerCommand.UPLOAD_SEGMENT.
     *
     * @param {SdoTransfer} transfer - SDO context.
     * @param {Buffer} data - message data.
     * @fires Protocol#message
     * @private
     */
    _uploadSegment(transfer, data) {
        if (!transfer.active)
            return;

        if ((data[0] & 0x10) !== (transfer.toggle << 4)) {
            this._abortTransfer(transfer, SdoCode.TOGGLE_BIT);
            return;
        }

        const count = (7 - ((data[0] >> 1) & 0x7));
        const payload = data.slice(1, count + 1);
        const size = transfer.data.length + count;
        const buffer = Buffer.concat([transfer.data, payload], size);

        if (data[0] & 1) {
            // The server does not have to indicate the size.
            if (transfer.sizeIndicated && transfer.size !== size) {
                this._abortTransfer(transfer, SdoCode.BAD_LENGTH);
                return;
            }

            transfer.resolve(buffer);
        }
        else {
            transfer.toggle ^= 1;
            transfer.data = buffer;
            transfer.refresh();

            const sendBuffer = Buffer.alloc(8);
            const header = (ClientCommand.UPLOAD_SEGMENT << 5)
                | (transfer.toggle << 4);

            sendBuffer.writeUInt8(header);

            this.send(transfer.cobId, sendBuffer);
        }
    }

    /**
     * Start an SDO download.
     *
     * @param {SdoTransfer} transfer - SDO context.
     * @fires Protocol#message
     * @private
     */
    _downloadStart(transfer) {
        const sendBuffer = Buffer.alloc(8);
        sendBuffer.writeUInt16LE(transfer.index, 1);
        sendBuffer.writeUInt8(transfer.subIndex, 3);

        // Data with a length of 0 cannot use the expedited transfer.
        const length = transfer.data.length;
        transfer.expedited = (length >= 1 && length <= 4);
        if (!transfer.expedited) {
            // Segmented transfer
            const header = (ClientCommand.DOWNLOAD_INITIATE << 5)
                | (1 << 0);             // Data size indicated

            sendBuffer.writeUInt8(header);
            sendBuffer.writeUInt32LE(length, 4);
        }
        else {
            // Expedited transfer
            const header = (ClientCommand.DOWNLOAD_INITIATE << 5)
                | ((4 - length) << 2)   // Number of empty bytes
                | (1 << 1)              // Expedited transfer
                | (1 << 0);             // Data size indicated

            sendBuffer.writeUInt8(header);
            transfer.data.copy(sendBuffer, 4);
        }

        this.send(transfer.cobId, sendBuffer);
    }

    /**
     * Handle ServerCommand.DOWNLOAD_INITIATE.
     *
     * @param {SdoTransfer} transfer - SDO context.
     * @fires Protocol#message
     * @private
     */
    _downloadInitiate(transfer) {
        if (transfer.expedited) {
            transfer.resolve();
            return;
        }

        const sendBuffer = Buffer.alloc(8);
        transfer.size = Math.min(7, transfer.data.length);
        transfer.data.copy(sendBuffer, 1, 0, transfer.size);
        transfer.refresh();

        let header = (ClientCommand.DOWNLOAD_SEGMENT << 5)
            | ((7 - transfer.size) << 1);

        if (transfer.data.length === transfer.size)
            header |= 1;

        sendBuffer.writeUInt8(header);

        this.send(transfer.cobId, sendBuffer);
    }

    /**
     * Handle ServerCommand.DOWNLOAD_SEGMENT.
     *
     * @param {SdoTransfer} transfer - SDO context.
     * @param {Buffer} data - message data.
     * @fires Protocol#message
     * @private
     */
    _downloadSegment(transfer, data) {
        if (!transfer.active)
            return;

        if ((data[0] & 0x10) !== (transfer.toggle << 4)) {
            this._abortTransfer(transfer, SdoCode.TOGGLE_BIT);
            return;
        }

        if (transfer.size === transfer.data.length) {
            transfer.resolve();
            return;
        }

        const sendBuffer = Buffer.alloc(8);
        const count = Math.min(7, (transfer.data.length - transfer.size));

        transfer.data.copy(
            sendBuffer, 1, transfer.size, transfer.size + count);

        transfer.toggle ^= 1;
        transfer.size += count;
        transfer.refresh();

        let header = (ClientCommand.DOWNLOAD_SEGMENT << 5)
            | (transfer.toggle << 4)
            | ((7 - count) << 1);

        if (transfer.size === transfer.data.length)
            header |= 1;

        sendBuffer.writeUInt8(header);

        this.send(transfer.cobId, sendBuffer);
    }

    /**
     * Start an SDO block download.
     *
     * @param {SdoTransfer} transfer - SDO context.
     * @fires Protocol#message
     * @private
     */
    _blockDownloadStart(transfer) {
        const sendBuffer = Buffer.alloc(8);
        sendBuffer.writeUInt16LE(transfer.index, 1);
        sendBuffer.writeUInt8(transfer.subIndex, 3);

        const header = (ClientCommand.BLOCK_DOWNLOAD << 5)
            | (1 << 2)                  // CRC supported
            | (1 << 1);                 // Data size indicated

        sendBuffer.writeUInt8(header);
        sendBuffer.writeUInt32LE(transfer.data.length, 4);

        this.send(transfer.cobId, sendBuffer);
    }

    /**
     * Download a data block.
     *
     * Sub-blocks are scheduled on the event loop to avoid blocking during
     * large transfers.
     *
     * @param {SdoTransfer} transfer - SDO context.
     * @fires Protocol#message
     * @private
     */
    _blockDownloadProcess(transfer) {
        if (!transfer.active) {
            // Transfer was interrupted
            return;
        }

        transfer.cancelBlock();

        const sendBuffer = Buffer.alloc(8);
        const offset = transfer.blockOffset + (7 * transfer.blockSequence);

        sendBuffer[0] = ++transfer.blockSequence;
        if ((offset + 7) >= transfer.data.length) {
            sendBuffer[0] |= 0x80; // Last segment
            transfer.blockFinished = true;
        }

        transfer.data.copy(sendBuffer, 1, offset, offset + 7);
        transfer.refresh();

        // Schedule next call
        if (!transfer.blockFinished
            && transfer.blockSequence < transfer.blockSize) {
            if(transfer.blockInterval === 0) {
                // Fire segments as fast as possible
                transfer.blockImmediate = setImmediate(
                    () => this._blockDownloadProcess(transfer));
            }
            else {
                // If blockInterval is undefined, then default to 1 ms
                transfer.blockTimer = setTimeout(
                    () => this._blockDownloadProcess(transfer),
                    transfer.blockInterval || 1);
            }
        }

        this.send(transfer.cobId, sendBuffer);
    }

    /**
     * Initiate an SDO block download.
     *
     * @param {SdoTransfer} transfer - SDO context.
     * @param {Buffer} data - message data.
     * @fires Protocol#message
     * @private
     */
    _blockDownloadInitiate(transfer, data) {
        transfer.blockCrc = !!(data[0] & (1 << 2));
        transfer.blockSize = data[4];
        transfer.blockOffset = 0;
        transfer.blockSequence = 0;
        transfer.blockFinished = false;

        if (transfer.blockSize < 1 || transfer.blockSize > 127) {
            this._abortTransfer(transfer, SdoCode.BAD_BLOCK_SIZE);
            return;
        }

        // Download first block
        this._blockDownloadProcess(transfer);
    }

    /**
     * Confirm the previous block and send the next one.
     *
     * @param {SdoTransfer} transfer - SDO context.
     * @param {Buffer} data - message data.
     * @fires Protocol#message
     * @private
     */
    _blockDownloadConfirm(transfer, data) {
        transfer.cancelBlock();

        // The server received the segments up to ackseq. The next block
        // starts with the segment that follows.
        const ackseq = data[1];
        if (ackseq > transfer.blockSequence) {
            this._abortTransfer(transfer, SdoCode.BAD_BLOCK_SEQUENCE);
            return;
        }

        const complete = (transfer.blockFinished
            && ackseq === transfer.blockSequence);

        transfer.blockOffset += (7 * ackseq);
        transfer.blockSequence = 0;

        if (complete) {
            // End block download
            const sendBuffer = Buffer.alloc(8);

            // Number of bytes in the last segment that are not data
            const emptyBytes = (transfer.data.length === 0)
                ? 7 : (7 - (transfer.data.length % 7)) % 7;

            const header = (ClientCommand.BLOCK_DOWNLOAD << 5)
                | (emptyBytes << 2)
                | (1 << 0); // End block download

            sendBuffer.writeUInt8(header);

            // Write CRC (if supported)
            if (transfer.blockCrc) {
                const crcValue = calculateCrc(transfer.data);
                sendBuffer.writeUInt16LE(crcValue, 1);
            }

            transfer.refresh();

            this.send(transfer.cobId, sendBuffer);
            return;
        }

        transfer.blockFinished = false;

        // Update block size for next transfer.
        transfer.blockSize = data[2];
        if (transfer.blockSize < 1 || transfer.blockSize > 127) {
            this._abortTransfer(transfer, SdoCode.BAD_BLOCK_SIZE);
            return;
        }

        // Download next block
        this._blockDownloadProcess(transfer);
    }

    /**
     * Confirm the previous block and send the next one.
     *
     * @param {SdoTransfer} transfer - SDO context.
     * @fires Protocol#message
     * @private
     */
    _blockDownloadEnd(transfer) {
        transfer.resolve();
    }

    /**
     * Start an SDO block upload.
     *
     * @param {SdoTransfer} transfer - SDO context.
     * @fires Protocol#message
     * @private
     */
    _blockUploadStart(transfer) {
        const sendBuffer = Buffer.alloc(8);
        sendBuffer.writeUInt16LE(transfer.index, 1);
        sendBuffer.writeUInt8(transfer.subIndex, 3);

        const header = (ClientCommand.BLOCK_UPLOAD << 5)
            | (1 << 2); // CRC supported

        transfer.blockSize = this.blockSize;

        sendBuffer.writeUInt8(header);
        sendBuffer.writeUInt8(transfer.blockSize, 4);   // Block size
        sendBuffer.writeUInt8(0, 5);                // Protocol switch threshold

        this.send(transfer.cobId, sendBuffer);
    }

    /**
     * Handle ServerCommand.BLOCK_UPLOAD (initiate).
     *
     * @param {SdoTransfer} transfer - SDO context.
     * @param {Buffer} data - message data.
     * @fires Protocol#message
     * @see CiA301 "Protocol SDO block upload initiate" (§7.2.4.3.13)
     * @since 7.0.0
     * @private
     */
    _blockUploadInitiate(transfer, data) {
        // The server does not have to indicate the size.
        transfer.sizeIndicated = !!(data[0] & (1 << 1));
        transfer.size = transfer.sizeIndicated ? data.readUInt32LE(4) : 0;
        transfer.data = Buffer.alloc(0);
        transfer.blockTransfer = true;
        transfer.blockSequence = 0;
        transfer.blockFinished = false;
        transfer.blockCrc = !!(data[0] & (1 << 2));
        transfer.refresh();

        // Confirm transfer
        const header = (ClientCommand.BLOCK_UPLOAD << 5)
            | (3 << 0); // Start upload

        const sendBuffer = Buffer.alloc(8);
        sendBuffer.writeUInt8(header);

        this.send(transfer.cobId, sendBuffer);
    }

    /**
     * Handle a segment of a block upload.
     *
     * @param {SdoTransfer} transfer - SDO context.
     * @param {Buffer} data - message data.
     * @fires Protocol#message
     * @see CiA301 "Protocol SDO block upload sub-block" (§7.2.4.3.14)
     * @since 7.0.0
     * @private
     */
    _blockUploadSegment(transfer, data) {
        if (data[0] === 0x80) {
            // There is no sequence number 0, so this is an abort.
            transfer.reject(data.readUInt32LE(4));
            return;
        }

        const sequence = data[0] & 0x7f;
        const last = !!(data[0] & 0x80);

        if (sequence === transfer.blockSequence + 1) {
            transfer.data = Buffer.concat([transfer.data, data.subarray(1)]);
            transfer.blockSequence = sequence;
            if (last)
                transfer.blockFinished = true;
        }

        transfer.refresh();

        // If a segment was lost, then wait for the end of the block and
        // tell the server which segment was the last good one.
        if (!last && sequence < transfer.blockSize)
            return;

        if (transfer.blockFinished)
            transfer.blockTransfer = false;

        // Acknowledge block
        const header = (ClientCommand.BLOCK_UPLOAD << 5)
            | (2 << 0); // Block upload response

        const sendBuffer = Buffer.alloc(8);
        sendBuffer.writeUInt8(header);
        sendBuffer.writeUInt8(transfer.blockSequence, 1);

        // The block size can change with each block.
        transfer.blockSize = this.blockSize;
        sendBuffer.writeUInt8(transfer.blockSize, 2);

        transfer.blockSequence = 0; // Reset sequence

        this.send(transfer.cobId, sendBuffer);
    }

    /**
     * Handle ServerCommand.BLOCK_UPLOAD (end).
     *
     * @param {SdoTransfer} transfer - SDO context.
     * @param {Buffer} data - message data.
     * @fires Protocol#message
     * @see CiA301 "Protocol SDO block upload end" (§7.2.4.3.15)
     * @since 7.0.0
     * @private
     */
    _blockUploadEnd(transfer, data) {
        if (!transfer.blockFinished) {
            this._abortTransfer(transfer, SdoCode.BAD_COMMAND);
            return;
        }

        // Number of bytes that do not contain segment data
        const count = (data[0] >> 2) & 7;
        if (count) {
            const size = Math.max(0, transfer.data.length - count);
            transfer.data = transfer.data.subarray(0, size);
        }

        // Check size (if indicated)
        if (transfer.sizeIndicated) {
            if (transfer.data.length < transfer.size) {
                this._abortTransfer(transfer, SdoCode.DATA_SHORT);
                return;
            }

            if (transfer.data.length > transfer.size) {
                this._abortTransfer(transfer, SdoCode.DATA_LONG);
                return;
            }
        }

        // Check CRC (if supported)
        if (transfer.blockCrc) {
            const crcValue = data.readUInt16LE(1);
            if (crcValue !== calculateCrc(transfer.data)) {
                this._abortTransfer(transfer, SdoCode.BAD_BLOCK_CRC);
                return;
            }
        }

        // End transfer
        const header = (ClientCommand.BLOCK_UPLOAD << 5)
            | (1 << 0); // End block upload

        const sendBuffer = Buffer.alloc(8);
        sendBuffer.writeUInt8(header);

        this.send(transfer.cobId, sendBuffer);

        transfer.resolve(transfer.data); // Resolve the promise
    }

    /**
     * Abort a transfer.
     *
     * @param {SdoTransfer} transfer - SDO context.
     * @param {SdoCode} code - SDO abort code.
     * @param {Error} [reason] - error for the promise of the transfer. The
     * default is an SdoError with the abort code.
     * @fires Protocol#message
     * @private
     */
    _abortTransfer(transfer, code, reason) {
        const sendBuffer = Buffer.alloc(8);
        sendBuffer.writeUInt8(0x80);
        sendBuffer.writeUInt16LE(transfer.index, 1);
        sendBuffer.writeUInt8(transfer.subIndex, 3);
        sendBuffer.writeUInt32LE(code, 4);

        try {
            this.send(transfer.cobId, sendBuffer);
        }
        finally {
            transfer.reject(code, reason);
        }
    }
}

module.exports = { SdoClient };
