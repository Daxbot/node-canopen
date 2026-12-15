/**
 * @file Helper that prepares an object dictionary for a remote node.
 * @author Wilkins White
 * @copyright 2026 Daxbot
 */

const { ObjectDictionary } = require('./od');

/**
 * Map the object dictionary of a remote node on to an object dictionary.
 *
 * This method provides an easy way to set up communication with another
 * device. Most remote transmit/producer entries will be mapped to their
 * local receive/consumer analogues. Note that this function will heavily
 * modify the object dictionary.
 *
 * This may be called multiple times to map more than one remote node.
 *
 * The mapped RPDOs work only while this device is in the NMT state
 * operational, because PDOs do not exist in the other states. Start
 * the device with nmt.startNode(), with its own node-ID or 0, to
 * receive them.
 *
 * @param {ObjectDictionary} od - the object dictionary to change. Its
 * nodeId selects the SDO server parameters of the remote node that are
 * for this node.
 * @param {object} args - method arguments.
 * @param {number} args.nodeId - the node-ID of the remote node.
 * @param {ObjectDictionary} args.od - the object dictionary of the remote
 * node. Use {@link ObjectDictionary.fromFile} to read an EDS or XDD file.
 * The function sets its nodeId to args.nodeId.
 * @param {number} [args.dataStart] - start index for SDO entries.
 * @param {boolean} [args.skipEmcy] - Skip EMCY producer -> consumer.
 * @param {boolean} [args.skipNmt] - Skip NMT producer -> consumer.
 * @param {boolean} [args.skipPdo] - Skip PDO transmit -> receive.
 * @param {boolean} [args.skipSdo] - Skip SDO server -> client.
 * @throws {TypeError} if args.od is not an ObjectDictionary, or if
 * args.nodeId is necessary and not given.
 * @since 8.0.0
 * @private
 */
function mapRemoteNode(od, args = {}) {
    const remote = args.od;
    if (!(remote instanceof ObjectDictionary)) {
        throw new TypeError('args.od must be an ObjectDictionary '
            + '(use ObjectDictionary.fromFile to read a file)');
    }

    // The remote default values can have a $NODEID term.
    if (args.nodeId)
        remote.nodeId = args.nodeId;

    if (!args.skipEmcy) {
        // Map EMCY producer -> consumer
        const cobId = remote.getEmcyCobId();
        if (cobId)
            od.addEmcyConsumer(cobId);
    }

    if (!args.skipNmt) {
        // Map heartbeat producer -> consumer
        const ms = remote.getHeartbeatProducerTime();
        if (ms) {
            if (!args.nodeId)
                throw new TypeError('nodeId required to map NMT');

            od.addHeartbeatConsumer(args.nodeId, ms * 2);
        }
    }

    if (!args.skipSdo) {
        for (const client of remote.getSdoServerParameters()) {

            const clientId = client.nodeId;
            if (clientId > 0 && clientId !== od.nodeId)
                continue;

            if (!args.nodeId)
                throw new TypeError('nodeId required to map SDO');

            const cobIdTx = client.cobIdRx; // client -> server
            const cobIdRx = client.cobIdTx; // server -> client

            od.addSdoClientParameter(args.nodeId, cobIdTx, cobIdRx);
        }
    }

    if (!args.skipPdo) {
        let dataIndex = args.dataStart || 0x2000;
        if (dataIndex < 0x2000)
            throw new RangeError('dataStart must be >= 0x2000');

        const mapped = [];
        for (const pdo of remote.getTransmitPdos()) {

            const dataObjects = [];
            for (let obj of pdo.dataObjects) {
                // Find the next open SDO index
                while (od.getEntry(dataIndex) !== undefined) {
                    if (dataIndex >= 0xFFFF)
                        throw new RangeError('dataIndex must be <= 0xFFFF');

                    dataIndex += 1;
                }

                // If this is a subObject, then get the parent instead
                const subIndex = obj.subIndex;
                if (subIndex !== null)
                    obj = remote.getEntry(obj.index);

                if (!mapped[obj.index]) {
                    mapped[obj.index] = dataIndex;

                    // Add the data object to this object dictionary
                    od.addEntry(dataIndex, obj);
                    if (obj.subNumber) {
                        const maxSubIndex = obj.at(0).value;
                        for (let j = 1; j <= maxSubIndex; ++j) {
                            const sub = obj.at(j);
                            if (sub !== undefined)
                                od.addSubEntry(dataIndex, j, sub);
                        }
                    }
                }

                // Prepare to map the new data object
                if (subIndex) {
                    dataObjects.push(
                        od.getSubEntry(mapped[obj.index], subIndex));
                }
                else {
                    dataObjects.push(
                        od.getEntry(mapped[obj.index]));
                }
            }

            pdo.dataObjects = dataObjects;
            od.addReceivePdo(pdo);
        }
    }
}

module.exports = { mapRemoteNode };
