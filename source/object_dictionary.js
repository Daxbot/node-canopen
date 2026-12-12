/**
 * @file Implements a CANopen Object Dictionary (OD)
 * @author Wilkins White
 * @copyright 2024 Daxbot
 */

// External modules
const EventEmitter = require('events');
const path = require('path');
const fs = require('fs');

const { ObjectType, AccessType, DataType, Eds, EdsError, parseEds } = require('canopen-eds');
const { parseXdd } = require('canopen-xdd');

// Local modules
const rawToType = require('./functions/raw_to_type');
const typeToRaw = require('./functions/type_to_raw');

/** @import { EdsFileInfo, EdsDeviceInfo, EdsDeviceComissioning } from 'canopen-eds' */

/**
 * The value of a data object. The data type of the object gives the type
 * of the value:
 * - boolean for BOOLEAN.
 * - number for the integer types up to 48 bits, for the REAL types and for
 *   TIME_DIFFERENCE (milliseconds).
 * - bigint for the integer types of 56 and 64 bits.
 * - string for VISIBLE_STRING and UNICODE_STRING.
 * - Date for TIME_OF_DAY.
 * - Buffer for OCTET_STRING, DOMAIN and all other types.
 *
 * @typedef {number | bigint | string | boolean | Date | Buffer} DataValue
 */

/**
 * The data to create a {@link DataObject}.
 *
 * @typedef {object} DataObjectData
 * @property {string} parameterName - name of the data object.
 * @property {ObjectType} [objectType] - object type (default VAR).
 * @property {DataType} [dataType] - data type. It is mandatory for the
 * object types VAR and DEFTYPE, and for a compact ARRAY or RECORD. The
 * default for a DOMAIN is the data type DOMAIN.
 * @property {AccessType} [accessType] - access restrictions (default
 * READ_WRITE).
 * @property {number} [lowLimit] - minimum value.
 * @property {number} [highLimit] - maximum value.
 * @property {boolean} [pdoMapping] - enable PDO mapping (default false).
 * @property {boolean} [compactSubObj] - use the compact sub-object format.
 * Only an ARRAY, a RECORD or a DEFSTRUCT can have it.
 * @property {number | bigint | string | boolean | Date} [defaultValue] -
 * default value. A string can have a $NODEID term, for example
 * "$NODEID+0x600".
 * @property {number} [scaleFactor] - multiplier for numeric types.
 * @property {number} [objFlags] - object flags.
 * @see CiA306 "Object descriptions" (§4.6.3)
 */

/**
 * The flags of object 0x1001 (Error register).
 *
 * @typedef {object} ErrorRegisterFlags
 * @property {boolean} [generic] - generic error.
 * @property {boolean} [current] - current error.
 * @property {boolean} [voltage] - voltage error.
 * @property {boolean} [temperature] - temperature error.
 * @property {boolean} [communication] - communication error.
 * @property {boolean} [device] - device profile specific error.
 * @property {boolean} [manufacturer] - manufacturer specific error.
 * @see CiA301 "Object 1001h: Error register" (§7.5.2.2)
 */

/**
 * The identity of a device, from object 0x1018 (Identity object). The four
 * values together are the LSS address of the device.
 *
 * @typedef {object} Identity
 * @property {number} vendorId - vendor-ID.
 * @property {number} productCode - product code.
 * @property {number} revisionNumber - revision number.
 * @property {number} serialNumber - serial number.
 * @see CiA301 "Object 1018h: Identity object" (§7.5.2.19)
 */

/**
 * The parameters of one SDO, from an SDO server parameter object
 * (0x1200..0x127F) or an SDO client parameter object (0x1280..0x12FF).
 *
 * @typedef {object} SdoParameter
 * @property {number} index - index of the parameter object.
 * @property {number} sdoNumber - SDO number [1-128].
 * @property {number} cobIdTx - COB-ID of the messages that this device
 * sends.
 * @property {number} cobIdRx - COB-ID of the messages that this device
 * receives.
 * @property {number} nodeId - node-ID of the other device of the SDO. For
 * an SDO server parameter object, 0 means any SDO client.
 */

/**
 * The data to create an RPDO or a TPDO.
 *
 * @typedef {object} PdoData
 * @property {number | string} cobId - COB-ID used by the PDO. A string with
 * a $NODEID term, for example "$NODEID+0x180", follows the node-ID of the
 * device, and an EDS file gets the formula. Such a COB-ID is always saved as
 * the default value.
 * @property {number} [transmissionType] - transmission type (default 254).
 * @property {number} [inhibitTime] - minimum time between PDOs in
 * multiples of 100 μs (default 0).
 * @property {number} [eventTime] - longest time between PDOs in ms
 * (default 0). Only a TPDO uses it.
 * @property {number} [syncStart] - SYNC counter value that starts a
 * synchronous TPDO (default 0). Only a TPDO uses it.
 * @property {Array<DataObject>} dataObjects - objects to map.
 */

/**
 * One mapped object of a PDO.
 *
 * @typedef {object} PdoMapping
 * @property {DataObject | null} object - the mapped object, or null for a
 * gap, for example a dummy mapping.
 * @property {number} bitOffset - position of the data in the PDO in bits.
 * @property {number} bitLength - size of the data in bits.
 * @property {number} offset - position of the first byte of the data in the
 * PDO, the same as Math.floor(bitOffset / 8).
 * @property {number} size - number of bytes that the data uses, the same
 * as Math.ceil(bitLength / 8).
 */

/**
 * A PDO that is valid, as its communication parameter and its mapping
 * parameter give it.
 *
 * @typedef {object} PdoParameter
 * @property {number} index - index of the communication parameter.
 * @property {number} pdoNumber - PDO number [1-512].
 * @property {number} cobId - COB-ID used by the PDO.
 * @property {number} transmissionType - transmission type.
 * @property {number} inhibitTime - minimum time between PDOs in multiples
 * of 100 μs.
 * @property {number} eventTime - longest time between PDOs in ms.
 * @property {number} [syncStart] - SYNC counter value that starts a
 * synchronous TPDO. An RPDO does not have it.
 * @property {boolean} [rtrAllowed] - true if a remote frame (RTR) can
 * request the TPDO (bit 30 of the COB-ID is 0). An RPDO does not have it.
 * @property {Array<DataObject>} dataObjects - mapped objects, without the
 * gaps.
 * @property {Array<PdoMapping>} mapping - one item for each mapped object
 * or gap.
 * @property {number} dataSize - size of the PDO data in bytes.
 */

/**
 * Copy a model object. A model holds only plain objects, arrays and
 * primitive values.
 *
 * @param {*} value - the value to copy.
 * @returns {*} the copy.
 * @private
 */
function copyModel(value) {
    if (Array.isArray(value))
        return value.map(copyModel);

    if (value !== null && typeof value === 'object') {
        const copy = {};
        for (const [key, item] of Object.entries(value))
            copy[key] = copyModel(item);

        return copy;
    }

    return value;
}

/**
 * The integer data types that a JavaScript number cannot hold. Their values
 * are bigint.
 *
 * @type {Set<DataType>}
 * @private
 */
const BIGINT_TYPES = new Set([
    DataType.INTEGER56, DataType.INTEGER64,
    DataType.UNSIGNED56, DataType.UNSIGNED64,
]);

/**
 * The integer data types.
 *
 * @type {Set<DataType>}
 * @private
 */
const INTEGER_TYPES = new Set([
    DataType.INTEGER8, DataType.INTEGER16, DataType.INTEGER24,
    DataType.INTEGER32, DataType.INTEGER40, DataType.INTEGER48,
    DataType.UNSIGNED8, DataType.UNSIGNED16, DataType.UNSIGNED24,
    DataType.UNSIGNED32, DataType.UNSIGNED40, DataType.UNSIGNED48,
    ...BIGINT_TYPES,
]);

/**
 * Parse an integer as CiA 306 writes it: decimal, hexadecimal with a 0x
 * prefix, or octal with a leading 0. For example 10, 0xA and 012 are the
 * same number. A sign can come first.
 *
 * @param {string} text - the integer text.
 * @returns {bigint | null} the integer, or null if the text is not an
 * integer.
 * @see CiA306 "Entry value interpretation" (§4.3)
 * @private
 */
function parseEdsInteger(text) {
    const match = String(text).trim()
        .match(/^([+-]?)\s*(0x[0-9a-f]+|0[0-7]*|[1-9][0-9]*)$/i);

    if (!match)
        return null;

    let digits = match[2];
    if (/^0[0-7]+$/.test(digits))
        digits = '0o' + digits.slice(1);

    const value = BigInt(digits);
    return (match[1] === '-') ? -value : value;
}

/**
 * Convert the text of a value in an EDS file to a value of the data type.
 *
 * - An integer can be decimal, hexadecimal or octal. A BOOLEAN is an
 *   integer, 0 for false. The text "true" and "false" is also accepted.
 * - An OCTET_STRING or a DOMAIN is a sequence of hexadecimal bytes with no
 *   0x prefix, for example 01a1053c. Other text is kept as the characters.
 * - A value with a $NODEID term is kept as text. See resolveDefault.
 *
 * A value that is not text is returned as it is.
 *
 * @param {*} text - the value from the model.
 * @param {DataType} dataType - data type of the object.
 * @returns {*} the value, or undefined for empty text.
 * @see CiA306 "Entry value interpretation" (§4.3)
 * @private
 */
function parseEdsValue(text, dataType) {
    if (typeof text !== 'string')
        return text;

    const trimmed = text.trim();
    if (trimmed === '')
        return undefined;

    if (/\$NODEID/i.test(trimmed))
        return trimmed;

    if (dataType === DataType.BOOLEAN) {
        if (/^true$/i.test(trimmed))
            return true;
        if (/^false$/i.test(trimmed))
            return false;

        const value = parseEdsInteger(trimmed);
        return (value === null) ? text : value !== 0n;
    }

    if (INTEGER_TYPES.has(dataType)) {
        const value = parseEdsInteger(trimmed);
        if (value === null)
            return text;

        return BIGINT_TYPES.has(dataType) ? value : Number(value);
    }

    if (dataType === DataType.REAL32 || dataType === DataType.REAL64) {
        const value = Number(trimmed);
        return Number.isNaN(value) ? text : value;
    }

    if (dataType === DataType.OCTET_STRING || dataType === DataType.DOMAIN) {
        if (/^([0-9a-f]{2})*$/i.test(trimmed))
            return Buffer.from(trimmed, 'hex');

        return Buffer.from(text);
    }

    return text;
}

/**
 * Convert a value of a data object to the text of an EDS file. This is the
 * reverse of parseEdsValue.
 *
 * @param {*} value - the value.
 * @param {DataType} dataType - data type of the object.
 * @returns {string} the text.
 * @see CiA306 "Entry value interpretation" (§4.3)
 * @private
 */
function formatEdsValue(value, dataType) {
    if (dataType === DataType.BOOLEAN) {
        if (typeof value === 'string')
            value = parseEdsValue(value, dataType);

        if (typeof value !== 'string')
            return value ? '1' : '0';
    }

    if (Buffer.isBuffer(value))
        return value.toString('hex');

    if (value instanceof Date)
        return value.toISOString();

    return String(value);
}

/**
 * Return true if two values of a data object are equal.
 *
 * @param {*} a - first value.
 * @param {*} b - second value.
 * @returns {boolean} true if the values are equal.
 * @private
 */
function sameValue(a, b) {
    if (Buffer.isBuffer(a) && Buffer.isBuffer(b))
        return a.equals(b);

    return a === b;
}

/**
 * Replace the $NODEID term of a default value with the node id.
 *
 * A default value can be a sum of integers and one $NODEID term, for example
 * "$NODEID+0x600". A value that has no $NODEID term is returned as it is.
 *
 * @param {*} value - default value.
 * @param {number} nodeId - node id, or 0 if the node has no id.
 * @returns {*} the default value to convert to raw data.
 * @see CiA306 "Object descriptions" (§4.6.3)
 * @private
 */
function resolveDefault(value, nodeId) {
    if (typeof value !== 'string' || !/\$NODEID/i.test(value))
        return value;

    let sum = 0;
    for (const term of value.split('+')) {
        if (/^\s*\$NODEID\s*$/i.test(term)) {
            sum += nodeId || 0;
            continue;
        }

        const integer = parseEdsInteger(term);
        sum += (integer === null) ? NaN : Number(integer);
    }

    if (Number.isNaN(sum))
        throw new EdsError(`bad default value (${value})`);

    return sum;
}

/**
 * Return true if a value looks like a canopen-eds model object.
 *
 * @param {*} value - value to test.
 * @returns {boolean} true if value has an objects map.
 * @private
 */
function isModel(value) {
    return value !== null && typeof value === 'object'
        && value.objects !== null && typeof value.objects === 'object';
}

/**
 * Convert the LowLimit or HighLimit text of a model entry to a number.
 *
 * A limit that is not a number, for example a $NODEID formula, gives
 * undefined, and the entry then has no limit.
 *
 * @param {string | number} [limit] - limit from the model.
 * @returns {number | undefined} the limit, or undefined.
 * @private
 */
function parseLimit(limit) {
    if (typeof limit !== 'string')
        return limit ?? undefined;

    // An integer can be hexadecimal or octal (CiA 306). Any other text,
    // for example the limit of a REAL, is read as a number.
    const integer = parseEdsInteger(limit);
    const value = (integer !== null)
        ? Number(integer)
        : Number(limit.trim() || NaN);

    return Number.isNaN(value) ? undefined : value;
}

/**
 * Convert the Factor text of a model entry to a scale factor.
 *
 * @param {string | number} [factor] - factor from the model.
 * @returns {number | undefined} the scale factor, or undefined if there is
 * none or it is not a number that is not 0.
 * @private
 */
function parseFactor(factor) {
    if (factor === undefined || factor === null || factor === '')
        return undefined;

    const value = Number(factor);
    return (Number.isFinite(value) && value !== 0) ? value : undefined;
}

/**
 * Convert an entry of a canopen-eds model to {@link DataObject} creation data.
 *
 * The model has fields that DataObject does not accept for every object type,
 * for example pdoMapping on a DOMAIN. This function passes only the fields
 * that apply to the object type, and leaves out fields that are not set.
 *
 * The default value is converted from the text of the EDS file to a value of
 * the data type (see parseEdsValue). The Factor key gives the scale factor.
 *
 * @param {object} entry - model entry.
 * @returns {DataObjectData} DataObject creation data.
 * @private
 */
function modelToEntry(entry) {
    const objectType = entry.objectType || ObjectType.VAR;
    const data = {
        parameterName: entry.parameterName,
        objectType,
        objFlags: entry.objFlags,
    };

    switch (objectType) {
        case ObjectType.DEFTYPE:
        case ObjectType.VAR:
            data.dataType = entry.dataType;
            data.accessType = entry.accessType;
            data.defaultValue = parseEdsValue(
                entry.defaultValue, entry.dataType);
            data.pdoMapping = entry.pdoMapping;
            data.lowLimit = parseLimit(entry.lowLimit);
            data.highLimit = parseLimit(entry.highLimit);
            data.scaleFactor = parseFactor(entry.factor);
            break;
        case ObjectType.DOMAIN:
            data.dataType = entry.dataType;
            data.accessType = entry.accessType;
            data.defaultValue = parseEdsValue(
                entry.defaultValue, entry.dataType || DataType.DOMAIN);
            break;
        case ObjectType.DEFSTRUCT:
        case ObjectType.ARRAY:
        case ObjectType.RECORD:
            if (entry.compactSubObj) {
                data.compactSubObj = entry.compactSubObj;
                data.dataType = entry.dataType;
                data.accessType = entry.accessType;
                data.defaultValue = parseEdsValue(
                    entry.defaultValue, entry.dataType);
                data.pdoMapping = entry.pdoMapping;
            }
            break;
    }

    for (const [key, value] of Object.entries(data)) {
        if (value === undefined)
            delete data[key];
    }

    return data;
}

/**
 * Convert a {@link DataObject} to an entry of a canopen-eds model.
 *
 * The fields of the original model entry that DataObject does not use, for
 * example storageLocation, are kept.
 *
 * For a DCF file, the ParameterValue is the current value of the object. An
 * object that has its default value gets no ParameterValue.
 *
 * @param {DataObject} obj - the DataObject to convert.
 * @param {object} [original] - the model entry that obj was loaded from.
 * @param {boolean} [dcf] - true to write the ParameterValue of a DCF file.
 * @returns {object} model entry.
 * @private
 */
