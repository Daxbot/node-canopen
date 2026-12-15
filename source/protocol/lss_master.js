/**
 * @file Implements the LSS master of the CANopen Layer Setting Services.
 * @author Wilkins White
 * @copyright 2024 Daxbot
 */

const { Protocol } = require('./protocol');
const { ObjectDictionary } = require('../od');
const {
    LssCommand,
    LssMode,
    LSS_ADDRESS_PARTS,
    LSS_ADDRESS_SEL_PARTS,
} = require('./constants/lss');
const { LssError } = require('./lss');

/** @import { CanFrame, ProtocolEvents } from './protocol' */
/** @import { Identity } from '../od' */

/**
 * A selection of LSS addresses: one vendor-id, one product-code, a range
 * of revision-numbers and a range of serial-numbers. The limits of each
 * range are included.
 *
 * @typedef {object} LssAddressSel
 * @property {number} vendorId - vendor-id.
 * @property {number} productCode - product-code.
 * @property {number} revisionNumberLow - low limit of the revision-number.
 * @property {number} revisionNumberHigh - high limit of the
 * revision-number.
 * @property {number} serialNumberLow - low limit of the serial-number.
 * @property {number} serialNumberHigh - high limit of the serial-number.
 * @see CiA DSP 305 v1.1.1 "LSS Identify Remote Slaves" (§4.4.1)
 * @since 7.0.0
 */

/**
 * The LSS address that the Fastscan service found. A part that was skipped
 * is undefined.
 *
 * @typedef {object} FastscanResult
 * @property {number} vendorId - vendor-id.
 * @property {number} [productCode] - product-code.
 * @property {number} [revisionNumber] - revision-number.
 * @property {number} [serialNumber] - serial-number.
 */

/**
 * The LSS master.
 *
 * The class has the services of an LSS master. Only one device in a
 * network may use the LSS master services. The services are available
 * also when the module is not started.
 *
 * @see CiA DSP 305 v1.1.1 "Layer Setting Services and Protocol (LSS)"
 * @augments {Protocol<ProtocolEvents>}
 * @implements {Protocol<ProtocolEvents>}
 * @since 8.0.0
 */
class LssMaster extends Protocol {
    /**
     * @param {ObjectDictionary} od - ObjectDictionary object.
     */
    constructor(od) {
        super(od);

        /** @private */
        this._timeout = 20;
        /** @private */
        this._pending = null;
        /** @private */
        this._busy = false;
        /** @private */
        this._identified = false;
    }

    /**
     * The time in ms that the LSS master waits for the response of an LSS
     * slave. The time is for each message of a service.
     *
     * @type {number}
     * @since 7.0.0
     */
    get timeout() {
        return this._timeout;
    }

    /**
     * Change the time that the LSS master waits for the response of an LSS
     * slave.
     *
     * In LSS, no response is the negative answer. A short time makes
     * Fastscan quicker, but a response that arrives late gives a wrong
     * result. LSS messages have a low priority, so use a longer time on a
     * bus that has much traffic. The default of 20 ms is the response time
     * that the Fastscan application note proposes for slow LSS slaves.
     *
     * @param {number} timeout - time in ms.
     * @throws {RangeError} if the time is not a number above 0.
     * @since 7.0.0
     */
    changeTimeout(timeout) {
        if (typeof timeout !== 'number' || !(timeout > 0))
            throw new RangeError('timeout must be a number of ms above 0');

        this._timeout = timeout;
    }

