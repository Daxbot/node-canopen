/**
 * CANopen SYNC protocol handler.
 *
 * The synchronization (SYNC) protocol follows a producer-consumer structure
 * that provides a basic network synchronization mechanism. There should be
 * at most one sync producer on the network at a time.
 *
 * @param {ObjectDictionary} od - ObjectDictionary object.
 * @see CiA301 "Synchronization object (SYNC)" (§7.2.5)
 * @implements {Protocol}
 */
export class Sync extends Protocol implements Protocol {
    syncCounter: number;
    syncTimer: NodeJS.Timeout;
    _overflow: number;
    _cobId: number;
    _generate: boolean;
    /**
     * Service: SYNC write.
     *
     * @param {number | null} counter - sync counter;
     * @fires Protocol#message
     */
    write(counter?: number | null): void;
    /**
     * Listens for new ObjectDictionary entries.
     *
     * @param {DataObject} entry - new entry.
     * @listens ObjectDictionary#newEntry
     * @private
     */
    private _addEntry;
    /**
     * Listens for removed ObjectDictionary entries.
     *
     * @param {DataObject} entry - removed entry.
     * @listens ObjectDictionary#newEntry
     * @private
     */
    private _removeEntry;
    /**
     * Called when 0x1005 (COB-ID SYNC) is updated.
     *
     * @param {DataObject} entry - updated DataObject.
     * @private
     */
    private _parse1005;
    /**
     * Called when 0x1005 (COB-ID SYNC) is removed.
     *
     * @private
     */
    private _clear1005;
    /**
     * Called when 0x1006 (Communication cycle period) is updated.
     *
     * @param {DataObject} entry - updated DataObject.
     * @private
     */
    private _parse1006;
    /**
     * Called when 0x1006 (Communication cycle period) is removed.
     *
     * @private
     */
    private _clear1006;
    /**
     * Called when 0x1019 (Synchronous counter overflow value) is updated.
     *
     * @param {DataObject} entry - updated DataObject.
     * @private
     */
    private _parse1019;
    /**
     * Called when 0x1019 (Synchronous counter overflow value) is removed.
     *
     * @private
     */
    private _clear1019;
}
import Protocol = require("./protocol");