function entryToModel(obj, original = {}, dcf = false) {
    const entry = copyModel(original);
    delete entry.subObjects;

    entry.parameterName = obj.parameterName;
    entry.objectType = obj.objectType;

    for (const key of ['dataType', 'accessType', 'pdoMapping', 'objFlags',
        'compactSubObj']) {
        if (obj[key] !== undefined)
            entry[key] = obj[key];
    }

    // Keep the text of the default value from the model if the value did
    // not change, so that its form (0x0001) stays the same. A BOOLEAN, an
    // OCTET_STRING and a DOMAIN are always written again, because an old
    // file can have them in a form that CiA 306 does not permit ("true", or
    // the characters of an octet string).
    if (obj.defaultValue !== undefined) {
        const rewrite = obj.dataType === DataType.BOOLEAN
            || obj.dataType === DataType.OCTET_STRING
            || obj.dataType === DataType.DOMAIN;

        const originalValue = parseEdsValue(
            original.defaultValue, obj.dataType);

        if (rewrite || !sameValue(originalValue, obj.defaultValue)) {
            entry.defaultValue = formatEdsValue(
                obj.defaultValue, obj.dataType);
        }
    }

    // CiA 306 has no key for the scale factor. canopen-eds keeps the
    // python-canopen key Factor in the factor field.
    if (obj.scaleFactor !== undefined
        && obj.scaleFactor !== parseFactor(original.factor))
        entry.factor = String(obj.scaleFactor);

    if (dcf && obj.objectType === ObjectType.VAR && Buffer.isBuffer(obj.raw)) {
        // Keep the text of the ParameterValue from the model if the value
        // did not change.
        const originalRaw = parameterRaw(obj,
            parseEdsValue(original.parameterValue, obj.dataType));

        if (!originalRaw || !originalRaw.equals(obj.raw)) {
            if (obj.raw.equals(obj._defaultRaw())) {
                delete entry.parameterValue;
            }
            else {
                entry.parameterValue = formatEdsValue(
                    rawToType(obj.raw, obj.dataType), obj.dataType);
            }
        }
    }

    // Keep the text of a limit from the model, because parseLimit can lose
    // its form (0x80) or drop it ($NODEID+0x80).
    for (const key of ['lowLimit', 'highLimit']) {
        if (obj[key] !== undefined && obj[key] !== parseLimit(original[key]))
            entry[key] = String(obj[key]);
    }

    return entry;
}

/**
 * Set the value that a setter gives to a data object.
 *
 * A string with a $NODEID term, for example "$NODEID+0x180", becomes the
 * default value, also without saveDefault, and the value follows the
 * node-ID. An EDS file then gets the formula.
 *
 * @param {DataObject} obj - the data object.
 * @param {number | string} value - the value, or a $NODEID formula.
 * @param {boolean} [saveDefault] - save the value as the default value.
 * @private
 */
function setInitialValue(obj, value, saveDefault) {
    if (typeof value === 'string' && /\$NODEID/i.test(value)) {
        obj.defaultValue = value;
        obj.raw = obj._defaultRaw();
        return;
    }

    obj.value = value;
    if (saveDefault)
        obj.defaultValue = value;
}

/**
 * Get the raw value of a ParameterValue of a DCF file.
 *
 * @param {DataObject} obj - the data object.
 * @param {*} value - the ParameterValue, as parseEdsValue gives it.
 * @returns {Buffer | undefined} the raw value, or undefined if there is no
 * ParameterValue.
 * @private
 */
function parameterRaw(obj, value) {
    if (value === undefined || value === null)
        return undefined;

    const raw = typeToRaw(resolveDefault(value, obj._nodeId), obj.dataType);
    if (raw)
        return raw;

    // A type that has no conversion, for example DOMAIN, has its data in
    // a Buffer.
    return Buffer.isBuffer(value) ? value : Buffer.alloc(0);
}

/**
 * Set the value of a data object from the ParameterValue of a DCF file.
 * An entry that has no ParameterValue keeps its default value. The object
 * keeps the ParameterValue, and a reset restores it.
 *
 * @param {DataObject} obj - the data object.
 * @param {object} entry - its model entry.
 * @see CiA306 "Parameter value in standard description" (§5.3.1)
 * @private
 */
function applyParameterValue(obj, entry) {
    if (obj.objectType !== ObjectType.VAR)
        return;

    const value = parseEdsValue(entry.parameterValue, obj.dataType);
    if (value === undefined)
        return;

    obj.raw = parameterRaw(obj, value);
    obj._parameterValue = value;
}

/**
 * Load sub-index 0 of an ARRAY or a RECORD from its model entry.
 *
 * The value in the file is used, also if it is less than the highest
 * sub-index. For a PDO mapping, for example, it is the number of mapped
 * objects. If the file has no value, sub-index 0 keeps the highest
 * sub-index. The name and the access type of the file are kept.
 *
 * @param {DataObject} sub0 - sub-index 0.
 * @param {object} entry - its model entry.
 * @private
 */
function loadSubIndex0(sub0, entry) {
    if (entry.parameterName)
        sub0.parameterName = entry.parameterName;

    if (entry.accessType !== undefined)
        sub0.accessType = entry.accessType;

    const value = parseEdsValue(entry.defaultValue, DataType.UNSIGNED8);
    if (typeof value === 'number') {
        sub0.defaultValue = value;
        sub0.value = value;
    }

    applyParameterValue(sub0, entry);
}

/**
 * The events of DataObject. Each property gives the arguments of the
 * listener of one event.
 *
 * @typedef {object} DataObjectEvents
 * @property {Parameters<function(DataObject): void>} update -
 * DataObject#update.
 */

/**
 * A CANopen Data Object.
 *
 * DataObjects should not be created directly, use {@link ObjectDictionary#addEntry} or
 * {@link ObjectDictionary#addSubEntry} instead.
 *
 * @fires DataObject#update
 * @see CiA306 "Object descriptions" (§4.6.3)
 * @augments {EventEmitter<DataObjectEvents>}
 */
class DataObject extends EventEmitter {
    /**
     * @param {string} key - object index key (e.g., 1018sub3)
     * @param {DataObjectData | DataObject} data - creation data, or a
     * DataObject to copy the creation data from.
     * @param {number} [nodeId] - node id that replaces $NODEID in a default
     * value.
     * @throws {EdsError} if the creation data is not valid for the object
     * type.
     */
    constructor(key, data, nodeId = 0) {
        super();

        // subNumber is a computed getter, so do not copy it.
        const rest = { ...data };
        delete rest.subNumber;
        Object.assign(this, rest);

        // Object.assign sets the properties below. Each statement has no
        // effect when the code runs. It gives the name and the type of the
        // property to the documentation tools.

        /**
         * Name of the data object.
         *
         * @type {string}
         */
        this.parameterName;

        /**
         * Object type.
         *
         * @type {ObjectType}
         */
        this.objectType;

        /**
         * Data type, or undefined for an ARRAY or a RECORD that is not
         * compact.
         *
         * @type {DataType | undefined}
         */
        this.dataType;

        /**
         * Access restrictions, or undefined for an ARRAY or a RECORD that
         * is not compact.
         *
         * @type {AccessType | undefined}
         */
        this.accessType;

        /**
         * Minimum value, or undefined if there is no limit.
         *
         * @type {number | undefined}
         */
        this.lowLimit;

        /**
         * Maximum value, or undefined if there is no limit.
         *
         * @type {number | undefined}
         */
        this.highLimit;

        /**
         * True if the object can be mapped to a PDO.
         *
         * @type {boolean | undefined}
         */
        this.pdoMapping;

        /**
         * True if the object uses the compact sub-object format.
         *
         * @type {boolean | undefined}
         */
        this.compactSubObj;

        /**
         * Default value, or undefined if there is none. A string can have a
         * $NODEID term.
         *
         * @type {number | bigint | string | boolean | Date | undefined}
         */
        this.defaultValue;

        /**
         * Multiplier for numeric types. The value is the raw data
         * multiplied by the scale factor. Undefined means 1.
         *
         * @type {number | undefined}
         */
        this.scaleFactor;

        /**
         * Object flags.
         *
         * @type {number | undefined}
         */
        this.objFlags;

        /**
         * The entry that this sub-entry belongs to, or null for an entry.
         *
         * @type {DataObject | null}
         */
        this.parent;
        Object.defineProperty(this, 'parent', {
            value: null,
            writable: true,
            enumerable: false,
            configurable: true,
        });

        Object.defineProperty(this, '_nodeId', {
            value: nodeId || 0,
            writable: true,
            enumerable: false,
            configurable: true,
        });

        /**
         * Object index key, for example 1018 for an entry and 1018sub3 for
         * a sub-entry.
         *
         * @type {string}
         */
        this.key = key;
        if (this.key === undefined)
            throw new ReferenceError('key must be defined');

        if (this.parameterName === undefined)
            throw new EdsError('parameterName is mandatory for DataObject');

        if (this.objectType === undefined)
            this.objectType = ObjectType.VAR;

        switch (this.objectType) {
            case ObjectType.DEFTYPE:
            case ObjectType.VAR:
                // Mandatory data
                if (this.dataType === undefined) {
                    throw new EdsError('dataType is mandatory for type '
                        + this.objectTypeString);
                }

                if (this.compactSubObj !== undefined) {
                    throw new EdsError('compactSubObj is not supported for type '
                        + this.objectTypeString);
                }

                // Optional data
                if (this.accessType === undefined)
                    this.accessType = AccessType.READ_WRITE;

                if (this.pdoMapping === undefined)
                    this.pdoMapping = false;

                // Check limits
                if (this.highLimit !== undefined
                    && this.lowLimit !== undefined) {
                    if (this.highLimit < this.lowLimit)
                        throw new EdsError('highLimit may not be less lowLimit');
                }

                // Create raw data buffer
                /** @private */
                this._raw = this._defaultRaw();
                break;
            case ObjectType.DEFSTRUCT:
            case ObjectType.ARRAY:
            case ObjectType.RECORD:
                if (this.compactSubObj) {
                    // Mandatory data
                    if (this.dataType === undefined) {
                        throw new EdsError('dataType is mandatory for compact type '
                            + this.objectTypeString);
                    }

                    // Optional data
                    if (this.accessType === undefined)
                        this.accessType = AccessType.READ_WRITE;

                    if (this.pdoMapping === undefined)
                        this.pdoMapping = false;
                }
                else {
                    // Not supported data
                    if (this.dataType !== undefined) {
                        throw new EdsError('dataType is not supported for type '
                            + this.objectTypeString);
                    }

                    if (this.accessType !== undefined) {
                        throw new EdsError('accessType is not supported for type '
                            + this.objectTypeString);
                    }

                    if (this.defaultValue !== undefined) {
                        throw new EdsError('defaultValue is not supported for type '
                            + this.objectTypeString);
                    }

                    if (this.pdoMapping !== undefined) {
                        throw new EdsError('pdoMapping is not supported for type '
                            + this.objectTypeString);
                    }

                    if (this.lowLimit !== undefined) {
                        throw new EdsError('lowLimit is not supported for type '
                            + this.objectTypeString);
                    }

                    if (this.highLimit !== undefined) {
                        throw new EdsError('highLimit is not supported for type '
                            + this.objectTypeString);
                    }
                }

                // Create sub-objects map
                /** @private */
                this._subObjects = new Map();
                Object.defineProperty(this, '_subObjects', {
                    enumerable: false
                });

                // Store max sub index at index 0
                this.addSubObject(0, {
                    parameterName: 'Max sub-index',
                    objectType: ObjectType.VAR,
                    dataType: DataType.UNSIGNED8,
                    accessType: AccessType.READ_ONLY,
                });

                break;

            case ObjectType.DOMAIN:
                // Not supported data
                if (this.pdoMapping !== undefined) {
                    throw new EdsError('pdoMapping is not supported for type '
                        + this.objectTypeString);
                }

                if (this.lowLimit !== undefined) {
                    throw new EdsError('lowLimit is not supported for type '
                        + this.objectTypeString);
                }

                if (this.highLimit !== undefined) {
                    throw new EdsError('highLimit is not supported for type '
                        + this.objectTypeString);
                }

                if (this.compactSubObj !== undefined) {
                    throw new EdsError('compactSubObj is not supported for type '
                        + this.objectTypeString);
                }

                // Optional data
                if (this.dataType === undefined)
                    this.dataType = DataType.DOMAIN;

                if (this.accessType === undefined)
                    this.accessType = AccessType.READ_WRITE;

                // A new DOMAIN has no data. An upload gives 0 bytes.
                this._raw = this._defaultRaw();
                break;

            default:
                throw new EdsError(
                    `objectType not supported (${this.objectType})`);
        }
    }

    /**
     * The ParameterValue of a DCF file, which is the configured value of
     * the object, or undefined if the object has none. As for the default
     * value, the scale factor is not applied.
     *
     * @type {DataValue | undefined}
     * @see CiA306 "Parameter value in standard description" (§5.3.1)
     * @since 7.0.0
     */
    get parameterValue() {
        if (this._parameterValue === undefined
            || this._parameterValue === null)
            return undefined;

        return resolveDefault(this._parameterValue, this._nodeId);
    }

    /**
     * The ObjectDictionary index.
     *
     * @type {number}
     */
    get index() {
        return parseInt(this.key.split('sub')[0], 16);
    }

    /**
     * The ObjectDictionary subIndex.
     *
     * @type {number | null}
     */
    get subIndex() {
        const key = this.key.split('sub');
        if (key.length < 2)
            return null;

        return parseInt(key[1], 16);
    }

    /**
     * The object type as a string.
     *
     * @type {string}
     */
    get objectTypeString() {
        switch (this.objectType) {
            case ObjectType.NULL:
                return 'NULL';
            case ObjectType.DOMAIN:
                return 'DOMAIN';
            case ObjectType.DEFTYPE:
                return 'DEFTYPE';
            case ObjectType.DEFSTRUCT:
                return 'DEFSTRUCT';
            case ObjectType.VAR:
                return 'VAR';
            case ObjectType.ARRAY:
                return 'ARRAY';
            case ObjectType.RECORD:
                return 'RECORD';
            default:
                return 'UNKNOWN';
        }
    }

    /**
     * The data type as a string.
     *
     * @type {string}
     */
    get dataTypeString() {
        switch (this.dataType) {
            case DataType.BOOLEAN:
                return 'BOOLEAN';
            case DataType.INTEGER8:
                return 'INTEGER8';
            case DataType.INTEGER16:
                return 'INTEGER16';
            case DataType.INTEGER32:
                return 'INTEGER32';
            case DataType.UNSIGNED8:
                return 'UNSIGNED8';
            case DataType.UNSIGNED16:
                return 'UNSIGNED16';
            case DataType.UNSIGNED32:
                return 'UNSIGNED32';
            case DataType.REAL32:
                return 'REAL32';
            case DataType.VISIBLE_STRING:
                return 'VISIBLE_STRING';
            case DataType.OCTET_STRING:
                return 'OCTET_STRING';
            case DataType.UNICODE_STRING:
                return 'UNICODE_STRING';
            case DataType.TIME_OF_DAY:
                return 'TIME_OF_DAY';
            case DataType.TIME_DIFFERENCE:
                return 'TIME_DIFFERENCE';
            case DataType.DOMAIN:
                return 'DOMAIN';
            case DataType.REAL64:
                return 'REAL64';
            case DataType.INTEGER24:
                return 'INTEGER24';
            case DataType.INTEGER40:
                return 'INTEGER40';
            case DataType.INTEGER48:
                return 'INTEGER48';
            case DataType.INTEGER56:
                return 'INTEGER56';
            case DataType.INTEGER64:
                return 'INTEGER64';
            case DataType.UNSIGNED24:
                return 'UNSIGNED24';
            case DataType.UNSIGNED40:
                return 'UNSIGNED40';
            case DataType.UNSIGNED48:
                return 'UNSIGNED48';
            case DataType.UNSIGNED56:
                return 'UNSIGNED56';
            case DataType.UNSIGNED64:
                return 'UNSIGNED64';
            case DataType.PDO_PARAMETER:
                return 'PDO_PARAMETER';
            case DataType.PDO_MAPPING:
                return 'PDO_MAPPING';
            case DataType.SDO_PARAMETER:
                return 'SDO_PARAMETER';
            case DataType.IDENTITY:
                return 'IDENTITY';
            default:
                return 'UNKNOWN';
        }
    }

    /**
     * Number of sub-entries including sub-index 0, or undefined for VAR/DOMAIN.
     *
     * @type {number | undefined}
     */
    get subNumber() {
        if (!this._subObjects)
            return undefined;

        return this._subObjects.size;
    }

