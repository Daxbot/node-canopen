/**
 * @file Functions that read and write the PDO communication parameter and
 * the PDO mapping parameter objects of an object dictionary.
 * @author Wilkins White
 * @copyright 2024 Daxbot
 */

const { ObjectType, AccessType, DataType, EdsError } = require('canopen-eds');

/** @import { DataObject } from './data_object' */
/** @import { ObjectDictionary, PdoParameter } from './od' */

/**
 * Get the number of mapping sub-indexes of a new PDO.
 *
 * @param {Array<DataObject>} dataObjects - objects to map.
 * @param {number} [mappingSize] - number of mapping sub-indexes.
 * @returns {number} the number of mapping sub-indexes.
 * @throws {RangeError} if the mapping does not fit.
 * @since 7.0.0
 * @private
 */
function checkMappingSize(dataObjects, mappingSize) {
    const count = dataObjects.length;
    if (mappingSize === undefined)
        mappingSize = Math.max(8, count);

    const valid = Number.isInteger(mappingSize)
        && mappingSize >= 1 && mappingSize <= 0x40;

    if (!valid)
        throw new RangeError('mappingSize must be in range [1-64]');

    if (count > mappingSize) {
        throw new RangeError(`${count} objects do not fit in `
            + `${mappingSize} mapping sub-indexes`);
    }

    return mappingSize;
}

/**
 * Add the mapping parameter of a new PDO.
 *
 * The mapping parameter has more sub-indexes than the PDO maps, so that
 * a master can map more objects with SDO. Sub-index 0 is the number of
 * mapped objects, and each free sub-index is 0.
 *
 * @param {ObjectDictionary} od - the object dictionary.
 * @param {number} index - index of the mapping parameter.
 * @param {string} parameterName - name of the mapping parameter.
 * @param {Array<DataObject>} dataObjects - objects to map.
 * @param {object} options - the options of addReceivePdo() or
 * addTransmitPdo().
 * @since 7.0.0
 * @private
 */
function addPdoMapping(od, index, parameterName, dataObjects, options) {
    const mappingSize = checkMappingSize(
        dataObjects, options.mappingSize);

    const accessType = options.accessType || AccessType.READ_WRITE;
    const mapEntry = od.addEntry(index, {
        objectType: ObjectType.RECORD,
        parameterName,
    });

    for (let i = 1; i <= mappingSize; ++i) {
        const entry = dataObjects[i - 1];
        const value = (entry)
            ? ((entry.index << 16) | (entry.subIndex << 8)
                | (entry.size << 3)) >>> 0
            : 0;

        mapEntry.addSubObject(i, {
            parameterName: `Mapped object ${i}`,
            dataType: DataType.UNSIGNED32,
            accessType,
            defaultValue: value,
        });
    }

    // Sub-index 0 is the number of mapped objects, which can change.
    const sub0 = mapEntry.at(0);
    sub0.accessType = accessType;
    sub0.value = dataObjects.length;
    sub0.defaultValue = dataObjects.length;
}

/**
 * Parse a pair of PDO communication/mapping parameters.
 *
 * @param {ObjectDictionary} od - the object dictionary.
 * @param {number} index - PDO communication parameter index.
 * @returns {PdoParameter | null} parsed PDO data, or null if the PDO
 * is not valid.
 * @throws {EdsError} if a parameter is missing or not supported.
 * @private
 */
function parsePdo(od, index) {
    const commEntry = od.getEntry(index);
    if (!commEntry) {
        index = '0x' + index.toString(16);
        throw new EdsError(`missing communication parameter (${index})`);
    }

    const mapEntry = od.getEntry(index + 0x200);
    if (!mapEntry) {
        index = '0x' + (index + 0x200).toString(16);
        throw new EdsError(`missing mapping parameter (${index})`);
    }

    /* sub-index 1 (mandatory):
     *   bit 0..10      11-bit CAN base frame.
     *   bit 11..28     29-bit CAN extended frame.
     *   bit 29         Frame type.
     *   bit 30         RTR allowed.
     *   bit 31         PDO valid.
     */
    if (commEntry.at(1) === undefined)
        throw new EdsError('missing PDO COB-ID');

    let cobId = commEntry.at(1).value;
    if (!cobId || ((cobId >> 31) & 0x1) === 0x1)
        return null;

    if (((cobId >> 29) & 0x1) === 0x1)
        throw new EdsError('CAN extended frames are not supported');

    const rtrAllowed = ((cobId >> 30) & 0x1) === 0;
    cobId &= 0x7FF;

    /* sub-index 2 (mandatory):
     *   bit 0..7       Transmission type.
     */
    if (commEntry.at(2) === undefined)
        throw new EdsError('missing PDO transmission type');

    const transmissionType = commEntry.at(2).value;

    /* sub-index 3 (optional):
     *   bit 0..15      Inhibit time.
     */
    const inhibitTime = commEntry.at(3) ? commEntry.at(3).value : 0;

    /* sub-index 5 (optional):
     *   bit 0..15      Event timer value.
     */
    const eventTime = commEntry.at(5) ? commEntry.at(5).value : 0;

    /* sub-index 6 (optional):
     *   bit 0..7       SYNC start value.
     */
    const syncStart = commEntry.at(6) ? commEntry.at(6).value : 0;

    const pdo = {
        index,
        pdoNumber: (index & 0x1FF) + 1,
        cobId,
        transmissionType,
        inhibitTime,
        eventTime,
        syncStart,
        rtrAllowed,
        dataObjects: [],
        mapping: [],
        dataSize: 0,
    };

    let bitOffset = 0;

    if (mapEntry.at(0) === undefined)
        throw new EdsError('missing PDO mapping count');

    if (mapEntry.at(0).value === 0xFE)
        throw new EdsError('SAM-MPDO not supported');

    if (mapEntry.at(0).value === 0xFF)
        throw new EdsError('DAM-MPDO not supported');

    if (mapEntry.at(0).value > 0x40) {
        throw new EdsError('invalid PDO mapping value '
            + `(${mapEntry.at(0).value})`);
    }

    for (let i = 1; i <= mapEntry.at(0).value; ++i) {
        if (mapEntry.at(i) === undefined)
            throw new EdsError(`missing PDO mapping entry (${i})`);

        if (mapEntry.at(i).raw.length === 0)
            continue;

        /* sub-index 1+:
         *   bit 0..7       Bit length.
         *   bit 8..15      Sub-index.
         *   bit 16..31     Index.
         */
        const dataLength = mapEntry.at(i).raw.readUInt8(0);
        const dataSubIndex = mapEntry.at(i).raw.readUInt8(1);
        const dataIndex = mapEntry.at(i).raw.readUInt16LE(2);

        let obj = od.getEntry(dataIndex);
        if (obj && obj.subNumber !== undefined)
            obj = obj.at(dataSubIndex);

        // A mapping with no object, for example a dummy mapping to a
        // data type index, is a gap that keeps its place in the PDO.
        pdo.mapping.push({
            object: obj || null,
            bitOffset,
            bitLength: dataLength,
            offset: Math.floor(bitOffset / 8),
            size: Math.ceil(dataLength / 8),
        });

        if (obj)
            pdo.dataObjects.push(obj);

        bitOffset += dataLength;
    }

    pdo.dataSize = Math.ceil(bitOffset / 8);

    return pdo;
}

module.exports = { checkMappingSize, addPdoMapping, parsePdo };
