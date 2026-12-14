const { DataType } = require('canopen-eds');
const { dateToTime } = require('./date');

/** @import { DataValue } from '../object_dictionary' */

/**
 * Convert a string to a Buffer.
 *
 * @param {string} value - data to convert.
 * @returns {Buffer} converted Buffer.
 * @private
 */
function stringToRaw(value) {
    let raw = (value) ? Buffer.from(value) : Buffer.alloc(0);

    const end = raw.indexOf('\0');
    if (end !== -1)
        raw = raw.subarray(0, end);

    return raw;
}

/**
 * Convert a Date to a Buffer.
 *
 * @param {Date} value - data to convert.
 * @returns {Buffer} converted Buffer.
 * @private
 */
function dateToRaw(value) {
    const raw = Buffer.alloc(6);
    const { days, ms } = dateToTime(value);
    raw.writeUInt16LE(days, 4);
    raw.writeUInt32LE(ms, 0);
    return raw;
}

/**
 * Convert a time difference to a Buffer.
 *
 * @param {number | bigint | string} value - time difference in
 * milliseconds.
 * @returns {Buffer} converted Buffer.
 * @throws {TypeError} if the value is not a number of milliseconds.
 * @see CiA301 "Time difference" (§7.1.6.6)
 * @since 7.0.0
 * @private
 */
function durationToRaw(value) {
    // Version 6 took a Date. Number() would turn a Date into milliseconds
    // since 1970, which is a wrong time difference with no error.
    const type = typeof value;
    if (type !== 'number' && type !== 'bigint' && type !== 'string') {
        throw new TypeError(
            'TIME_DIFFERENCE takes a number of milliseconds');
    }

    value = Number(value);
    if (Number.isNaN(value)) {
        throw new TypeError(
            'TIME_DIFFERENCE takes a number of milliseconds');
    }

    value = Math.max(0, value);

    const raw = Buffer.alloc(6);
    const days = Math.floor(value / 8.64e7);
    raw.writeUInt32LE(Math.floor(value - (days * 8.64e7)), 0);
    raw.writeUInt16LE(days, 4);
    return raw;
}

/**
 * Convert a value to a Buffer based on type.
 *
 * @param {DataValue | null | undefined} value - data to convert. A
 * TIME_DIFFERENCE takes a number of milliseconds. A value of null or
 * undefined is converted as 0.
 * @param {DataType | string} type - how to interpret the data: a DataType,
 * or the name of one, for example 'UNSIGNED8'.
 * @param {number} [scaleFactor] - optional multiplier for numeric types.
 * @returns {Buffer | undefined} converted Buffer, or undefined if the type
 * has no conversion, for example DOMAIN.
 * @throws {TypeError | RangeError} if the value does not fit the type.
 */
function typeToRaw(value, type, scaleFactor=1.0) {
    if (value === undefined || value === null)
        value = 0;

    if (typeof type === 'string')
        type = DataType[type];

    let raw;
    switch (type) {
        case DataType.BOOLEAN:
            raw = Buffer.from(value ? [1] : [0]);
            break;
        case DataType.INTEGER8:
            raw = Buffer.alloc(1);
            raw.writeInt8(value / scaleFactor);
            break;
        case DataType.UNSIGNED8:
            raw = Buffer.alloc(1);
            raw.writeUInt8(value / scaleFactor);
            break;
        case DataType.INTEGER16:
            raw = Buffer.alloc(2);
            raw.writeInt16LE(value / scaleFactor);
            break;
        case DataType.UNSIGNED16:
            raw = Buffer.alloc(2);
            raw.writeUInt16LE(value / scaleFactor);
            break;
        case DataType.INTEGER24:
            raw = Buffer.alloc(3);
            raw.writeIntLE(value / scaleFactor, 0, 3);
            break;
        case DataType.UNSIGNED24:
            raw = Buffer.alloc(3);
            raw.writeUIntLE(value / scaleFactor, 0, 3);
            break;
        case DataType.INTEGER32:
            raw = Buffer.alloc(4);
            raw.writeInt32LE(value / scaleFactor);
            break;
        case DataType.UNSIGNED32:
            raw = Buffer.alloc(4);
            raw.writeUInt32LE(value / scaleFactor);
            break;
        case DataType.INTEGER40:
            raw = Buffer.alloc(5);
            raw.writeIntLE(value / scaleFactor, 0, 5);
            break;
        case DataType.UNSIGNED40:
            raw = Buffer.alloc(5);
            raw.writeUIntLE(value / scaleFactor, 0, 5);
            break;
        case DataType.INTEGER48:
            raw = Buffer.alloc(6);
            raw.writeIntLE(value / scaleFactor, 0, 6);
            break;
        case DataType.UNSIGNED48:
            raw = Buffer.alloc(6);
            raw.writeUIntLE(value / scaleFactor, 0, 6);
            break;
        case DataType.INTEGER56:
            if (typeof value !== 'bigint')
                value = BigInt(value);

            value /= BigInt(scaleFactor);
            if (value < -(1n << 55n) || value >= (1n << 55n))
                throw new RangeError('value is out of range for INTEGER56');

            raw = Buffer.alloc(8);
            raw.writeBigInt64LE(value);
            raw = raw.subarray(0, 7);
            break;
        case DataType.INTEGER64:
            if (typeof value !== 'bigint')
                value = BigInt(value);

            raw = Buffer.alloc(8);
            raw.writeBigInt64LE(value / BigInt(scaleFactor));
            break;
        case DataType.UNSIGNED56:
            if (typeof value !== 'bigint')
                value = BigInt(value);

            value /= BigInt(scaleFactor);
            if (value < 0n || value >= (1n << 56n))
                throw new RangeError('value is out of range for UNSIGNED56');

            raw = Buffer.alloc(8);
            raw.writeBigUInt64LE(value);
            raw = raw.subarray(0, 7);
            break;
        case DataType.UNSIGNED64:
            if (typeof value !== 'bigint')
                value = BigInt(value);

            raw = Buffer.alloc(8);
            raw.writeBigUInt64LE(value / BigInt(scaleFactor));
            break;
        case DataType.REAL32:
            raw = Buffer.alloc(4);
            raw.writeFloatLE(value / scaleFactor);
            break;
        case DataType.REAL64:
            raw = Buffer.alloc(8);
            raw.writeDoubleLE(value / scaleFactor);
            break;
        case DataType.VISIBLE_STRING:
            raw = stringToRaw(value);
            break;
        case DataType.OCTET_STRING:
            raw = (value) ? Buffer.from(value) : Buffer.alloc(0);
            break;
        case DataType.UNICODE_STRING:
            // An array of UNSIGNED16
            if (Buffer.isBuffer(value))
                raw = value;
            else
                raw = (value) ? Buffer.from(value, 'utf16le') : Buffer.alloc(0);
            break;
        case DataType.TIME_OF_DAY:
            raw = dateToRaw(value);
            break;
        case DataType.TIME_DIFFERENCE:
            raw = durationToRaw(value);
            break;
    }

    return raw;
}

module.exports = typeToRaw;
