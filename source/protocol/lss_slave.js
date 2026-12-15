/**
 * @file Implements the LSS slave of the CANopen Layer Setting Services.
 * @author Wilkins White
 * @copyright 2024 Daxbot
 */

const { Protocol } = require('./protocol');
const { ObjectDictionary } = require('../od');
const {
    LssCommand,
    LssMode,
    LSS_ADDRESS_SEL_PARTS,
} = require('./constants/lss');

/** @import { CanFrame, Fault } from './protocol' */
/** @import { DataObject } from '../od' */

/**
 * Check an Lss address against the device address.
 *
 * @param {object} identity - identity object.
 * @param {number} identity.vendorId - vendor id.
 * @param {number} identity.productCode - product code.
 * @param {number} identity.revisionNumber - revision number.
 * @param {number} identity.serialNumber - serial number.
 * @param {Array<number>} address - Lss address: [ vendor id, product code,
 * revision number, serial number ].
 * @returns {boolean} true if the address matches.
 * @private
 */
function checkLssAddress(identity, address) {
    return address[0] === identity.vendorId
        && address[1] === identity.productCode
        && address[2] === identity.revisionNumber
        && address[3] === identity.serialNumber;
}

/**
 * Check the device address against a selection of LSS addresses.
 *
 * The standard compares only the major revision-number, and it sets the
 * minor part of the low limit to 0x0000 and of the high limit to 0xFFFF. A
 * comparison of the complete number gives the same result.
 *
 * @param {object} identity - identity object. A part that is not a number
 * does not match.
 * @param {object} sel - the parts of LSS_Address_sel that were received. A
 * part that is missing does not match.
 * @returns {boolean} true if the address is in the selection.
 * @see CiA DSP 305 v1.1.1 "LSS Identify Remote Slaves" (§5.6.1)
 * @since 7.0.0
 * @private
 */
function checkLssAddressSel(identity, sel) {
    const { vendorId, productCode, revisionNumber, serialNumber } = identity;

    return vendorId === sel.vendorId
        && productCode === sel.productCode
        && Number.isInteger(revisionNumber)
        && Number.isInteger(serialNumber)
        && revisionNumber >= sel.revisionNumberLow
        && revisionNumber <= sel.revisionNumberHigh
        && serialNumber >= sel.serialNumberLow
        && serialNumber <= sel.serialNumberHigh;
}

/**
 * Mask and compare two unsigned integers.
 *
 * @param {number} a - first number.
 * @param {number} b - second number.
 * @param {number} mask - bit mask.
 * @returns {boolean} true if the masked values are equal.
 * @private
 */
function maskCompare(a, b, mask) {
    a = (a & mask) >>> 0;
    b = (b & mask) >>> 0;

    return a === b;
}

/**
 * The standard CiA bit timing table (table selector 0). The position is
 * the table index, and the value is the bit rate in kbit/s. Index 5 is
 * reserved. Index 9 is automatic bit rate detection, which has the bit
 * rate 0, as in CANopenNode.
 *
 * @see CiA DSP 305 v1.1.1 "Configure Bit Timing Parameters" (§4.2.2)
 * @since 7.0.0
 * @private
 */
const LSS_BIT_TIMING_TABLE = [
    1000, 800, 500, 250, 125, undefined, 50, 20, 10, 0,
];

/**
 * The events of LssSlave. Each property gives the arguments of the
 * listener of one event.
 *
 * @typedef {object} LssSlaveEvents
 * @property {Parameters<function(): void>} start - Protocol#start.
 * @property {Parameters<function(): void>} stop - Protocol#stop.
 * @property {Parameters<function(CanFrame): void>} message -
 * Protocol#message.
 * @property {Parameters<function(Fault): void>} fault -
 * Protocol#fault.
 * @property {Parameters<function(Fault): void>} faultCleared -
 * Protocol#faultCleared.
 * @property {Parameters<function(Error): void>} warning - Protocol#warning.
 * @property {Parameters<function(LssMode): void>} changeMode -
 * LssSlave#changeMode.
 * @property {Parameters<function(number): void>} changeNodeId -
 * LssSlave#changeNodeId.
 * @property {Parameters<function({ tableSelector: number, tableIndex: number,
 *     bitRate: number }): void>} changeBitTiming - LssSlave#changeBitTiming.
 * @property {Parameters<function({ switchDelay: number, bitRate: number }): void>} activateBitTiming
 * - LssSlave#activateBitTiming.
 * @property {Parameters<function({ nodeId: number, bitRate: (number | undefined) }): void>} storeConfiguration
 * - LssSlave#storeConfiguration.
 */

