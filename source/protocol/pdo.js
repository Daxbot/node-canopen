/**
 * @file Implements the CANopen Process Data Object (PDO) protocol.
 * @author Wilkins White
 * @copyright 2024 Daxbot
 */

const Protocol = require('./protocol');
const { EdsError } = require('canopen-eds');
const { DataObject, ObjectDictionary } = require('../object_dictionary');

/**
 * Test for a TPDO communication parameter index.
 *
 * @param {number} index - object index.
 * @returns {boolean} true if the index is in 0x1800..0x19FF.
 * @private
 */
function isTransmitIndex(index) {
    return index >= 0x1800 && index <= 0x19FF;
}

/**
 * Test for an RPDO or TPDO communication parameter index.
 *
 * @param {number} index - object index.
 * @returns {boolean} true if the index is in 0x1400..0x15FF or
 * 0x1800..0x19FF.
 * @private
 */
function isCommIndex(index) {
    return (index >= 0x1400 && index <= 0x15FF) || isTransmitIndex(index);
}

/**
 * CANopen PDO protocol handler.
 *
 * The process data object (PDO) protocol follows a producer-consumer structure
 * where one device broadcasts data that can be consumed by any device on the
 * network. Unlike the SDO protocol, PDO transfers are performed with no
 * protocol overhead.
 *
 * @param {ObjectDictionary} od - ObjectDictionary object.
 * @see CiA301 "Process data objects (PDO)" (§7.2.2)
 * @implements {Protocol}
 */
class Pdo extends Protocol {
    constructor(od) {
        super(od);

        this.receiveMap = {};
        this.transmitMap = {};
        this.eventTimers = {};
        this.events = [];
        this.syncTpdo = {};
        this.syncCobId = null;
        this.updateFlags = {};
        this.pendingWrites = {};
        this.activePdos = {};
    }

    /**
     * Service: PDO write
     *
     * @param {number} cobId - mapped TPDO to send.
     * @fires Protocol#message
     */
    write(cobId) {
        const pdo = this.transmitMap[cobId];
        if (!pdo)
            throw new EdsError(`TPDO 0x${cobId.toString(16)} not mapped.`);

        const data = Buffer.alloc(pdo.dataSize);
        let dataOffset = 0;

        for (const obj of pdo.dataObjects) {
            obj.raw.copy(data, dataOffset);
            dataOffset += obj.raw.length;
        }

        this.send(cobId, data);
    }

    /**
     * Start the module.
     *
     * @override
     */
    start() {
        if(!this.started) {
            const obj1005 = this.od.getEntry(0x1005);
            if(obj1005)
                this._addEntry(obj1005);

            this.addEdsCallback('newEntry', (obj) => this._addEntry(obj));
            this.addEdsCallback('removeEntry', (obj) => this._removeEntry(obj));

            this.receiveMap = {};
            this.transmitMap = {};
            this.activePdos = {};

            for (const pdo of this.od.getReceivePdos())
                this._startPdo(pdo);

            for (const pdo of this.od.getTransmitPdos())
                this._startPdo(pdo);

            // Follow writes to the communication parameters, so that a
            // change to bit 31 of the COB-ID turns the PDO off or on.
            for (const entry of this.od.values()) {
                if (isCommIndex(entry.index))
                    this._watchPdo(entry);
            }

            const refresh = (pdo) => this._refreshPdo(pdo.index);
            this.addEdsCallback('newRpdo', refresh);
            this.addEdsCallback('removeRpdo', refresh);
            this.addEdsCallback('newTpdo', refresh);
            this.addEdsCallback('removeTpdo', refresh);

            super.start();
        }
    }

    /**
     * Stop the module.
     *
     * @override
     */
    stop() {
        if(this.started) {
            this.removeEdsCallback('newEntry');
            this.removeEdsCallback('removeEntry');

            const obj1005 = this.od.getEntry(0x1005);
            if(obj1005)
                this._removeEntry(obj1005);

            this.removeEdsCallback('newRpdo');
            this.removeEdsCallback('removeRpdo');
            this.removeEdsCallback('newTpdo');
            this.removeEdsCallback('removeTpdo');

            for (const entry of this.od.values()) {
                if (isCommIndex(entry.index))
                    this._unwatchPdo(entry);
            }

            for (const pdo of Object.values(this.activePdos))
                this._stopPdo(pdo);

            super.stop();
        }
    }

