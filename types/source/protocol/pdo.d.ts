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
export class Pdo extends Protocol implements Protocol {
    receiveMap: {};
    transmitMap: {};
    eventTimers: {};
    inhibitTimers: {};
    events: any[];
    syncTpdo: {};
    syncCobId: any;
    updateFlags: {};
    pendingWrites: {};
    activePdos: {};
    lengthFaults: {};
    /**
     * Service: PDO write
     *
     * @param {number} cobId - mapped TPDO to send.
     * @fires Protocol#message
     */
    write(cobId: number): void;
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
     * Listen for writes to a PDO communication parameter.
     *
     * @param {DataObject} entry - PDO communication parameter.
     * @private
     */
    private _watchPdo;
    /**
     * Stop listening for writes to a PDO communication parameter.
     *
     * @param {DataObject} entry - PDO communication parameter.
     * @private
     */
    private _unwatchPdo;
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
    private _refreshPdo;
    /**
     * Start an RPDO or a TPDO.
     *
     * @param {object} pdo - PDO data.
     * @private
     */
    private _startPdo;
    /**
     * Stop an RPDO or a TPDO.
     *
     * @param {object} pdo - PDO data.
     * @private
     */
    private _stopPdo;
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
     * Get the error info of a PDO length fault.
     *
     * @param {number} cobId - COB-ID of the PDO.
     * @returns {Buffer} the COB-ID as error info.
     * @private
     */
    private _lengthFaultInfo;
    /**
     * Add an RPDO.
     *
     * @param {object} pdo - PDO data.
     * @private
     */
    private _addRpdo;
    /**
     * Remove an RPDO.
     *
     * @param {object} pdo - PDO data.
     * @private
     */
    private _removeRpdo;
    /**
     * Add a TPDO.
     *
     * @param {object} pdo - PDO data.
     * @private
     */
    private _addTpdo;
    /**
     * Remove a TPDO.
     *
     * @param {object} pdo - PDO data.
     * @private
     */
    private _removeTpdo;
    /**
     * Emit a PDO object.
     *
     * @param {object} pdo - object to emit.
     * @fires Pdo#pdo
     * @private
     */
    private _emitPdo;
}
import Protocol = require("./protocol");