    /**
     * LSS Fastscan service.
     *
     * Identifies exactly one LSS slave that has no node-ID and switches it
     * to configuration mode.
     *
     * The service finds each part of the LSS address in one of three ways:
     * - Scan (default): find the value bit by bit, in 33 messages.
     * - Match: if you give the value, only make sure that a node has it, in
     *   one message.
     * - Skip: if you name the part in the skip option, ignore it. You must
     *   make sure that the other parts identify one node. You cannot skip
     *   the vendor-id, and you can skip a maximum of two parts.
     *
     * The LSS master waits for the complete time-out after each message,
     * because all LSS slaves that match send a response.
     *
     * @param {object} [options] - optional arguments.
     * @param {number} [options.vendorId] - vendor-id to match.
     * @param {number} [options.productCode] - product-code to match.
     * @param {number} [options.revisionNumber] - revision-number to match.
     * @param {number} [options.serialNumber] - serial-number to match.
     * @param {Array<'productCode' | 'revisionNumber' | 'serialNumber'>} [options.skip] -
     * names of the parts to skip, for example ['revisionNumber']. You
     * cannot skip vendorId.
     * @param {number} [options.timeout] - time in ms to wait for LSS
     * slaves after each message (default {@link LssMaster#timeout}).
     * @returns {Promise<null | FastscanResult>} the LSS address of the LSS
     * slave that is now in configuration mode. The
     * result is null if no LSS slave is without a node-ID, or if no LSS
     * slave has the values to match. The promise is rejected with the code
     * ERR_LSS_SCAN_FAILED if the scan found a value that no LSS slave
     * confirmed.
     * @see https://www.can-cia.org/fileadmin/resources/documents/proceedings/2008_pfeiffer.pdf
     */
    async fastscan(options = {}) {
        const timeout = this._timeoutOf(options);
        const skip = options.skip || [];
        if (!Array.isArray(skip))
            throw new TypeError('skip must be an array of names');

        for (const name of skip) {
            if (!LSS_ADDRESS_PARTS.includes(name))
                throw new TypeError(`unknown LSS address part (${name})`);

            if (options[name] !== undefined)
                throw new TypeError(`${name} cannot be matched and skipped`);
        }

        // Node selection needs the vendor-id and one other part.
        if (skip.includes('vendorId'))
            throw new RangeError('vendorId cannot be skipped');

        if (new Set(skip).size > 2)
            throw new RangeError('a maximum of two parts can be skipped');

        const parts = [];
        for (let i = 0; i < LSS_ADDRESS_PARTS.length; ++i) {
            const name = LSS_ADDRESS_PARTS[i];
            if (skip.includes(name))
                continue;

            const match = options[name];
            if (match !== undefined && (!Number.isInteger(match)
                || match < 0 || match > 0xFFFFFFFF)) {
                throw new RangeError(
                    `${name} must be a 32-bit unsigned integer`);
            }

            parts.push({ name, lssSub: i, match });
        }

        this._lock();
        try {
            // All LSS slaves that have no node-ID reset their state and
            // respond.
            if (!await this._fastscanCycle(0, 0x80, 0, 0, timeout))
                return null;

            const address = {};
            for (let i = 0; i < parts.length; ++i) {
                const { name, lssSub, match } = parts[i];

                let value = match;
                if (value === undefined) {
                    // No response means that the bit is 1.
                    value = 0;
                    for (let bit = 31; bit >= 0; --bit) {
                        const ack = await this._fastscanCycle(
                            value, bit, lssSub, lssSub, timeout);

                        if (!ack)
                            value = (value | (1 << bit)) >>> 0;
                    }
                }

                // The last part has a next part that is less than the
                // part itself, which selects the LSS slave.
                const lssNext = (i + 1 < parts.length)
                    ? parts[i + 1].lssSub : 0;

                if (!await this._fastscanCycle(
                    value, 0, lssSub, lssNext, timeout)) {
                    if (match !== undefined)
                        return null;

                    throw new LssError(
                        `Fastscan found a ${name} that no node confirmed`,
                        { code: 'ERR_LSS_SCAN_FAILED' });
                }

                address[name] = value;
            }

            return {
                vendorId: address.vendorId,
                productCode: address.productCode,
                revisionNumber: address.revisionNumber,
                serialNumber: address.serialNumber,
            };
        }
        finally {
            this._busy = false;
        }
    }

