/**
 * *
 */
export type ClientCommand = number;
export namespace ClientCommand {
    let DOWNLOAD_SEGMENT: number;
    let DOWNLOAD_INITIATE: number;
    let UPLOAD_INITIATE: number;
    let UPLOAD_SEGMENT: number;
    let ABORT: number;
    let BLOCK_UPLOAD: number;
    let BLOCK_DOWNLOAD: number;
}
/**
 * *
 */
export type ServerCommand = number;
export namespace ServerCommand {
    let UPLOAD_SEGMENT_1: number;
    export { UPLOAD_SEGMENT_1 as UPLOAD_SEGMENT };
    let DOWNLOAD_SEGMENT_1: number;
    export { DOWNLOAD_SEGMENT_1 as DOWNLOAD_SEGMENT };
    let UPLOAD_INITIATE_1: number;
    export { UPLOAD_INITIATE_1 as UPLOAD_INITIATE };
    let DOWNLOAD_INITIATE_1: number;
    export { DOWNLOAD_INITIATE_1 as DOWNLOAD_INITIATE };
    let ABORT_1: number;
    export { ABORT_1 as ABORT };
    let BLOCK_DOWNLOAD_1: number;
    export { BLOCK_DOWNLOAD_1 as BLOCK_DOWNLOAD };
    let BLOCK_UPLOAD_1: number;
    export { BLOCK_UPLOAD_1 as BLOCK_UPLOAD };
}
/**
 * *
 */
export type SdoCode = number;
export namespace SdoCode {
    let TOGGLE_BIT: number;
    let TIMEOUT: number;
    let BAD_COMMAND: number;
    let BAD_BLOCK_SIZE: number;
    let BAD_BLOCK_SEQUENCE: number;
    let BAD_BLOCK_CRC: number;
    let OUT_OF_MEMORY: number;
    let UNSUPPORTED_ACCESS: number;
    let WRITE_ONLY: number;
    let READ_ONLY: number;
    let OBJECT_UNDEFINED: number;
    let OBJECT_NOT_MAPPABLE: number;
    let MAP_LENGTH: number;
    let PARAMETER_INCOMPATIBILITY: number;
    let DEVICE_INCOMPATIBILITY: number;
    let HARDWARE_ERROR: number;
    let BAD_LENGTH: number;
    let DATA_LONG: number;
    let DATA_SHORT: number;
    let BAD_SUB_INDEX: number;
    let BAD_VALUE: number;
    let VALUE_HIGH: number;
    let VALUE_LOW: number;
    let RANGE_ERROR: number;
    let SDO_NOT_AVAILBLE: number;
    let GENERAL_ERROR: number;
    let DATA_TRANSFER: number;
    let LOCAL_CONTROL: number;
    let DEVICE_STATE: number;
    let OD_ERROR: number;
    let NO_DATA: number;
}
/**
 * Represents an SDO transfer error.
 *
 * @param {SdoCode} code - error code.
 * @param {number} index - object index.
 * @param {number} subIndex - object subIndex.
 */
export class SdoError extends Error {
    constructor(code: any, index: any, subIndex?: any);
    code: any;
}
/**
 * Represents an SDO transfer.
 *
 * @private
 */
export class SdoTransfer extends EventEmitter {
    constructor(args: any);
    _resolve: any;
    _reject: any;
    index: any;
    subIndex: any;
    timeout: any;
    cobId: any;
    data: any;
    size: any;
    blockInterval: any;
    active: boolean;
    toggle: number;
    timer: NodeJS.Timeout;
    sizeIndicated: boolean;
    expedited: boolean;
    blockTimer: any;
    blockImmediate: any;
    blockTransfer: boolean;
    blockUpload: boolean;
    blockFinished: boolean;
    blockSequence: number;
    blockOffset: number;
    blockCrc: boolean;
    /** Reset internal values. */
    reset(): void;
    /** Cancel the next scheduled segment of a block. */
    cancelBlock(): void;
    /** Begin the transfer timeout. */
    start(): void;
    /** Refresh the transfer timeout. */
    refresh(): void;
    /**
     * Complete the transfer and resolve its promise.
     *
     * @param {Buffer | undefined} data - return data.
     */
    resolve(data: Buffer | undefined): void;
    /**
     * Complete the transfer and reject its promise.
     *
     * @param {SdoCode} code - SDO abort code.
     */
    reject(code: SdoCode): void;
    /**
     * Abort the transfer.
     *
     * @param {SdoCode} code - SDO abort code.
     */
    abort(code: SdoCode): void;
}
import EventEmitter = require("events");