    /**
     * Call when a new CAN message is received.
     *
     * @param {object} message - CAN frame.
     * @param {number} message.id - CAN message identifier.
     * @param {Buffer} message.data - CAN message data;
     * @fires Pdo#pdo
     * @override
     */
    receive({ id, data }) {
        if ((id & 0x7FF) === this.syncCobId) {
            const counter = data[1];
            for (const pdo of Object.values(this.syncTpdo)) {
                if (pdo.started) {
                    if (pdo.transmissionType === 0) {
                        // Acyclic - send only if data changed
                        if (this.updateFlags[pdo.cobId]) {
                            this.updateFlags[pdo.cobId] = false;
                            this.write(pdo.cobId);
                        }
                    }
                    else if (++pdo.counter >= pdo.transmissionType) {
                        // Cyclic - send every 'n' sync objects
                        this.write(pdo.cobId);
                        pdo.counter = 0;
                    }
                }
                else if (counter >= pdo.syncStart) {
                    pdo.started = true;
                    pdo.counter = 0;
                }
            }
            return;
        }

        const pdo = this.receiveMap[id];
        if(pdo) {
            let dataOffset = 0;

            let updated = false;
            for (const obj of pdo.dataObjects) {
                const size = obj.size;
                if (data.length < dataOffset + size)
                    continue;

                const lastValue = obj.value;
                data.copy(obj.raw, 0, dataOffset, dataOffset + size);
                dataOffset += obj.raw.length;

                if (!updated && lastValue !== obj.value)
                    updated = true;
            }

            if (updated)
                this._emitPdo(pdo);
        }
    }

    /**
     * Listens for new ObjectDictionary entries.
     *
     * @param {DataObject} entry - new entry.
     * @private
     */
    _addEntry(entry) {
        if(entry.index === 0x1005) {
            this.addUpdateCallback(entry, (obj) => this._parse1005(obj));
            this._parse1005(entry);
        }
        else if (isCommIndex(entry.index)) {
            this._watchPdo(entry);
            this._refreshPdo(entry.index);
        }
    }

    /**
     * Listens for removed ObjectDictionary entries.
     *
     * @param {DataObject} entry - removed entry.
     * @private
     */
    _removeEntry(entry) {
        if(entry.index === 0x1005) {
            this.removeUpdateCallback(entry);
            this._clear1005();
        }
        else if (isCommIndex(entry.index)) {
            this._unwatchPdo(entry);
            this._refreshPdo(entry.index);
        }
        else if (isCommIndex(entry.index - 0x200)) {
            this._refreshPdo(entry.index - 0x200);
        }
    }

    /**
     * Listen for writes to a PDO communication parameter.
     *
     * @param {DataObject} entry - PDO communication parameter.
     * @private
     */
    _watchPdo(entry) {
        const key = 'pdo:' + entry.key;
        if (!this.callbacks[key]) {
            this.addUpdateCallback(
                entry, () => this._refreshPdo(entry.index), key);
        }
    }

    /**
     * Stop listening for writes to a PDO communication parameter.
     *
     * @param {DataObject} entry - PDO communication parameter.
     * @private
     */
    _unwatchPdo(entry) {
        const key = 'pdo:' + entry.key;
        if (this.callbacks[key])
            this.removeUpdateCallback(entry, key);
    }

    /**
     * Parse a PDO again and restart it, or stop it if it is no longer valid.
     *
     * A PDO can be part-way through a change, for example while a master
     * writes its parameters one at a time. A PDO that does not parse is
     * stopped until a later write makes it complete.
     *
     * @param {number} index - PDO communication parameter index.
     * @private
     */
    _refreshPdo(index) {
        let pdo = null;
        try {
            pdo = this.od._parsePdo(index);
        }
        catch (e) {
            if (!(e instanceof EdsError))
                throw e;
        }

        const current = this.activePdos[index];
        if (current)
            this._stopPdo(current);

        if (pdo)
            this._startPdo(pdo);
    }

    /**
     * Start an RPDO or a TPDO.
     *
     * @param {object} pdo - PDO data.
     * @private
     */
    _startPdo(pdo) {
        this.activePdos[pdo.index] = pdo;
        if (isTransmitIndex(pdo.index))
            this._addTpdo(pdo);
        else
            this._addRpdo(pdo);
    }

    /**
     * Stop an RPDO or a TPDO.
     *
     * @param {object} pdo - PDO data.
     * @private
     */
    _stopPdo(pdo) {
        delete this.activePdos[pdo.index];
        if (isTransmitIndex(pdo.index))
            this._removeTpdo(pdo);
        else
            this._removeRpdo(pdo);
    }

    /**
     * Called when 0x1005 (COB-ID SYNC) is updated.
     *
     * @param {DataObject} entry - updated DataObject.
     * @private
     */
    _parse1005(entry) {
        const value = entry.value;
        const rtr = (value >> 29) & 0x1;
        const cobId = value & 0x7FF;

        if(rtr !== 0x1)
            this.syncCobId = cobId;
        else
            this._clear1005();
    }

    /**
     * Called when 0x1005 (COB-ID SYNC) is removed.
     *
     * @private
     */
    _clear1005() {
        this.syncCobId = null;
    }

    /**
     * Add an RPDO.
     *
     * @param {object} pdo - PDO data.
     * @private
     */
    _addRpdo(pdo) {
        this.receiveMap[pdo.cobId] = pdo;
    }