    /**
     * Service: LSS identify remote slave.
     *
     * Finds out if the network has an LSS slave with an LSS address in
     * lssAddressSel. The service is available in operation mode and in
     * configuration mode, and it does not change the mode of an LSS slave.
     *
     * A device compares the complete revision-number. To select a range of
     * major revisions as the standard does, set the low 16 bits of
     * revisionNumberLow to 0x0000 and the low 16 bits of
     * revisionNumberHigh to 0xFFFF.
     *
     * The service is not confirmed. The LSS master waits for the complete
     * time-out, because all LSS slaves that match send the same response.
     *
     * @param {LssAddressSel} lssAddressSel - LSS addresses to look for.
     * @param {object} [options] - optional arguments.
     * @param {number} [options.timeout] - time in ms to wait for LSS
     * slaves (default {@link LssMaster#timeout}).
     * @returns {Promise<boolean>} true if one or more LSS slaves identified
     * themselves.
     * @see CiA DSP 305 v1.1.1 "LSS Identify Remote Slaves" (§4.4.1, §5.6.1)
     * @since 7.0.0
     */
    async identifyRemoteSlave(lssAddressSel, options = {}) {
        if (lssAddressSel === null || typeof lssAddressSel !== 'object')
            throw new TypeError('lssAddressSel must be an object');

        for (const name of LSS_ADDRESS_SEL_PARTS) {
            const value = lssAddressSel[name];
            if (!Number.isInteger(value) || value < 0 || value > 0xFFFFFFFF) {
                throw new TypeError(
                    `${name} must be a 32-bit unsigned integer`);
            }
        }

        const timeout = this._timeoutOf(options);

        this._lock();
        try {
            return await this._identify(timeout, () => {
                const data = Buffer.alloc(4);
                for (let i = 0; i < LSS_ADDRESS_SEL_PARTS.length; ++i) {
                    data.writeUInt32LE(lssAddressSel[LSS_ADDRESS_SEL_PARTS[i]]);
                    this._sendLssRequest(
                        LssCommand.IDENTIFY_REMOTE_SLAVE_VENDOR_ID + i, data);
                }
            });
        }
        finally {
            this._busy = false;
        }
    }

    /**
     * Service: LSS identify non-configured remote slave.
     *
     * Finds out if the network has an LSS slave that has no node-ID. The
     * service is available in operation mode and in configuration mode, and
     * it does not change the mode of an LSS slave.
     *
     * The service is not confirmed. The LSS master waits for the complete
     * time-out, because all LSS slaves that have no node-ID send the same
     * response.
     *
     * @param {object} [options] - optional arguments.
     * @param {number} [options.timeout] - time in ms to wait for LSS
     * slaves (default {@link LssMaster#timeout}).
     * @returns {Promise<boolean>} true if one or more LSS slaves identified
     * themselves.
     * @see CiA DSP 305 v1.1.1 "LSS Identify Non-Configured Remote Slaves"
     * (§4.4.3, §5.6.3)
     * @since 7.0.0
     */
    async identifyNonConfiguredRemoteSlave(options = {}) {
        const timeout = this._timeoutOf(options);

        this._lock();
        try {
            return await this._identify(timeout, () => {
                this._sendLssRequest(
                    LssCommand.IDENTIFY_NON_CONFIGURED_REMOTE_SLAVE);
            });
        }
        finally {
            this._busy = false;
        }
    }

    /**
     * Service: switch mode global.
     *
     * @param {LssMode} mode - LSS mode to switch to.
     * @throws {RangeError} if the mode is not an LssMode.
     * @see CiA DSP 305 v1.1.1 "Switch Mode Global" (§5.3.1)
     */
    switchModeGlobal(mode) {
        if (mode !== LssMode.OPERATION && mode !== LssMode.CONFIGURATION)
            throw new TypeError('mode must be an LssMode');

        this._sendLssRequest(
            LssCommand.SWITCH_MODE_GLOBAL, Buffer.from([mode]));
    }

