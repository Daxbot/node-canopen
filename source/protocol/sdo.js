/**
 * @file Implements the CANopen Service Data Object (SDO) protocol.
 * @author Wilkins White
 * @copyright 2024 Daxbot
 */

const EventEmitter = require('node:events');
const { SdoCode } = require('./constants/sdo');

/**
 * Return the error message associated with an AbortCode.
 *
 * @param {SdoCode} code - message to lookup.
 * @returns {string} abort code string.
 * @private
 */
function codeToString(code) {
    switch (code) {
        case SdoCode.TOGGLE_BIT:
            return 'Toggle bit not altered';
        case SdoCode.TIMEOUT:
            return 'SDO protocol timed out';
        case SdoCode.BAD_COMMAND:
            return 'Command specifier not valid or unknown';
        case SdoCode.BAD_BLOCK_SIZE:
            return 'Invalid block size in block mode';
        case SdoCode.BAD_BLOCK_SEQUENCE:
            return 'Invalid sequence number in block mode';
        case SdoCode.BAD_BLOCK_CRC:
            return 'CRC error in block mode';
        case SdoCode.OUT_OF_MEMORY:
            return 'Out of memory';
        case SdoCode.UNSUPPORTED_ACCESS:
            return 'Unsupported access to an object';
        case SdoCode.WRITE_ONLY:
            return 'Attempt to read a write only object';
        case SdoCode.READ_ONLY:
            return 'Attempt to write a read only object';
        case SdoCode.OBJECT_UNDEFINED:
            return 'Object does not exist';
        case SdoCode.OBJECT_NOT_MAPPABLE:
            return 'Object cannot be mapped to the PDO';
        case SdoCode.MAP_LENGTH:
            return 'Number and length of object to be mapped exceeds PDO length';
        case SdoCode.PARAMETER_INCOMPATIBILITY:
            return 'General parameter incompatibility reasons';
        case SdoCode.DEVICE_INCOMPATIBILITY:
            return 'General internal incompatibility in device';
        case SdoCode.HARDWARE_ERROR:
            return 'Access failed due to hardware error';
        case SdoCode.BAD_LENGTH:
            return 'Data type does not match: length of service parameter does not match';
        case SdoCode.DATA_LONG:
            return 'Data type does not match: length of service parameter too high';
        case SdoCode.DATA_SHORT:
            return 'Data type does not match: length of service parameter too short';
        case SdoCode.BAD_SUB_INDEX:
            return 'Sub index does not exist';
        case SdoCode.BAD_VALUE:
            return 'Invalid value for download parameter';
        case SdoCode.VALUE_HIGH:
            return 'Value range of parameter written too high';
        case SdoCode.VALUE_LOW:
            return 'Value range of parameter written too low';
        case SdoCode.RANGE_ERROR:
            return 'Maximum value is less than minimum value';
        case SdoCode.SDO_NOT_AVAILBLE:
            return 'Resource not available: SDO connection';
        case SdoCode.GENERAL_ERROR:
            return 'General error';
        case SdoCode.DATA_TRANSFER:
            return 'Data cannot be transferred or stored to application';
        case SdoCode.LOCAL_CONTROL:
            return 'Data cannot be transferred or stored to application because of local control';
        case SdoCode.DEVICE_STATE:
            return 'Data cannot be transferred or stored to application because of present device state';
        case SdoCode.OD_ERROR:
            return 'Object dictionary not present or dynamic generation failed';
        case SdoCode.NO_DATA:
            return 'No data available';
        default:
            return `Unknown error (0x${code.toString(16).padStart(8, '0')})`;
    }
}

/**
 * Represents an SDO transfer error.
 */
class SdoError extends Error {
    /**
     * @param {SdoCode} code - SDO abort code.
     * @param {number} index - object index.
     * @param {number | null} [subIndex] - object subIndex.
     */
    constructor(code, index, subIndex = null) {
        const message = codeToString(code);

        let tag = index;
        if (typeof index === 'number')
            tag = `0x${index.toString(16)}`;
        if (subIndex !== null)
            tag += `.${subIndex.toString()}`;

        super(`${message} [${tag}]`);

        /**
         * SDO abort code.
         *
         * @type {SdoCode}
         */
        this.code = code;
        this.name = this.constructor.name;
        Error.captureStackTrace(this, this.constructor);
    }
}

/**
 * Represents an SDO transfer.
 *
 * @private
 */
class SdoTransfer extends EventEmitter {
    /**
     * @param {object} args - arguments.
     * @param {number} args.cobId - COB-ID of the messages to send.
     * @param {function((Buffer | undefined)): void} [args.resolve] -
     * function to call when the transfer is complete.
     * @param {function(Error): void} [args.reject] - function to call when
     * the transfer fails.
     * @param {number} [args.index] - object index.
     * @param {number} [args.subIndex] - object subIndex.
     * @param {number} [args.timeout] - time in ms before the transfer is
     * aborted. The value 0 means no time-out.
     * @param {Buffer} [args.data] - data to download.
     * @param {number} [args.blockInterval] - minimum time between data
     * blocks in ms.
     */
    constructor(args) {
        super();

        this._resolve = args.resolve;
        this._reject = args.reject;
        this.index = args.index;
        this.subIndex = args.subIndex;
        this.timeout = args.timeout;
        this.cobId = args.cobId;
        this.data = args.data || Buffer.alloc(0);
        this.size = this.data.length;
        this.blockInterval = args.blockInterval;

        this.active = false;
        this.toggle = 0;
        this.timer = null;
        this.sizeIndicated = false;
        this.expedited = false;
        this.blockTimer = null;
        this.blockImmediate = null;
        this.blockTransfer = false;
        this.blockUpload = false;
        this.blockFinished = false;
        this.blockSequence = 0;
        this.blockOffset = 0;
        this.blockCrc = false;
    }

    /** Reset internal values. */
    reset() {
        clearTimeout(this.timer);
        this.cancelBlock();
        this.active = false;
        this.timer = null;
        this.toggle = 0;
        this.sizeIndicated = false;
        this.blockTransfer = false;
        this.blockUpload = false;
        this.blockFinished = false;
        this.blockSequence = 0;
        this.blockOffset = 0;
        this.blockCrc = false;
    }

    /** Cancel the next scheduled segment of a block. */
    cancelBlock() {
        clearTimeout(this.blockTimer);
        clearImmediate(this.blockImmediate);
        this.blockTimer = null;
        this.blockImmediate = null;
    }

    /** Begin the transfer timeout. */
    start() {
        this.active = true;
        if (this.timeout) {
            this.timer = setTimeout(
                () => this.abort(SdoCode.TIMEOUT), this.timeout);
        }
    }

    /** Refresh the transfer timeout. */
    refresh() {
        if (!this.timeout || this.timer == null)
            return;

        this.timer.refresh();
    }

    /**
     * Complete the transfer and resolve its promise.
     *
     * @param {Buffer} [data] - return data.
     */
    resolve(data) {
        this.reset();
        if (this._resolve)
            this._resolve(data);
    }

    /**
     * Complete the transfer and reject its promise.
     *
     * @param {SdoCode} [code] - SDO abort code.
     * @param {Error} [reason] - error to reject with. The default is an
     * SdoError with the abort code.
     */
    reject(code, reason) {
        this.reset();
        if (this._reject) {
            this._reject(reason
                || new SdoError(code, this.index, this.subIndex));
        }
    }

    /**
     * Abort the transfer.
     *
     * @param {SdoCode} code - SDO abort code.
     */
    abort(code) {
        this.emit('abort', code);
    }
}

module.exports = { SdoError, SdoTransfer };
