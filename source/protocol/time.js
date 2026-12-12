/**
 * @file Implements the CANopen Time Stamp (TIME) protocol.
 * @author Wilkins White
 * @copyright 2024 Daxbot
 */

const { Protocol } = require('./protocol');
const { ObjectDictionary } = require('../object_dictionary');
const { DataType } = require('canopen-eds');
const { codedError } = require('../errors');
const rawToType = require('../functions/raw_to_type');
const typeToRaw = require('../functions/type_to_raw');

/** @import { CanFrame } from './protocol' */
/** @import { DataObject } from '../object_dictionary' */

/**
 * The events of Time. Each property gives the arguments of the
 * listener of one event.
 *
 * @typedef {object} TimeEvents
 * @property {Parameters<function(): void>} start - Protocol#start.
 * @property {Parameters<function(): void>} stop - Protocol#stop.
 * @property {Parameters<function(CanFrame): void>} message -
 * Protocol#message.
 * @property {Parameters<function({ code: number, info: (Buffer | undefined) }): void>} fault
 * - Protocol#fault.
 * @property {Parameters<function({ code: number, info: (Buffer | undefined) }): void>} faultCleared
 * - Protocol#faultCleared.
 * @property {Parameters<function(Error): void>} warning - Protocol#warning.
 * @property {Parameters<function(Date): void>} time - Time#time.
 */

/**
 * CANopen TIME protocol handler.
 *
 * The time stamp (TIME) protocol follows a producer-consumer structure that
 * provides a simple network clock. There should be at most one time stamp
 * producer on the network.
 *
 * @see CiA301 "Time stamp object (TIME)" (§7.2.6)
 * @augments {Protocol<TimeEvents>}
 * @implements {Protocol<TimeEvents>}
 */
class Time extends Protocol {
    /**
     * @param {ObjectDictionary} od - ObjectDictionary object.
     */
    constructor(od) {
        super(od);
        /** @private */
        this._consume = false;
        /** @private */
        this._produce = false;
        /** @private */
        this._cobId = null;
    }

    /**
     * Service: TIME write.
     *
     * @param {Date} [date] - date to write (default now).
     * @throws {Error} with the code ERR_TIME_DISABLED if the device does
     * not produce TIME objects.
     * @fires Protocol#message
     * @see CiA301 "Service TIME write" (§7.2.6.2.2)
     */
    write(date) {
        if (!this._produce) {
            throw codedError('ERR_TIME_DISABLED',
                'TIME production is disabled');
        }

        if(!this._cobId)
            throw codedError('ERR_TIME_DISABLED', 'COB-ID TIME may not be 0');

        if(!date)
            date = new Date();

        this.send(this._cobId, typeToRaw(date, DataType.TIME_OF_DAY));
    }

    /**
     * Start the module.
     *
     * @override
     */
    start() {
        if(!this.started) {
            const obj1012 = this.od.getEntry(0x1012);
            if(obj1012)
                this._addEntry(obj1012);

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

            const obj1012 = this.od.getEntry(0x1012);
            if(obj1012)
                this._removeEntry(obj1012);

            super.stop();
        }
    }

    /**
     * Call when a new CAN message is received.
     *
     * @param {CanFrame} message - CAN frame.
     * @fires Time#time
     * @fires Protocol#warning
     * @override
     */
    receive({ id, data }) {
        if (this._consume && this._cobId === id) {
            if (data.length < 6) {
                this.reportWarning('ERR_FRAME_LENGTH',
                    `TIME has ${data.length} bytes, not 6`);
                return;
            }
            const date = rawToType(data, DataType.TIME_OF_DAY);

            /**
             * A Time object was received.
             *
             * @event Time#time
             * @type {Date}
             */
            this.emit('time', date);
        }
    }

    /**
     * Listens for new ObjectDictionary entries.
     *
     * @param {DataObject} entry - new entry.
     * @private
     */
    _addEntry(entry) {
        if(entry.index === 0x1012) {
            this.addUpdateCallback(entry, (obj) => this._parse1012(obj));
            this._parse1012(entry);
        }
    }

    /**
     * Listens for removed ObjectDictionary entries.
     *
     * @param {DataObject} entry - removed entry.
     * @private
     */
    _removeEntry(entry) {
        if(entry.index === 0x1012) {
            this.removeUpdateCallback(entry);
            this._clear1012();
        }
    }

    /**
     * Called when 0x1012 (COB-ID TIME) is updated.
     *
     * @param {DataObject} data - updated DataObject.
     * @private
     */
    _parse1012(data) {
        const value = data.value;
        const consume = (value >> 31) & 0x1;
        const produce = (value >> 30) & 0x1;
        const rtr = (value >> 29) & 0x1;
        const cobId = value & 0x7FF;

        if(rtr !== 0x1) {
            this._consume = !!consume;
            this._produce = !!produce;
            this._cobId = cobId;
        }
        else {
            this._clear1012();
        }
    }

    /**
     * Called when 0x1012 (COB-ID TIME) is removed.
     *
     * @private
     */
    _clear1012() {
        this._consume = false;
        this._produce = false;
        this._cobId = null;
    }
}

module.exports = { Time };
