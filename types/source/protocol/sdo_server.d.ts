/**
 * CANopen SDO protocol handler (Server).
 *
 * The service data object (SDO) protocol uses a client-server structure where
 * a client can initiate the transfer of data from the server's object
 * dictionary. An SDO is transfered as a sequence of segments with basic
 * error checking.
 *
 * @param {ObjectDictionary} od - parent device.
 * @see CiA301 'Service data object (SDO)' (§7.2.4)
 * @implements {Protocol}
 */
export class SdoServer extends Protocol implements Protocol {
    transfers: {};
    _blockSize: number;
    _blockInterval: number;
    /**
     * Number of segments per block when serving block transfers.
     *
     * @type {number}
     */
    get blockSize(): number;
    /**
     * Time delay between each segment during a block transfer.
     *
     * @type {number}
     * @since 6.2.0
     */
    get blockInterval(): number;
    /**
     * Set the number of segments per block when serving block transfers.
     *
     * @param {number} value - block size [1-127].
     * @since 6.0.0
     */
    setBlockSize(value: number): void;
    /**
     * Set the time delay between each segment during a block transfer.
     *
     * @param {number} value - block interval in milliseconds.
     * @since 6.2.0
     */
    setBlockInterval(value: number): void;
    /**
     * Add an SDO client.
     *
     * @param {object} args - SDO client parameters.
     * @param {number} args.cobIdTx - COB-ID server -> client.
     * @param {number} args.cobIdRx - COB-ID client -> server.
     * @private
     */
    private _addClient;
    /**
     * Remove an SDO client.
     *
     * @param {object} args - SDO client parameters.
     * @param {number} args.cobIdRx - COB-ID client -> server.
     * @private
     */
    private _removeClient;
    /**
     * Find the entry that a transfer addresses. If there is no such entry,
     * then abort the transfer.
     *
     * @param {SdoTransfer} client - SDO context.
     * @returns {DataObject | null} the entry, or null after an abort.
     * @fires Protocol#message
     * @private
     */
    private _findEntry;
    /**
     * Find the entry that a download addresses. If the entry does not exist
     * or the client cannot write it, then abort the transfer.
     *
     * @param {SdoTransfer} client - SDO context.
     * @returns {DataObject | null} the entry, or null after an abort.
     * @fires Protocol#message
     * @private
     */
    private _findWriteEntry;
    /**
     * Read the data that an upload addresses. If the entry does not exist
     * or the client cannot read it, then abort the transfer.
     *
     * @param {SdoTransfer} client - SDO context.
     * @returns {Buffer | null} the data, or null after an abort.
     * @fires Protocol#message
     * @private
     */
    private _readEntry;
    /**
     * Write downloaded data to an entry. If the data does not fit the entry,
     * then abort the transfer.
     *
     * @param {SdoTransfer} client - SDO context.
     * @param {Buffer} raw - downloaded data.
     * @returns {boolean} true if the data was written.
     * @fires Protocol#message
     * @private
     */
    private _writeEntry;
    /**
     * Handle ClientCommand.DOWNLOAD_INITIATE.
     *
     * @param {SdoTransfer} client - SDO context.
     * @param {Buffer} data - message data.
     * @fires Protocol#message
     * @see CiA301 "Protocol SDO download initiate" (§7.2.4.3.3)
     * @private
     */
    private _downloadInitiate;
    /**
     * Handle ClientCommand.UPLOAD_INITIATE.
     *
     * @param {SdoTransfer} client - SDO context.
     * @param {Buffer} data - message data.
     * @fires Protocol#message
     * @see CiA301 "Protocol SDO upload initiate" (§7.2.4.3.5)
     * @private
     */
    private _uploadInitiate;
    /**
     * Handle ClientCommand.UPLOAD_SEGMENT.
     *
     * @param {SdoTransfer} client - SDO context.
     * @param {Buffer} data - message data.
     * @fires Protocol#message
     * @see CiA301 "Protocol SDO upload segment" (§7.2.4.3.6)
     * @private
     */
    private _uploadSegment;
    /**
     * Handle ClientCommand.DOWNLOAD_SEGMENT.
     *
     * @param {SdoTransfer} client - SDO context.
     * @param {Buffer} data - message data.
     * @fires Protocol#message
     * @see CiA301 "Protocol SDO download segment" (§7.2.4.3.4)
     * @private
     */
    private _downloadSegment;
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
    private _blockUploadProcess;
    /**
     * Handle ClientCommand.BLOCK_UPLOAD (initiate).
     *
     * @param {SdoTransfer} client - SDO context.
     * @param {Buffer} data - message data.
     * @fires Protocol#message
     * @see CiA301 "Protocol SDO block upload initiate" (§7.2.4.3.13)
     * @private
     */
    private _blockUploadInitiate;
    /**
     * Handle ClientCommand.BLOCK_UPLOAD (confirm block).
     *
     * @param {SdoTransfer} client - SDO context.
     * @param {Buffer} data - message data.
     * @fires Protocol#message
     * @see CiA301 "Protocol SDO block upload sub-block" (§7.2.4.3.14)
     * @private
     */
    private _blockUploadConfirm;
    /**
     * Handle ClientCommand.BLOCK_UPLOAD (end).
     *
     * @param {SdoTransfer} client - SDO context.
     * @see CiA301 "Protocol SDO block upload end" (§7.2.4.3.15)
     * @private
     */
    private _blockUploadEnd;
    /**
     * Handle ClientCommand.BLOCK_DOWNLOAD (initiate).
     *
     * @param {SdoTransfer} client - SDO context.
     * @param {Buffer} data - message data.
     * @fires Protocol#message
     * @see CiA301 "Protocol SDO block download initiate" (§7.2.4.3.9)
     * @private
     */
    private _blockDownloadInitiate;
    /**
     * Handle a segment of a block download.
     *
     * @param {SdoTransfer} client - SDO context.
     * @param {Buffer} data - message data.
     * @fires Protocol#message
     * @see CiA301 "Protocol SDO block download sub-block" (§7.2.4.3.10)
     * @private
     */
    private _blockDownloadSegment;
    /**
     * Handle ClientCommand.BLOCK_DOWNLOAD (end).
     *
     * @param {SdoTransfer} client - SDO context.
     * @param {Buffer} data - message data.
     * @fires Protocol#message
     * @see CiA301 "Protocol SDO block download end" (§7.2.4.3.11)
     * @private
     */
    private _blockDownloadEnd;
    /**
     * Abort a transfer.
     *
     * @param {SdoTransfer} transfer - SDO context.
     * @param {SdoCode} code - SDO abort code.
     * @fires Protocol#message
     * @see CiA301 "Protocol SDO abort transfer" (§7.2.4.3.17)
     * @private
     */
    private _abortTransfer;
    /**
     * Report an aborted transfer as a warning. The application has no
     * other way to see a transfer that a client started.
     *
     * @param {SdoTransfer} transfer - SDO context.
     * @param {SdoCode} code - SDO abort code.
     * @param {string} source - who aborted, 'server' or 'client'.
     * @fires Protocol#warning
     * @private
     */
    private _reportAbort;
}
import Protocol = require("./protocol");
