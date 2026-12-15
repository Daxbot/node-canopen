/**
 * @file Functions that read the SDO server parameter and the SDO client
 * parameter objects of an object dictionary.
 * @author Wilkins White
 * @copyright 2024 Daxbot
 */

const { EdsError } = require('canopen-eds');

/** @import { DataObject } from './data_object' */
/** @import { SdoParameter } from './od' */

/**
 * Parse an SDO client/server parameter object.
 *
 * @param {DataObject} entry - entry to parse.
 * @returns {null | Array<number>} [ COB-ID client to server, COB-ID
 * server to client, node-ID ], or null if the SDO is not valid.
 * @since 6.0.0
 * @private
 */
function parseSdoParameter(entry) {
    if (entry.subNumber === undefined)
        return null;

    const result = [];

    const subObj1 = entry.at(1);
    if (!subObj1)
        return null;

    const subObj2 = entry.at(2);
    if (!subObj2)
        return null;

    // Bit 31 is set when the SDO does not exist. A COB-ID of 0 is NMT,
    // so it also means that the SDO is not in use.
    const cobIdRx = subObj1.value;
    const cobIdTx = subObj2.value;
    if (!cobIdRx || !cobIdTx)
        return null;

    if (((cobIdRx >>> 31) & 0x1) === 0x1
        || ((cobIdTx >>> 31) & 0x1) === 0x1)
        return null;

    if (((cobIdRx >> 29) & 0x1) === 0x1
        || ((cobIdTx >> 29) & 0x1) === 0x1)
        throw new EdsError('CAN extended frames are not supported');

    result[0] = cobIdRx & 0x7FF;
    result[1] = cobIdTx & 0x7FF;

    const subObj3 = entry.at(3);
    result[2] = subObj3 ? subObj3.value : 0;

    return result;
}

/**
 * Parse an SDO server parameter object (0x1200..0x127F).
 *
 * @param {DataObject} entry - entry to parse.
 * @returns {null | SdoParameter} parsed data, or null if the SDO is
 * not valid.
 * @since 7.0.0
 * @private
 */
function parseSdoServerParameter(entry) {
    const result = parseSdoParameter(entry);
    if (!result)
        return null;

    return {
        index: entry.index,
        sdoNumber: entry.index - 0x1200 + 1,
        cobIdRx: result[0],
        cobIdTx: result[1],
        nodeId: result[2],
    };
}

/**
 * Parse an SDO client parameter object (0x1280..0x12FF).
 *
 * @param {DataObject} entry - entry to parse.
 * @returns {null | SdoParameter} parsed data, or null if the SDO is
 * not valid.
 * @since 7.0.0
 * @private
 */
function parseSdoClientParameter(entry) {
    const result = parseSdoParameter(entry);
    if (!result)
        return null;

    return {
        index: entry.index,
        sdoNumber: entry.index - 0x1280 + 1,
        cobIdTx: result[0],
        cobIdRx: result[1],
        nodeId: result[2],
    };
}

module.exports = { parseSdoServerParameter, parseSdoClientParameter };
