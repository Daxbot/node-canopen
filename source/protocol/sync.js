/**
 * @file Implements the CANopen Synchronization (SYNC) protocol.
 * @author Wilkins White
 * @copyright 2024 Daxbot
 */

const { Protocol } = require('./protocol');
const { codedError } = require('../errors');
const { ObjectDictionary } = require('../object_dictionary');

/** @import { CanFrame } from './protocol' */
/** @import { DataObject } from '../object_dictionary' */

/**
 * The events of Sync. Each property gives the arguments of the
 * listener of one event.
 *
 * @typedef {object} SyncEvents
 * @property {Parameters<function(): void>} start - Protocol#start.
 * @property {Parameters<function(): void>} stop - Protocol#stop.
 * @property {Parameters<function(CanFrame): void>} message -
 * Protocol#message.
 * @property {Parameters<function({ code: number, info: (Buffer | undefined) }): void>} fault
 * - Protocol#fault.
 * @property {Parameters<function({ code: number, info: (Buffer | undefined) }): void>} faultCleared
 * - Protocol#faultCleared.
 * @property {Parameters<function(Error): void>} warning - Protocol#warning.
 * @property {Parameters<function((number | undefined)): void>} sync -
 * Sync#sync.
 */

/**
 * CANopen SYNC protocol handler.
 *
 * The synchronization (SYNC) protocol follows a producer-consumer structure
 * that provides a basic network synchronization mechanism. There should be
 * at most one sync producer on the network at a time.
 *
 * @see CiA301 "Synchronization object (SYNC)" (§7.2.5)
 * @augments {Protocol<SyncEvents>}
 * @implements {Protocol<SyncEvents>}
 */
class Sync extends Protocol {
    /**
     * @param {ObjectDictionary} od - ObjectDictionary object.
     */
    constructor(od) {
        super(od);

        this.syncCounter = 0;
        this.syncTimer = null;
        /** @private */
        this._overflow = 0;
        /** @private */
        this._cobId = null;
        /** @private */
        this._generate = false;
    }

    /**
     * Service: SYNC write.
     *
     * @param {number | null} [counter] - sync counter [1-240]. The default
     * is a SYNC object that has no counter.
     * @throws {Error} with the code ERR_SYNC_DISABLED if the device does
     * not generate SYNC objects.
     * @fires Protocol#message
     * @see CiA301 "Service SYNC write" (§7.2.5.2.2)
     */
    write(counter) {
        if(!this._generate) {
            throw codedError('ERR_SYNC_DISABLED',
                'SYNC generation is disabled');
        }

        if (!this._cobId)
            throw codedError('ERR_SYNC_DISABLED', 'COB-ID SYNC may not be 0');

        if(counter !== undefined && counter !== null)
            this.send(this._cobId, Buffer.from([counter]));
        else
            this.send(this._cobId);
    }

    /**
     * Start the module;
     *
     * @override
     */
    start() {
        if(!this.started) {
            const obj1005 = this.od.getEntry(0x1005);
            if(obj1005)
                this._addEntry(obj1005);

            const obj1006 = this.od.getEntry(0x1006);
            if(obj1006)
                this._addEntry(obj1006);

            const obj1019 = this.od.getEntry(0x1019);
            if(obj1019)
                this._addEntry(obj1019);

            this.addOdCallback('newEntry', (obj) => this._addEntry(obj));
            this.addOdCallback('removeEntry', (obj) => this._removeEntry(obj));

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

            const obj1006 = this.od.getEntry(0x1006);
            if(obj1006)
                this._removeEntry(obj1006);

            const obj1019 = this.od.getEntry(0x1019);
            if(obj1019)
                this._removeEntry(obj1019);

            super.stop();
        }
    }

    /**
     * Call when a new CAN message is received.
     *
     * @param {CanFrame} message - CAN frame.
     * @fires Sync#sync
     * @override
     */
    receive({ id, data }) {
        if (this._cobId === id) {
            if (data)
                data = data[0];

            /**
             * A Sync object was received. The value is the counter, or
             * undefined if the Sync object has no counter.
             *
             * @event Sync#sync
             * @type {number | undefined}
             */
            this.emit('sync', data);
        }
    }

    /**
     * Listens for new ObjectDictionary entries.
     *
     * @param {DataObject} entry - new entry.
     * @listens ObjectDictionary#newEntry
     * @private
     */
    _addEntry(entry) {
        switch(entry.index) {
            case 0x1005:
                this.addUpdateCallback(entry, (obj) => this._parse1005(obj));
                this._parse1005(entry);
                break;
            case 0x1006:
                this.addUpdateCallback(entry, (obj) => this._parse1006(obj));
                this._parse1006(entry);
                break;
            case 0x1019:
                this.addUpdateCallback(entry, (obj) => this._parse1019(obj));
                this._parse1019(entry);
                break;
        }
    }

    /**
     * Listens for removed ObjectDictionary entries.
     *
     * @param {DataObject} entry - removed entry.
     * @listens ObjectDictionary#removeEntry
     * @private
     */
    _removeEntry(entry) {
        switch(entry.index) {
            case 0x1005:
                this.removeUpdateCallback(entry);
                this._clear1005();
                break;
            case 0x1006:
                this.removeUpdateCallback(entry);
                this._clear1006();
                break;
            case 0x1019:
                this.removeUpdateCallback(entry);
                this._clear1019();
                break;
        }
    }

    /**
     * Called when 0x1005 (COB-ID SYNC) is updated.
     *
     * @param {DataObject} entry - updated DataObject.
     * @private
     */
    _parse1005(entry) {
        const value = entry.value;
        const gen = (value >> 30) & 0x1;
        const rtr = (value >> 29) & 0x1;
        const cobId = value & 0x7FF;

        if(rtr !== 0x1) {
            this._generate = !!gen;
            this._cobId = cobId;
        }
        else {
            this._clear1005();
        }
    }

    /**
     * Called when 0x1005 (COB-ID SYNC) is removed.
     *
     * @private
     */
    _clear1005() {
        this._generate = false;
        this._cobId = null;
    }

    /**
     * Called when 0x1006 (Communication cycle period) is updated.
     *
     * @param {DataObject} entry - updated DataObject.
     * @private
     */
    _parse1006(entry) {
        // Clear the old timer
        this._clear1006();

        const cyclePeriod = entry.value;
        if(cyclePeriod > 0) {
            this.syncTimer = setInterval(() => {
                if(!this._generate || !this._cobId)
                    return;

                if(this._overflow > 0) {
                    this.syncCounter += 1;
                    if (this.syncCounter > this._overflow)
                        this.syncCounter = 1;

                    this.send(this._cobId, Buffer.from([this.syncCounter]));
                }
                else {
                    this.send(this._cobId, Buffer.alloc(0));
                }
            }, cyclePeriod / 1000);
        }
    }

    /**
     * Called when 0x1006 (Communication cycle period) is removed.
     *
     * @private
     */
    _clear1006() {
        clearInterval(this.syncTimer);
        this.syncTimer = null;
    }

    /**
     * Called when 0x1019 (Synchronous counter overflow value) is updated.
     *
     * @param {DataObject} entry - updated DataObject.
     * @private
     */
    _parse1019(entry) {
        this._overflow = entry.value;
    }

    /**
     * Called when 0x1019 (Synchronous counter overflow value) is removed.
     *
     * @private
     */
    _clear1019() {
        this._overflow = 0;
    }
}

module.exports = { Sync };
