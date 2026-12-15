/**
 * @file Converts between the canopen-eds model and DataObject entries, as
 * CiA 306 defines it.
 * @author Wilkins White
 * @copyright 2024 Daxbot
 */

const { ObjectType, DataType, EdsError } = require('canopen-eds');

// Local modules
const rawToType = require('./functions/raw_to_type');
const typeToRaw = require('./functions/type_to_raw');

/** @import { DataObject, DataObjectData } from './data_object' */

/**
 * Copy a model object. A model holds only plain objects, arrays and
 * primitive values.
 *
 * @param {*} value - the value to copy.
 * @returns {*} the copy.
 * @see CiA306 "Basic structure" (§4.2)
 * @since 7.0.0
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
 * @since 7.0.0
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
 * @since 7.0.0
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
 * @since 7.0.0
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
 * @since 7.0.0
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
 * @since 7.0.0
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
 * Replace the $NODEID term of a default value with the node id.
 *
 * A default value can be a sum of integers and one $NODEID term, for example
 * "$NODEID+0x600". A value that has no $NODEID term is returned as it is.
 *
 * @param {*} value - default value.
 * @param {number} nodeId - node id, or 0 if the node has no id.
 * @returns {*} the default value to convert to raw data.
 * @see CiA306 "Object descriptions" (§4.6.3)
 * @since 7.0.0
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
 * @see CiA306 "Basic structure" (§4.2)
 * @since 7.0.0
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
 * @see CiA306 "Object descriptions" (§4.6.3)
 * @since 7.0.0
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
 * @since 7.0.0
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
 * @see CiA306 "Object descriptions" (§4.6.3)
 * @since 7.0.0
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
 * @see CiA306 "Object descriptions" (§4.6.3)
 * @since 7.0.0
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

        if (rewrite || originalValue !== obj.defaultValue) {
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
 * Get the raw value of a ParameterValue of a DCF file.
 *
 * @param {DataObject} obj - the data object.
 * @param {*} value - the ParameterValue, as parseEdsValue gives it.
 * @returns {Buffer | undefined} the raw value, or undefined if there is no
 * ParameterValue.
 * @see CiA306 "Parameter value in standard description" (§5.3.1)
 * @since 7.0.0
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
 * @since 7.0.0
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
 * @see CiA306 "Object descriptions" (§4.6.3)
 * @since 7.0.0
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

module.exports = {
    copyModel,
    parseEdsInteger,
    parseEdsValue,
    formatEdsValue,
    resolveDefault,
    isModel,
    parseLimit,
    parseFactor,
    modelToEntry,
    entryToModel,
    parameterRaw,
    applyParameterValue,
    loadSubIndex0,
};