    /**
     * Size of the raw data in bytes including sub-entries.
     *
     * @type {number}
     */
    get size() {
        if (!this.subNumber)
            return this.raw.length;

        let size = 0;
        for (const [k, sub] of this._subObjects) {
            if (k === 0) continue;
            size += sub.size;
        }

        return size;
    }

    /**
     * The raw data Buffer.
     *
     * An entry that has sub-entries cannot be set. It gives an Array with
     * the raw data of each sub-entry after sub-index 0.
     *
     * @type {Buffer}
     */
    get raw() {
        if (!this.subNumber)
            return this._raw;

        const data = [];
        for (const [k, sub] of this._subObjects) {
            if (k === 0) continue;
            data.push(sub.raw);
        }

        return data;
    }

    set raw(raw) {
        if (this.subNumber) {
            throw new EdsError('not supported for type '
                + this.objectTypeString);
        }

        if (raw === undefined || raw === null)
            raw = typeToRaw(0, this.dataType) || Buffer.alloc(0);

        if (this.raw && Buffer.compare(raw, this.raw) === 0)
            return;

        this._raw = raw;
        this._emitUpdate();
    }

    /**
     * The cooked value.
     *
     * An entry that has sub-entries cannot be set. It gives an Array with
     * the value of each sub-entry after sub-index 0.
     *
     * @type {DataValue}
     */
    get value() {
        if (!this.subNumber)
            return rawToType(this.raw, this.dataType, this.scaleFactor);

        const data = [];
        for (const [k, sub] of this._subObjects) {
            if (k === 0) continue;
            data.push(sub.value);
        }

        return data;
    }

    set value(value) {
        if (this.subNumber) {
            throw new EdsError('not supported for type '
                + this.objectTypeString);
        }

        this.raw = typeToRaw(value, this.dataType, this.scaleFactor);
    }

    /**
     * Returns true if the object is an instance of DataObject;
     *
     * @param {*} obj - object to test.
     * @returns {boolean} true if obj is DataObject.
     * @since 6.0.0
     */
    static isDataObject(obj) {
        return obj instanceof DataObject;
    }

    /**
     * Primitive value conversion.
     *
     * @returns {DataValue} DataObject value.
     * @since 6.0.0
     */
    valueOf() {
        return this.value;
    }

    /**
     * Primitive string conversion.
     *
     * @returns {string} DataObject string representation.
     * @since 6.0.0
     */
    toString() {
        return '[' + this.key + ']';
    }

    /**
     * Get a sub-entry.
     *
     * @param {number} index - sub-entry index to get.
     * @returns {DataObject | undefined} the sub-entry, or undefined if it
     * does not exist.
     * @throws {TypeError} if the entry cannot have sub-entries.
     * @since 6.0.0
     */
    at(index) {
        if (!this._subObjects)
            throw new TypeError('not an Array type');

        return this._subObjects.get(index);
    }

    /**
     * Create or add a new sub-entry.
     *
     * @param {number} subIndex - sub-entry index to add.
     * @param {DataObjectData | DataObject} data - An existing
     * {@link DataObject} or the data to create one.
     * @returns {DataObject} new DataObject.
     * @see {@link ObjectDictionary#addSubEntry}
     * @private
     */
    addSubObject(subIndex, data) {
        if (!this._subObjects)
            throw new TypeError('not an Array type');

        const key = this.key + 'sub' + subIndex;
        const entry = new DataObject(key, data, this._nodeId);
        Object.defineProperty(entry, 'parent', {
            value: this,
            writable: true,
            enumerable: false,
            configurable: true,
        });

        this._subObjects.set(subIndex, entry);

        // Allow access to the sub-object using bracket notation
        if (!Object.prototype.hasOwnProperty.call(this, subIndex)) {
            Object.defineProperty(this, subIndex, {
                get: () => this.at(subIndex)
            });
        }

        // Update max sub-index, and its default value if it has one.
        const sub0 = this._subObjects.get(0);
        if (sub0.value < subIndex) {
            sub0._raw.writeUInt8(subIndex);
            if (sub0.defaultValue !== undefined)
                sub0.defaultValue = subIndex;
        }

        return entry;
    }

    /**
     * Remove a sub-entry and return it.
     *
     * @param {number} subIndex - sub-entry index to remove.
     * @returns {DataObject | undefined} removed DataObject, or undefined
     * if it did not exist.
     * @see {@link ObjectDictionary#removeSubEntry}
     * @private
     */
    removeSubObject(subIndex) {
        if (!this._subObjects)
            throw new TypeError('not an Array type');

        const obj = this._subObjects.get(subIndex);
        this._subObjects.delete(subIndex);

        // Update max sub-index
        const sub0 = this._subObjects.get(0);
        if (subIndex >= sub0.value) {
            const maxSubIndex = Math.max(...this._subObjects.keys());
            sub0._raw.writeUInt8(maxSubIndex);
            if (sub0.defaultValue !== undefined
                && Number(sub0.defaultValue) > maxSubIndex)
                sub0.defaultValue = maxSubIndex;
        }

        return obj;
    }

    /**
     * Get the default value as raw data.
     *
     * @returns {Buffer} raw data.
     * @private
     */
    _defaultRaw() {
        // A type that has no conversion, for example DOMAIN, starts with
        // no data.
        const raw = typeToRaw(
            resolveDefault(this.defaultValue, this._nodeId), this.dataType);

        return raw || Buffer.alloc(0);
    }

    /**
     * Set the node id that replaces $NODEID in the default value.
     *
     * A value that is still at its default follows the new node id. A value
     * that was changed is kept.
     *
     * @param {number} nodeId - node id, or 0 if the node has no id.
     * @private
     */
    _setNodeId(nodeId) {
        nodeId = nodeId || 0;

        if (this._subObjects) {
            /** @private */
            this._nodeId = nodeId;
            for (const sub of this._subObjects.values())
                sub._setNodeId(nodeId);

            return;
        }

        const usesNodeId = typeof this.defaultValue === 'string'
            && /\$NODEID/i.test(this.defaultValue);

        if (!usesNodeId || !Buffer.isBuffer(this._raw)) {
            this._nodeId = nodeId;
            return;
        }

        const atDefault = Buffer.compare(this._raw, this._defaultRaw()) === 0;
        this._nodeId = nodeId;
        if (atDefault)
            this.raw = this._defaultRaw();
    }

    /**
     * Emit the update event.
     *
     * @param {DataObject} [obj] - updated object.
     * @fires DataObject#update
     * @private
     */
    _emitUpdate(obj) {
        /**
         * The DataObject value was changed. A change to a sub-entry emits
         * on the sub-entry and on its parent.
         *
         * @event DataObject#update
         * @type {DataObject}
         */
        this.emit('update', obj || this);

        if (this.parent)
            this.parent._emitUpdate(obj || this);
    }
}

/**
 * The events of ObjectDictionary. Each property gives the arguments of the
 * listener of one event.
 *
 * @typedef {object} ObjectDictionaryEvents
 * @property {Parameters<function(DataObject): void>} newEntry -
 * ObjectDictionary#newEntry.
 * @property {Parameters<function(DataObject): void>} removeEntry -
 * ObjectDictionary#removeEntry.
 * @property {Parameters<function(DataObject): void>} update -
 * ObjectDictionary#update.
 * @property {Parameters<function(SdoParameter): void>} newSdoServerParameter
 * - ObjectDictionary#newSdoServerParameter.
 * @property {Parameters<function(SdoParameter): void>} removeSdoServerParameter
 * - ObjectDictionary#removeSdoServerParameter.
 * @property {Parameters<function(SdoParameter): void>} newSdoClientParameter
 * - ObjectDictionary#newSdoClientParameter.
 * @property {Parameters<function(SdoParameter): void>} removeSdoClientParameter
 * - ObjectDictionary#removeSdoClientParameter.
 * @property {Parameters<function(PdoParameter): void>} newRpdo -
 * ObjectDictionary#newRpdo.
 * @property {Parameters<function(PdoParameter): void>} removeRpdo -
 * ObjectDictionary#removeRpdo.
 * @property {Parameters<function(PdoParameter): void>} newTpdo -
 * ObjectDictionary#newTpdo.
 * @property {Parameters<function(PdoParameter): void>} removeTpdo -
 * ObjectDictionary#removeTpdo.
 */

/**
 * A CANopen Object Dictionary.
 *
 * This class holds the {@link DataObject} entries of a device. Use
 * canopen-eds or canopen-xdd to read and write the device description files,
 * or {@link ObjectDictionary.fromFile} to read one directly.
 *
 * @see CiA306 "Electronic data sheet specification for CANopen"
 * @augments {EventEmitter<ObjectDictionaryEvents>}
 */
class ObjectDictionary extends EventEmitter {
    /**
     * @param {Eds | object} [source] - a canopen-eds Eds, or a model object
     * as parseEds and parseXdd return it. The default is a new Eds, which
     * has the mandatory entries.
     * @throws {EdsError} if an entry of the model is not valid.
     */
    constructor(source) {
        super();

        if (source === undefined)
            source = new Eds();

        // An Eds from another copy of canopen-eds is not an instance of the
        // Eds class that this package loads, so look for its model.
        if (source instanceof Eds
            || (source && typeof source === 'object' && isModel(source.model)))
            source = source.model;

        if (!isModel(source))
            throw new TypeError('source must be an Eds or a model object');

        /**
         * @type {function(DataObject): void}
         * @private
         */
        this._updateListener = (obj) => this._emitUpdate(obj);
        this._loadModel(source);
    }

    /**
     * Iterate the DataObjects, in ascending order of the index.
     *
     * @returns {IterableIterator<DataObject>} Iterable DataObjects.
     */
    [Symbol.iterator]() {
        return this.values();
    }

    /**
     * The node id that replaces $NODEID in the default values, or 0 if the
     * node has no id. A Device sets this value from its own id. A value
     * of undefined sets 0.
     *
     * @type {number}
     * @see CiA306 "Object descriptions" (§4.6.3)
     * @since 7.0.0
     */
    get nodeId() {
        return this._nodeId;
    }

    set nodeId(value) {
        /** @private */
        this._nodeId = value || 0;
        for (const entry of this.values())
            entry._setNodeId(this._nodeId);
    }

    /**
     * Indicates if LSS functionality is supported.
     *
     * @type {boolean}
     */
    get lssSupported() {
        return !!this.deviceInfo.lssSupported;
    }

    set lssSupported(value) {
        this.deviceInfo.lssSupported = !!value;
    }

    /**
     * The number of supported receive PDOs (16-bit unsigned integer).
     *
     * @type {number}
     */
    get nrOfRXPDO() {
        let count = 0;
        for (const index of this.keys()) {
            if (index >= 0x1400 && index <= 0x15FF)
                count++;
        }

        return count;
    }

    /**
     * The number of supported transmit PDOs (16-bit unsigned integer).
     *
     * @type {number}
     */
    get nrOfTXPDO() {
        let count = 0;
        for (const index of this.keys()) {
            if (index >= 0x1800 && index <= 0x19FF)
                count++;
        }

        return count;
    }

    /**
     * Create a new ObjectDictionary from an EDS or XDD file.
     *
     * @param {string} filePath - path to the file. The extension selects the
     * format: .eds and .dcf for EDS, or .xdd, .xdc and .xml for XDD. For any
     * other extension, a file that starts with "<" is read as XDD, and all
     * other files as EDS.
     * @returns {ObjectDictionary} new ObjectDictionary object.
     * @see CiA306 "Device configuration file (DCF)"
     * @since 7.0.0
     */
    static fromFile(filePath) {
        const text = fs.readFileSync(filePath, 'utf-8');

        let parse;
        switch (path.extname(filePath).toLowerCase()) {
            case '.eds':
            case '.dcf':
                parse = parseEds;
                break;
            case '.xdd':
            case '.xdc':
            case '.xml':
                parse = parseXdd;
                break;
            default:
                // Version 6 read every file as EDS. An XML file starts with
                // "<", after an optional byte order mark.
                parse = /^\uFEFF?\s*</.test(text) ? parseXdd : parseEds;
                break;
        }

        return new ObjectDictionary(parse(text));
    }

    /**
     * Return the contents as a canopen-eds model object. Pass the model to
     * serializeEds or serializeXdd to write a file.
     *
     * Each entry gets its default value, not its current value. Use the
     * saveDefault option of the setters to change a default value.
     *
     * @returns {object} model object.
     * @since 7.0.0
     */
    toModel() {
        // A dictionary from a DCF file writes the current values.
        const dcf = this.deviceComissioning !== undefined;
        const objects = {};
        for (const entry of this.values()) {
            const original = this._modelObjects[entry.index];
            const out = entryToModel(entry, original, dcf);

            if (entry.subNumber) {
                const originalSubs = (original && original.subObjects) || {};

                // Write each sub-index that exists. For some objects, for
                // example a PDO mapping, sub-index 0 is a count, and the
                // sub-indexes after the count must not be lost.
                out.subObjects = {};
                for (const [subIndex, sub] of entry._subObjects) {
                    out.subObjects[subIndex] =
                        entryToModel(sub, originalSubs[subIndex], dcf);
                }

                // A sub-index 0 that has no default value gets its value.
                const sub0 = entry.at(0);
                if (sub0.defaultValue === undefined)
                    out.subObjects[0].defaultValue = String(sub0.value);
            }

            objects[entry.index] = out;
        }

        const model = copyModel({
            fileInfo: this.fileInfo,
            deviceInfo: this.deviceInfo,
            dummyUsage: this.dummyUsage,
            comments: this.comments,
        });

        // CiA 306 gives the keys Dummy0001 to Dummy0007. Some tools fail on
        // an empty DummyUsage section, so write each key as not supported.
        if (Object.keys(model.dummyUsage).length === 0) {
            for (let i = 1; i <= 7; ++i)
                model.dummyUsage[`Dummy000${i}`] = false;
        }

        if (this.deviceComissioning) {
            model.deviceComissioning = copyModel(this.deviceComissioning);

            // The device can have a new node-ID, for example from LSS.
            if (this._nodeId)
                model.deviceComissioning.nodeId = this._nodeId;
        }

        model.deviceInfo.nrOfRXPDO = this.nrOfRXPDO;
        model.deviceInfo.nrOfTXPDO = this.nrOfTXPDO;
        model.objects = objects;

        return model;
    }

    /**
     * Load a model object, and remove all existing entries.
     *
     * @param {object} model - model object.
     * @throws {EdsError} if an entry of the model is not valid.
     * @private
     */
    _loadModel(model) {
        model = copyModel(model);

        /**
         * The FileInfo section of the model.
         *
         * @type {EdsFileInfo}
         */
        this.fileInfo = model.fileInfo || {};

        /**
         * The DeviceInfo section of the model.
         *
         * @type {EdsDeviceInfo}
         */
        this.deviceInfo = model.deviceInfo || {};

        /**
         * The DummyUsage section of the model, by key, for example
         * { Dummy0005: true }. The XDD parser gives 1 or 0 as the value.
         *
         * @type {Record<string, (boolean | number)>}
         */
        this.dummyUsage = model.dummyUsage || {};

        /**
         * The lines of the Comments section of the model.
         *
         * @type {Array<string>}
         */
        this.comments = model.comments || [];

        /**
         * The DeviceComissioning section of a DCF file, or undefined for an
         * EDS file. Its node-ID replaces $NODEID in the values.
         *
         * @type {EdsDeviceComissioning | undefined}
         * @see CiA306 "Device Commissioning" (§5.3.3)
         * @since 7.0.0
         */
        this.deviceComissioning = model.deviceComissioning;

        // Keep the model entries for the fields that DataObject does not use.
        /** @private */
        this._modelObjects = model.objects || {};

        /** @private */
        this._dataObjects = new Map();
        /** @private */
        this._sortedKeys = null;
        /** @private */
        this._nameLookup = new Map();

        const nodeId = this.deviceComissioning
            && this.deviceComissioning.nodeId;
        this._nodeId = (nodeId >= 1 && nodeId <= 0x7F) ? nodeId : 0;

        for (const [key, entry] of Object.entries(this._modelObjects)) {
            const index = Number(key);
            const hex = '0x' + index.toString(16).padStart(4, '0');

            let parent;
            try {
                parent = this.addEntry(index, modelToEntry(entry));
                if (!parent.subNumber)
                    applyParameterValue(parent, entry);
            }
            catch (e) {
                throw new EdsError(`${hex}: ${e.message}`);
            }

            if (!parent.subNumber)
                continue;

            const subs = entry.subObjects || {};
            for (const [subKey, sub] of Object.entries(subs)) {
                const subIndex = Number(subKey);
                if (subIndex === 0)
                    continue;

                try {
                    const obj = this.addSubEntry(
                        index, subIndex, modelToEntry(sub));

                    applyParameterValue(obj, sub);
                }
                catch (e) {
                    throw new EdsError(`${hex}sub${subIndex}: ${e.message}`);
                }
            }

            if (subs[0] !== undefined) {
                try {
                    loadSubIndex0(parent.at(0), subs[0]);
                }
                catch (e) {
                    throw new EdsError(`${hex}sub0: ${e.message}`);
                }
            }
        }
    }

