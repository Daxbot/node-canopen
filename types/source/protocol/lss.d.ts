/**
 * *
 */
export type LssMode = number;
export namespace LssMode {
    let OPERATION: number;
    let CONFIGURATION: number;
}
/**
 * Errors generated during LSS services.
 *
 * @param {object} args - arguments.
 * @param {string} args.message - error message.
 * @param {number} args.code - error code.
 * @param {number} args.info - error info code.
 */
export class LssError extends Error {
    constructor(...args: any[]);
    code: any;
    info: any;
}
/**
 * CANopen LSS protocol handler.
 *
 * @param {ObjectDictionary} od - ObjectDictionary object.
 * @see CiA305 "Layer Settings Services and Protocol (LSS)"
 * @implements {Protocol}
 */
export class Lss extends Protocol implements Protocol {
    _mode: number;
    deviceId: any;
    pending: {};
    select: any[];
    scanState: number;
    identity: {
        vendorId: any;
        productCode: any;
        revisionNumber: any;
        serialNumber: any;
    };
    /**
     * Device LSS Mode.
     *
     * @type {LssMode}
     */
    get mode(): LssMode;
    /**
     * Set the LSS mode.
     *
     * @param {LssMode} mode - new mode.
     * @fires Lss#changeMode
     */
    setMode(mode: LssMode): void;
    /**
     * LSS Fastscan protocol.
     *
     * Identifies exactly one LSS consumer device and switches it to
     * configuration mode.
     *
     * @param {object} [args] - arguments.
     * @param {number} [args.vendorId] - vendor-id hint.
     * @param {number} [args.productCode] - product-code hint.
     * @param {number} [args.revisionNumber] - revision-number hint.
     * @param {number} [args.serialNumber] - serial-number hint.
     * @param {number} [args.timeout] - how long to wait for nodes to respond.
     * @returns {Promise<null | object>} resolves to the discovered device's id (or null).
     * @see https://www.can-cia.org/fileadmin/resources/documents/proceedings/2008_pfeiffer.pdf
     */
    fastscan(args?: {
        vendorId?: number;
        productCode?: number;
        revisionNumber?: number;
        serialNumber?: number;
        timeout?: number;
    }): Promise<null | object>;
    /**
     * Service: switch mode global.
     *
     * @param {LssMode} mode - LSS mode to switch to.
     * @see CiA305 "Switch Mode Global" (§3.9.1)
     */
    switchModeGlobal(mode: LssMode): void;
    /**
     * Service: switch mode selective.
     *
     * @param {object} args - arguments.
     * @param {number} args.vendorId - LSS consumer vendor-id.
     * @param {number} args.productCode - LSS consumer product-code.
     * @param {number} args.revisionNumber - LSS consumer revision-number.
     * @param {number} args.serialNumber - LSS consumer serial-number.
     * @param {number} [args.timeout] - time until promise is rejected
     * (default 20 ms).
     * @returns {Promise<LssMode>} - the actual mode of the LSS consumer.
     * @see CiA305 "Switch Mode Selective" (§3.9.2)
     */
    switchModeSelective(...args: {
        vendorId: number;
        productCode: number;
        revisionNumber: number;
        serialNumber: number;
        timeout?: number;
    }): Promise<LssMode>;
    /**
     * Service: configure node-id.
     *
     * @param {number} nodeId - new node-id
     * @param {number} timeout - time until promise is rejected.
     * @returns {Promise} resolves when the service is finished.
     * @see CiA305 "Configure Node-ID Protocol" (§3.10.1)
     */
    configureNodeId(nodeId: number, timeout?: number): Promise<any>;
    /**
     * Service: configure bit timing parameters.
     *
     * @param {number} tableSelect - which bit timing parameters table to use.
     * @param {number} tableIndex - the entry in the selected table to use.
     * @param {number} timeout - time until promise is rejected.
     * @returns {Promise} resolves when the service is finished.
     * @see CiA305 "Configure Bit Timing Parameters Protocol" (§3.10.2)
     */
    configureBitTiming(tableSelect: number, tableIndex: number, timeout?: number): Promise<any>;
    /**
     * Service: activate bit timing parameters.
     *
     * @param {number} delay - switch delay in ms.
     * @see CiA305 "Activate Bit Timing Parameters Protocol" (§3.10.3)
     */
    activateBitTiming(delay: number): void;
    /**
     * Service: store configuration.
     *
     * @param {number} timeout - time until promise is rejected.
     * @returns {Promise} resolves when the service is finished.
     * @see CiA305 "Store Configuration Protocol" (§3.10.4)
     */
    storeConfiguration(timeout?: number): Promise<any>;
    /**
     * Service: inquire identity vendor-id.
     *
     * @param {number} timeout - time until promise is rejected.
     * @returns {Promise<number>} - LSS consumer vendor-id.
     * @see CiA305 "Inquire Identity Vendor-ID Protocol" (§3.11.1.1)
     */
    inquireVendorId(timeout?: number): Promise<number>;
    /**
     * Service: inquire identity product-code.
     *
     * @param {number} timeout - time until promise is rejected.
     * @returns {Promise<number>} - LSS consumer product-code.
     * @see CiA305 "Inquire Identity Product-Code Protocol" (§3.11.1.2)
     */
    inquireProductCode(timeout?: number): Promise<number>;
    /**
     * Service: inquire identity revision-number.
     *
     * @param {number} timeout - time until promise is rejected.
     * @returns {Promise<number>} - LSS consumer revision-number.
     * @see CiA305 "Inquire Identity Revision-Number Protocol" (§3.11.1.3)
     */
    inquireRevisionNumber(timeout?: number): Promise<number>;
    /**
     * Service: inquire identity serial-number.
     *
     * @param {number} timeout - time until promise is rejected.
     * @returns {Promise<number>} - LSS consumer serial-number.
     * @see CiA305 "Inquire Identity Serial-Number Protocol" (§3.11.1.4)
     */
    inquireSerialNumber(timeout?: number): Promise<number>;
    /**
     * Service: inquire node-ID.
     *
     * @param {number} timeout - time until promise is rejected.
     * @returns {Promise<number>} - LSS consumer node-ID. The value 255
     * means that the node has no id.
     * @see CiA305 "Inquire Node-ID Protocol" (§3.11.2)
     * @since 7.0.0
     */
    inquireNodeId(timeout?: number): Promise<number>;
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
     * Called when 0x1018 (Identity object) is updated.
     *
     * @param {DataObject} entry - updated DataObject.
     * @listens DataObject#update
     * @private
     */
    private _parse1018;
    /**
     * Called when 0x1018 (Identity object) is removed.
     *
     * @private
     */
    private _clear1018;
    /**
     * Send an LSS request object.
     *
     * @param {LssCommand} command - LSS command specifier.
     * @param {Buffer} data - command data.
     * @private
     */
    private _sendLssRequest;
    /**
     * Send an LSS inquire identity response object.
     *
     * @param {LssCommand} command - LSS command specifier.
     * @param {number} value - 32-bit part of the identity.
     * @private
     */
    private _sendLssIdentity;
    /**
     * Send an LSS response object.
     *
     * @param {LssCommand} command - LSS command specifier.
     * @param {number} code - response code.
     * @param {number} info - response info.
     * @private
     */
    private _sendLssResponse;
}
import Protocol = require("./protocol");