    /**
     * Service: switch mode selective.
     *
     * Switches the LSS slave that has the LSS address into configuration
     * mode.
     *
     * @param {Identity} lssAddress - LSS address of the LSS slave.
     * @param {object} [options] - optional arguments.
     * @param {number} [options.timeout] - time in ms until the promise is
     * rejected (default {@link LssMaster#timeout}).
     * @returns {Promise<void>} resolves when the LSS slave confirms that it
     * is in configuration mode. The promise is rejected with an LssError
     * if the LSS slave does not answer.
     * @see CiA DSP 305 v1.1.1 "Switch Mode Selective" (§5.3.2)
     */
    async switchModeSelective(lssAddress, options = {}) {
        if (lssAddress === null || typeof lssAddress !== 'object')
            throw new TypeError('lssAddress must be an object');

        for (const name of LSS_ADDRESS_PARTS) {
            const value = lssAddress[name];
            if (!Number.isInteger(value) || value < 0 || value > 0xFFFFFFFF) {
                throw new TypeError(
                    `${name} must be a 32-bit unsigned integer`);
            }
        }

        const timeout = this._timeoutOf(options);

        await this._request(LssCommand.SWITCH_MODE_SELECTIVE, timeout, () => {
            const data = Buffer.alloc(4);

            data.writeUInt32LE(lssAddress.vendorId);
            this._sendLssRequest(LssCommand.SWITCH_MODE_VENDOR_ID, data);

            data.writeUInt32LE(lssAddress.productCode);
            this._sendLssRequest(LssCommand.SWITCH_MODE_PRODUCT_CODE, data);

            data.writeUInt32LE(lssAddress.revisionNumber);
            this._sendLssRequest(LssCommand.SWITCH_MODE_REVISION_NUMBER, data);

            data.writeUInt32LE(lssAddress.serialNumber);
            this._sendLssRequest(LssCommand.SWITCH_MODE_SERIAL_NUMBER, data);
        });
    }

    /**
     * Service: configure node-ID.
     *
     * @param {number} nodeId - new node-ID [1-127], or 255 to make the
     * node-ID not valid.
     * @param {object} [options] - optional arguments.
     * @param {number} [options.timeout] - time in ms until the promise is
     * rejected (default {@link LssMaster#timeout}).
     * @returns {Promise<void>} resolves when the service is finished. The
     * promise is rejected with an LssError if the service fails.
     * @see CiA DSP 305 v1.1.1 "Configure Node-ID Protocol" (§5.4.1)
     */
    async configureNodeId(nodeId, options = {}) {
        const timeout = this._timeoutOf(options);
        if (!Number.isInteger(nodeId) || nodeId < 0 || nodeId > 0xFF)
            throw new TypeError('nodeId must be an integer in [0-255]');

        const result = await this._request(
            LssCommand.CONFIGURE_NODE_ID, timeout, () => {
                this._sendLssRequest(
                    LssCommand.CONFIGURE_NODE_ID, Buffer.from([nodeId]));
            });

        this._checkResult(result, { 1: 'Node-ID out of range' });
    }

    /**
     * Service: configure bit timing parameters.
     *
     * @param {number} tableSelector - the bit timing parameter table to
     * use. The value 0 is the standard CiA table.
     * @param {number} tableIndex - the entry in the selected table to use.
     * @param {object} [options] - optional arguments.
     * @param {number} [options.timeout] - time in ms until the promise is
     * rejected (default {@link LssMaster#timeout}).
     * @returns {Promise<void>} resolves when the service is finished. The
     * promise is rejected with an LssError if the service fails.
     * @see CiA DSP 305 v1.1.1 "Configure Bit Timing Parameters Protocol"
     * (§5.4.2)
     */
    async configureBitTiming(tableSelector, tableIndex, options = {}) {
        const timeout = this._timeoutOf(options);
        for (const [name, value] of Object.entries(
            { tableSelector, tableIndex })) {
            if (!Number.isInteger(value) || value < 0 || value > 0xFF)
                throw new TypeError(`${name} must be an integer in [0-255]`);
        }

        const result = await this._request(
            LssCommand.CONFIGURE_BIT_TIMING, timeout, () => {
                this._sendLssRequest(
                    LssCommand.CONFIGURE_BIT_TIMING,
                    Buffer.from([tableSelector, tableIndex]));
            });

        this._checkResult(result, { 1: 'Bit timing not supported' });
    }