/**
 * The LSS slave.
 *
 * The class has the behavior of an LSS slave. An LSS master can identify
 * the device, and can configure its node-ID and its bit rate.
 *
 * @see CiA DSP 305 v1.1.1 "Layer Setting Services and Protocol (LSS)"
 * @augments {Protocol<LssSlaveEvents>}
 * @implements {Protocol<LssSlaveEvents>}
 * @since 8.0.0
 */
class LssSlave extends Protocol {
    /**
     * @param {ObjectDictionary} od - ObjectDictionary object.
     */
    constructor(od) {
        super(od);

        /** @private */
        this._mode = LssMode.OPERATION;
        /** @private */
        this._nodeId = null;
        /** @private */
        this._pendingNodeId = undefined;
        /** @private */
        this._pendingBitRate = undefined;
        /** @private */
        this._select = [];
        /** @private */
        this._scanState = 0;
        /** @private */
        this._addressSel = {};
        /** @private */
        this._identity = {
            vendorId: null,
            productCode: null,
            revisionNumber: null,
            serialNumber: null,
        };
    }

    /**
     * The node-ID of this node, or null or undefined if it has none.
     *
     * @type {number | null | undefined}
     */
    get nodeId() {
        return this._nodeId;
    }

    set nodeId(value) {
        this._nodeId = value;

        // The node-ID that the LSS master configured is now in use, or
        // the application replaced it.
        this._pendingNodeId = undefined;
    }

    /**
     * Device LSS Mode.
     *
     * @type {LssMode}
     */
    get mode() {
        return this._mode;
    }

