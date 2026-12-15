/**
 * The object dictionary of the SDO tests. Test A reads it from the node
 * SDO server, and test B serves it from a python LocalNode. Both read it
 * from OUT/node_sdo_server.eds. The CANopenNode pair sdo_client serves it
 * from the node SDO server.
 *
 * Usage: test_od.js   (writes OUT/node_sdo_server.eds)
 */

const {
    AccessType, DataType, ObjectDictionary, ObjectType,
} = require('../index.js');
const { writeEds } = require('./common');

/**
 * Make the dictionary of the SDO tests.
 *
 * @returns {ObjectDictionary} the dictionary, without SDO parameters.
 */
function buildOd() {
    const od = new ObjectDictionary();
    od.setDeviceName('node-canopen interop', { saveDefault: true });

    // The default dictionary has 0x1000 and 0x1018. Set their values.
    od.setValue(0x1000, 0, 0x00000191);
    [0x1234, 0x5678, 1, 0xABCD].forEach((value, i) => {
        od.setValue(0x1018, i + 1, value);
    });

    /**
     * Add a VAR entry with a value.
     *
     * @param {number} index - index.
     * @param {string} name - parameter name.
     * @param {DataType} dataType - data type.
     * @param {*} value - value, or a Buffer for the raw data.
     * @param {object} [extra] - more DataObject properties.
     */
    function addVar(index, name, dataType, value, extra = {}) {
        const entry = od.addEntry(index, {
            parameterName: name,
            dataType,
            accessType: AccessType.READ_WRITE,
            ...extra,
        });

        if (Buffer.isBuffer(value))
            entry.raw = value;
        else if (value !== undefined)
            entry.value = value;
    }

    addVar(0x2000, 'BOOLEAN', DataType.BOOLEAN, true);
    addVar(0x2001, 'INTEGER8', DataType.INTEGER8, -100);
    addVar(0x2002, 'INTEGER16', DataType.INTEGER16, -30000);
    addVar(0x2003, 'INTEGER24', DataType.INTEGER24, -8000000);
    addVar(0x2004, 'INTEGER32', DataType.INTEGER32, -2000000000);
    addVar(0x2005, 'INTEGER40', DataType.INTEGER40, -500000000000);
    addVar(0x2006, 'INTEGER48', DataType.INTEGER48, -100000000000000);
    addVar(0x2007, 'INTEGER56', DataType.INTEGER56, -30000000000000000n);
    addVar(0x2008, 'INTEGER64', DataType.INTEGER64, -9000000000000000000n);
    addVar(0x2009, 'UNSIGNED8', DataType.UNSIGNED8, 200);
    addVar(0x200A, 'UNSIGNED16', DataType.UNSIGNED16, 60000);
    addVar(0x200B, 'UNSIGNED24', DataType.UNSIGNED24, 16000000);
    addVar(0x200C, 'UNSIGNED32', DataType.UNSIGNED32, 4000000000);
    addVar(0x200D, 'UNSIGNED40', DataType.UNSIGNED40, 1000000000000);
    addVar(0x200E, 'UNSIGNED48', DataType.UNSIGNED48, 200000000000000);
    addVar(0x200F, 'UNSIGNED56', DataType.UNSIGNED56, 60000000000000000n);
    addVar(0x2010, 'UNSIGNED64', DataType.UNSIGNED64, 18000000000000000000n);
    addVar(0x2011, 'REAL32', DataType.REAL32, 1.5);
    addVar(0x2012, 'REAL64', DataType.REAL64, -2.25e100);
    addVar(0x2013, 'VISIBLE_STRING', DataType.VISIBLE_STRING, 'Hello interop');
    addVar(0x2014, 'OCTET_STRING', DataType.OCTET_STRING,
        Buffer.from([1, 2, 3, 4, 5]));
    addVar(0x2015, 'UNICODE_STRING', DataType.UNICODE_STRING, 'Uni');
    addVar(0x2016, 'TIME_OF_DAY', DataType.TIME_OF_DAY, Buffer.alloc(6));
    addVar(0x2017, 'TIME_DIFFERENCE', DataType.TIME_DIFFERENCE, Buffer.alloc(6));
    addVar(0x2018, 'DOMAIN', DataType.DOMAIN, Buffer.alloc(0));

    addVar(0x2100, 'RO_U32', DataType.UNSIGNED32, 0x12345678,
        { accessType: AccessType.READ_ONLY });
    addVar(0x2101, 'WO_U32', DataType.UNSIGNED32, 0,
        { accessType: AccessType.WRITE_ONLY });
    addVar(0x2102, 'CONST_U16', DataType.UNSIGNED16, 0xBEEF,
        { accessType: AccessType.CONSTANT });

    const big = Buffer.alloc(2048);
    for (let i = 0; i < big.length; ++i)
        big[i] = i & 0xFF;
    addVar(0x2200, 'DOMAIN_RO', DataType.DOMAIN, big,
        { accessType: AccessType.READ_ONLY });
    addVar(0x2201, 'DOMAIN_RW', DataType.DOMAIN, Buffer.alloc(0));

    od.addEntry(0x2300, { parameterName: 'ARRAY_U16', objectType: ObjectType.ARRAY });
    [11, 22, 33, 44].forEach((value, i) => {
        od.addSubEntry(0x2300, i + 1, {
            parameterName: `Element ${i + 1}`,
            dataType: DataType.UNSIGNED16,
            accessType: AccessType.READ_WRITE,
            defaultValue: value,
        });
    });

    od.addEntry(0x2301, { parameterName: 'RECORD', objectType: ObjectType.RECORD });
    od.addSubEntry(0x2301, 1, {
        parameterName: 'u8',
        dataType: DataType.UNSIGNED8,
        accessType: AccessType.READ_WRITE,
        defaultValue: 7,
    });
    od.addSubEntry(0x2301, 2, {
        parameterName: 'str',
        dataType: DataType.VISIBLE_STRING,
        accessType: AccessType.READ_WRITE,
        defaultValue: 'rec',
    });
    od.addSubEntry(0x2301, 3, {
        parameterName: 'i32',
        dataType: DataType.INTEGER32,
        accessType: AccessType.READ_WRITE,
        defaultValue: -5,
    });

    addVar(0x2400, 'LIMITED_U8', DataType.UNSIGNED8, 15,
        { lowLimit: 10, highLimit: 20 });

    return od;
}

if (require.main === module)
    writeEds(buildOd(), 'node_sdo_server.eds');

module.exports = { buildOd };
