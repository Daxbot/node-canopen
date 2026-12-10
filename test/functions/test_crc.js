const { calculateCrc } = require('../../index');
const { expect } = require('../helpers');

describe('CRC', function () {
    it('should calculate the CRC-16/XMODEM check value', function () {
        // The SDO block transfer uses this CRC (CiA 301).
        expect(calculateCrc(Buffer.from('123456789'))).to.equal(0x31C3);
    });
});
