/**
 * @file Implements the CANopen Process Data Object (PDO) protocol.
 * @author Wilkins White
 * @copyright 2024 Daxbot
 */

const Protocol = require('./protocol');
const { EmcyCode } = require('./emcy');
const { EdsError } = require('canopen-eds');
const { codedError } = require('../errors');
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
        this.inhibitTimers = {};
        this.events = [];
        this.syncTpdo = {};
        this.syncCobId = null;
        this.updateFlags = {};
        this.pendingWrites = {};
        this.activePdos = {};
        this.lengthFaults = {};
    }

    /**
     * Service: PDO write
     *
     * Send the data of the mapped objects of a TPDO.
     *
     * @param {number | object} pdoNumber - TPDO number [1-512], which is
     * the position of the TPDO communication parameter (0x1800 is number
     * 1). To select the TPDO by its COB-ID, give { cobId }.
     * @param {number} [pdoNumber.cobId] - COB-ID of the TPDO.
     * @fires Protocol#message
     * @see CiA301 "Service PDO write" (§7.2.2.4.2)
     */
    write(pdoNumber) {
        let pdo;
        let tag;
        if (pdoNumber !== null && typeof pdoNumber === 'object') {
            if (!Number.isInteger(pdoNumber.cobId))
                throw new TypeError('cobId must be an integer');

            tag = `with COB-ID 0x${pdoNumber.cobId.toString(16)}`;
            pdo = this.transmitMap[pdoNumber.cobId];
        }
        else {
            if (!Number.isInteger(pdoNumber)
                || pdoNumber < 1 || pdoNumber > 512) {
                throw new TypeError(
                    'pdoNumber must be an integer in [1-512] '
                    + '(use { cobId } to select a TPDO by its COB-ID)');
            }

            tag = `number ${pdoNumber}`;
            pdo = Object.values(this.transmitMap)
                .find((p) => p.pdoNumber === pdoNumber);
        }

        if (!pdo) {
            throw codedError('ERR_PDO_NOT_MAPPED',
                `TPDO ${tag} is not mapped, or the PDO module is not started `
                + '(call write({ cobId }) to select a TPDO by its COB-ID)');
        }

        this._writePdo(pdo);
    }

    /**
     * Send a TPDO.
     *
     * @param {object} pdo - PDO data.
     * @fires Protocol#message
     * @private
     */
    _writePdo(pdo) {
        const cobId = pdo.cobId;
        const data = Buffer.alloc(pdo.dataSize);
        for (const { object, offset, size } of pdo.mapping) {
            // A mapping without an object is a gap.
            if (object)
                object.raw.copy(data, offset, 0, size);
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

            this.addOdCallback('newEntry', (obj) => this._addEntry(obj));
            this.addOdCallback('removeEntry', (obj) => this._removeEntry(obj));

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
            this.addOdCallback('newRpdo', refresh);
            this.addOdCallback('removeRpdo', refresh);
            this.addOdCallback('newTpdo', refresh);
            this.addOdCallback('removeTpdo', refresh);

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
            this.removeOdCallback('newEntry');
            this.removeOdCallback('removeEntry');

            const obj1005 = this.od.getEntry(0x1005);
            if(obj1005)
                this._removeEntry(obj1005);

            this.removeOdCallback('newRpdo');
            this.removeOdCallback('removeRpdo');
            this.removeOdCallback('newTpdo');
            this.removeOdCallback('removeTpdo');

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
     * @fires Protocol#fault
     * @fires Protocol#faultCleared
     * @override
     */
    receive({ id, data }) {
        if ((id & 0x7FF) === this.syncCobId) {
            // The counter is optional. It is the first byte of the data.
            const counter = (data.length > 0) ? data[0] : null;
            for (const pdo of Object.values(this.syncTpdo)) {
                if (!pdo.started) {
                    // The SYNC with a counter equal to the SYNC start
                    // value is the first SYNC. If SYNC has no counter,
                    // then the SYNC start value is ignored.
                    if (counter !== null && counter !== pdo.syncStart)
                        continue;

                    pdo.started = true;
                    pdo.counter = 0;
                }

                if (pdo.transmissionType === 0) {
                    // Acyclic - send only if data changed
                    if (this.updateFlags[pdo.cobId]) {
                        this.updateFlags[pdo.cobId] = false;
                        this._writePdo(pdo);
                    }
                }
                else if (++pdo.counter >= pdo.transmissionType) {
                    // Cyclic - send every 'n' sync objects
                    this._writePdo(pdo);
                    pdo.counter = 0;
                }
            }
            return;
        }

        const pdo = this.receiveMap[id];
        if(pdo) {
            // A PDO that is shorter than its mapping is not processed.
            if (data.length < pdo.dataSize) {
                // Report the fault once, until a good PDO arrives.
                if (!this.lengthFaults[id]) {
                    this.lengthFaults[id] = true;
                    this.reportFault(
                        EmcyCode.PDO_LENGTH, this._lengthFaultInfo(id));
                }
                return;
            }

            if (this.lengthFaults[id]) {
                delete this.lengthFaults[id];
                this.clearFault(
                    EmcyCode.PDO_LENGTH, this._lengthFaultInfo(id));
            }

            let updated = false;
            for (const { object, offset, size } of pdo.mapping) {
                // A mapping without an object is a gap.
                if (!object)
                    continue;

                const lastValue = object.value;
                data.copy(object.raw, 0, offset, offset + size);

                if (!updated && lastValue !== object.value)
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
            // A PDO that has no communication or mapping parameter is not
            // there, for example while addTransmitPdo() adds its entries.
            // This is not a configuration error, so it gives no warning.
            if (this.od.getEntry(index) && this.od.getEntry(index + 0x200))
                pdo = this.od._parsePdo(index);
        }
        catch (e) {
            if (!(e instanceof EdsError))
                throw e;

            this.reportWarning('ERR_PDO_MAPPING',
                `PDO 0x${index.toString(16)} is not in use: ${e.message}`, e);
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
     * Get the error info of a PDO length fault.
     *
     * @param {number} cobId - COB-ID of the PDO.
     * @returns {Buffer} the COB-ID as error info.
     * @private
     */
    _lengthFaultInfo(cobId) {
        const info = Buffer.alloc(2);
        info.writeUInt16LE(cobId);
        return info;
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

        // A PDO that is not in use has no fault.
        if (this.lengthFaults[pdo.cobId]) {
            delete this.lengthFaults[pdo.cobId];
            this.clearFault(
                EmcyCode.PDO_LENGTH, this._lengthFaultInfo(pdo.cobId));
        }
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
        else if (pdo.transmissionType >= 0xFE) {
            // Event-driven (0xFE manufacturer specific, 0xFF device
            // profile specific). An event is a change of a mapped value,
            // or the end of the event timer.
            const cobId = pdo.cobId;
            const inhibitTime = pdo.inhibitTime / 10; // 100 μs
            let inhibited = false;
            let waiting = false;

            const send = () => {
                this._writePdo(pdo);

                // The event timer starts again with each PDO.
                if (this.eventTimers[cobId])
                    this.eventTimers[cobId].refresh();

                if (inhibitTime > 0) {
                    // Do not send again before the inhibit time ends.
                    inhibited = true;
                    this.inhibitTimers[cobId] = setTimeout(() => {
                        delete this.inhibitTimers[cobId];
                        inhibited = false;
                        if (waiting) {
                            waiting = false;
                            send();
                        }
                    }, inhibitTime);
                }
            };

            const request = () => {
                if (inhibited) {
                    waiting = true;
                    return;
                }

                if (this.pendingWrites[cobId])
                    return;

                // Wait until the current task ends, so that changes made
                // together go out in one message.
                this.pendingWrites[cobId] = setImmediate(() => {
                    delete this.pendingWrites[cobId];
                    send();
                });
            };

            if (pdo.eventTime > 0)
                this.eventTimers[cobId] = setInterval(request, pdo.eventTime);

            for (const obj of pdo.dataObjects) {
                const key = cobId.toString(16) + ':' + obj.key;
                this.addUpdateCallback(obj, request, key);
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
        else if (pdo.transmissionType >= 0xFE) {
            clearInterval(this.eventTimers[pdo.cobId]);
            delete this.eventTimers[pdo.cobId];

            clearTimeout(this.inhibitTimers[pdo.cobId]);
            delete this.inhibitTimers[pdo.cobId];

            clearImmediate(this.pendingWrites[pdo.cobId]);
            delete this.pendingWrites[pdo.cobId];

            for (const obj of pdo.dataObjects) {
                const key = pdo.cobId.toString(16) + ':' + obj.key;
                this.removeUpdateCallback(obj, key);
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
         * @property {number} pdoNumber - RPDO number [1-512].
         * @property {number} index - index of the communication parameter.
         * @property {number} cobId - object identifier.
         * @property {number} transmissionType - transmission type.
         * @property {number} inhibitTime - minimum time between updates
         * in multiples of 100 μs.
         * @property {Array<DataObject>} dataObjects - mapped objects.
         */
        this.emit('pdo', pdo);
    }
}

module.exports = exports = { Pdo };
