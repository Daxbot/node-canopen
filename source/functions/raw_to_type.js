const { DataType } = require('canopen-eds');
const { timeToDate } = require('./date');

/** @import { DataValue } from '../object_dictionary' */

/**
 * Convert a Buffer to a string.
 *
 * @param {Buffer} raw - data to convert.
 * @param {'utf8' | 'utf16le'} [encoding] - character encoding (default
 * utf8).
 * @returns {string} converted string.
 * @private
 */
function rawToString(raw, encoding = 'utf8') {
    raw = raw.toString(encoding);

    const end = raw.indexOf('\0');
    if (end !== -1)
        raw = raw.substring(0, end);

    return raw;
}

/**
 * Convert a Buffer object to a Date.
 *
 * @param {Buffer} raw - data to convert.
 * @returns {Date} converted Date.
 * @see CiA301 "Time of day" (§7.1.6.5)
 * @private
 */
function rawToDate(raw) {
    // The top 4 bits of the milliseconds are reserved.
    const ms = raw.readUInt32LE(0) & 0x0FFFFFFF;
    const days = raw.readUInt16LE(4);
    return timeToDate(days, ms);
}

/**
 * Convert a Buffer object to a time difference.
 *
 * @param {Buffer} raw - data to convert.
 * @returns {number} time difference in milliseconds.
 * @see CiA301 "Time difference" (§7.1.6.6)
 * @since 7.0.0
 * @private
 */
function rawToDuration(raw) {
    const ms = raw.readUInt32LE(0) & 0x0FFFFFFF;
    const days = raw.readUInt16LE(4);
    return (days * 8.64e7) + ms;
}

/**
 * Convert a 7 byte Buffer to an integer.
 *
 * @param {Buffer} raw - data to convert.
 * @param {boolean} signed - true for a signed integer.
 * @returns {bigint} converted integer.
 * @since 7.0.0
 * @private
 */
function rawToBigInt56(raw, signed) {
    const data = Buffer.alloc(8);
    raw.copy(data, 0, 0, 7);
    if (signed && (data[6] & 0x80))
        data[7] = 0xFF;

    return signed ? data.readBigInt64LE() : data.readBigUInt64LE();
}

/**
 * Convert a Buffer to a value based on type.
 *
 * @param {Buffer} raw - data to convert.
 * @param {DataType | string | null} type - how to interpret the data: a
 * DataType, or the name of one, for example 'UNSIGNED8'.
 * @param {number} [scaleFactor] - optional multiplier for numeric types.
 * @returns {DataValue} converted data. A TIME_DIFFERENCE gives a number of
 * milliseconds. A type that has no conversion, for example OCTET_STRING,
 * DOMAIN or null, gives the Buffer.
 */
function rawToType(raw, type, scaleFactor=1.0) {
    if (typeof type === 'string')
        type = DataType[type];

    switch (type) {
        case DataType.BOOLEAN:
            return !!raw.readUInt8();
        case DataType.INTEGER8:
            return raw.readInt8() * scaleFactor;
        case DataType.INTEGER16:
            return raw.readInt16LE() * scaleFactor;
        case DataType.INTEGER24:
            return raw.readIntLE(0, 3) * scaleFactor;
        case DataType.INTEGER32:
            return raw.readInt32LE() * scaleFactor;
        case DataType.INTEGER40:
            return raw.readIntLE(0, 5) * scaleFactor;
        case DataType.INTEGER48:
            return raw.readIntLE(0, 6) * scaleFactor;
        case DataType.INTEGER56:
            return rawToBigInt56(raw, true) * BigInt(scaleFactor);
        case DataType.INTEGER64:
            return raw.readBigInt64LE() * BigInt(scaleFactor);
        case DataType.UNSIGNED8:
            return raw.readUInt8() * scaleFactor;
        case DataType.UNSIGNED16:
            return raw.readUInt16LE() * scaleFactor;
        case DataType.UNSIGNED24:
            return raw.readUIntLE(0, 3) * scaleFactor;
        case DataType.UNSIGNED32:
            return raw.readUInt32LE() * scaleFactor;
        case DataType.UNSIGNED40:
            return raw.readUIntLE(0, 5) * scaleFactor;
        case DataType.UNSIGNED48:
            return raw.readUIntLE(0, 6) * scaleFactor;
        case DataType.UNSIGNED56:
            return rawToBigInt56(raw, false) * BigInt(scaleFactor);
        case DataType.UNSIGNED64:
            return raw.readBigUInt64LE() * BigInt(scaleFactor);
        case DataType.REAL32:
            return raw.readFloatLE() * scaleFactor;
        case DataType.REAL64:
            return raw.readDoubleLE() * scaleFactor;
        case DataType.VISIBLE_STRING:
            return rawToString(raw);
        case DataType.UNICODE_STRING:
            // An array of UNSIGNED16
            return rawToString(raw, 'utf16le');
        case DataType.TIME_OF_DAY:
            return rawToDate(raw);
        case DataType.TIME_DIFFERENCE:
            return rawToDuration(raw);
        default:
            return raw;
    }
}

module.exports = rawToType;