    /**
     * Remove an RPDO.
     *
     * @param {object} pdo - PDO data.
     * @private
     */
    _removeRpdo(pdo) {
        delete this.receiveMap[pdo.cobId];
    }

    /**
     * Add a TPDO.
     *
     * @param {object} pdo - PDO data.
     * @private
     */
    _addTpdo(pdo) {
        this.transmitMap[pdo.cobId] = pdo;

        if (pdo.transmissionType < 0xF1) {
            // Sent on SYNC
            if (!pdo.syncStart) {
                pdo.started = true;
                pdo.counter = 0;
            }

            this.syncTpdo[pdo.cobId] = pdo;

            if (pdo.transmissionType === 0) {
                // Acyclic - remember that the data changed
                this.updateFlags[pdo.cobId] = false;
                for (const obj of pdo.dataObjects) {
                    const key = pdo.cobId.toString(16) + ':' + obj.key;
                    const callback = () => {
                        this.updateFlags[pdo.cobId] = true;
                    };

                    this.addUpdateCallback(obj, callback, key);
                }
            }
        }
        else if (pdo.transmissionType === 0xFE) {
            if (pdo.eventTime > 0) {
                // Send on a timer
                const timer = setInterval(
                    () => this.write(pdo.cobId), pdo.eventTime);

                this.eventTimers[pdo.cobId] = timer;
            }
            else if (pdo.inhibitTime > 0) {
                // Send on update, but no faster than the inhibit time
                this.updateFlags[pdo.cobId] = false;
                this.eventTimers[pdo.cobId] = setInterval(() => {
                    if(this.updateFlags[pdo.cobId]) {
                        this.updateFlags[pdo.cobId] = false;
                        this.write(pdo.cobId);
                    }
                }, pdo.inhibitTime);

                for (const obj of pdo.dataObjects) {
                    const key = pdo.cobId.toString(16) + ':' + obj.key;
                    const callback = () => {
                        this.updateFlags[pdo.cobId] = true;
                    };

                    this.addUpdateCallback(obj, callback, key);
                }
            }
            else {
                // Send on value change. Wait until the current task ends,
                // so that changes made together go out in one message.
                for (const obj of pdo.dataObjects) {
                    const key = pdo.cobId.toString(16) + ':' + obj.key;
                    const callback = () => {
                        if (this.pendingWrites[pdo.cobId])
                            return;

                        this.pendingWrites[pdo.cobId] = setImmediate(() => {
                            delete this.pendingWrites[pdo.cobId];
                            this.write(pdo.cobId);
                        });
                    };

                    this.addUpdateCallback(obj, callback, key);
                }
            }
        }
    }

    /**
     * Remove a TPDO.
     *
     * @param {object} pdo - PDO data.
     * @private
     */
    _removeTpdo(pdo) {
        if (pdo.transmissionType < 0xF1) {
            delete this.syncTpdo[pdo.cobId];

            if (pdo.transmissionType === 0) {
                delete this.updateFlags[pdo.cobId];
                for (const obj of pdo.dataObjects) {
                    const key = pdo.cobId.toString(16) + ':' + obj.key;
                    this.removeUpdateCallback(obj, key);
                }
            }
        }
        else if (pdo.transmissionType === 0xFE) {
            if (pdo.eventTime > 0) {
                clearInterval(this.eventTimers[pdo.cobId]);
                delete this.eventTimers[pdo.cobId];
            }
            else if (pdo.inhibitTime > 0) {
                clearInterval(this.eventTimers[pdo.cobId]);
                delete this.eventTimers[pdo.cobId];
                delete this.updateFlags[pdo.cobId];

                for (const obj of pdo.dataObjects) {
                    const key = pdo.cobId.toString(16) + ':' + obj.key;
                    this.removeUpdateCallback(obj, key);
                }
            }
            else {
                clearImmediate(this.pendingWrites[pdo.cobId]);
                delete this.pendingWrites[pdo.cobId];

                for (const obj of pdo.dataObjects) {
                    const key = pdo.cobId.toString(16) + ':' + obj.key;
                    this.removeUpdateCallback(obj, key);
                }
            }
        }

        delete this.transmitMap[pdo.cobId];
    }

    /**
     * Emit a PDO object.
     *
     * @param {object} pdo - object to emit.
     * @fires Pdo#pdo
     * @private
     */
    _emitPdo(pdo) {
        /**
         * New Pdo data is available.
         *
         * @event Pdo#pdo
         * @type {object}
         * @property {number} cobId - object identifier.
         * @property {number} transmissionType - transmission type.
         * @property {number} inhibitTime - minimum time between updates.
         * @property {Array<DataObject>} dataObjects - mapped objects.
         */
        this.emit('pdo', pdo);
    }
}

module.exports = exports = { Pdo };
