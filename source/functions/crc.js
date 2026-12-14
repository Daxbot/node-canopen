/**
 * @file CRC for the SDO block transfer.
 * @author Wilkins White
 * @copyright 2024 Daxbot
 */

/**
 * Lookup table for the polynomial x^16 + x^12 + x^5 + 1 (0x1021).
 *
 * @since 7.0.0
 * @private
 */
const TABLE = new Uint16Array(256);
for (let i = 0; i < 256; ++i) {
    let crc = i << 8;
    for (let bit = 0; bit < 8; ++bit)
        crc = (crc & 0x8000) ? ((crc << 1) ^ 0x1021) : (crc << 1);

    TABLE[i] = crc & 0xFFFF;
}

/**
 * Calculates a CRC16 on a block of data. The start value is 0.
 *
 * @param {Buffer} data - data block.
 * @returns {number} crc value.
 * @see CiA301 "CRC calculation algorithm to verify SDO block transfer"
 * (§7.2.4.3.16)
 */
function calculateCrc(data) {
    let crc = 0;
    for (let i = 0; i < data.length; ++i)
        crc = ((crc << 8) & 0xFFFF) ^ TABLE[(crc >> 8) ^ data[i]];

    return crc;
}

module.exports = calculateCrc;