    /**
     * Service: activate bit timing parameters.
     *
     * @param {number} switchDelay - switch delay in ms.
     * @see CiA DSP 305 v1.1.1 "Activate Bit Timing Parameters Protocol"
     * (§5.4.3)
     */
    activateBitTiming(switchDelay) {
        if (!Number.isInteger(switchDelay)
            || switchDelay < 0 || switchDelay > 0xFFFF)
            throw new TypeError('switchDelay must be an integer in [0-65535]');

        const data = Buffer.alloc(2);
        data.writeUInt16LE(switchDelay);
        this._sendLssRequest(LssCommand.ACTIVATE_BIT_TIMING, data);
    }

    /**
     * Service: store configuration.
     *
     * @param {object} [options] - optional arguments.
     * @param {number} [options.timeout] - time in ms until the promise is
     * rejected (default {@link LssMaster#timeout}).
     * @returns {Promise<void>} resolves when the service is finished. The
     * promise is rejected with an LssError if the service fails.
     * @see CiA DSP 305 v1.1.1 "Store Configuration Protocol" (§5.4.4)
     */
    async storeConfiguration(options = {}) {
        const timeout = this._timeoutOf(options);
        const result = await this._request(
            LssCommand.STORE_CONFIGURATION, timeout, () => {
                this._sendLssRequest(LssCommand.STORE_CONFIGURATION);
            });

        this._checkResult(result, {
            1: 'Store configuration not supported',
            2: 'Storage media access error',
        });
    }

    /**
     * Service: inquire LSS address.
     *
     * Reads the complete LSS address of the LSS slave that is in
     * configuration mode, with the four inquire identity protocols.
     *
     * @param {object} [options] - optional arguments.
     * @param {number} [options.timeout] - time in ms to wait for each
     * response (default {@link LssMaster#timeout}).
     * @returns {Promise<Identity>} the LSS address.
     * @see CiA DSP 305 v1.1.1 "Inquire LSS Address" (§4.3.1)
     * @since 7.0.0
     */
    async inquireLssAddress(options = {}) {
        return {
            vendorId: await this.inquireVendorId(options),
            productCode: await this.inquireProductCode(options),
            revisionNumber: await this.inquireRevisionNumber(options),
            serialNumber: await this.inquireSerialNumber(options),
        };
    }

    /**
     * Service: inquire identity vendor-id.
     *
     * @param {object} [options] - optional arguments.
     * @param {number} [options.timeout] - time in ms until the promise is
     * rejected (default {@link LssMaster#timeout}).
     * @returns {Promise<number>} - LSS slave vendor-id.
     * @see CiA DSP 305 v1.1.1 "Inquire Identity Vendor-ID Protocol"
     * (§5.5.1.1)
     */
    async inquireVendorId(options = {}) {
        const result = await this._inquire(
            LssCommand.INQUIRE_VENDOR_ID, options);

        return result.readUInt32LE();
    }

    /**
     * Service: inquire identity product-code.
     *
     * @param {object} [options] - optional arguments.
     * @param {number} [options.timeout] - time in ms until the promise is
     * rejected (default {@link LssMaster#timeout}).
     * @returns {Promise<number>} - LSS slave product-code.
     * @see CiA DSP 305 v1.1.1 "Inquire Identity Product-Code Protocol"
     * (§5.5.1.2)
     */
    async inquireProductCode(options = {}) {
        const result = await this._inquire(
            LssCommand.INQUIRE_PRODUCT_CODE, options);

        return result.readUInt32LE();
    }

    /**
     * Service: inquire identity revision-number.
     *
     * @param {object} [options] - optional arguments.
     * @param {number} [options.timeout] - time in ms until the promise is
     * rejected (default {@link LssMaster#timeout}).
     * @returns {Promise<number>} - LSS slave revision-number.
     * @see CiA DSP 305 v1.1.1 "Inquire Identity Revision-Number Protocol"
     * (§5.5.1.3)
     */
    async inquireRevisionNumber(options = {}) {
        const result = await this._inquire(
            LssCommand.INQUIRE_REVISION_NUMBER, options);

        return result.readUInt32LE();
    }

