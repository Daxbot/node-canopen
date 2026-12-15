/**
 * @file Implements the CANopen Process Data Object (PDO) protocol.
 * @author Wilkins White
 * @copyright 2024 Daxbot
 */

const { Protocol } = require('./protocol');
const { EmcyCode } = require('./constants/emcy');
const { EdsError } = require('canopen-eds');
const { codedError } = require('../errors');
const { DataObject, ObjectDictionary } = require('../od');
const { parsePdo } = require('../pdo_parameter');

/** @import { CanFrame, Fault } from './protocol' */
/** @import { PdoParameter } from '../od' */

/**
 * Test for a TPDO communication parameter index.
 *
 * @param {number} index - object index.
 * @returns {boolean} true if the index is in 0x1800..0x19FF.
 * @since 7.0.0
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
 * @since 7.0.0
 * @private
 */
function isCommIndex(index) {
    return (index >= 0x1400 && index <= 0x15FF) || isTransmitIndex(index);
}

/**
 * Test for a transmission type that uses SYNC.
 *
 * @param {PdoParameter} pdo - PDO data.
 * @returns {boolean} true for a synchronous type (0..240), or for a TPDO
 * with the type synchronous RTR-only (252).
 * @since 7.0.0
 * @private
 */
function usesSync(pdo) {
    if (pdo.transmissionType <= 240)
        return true;

    return isTransmitIndex(pdo.index) && pdo.transmissionType === 252;
}

/**
 * Copy bits from one Buffer to another. Bit 0 is the low bit of byte 0,
 * the bit order of CiA 301.
 *
 * @param {Buffer} source - data to copy from.
 * @param {number} sourceBit - first bit to copy.
 * @param {Buffer} target - data to copy to.
 * @param {number} targetBit - first bit to write.
 * @param {number} length - number of bits to copy. Bits after the end of
 * either Buffer are not copied.
 * @since 7.0.0
 * @private
 */
function copyBits(source, sourceBit, target, targetBit, length) {
    length = Math.min(length,
        source.length * 8 - sourceBit, target.length * 8 - targetBit);

    if (length <= 0)
        return;

    if (sourceBit % 8 === 0 && targetBit % 8 === 0 && length % 8 === 0) {
        source.copy(target, targetBit / 8,
            sourceBit / 8, (sourceBit + length) / 8);
        return;
    }

    for (let i = 0; i < length; ++i) {
        const from = sourceBit + i;
        const to = targetBit + i;
        const mask = 1 << (to & 7);

        if ((source[from >> 3] >> (from & 7)) & 1)
            target[to >> 3] |= mask;
        else
            target[to >> 3] &= ~mask;
    }
}

/**
 * The events of Pdo. Each property gives the arguments of the
 * listener of one event.
 *
 * @typedef {object} PdoEvents
 * @property {Parameters<function(): void>} start - Protocol#start.
 * @property {Parameters<function(): void>} stop - Protocol#stop.
 * @property {Parameters<function(CanFrame): void>} message -
 * Protocol#message.
 * @property {Parameters<function(Fault): void>} fault -
 * Protocol#fault.
 * @property {Parameters<function(Fault): void>} faultCleared -
 * Protocol#faultCleared.
 * @property {Parameters<function(Error): void>} warning - Protocol#warning.
 * @property {Parameters<function(PdoParameter): void>} pdo - Pdo#pdo.
 */

/**
 * CANopen PDO protocol handler.
 *
 * The process data object (PDO) protocol follows a producer-consumer structure
 * where one device broadcasts data that can be consumed by any device on the
 * network. Unlike the SDO protocol, PDO transfers are performed with no
 * protocol overhead.
 *
 * @see CiA301 "Process data objects (PDO)" (§7.2.2)
 * @augments {Protocol<PdoEvents>}
 * @implements {Protocol<PdoEvents>}
 */