    /**
     * Get the index of each entry, in ascending order.
     *
     * @returns {Array<number>} the indexes.
     * @private
     */
    _keys() {
        if (this._sortedKeys === null) {
            this._sortedKeys = Array.from(this._dataObjects.keys())
                .sort((a, b) => a - b);
        }

        return this._sortedKeys;
    }

    /**
     * Returns a new iterator object that iterates the index of each entry,
     * in ascending order.
     *
     * @returns {IterableIterator<number>} Iterable indexes.
     * @since 6.0.0
     */
    keys() {
        return this._keys().slice().values();
    }

    /**
     * Returns a new iterator object that iterates DataObjects, in ascending
     * order of the index.
     *
     * @returns {IterableIterator<DataObject>} Iterable DataObjects.
     * @since 6.0.0
     */
    values() {
        return this._keys().map((k) => this._dataObjects.get(k)).values();
    }

    /**
     * Returns a new iterator object that iterates index/DataObject pairs, in
     * ascending order of the index.
     *
     * @returns {IterableIterator<Array<*>>} Iterable [index, DataObject].
     * The index is a number.
     * @since 6.0.0
     */
    entries() {
        return this._keys().map((k) => [k, this._dataObjects.get(k)]).values();
    }

    /**
     * Reset objects to their default values.
     *
     * An entry or sub-entry that has no default value keeps its current
     * value. Use the saveDefault option of the setters to give a default
     * value to an entry.
     *
     * An entry that has a ParameterValue from a DCF file goes back to that
     * value, because it is the configured value of the device. A parameter
     * that an SDO client stored with object 0x1010 goes back to the stored
     * value. After an SDO client restores the default parameters with
     * object 0x1011, a parameter goes back to its default value.
     *
     * @param {object} [options] - optional arguments.
     * @param {boolean} [options.communication] - reset only the
     * communication profile area [0x1000-0x1FFF].
     * @since 6.0.0
     */
    reset(options = {}) {
        const restore = (obj) => {
            if (obj.objectType !== ObjectType.VAR)
                return;

            const configured = parameterRaw(obj, obj._parameterValue);
            if (configured) {
                obj.raw = configured;
                return;
            }

            if (obj.defaultValue === undefined || obj.defaultValue === null)
                return;

            obj.raw = obj._defaultRaw();
        };

        for (const entry of this.values()) {
            if (options.communication
                && (entry.index < 0x1000 || entry.index > 0x1FFF))
                continue;

            if (!entry.subNumber) {
                restore(entry);
                continue;
            }

            // Sub-index 0 has a default value only if it is a value, for
            // example the number of objects that a PDO maps.
            for (const sub of entry._subObjects.values())
                restore(sub);
        }
    }

    /**
     * Call a function for each parameter of a group of object 0x1010 or
     * object 0x1011. A parameter is a VAR object or a sub-object that an
     * SDO client can write. A group that is manufacturer-specific (sub-index
     * 4 and higher) has no parameters here, because the application knows
     * the group.
     *
     * @param {number} subIndex - sub-index of object 0x1010 or 0x1011:
     * 1 for all parameters, 2 for the communication parameters (0x1000 to
     * 0x1FFF), or 3 for the application parameters (0x6000 to 0x9FFF).
     * @param {function(DataObject): void} callback - function to call.
     * @see CiA301 "Object 1010h: Store parameters" (§7.5.2.13)
     * @private
     */
    _eachParameter(subIndex, callback) {
        const range = {
            1: [0, 0xFFFF],
            2: [0x1000, 0x1FFF],
            3: [0x6000, 0x9FFF],
        }[subIndex];

        if (range === undefined)
            return;

        const visit = (obj) => {
            if (obj.objectType === ObjectType.VAR
                && obj.accessType !== AccessType.READ_ONLY
                && obj.accessType !== AccessType.CONSTANT
                && Buffer.isBuffer(obj.raw))
                callback(obj);
        };

        for (const entry of this.values()) {
            if (entry.index < range[0] || entry.index > range[1])
                continue;

            if (!entry.subNumber) {
                visit(entry);
                continue;
            }

            for (const sub of entry._subObjects.values())
                visit(sub);
        }
    }

    /**
     * Make the current value of each parameter in a group its configured
     * value. A reset then goes back to that value. The SDO server calls
     * this function after the application stored the parameters.
     *
     * @param {number} subIndex - sub-index of object 0x1010.
     * @see CiA301 "Object 1010h: Store parameters" (§7.5.2.13)
     * @private
     */
    _storeParameters(subIndex) {
        this._eachParameter(subIndex, (obj) => {
            // As in a DCF file, a parameter that has its default value
            // gets no configured value.
            obj._parameterValue = obj.raw.equals(obj._defaultRaw())
                ? undefined : rawToType(obj.raw, obj.dataType);
        });
    }

    /**
     * Remove the configured value of each parameter in a group. A reset
     * then goes back to the default value. The current values do not
     * change until the reset. The SDO server calls this function after the
     * application restored the default parameters.
     *
     * @param {number} subIndex - sub-index of object 0x1011.
     * @see CiA301 "Object 1011h: Restore default parameters" (§7.5.2.14)
     * @private
     */
    _restoreDefaultParameters(subIndex) {
        this._eachParameter(subIndex, (obj) => {
            obj._parameterValue = undefined;
        });
    }

    /**
     * Get the data objects that have a name.
     *
     * @param {string} name - name of the data object.
     * @returns {Array<DataObject>} - all entries matching name.
     * @since 6.0.0
     */
    findEntry(name) {
        const result = this._nameLookup.get(name);
        if (result !== undefined)
            return result.slice();

        return [];
    }

    /**
     * Get a data object by index.
     *
     * @param {number} index - index of the data object.
     * @returns {DataObject | undefined} the entry, or undefined if it does
     * not exist.
     */
    getEntry(index) {
        if (typeof index !== 'number') {
            throw new TypeError(
                'index must be a number (use findEntry to search by name)');
        }

        return this._dataObjects.get(index);
    }

    /**
     * Create a new entry.
     *
     * @param {number} index - index of the data object.
     * @param {DataObjectData | DataObject} data - data passed to the
     * {@link DataObject} constructor.
     * @returns {DataObject} - the newly created entry.
     * @throws {EdsError} if the entry exists, or if the data is not valid.
     * @fires ObjectDictionary#newEntry
     */
    addEntry(index, data) {
        if (!Number.isInteger(index) || index < 0 || index > 0xFFFF)
            throw new TypeError('index must be an integer in [0-0xFFFF]');

        const key = index.toString(16).padStart(4, '0');
        if (this._dataObjects.has(index))
            throw new EdsError(`${key} already exists`);

        const entry = new DataObject(key, data, this._nodeId);

        /**
         * A DataObject was added to the ObjectDictionary.
         *
         * @event ObjectDictionary#newEntry
         * @type {DataObject}
         */
        this.emit('newEntry', entry);

        this._dataObjects.set(index, entry);
        this._sortedKeys = null;
        entry.addListener('update', this._updateListener);

        const names = this._nameLookup.get(entry.parameterName);
        if (names === undefined)
            this._nameLookup.set(entry.parameterName, [entry]);
        else
            names.push(entry);

        return entry;
    }

    /**
     * Delete an entry.
     *
     * @param {number} index - index of the data object.
     * @returns {DataObject} the deleted entry.
     * @throws {EdsError} if the entry does not exist.
     * @fires ObjectDictionary#removeEntry
     */
    removeEntry(index) {
        const entry = this.getEntry(index);
        if (entry === undefined)
            throw new EdsError(`${index.toString(16)} does not exist`);

        const names = this._nameLookup.get(entry.parameterName);
        if (names !== undefined) {
            names.splice(names.indexOf(entry), 1);
            if (names.length === 0)
                this._nameLookup.delete(entry.parameterName);
        }

        this._dataObjects.delete(index);
        this._sortedKeys = null;
        entry.removeListener('update', this._updateListener);

        /**
         * A DataObject was removed from the ObjectDictionary.
         *
         * @event ObjectDictionary#removeEntry
         * @type {DataObject}
         */
        this.emit('removeEntry', entry);

        return entry;
    }

    /**
     * Get a sub-entry.
     *
     * @param {number} index - index of the data object.
     * @param {number} subIndex - subIndex of the data object.
     * @returns {DataObject | undefined} the sub-entry, or undefined if the
     * entry or the sub-entry does not exist.
     */
    getSubEntry(index, subIndex) {
        const entry = this.getEntry(index);
        if (entry === undefined || entry.subNumber === undefined)
            return undefined;

        return entry.at(subIndex);
    }

    /**
     * Create a new sub-entry.
     *
     * @param {number} index - index of the data object.
     * @param {number} subIndex - subIndex of the data object.
     * @param {DataObjectData | DataObject} data - data passed to the
     * {@link DataObject} constructor.
     * @returns {DataObject} - the newly created sub-entry.
     * @throws {EdsError} if the entry does not exist or cannot have
     * sub-entries, or if the data is not valid.
     */
    addSubEntry(index, subIndex, data) {
        const entry = this.getEntry(index);
        if (entry === undefined)
            throw new EdsError(`${index.toString(16)} does not exist`);

        if (entry.subNumber === undefined) {
            throw new EdsError(
                `${index.toString(16)} does not support sub objects`);
        }

        // Add the new entry
        return entry.addSubObject(subIndex, data);
    }

    /**
     * Delete a sub-entry.
     *
     * @param {number} index - index of the data object.
     * @param {number} subIndex - subIndex of the data object [1-255].
     * @throws {EdsError} if the entry does not exist or cannot have
     * sub-entries, or if subIndex is 0.
     */
    removeSubEntry(index, subIndex) {
        const entry = this.getEntry(index);
        if (subIndex < 1)
            throw new EdsError('subIndex must be >= 1');

        if (entry === undefined)
            throw new EdsError(`${index.toString(16)} does not exist`);

        if (entry.subNumber === undefined) {
            throw new EdsError(
                `${index.toString(16)} does not support sub objects`);
        }

        if (entry.at(subIndex) === undefined)
            return;

        // Delete the entry
        entry.removeSubObject(subIndex);
    }

    /**
     * Get the data object that a multiplexer (index and sub-index) selects.
     *
     * Sub-index 0 of an entry that has no sub-entries is the entry. This is
     * the same rule that the SDO services use.
     *
     * @param {number} index - index of the data object.
     * @param {number} subIndex - sub-index of the data object.
     * @returns {DataObject} the data object.
     * @throws {EdsError} if the data object does not exist.
     * @see CiA301 "SDO services" (§7.2.4.2)
     * @private
     */
    _require(index, subIndex) {
        if (!Number.isInteger(subIndex) || subIndex < 0 || subIndex > 0xFF)
            throw new TypeError('subIndex must be an integer in [0-255]');

        const entry = this.getEntry(index);
        let obj;
        if (entry !== undefined) {
            if (entry.subNumber !== undefined)
                obj = entry.at(subIndex);
            else if (subIndex === 0)
                obj = entry;
        }

        if (obj === undefined) {
            const tag = `0x${index.toString(16)}sub${subIndex}`;
            throw new EdsError(`entry ${tag} does not exist`);
        }

        return obj;
    }

    /**
     * Get the value of a data object.
     *
     * @param {number} index - index of the data object.
     * @param {number} [subIndex] - sub-index of the data object. Use 0, the
     * default, for an entry that has no sub-entries.
     * @returns {DataValue} the value.
     * @throws {EdsError} if the data object does not exist.
     * @since 7.0.0
     */
    getValue(index, subIndex = 0) {
        return this._require(index, subIndex).value;
    }

    /**
     * Set the value of a data object.
     *
     * @param {number} index - index of the data object.
     * @param {number} subIndex - sub-index of the data object. Use 0 for an
     * entry that has no sub-entries.
     * @param {DataValue} value - value to set.
     * @throws {EdsError} if the data object does not exist.
     * @since 7.0.0
     */
    setValue(index, subIndex, value) {
        if (value === undefined) {
            throw new TypeError(
                'value must be defined (call setValue(index, subIndex, value))');
        }

        this._require(index, subIndex).value = value;
    }

    /**
     * Get the raw data of a data object.
     *
     * @param {number} index - index of the data object.
     * @param {number} [subIndex] - sub-index of the data object. Use 0, the
     * default, for an entry that has no sub-entries.
     * @returns {Buffer} the raw data.
     * @throws {EdsError} if the data object does not exist.
     * @since 7.0.0
     */
    getRaw(index, subIndex = 0) {
        return this._require(index, subIndex).raw;
    }

    /**
     * Set the raw data of a data object.
     *
     * @param {number} index - index of the data object.
     * @param {number} subIndex - sub-index of the data object. Use 0 for an
     * entry that has no sub-entries.
     * @param {Buffer} raw - raw data to set.
     * @throws {EdsError} if the data object does not exist.
     * @since 7.0.0
     */
    setRaw(index, subIndex, raw) {
        if (!Buffer.isBuffer(raw)) {
            throw new TypeError(
                'raw must be a Buffer (call setRaw(index, subIndex, raw))');
        }

        this._require(index, subIndex).raw = raw;
    }

    /**
     * Get the scale factor of a data object.
     *
     * @param {number} index - index of the data object.
     * @param {number} [subIndex] - sub-index of the data object. Use 0, the
     * default, for an entry that has no sub-entries.
     * @returns {number | undefined} the scale factor.
     * @throws {EdsError} if the data object does not exist.
     * @since 7.0.0
     */
    getScale(index, subIndex = 0) {
        return this._require(index, subIndex).scaleFactor;
    }

    /**
     * Set the scale factor of a data object.
     *
     * @param {number} index - index of the data object.
     * @param {number} subIndex - sub-index of the data object. Use 0 for an
     * entry that has no sub-entries.
     * @param {number} scaleFactor - scale factor to set.
     * @throws {EdsError} if the data object does not exist.
     * @since 7.0.0
     */
    setScale(index, subIndex, scaleFactor) {
        if (typeof scaleFactor !== 'number') {
            throw new TypeError('scaleFactor must be a number '
                + '(call setScale(index, subIndex, scaleFactor))');
        }

        this._require(index, subIndex).scaleFactor = scaleFactor;
    }

    /**
     * Emit the update event.
     *
     * @param {DataObject} obj - the data object that changed.
     * @fires ObjectDictionary#update
     * @private
     */
    _emitUpdate(obj) {
        /**
         * The value of a data object changed. The data object is an entry
         * or a sub-entry.
         *
         * @event ObjectDictionary#update
         * @type {DataObject}
         * @since 7.0.0
         */
        this.emit('update', obj);
    }

    /**
     * Get object 0x1001 - Error register.
     *
     * @returns {number | undefined} error register value, or undefined if the object does not exist.
     * @since 6.0.0
     */
    getErrorRegister() {
        const obj1001 = this.getEntry(0x1001);
        if (obj1001)
            return obj1001.value;

        return undefined;
    }