    /**
     * Service: inquire identity serial-number.
     *
     * @param {object} [options] - optional arguments.
     * @param {number} [options.timeout] - time in ms until the promise is
     * rejected (default {@link LssMaster#timeout}).
     * @returns {Promise<number>} - LSS slave serial-number.
     * @see CiA DSP 305 v1.1.1 "Inquire Identity Serial-Number Protocol"
     * (§5.5.1.4)
     */
    async inquireSerialNumber(options = {}) {
        const result = await this._inquire(
            LssCommand.INQUIRE_SERIAL_NUMBER, options);

        return result.readUInt32LE();
    }

    /**
     * Service: inquire node-ID.
     *
     * @param {object} [options] - optional arguments.
     * @param {number} [options.timeout] - time in ms until the promise is
     * rejected (default {@link LssMaster#timeout}).
     * @returns {Promise<number>} - LSS slave node-ID. The value 255
     * means that the node has no node-ID.
     * @see CiA DSP 305 v1.1.1 "Inquire Node-ID Protocol" (§5.5.2)
     * @since 7.0.0
     */
    async inquireNodeId(options = {}) {
        const result = await this._inquire(
            LssCommand.INQUIRE_NODE_ID, options);

        return result.readUInt8();
    }

    /**
     * Get the time-out of a service call.
     *
     * @param {object} options - the options argument of the service.
     * @returns {number} time-out in ms.
     * @since 7.0.0
     * @private
     */
    _timeoutOf(options) {
        if (options === null || typeof options !== 'object') {
            throw new TypeError(
                'options must be an object, for example { timeout: 20 }');
        }

        const timeout = options.timeout;
        if (timeout === undefined)
            return this._timeout;

        if (typeof timeout !== 'number' || !(timeout > 0))
            throw new RangeError('timeout must be a number of ms above 0');

        return timeout;
    }

    /**
     * Reserve the LSS master for one service. LSS has one response
     * identifier for all LSS slaves, so only one service can be in progress.
     *
     * @since 7.0.0
     * @private
     */
    _lock() {
        if (this._busy) {
            throw new LssError('another LSS service is in progress',
                { code: 'ERR_LSS_BUSY' });
        }

        this._busy = true;
    }

    /**
     * Do a confirmed LSS service.
     *
     * @param {LssCommand} command - command specifier of the response.
     * @param {number} timeout - time in ms to wait for the response.
     * @param {function(): void} send - function that sends the request.
     * @returns {Promise<Buffer>} the 7 bytes that follow the command
     * specifier in the response.
     * @since 7.0.0
     * @private
     */
    async _request(command, timeout, send) {
        this._lock();
        try {
            return await new Promise((resolve, reject) => {
                const timer = setTimeout(() => {
                    this._pending = null;
                    reject(new LssError(
                        `no LSS response in ${timeout} ms`,
                        { code: 'ERR_LSS_TIMEOUT' }));
                }, timeout);

                this._pending = { command, resolve, timer };

                try {
                    send();
                }
                catch (e) {
                    clearTimeout(timer);
                    this._pending = null;
                    reject(e);
                }
            });
        }
        finally {
            this._busy = false;
        }
    }

    /**
     * Do an LSS inquire service.
     *
     * @param {LssCommand} command - command specifier.
     * @param {object} options - the options argument of the service.
     * @returns {Promise<Buffer>} response data.
     * @since 7.0.0
     * @private
     */
    _inquire(command, options) {
        const timeout = this._timeoutOf(options);
        return this._request(
            command, timeout, () => this._sendLssRequest(command));
    }

