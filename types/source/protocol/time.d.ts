/**
 * CANopen TIME protocol handler.
 *
 * The time stamp (TIME) protocol follows a producer-consumer structure that
 * provides a simple network clock. There should be at most one time stamp
 * producer on the network.
 *
 * @param {ObjectDictionary} od - ObjectDictionary object.
 * @see CiA301 "Time stamp object (TIME)" (§7.2.6)
 * @implements {Protocol}
 */
export class Time extends Protocol implements Protocol {
    _consume: boolean;
    _produce: boolean;
    _cobId: number;
    /**
     * Service: TIME write.
     *
     * @param {Date} date - date to write.
     * @fires Protocol#message
     */
    write(date: Date): void;
    /**
     * Listens for new ObjectDictionary entries.
     *
     * @param {DataObject} entry - new entry.
     * @private
     */
    private _addEntry;
    /**
     * Listens for removed ObjectDictionary entries.
     *
     * @param {DataObject} entry - removed entry.
     * @private
     */
    private _removeEntry;
    /**
     * Called when 0x1012 (COB-ID TIME) is updated.
     *
     * @param {DataObject} data - updated DataObject.
     * @private
     */
    private _parse1012;
    /**
     * Called when 0x1012 (COB-ID TIME) is removed.
     *
     * @private
     */
    private _clear1012;
}
import Protocol = require("./protocol");