    /**
     * Set object 0x1001 - Error register.
     * - bit 0 - Generic error.
     * - bit 1 - Current.
     * - bit 2 - Voltage.
     * - bit 3 - Temperature.
     * - bit 4 - Communication error.
     * - bit 5 - Device profile specific.
     * - bit 6 - Reserved (always 0).
     * - bit 7 - Manufacturer specific.
     *
     * @param {number | ErrorRegisterFlags} flags - the new value of the
     * error register, or the flags to change. A flag that is not given
     * keeps its value.
     * @since 6.0.0
     */
    setErrorRegister(flags) {
        let obj1001 = this.getEntry(0x1001);
        if (obj1001 === undefined) {
            obj1001 = this.addEntry(0x1001, {
                parameterName: 'Error register',
                objectType: ObjectType.VAR,
                dataType: DataType.UNSIGNED8,
                accessType: AccessType.READ_ONLY,
            });
        }

        if (typeof flags !== 'object') {
            obj1001.value = flags;
        }
        else {
            let value = obj1001.value;
            if (flags.generic !== undefined) {
                if (flags.generic)
                    value |= (1 << 0);
                else
                    value &= ~(1 << 0);
            }

            if (flags.current !== undefined) {
                if (flags.current)
                    value |= (1 << 1);
                else
                    value &= ~(1 << 1);
            }

            if (flags.voltage !== undefined) {
                if (flags.voltage)
                    value |= (1 << 2);
                else
                    value &= ~(1 << 2);
            }

            if (flags.temperature !== undefined) {
                if (flags.temperature)
                    value |= (1 << 3);
                else
                    value &= ~(1 << 3);
            }

            if (flags.communication !== undefined) {
                if (flags.communication)
                    value |= (1 << 4);
                else
                    value &= ~(1 << 4);
            }

            if (flags.device !== undefined) {
                if (flags.device)
                    value |= (1 << 5);
                else
                    value &= ~(1 << 5);
            }

            if (flags.manufacturer !== undefined) {
                if (flags.manufacturer)
                    value |= (1 << 7);
                else
                    value &= ~(1 << 7);
            }

            obj1001.value = value;
        }
    }

    /**
     * Get object 0x1002 - Manufacturer status register.
     *
     * @returns {number | undefined} status register value, or undefined if the object does not exist.
     * @since 6.0.0
     */
    getStatusRegister() {
        const obj1002 = this.getEntry(0x1002);
        if (obj1002)
            return obj1002.value;

        return undefined;
    }

    /**
     * Set object 0x1002 - Manufacturer status register.
     *
     * @param {number} status - status register.
     * @param {object} [options] - DataObject creation options.
     * @param {boolean} [options.saveDefault] - save value as default.
     * @since 6.0.0
     */
    setStatusRegister(status, options = {}) {
        let obj1002 = this.getEntry(0x1002);
        if (obj1002 === undefined) {
            obj1002 = this.addEntry(0x1002, {
                parameterName: 'Manufacturer status register',
                objectType: ObjectType.VAR,
                dataType: DataType.UNSIGNED32,
                accessType: AccessType.READ_ONLY,
            });
        }

        obj1002.value = status;
        if (options.saveDefault)
            obj1002.defaultValue = obj1002.value;
    }

    /**
     * Get object 0x1003 - Pre-defined error field.
     *
     * The newest error is first. The list ends at the first sub-entry that
     * has no error.
     *
     * @returns {Array<{ code: number, info: number }>} the error code and
     * the additional information (16 bits) of each error.
     * @since 6.0.0
     */
    getErrorHistory() {
        const history = [];

        const obj1003 = this.getEntry(0x1003);
        if (obj1003) {
            const maxSubIndex = obj1003.at(0).value;
            for (let i = 1; i <= maxSubIndex; ++i) {
                const subObj = obj1003.at(i);
                if (!subObj || subObj.raw.length < 4)
                    break;

                const code = subObj.raw.readUInt16LE(0);
                const info = subObj.raw.readUInt16LE(2);
                if (!code)
                    break;

                history.push({ code, info });
            }
        }

        return history;
    }

    /**
     * Remove all errors from object 0x1003 - Pre-defined error field.
     *
     * An SDO client does this with a write of 0 to sub-index 0.
     *
     * @since 7.0.0
     */
    clearErrorHistory() {
        const obj1003 = this.getEntry(0x1003);
        if (!obj1003)
            return;

        const maxSubIndex = obj1003.at(0).value;
        for (let i = 1; i <= maxSubIndex; ++i) {
            if (obj1003.at(i))
                obj1003.at(i).raw = Buffer.alloc(4);
        }
    }

    /**
     * Push an entry to object 0x1003 - Pre-defined error field.
     * - bit 0..15 - Error code.
     * - bit 16..31 - Additional info.
     *
     * @param {number} code - error code.
     * @param {Buffer | number} [info] - error info (2 bytes). The default
     * is 0.
     * @throws {EdsError} if object 0x1003 does not exist.
     * @since 6.0.0
     */
    pushErrorHistory(code, info) {
        const obj1003 = this.getEntry(0x1003);
        if (!obj1003)
            throw new EdsError();

        // Sub-index 0 can be more than the highest sub-entry that exists, so
        // the history ends at the first sub-entry that is missing.
        const maxSubIndex = obj1003.at(0).value;
        let length = 0;
        while (length < maxSubIndex && obj1003.at(length + 1))
            ++length;

        if (length < 1)
            return; // The history has no room

        // Shift buffers
        for (let i = length; i > 1; --i)
            obj1003.at(i).raw = obj1003.at(i - 1).raw;

        // Write new value to sub-index 1
        const raw = Buffer.alloc(4);
        raw.writeUInt16LE(code, 0);
        if (info) {
            if (typeof info === 'number') {
                raw.writeUInt16LE(info, 2);
            }
            else {
                if (!Buffer.isBuffer(info))
                    info = Buffer.from(info);

                info.copy(raw, 2);
            }
        }

        obj1003.at(1).raw = raw;
    }

    /**
     * Configures the length of 0x1003 - Pre-defined error field.
     *
     * @param {number} length - how many historical error events should be kept.
     * @param {object} [options] - DataObject creation options.
     * @param {AccessType} [options.accessType] - DataObject access type.
     * @since 6.0.0
     */
    setErrorHistoryLength(length, options = {}) {
        if (length === undefined || length < 0)
            throw new EdsError('error field size must >= 0');

        let obj1003 = this.getEntry(0x1003);
        if (obj1003 === undefined) {
            obj1003 = this.addEntry(0x1003, {
                parameterName: 'Pre-defined error field',
                objectType: ObjectType.ARRAY,
            });

            // A write of 0 to sub-index 0 clears the history.
            obj1003.at(0).accessType = AccessType.READ_WRITE;
        }

        while (length < obj1003.subNumber - 1) {
            // Remove extra entries
            this.removeSubEntry(0x1003, obj1003.subNumber - 1);
        }

        while (length > obj1003.subNumber - 1) {
            // Add new entries
            const index = obj1003.subNumber;
            this.addSubEntry(0x1003, index, {
                parameterName: `Standard error field ${index}`,
                dataType: DataType.UNSIGNED32,
                accessType: options.accessType || AccessType.READ_WRITE,
            });
        }
    }

    /**
     * Get object 0x1005 - COB-ID SYNC.
     *
     * @returns {number | undefined} Sync COB-ID, or undefined if the object does not exist.
     * @since 6.0.0
     */
    getSyncCobId() {
        const obj1005 = this.getEntry(0x1005);
        if (obj1005)
            return obj1005.raw.readUInt16LE() & 0x7FF;

        return undefined;
    }

    /**
     * Set object 0x1005 - COB-ID SYNC.
     *
     * @param {number} cobId - Sync COB-ID (typically 0x80).
     * @param {object} [options] - DataObject creation options.
     * @param {AccessType} [options.accessType] - DataObject access type.
     * @param {boolean} [options.saveDefault] - save value as default.
     * @throws {TypeError} if the COB-ID is not an integer. The COB-ID does
     * not depend on the node-ID, so a $NODEID string is not accepted.
     * @since 6.0.0
     */
    setSyncCobId(cobId, options = {}) {
        if (!Number.isInteger(cobId))
            throw new TypeError('COB-ID SYNC must be an integer');

        if (!cobId)
            throw new EdsError('COB-ID SYNC may not be 0');

        let obj1005 = this.getEntry(0x1005);
        if (!obj1005) {
            obj1005 = this.addEntry(0x1005, {
                dataType: DataType.UNSIGNED32,
                parameterName: 'COB-ID SYNC',
                accessType: options.accessType || AccessType.READ_WRITE,
            });
        }

        const raw = Buffer.from(obj1005.raw);
        raw.writeUInt16LE(cobId & 0x7FF);

        obj1005.raw = raw;
        if (options.saveDefault)
            obj1005.defaultValue = obj1005.value;
    }

    /**
     * Get object 0x1005 [bit 30] - Sync generation enable.
     *
     * @returns {boolean} Sync generation enable.
     * @since 6.0.0
     */
    getSyncGenerationEnable() {
        const obj1005 = this.getEntry(0x1005);
        if (obj1005 && (obj1005.raw[3] & (1 << 6)))
            return true;

        return false;
    }

    /**
     * Set object 0x1005 [bit 30] - Sync generation enable.
     *
     * @param {boolean} enable - Sync generation enable.
     * @param {object} [options] - DataObject creation options.
     * @param {AccessType} [options.accessType] - DataObject access type.
     * @param {boolean} [options.saveDefault] - save value as default.
     * @since 6.0.0
     */
    setSyncGenerationEnable(enable, options = {}) {
        let obj1005 = this.getEntry(0x1005);
        if (!obj1005) {
            obj1005 = this.addEntry(0x1005, {
                dataType: DataType.UNSIGNED32,
                parameterName: 'COB-ID SYNC',
                accessType: options.accessType || AccessType.READ_WRITE,
            });
        }

        const raw = Buffer.from(obj1005.raw);
        if (enable)
            raw[3] |= (1 << 6);
        else
            raw[3] &= ~(1 << 6);

        obj1005.raw = raw;
        if (options.saveDefault)
            obj1005.defaultValue = obj1005.value;
    }

    /**
     * Get object 0x1006 - Communication cycle period.
     *
     * @returns {number | undefined} Sync interval in μs, or undefined if the object does not exist.
     * @since 6.0.0
     */
    getSyncCyclePeriod() {
        const obj1006 = this.getEntry(0x1006);
        if (obj1006)
            return obj1006.value;

        return undefined;
    }

    /**
     * Set object 0x1006 - Communication cycle period.
     *
     * @param {number} cyclePeriod - communication cycle period in μs.
     * @param {object} [options] - DataObject creation options.
     * @param {AccessType} [options.accessType] - DataObject access type.
     * @param {boolean} [options.saveDefault] - save value as default.
     * @since 6.0.0
     */
    setSyncCyclePeriod(cyclePeriod, options = {}) {
        if (!cyclePeriod)
            throw new EdsError('communication cycle period may not be 0');

        let obj1006 = this.getEntry(0x1006);
        if (!obj1006) {
            obj1006 = this.addEntry(0x1006, {
                dataType: DataType.UNSIGNED32,
                parameterName: 'Communication cycle period',
                accessType: options.accessType || AccessType.READ_WRITE,
            });
        }

        obj1006.value = cyclePeriod;
        if (options.saveDefault)
            obj1006.defaultValue = cyclePeriod;
    }

    /**
     * Get object 0x1008 - Manufacturer device name.
     *
     * @returns {string} device name.
     * @since 6.0.0
     */
    getDeviceName() {
        const obj1008 = this.getEntry(0x1008);
        if (obj1008)
            return obj1008.value;

        return '';
    }

    /**
     * Set object 0x1008 - Manufacturer device name.
     *
     * @param {string} name - device name.
     * @param {object} [options] - DataObject creation options.
     * @param {boolean} [options.saveDefault] - save value as default.
     * @since 6.0.0
     */
    setDeviceName(name, options = {}) {
        let obj1008 = this.getEntry(0x1008);
        if (obj1008 === undefined) {
            obj1008 = this.addEntry(0x1008, {
                parameterName: 'Manufacturer device name',
                objectType: ObjectType.VAR,
                dataType: DataType.VISIBLE_STRING,
                accessType: AccessType.CONSTANT,
            });
        }

        obj1008.value = name;
        if (options.saveDefault)
            obj1008.defaultValue = name;
    }

    /**
     * Get object 0x1009 - Manufacturer hardware version.
     *
     * @returns {string} hardware version.
     * @since 6.0.0
     */
    getHardwareVersion() {
        const obj1009 = this.getEntry(0x1009);
        if (obj1009)
            return obj1009.value;

        return '';
    }

    /**
     * Set object 0x1009 - Manufacturer hardware version.
     *
     * @param {string} version - device hardware version.
     * @param {object} [options] - DataObject creation options.
     * @param {boolean} [options.saveDefault] - save value as default.
     * @since 6.0.0
     */
    setHardwareVersion(version, options = {}) {
        let obj1009 = this.getEntry(0x1009);
        if (obj1009 === undefined) {
            obj1009 = this.addEntry(0x1009, {
                parameterName: 'Manufacturer hardware version',
                objectType: ObjectType.VAR,
                dataType: DataType.VISIBLE_STRING,
                accessType: AccessType.CONSTANT,
            });
        }

        obj1009.value = version;
        if (options.saveDefault)
            obj1009.defaultValue = version;
    }

    /**
     * Get object 0x100A - Manufacturer software version.
     *
     * @returns {string} software version.
     * @since 6.0.0
     */
    getSoftwareVersion() {
        const obj100A = this.getEntry(0x100A);
        if (obj100A)
            return obj100A.value;

        return '';
    }

    /**
     * Set object 0x100A - Manufacturer software version.
     *
     * @param {string} version - device software version.
     * @param {object} [options] - DataObject creation options.
     * @param {boolean} [options.saveDefault] - save value as default.
     * @since 6.0.0
     */
    setSoftwareVersion(version, options = {}) {
        let obj100A = this.getEntry(0x100A);
        if (obj100A === undefined) {
            obj100A = this.addEntry(0x100A, {
                parameterName: 'Manufacturer software version',
                objectType: ObjectType.VAR,
                dataType: DataType.VISIBLE_STRING,
                accessType: AccessType.CONSTANT,
            });
        }

        obj100A.value = version;
        if (options.saveDefault)
            obj100A.defaultValue = version;
    }

    /**
     * Get object 0x100C - Guard time.
     *
     * @returns {number | undefined} guard time in ms, or undefined if the
     * object does not exist.
     * @since 7.0.0
     */
    getGuardTime() {
        const obj100C = this.getEntry(0x100C);
        if (obj100C)
            return obj100C.value;

        return undefined;
    }

    /**
     * Set object 0x100C - Guard time.
     *
     * The guard time multiplied by the life time factor (0x100D) gives the
     * life time for life guarding. A value of zero disables life guarding.
     *
     * @param {number} guardTime - guard time in ms.
     * @param {object} [options] - DataObject creation options.
     * @param {AccessType} [options.accessType] - DataObject access type.
     * @param {boolean} [options.saveDefault] - save value as default.
     * @see CiA301 "Object 100Ch: Guard time" (§7.5.2.11)
     * @since 7.0.0
     */
    setGuardTime(guardTime, options = {}) {
        let obj100C = this.getEntry(0x100C);
        if (!obj100C) {
            obj100C = this.addEntry(0x100C, {
                dataType: DataType.UNSIGNED16,
                parameterName: 'Guard time',
                accessType: options.accessType || AccessType.READ_WRITE,
            });
        }

        obj100C.value = guardTime;
        if (options.saveDefault)
            obj100C.defaultValue = guardTime;
    }

    /**
     * Get object 0x100D - Life time factor.
     *
     * @returns {number | undefined} life time factor, or undefined if the
     * object does not exist.
     * @since 7.0.0
     */
    getLifeTimeFactor() {
        const obj100D = this.getEntry(0x100D);
        if (obj100D)
            return obj100D.value;

        return undefined;
    }

    /**
     * Set object 0x100D - Life time factor.
     *
     * The guard time (0x100C) multiplied by the life time factor gives the
     * life time for life guarding. A value of zero disables life guarding.
     *
     * @param {number} lifeTimeFactor - life time factor.
     * @param {object} [options] - DataObject creation options.
     * @param {AccessType} [options.accessType] - DataObject access type.
     * @param {boolean} [options.saveDefault] - save value as default.
     * @see CiA301 "Object 100Dh: Life time factor" (§7.5.2.12)
     * @since 7.0.0
     */
    setLifeTimeFactor(lifeTimeFactor, options = {}) {
        let obj100D = this.getEntry(0x100D);
        if (!obj100D) {
            obj100D = this.addEntry(0x100D, {
                dataType: DataType.UNSIGNED8,
                parameterName: 'Life time factor',
                accessType: options.accessType || AccessType.READ_WRITE,
            });
        }

        obj100D.value = lifeTimeFactor;
        if (options.saveDefault)
            obj100D.defaultValue = lifeTimeFactor;
    }

    /**
     * Get object 0x1012 - COB-ID TIME.
     *
     * @returns {number | undefined} Time COB-ID, or undefined if the object does not exist.
     * @since 6.0.0
     */
    getTimeCobId() {
        const obj1012 = this.getEntry(0x1012);
        if (obj1012)
            return obj1012.raw.readUInt16LE() & 0x7FF;

        return undefined;
    }