    /**
     * Set the LSS mode.
     *
     * @param {LssMode} mode - new mode.
     * @fires LssSlave#changeMode
     */
    setMode(mode) {
        if(mode !== this._mode) {
            this._mode = mode;

            /**
             * The LSS mode changed.
             *
             * @event LssSlave#changeMode
             * @type {LssMode}
             */
            this.emit('changeMode', mode);
        }
    }
    /**
     * Start the module.
     *
     * @override
     */
    start() {
        if(!this.started) {
            const obj1018 = this.od.getEntry(0x1018);
            if(obj1018)
                this._addEntry(obj1018);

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

            const obj1018 = this.od.getEntry(0x1018);
            if(obj1018)
                this._removeEntry(obj1018);

            super.stop();
        }
    }
    /**
     * Call when a new CAN message is received.
     *
     * @param {CanFrame} message - CAN frame.
     * @fires LssSlave#changeMode
     * @fires LssSlave#changeNodeId
     * @fires LssSlave#changeBitTiming
     * @fires LssSlave#activateBitTiming
     * @fires LssSlave#storeConfiguration
     * @fires Protocol#message
     * @fires Protocol#warning
     * @override
     */
    receive({ id, data }) {
        if (id !== 0x7e5)
            return;

        // An LSS message always has 8 bytes.
        if (data.length !== 8) {
            this.reportWarning('ERR_FRAME_LENGTH',
                `LSS 0x${id.toString(16)} has ${data.length} bytes, not 8`);
            return;
        }

        // The LSS slave is available only when the module is started.
        if (!this.started)
            return;

        const cs = data[0];

        if (cs === LssCommand.FASTSCAN) {
            // Fastscan is only available for unconfigured nodes.
            if (this.nodeId)
                return;

            const bitCheck = data[5];
            const lssSub = data[6];
            const lssNext = data[7];

            if (bitCheck === 0x80) {
                // Reset state
                this._scanState = 0;
                this._sendLssResponse(LssCommand.IDENTIFY_SLAVE);
            }
            else if (this._scanState === lssSub) {
                if (bitCheck > 0x1f || lssSub > 3 || lssNext > 3)
                    return; // Invalid request

                const value = data.readUInt32LE(1);
                const mask = (0xffffffff << bitCheck) >>> 0;
                let match = false;

                switch (lssSub) {
                    case 0:
                        // Test vendor id
                        match = maskCompare(
                            this._identity.vendorId, value, mask);
                        break;

                    case 1:
                        // Test product code
                        match = maskCompare(
                            this._identity.productCode, value, mask);
                        break;

                    case 2:
                        // Test revision number
                        match = maskCompare(
                            this._identity.revisionNumber, value, mask);
                        break;

                    case 3:
                        match = maskCompare(
                            this._identity.serialNumber, value, mask);
                        break;
                }

                if (match) {
                    this._scanState = lssNext;
                    if (bitCheck === 0 && lssNext < lssSub)
                        this.setMode(LssMode.CONFIGURATION);

                    this._sendLssResponse(LssCommand.IDENTIFY_SLAVE);
                }
            }
            return;
        }

        // The identification services are available in operation mode
        // and in configuration mode.
        const first = LssCommand.IDENTIFY_REMOTE_SLAVE_VENDOR_ID;
        const last = LssCommand.IDENTIFY_REMOTE_SLAVE_SERIAL_NUMBER_HIGH;
        if (cs >= first && cs <= last) {
            const part = LSS_ADDRESS_SEL_PARTS[cs - first];
            this._addressSel[part] = data.readUInt32LE(1);

            // The last message of the six starts the comparison.
            if (cs === last) {
                const sel = this._addressSel;
                this._addressSel = {};
                if (checkLssAddressSel(this._identity, sel))
                    this._sendLssResponse(LssCommand.IDENTIFY_SLAVE);
            }
            return;
        }

        if (cs === LssCommand.IDENTIFY_NON_CONFIGURED_REMOTE_SLAVE) {
            if (!this.nodeId) {
                this._sendLssResponse(
                    LssCommand.IDENTIFY_NON_CONFIGURED_SLAVE);
            }
            return;
        }

        // Switch mode commands
        switch (cs) {
            case LssCommand.SWITCH_MODE_GLOBAL:
                // Other mode values are reserved.
                if (data[1] === LssMode.OPERATION
                    || data[1] === LssMode.CONFIGURATION) {
                    this.setMode(data[1]);
                    this._select = [];
                }
                return;

            case LssCommand.SWITCH_MODE_VENDOR_ID:
                this._select[0] = data.readUInt32LE(1);
                return;

            case LssCommand.SWITCH_MODE_PRODUCT_CODE:
                this._select[1] = data.readUInt32LE(1);
                return;

            case LssCommand.SWITCH_MODE_REVISION_NUMBER:
                this._select[2] = data.readUInt32LE(1);
                return;

            case LssCommand.SWITCH_MODE_SERIAL_NUMBER:
                this._select[3] = data.readUInt32LE(1);
                if (checkLssAddress(this._identity, this._select)) {
                    this.setMode(LssMode.CONFIGURATION);
                    this._sendLssResponse(
                        LssCommand.SWITCH_MODE_SELECTIVE);
                }
                return;
        }

        // Configuration commands
        if (this.mode !== LssMode.CONFIGURATION)
            return;

        switch (cs) {
            case LssCommand.CONFIGURE_NODE_ID:
                // Valid ids are [1-127], and 255 for "not configured"
                if ((data[1] < 1 || data[1] > 0x7F) && data[1] !== 0xFF) {
                    // Error: Node-ID out of range
                    this._sendLssResponse(cs, 1);
                    return;
                }

                try {
                    /**
                     * The LSS master configured the node-ID. The
                     * value 255 means that the node has no node-ID.
                     * A device that is in operation uses the new
                     * node-ID after the NMT service reset
                     * communication.
                     *
                     * @event LssSlave#changeNodeId
                     * @type {number}
                     * @since 7.0.0
                     */
                    this.emit('changeNodeId', data[1]);
                    this._pendingNodeId = data[1];
                    this._sendLssResponse(cs, 0);
                }
                catch (e) {
                    // Error: Node-ID out of range
                    this._sendLssResponse(cs, 1);
                    this.reportWarning('ERR_LSS_NODE_ID',
                        `node-ID ${data[1]} was not accepted`, e);
                }
                return;

            case LssCommand.CONFIGURE_BIT_TIMING: {
                const tableSelector = data[1];
                const tableIndex = data[2];

                // Only the standard CiA table is supported.
                const bitRate = (tableSelector === 0)
                    ? LSS_BIT_TIMING_TABLE[tableIndex] : undefined;

                if (bitRate === undefined
                    || this.listenerCount('changeBitTiming') === 0) {
                    // Error: Bit timing not supported
                    this._sendLssResponse(cs, 1);
                    return;
                }

                try {
                    /**
                     * The LSS master configured a new bit rate. The
                     * bit rate is pending until the LSS master
                     * activates it. A listener that throws rejects
                     * the bit rate. If the event has no listener,
                     * the LSS slave does not support the service.
                     *
                     * @event LssSlave#changeBitTiming
                     * @type {object}
                     * @property {number} tableSelector - bit timing
                     * table. The value 0 is the standard CiA table.
                     * @property {number} tableIndex - entry in the
                     * table.
                     * @property {number} bitRate - bit rate in
                     * kbit/s. The value 0 is automatic bit rate
                     * detection.
                     * @since 7.0.0
                     */
                    this.emit('changeBitTiming',
                        { tableSelector, tableIndex, bitRate });
                    this._pendingBitRate = bitRate;
                    this._sendLssResponse(cs, 0);
                }
                catch (e) {
                    // Error: Bit timing not supported
                    this._sendLssResponse(cs, 1);
                    this.reportWarning('ERR_LSS_BIT_TIMING',
                        `bit rate ${bitRate} kbit/s was not accepted`, e);
                }
                return;
            }

            case LssCommand.ACTIVATE_BIT_TIMING:
                // The service has no response.
                if (this._pendingBitRate === undefined)
                    return;

                try {
                    /**
                     * The LSS master activated the pending bit rate.
                     * The application stops transmission, waits for
                     * switchDelay, changes the bit rate, waits for
                     * switchDelay again and then starts transmission.
                     *
                     * @event LssSlave#activateBitTiming
                     * @type {object}
                     * @property {number} switchDelay - length of
                     * each of the two delays in ms.
                     * @property {number} bitRate - bit rate in
                     * kbit/s. The value 0 is automatic bit rate
                     * detection.
                     * @see CiA DSP 305 v1.1.1 "Activate Bit Timing
                     * Parameters" (§4.2.3)
                     * @since 7.0.0
                     */
                    this.emit('activateBitTiming', {
                        switchDelay: data.readUInt16LE(1),
                        bitRate: this._pendingBitRate,
                    });
                }
                catch (e) {
                    this.reportWarning('ERR_LSS_BIT_TIMING',
                        'the bit rate was not activated', e);
                }
                return;

            case LssCommand.STORE_CONFIGURATION:
                if (this.listenerCount('storeConfiguration') === 0) {
                    // Error: Store configuration not supported
                    this._sendLssResponse(cs, 1);
                    return;
                }

                try {
                    /**
                     * The LSS master asked the LSS slave to store the
                     * configuration in memory that keeps its content
                     * without power. A listener that throws makes
                     * the service fail. If the event has no
                     * listener, the LSS slave does not support the
                     * service.
                     *
                     * @event LssSlave#storeConfiguration
                     * @type {object}
                     * @property {number} nodeId - pending node-ID.
                     * The value 255 means that the node has no
                     * node-ID.
                     * @property {number | undefined} bitRate -
                     * pending bit rate in kbit/s, or undefined if
                     * the LSS master configured none.
                     * @since 7.0.0
                     */
                    this.emit('storeConfiguration', {
                        nodeId: (this._pendingNodeId !== undefined)
                            ? this._pendingNodeId : (this.nodeId || 0xFF),
                        bitRate: this._pendingBitRate,
                    });
                    this._sendLssResponse(cs, 0);
                }
                catch (e) {
                    // Error: Storage media access error
                    this._sendLssResponse(cs, 2);
                    this.reportWarning('ERR_LSS_STORE',
                        'the configuration was not stored', e);
                }
                return;

            case LssCommand.INQUIRE_VENDOR_ID:
                this._sendLssIdentity(cs, this._identity.vendorId);
                return;

            case LssCommand.INQUIRE_PRODUCT_CODE:
                this._sendLssIdentity(cs, this._identity.productCode);
                return;

            case LssCommand.INQUIRE_REVISION_NUMBER:
                this._sendLssIdentity(cs, this._identity.revisionNumber);
                return;

            case LssCommand.INQUIRE_SERIAL_NUMBER:
                this._sendLssIdentity(cs, this._identity.serialNumber);
                return;

            case LssCommand.INQUIRE_NODE_ID:
                // The id 255 means "not configured"
                this._sendLssResponse(cs, this.nodeId || 0xFF);
                return;
        }
    }

