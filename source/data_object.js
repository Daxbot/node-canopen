/**
 * @file Implements the data object, an entry of a CANopen object dictionary
 * @author Wilkins White
 * @copyright 2024 Daxbot
 */

const EventEmitter = require('node:events');

const { ObjectType, AccessType, DataType, EdsError } = require('canopen-eds');

const rawToType = require('./functions/raw_to_type');
const typeToRaw = require('./functions/type_to_raw');
const { resolveDefault } = require('./eds');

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
 * @property {boolean | number} [compactSubObj] - the number of sub-entries
 * to create after sub-index 0, from 1 to 254. The value true means 1. Each
 * sub-entry gets the data type, access type, default value, limits and PDO
 * mapping of this data. Only an ARRAY, a RECORD or a DEFSTRUCT can have it.
 * @property {number | bigint | string | boolean | Date} [defaultValue] -
 * default value. A string can have a $NODEID term, for example
 * "$NODEID+0x600".
 * @property {number} [scaleFactor] - multiplier for numeric types.
 * @property {number} [objFlags] - object flags.
 * @see CiA306 "Object descriptions" (§4.6.3)
 */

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
         * The compactSubObj value of the creation data. The number of
         * sub-entries can change later, see subNumber.
         *
         * @type {boolean | number | undefined}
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
                    if (this.compactSubObj !== true
                        && !(Number.isInteger(this.compactSubObj)
                            && this.compactSubObj >= 1
                            && this.compactSubObj <= 0xFE)) {
                        throw new EdsError(
                            'compactSubObj must be true or an integer in [1-254]');
                    }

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

                if (this.compactSubObj) {
                    this._addCompactSubObjects();
                }
                else {
                    // Store max sub index at index 0
                    this.addSubObject(0, {
                        parameterName: 'Max sub-index',
                        objectType: ObjectType.VAR,
                        dataType: DataType.UNSIGNED8,
                        accessType: AccessType.READ_ONLY,
                    });
                }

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

        const key = this.key + 'sub' + subIndex.toString(16);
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
     * Create the sub-entries of a compact object. The names and the values
     * are the same as when canopen-eds reads the compact form from a file.
     *
     * @throws {EdsError} if the data is not valid for a sub-entry.
     * @see CiA306 "Object descriptions" (§4.6.3)
     * @since 8.1.0
     * @private
     */
    _addCompactSubObjects() {
        const count = Number(this.compactSubObj);

        this.addSubObject(0, {
            parameterName: 'NrOfObjects',
            objectType: ObjectType.VAR,
            dataType: DataType.UNSIGNED8,
            accessType: AccessType.READ_ONLY,
            defaultValue: count,
        });

        for (let subIndex = 1; subIndex <= count; ++subIndex) {
            const suffix = subIndex.toString(16).padStart(2, '0');
            this.addSubObject(subIndex, {
                parameterName: this.parameterName + suffix,
                objectType: ObjectType.VAR,
                dataType: this.dataType,
                accessType: this.accessType,
                defaultValue: this.defaultValue,
                lowLimit: this.lowLimit,
                highLimit: this.highLimit,
                pdoMapping: this.pdoMapping,
            });
        }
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
     * @since 7.0.0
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
     * @since 7.0.0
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

module.exports = { DataObject };