    /**
     * Set object 0x1012 - COB-ID TIME.
     *
     * @param {number} cobId - Time COB-ID (typically 0x100).
     * @param {object} [options] - DataObject creation options.
     * @param {AccessType} [options.accessType] - DataObject access type.
     * @param {boolean} [options.saveDefault] - save value as default.
     * @throws {TypeError} if the COB-ID is not an integer. The COB-ID does
     * not depend on the node-ID, so a $NODEID string is not accepted.
     * @since 6.0.0
     */
    setTimeCobId(cobId, options = {}) {
        if (!Number.isInteger(cobId))
            throw new TypeError('COB-ID TIME must be an integer');

        if (!cobId)
            throw new EdsError('COB-ID TIME may not be 0');

        let obj1012 = this.getEntry(0x1012);
        if (!obj1012) {
            obj1012 = this.addEntry(0x1012, {
                dataType: DataType.UNSIGNED32,
                parameterName: 'COB-ID TIME',
                accessType: options.accessType || AccessType.READ_WRITE,
            });
        }

        const raw = Buffer.from(obj1012.raw);
        raw.writeUInt16LE(cobId & 0x7FF);

        obj1012.raw = raw;
        if (options.saveDefault)
            obj1012.defaultValue = obj1012.value;
    }

    /**
     * Get object 0x1012 [bit 30] - Time producer enable.
     *
     * @returns {boolean} Time producer enable.
     * @since 6.0.0
     */
    getTimeProducerEnable() {
        const obj1012 = this.getEntry(0x1012);
        if (obj1012 && (obj1012.raw[3] & (1 << 6)))
            return true;

        return false;
    }

    /**
     * Set object 0x1012 [bit 30] - Time producer enable.
     *
     * @param {boolean} enable - Time producer enable.
     * @param {object} [options] - DataObject creation options.
     * @param {AccessType} [options.accessType] - DataObject access type.
     * @param {boolean} [options.saveDefault] - save value as default.
     * @since 6.0.0
     */
    setTimeProducerEnable(enable, options = {}) {
        let obj1012 = this.getEntry(0x1012);
        if (!obj1012) {
            obj1012 = this.addEntry(0x1012, {
                dataType: DataType.UNSIGNED32,
                parameterName: 'COB-ID TIME',
                accessType: options.accessType || AccessType.READ_WRITE,
            });
        }

        const raw = Buffer.from(obj1012.raw);
        if (enable)
            raw[3] |= (1 << 6);
        else
            raw[3] &= ~(1 << 6);

        obj1012.raw = raw;
        if (options.saveDefault)
            obj1012.defaultValue = obj1012.value;
    }

    /**
     * Get object 0x1012 [bit 31] - Time consumer enable.
     *
     * @returns {boolean} Time consumer enable.
     * @since 6.0.0
     */
    getTimeConsumerEnable() {
        const obj1012 = this.getEntry(0x1012);
        if (obj1012 && (obj1012.raw[3] & (1 << 7)))
            return true;

        return false;
    }

    /**
     * Set object 0x1012 [bit 31] - Time consumer enable.
     *
     * @param {boolean} enable - Time consumer enable.
     * @param {object} [options] - DataObject creation options.
     * @param {AccessType} [options.accessType] - DataObject access type.
     * @param {boolean} [options.saveDefault] - save value as default.
     * @since 6.0.0
     */
    setTimeConsumerEnable(enable, options = {}) {
        let obj1012 = this.getEntry(0x1012);
        if (!obj1012) {
            obj1012 = this.addEntry(0x1012, {
                dataType: DataType.UNSIGNED32,
                parameterName: 'COB-ID TIME',
                accessType: options.accessType || AccessType.READ_WRITE,
            });
        }

        const raw = Buffer.from(obj1012.raw);
        if (enable)
            raw[3] |= (1 << 7);
        else
            raw[3] &= ~(1 << 7);

        obj1012.raw = raw;
        if (options.saveDefault)
            obj1012.defaultValue = obj1012.value;
    }

    /**
     * Get object 0x1014 - COB-ID EMCY.
     *
     * @returns {number | undefined} Emcy COB-ID, or undefined if the object does not exist.
     * @since 6.0.0
     */
    getEmcyCobId() {
        const obj1014 = this.getEntry(0x1014);
        if (obj1014)
            return obj1014.raw.readUInt16LE() & 0x7FF;

        return undefined;
    }

    /**
     * Set object 0x1014 - COB-ID EMCY.
     *
     * The COB-ID can be a string with a $NODEID term, for example
     * "$NODEID+0x80" from the predefined connection set. The COB-ID then
     * follows the node-ID of the device, and an EDS file gets the formula.
     * Such a COB-ID is always saved as the default value, and it sets the
     * object to valid.
     *
     * @param {number | string} cobId - Emcy COB-ID.
     * @param {object} [options] - DataObject creation options.
     * @param {AccessType} [options.accessType] - DataObject access type.
     * @param {boolean} [options.saveDefault] - save value as default.
     * @since 6.0.0
     */
    setEmcyCobId(cobId, options = {}) {
        let obj1014 = this.getEntry(0x1014);
        if (!obj1014) {
            obj1014 = this.addEntry(0x1014, {
                dataType: DataType.UNSIGNED32,
                parameterName: 'COB-ID EMCY',
                accessType: options.accessType || AccessType.READ_WRITE,
            });
        }

        if (typeof cobId === 'string') {
            setInitialValue(obj1014, cobId);
            return;
        }

        const raw = Buffer.from(obj1014.raw);
        raw.writeUInt16LE(cobId & 0x7FF);

        obj1014.raw = raw;
        if (options.saveDefault)
            obj1014.defaultValue = obj1014.value;
    }

    /**
     * Get object 0x1014 [bit 31] - EMCY valid.
     *
     * @returns {boolean} Emcy valid.
     * @since 6.0.0
     */
    getEmcyValid() {
        const obj1014 = this.getEntry(0x1014);
        if (obj1014 && !(obj1014.raw[3] & (1 << 7)))
            return true;

        return false;
    }

    /**
     * Set object 0x1014 [bit 31] - EMCY valid.
     *
     * @param {boolean} valid - Emcy valid.
     * @param {object} [options] - DataObject creation options.
     * @param {AccessType} [options.accessType] - DataObject access type.
     * @param {boolean} [options.saveDefault] - save value as default.
     * @since 6.0.0
     */
    setEmcyValid(valid, options = {}) {
        let obj1014 = this.getEntry(0x1014);
        if (!obj1014) {
            obj1014 = this.addEntry(0x1014, {
                dataType: DataType.UNSIGNED32,
                parameterName: 'COB-ID EMCY',
                accessType: options.accessType || AccessType.READ_WRITE,
            });
        }

        // Bit 31 is set when the EMCY object is not valid.
        const raw = Buffer.from(obj1014.raw);
        if (valid)
            raw[3] &= ~(1 << 7);
        else
            raw[3] |= (1 << 7);

        obj1014.raw = raw;
        if (options.saveDefault)
            obj1014.defaultValue = obj1014.value;
    }

    /**
     * Get object 0x1015 - Inhibit time EMCY.
     *
     * @returns {number | undefined} Emcy inhibit time in 100 μs, or undefined if the object does not exist.
     * @since 6.0.0
     */
    getEmcyInhibitTime() {
        const obj1015 = this.getEntry(0x1015);
        if (obj1015)
            return obj1015.value;

        return undefined;
    }

    /**
     * Set object 0x1015 - Inhibit time EMCY.
     *
     * @param {number} inhibitTime - inhibit time in multiples of 100 μs.
     * @param {object} [options] - DataObject creation options.
     * @param {AccessType} [options.accessType] - DataObject access type.
     * @param {boolean} [options.saveDefault] - save value as default.
     * @since 6.0.0
     */
    setEmcyInhibitTime(inhibitTime, options = {}) {
        let obj1015 = this.getEntry(0x1015);
        if (!obj1015) {
            obj1015 = this.addEntry(0x1015, {
                dataType: DataType.UNSIGNED16,
                parameterName: 'Inhibit time EMCY',
                accessType: options.accessType || AccessType.READ_WRITE,
            });
        }

        obj1015.value = inhibitTime;
        if (options.saveDefault)
            obj1015.defaultValue = inhibitTime;
    }

    /**
     * Get object 0x1016 - Consumer heartbeat time.
     *
     * @returns {Array<{ nodeId: number, heartbeatTime: number }>} the
     * node-ID and the consumer heartbeat time in ms of each producer.
     * @since 6.0.0
     */
    getHeartbeatConsumers() {
        const consumers = [];

        const obj1016 = this.getEntry(0x1016);
        if (obj1016) {
            const maxSubIndex = obj1016.at(0).value;
            for (let i = 1; i <= maxSubIndex; ++i) {
                const subObj = obj1016.at(i);
                if (!subObj)
                    continue;

                const heartbeatTime = subObj.raw.readUInt16LE(0);
                const nodeId = subObj.raw.readUInt8(2);

                if (nodeId > 0 && nodeId <= 127)
                    consumers.push({ nodeId, heartbeatTime });
            }
        }

        return consumers;
    }

    /**
     * Add an entry to object 0x1016 - Consumer heartbeat time.
     * - bit 0..15 - Heartbeat time in ms.
     * - bit 16..23 - Node-ID of producer.
     * - bit 24..31 - Reserved (0x00);
     *
     * @param {number} nodeId - node-ID [1-127].
     * @param {number} timeout - milliseconds before a timeout is reported.
     * @param {object} [options] - DataObject creation options.
     * @param {number} [options.subIndex] - index to store the entry.
     * @param {AccessType} [options.accessType] - DataObject access type.
     * @param {boolean} [options.saveDefault] - save value as default.
     * @since 6.0.0
     */
    addHeartbeatConsumer(nodeId, timeout, options = {}) {
        if (nodeId < 1 || nodeId > 0x7F)
            throw new RangeError('nodeId must be in range [1-127]');

        if (timeout < 0 || timeout > 0xffff)
            throw new RangeError('timeout must be in range [0-65535]');

        let obj1016 = this.getEntry(0x1016);
        if (obj1016 === undefined) {
            obj1016 = this.addEntry(0x1016, {
                objectType: ObjectType.ARRAY,
                parameterName: 'Consumer heartbeat time',
            });
        }

        for (let i = 1; i <= obj1016.at(0).value; ++i) {
            const subObj = obj1016.at(i);
            if (subObj && subObj.raw.readUInt8(2) === nodeId) {
                nodeId = '0x' + nodeId.toString(16);
                throw new EdsError(`consumer for ${nodeId} already exists`);
            }
        }

        let subIndex = options.subIndex;
        if (!subIndex) {
            // Find first empty index
            for (let i = 1; i <= 255; ++i) {
                if (obj1016.at(i) === undefined) {
                    subIndex = i;
                    break;
                }
            }
        }

        if (!subIndex)
            throw new EdsError('NMT consumer entry full');

        // Install sub entry
        const subObj = this.addSubEntry(0x1016, subIndex, {
            parameterName: `Device 0x${nodeId.toString(16)}`,
            dataType: DataType.UNSIGNED32,
            accessType: options.accessType || AccessType.READ_WRITE,
        });

        const raw = Buffer.alloc(4);
        raw.writeUInt16LE(timeout, 0);
        raw.writeUInt8(nodeId, 2);

        subObj.raw = raw;
        if (options.saveDefault)
            subObj.defaultValue = subObj.value;
    }

    /**
     * Remove an entry from object 0x1016 - Consumer heartbeat time.
     *
     * @param {number} nodeId - node-ID of the entry to remove.
     * @since 6.0.0
     */
    removeHeartbeatConsumer(nodeId) {
        const obj1016 = this.getEntry(0x1016);
        if (obj1016 !== undefined) {
            const maxSubIndex = obj1016.at(0).value;
            for (let i = 1; i <= maxSubIndex; ++i) {
                const subObj = obj1016.at(i);
                if (subObj === undefined)
                    continue;

                if (subObj.raw.readUInt8(2) === nodeId) {
                    obj1016.removeSubObject(i);
                    break;
                }
            }
        }
    }

    /**
     * Get object 0x1017 - Producer heartbeat time.
     *
     * @returns {number | undefined} heartbeat time in ms, or undefined if the object does not exist.
     * @since 6.0.0
     */
    getHeartbeatProducerTime() {
        const obj1017 = this.getEntry(0x1017);
        if (obj1017)
            return obj1017.value;

        return undefined;
    }

    /**
     * Set object 0x1017 - Producer heartbeat time.
     *
     * A value of zero disables the heartbeat.
     *
     * @param {number} producerTime - Producer heartbeat time in ms.
     * @param {object} [options] - DataObject creation options.
     * @param {AccessType} [options.accessType] - DataObject access type.
     * @param {boolean} [options.saveDefault] - save value as default.
     * @since 6.0.0
     */
    setHeartbeatProducerTime(producerTime, options = {}) {
        let obj1017 = this.getEntry(0x1017);
        if (!obj1017) {
            obj1017 = this.addEntry(0x1017, {
                dataType: DataType.UNSIGNED16,
                parameterName: 'Producer heartbeat time',
                accessType: options.accessType || AccessType.READ_WRITE,
            });
        }

        obj1017.value = producerTime;
        if (options.saveDefault)
            obj1017.defaultValue = producerTime;
    }

    /**
     * Get object 0x1018 - Identity object.
     *
     * @returns {Identity | undefined} identity, or undefined if the object does not exist.
     * @since 6.0.0
     */
    getIdentity() {
        const obj1018 = this.getEntry(0x1018);
        if (obj1018) {
            return {
                vendorId: obj1018.at(1).value,
                productCode: obj1018.at(2).value,
                revisionNumber: obj1018.at(3).value,
                serialNumber: obj1018.at(4).value,
            };
        }

        return undefined;
    }

    /**
     * Set object 0x1018 - Identity object.
     * - sub-index 1 - Vendor id.
     * - sub-index 2 - Product code.
     * - sub-index 3 - Revision number.
     * - sub-index 4 - Serial number.
     *
     * @param {object} identity - device identity. A value that is not
     * given is not changed.
     * @param {number} [identity.vendorId] - vendor id.
     * @param {number} [identity.productCode] - product code.
     * @param {number} [identity.revisionNumber] - revision number.
     * @param {number} [identity.serialNumber] - serial number.
     * @param {object} [options] - DataObject creation options.
     * @param {AccessType} [options.accessType] - DataObject access type.
     * @param {boolean} [options.saveDefault] - save value as default.
     * @since 6.0.0
     */
    setIdentity(identity, options = {}) {
        let obj1018 = this.getEntry(0x1018);
        if (!obj1018) {
            obj1018 = this.addEntry(0x1018, {
                parameterName: 'Identity object',
                objectType: ObjectType.RECORD,
            });

            obj1018.addSubObject(1, {
                parameterName: 'Vendor-ID',
                dataType: DataType.UNSIGNED32,
                accessType: options.accessType || AccessType.READ_ONLY,
            });

            obj1018.addSubObject(2, {
                parameterName: 'Product code',
                objectType: ObjectType.VAR,
                dataType: DataType.UNSIGNED32,
                accessType: options.accessType || AccessType.READ_ONLY,
            });

            obj1018.addSubObject(3, {
                parameterName: 'Revision number',
                objectType: ObjectType.VAR,
                dataType: DataType.UNSIGNED32,
                accessType: options.accessType || AccessType.READ_ONLY,
            });

            obj1018.addSubObject(4, {
                parameterName: 'Serial number',
                objectType: ObjectType.VAR,
                dataType: DataType.UNSIGNED32,
                accessType: options.accessType || AccessType.READ_ONLY,
            });
        }

        if (identity.vendorId !== undefined) {
            obj1018.at(1).value = identity.vendorId;
            if (options.saveDefault)
                obj1018.at(1).defaultValue = identity.vendorId;
        }

        if (identity.productCode !== undefined) {
            obj1018.at(2).value = identity.productCode;
            if (options.saveDefault)
                obj1018.at(2).defaultValue = identity.productCode;
        }

        if (identity.revisionNumber !== undefined) {
            obj1018.at(3).value = identity.revisionNumber;
            if (options.saveDefault)
                obj1018.at(3).defaultValue = identity.revisionNumber;
        }

        if (identity.serialNumber !== undefined) {
            obj1018.at(4).value = identity.serialNumber;
            if (options.saveDefault)
                obj1018.at(4).defaultValue = identity.serialNumber;
        }
    }

