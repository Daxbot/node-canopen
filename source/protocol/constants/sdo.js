/**
 * @file The constants of the service data object (SDO) protocol.
 * @author Wilkins White
 * @copyright 2024 Daxbot
 */

/** @import { SdoError } from '../sdo' */

/**
 * CANopen abort codes.
 *
 * @enum {number}
 * @see CiA301 'Protocol SDO abort transfer' (§7.2.4.3.17)
 * @memberof SdoError
 */
const SdoCode = {
    /** Toggle bit not altered. */
    TOGGLE_BIT: 0x05030000,

    /** SDO protocol timed out. */
    TIMEOUT: 0x05040000,

    /** Command specifier not valid or unknown. */
    BAD_COMMAND: 0x05040001,

    /** Invalid block size in block mode. */
    BAD_BLOCK_SIZE: 0x05040002,

    /** Invalid sequence number in block mode. */
    BAD_BLOCK_SEQUENCE: 0x05040003,

    /** CRC error in block mode. */
    BAD_BLOCK_CRC: 0x05040004,

    /** Out of memory. */
    OUT_OF_MEMORY: 0x05040005,

    /** Unsupported access to an object. */
    UNSUPPORTED_ACCESS: 0x06010000,

    /** Attempt to read a write only object. */
    WRITE_ONLY: 0x06010001,

    /** Attempt to write a read only object. */
    READ_ONLY: 0x06010002,

    /** Object does not exist. */
    OBJECT_UNDEFINED: 0x06020000,

    /** Object cannot be mapped to the PDO. */
    OBJECT_NOT_MAPPABLE: 0x06040041,

    /** Number and length of object to be mapped exceeds PDO length. */
    MAP_LENGTH: 0x06040042,

    /** General parameter incompatibility reasons. */
    PARAMETER_INCOMPATIBILITY: 0x06040043,

    /** General internal incompatibility in device. */
    DEVICE_INCOMPATIBILITY: 0x06040047,

    /** Access failed due to hardware error. */
    HARDWARE_ERROR: 0x06060000,

    /** Data type does not match: length of service parameter does not match. */
    BAD_LENGTH: 0x06070010,

    /** Data type does not match: length of service parameter too high. */
    DATA_LONG: 0x06070012,

    /** Data type does not match: length of service parameter too short. */
    DATA_SHORT: 0x06070013,

    /** Sub index does not exist. */
    BAD_SUB_INDEX: 0x06090011,

    /** Invalid value for download parameter. */
    BAD_VALUE: 0x06090030,

    /** Value range of parameter written too high. */
    VALUE_HIGH: 0x06090031,

    /** Value range of parameter written too low. */
    VALUE_LOW: 0x06090032,

    /** Maximum value is less than minimum value. */
    RANGE_ERROR: 0x06090036,

    /** Resource not available: SDO connection. */
    SDO_NOT_AVAILBLE: 0x060A0023,

    /** General error. */
    GENERAL_ERROR: 0x08000000,

    /** Data cannot be transferred or stored to application. */
    DATA_TRANSFER: 0x08000020,

    /**
     * Data cannot be transferred or stored to application because of local
     * control
     */
    LOCAL_CONTROL: 0x08000021,

    /**
     * Data cannot be transferred or stored to application because of present
     * device state.
     */
    DEVICE_STATE: 0x08000022,

    /** Object dictionary not present or dynamic generation failed. */
    OD_ERROR: 0x08000023,

    /** No data available. */
    NO_DATA: 0x08000024,
};

/**
 * CANopen SDO 'Client Command Specifier' codes.
 *
 * @enum {number}
 * @see CiA301 'SDO protocols' (§7.2.4.3)
 * @private
 */
const ClientCommand = {
    DOWNLOAD_SEGMENT: 0,
    DOWNLOAD_INITIATE: 1,
    UPLOAD_INITIATE: 2,
    UPLOAD_SEGMENT: 3,
    ABORT: 4,
    BLOCK_UPLOAD: 5,
    BLOCK_DOWNLOAD: 6,
};

/**
 * CANopen SDO 'Server Command Specifier' codes.
 *
 * @enum {number}
 * @see CiA301 'SDO protocols' (§7.2.4.3)
 * @private
 */
const ServerCommand = {
    UPLOAD_SEGMENT: 0,
    DOWNLOAD_SEGMENT: 1,
    UPLOAD_INITIATE: 2,
    DOWNLOAD_INITIATE: 3,
    ABORT: 4,
    BLOCK_DOWNLOAD: 5,
    BLOCK_UPLOAD: 6,
};

module.exports = {
    SdoCode,
    ClientCommand,
    ServerCommand,
};
