/**
 * @file Implements the configuration manager of CiA 302
 * @author Wilkins White
 * @copyright 2026 Daxbot
 */

const { AccessType, ObjectType } = require('canopen-eds');
const { ObjectDictionary } = require('./od');

/** @import { DataObject } from './od' */
/** @import { SdoClient } from './protocol/sdo_client' */

/**
 * Return true if an SDO client can write a data object.
 *
 * @param {DataObject} obj - data object.
 * @returns {boolean} true if the access type permits a write.
 * @since 7.0.0
 * @private
 */
function isWritable(obj) {
    return obj.accessType !== AccessType.READ_ONLY
        && obj.accessType !== AccessType.CONSTANT;
}

/**
 * Get the VAR objects of an entry of an object dictionary.
 *
 * @param {DataObject | undefined} entry - entry of the object dictionary.
 * @returns {Array<DataObject>} the entry if it is a VAR, or its sub-objects
 * in the sequence of the sub-index.
 * @since 7.0.0
 * @private
 */
function variablesOf(entry) {
    if (entry === undefined)
        return [];

    if (!entry.subNumber)
        return (entry.objectType === ObjectType.VAR) ? [entry] : [];

    const variables = [];
    for (let subIndex = 0; subIndex <= 0xFF; ++subIndex) {
        const sub = entry.at(subIndex);
        if (sub !== undefined && sub.objectType === ObjectType.VAR)
            variables.push(sub);
    }

    return variables;
}

/**
 * The configuration manager of CiA 302. It configures the other nodes of
 * the network from their device configuration files (DCF), with the SDO
 * client of the device.
 *
 * @see CiA DSP 302 v3.2.1 "Configuration Manager" (§6)
 * @since 8.0.0
 * @private
 */
class ConfigurationManager {
    /**
     * @param {SdoClient} sdoClient - the SDO client that writes to the
     * remote nodes.
     */
    constructor(sdoClient) {
        /**
         * The SDO client that writes to the remote nodes.
         *
         * @type {SdoClient}
         */
        this.sdoClient = sdoClient;
    }

    /**
     * Configure a remote node from its device configuration file (DCF).
     *
     * The function downloads each ParameterValue of the object dictionary
     * to the remote node with SDO. It writes only the VAR objects and the
     * sub-objects that have a ParameterValue and that an SDO client can
     * write. An object that has only a default value is not written. The
     * SDO client must have an SDO client parameter for the remote node.
     *
     * The PDOs are written first. For each PDO that has a ParameterValue,
     * the function writes the COB-ID with bit 31 set, then the other
     * communication parameters, then 0 to the number of mapped objects,
     * then the mapping, then the number of mapped objects, and then the
     * COB-ID. All other objects follow, from the lowest index to the
     * highest.
     *
     * @param {object} args - method arguments.
     * @param {number} args.nodeId - the node-ID of the remote node.
     * @param {ObjectDictionary} args.od - the object dictionary of the remote
     * node. The method sets its nodeId to args.nodeId, and reads all
     * values before the first download starts.
     * @param {number} [args.timeout] - time in ms before an SDO download is
     * aborted. The default is the time-out of {@link SdoClient#download}.
     * @param {AbortSignal} [args.signal] - signal that aborts the SDO
     * download in progress and stops the configuration.
     * @returns {Promise<void>} resolves when all downloads are complete.
     * The promise is rejected with the SdoError of the first download that
     * fails. The error has the index and the sub-index of the object.
     * @throws {TypeError} if args.od is not an ObjectDictionary.
     * @throws {RangeError} if args.nodeId is not in the range [1-127].
     * @see CiA306 "Parameter value in standard description" (§5.3.1)
     * @see CiA DSP 302 v3.2.1 "Concise configuration storage" (§6.2)
     * @since 8.0.0
     */
    async configureRemoteNode(args = {}) {
        const remote = args.od;
        if (!(remote instanceof ObjectDictionary)) {
            throw new TypeError('args.od must be an ObjectDictionary '
                + '(use ObjectDictionary.fromFile to read a file)');
        }

        const nodeId = args.nodeId;
        if (!Number.isInteger(nodeId) || nodeId < 1 || nodeId > 0x7F)
            throw new RangeError('nodeId must be in range [1-127]');

        // The remote values can have a $NODEID term.
        remote.nodeId = nodeId;

        // Make the complete list of downloads before the first download
        // starts. The values then do not change if the node-ID of the
        // object dictionary changes while the downloads are in progress.
        const downloads = [];
        const download = (obj, data) => downloads.push({
            index: obj.index,
            subIndex: obj.subIndex,
            data,
            dataType: obj.dataType,
        });

        const configured = (obj) => {
            return obj.parameterValue !== undefined && isWritable(obj);
        };

        // The value that the file gives to an object.
        const valueOf = (obj) => {
            return (obj.parameterValue !== undefined)
                ? obj.parameterValue : obj.value;
        };

        // A PDO is a communication object and the mapping object that is
        // 0x200 above it.
        const isPdo = (index) => index >= 0x1400 && index <= 0x1BFF;
        const pdoIndexes = new Set();
        for (const index of remote.keys()) {
            if (isPdo(index))
                pdoIndexes.add(index & ~0x200);
        }

        for (const index of [...pdoIndexes].sort((a, b) => a - b)) {
            const communication = variablesOf(remote.getEntry(index));
            const mapping = variablesOf(remote.getEntry(index + 0x200));
            if (!communication.some(configured) && !mapping.some(configured))
                continue;

            // Delete the PDO while its parameters change. If the file
            // gives no value to the COB-ID, the COB-ID is not written.
            let cobId = communication.find((obj) => obj.subIndex === 1);
            if (cobId !== undefined && (!isWritable(cobId)
                || (cobId.parameterValue === undefined
                    && cobId.defaultValue === undefined)))
                cobId = undefined;

            if (cobId !== undefined)
                download(cobId, (valueOf(cobId) | 0x80000000) >>> 0);

            for (const obj of communication) {
                if (obj.subIndex >= 2 && configured(obj))
                    download(obj, obj.parameterValue);
            }

            if (mapping.some(configured)) {
                // Deactivate the mapping while its entries change.
                let count = mapping.find((obj) => obj.subIndex === 0);
                if (count !== undefined && !isWritable(count))
                    count = undefined;

                if (count !== undefined)
                    download(count, 0);

                for (const obj of mapping) {
                    if (obj.subIndex >= 1 && configured(obj))
                        download(obj, obj.parameterValue);
                }

                if (count !== undefined && valueOf(count) !== 0)
                    download(count, valueOf(count));
            }

            // Create the PDO again, if the file makes it valid.
            if (cobId !== undefined && !(valueOf(cobId) & 0x80000000))
                download(cobId, valueOf(cobId));
        }

        for (const entry of remote.values()) {
            if (isPdo(entry.index))
                continue;

            for (const obj of variablesOf(entry)) {
                if (configured(obj))
                    download(obj, obj.parameterValue);
            }
        }

        for (const item of downloads) {
            await this.sdoClient.download({
                nodeId,
                ...item,
                timeout: args.timeout,
                signal: args.signal,
            });
        }
    }
}

module.exports = { ConfigurationManager };