    /**
     * Get object 0x1019 - Synchronous counter overflow value.
     *
     * @returns {number | undefined} Sync counter overflow value, or undefined if the object does not exist.
     * @since 6.0.0
     */
    getSyncOverflow() {
        const obj1019 = this.getEntry(0x1019);
        if (obj1019)
            return obj1019.value;

        return undefined;
    }

    /**
     * Set object 0x1019 - Synchronous counter overflow value.
     *
     * @param {number} overflow - Sync overflow value.
     * @param {object} [options] - DataObject creation options.
     * @param {AccessType} [options.accessType] - DataObject access type.
     * @param {boolean} [options.saveDefault] - save value as default.
     * @since 6.0.0
     */
    setSyncOverflow(overflow, options = {}) {
        overflow = overflow & 0xff;

        let obj1019 = this.getEntry(0x1019);
        if (!obj1019) {
            obj1019 = this.addEntry(0x1019, {
                dataType: DataType.UNSIGNED8,
                parameterName: 'Synchronous counter overflow value',
                accessType: options.accessType || AccessType.READ_WRITE,
                defaultValue: overflow,
            });
        }

        obj1019.value = overflow;
        if (options.saveDefault)
            obj1019.defaultValue = overflow;
    }

    /**
     * Get object 0x1028 - Emergency consumer object.
     *
     * @returns {Array<number>} Emcy consumer COB-IDs.
     * @since 6.0.0
     */
    getEmcyConsumers() {
        const consumers = [];

        const obj1028 = this.getEntry(0x1028);
        if (obj1028) {
            const maxSubIndex = obj1028.at(0).value;
            for (let i = 1; i <= maxSubIndex; ++i) {
                const subEntry = obj1028.at(i);
                if (!subEntry)
                    continue;

                if (!(subEntry.value >> 31))
                    consumers.push(subEntry.value & 0x7ff);
            }
        }

        return consumers;
    }

    /**
     * Add an entry to object 0x1028 - Emergency consumer object.
     * - bit 0..10 - CAN-ID.
     * - bit 11..30 - Reserved (0x00).
     * - bit 31 - 0 = valid, 1 = invalid.
     *
     * The sub-index is the node-ID of the emergency producer. For a COB-ID
     * in the range 0x81 to 0xFF the default sub-index is the COB-ID minus
     * 0x80. For other COB-IDs the default is the first free sub-index.
     *
     * @param {number} cobId - COB-ID to add.
     * @param {object} [options] - DataObject creation options.
     * @param {number} [options.subIndex] - index to store the entry.
     * @param {string} [options.parameterName] - DataObject name.
     * @param {AccessType} [options.accessType] - DataObject access type.
     * @param {boolean} [options.saveDefault] - save value as default.
     * @since 6.0.0
     */
    addEmcyConsumer(cobId, options = {}) {
        if (cobId > 0x7FF)
            throw new RangeError('CAN extended frames not supported');

        let obj1028 = this.getEntry(0x1028);
        if (!obj1028) {
            obj1028 = this.addEntry(0x1028, {
                objectType: ObjectType.ARRAY,
                parameterName: options.parameterName || 'Emergency consumer object',
            });
        }

        for (let i = 1; i <= obj1028.at(0).value; ++i) {
            const subObj = this.getSubEntry(0x1028, i);
            if (subObj && subObj.raw.readUInt16LE() === cobId) {
                cobId = '0x' + cobId.toString(16);
                throw new EdsError(`EMCY consumer ${cobId} already exists`);
            }
        }

        let subIndex = options.subIndex;
        if (!subIndex && cobId > 0x80 && cobId <= 0xFF) {
            // The sub-index is the node-ID of the producer
            if (obj1028.at(cobId - 0x80) === undefined)
                subIndex = cobId - 0x80;
        }

        if (!subIndex) {
            // Find first empty index
            for (let i = 1; i <= 127; ++i) {
                if (obj1028.at(i) === undefined) {
                    subIndex = i;
                    break;
                }
            }
        }

        if (!subIndex)
            throw new EdsError('entry full');

        const subObj = this.addSubEntry(0x1028, subIndex, {
            parameterName: `Emergency consumer ${subIndex}`,
            dataType: DataType.UNSIGNED32,
            accessType: options.accessType || AccessType.READ_WRITE,
        });

        subObj.value = cobId;
        if (options.saveDefault)
            subObj.defaultValue = cobId;
    }

    /**
     * Remove an entry from object 0x1028 - Emergency consumer object.
     *
     * @param {number} cobId - COB-ID of the entry to remove.
     * @since 6.0.0
     */
    removeEmcyConsumer(cobId) {
        const obj1028 = this.getEntry(0x1028);
        if (obj1028 !== undefined) {
            for (let i = 1; i <= obj1028.at(0).value; ++i) {
                const subObject = obj1028.at(i);
                if (subObject === undefined)
                    continue;

                const value = subObject.value;
                if (value >> 31)
                    continue; // Invalid

                if ((value & 0x7FF) === cobId) {
                    obj1028.removeSubObject(i);
                    break;
                }
            }
        }
    }

    /**
     * Get SDO server parameters.
     *
     * @returns {Array<SdoParameter>} the SDO server parameters that are
     * valid. The node-ID is the SDO client, or 0 for any client.
     * @see CiA301 "SDO services" (§7.2.4.2)
     * @since 6.0.0
     */
    getSdoServerParameters() {
        const parameters = [];

        for (const [index, entry] of this.entries()) {
            if (index < 0x1200 || index > 0x127F)
                continue;

            const result = this._parseSdoServerParameter(entry);
            if (result)
                parameters.push(result);
        }

        return parameters;
    }

    /**
     * Add an SDO server parameter object.
     *
     * Object 0x1200..0x127F - SDO server parameter.
     *
     * Sub-index 1/2:
     * - bit 0..10 - CAN base frame.
     * - bit 11..28 - CAN extended frame.
     * - bit 29 - Frame type (base or extended).
     * - bit 30 - Dynamically allocated.
     * - bit 31 - 0 if the SDO exists and is valid, 1 if it does not.
     *
     * Sub-index 3 (optional):
     * - bit 0..7 - Node-ID of the SDO client.
     *
     * A COB-ID can be a string with a $NODEID term, for example
     * "$NODEID+0x580". The COB-ID then follows the node-ID of the device,
     * and an EDS file gets the formula. Such a COB-ID is always saved as
     * the default value.
     *
     * @param {number} nodeId - node-ID [0-127]. The value 0
     * means any client.
     * @param {number | string} [cobIdTx] - COB-ID for outgoing messages
     * (to client). The default is "$NODEID+0x580", from the predefined
     * connection set.
     * @param {number | string} [cobIdRx] - COB-ID for incoming messages
     * (from client). The default is "$NODEID+0x600", from the predefined
     * connection set.
     * @param {object} [options] - DataObject creation options.
     * @param {number} [options.index] - DataObject index [0x1200-0x127F].
     * @param {string} [options.parameterName] - DataObject name.
     * @param {AccessType} [options.accessType] - DataObject access type.
     * @param {boolean} [options.saveDefault] - save value as default.
     * @since 6.0.0
     */
    addSdoServerParameter(nodeId, cobIdTx = '$NODEID+0x580',
        cobIdRx = '$NODEID+0x600', options = {}) {

        if (nodeId < 0 || nodeId > 0x7F)
            throw new RangeError('nodeId must be in range [0-127]');

        let index = options.index;
        if (index) {
            if (this.getEntry(options.index))
                throw new EdsError(`index ${options.index} already in use`);
        }
        else {
            index = 0x1200;
            for (; index <= 0x127F; ++index) {
                if (this.getEntry(index) === undefined)
                    break;
            }
        }

        const obj = this.addEntry(index, {
            objectType: ObjectType.RECORD,
            parameterName: options.parameterName || 'SDO server parameter',
        });

        const subObj1 = obj.addSubObject(1, {
            parameterName: 'COB-ID client to server',
            dataType: DataType.UNSIGNED32,
            accessType: options.accessType || AccessType.READ_WRITE,
        });

        const subObj2 = obj.addSubObject(2, {
            parameterName: 'COB-ID server to client',
            dataType: DataType.UNSIGNED32,
            accessType: options.accessType || AccessType.READ_WRITE,
        });

        const subObj3 = obj.addSubObject(3, {
            parameterName: 'Node-ID of the SDO client',
            dataType: DataType.UNSIGNED8,
            accessType: options.accessType || AccessType.READ_WRITE,
        });

        setInitialValue(subObj1, cobIdRx, options.saveDefault);
        setInitialValue(subObj2, cobIdTx, options.saveDefault);
        setInitialValue(subObj3, nodeId, options.saveDefault);

        /**
         * An SDO server parameter object was added.
         *
         * @event ObjectDictionary#newSdoServerParameter
         * @type {SdoParameter}
         * @since 7.0.0
         */
        const parsed = this._parseSdoServerParameter(obj);
        if (parsed)
            this.emit('newSdoServerParameter', parsed);
    }

    /**
     * Remove an SDO server parameter object.
     *
     * @param {number} nodeId - node-ID [1-127].
     * @since 6.0.0
     */
    removeSdoServerParameter(nodeId) {
        for (const [index, entry] of this.entries()) {
            if (index < 0x1200 || index > 0x127F)
                continue;

            const result = this._parseSdoServerParameter(entry);
            if (result && result.nodeId === nodeId) {
                this.removeEntry(index);

                /**
                 * An SDO server parameter object was removed.
                 *
                 * @event ObjectDictionary#removeSdoServerParameter
                 * @type {SdoParameter}
                 * @since 7.0.0
                 */
                this.emit('removeSdoServerParameter', result);

                break;
            }
        }
    }

    /**
     * Get SDO client parameters.
     *
     * @returns {Array<SdoParameter>} the SDO client parameters that are
     * valid. The node-ID is the SDO server.
     * @see CiA301 "SDO services" (§7.2.4.2)
     * @since 6.0.0
     */
    getSdoClientParameters() {
        const parameters = [];

        for (const [index, entry] of this.entries()) {
            if (index < 0x1280 || index > 0x12FF)
                continue;

            const result = this._parseSdoClientParameter(entry);
            if (result)
                parameters.push(result);
        }

        return parameters;
    }

    /**
     * Add an SDO client parameter object.
     *
     * Object 0x1280..0x12FF - SDO client parameter.
     *
     * Sub-index 1/2:
     * - bit 0..10 - CAN base frame.
     * - bit 11..28 - CAN extended frame.
     * - bit 29 - Frame type (base or extended).
     * - bit 30 - Dynamically allocated.
     * - bit 31 - 0 if the SDO exists and is valid, 1 if it does not.
     *
     * Sub-index 3:
     * - bit 0..7 - Node-ID of the SDO server.
     *
     * A COB-ID can be a string with a $NODEID term. The COB-ID then follows
     * the node-ID of this device, and an EDS file gets the formula. Such a
     * COB-ID is always saved as the default value.
     *
     * @param {number} nodeId - node-ID [1-127].
     * @param {number | string} [cobIdTx] - COB-ID for outgoing messages
     * (to server). The default is 0x600.
     * @param {number | string} [cobIdRx] - COB-ID for incoming messages
     * (from server). The default is 0x580.
     * @param {object} [options] - DataObject creation options.
     * @param {number} [options.index] - DataObject index [0x1280-0x12FF].
     * @param {string} [options.parameterName] - DataObject name.
     * @param {AccessType} [options.accessType] - DataObject access type.
     * @param {boolean} [options.saveDefault] - save value as default.
     * @since 6.0.0
     */
    addSdoClientParameter(
        nodeId, cobIdTx = 0x600, cobIdRx = 0x580, options = {}) {

        if (!nodeId || nodeId < 1 || nodeId > 0x7F)
            throw new RangeError('nodeId must be in range [1-127]');

        let index = options.index;
        if (index) {
            if (this.getEntry(options.index))
                throw new EdsError(`index ${options.index} already in use`);
        }
        else {
            index = 0x1280;
            for (; index <= 0x12FF; ++index) {
                if (this.getEntry(index) === undefined)
                    break;
            }
        }

        const obj = this.addEntry(index, {
            objectType: ObjectType.RECORD,
            parameterName: options.parameterName || 'SDO client parameter',
        });

        const subObj1 = obj.addSubObject(1, {
            parameterName: 'COB-ID client to server',
            dataType: DataType.UNSIGNED32,
            accessType: options.accessType || AccessType.READ_WRITE,
        });

        const subObj2 = obj.addSubObject(2, {
            parameterName: 'COB-ID server to client',
            dataType: DataType.UNSIGNED32,
            accessType: options.accessType || AccessType.READ_WRITE,
        });

        const subObj3 = obj.addSubObject(3, {
            parameterName: 'Node-ID of the SDO server',
            dataType: DataType.UNSIGNED8,
            accessType: options.accessType || AccessType.READ_WRITE,
        });

        setInitialValue(subObj1, cobIdTx, options.saveDefault);
        setInitialValue(subObj2, cobIdRx, options.saveDefault);
        setInitialValue(subObj3, nodeId, options.saveDefault);

        /**
         * An SDO client parameter object was added.
         *
         * @event ObjectDictionary#newSdoClientParameter
         * @type {SdoParameter}
         * @since 7.0.0
         */
        const parsed = this._parseSdoClientParameter(obj);
        if (parsed)
            this.emit('newSdoClientParameter', parsed);
    }

    /**
     * Remove an SDO client parameter object.
     *
     * @param {number} nodeId - node-ID [1-127].
     * @since 6.0.0
     */
    removeSdoClientParameter(nodeId) {
        for (const [index, entry] of this.entries()) {
            if (index < 0x1280 || index > 0x12FF)
                continue;

            const result = this._parseSdoClientParameter(entry);
            if (result && result.nodeId === nodeId) {
                this.removeEntry(index);

                /**
                 * An SDO client parameter object was removed.
                 *
                 * @event ObjectDictionary#removeSdoClientParameter
                 * @type {SdoParameter}
                 * @since 7.0.0
                 */
                this.emit('removeSdoClientParameter', result);

                break;
            }
        }
    }

    /**
     * Get RPDO communication/mapping parameters.
     *
     * @returns {Array<PdoParameter>} the RPDOs that are valid.
     * @throws {EdsError} if an RPDO has a mapping parameter that is
     * missing or not supported.
     * @since 6.0.0
     */
    getReceivePdos() {
        const rpdo = [];

        for (const index of this.keys()) {
            if (index < 0x1400 || index > 0x15FF)
                continue;

            const pdo = this._parsePdo(index);
            if (!pdo)
                continue;

            // Not used by RPDOs
            delete pdo.syncStart;
            delete pdo.rtrAllowed;

            rpdo.push(pdo);
        }

        return rpdo;
    }