class Pdo extends Protocol {
    /**
     * @param {ObjectDictionary} od - ObjectDictionary object.
     */
    constructor(od) {
        super(od);

        /** @private */
        this._receiveMap = {};
        /** @private */
        this._transmitMap = {};
        /** @private */
        this._eventTimers = {};
        /** @private */
        this._inhibitTimers = {};
        /** @private */
        this._events = [];
        /** @private */
        this._syncTpdo = {};
        // The SYNC state of each synchronous TPDO, by COB-ID.
        /** @private */
        this._syncState = {};
        /** @private */
        this._syncRpdo = {};
        /** @private */
        this._syncData = {};
        /** @private */
        this._rtrData = {};
        /** @private */
        this._syncCobId = null;
        /** @private */
        this._updateFlags = {};
        /** @private */
        this._pendingWrites = {};
        /** @private */
        this._activePdos = {};
        /** @private */
        this._lengthFaults = {};
    }

    /**
     * Service: PDO write
     *
     * Send the data of the mapped objects of a TPDO.
     *
     * @param {number | { cobId: number }} pdoNumber - TPDO number [1-512],
     * which is the position of the TPDO communication parameter (0x1800
     * is number 1). To select the TPDO by its COB-ID, give { cobId }.
     * @throws {Error} with the code ERR_PDO_NOT_MAPPED if the TPDO is not
     * mapped, or if the module is not started.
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
            pdo = this._transmitMap[pdoNumber.cobId];
        }
        else {
            if (!Number.isInteger(pdoNumber)
                || pdoNumber < 1 || pdoNumber > 512) {
                throw new TypeError(
                    'pdoNumber must be an integer in [1-512] '
                    + '(use { cobId } to select a TPDO by its COB-ID)');
            }

            tag = `number ${pdoNumber}`;
            pdo = Object.values(this._transmitMap)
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
     * Service: PDO read
     *
     * Send a remote frame (RTR) that asks the producer of an RPDO to send
     * it. The send function of the Device must send the rtr property of the
     * frame, for example the send() of a socketcan channel. The data of the
     * frame is only its length: the length of the RPDO.
     *
     * @param {number | { cobId: number }} pdoNumber - RPDO number [1-512],
     * which is the position of the RPDO communication parameter (0x1400
     * is number 1). To select the RPDO by its COB-ID, give { cobId }.
     * @throws {Error} with the code ERR_PDO_NOT_MAPPED if the RPDO is not
     * mapped, or if the module is not started.
     * @fires Protocol#message
     * @see CiA301 "Service PDO read" (§7.2.2.4.3)
     * @since 7.0.0
     */
    request(pdoNumber) {
        let pdo;
        let tag;
        if (pdoNumber !== null && typeof pdoNumber === 'object') {
            if (!Number.isInteger(pdoNumber.cobId))
                throw new TypeError('cobId must be an integer');

            tag = `with COB-ID 0x${pdoNumber.cobId.toString(16)}`;
            pdo = this._receiveMap[pdoNumber.cobId];
        }
        else {
            if (!Number.isInteger(pdoNumber)
                || pdoNumber < 1 || pdoNumber > 512) {
                throw new TypeError(
                    'pdoNumber must be an integer in [1-512] '
                    + '(use { cobId } to select an RPDO by its COB-ID)');
            }

            tag = `number ${pdoNumber}`;
            pdo = Object.values(this._receiveMap)
                .find((p) => p.pdoNumber === pdoNumber);
        }

        if (!pdo) {
            throw codedError('ERR_PDO_NOT_MAPPED',
                `RPDO ${tag} is not mapped, or the PDO module is not started`);
        }

        this.emit('message', {
            id: pdo.cobId,
            data: Buffer.alloc(pdo.dataSize),
            rtr: true,
        });
    }

    /**
     * Get the data of a TPDO from its mapped objects.
     *
     * @param {PdoParameter} pdo - PDO data.
     * @returns {Buffer} the PDO data.
     * @since 7.0.0
     * @private
     */
    _readPdo(pdo) {
        const data = Buffer.alloc(pdo.dataSize);
        for (const { object, bitOffset, bitLength } of pdo.mapping) {
            // A mapping without an object is a gap.
            if (object)
                copyBits(object.raw, 0, data, bitOffset, bitLength);
        }

        return data;
    }

    /**
     * Send a TPDO.
     *
     * @param {PdoParameter} pdo - PDO data.
     * @param {Buffer} [data] - the data to send. The default is the data
     * of the mapped objects now.
     * @fires Protocol#message
     * @since 7.0.0
     * @private
     */
    _writePdo(pdo, data) {
        this.send(pdo.cobId, data || this._readPdo(pdo));
    }

