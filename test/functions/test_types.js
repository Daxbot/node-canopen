const {
    DataType, typeToRaw, rawToType, dateToTime, timeToDate,
} = require('../../index');
const { expect } = require('../helpers');

describe('Type conversion', function () {
    it('should encode values as little-endian data', function () {
        const date = new Date('1984-01-02T00:00:01.000Z');

        const cases = [
            ['BOOLEAN', true, [1]],
            ['INTEGER8', -2, [0xFE]],
            ['INTEGER16', -2, [0xFE, 0xFF]],
            ['INTEGER24', -2, [0xFE, 0xFF, 0xFF]],
            ['INTEGER32', -2, [0xFE, 0xFF, 0xFF, 0xFF]],
            ['INTEGER40', -2, [0xFE, 0xFF, 0xFF, 0xFF, 0xFF]],
            ['INTEGER48', -2, [0xFE, 0xFF, 0xFF, 0xFF, 0xFF, 0xFF]],
            ['INTEGER56', -2n, [0xFE, 0xFF, 0xFF, 0xFF, 0xFF, 0xFF, 0xFF]],
            ['INTEGER64', -2n, [0xFE, 0xFF, 0xFF, 0xFF, 0xFF, 0xFF, 0xFF, 0xFF]],
            ['UNSIGNED8', 0x01, [0x01]],
            ['UNSIGNED16', 0x0102, [0x02, 0x01]],
            ['UNSIGNED24', 0x010203, [0x03, 0x02, 0x01]],
            ['UNSIGNED32', 0x01020304, [0x04, 0x03, 0x02, 0x01]],
            ['UNSIGNED40', 0x0102030405, [0x05, 0x04, 0x03, 0x02, 0x01]],
            ['UNSIGNED48', 0x010203040506, [0x06, 0x05, 0x04, 0x03, 0x02, 0x01]],
            ['UNSIGNED56', 0x01020304050607n,
                [0x07, 0x06, 0x05, 0x04, 0x03, 0x02, 0x01]],
            ['UNSIGNED64', 0x0102030405060708n,
                [0x08, 0x07, 0x06, 0x05, 0x04, 0x03, 0x02, 0x01]],
            ['REAL32', 1.5, [0x00, 0x00, 0xC0, 0x3F]],
            ['REAL64', 1.5, [0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0xF8, 0x3F]],
            ['VISIBLE_STRING', 'abc', [0x61, 0x62, 0x63]],
            ['UNICODE_STRING', 'aα', [0x61, 0x00, 0xB1, 0x03]],
            ['OCTET_STRING', Buffer.from([1, 2, 3]), [1, 2, 3]],
            ['DOMAIN', Buffer.from([1, 2, 3]), [1, 2, 3]],

            // One second after midnight, one day after the epoch.
            ['TIME_OF_DAY', date, [0xE8, 0x03, 0x00, 0x00, 0x01, 0x00]],

            // One day and one second, in milliseconds.
            ['TIME_DIFFERENCE', 86401000, [0xE8, 0x03, 0x00, 0x00, 0x01, 0x00]],
        ];

        for (const [type, value, bytes] of cases) {
            const raw = Buffer.from(bytes);

            // DOMAIN data has no conversion.
            if (type !== 'DOMAIN') {
                expect(typeToRaw(value, DataType[type]), type)
                    .to.deep.equal(raw);
            }

            expect(rawToType(raw, DataType[type]), type).to.deep.equal(value);

            // The name of the type is also accepted.
            expect(rawToType(raw, type), type).to.deep.equal(value);
        }
    });

    it('should ignore the reserved bits of a time', function () {
        const raw = Buffer.from([0xE8, 0x03, 0x00, 0xF0, 0x01, 0x00]);

        expect(rawToType(raw, DataType.TIME_OF_DAY))
            .to.deep.equal(new Date('1984-01-02T00:00:01.000Z'));
        expect(rawToType(raw, DataType.TIME_DIFFERENCE)).to.equal(86401000);
    });

    it('should take only milliseconds for a time difference', function () {
        const raw = Buffer.from([0xE8, 0x03, 0x00, 0x00, 0x01, 0x00]);

        // A default value from a file is a string.
        expect(typeToRaw('86401000', DataType.TIME_DIFFERENCE))
            .to.deep.equal(raw);

        expect(() => typeToRaw(new Date(), DataType.TIME_DIFFERENCE))
            .to.throw(TypeError);
        expect(() => typeToRaw('2024-01-01', DataType.TIME_DIFFERENCE))
            .to.throw(TypeError);
    });

    it('should not encode a 56-bit value that is out of range', function () {
        expect(() => typeToRaw(1n << 56n, DataType.UNSIGNED56))
            .to.throw(RangeError);
        expect(() => typeToRaw(1n << 55n, DataType.INTEGER56))
            .to.throw(RangeError);
    });

    it('should apply the scale factor to numeric types', function () {
        expect(typeToRaw(10, DataType.UNSIGNED16, 0.5).readUInt16LE())
            .to.equal(20);
        expect(rawToType(Buffer.from([20, 0]), DataType.UNSIGNED16, 0.5))
            .to.equal(10);

        expect(typeToRaw(60n, DataType.INTEGER64, 3).readBigInt64LE())
            .to.equal(20n);
    });

    it('should encode a missing value as 0', function () {
        expect(typeToRaw(undefined, DataType.UNSIGNED16))
            .to.deep.equal(Buffer.alloc(2));
        expect(typeToRaw(null, DataType.REAL32)).to.deep.equal(Buffer.alloc(4));
        expect(typeToRaw(undefined, DataType.VISIBLE_STRING))
            .to.deep.equal(Buffer.alloc(0));
    });

    it('should end a visible string at the first NUL', function () {
        expect(typeToRaw('abc\0def', DataType.VISIBLE_STRING).toString())
            .to.equal('abc');
        expect(rawToType(Buffer.from('abc\0\0\0'), DataType.VISIBLE_STRING))
            .to.equal('abc');
    });

    it('should reference time from January 1, 1984', function () {
        const epoch = new Date('1984-01-01T00:00:00.000Z');

        expect(dateToTime(epoch)).to.deep.equal({ days: 0, ms: 0 });
        expect(timeToDate(0, 0)).to.deep.equal(epoch);

        const date = new Date('2024-02-29T12:34:56.789Z');
        const { days, ms } = dateToTime(date);
        expect(days).to.equal(14669);
        expect(ms).to.equal(((12 * 60 + 34) * 60 + 56) * 1000 + 789);
        expect(timeToDate(days, ms)).to.deep.equal(date);

        // A date before the epoch is the epoch.
        expect(dateToTime(new Date('1970-01-01'))).to.deep.equal({ days: 0, ms: 0 });
    });
});