    /**
     * Listens for new ObjectDictionary entries.
     *
     * @param {DataObject} entry - new entry.
     * @private
     */
    _addEntry(entry) {
        if(entry.index === 0x1018) {
            this.addUpdateCallback(entry, (obj) => this._parse1018(obj));
            this._parse1018(entry);
        }
    }

    /**
     * Listens for removed ObjectDictionary entries.
     *
     * @param {DataObject} entry - removed entry.
     * @private
     */
    _removeEntry(entry) {
        if(entry.index === 0x1018) {
            this.removeUpdateCallback(entry);
            this._clear1018();
        }
    }

    /**
     * Called when 0x1018 (Identity object) is updated.
     *
     * @param {DataObject} entry - updated DataObject.
     * @listens DataObject#update
     * @private
     */
    _parse1018(entry) {
        if(!entry)
            return;

        const subIndex = entry.subIndex;
        if(subIndex === null) {
            const maxSubIndex = entry.at(0).value;
            for(let i = 1; i <= maxSubIndex; ++i)
                this._parse1018(entry.at(i));
        }
        else {
            switch(subIndex) {
                case 1:
                    this._identity.vendorId = entry.value;
                    break;
                case 2:
                    this._identity.productCode = entry.value;
                    break;
                case 3:
                    this._identity.revisionNumber = entry.value;
                    break;
                case 4:
                    this._identity.serialNumber = entry.value;
                    break;
            }
        }
    }

    /**
     * Called when 0x1018 (Identity object) is removed.
     *
     * @private
     */
    _clear1018() {
        this._identity = {
            vendorId: null,
            productCode: null,
            revisionNumber: null,
            serialNumber: null,
        };
    }

    /**
     * Send an LSS inquire identity response object.
     *
     * @param {LssCommand} command - LSS command specifier.
     * @param {number} value - 32-bit part of the identity.
     * @since 7.0.0
     * @private
     */
    _sendLssIdentity(command, value) {
        const sendBuffer = Buffer.alloc(8);
        sendBuffer[0] = command;
        sendBuffer.writeUInt32LE(value, 1);
        this.send(0x7e4, sendBuffer);
    }

    /**
     * Send an LSS response object.
     *
     * @param {LssCommand} command - LSS command specifier.
     * @param {number} [code] - response code (default 0).
     * @param {number} [info] - response info (default 0).
     * @private
     */
    _sendLssResponse(command, code, info = 0) {
        const sendBuffer = Buffer.alloc(8);
        sendBuffer[0] = command;
        sendBuffer[1] = code;
        sendBuffer[2] = info;

        this.send(0x7e4, sendBuffer);
    }
}
module.exports = { LssSlave };