    /**
     * Copy the data of an RPDO to its mapped objects.
     *
     * @param {PdoParameter} pdo - PDO data.
     * @param {Buffer} data - the RPDO data.
     * @fires Pdo#pdo
     * @since 7.0.0
     * @private
     */
    _applyRpdo(pdo, data) {
        let updated = false;
        for (const { object, bitOffset, bitLength } of pdo.mapping) {
            // A mapping without an object is a gap.
            if (!object)
                continue;

            const raw = Buffer.from(object.raw);
            copyBits(data, bitOffset, raw, 0, bitLength);

            // Set a new buffer, so that the object emits the update
            // event if the value changed.
            if (Buffer.compare(raw, object.raw) !== 0) {
                object.raw = raw;
                updated = true;
            }
        }

        if (updated)
            this._emitPdo(pdo);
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

            this._receiveMap = {};
            this._transmitMap = {};
            this._activePdos = {};
            this._syncData = {};
            this._rtrData = {};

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

            for (const pdo of Object.values(this._activePdos))
                this._stopPdo(pdo);

            super.stop();
        }
    }

    /**
     * Call when a new CAN message is received.
     *
     * A remote frame (RTR) with the COB-ID of a TPDO asks the device to
     * send the TPDO. The device answers only if bit 30 of the COB-ID of
     * the TPDO is 0.
     *
     * @param {CanFrame} message - CAN frame.
     * @fires Pdo#pdo
     * @fires Protocol#fault
     * @fires Protocol#faultCleared
     * @fires Protocol#message
     * @override
     */
    receive({ id, data, rtr }) {
        if (rtr) {
            this._receiveRequest(id);
            return;
        }

        if ((id & 0x7FF) === this._syncCobId) {
            // The data of a synchronous RPDO that came before this SYNC
            // goes to the mapped objects now.
            for (const pdo of Object.values(this._syncRpdo)) {
                const rpdoData = this._syncData[pdo.cobId];
                if (rpdoData) {
                    delete this._syncData[pdo.cobId];
                    this._applyRpdo(pdo, rpdoData);
                }
            }

            // The counter is optional. It is the first byte of the data.
            const counter = (data.length > 0) ? data[0] : null;
            for (const pdo of Object.values(this._syncTpdo)) {
                if (pdo.transmissionType === 252) {
                    // Synchronous RTR-only: keep the data of this SYNC
                    // until a remote frame asks for it.
                    this._rtrData[pdo.cobId] = this._readPdo(pdo);
                    continue;
                }

                const state = this._syncState[pdo.cobId];
                if (!state.started) {
                    // The SYNC with a counter equal to the SYNC start
                    // value is the first SYNC. If SYNC has no counter,
                    // then the SYNC start value is ignored.
                    if (counter !== null && counter !== pdo.syncStart)
                        continue;

                    state.started = true;
                    state.counter = 0;
                }

                if (pdo.transmissionType === 0) {
                    // Acyclic - send only if data changed
                    if (this._updateFlags[pdo.cobId]) {
                        this._updateFlags[pdo.cobId] = false;
                        this._writePdo(pdo);
                    }
                }
                else if (++state.counter >= pdo.transmissionType) {
                    // Cyclic - send every 'n' sync objects
                    this._writePdo(pdo);
                    state.counter = 0;
                }
            }
            return;
        }

        const pdo = this._receiveMap[id];
        if(pdo) {
            // A PDO that is shorter than its mapping is not processed.
            if (data.length < pdo.dataSize) {
                // Report the fault once, until a good PDO arrives.
                if (!this._lengthFaults[id]) {
                    this._lengthFaults[id] = true;
                    this.reportFault(
                        EmcyCode.PDO_LENGTH, this._lengthFaultInfo(id));
                }
                return;
            }

            if (this._lengthFaults[id]) {
                delete this._lengthFaults[id];
                this.clearFault(
                    EmcyCode.PDO_LENGTH, this._lengthFaultInfo(id));
            }

            if (this._syncRpdo[id]) {
                // A synchronous RPDO waits for the next SYNC. A later RPDO
                // replaces the data.
                this._syncData[id] = Buffer.from(data);
                return;
            }

            this._applyRpdo(pdo, data);
        }
    }

    /**
     * Answer a remote frame (RTR) for a TPDO.
     *
     * @param {number} cobId - COB-ID of the remote frame.
     * @fires Protocol#message
     * @since 7.0.0
     * @private
     */
    _receiveRequest(cobId) {
        const pdo = this._transmitMap[cobId];
        if (!pdo || !pdo.rtrAllowed)
            return;

        // Synchronous RTR-only sends the data of the last SYNC. Each other
        // type sends the data of the mapped objects now.
        if (pdo.transmissionType === 252)
            this._writePdo(pdo, this._rtrData[cobId]);
        else
            this._writePdo(pdo);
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
     * @since 7.0.0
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
     * @since 7.0.0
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
     * @since 7.0.0
     * @private
     */
    _refreshPdo(index) {
        let pdo = null;
        try {
            // A PDO that has no communication or mapping parameter is not
            // there, for example while addTransmitPdo() adds its entries.
            // This is not a configuration error, so it gives no warning.
            if (this.od.getEntry(index) && this.od.getEntry(index + 0x200))
                pdo = parsePdo(this.od, index);
        }
        catch (e) {
            if (!(e instanceof EdsError))
                throw e;

            this.reportWarning('ERR_PDO_MAPPING',
                `PDO 0x${index.toString(16)} is not in use: ${e.message}`, e);
        }

        const current = this._activePdos[index];
        if (current)
            this._stopPdo(current);

        if (pdo)
            this._startPdo(pdo);
    }

    /**
     * Start an RPDO or a TPDO.
     *
     * @param {PdoParameter} pdo - PDO data.
     * @since 7.0.0
     * @private
     */
    _startPdo(pdo) {
        const name = (isTransmitIndex(pdo.index) ? 'TPDO' : 'RPDO')
            + ` 0x${pdo.cobId.toString(16)}`;

        if (usesSync(pdo) && this._syncCobId === null) {
            this.reportWarning('ERR_PDO_NO_SYNC',
                `${name} has the synchronous transmission type `
                + `${pdo.transmissionType}, but 0x1005 (COB-ID SYNC) is `
                + 'missing or not valid');
        }

        if (isTransmitIndex(pdo.index) && !pdo.rtrAllowed
            && (pdo.transmissionType === 252
                || pdo.transmissionType === 253)) {
            this.reportWarning('ERR_PDO_RTR',
                `${name} has the RTR-only transmission type `
                + `${pdo.transmissionType}, but bit 30 of its COB-ID does `
                + 'not permit RTR');
        }

        this._activePdos[pdo.index] = pdo;
        if (isTransmitIndex(pdo.index))
            this._addTpdo(pdo);
        else
            this._addRpdo(pdo);
    }

    /**
     * Stop an RPDO or a TPDO.
     *
     * @param {PdoParameter} pdo - PDO data.
     * @since 7.0.0
     * @private
     */
    _stopPdo(pdo) {
        delete this._activePdos[pdo.index];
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
            this._syncCobId = cobId;
        else
            this._clear1005();
    }

    /**
     * Called when 0x1005 (COB-ID SYNC) is removed.
     *
     * @private
     */
    _clear1005() {
        this._syncCobId = null;
    }

    /**
     * Get the error info of a PDO length fault.
     *
     * @param {number} cobId - COB-ID of the PDO.
     * @returns {Buffer} the COB-ID as error info.
     * @since 7.0.0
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
     * @param {PdoParameter} pdo - PDO data.
     * @private
     */
    _addRpdo(pdo) {
        this._receiveMap[pdo.cobId] = pdo;
        if (usesSync(pdo))
            this._syncRpdo[pdo.cobId] = pdo;
    }

    /**
     * Remove an RPDO.
     *
     * @param {PdoParameter} pdo - PDO data.
     * @private
     */
    _removeRpdo(pdo) {
        delete this._receiveMap[pdo.cobId];
        delete this._syncRpdo[pdo.cobId];
        delete this._syncData[pdo.cobId];

        // A PDO that is not in use has no fault.
        if (this._lengthFaults[pdo.cobId]) {
            delete this._lengthFaults[pdo.cobId];
            this.clearFault(
                EmcyCode.PDO_LENGTH, this._lengthFaultInfo(pdo.cobId));
        }
    }

    /**
     * Add a TPDO.
     *
     * @param {PdoParameter} pdo - PDO data.
     * @private
     */
    _addTpdo(pdo) {
        this._transmitMap[pdo.cobId] = pdo;

        if (pdo.transmissionType === 252) {
            // Synchronous RTR-only. Each SYNC takes the data, and a remote
            // frame sends it. Until the first SYNC, the data is the data
            // at the start.
            this._rtrData[pdo.cobId] = this._readPdo(pdo);
            this._syncTpdo[pdo.cobId] = pdo;
        }
        else if (pdo.transmissionType < 0xF1) {
            // Sent on SYNC
            // The state of the PDO is kept apart from the PdoParameter,
            // which the pdo event gives to the application. A PDO that
            // has a SYNC start value waits for that SYNC counter.
            this._syncState[pdo.cobId] = {
                started: !pdo.syncStart,
                counter: 0,
            };

            this._syncTpdo[pdo.cobId] = pdo;

            if (pdo.transmissionType === 0) {
                // Acyclic - remember that the data changed
                this._updateFlags[pdo.cobId] = false;
                for (const obj of pdo.dataObjects) {
                    const key = pdo.cobId.toString(16) + ':' + obj.key;
                    const callback = () => {
                        this._updateFlags[pdo.cobId] = true;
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
                if (this._eventTimers[cobId])
                    this._eventTimers[cobId].refresh();

                if (inhibitTime > 0) {
                    // Do not send again before the inhibit time ends.
                    inhibited = true;
                    this._inhibitTimers[cobId] = setTimeout(() => {
                        delete this._inhibitTimers[cobId];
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

                if (this._pendingWrites[cobId])
                    return;

                // Wait until the current task ends, so that changes made
                // together go out in one message.
                this._pendingWrites[cobId] = setImmediate(() => {
                    delete this._pendingWrites[cobId];
                    send();
                });
            };

            if (pdo.eventTime > 0)
                this._eventTimers[cobId] = setInterval(request, pdo.eventTime);

            for (const obj of pdo.dataObjects) {
                const key = cobId.toString(16) + ':' + obj.key;
                this.addUpdateCallback(obj, request, key);
            }
        }
    }

    /**
     * Remove a TPDO.
     *
     * @param {PdoParameter} pdo - PDO data.
     * @private
     */
    _removeTpdo(pdo) {
        delete this._rtrData[pdo.cobId];

        if (pdo.transmissionType === 252) {
            delete this._syncTpdo[pdo.cobId];
        }
        else if (pdo.transmissionType < 0xF1) {
            delete this._syncTpdo[pdo.cobId];
            delete this._syncState[pdo.cobId];

            if (pdo.transmissionType === 0) {
                delete this._updateFlags[pdo.cobId];
                for (const obj of pdo.dataObjects) {
                    const key = pdo.cobId.toString(16) + ':' + obj.key;
                    this.removeUpdateCallback(obj, key);
                }
            }
        }
        else if (pdo.transmissionType >= 0xFE) {
            clearInterval(this._eventTimers[pdo.cobId]);
            delete this._eventTimers[pdo.cobId];

            clearTimeout(this._inhibitTimers[pdo.cobId]);
            delete this._inhibitTimers[pdo.cobId];

            clearImmediate(this._pendingWrites[pdo.cobId]);
            delete this._pendingWrites[pdo.cobId];

            for (const obj of pdo.dataObjects) {
                const key = pdo.cobId.toString(16) + ':' + obj.key;
                this.removeUpdateCallback(obj, key);
            }
        }

        delete this._transmitMap[pdo.cobId];
    }

    /**
     * Emit a PDO object.
     *
     * @param {PdoParameter} pdo - object to emit.
     * @fires Pdo#pdo
     * @private
     */
    _emitPdo(pdo) {
        /**
         * New Pdo data is available. The device received an RPDO that
         * changed the value of a mapped object.
         *
         * PDOs exist only in the NMT state operational. In the other
         * states the device ignores a received RPDO, and this event does
         * not occur.
         *
         * @see CiA301 "NMT state Pre-operational" (§7.3.2.2.2)
         * @event Pdo#pdo
         * @type {PdoParameter}
         */
        this.emit('pdo', pdo);
    }
}

module.exports = { Pdo };
