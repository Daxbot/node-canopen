/**
 * @file The constants of the layer setting services (LSS).
 * @author Wilkins White
 * @copyright 2024 Daxbot
 */

/**
 * CANopen LSS command specifiers.
 *
 * @enum {number}
 * @see CiA DSP 305 v1.1.1 "LSS Protocol Descriptions" (§5.2)
 * @private
 */
const LssCommand = {
    SWITCH_MODE_GLOBAL: 4,
    CONFIGURE_NODE_ID: 17,
    CONFIGURE_BIT_TIMING: 19,
    ACTIVATE_BIT_TIMING: 21,
    STORE_CONFIGURATION: 23,
    SWITCH_MODE_VENDOR_ID: 64,
    SWITCH_MODE_PRODUCT_CODE: 65,
    SWITCH_MODE_REVISION_NUMBER: 66,
    SWITCH_MODE_SERIAL_NUMBER: 67,

    /** Switch mode selective response. */
    SWITCH_MODE_SELECTIVE: 68,
    IDENTIFY_REMOTE_SLAVE_VENDOR_ID: 70,
    IDENTIFY_REMOTE_SLAVE_PRODUCT_CODE: 71,
    IDENTIFY_REMOTE_SLAVE_REVISION_NUMBER_LOW: 72,
    IDENTIFY_REMOTE_SLAVE_REVISION_NUMBER_HIGH: 73,
    IDENTIFY_REMOTE_SLAVE_SERIAL_NUMBER_LOW: 74,
    IDENTIFY_REMOTE_SLAVE_SERIAL_NUMBER_HIGH: 75,
    IDENTIFY_NON_CONFIGURED_REMOTE_SLAVE: 76,

    /**
     * LSS identify slave, the response of the LSS identify remote slave
     * service and of the Fastscan service.
     */
    IDENTIFY_SLAVE: 79,

    /** LSS identify non-configured slave, the response to cs 76. */
    IDENTIFY_NON_CONFIGURED_SLAVE: 80,
    FASTSCAN: 81,
    INQUIRE_VENDOR_ID: 90,
    INQUIRE_PRODUCT_CODE: 91,
    INQUIRE_REVISION_NUMBER: 92,
    INQUIRE_SERIAL_NUMBER: 93,
    INQUIRE_NODE_ID: 94,
};

/**
 * The parts of the LSS address, in the order of the Fastscan service.
 *
 * @since 7.0.0
 * @private
 */
const LSS_ADDRESS_PARTS = [
    'vendorId', 'productCode', 'revisionNumber', 'serialNumber',
];

/**
 * The parts of LSS_Address_sel, in the order of the LSS identify remote
 * slave protocol (cs 70 to 75).
 *
 * @since 7.0.0
 * @private
 */
const LSS_ADDRESS_SEL_PARTS = [
    'vendorId', 'productCode', 'revisionNumberLow', 'revisionNumberHigh',
    'serialNumberLow', 'serialNumberHigh',
];

/**
 * CANopen LSS modes.
 *
 * @enum {number}
 * @see CiA DSP 305 v1.1.1 "Switch Mode Global" (§5.3.1)
 */
const LssMode = {
    /** Only the switch mode services are available. */
    OPERATION: 0,

    /** All LSS services are available. */
    CONFIGURATION: 1,
};

module.exports = {
    LssCommand,
    LSS_ADDRESS_PARTS,
    LSS_ADDRESS_SEL_PARTS,
    LssMode,
};