    /**
     * Create a RPDO communication/mapping parameter object.
     *
     * Object 0x1400..0x15FF - RPDO communication parameter
     *
     * Sub-index 1 (mandatory):
     * - bit 0..10 - CAN base frame.
     * - bit 11..28 - CAN extended frame.
     * - bit 29 - Frame type.
     * - bit 30 - Reserved.
     * - bit 31 - 0 if the RPDO is valid, 1 if it is not.
     *
     * Sub-index 2 (mandatory):
     * - bit 0..7 - Transmission type.
     *
     * Sub-index 3 (optional):
     * - bit 0..15 - Inhibit time.
     *
     * Object 0x1600..0x17FF - RPDO mapping parameter
     * - bit 0..7 - Bit length.
     * - bit 8..15 - Sub-index.
     * - bit 16..31 - Index.
     *
     * The mapping parameter has 8 sub-indexes, or one for each object if
     * the RPDO maps more than 8. Sub-index 0 is the number of mapped
     * objects. A master can map more objects with SDO.
     *
     * A synchronous RPDO (transmission type 0..240) writes its data to the
     * mapped objects at the next SYNC. If the object dictionary has no
     * 0x1005 (COB-ID SYNC), then this method adds it with the value 0x80.
     * The inhibit time of an RPDO is not used.
     *
     * @param {PdoData} pdo - PDO data. An RPDO does not use eventTime and
     * syncStart.
     * @param {object} [options] - optional arguments.
     * @param {number} [options.index] - DataObject index [0x1400-0x15ff].
     * @param {number} [options.mappingSize] - number of mapping
     * sub-indexes [1-64] (since 7.0.0).
     * @param {Array<string> | string} [options.parameterName] - names of
     * the communication parameter and the mapping parameter. A string is
     * the name of the communication parameter.
     * @param {AccessType} [options.accessType] - DataObject access type.
     * @param {boolean} [options.saveDefault] - save value as default.
     * @throws {RangeError} if the objects do not fit in the mapping
     * sub-indexes.
     * @fires ObjectDictionary#newRpdo
     * @since 6.0.0
     */
    addReceivePdo(pdo, options = {}) {
        const cobId = resolveDefault(pdo.cobId, this._nodeId);
        for (const [index, entry] of this.entries()) {
            if (index < 0x1400 || index > 0x15FF)
                continue;

            const subObj = entry.at(1);
            if (subObj && subObj.value === cobId) {
                const hex = '0x' + cobId.toString(16);
                throw new EdsError(`RPDO ${hex} already exists`);
            }
        }

        let index = options.index;
        if (index) {
            if (this.getEntry(options.index))
                throw new EdsError(`index ${options.index} already in use`);
        }
        else {
            index = 0x1400;
            for (; index <= 0x15FF; ++index) {
                if (this.getEntry(index) === undefined)
                    break;
            }
        }

        if (index < 0x1400 || index > 0x15FF)
            throw new RangeError('index must be in range [0x1400-0x15FF]');

        this._checkMappingSize(pdo.dataObjects, options.mappingSize);

        const transmissionType = (pdo.transmissionType !== undefined)
            ? pdo.transmissionType : 254;

        if (transmissionType <= 240)
            this._requireSyncCobId();

        let commName = 'RPDO communication parameter';
        let mapName = 'RPDO mapping parameter';
        if (options.parameterName) {
            if (Array.isArray(options.parameterName)) {
                commName = options.parameterName[0] || commName;
                mapName = options.parameterName[1] || mapName;
            }
            else {
                commName = options.parameterName || commName;
            }
        }

        const commObj = this.addEntry(index, {
            objectType: ObjectType.RECORD,
            parameterName: commName,
        });

        const commSub1 = commObj.addSubObject(1, {
            parameterName: 'COB-ID used by RPDO',
            dataType: DataType.UNSIGNED32,
            accessType: options.accessType || AccessType.READ_WRITE,
        });

        setInitialValue(commSub1, pdo.cobId, options.saveDefault);

        const commSub2 = commObj.addSubObject(2, {
            parameterName: 'transmission type',
            dataType: DataType.UNSIGNED8,
            accessType: options.accessType || AccessType.READ_WRITE,
        });

        commSub2.value = transmissionType;
        if (options.saveDefault)
            commSub2.defaultValue = commSub2.value;

        const commSub3 = commObj.addSubObject(3, {
            parameterName: 'inhibit time',
            dataType: DataType.UNSIGNED16,
            accessType: options.accessType || AccessType.READ_WRITE,
        });

        commSub3.value = pdo.inhibitTime || 0;
        if (options.saveDefault)
            commSub3.defaultValue = commSub3.value;

        commObj.addSubObject(4, {
            // Not used
            parameterName: 'compatibility entry',
            dataType: DataType.UNSIGNED8,
            accessType: options.accessType || AccessType.READ_WRITE,
        });

        commObj.addSubObject(5, {
            // Not used
            parameterName: 'event timer',
            dataType: DataType.UNSIGNED16,
            accessType: options.accessType || AccessType.READ_WRITE,
        });


        this._addPdoMapping(index + 0x200, mapName, pdo.dataObjects, options);

        const parsed = this._parsePdo(index);
        if (parsed) {
            /**
             * A new receive PDO was mapped.
             *
             * @event ObjectDictionary#newRpdo
             * @type {PdoParameter}
             * @since 6.0.0
             */
            this.emit('newRpdo', parsed);
        }
    }

    /**
     * Remove an RPDO communication/mapping parameter object.
     *
     * Pass a number to find the RPDO by its COB-ID. Pass an object with
     * an index, such as an entry from getReceivePdos(), to remove the RPDO at
     * that communication parameter index. Only the index form can remove a
     * RPDO that is not valid, because such a RPDO has no usable COB-ID.
     *
     * @param {number | { index: number }} target - COB-ID used by the
     * RPDO, or an object with the communication parameter index
     * (0x1400..0x15FF, since 6.3.0).
     * @returns {PdoParameter | { index: number, pdoNumber: number } | undefined}
     * removed RPDO, or undefined if none matched. A RPDO that is not
     * valid gives an object with only its index and its PDO number.
     * @fires ObjectDictionary#removeRpdo
     * @since 6.0.0
     */
    removeReceivePdo(target) {
        const index = this._findPdoIndex(target, 0x1400, 0x15FF);
        if (index === null)
            return undefined;

        const pdo = this._tryParsePdo(index);
        this.removeEntry(index);
        if (this.getEntry(index + 0x200))
            this.removeEntry(index + 0x200);

        if (!pdo)
            return { index, pdoNumber: (index & 0x1FF) + 1 };

        /**
         * A receive PDO was removed.
         *
         * @event ObjectDictionary#removeRpdo
         * @type {PdoParameter}
         * @since 6.0.0
         */
        this.emit('removeRpdo', pdo);

        return pdo;
    }

    /**
     * Get TPDO communication/mapping parameters.
     *
     * @returns {Array<PdoParameter>} the TPDOs that are valid.
     * @throws {EdsError} if a TPDO has a mapping parameter that is
     * missing or not supported.
     * @since 6.0.0
     */
    getTransmitPdos() {
        const tpdo = [];

        for (const index of this.keys()) {
            if (index < 0x1800 || index > 0x19FF)
                continue;

            const pdo = this._parsePdo(index);
            if (!pdo)
                continue;

            tpdo.push(pdo);
        }

        return tpdo;
    }

    /**
     * Create a TPDO communication/mapping parameter object.
     *
     * Object 0x1800..0x19FF - TPDO communication parameter
     *
     * Sub-index 1 (mandatory):
     * - bit 0..10 - CAN base frame.
     * - bit 11..28 - CAN extended frame.
     * - bit 29 - Frame type.
     * - bit 30 - 0 if RTR is allowed, 1 if it is not.
     * - bit 31 - 0 if the TPDO is valid, 1 if it is not.
     *
     * Sub-index 2 (mandatory):
     * - bit 0..7 - Transmission type.
     *
     * Sub-index 3 (optional):
     * - bit 0..15 - Inhibit time.
     *
     * Sub-index 5 (optional):
     * - bit 0..15 - Event timer value.
     *
     * Sub-index 6 (optional):
     * - bit 0..7 - SYNC start value.
     *
     * Object 0x1A00..0x1BFF - TPDO mapping parameter
     * - bit 0..7 - Bit length.
     * - bit 8..15 - Sub-index.
     * - bit 16..31 - Index.
     *
     * The mapping parameter has 8 sub-indexes, or one for each object if
     * the TPDO maps more than 8. Sub-index 0 is the number of mapped
     * objects. A master can map more objects with SDO.
     *
     * A synchronous TPDO (transmission type 0..240 or 252) needs 0x1005
     * (COB-ID SYNC). If the object dictionary does not have it, then this
     * method adds it with the value 0x80. A TPDO with the transmission
     * type 252 or 253 is sent only on a remote frame (RTR).
     *
     * @param {PdoData} pdo - PDO data.
     * @param {object} [options] - optional arguments.
     * @param {number} [options.index] - DataObject index [0x1800-0x19ff].
     * @param {number} [options.mappingSize] - number of mapping
     * sub-indexes [1-64] (since 7.0.0).
     * @param {Array<string> | string} [options.parameterName] - names of
     * the communication parameter and the mapping parameter. A string is
     * the name of the communication parameter.
     * @param {AccessType} [options.accessType] - DataObject access type.
     * @param {boolean} [options.saveDefault] - save value as default.
     * @throws {RangeError} if the objects do not fit in the mapping
     * sub-indexes.
     * @fires ObjectDictionary#newTpdo
     * @since 6.0.0
     */
    addTransmitPdo(pdo, options = {}) {
        const cobId = resolveDefault(pdo.cobId, this._nodeId);
        for (const [index, entry] of this.entries()) {
            if (index < 0x1800 || index > 0x19FF)
                continue;

            const subObj = entry.at(1);
            if (subObj && subObj.value === cobId) {
                const hex = '0x' + cobId.toString(16);
                throw new EdsError(`TPDO ${hex} already exists`);
            }
        }

        let index = options.index;
        if (index) {
            if (this.getEntry(options.index))
                throw new EdsError(`index ${options.index} already in use`);
        }
        else {
            index = 0x1800;
            for (; index <= 0x19FF; ++index) {
                if (this.getEntry(index) === undefined)
                    break;
            }
        }

        if (index < 0x1800 || index > 0x19FF)
            throw new RangeError('index must be in range [0x1800-0x19FF]');

        this._checkMappingSize(pdo.dataObjects, options.mappingSize);

        const transmissionType = (pdo.transmissionType !== undefined)
            ? pdo.transmissionType : 254;

        if (transmissionType <= 240 || transmissionType === 252)
            this._requireSyncCobId();

        let commName = 'TPDO communication parameter';
        let mapName = 'TPDO mapping parameter';
        if (options.parameterName) {
            if (Array.isArray(options.parameterName)) {
                commName = options.parameterName[0] || commName;
                mapName = options.parameterName[1] || mapName;
            }
            else {
                commName = options.parameterName || commName;
            }
        }

        const commEntry = this.addEntry(index, {
            objectType: ObjectType.RECORD,
            parameterName: commName,
        });

        const commSub1 = commEntry.addSubObject(1, {
            parameterName: 'COB-ID used by TPDO',
            dataType: DataType.UNSIGNED32,
            accessType: options.accessType || AccessType.READ_WRITE,
        });

        setInitialValue(commSub1, pdo.cobId, options.saveDefault);

        const commSub2 = commEntry.addSubObject(2, {
            parameterName: 'transmission type',
            dataType: DataType.UNSIGNED8,
            accessType: options.accessType || AccessType.READ_WRITE,
        });

        commSub2.value = transmissionType;
        if (options.saveDefault)
            commSub2.defaultValue = commSub2.value;

        const commSub3 = commEntry.addSubObject(3, {
            parameterName: 'inhibit time',
            dataType: DataType.UNSIGNED16,
            accessType: options.accessType || AccessType.READ_WRITE,
        });

        commSub3.value = pdo.inhibitTime || 0;
        if (options.saveDefault)
            commSub3.defaultValue = commSub3.value;

        commEntry.addSubObject(4, {
            parameterName: 'compatibility entry',
            dataType: DataType.UNSIGNED8,
            accessType: options.accessType || AccessType.READ_WRITE,
        });

        const commSub5 = commEntry.addSubObject(5, {
            parameterName: 'event timer',
            dataType: DataType.UNSIGNED16,
            accessType: options.accessType || AccessType.READ_WRITE,
        });

        commSub5.value = pdo.eventTime || 0;
        if (options.saveDefault)
            commSub5.defaultValue = commSub5.value;

        const commSub6 = commEntry.addSubObject(6, {
            parameterName: 'SYNC start value',
            dataType: DataType.UNSIGNED8,
            accessType: options.accessType || AccessType.READ_WRITE,
        });

        commSub6.value = pdo.syncStart || 0;
        if (options.saveDefault)
            commSub6.defaultValue = commSub6.value;

        this._addPdoMapping(index + 0x200, mapName, pdo.dataObjects, options);

        const parsed = this._parsePdo(index);
        if (parsed) {
            /**
             * A new transmit PDO was mapped.
             *
             * @event ObjectDictionary#newTpdo
             * @type {PdoParameter}
             * @since 6.0.0
             */
            this.emit('newTpdo', parsed);
        }
    }

    /**
     * Remove a TPDO communication/mapping parameter object.
     *
     * Pass a number to find the TPDO by its COB-ID. Pass an object with
     * an index, such as an entry from getTransmitPdos(), to remove the TPDO at
     * that communication parameter index. Only the index form can remove a
     * TPDO that is not valid, because such a TPDO has no usable COB-ID.
     *
     * @param {number | { index: number }} target - COB-ID used by the
     * TPDO, or an object with the communication parameter index
     * (0x1800..0x19FF, since 6.3.0).
     * @returns {PdoParameter | { index: number, pdoNumber: number } | undefined}
     * removed TPDO, or undefined if none matched. A TPDO that is not
     * valid gives an object with only its index and its PDO number.
     * @fires ObjectDictionary#removeTpdo
     * @since 6.0.0
     */
    removeTransmitPdo(target) {
        const index = this._findPdoIndex(target, 0x1800, 0x19FF);
        if (index === null)
            return undefined;

        const pdo = this._tryParsePdo(index);
        this.removeEntry(index);
        if (this.getEntry(index + 0x200))
            this.removeEntry(index + 0x200);

        if (!pdo)
            return { index, pdoNumber: (index & 0x1FF) + 1 };

        /**
         * A transmit PDO was removed.
         *
         * @event ObjectDictionary#removeTpdo
         * @type {PdoParameter}
         * @since 6.0.0
         */
        this.emit('removeTpdo', pdo);

        return pdo;
    }

    /**
     * Get the number of mapping sub-indexes of a new PDO.
     *
     * @param {Array<DataObject>} dataObjects - objects to map.
     * @param {number} [mappingSize] - number of mapping sub-indexes.
     * @returns {number} the number of mapping sub-indexes.
     * @throws {RangeError} if the mapping does not fit.
     * @private
     */
    _checkMappingSize(dataObjects, mappingSize) {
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
     * @param {number} index - index of the mapping parameter.
     * @param {string} parameterName - name of the mapping parameter.
     * @param {Array<DataObject>} dataObjects - objects to map.
     * @param {object} options - the options of addReceivePdo() or
     * addTransmitPdo().
     * @private
     */
    _addPdoMapping(index, parameterName, dataObjects, options) {
        const mappingSize = this._checkMappingSize(
            dataObjects, options.mappingSize);

        const accessType = options.accessType || AccessType.READ_WRITE;
        const mapEntry = this.addEntry(index, {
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
     * Add object 0x1005 (COB-ID SYNC) with the CiA 301 default 0x80, if the
     * object dictionary does not have it. A synchronous PDO needs it.
     *
     * @private
     */
    _requireSyncCobId() {
        if (this.getEntry(0x1005) === undefined)
            this.setSyncCobId(0x80, { saveDefault: true });
    }

    /**
     * Find the communication parameter index of a PDO to remove.
     *
     * @param {number | { index: number }} target - COB-ID, or an object
     * with an index.
     * @param {number} first - first communication parameter index.
     * @param {number} last - last communication parameter index.
     * @returns {number | null} the index, or null if no PDO matched.
     * @private
     */
    _findPdoIndex(target, first, last) {
        if (target !== null && typeof target === 'object') {
            const index = target.index;
            if (index < first || index > last || !this.getEntry(index))
                return null;

            return index;
        }

        for (const index of this.keys()) {
            if (index < first || index > last)
                continue;

            const pdo = this._parsePdo(index);
            if (pdo && pdo.cobId === target)
                return index;
        }

        return null;
    }

    /**
     * Parse a PDO, but give null for a PDO that is not valid or not
     * supported, instead of an error.
     *
     * @param {number} index - PDO communication parameter index.
     * @returns {PdoParameter | null} parsed PDO data, or null.
     * @private
     */
    _tryParsePdo(index) {
        try {
            return this._parsePdo(index);
        }
        catch (e) {
            if (e instanceof EdsError)
                return null;

            throw e;
        }
    }

    /**
     * Parse a pair of PDO communication/mapping parameters.
     *
     * @param {number} index - PDO communication parameter index.
     * @returns {PdoParameter | null} parsed PDO data, or null if the PDO
     * is not valid.
     * @throws {EdsError} if a parameter is missing or not supported.
     * @private
     */
    _parsePdo(index) {
        const commEntry = this.getEntry(index);
        if (!commEntry) {
            index = '0x' + index.toString(16);
            throw new EdsError(`missing communication parameter (${index})`);
        }

        const mapEntry = this.getEntry(index + 0x200);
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

            let obj = this.getEntry(dataIndex);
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

    /**
     * Parse an SDO client/server parameter object.
     *
     * @param {DataObject} entry - entry to parse.
     * @returns {null | Array<number>} [ COB-ID client to server, COB-ID
     * server to client, node-ID ], or null if the SDO is not valid.
     * @since 6.0.0
     * @private
     */
    _parseSdoParameter(entry) {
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
     * @private
     */
    _parseSdoServerParameter(entry) {
        const result = this._parseSdoParameter(entry);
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
     * @private
     */
    _parseSdoClientParameter(entry) {
        const result = this._parseSdoParameter(entry);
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
}

module.exports = {
    EdsError, DataObject, ObjectDictionary,
};