    /**
     * Throw an error if the LSS slave confirmed that a service failed.
     *
     * @param {Buffer} result - response data.
     * @param {Record<number, string>} messages - message for each error
     * code.
     * @since 7.0.0
     * @private
     */
    _checkResult(result, messages) {
        const errorCode = result[0];
        if (errorCode === 0)
            return;

        let message = messages[errorCode];
        if (message === undefined) {
            message = (errorCode === 255)
                ? 'Implementation specific error' : 'Unsupported error code';
        }

        throw new LssError(message, {
            code: 'ERR_LSS_FAILURE',
            errorCode,
            specificErrorCode: result[1],
        });
    }

    /**
     * Send one Fastscan message and wait for the complete time-out.
     *
     * A response that arrives after the next message is sent is counted
     * for that message, so the LSS master does not continue at the first
     * response.
     *
     * @param {number} idNumber - value to compare.
     * @param {number} bitCheck - lowest bit to compare, or 0x80 to start.
     * @param {number} lssSub - part of the LSS address to compare.
     * @param {number} lssNext - part of the LSS address of the next message.
     * @param {number} timeout - time in ms to wait.
     * @returns {Promise<boolean>} true if an LSS slave responded.
     * @since 7.0.0
     * @private
     */
    _fastscanCycle(idNumber, bitCheck, lssSub, lssNext, timeout) {
        const data = Buffer.alloc(7);
        data.writeUInt32LE(idNumber);
        data[4] = bitCheck;
        data[5] = lssSub;
        data[6] = lssNext;

        return this._identify(
            timeout, () => this._sendLssRequest(LssCommand.FASTSCAN, data));
    }

    /**
     * Send the request of an identification service and wait for the
     * complete time-out.
     *
     * The identification services are not confirmed, and more than one LSS
     * slave can send the same response. So the LSS master does not continue
     * at the first response.
     *
     * @param {number} timeout - time in ms to wait.
     * @param {function(): void} send - function that sends the request.
     * @returns {Promise<boolean>} true if an LSS slave identified itself.
     * @since 7.0.0
     * @private
     */
    _identify(timeout, send) {
        return new Promise((resolve, reject) => {
            this._identified = false;
            try {
                send();
            }
            catch (e) {
                reject(e);
                return;
            }

            setTimeout(() => resolve(this._identified), timeout);
        });
    }

    /**
     * Start the module.
     *
     * @override
     */
    start() {
        if (!this.started)
            super.start();
    }

    /**
     * Stop the module.
     *
     * @override
     */
    stop() {
        if (this.started)
            super.stop();
    }

    /**
     * Call when a new CAN message is received.
     *
     * @param {CanFrame} message - CAN frame.
     * @fires Protocol#warning
     * @see CiA DSP 305 v1.1.1 "LSS Identify Slave Protocol" (§5.6.2)
     * @see CiA DSP 305 v1.1.1 "LSS Identify Non-Configured Slave Protocol"
     * (§5.6.4)
     * @override
     */
    receive({ id, data }) {
        if (id !== 0x7e4)
            return;

        // An LSS message always has 8 bytes.
        if (data.length !== 8) {
            this.reportWarning('ERR_FRAME_LENGTH',
                `LSS 0x${id.toString(16)} has ${data.length} bytes, not 8`);
            return;
        }

        const cs = data[0];
        if (cs === LssCommand.IDENTIFY_SLAVE
            || cs === LssCommand.IDENTIFY_NON_CONFIGURED_SLAVE) {
            this._identified = true;
            return;
        }

        // A response that is late, or that no service waits for, is
        // ignored.
        const pending = this._pending;
        if (pending !== null && pending.command === cs) {
            this._pending = null;
            clearTimeout(pending.timer);
            pending.resolve(data.subarray(1));
        }
    }

    /**
     * Send an LSS request object.
     *
     * @param {LssCommand} command - LSS command specifier.
     * @param {Buffer} [data] - command data (up to 7 bytes).
     * @private
     */
    _sendLssRequest(command, data) {
        const sendBuffer = Buffer.alloc(8);
        sendBuffer[0] = command;

        if (data !== undefined)
            data.copy(sendBuffer, 1);

        this.send(0x7e5, sendBuffer);
    }
}

module.exports = { LssMaster };
