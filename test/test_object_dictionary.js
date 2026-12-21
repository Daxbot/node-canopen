const { Eds, parseEds, serializeEds } = require('canopen-eds');
const { serializeXdd } = require('canopen-xdd');
const {
    DataType,
    AccessType,
    ObjectType,
    EdsError,
    ObjectDictionary,
} = require('../index');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const { expect } = require('./helpers');

const var8 = {
    parameterName: 'Entry',
    objectType: ObjectType.VAR,
    dataType: DataType.UNSIGNED8,
};

const sub8 = {
    parameterName: 'Sub-entry',
    dataType: DataType.UNSIGNED8,
};

describe('ObjectDictionary', function () {
    describe('Model', function () {
        it('should load the mandatory entries by default', function () {
            const od = new ObjectDictionary();
            expect(od.getEntry(0x1000)).to.not.equal(undefined);
            expect(od.getEntry(0x1001)).to.not.equal(undefined);
            expect(od.getEntry(0x1018)).to.not.equal(undefined);
        });

        it('should load from an Eds', function () {
            const eds = new Eds({ vendorName: 'Test vendor' });
            eds.setDeviceName('Test device');

            const od = new ObjectDictionary(eds);
            expect(od.deviceInfo.vendorName).to.equal('Test vendor');
            expect(od.getDeviceName()).to.equal('Test device');
        });

        it('should not change the source model', function () {
            const eds = new Eds();
            const od = new ObjectDictionary(eds);
            od.setDeviceName('Test device', { saveDefault: true });
            expect(eds.getEntry(0x1008)).to.equal(undefined);
        });

        it('should throw on a bad entry', function () {
            const model = new Eds().model;
            model.objects[0x2000] = {
                parameterName: 'Bad entry',
                objectType: ObjectType.VAR,
            };

            expect(() => new ObjectDictionary(model))
                .to.throw(EdsError);
        });

        it('should throw on a bad sub-entry', function () {
            const model = new Eds().model;
            model.objects[0x2000] = {
                parameterName: 'Bad record',
                objectType: ObjectType.RECORD,
                subObjects: {
                    1: { parameterName: 'Bad sub-entry' },
                },
            };

            expect(() => new ObjectDictionary(model))
                .to.throw(EdsError);
        });

        it('should get lssSupported from the device info', function () {
            const od = new ObjectDictionary(new Eds({ lssSupported: true }));
            expect(od.lssSupported).to.equal(true);
            od.lssSupported = false;
            expect(od.toModel().deviceInfo.lssSupported).to.equal(false);
        });

        it('should write the default values to the model', function () {
            const od = new ObjectDictionary();
            od.setDeviceName('Default name', { saveDefault: true });
            od.setDeviceName('Current name');
            od.addHeartbeatConsumer(0xA, 100, { saveDefault: true });

            const model = od.toModel();
            expect(model.objects[0x1008].defaultValue).to.equal('Default name');

            const subs = model.objects[0x1016].subObjects;
            expect(subs[0].defaultValue).to.equal('1');
            expect(subs[1]).to.not.equal(undefined);
        });

        it('should reject a source that is not an Eds or a model', function () {
            // The info object that version 6 gave to new Eds().
            expect(() => new ObjectDictionary({ fileName: 'test.eds' }))
                .to.throw(TypeError);
            expect(() => new ObjectDictionary('test.eds'))
                .to.throw(TypeError);
        });

        it('should load an Eds from another copy of canopen-eds', function () {
            const eds = new Eds();
            eds.setDeviceName('Other copy');

            // An object with a model, but not an instance of this Eds class.
            const other = { model: eds.model };
            const od = new ObjectDictionary(other);
            expect(od.getDeviceName()).to.equal('Other copy');
        });

        it('should keep model fields that it does not use', function () {
            const model = new Eds().model;
            model.objects[0x2000] = {
                parameterName: 'Stored entry',
                objectType: ObjectType.VAR,
                dataType: DataType.UNSIGNED8,
                accessType: AccessType.READ_WRITE,
                defaultValue: '0',
                storageLocation: 'PERSIST_COMM',
            };

            const od = new ObjectDictionary(model);
            expect(od.toModel().objects[0x2000].storageLocation)
                .to.equal('PERSIST_COMM');
        });

        it('should read limits and keep their text in the model', function () {
            const model = new Eds().model;
            model.objects[0x2000] = {
                parameterName: 'REAL32 entry',
                objectType: ObjectType.VAR,
                dataType: DataType.REAL32,
                accessType: AccessType.READ_WRITE,
                defaultValue: '0',
                lowLimit: '-1.5',
                highLimit: '0.5',
            };
            model.objects[0x2001] = {
                parameterName: 'COB-ID entry',
                objectType: ObjectType.VAR,
                dataType: DataType.INTEGER32,
                accessType: AccessType.READ_WRITE,
                defaultValue: '0',
                lowLimit: '-0x10',
                highLimit: '$NODEID+0x80',
            };

            const od = new ObjectDictionary(model);
            expect(od.getEntry(0x2000).lowLimit).to.equal(-1.5);
            expect(od.getEntry(0x2000).highLimit).to.equal(0.5);
            expect(od.getEntry(0x2001).lowLimit).to.equal(-16);
            expect(od.getEntry(0x2001).highLimit).to.equal(undefined);

            const saved = parseEds(serializeEds(od.toModel())).objects;
            expect(saved[0x2000].lowLimit).to.equal('-1.5');
            expect(saved[0x2000].highLimit).to.equal('0.5');
            expect(saved[0x2001].lowLimit).to.equal('-0x10');
            expect(saved[0x2001].highLimit).to.equal('$NODEID+0x80');
        });

        it('should keep a new sub-entry after a reset', function () {
            const od = new ObjectDictionary(new Eds());
            od.addHeartbeatConsumer(0x10, 100, { saveDefault: true });

            const text = serializeEds(od.toModel());
            const loaded = new ObjectDictionary(parseEds(text));
            loaded.addHeartbeatConsumer(0x11, 200);
            loaded.reset();

            expect(loaded.getHeartbeatConsumers().map((c) => c.nodeId))
                .to.deep.equal([0x10, 0x11]);
        });

        it('should round-trip through an EDS file', function () {
            const od = new ObjectDictionary(new Eds({ baudRates: [500000] }));
            od.addTransmitPdo({
                cobId: 0x180,
                dataObjects: [od.getEntry(0x1001)],
            }, { saveDefault: true });

            const text = serializeEds(od.toModel());
            const loaded = new ObjectDictionary(parseEds(text));

            expect(loaded.deviceInfo.baudRate500).to.equal(true);
            expect(loaded.nrOfTXPDO).to.equal(1);
            expect(loaded.getTransmitPdos()[0].cobId).to.equal(0x180);
        });

        for (const compactSubObj of [true, 3, 0xFE]) {
            const title = `(compactSubObj: ${compactSubObj})`;
            it(`should create and save a compact ARRAY ${title}`, function () {
                const count = Number(compactSubObj);
                const od = new ObjectDictionary();
                od.addEntry(0x2000, {
                    parameterName: 'Gains',
                    objectType: ObjectType.ARRAY,
                    dataType: DataType.UNSIGNED16,
                    accessType: AccessType.READ_ONLY,
                    defaultValue: 7,
                    lowLimit: 1,
                    highLimit: 9,
                    pdoMapping: true,
                    compactSubObj,
                });

                const text = serializeEds(od.toModel());
                const loaded = new ObjectDictionary(parseEds(text));

                for (const dictionary of [od, loaded]) {
                    const entry = dictionary.getEntry(0x2000);
                    expect(entry.subNumber).to.equal(count + 1);
                    expect(entry.at(0)).to.include({
                        parameterName: 'NrOfObjects',
                        dataType: DataType.UNSIGNED8,
                        accessType: AccessType.READ_ONLY,
                        defaultValue: count,
                        value: count,
                        pdoMapping: false,
                    });

                    for (let i = 1; i <= count; ++i) {
                        expect(entry.at(i)).to.include({
                            parameterName: 'Gains'
                                + i.toString(16).padStart(2, '0'),
                            dataType: DataType.UNSIGNED16,
                            accessType: AccessType.READ_ONLY,
                            defaultValue: 7,
                            value: 7,
                            lowLimit: 1,
                            highLimit: 9,
                            pdoMapping: true,
                        });
                    }
                }

                // The ARRAY section has no keys of a value.
                const section = text.split(/^\[2000\]\r?\n/m)[1].split(/^\[/m)[0];
                const keys = section.trim().split(/\r?\n/)
                    .map((line) => line.split('=')[0]);
                for (const key of ['CompactSubObj', 'DataType', 'AccessType',
                    'DefaultValue', 'LowLimit', 'HighLimit', 'PDOMapping'])
                    expect(keys).to.not.include(key);
            });
        }

        it('should load the compact form of an EDS file', function () {
            const od = new ObjectDictionary(parseEds([
                '[ManufacturerObjects]',
                'SupportedObjects=1',
                '1=0x2100',
                '[2100]',
                'ParameterName=Status',
                'ObjectType=0x8',
                'DataType=0x0005',
                'AccessType=ro',
                'DefaultValue=4',
                'PDOMapping=1',
                'CompactSubObj=3',
            ].join('\n')));

            expect(od.getValue(0x2100, 0)).to.equal(3);
            expect(od.getEntry(0x2100).value).to.deep.equal([4, 4, 4]);
            expect(od.getSubEntry(0x2100, 3)).to.include({
                accessType: AccessType.READ_ONLY,
                pdoMapping: true,
            });
        });

        it('should load an EDS or XDD file by extension or content', function () {
            const od = new ObjectDictionary();
            od.setDeviceName('File device', { saveDefault: true });

            const eds = serializeEds(od.toModel());
            const xdd = serializeXdd(od.toModel());
            const files = {
                'test.eds': eds,
                'test.dcf': eds,
                'test.ini': eds,
                'test.xdd': xdd,
                'test.xdc': xdd,
                'test': xdd,
            };

            const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'canopen-'));
            try {
                for (const [name, text] of Object.entries(files)) {
                    const file = path.join(dir, name);
                    fs.writeFileSync(file, text);

                    const loaded = ObjectDictionary.fromFile(file);
                    expect(loaded.getDeviceName(), name)
                        .to.equal('File device');
                }
            }
            finally {
                for (const file of fs.readdirSync(dir))
                    fs.unlinkSync(path.join(dir, file));

                fs.rmdirSync(dir);
            }
        });
    });

    describe('CiA 306 values', function () {
        /**
         * Make a model that has one more VAR entry at 0x2000.
         *
         * @param {object} entry - fields of the entry.
         * @returns {object} the model.
         */
        function modelWith(entry) {
            const model = new Eds().model;
            model.objects[0x2000] = {
                parameterName: 'Test entry',
                objectType: ObjectType.VAR,
                accessType: AccessType.READ_WRITE,
                ...entry,
            };
            return model;
        }

        /**
         * Make a TPDO mapping parameter with 8 sub-indexes.
         *
         * @param {string} count - default value of sub-index 0.
         * @returns {object} the model entry.
         */
        function mappingWith(count) {
            const subObjects = {
                0: {
                    parameterName: 'Number of mapped objects',
                    objectType: ObjectType.VAR,
                    dataType: DataType.UNSIGNED8,
                    accessType: AccessType.READ_WRITE,
                    defaultValue: count,
                },
            };
            for (let i = 1; i <= 8; ++i) {
                subObjects[i] = {
                    parameterName: `Mapped object ${i}`,
                    objectType: ObjectType.VAR,
                    dataType: DataType.UNSIGNED32,
                    accessType: AccessType.READ_WRITE,
                    defaultValue: (i <= 2) ? '0x10010008' : '0',
                };
            }
            return {
                parameterName: 'TPDO mapping parameter',
                objectType: ObjectType.RECORD,
                subObjects,
            };
        }

        it('should write a BOOLEAN default value as a number', function () {
            const od = new ObjectDictionary(modelWith({
                dataType: DataType.BOOLEAN,
                defaultValue: 'true',
            }));
            expect(od.getValue(0x2000)).to.equal(true);
            expect(od.toModel().objects[0x2000].defaultValue).to.equal('1');

            od.addEntry(0x2001, {
                parameterName: 'Flag',
                dataType: DataType.BOOLEAN,
                defaultValue: false,
            });
            expect(od.toModel().objects[0x2001].defaultValue).to.equal('0');
        });

        it('should read a BOOLEAN in each integer form', function () {
            for (const [text, value] of [
                ['0', false], ['1', true], ['0x1', true], ['0x0', false]]) {
                const od = new ObjectDictionary(modelWith({
                    dataType: DataType.BOOLEAN,
                    defaultValue: text,
                }));
                expect(od.getValue(0x2000), text).to.equal(value);
            }
        });

        it('should read an octal integer', function () {
            const od = new ObjectDictionary(modelWith({
                dataType: DataType.UNSIGNED8,
                defaultValue: '012',
                lowLimit: '010',
                highLimit: '0x20',
            }));

            const entry = od.getEntry(0x2000);
            expect(entry.value).to.equal(10);
            expect(entry.lowLimit).to.equal(8);
            expect(entry.highLimit).to.equal(32);
            expect(od.toModel().objects[0x2000].defaultValue)
                .to.equal('012');
        });

        it('should read a 64-bit integer without loss', function () {
            const od = new ObjectDictionary(modelWith({
                dataType: DataType.UNSIGNED64,
                defaultValue: '0xFFFFFFFFFFFFFFFF',
            }));
            expect(od.getValue(0x2000)).to.equal(0xFFFFFFFFFFFFFFFFn);
        });

        it('should read an OCTET_STRING as hexadecimal bytes', function () {
            const od = new ObjectDictionary(modelWith({
                dataType: DataType.OCTET_STRING,
                defaultValue: '0102030405',
            }));

            expect(od.getRaw(0x2000))
                .to.deep.equal(Buffer.from([1, 2, 3, 4, 5]));

            od.getEntry(0x2000).defaultValue = Buffer.from([0x0A, 0xFF]);
            expect(od.toModel().objects[0x2000].defaultValue)
                .to.equal('0aff');
        });

        it('should keep sub-index 0 of a PDO mapping from the model', function () {
            const model = new Eds().model;
            model.objects[0x1800] = {
                parameterName: 'TPDO communication parameter',
                objectType: ObjectType.RECORD,
                subObjects: {
                    0: {
                        parameterName: 'Highest sub-index supported',
                        objectType: ObjectType.VAR,
                        dataType: DataType.UNSIGNED8,
                        accessType: AccessType.READ_ONLY,
                        defaultValue: '2',
                    },
                    1: {
                        parameterName: 'COB-ID used by TPDO',
                        objectType: ObjectType.VAR,
                        dataType: DataType.UNSIGNED32,
                        accessType: AccessType.READ_WRITE,
                        defaultValue: '$NODEID+0x180',
                    },
                    2: {
                        parameterName: 'Transmission type',
                        objectType: ObjectType.VAR,
                        dataType: DataType.UNSIGNED8,
                        accessType: AccessType.READ_WRITE,
                        defaultValue: '254',
                    },
                },
            };
            model.objects[0x1A00] = mappingWith('0x02');

            const od = new ObjectDictionary(model);
            od.nodeId = 0xA;

            const mapping = od.getEntry(0x1A00);
            expect(mapping.at(0).value).to.equal(2);
            expect(mapping.at(0).parameterName)
                .to.equal('Number of mapped objects');

            const [pdo] = od.getTransmitPdos();
            expect(pdo.cobId).to.equal(0x18A);
            expect(pdo.dataObjects).to.have.length(2);

            // The export keeps the free sub-indexes and the count.
            const subs = od.toModel().objects[0x1A00].subObjects;
            expect(Object.keys(subs)).to.have.length(9);
            expect(subs[0].defaultValue).to.equal('0x02');
            expect(subs[0].parameterName).to.equal('Number of mapped objects');

            const loaded = new ObjectDictionary(
                parseEds(serializeEds(od.toModel())));
            expect(loaded.getEntry(0x1A00).subNumber).to.equal(9);
        });

        it('should export the sub-indexes after a count of 0', function () {
            const od = new ObjectDictionary();
            od.addTransmitPdo({
                cobId: 0x180,
                dataObjects: [od.getEntry(0x1001)],
            }, { saveDefault: true });

            // A master clears the mapping.
            od.getEntry(0x1A00).at(0).value = 0;

            // The model has the default count, which is 1.
            const subs = od.toModel().objects[0x1A00].subObjects;
            expect(subs[1]).to.not.equal(undefined);
            expect(subs[8]).to.not.equal(undefined);
            expect(subs[0].defaultValue).to.equal('1');
        });

        it('should read and write the scale factor as Factor', function () {
            const od = new ObjectDictionary(modelWith({
                dataType: DataType.INTEGER16,
                defaultValue: '25',
                factor: '0.1',
                unit: 'V',
            }));

            expect(od.getScale(0x2000)).to.equal(0.1);
            expect(od.getValue(0x2000)).to.be.closeTo(2.5, 1e-9);

            let entry = od.toModel().objects[0x2000];
            expect(entry.factor).to.equal('0.1');
            expect(entry.unit).to.equal('V');

            od.setScale(0x2000, 0, 0.5);
            od.setScale(0x1001, 0, 2);
            entry = od.toModel().objects[0x2000];
            expect(entry.factor).to.equal('0.5');
            expect(od.toModel().objects[0x1001].factor).to.equal('2');
        });

        it('should start with the ParameterValue of a DCF', function () {
            const model = modelWith({
                dataType: DataType.UNSIGNED16,
                defaultValue: '100',
                parameterValue: '0x200',
            });
            model.objects[0x1A00] = mappingWith('0');
            model.objects[0x1A00].subObjects[0].parameterValue = '1';

            const od = new ObjectDictionary(model);
            expect(od.getValue(0x2000)).to.equal(0x200);
            expect(od.getEntry(0x1A00).at(0).value).to.equal(1);

            // The default value stays. A reset restores the ParameterValue,
            // because it is the configured value.
            expect(od.toModel().objects[0x2000].defaultValue).to.equal('100');
            od.setValue(0x2000, 0, 5);
            od.reset();
            expect(od.getValue(0x2000)).to.equal(0x200);
        });

        it('should write the current value as the ParameterValue of a DCF', function () {
            const model = modelWith({
                dataType: DataType.UNSIGNED16,
                defaultValue: '100',
                parameterValue: '0x200',
            });
            model.deviceComissioning = { nodeId: 0x0B, baudrate: 500 };

            const od = new ObjectDictionary(model);
            const entry = () => od.toModel().objects[0x2000];

            // The text stays if the value did not change.
            expect(entry().parameterValue).to.equal('0x200');

            od.setValue(0x2000, 0, 99);
            expect(entry().parameterValue).to.equal('99');

            // An object that has its default value has no ParameterValue.
            od.setValue(0x2000, 0, 100);
            expect(entry().parameterValue).to.equal(undefined);

            // The node-ID of the device goes to the file.
            od.nodeId = 0x22;
            expect(od.toModel().deviceComissioning.nodeId).to.equal(0x22);
        });

        it('should write no ParameterValue for sub-index 0 that has no default', function () {
            // For example 0x1003 of CANopenNode: an empty DefaultValue for
            // sub-index 0. An SDO server refuses a write of the value.
            const model = new Eds().model;
            model.objects[0x1003] = {
                parameterName: 'Pre-defined error field',
                objectType: ObjectType.ARRAY,
                subObjects: {
                    0: { ...sub8, accessType: AccessType.READ_WRITE,
                        defaultValue: '' },
                    1: { ...sub8, dataType: DataType.UNSIGNED32,
                        accessType: AccessType.READ_ONLY },
                    2: { ...sub8, dataType: DataType.UNSIGNED32,
                        accessType: AccessType.READ_ONLY },
                },
            };
            model.deviceComissioning = { nodeId: 0x0B, baudrate: 500 };

            const od = new ObjectDictionary(model);
            const sub0 = od.toModel().objects[0x1003].subObjects[0];
            expect(sub0.defaultValue).to.equal('2');
            expect(sub0.parameterValue).to.equal(undefined);
        });

        it('should not write a ParameterValue to an EDS', function () {
            const od = new ObjectDictionary(modelWith({
                dataType: DataType.UNSIGNED16,
                defaultValue: '100',
            }));

            od.setValue(0x2000, 0, 99);
            expect(od.toModel().objects[0x2000].parameterValue)
                .to.equal(undefined);
        });

        it('should take the node-ID from the DeviceComissioning section', function () {
            const model = modelWith({
                dataType: DataType.UNSIGNED32,
                defaultValue: '$NODEID+0x180',
            });
            model.deviceComissioning = { nodeId: 0x0B, baudrate: 500 };

            const od = new ObjectDictionary(model);
            expect(od.nodeId).to.equal(0x0B);
            expect(od.getValue(0x2000)).to.equal(0x18B);
            expect(od.toModel().deviceComissioning)
                .to.deep.equal({ nodeId: 0x0B, baudrate: 500 });
        });

        it('should write DummyUsage keys for a new dictionary', function () {
            const model = new ObjectDictionary().toModel();
            expect(Object.keys(model.dummyUsage)).to.have.length(7);
            expect(model.dummyUsage.Dummy0001).to.equal(false);
        });

        it('should save a $NODEID COB-ID as the default value', function () {
            const od = new ObjectDictionary();
            od.nodeId = 0x0A;
            od.addSdoServerParameter(0);
            od.addTransmitPdo({
                cobId: '$NODEID+0x180',
                dataObjects: [od.getEntry(0x1001)],
            });
            od.addReceivePdo({
                cobId: '$NODEID+0x200',
                dataObjects: [od.getEntry(0x1001)],
            });

            expect(od.getSdoServerParameters()[0]).to.include({
                cobIdRx: 0x60A,
                cobIdTx: 0x58A,
            });
            expect(od.getTransmitPdos()[0].cobId).to.equal(0x18A);
            expect(od.getReceivePdos()[0].cobId).to.equal(0x20A);

            const objects = od.toModel().objects;
            expect(objects[0x1200].subObjects[1].defaultValue)
                .to.equal('$NODEID+0x600');
            expect(objects[0x1200].subObjects[2].defaultValue)
                .to.equal('$NODEID+0x580');
            expect(objects[0x1800].subObjects[1].defaultValue)
                .to.equal('$NODEID+0x180');
            expect(objects[0x1400].subObjects[1].defaultValue)
                .to.equal('$NODEID+0x200');

            // The COB-IDs follow the node-ID.
            od.nodeId = 0x0C;
            expect(od.getTransmitPdos()[0].cobId).to.equal(0x18C);
            expect(od.getSdoServerParameters()[0].cobIdRx).to.equal(0x60C);

            expect(() => od.addTransmitPdo({
                cobId: '$NODEID+0x180',
                dataObjects: [],
            })).to.throw(EdsError);
        });
    });

    describe('Entries', function () {
        it('should reject data that the object type does not permit', function () {
            const array = { parameterName: 'Entry', objectType: ObjectType.ARRAY };
            const domain = { parameterName: 'Entry', objectType: ObjectType.DOMAIN };

            const invalid = {
                'no parameterName': { dataType: DataType.UNSIGNED8 },
                'unknown objectType': { ...var8, objectType: -1 },
                'VAR without dataType': { ...var8, dataType: undefined },
                'VAR with compactSubObj': { ...var8, compactSubObj: true },
                'VAR with highLimit < lowLimit': { ...var8, lowLimit: 2, highLimit: 1 },
                'ARRAY with dataType': { ...array, dataType: DataType.UNSIGNED8 },
                'ARRAY with accessType': { ...array, accessType: AccessType.READ_WRITE },
                'ARRAY with defaultValue': { ...array, defaultValue: 0 },
                'ARRAY with pdoMapping': { ...array, pdoMapping: false },
                'ARRAY with lowLimit': { ...array, lowLimit: 0 },
                'ARRAY with highLimit': { ...array, highLimit: 0 },
                'compact ARRAY without dataType': { ...array, compactSubObj: true },
                'compact ARRAY with too many sub-entries': {
                    ...array, dataType: DataType.UNSIGNED8, compactSubObj: 0xFF,
                },
                'DOMAIN with pdoMapping': { ...domain, pdoMapping: false },
                'DOMAIN with lowLimit': { ...domain, lowLimit: 0 },
                'DOMAIN with highLimit': { ...domain, highLimit: 0 },
                'DOMAIN with compactSubObj': { ...domain, compactSubObj: false },
            };

            for (const [name, data] of Object.entries(invalid)) {
                const od = new ObjectDictionary();
                expect(() => od.addEntry(0x2000, data), name)
                    .to.throw(EdsError);
                expect(od.getEntry(0x2000), name).to.equal(undefined);
            }
        });

        it('should fill in the optional data of a VAR', function () {
            const od = new ObjectDictionary();
            const obj = od.addEntry(0x2000, {
                parameterName: 'Entry',
                dataType: DataType.UNSIGNED16,
            });

            expect(obj.index).to.equal(0x2000);
            expect(obj.subIndex).to.equal(null);
            expect(obj.objectType).to.equal(ObjectType.VAR);
            expect(obj.accessType).to.equal(AccessType.READ_WRITE);
            expect(obj.pdoMapping).to.equal(false);
            expect(obj.value).to.equal(0);
            expect(obj.size).to.equal(2);
        });

        it('should not add an index twice', function () {
            const od = new ObjectDictionary();
            od.addEntry(0x2000, var8);

            expect(() => od.addEntry(0x2000, var8)).to.throw(EdsError);
            expect(() => od.addEntry('2001', var8)).to.throw(TypeError);
        });

        it('should find an entry by index or by name', function () {
            const od = new ObjectDictionary();
            const obj = od.addEntry(0x2000, { ...var8, parameterName: 'Unique' });
            od.addEntry(0x2001, { ...var8, parameterName: 'Shared' });
            od.addEntry(0x2002, { ...var8, parameterName: 'Shared' });

            expect(od.getEntry(0x2000)).to.equal(obj);
            expect(od.getEntry(0x3000)).to.equal(undefined);

            // A name can select more than one entry.
            expect(od.findEntry('Unique')).to.deep.equal([obj]);
            expect(od.findEntry('Shared').map((entry) => entry.index))
                .to.deep.equal([0x2001, 0x2002]);
            expect(od.findEntry('Missing')).to.deep.equal([]);

            // getEntry() does not search by name, so that '1000' is not
            // taken for an index.
            expect(() => od.getEntry('Unique')).to.throw(TypeError);
            expect(() => od.getEntry('2000')).to.throw(TypeError);
        });

        it('should remove an entry', function () {
            const od = new ObjectDictionary();
            od.addEntry(0x2000, { ...var8, parameterName: 'Shared' });
            od.addEntry(0x2001, { ...var8, parameterName: 'Shared' });

            const removed = od.removeEntry(0x2000);
            expect(removed.index).to.equal(0x2000);
            expect(od.getEntry(0x2000)).to.equal(undefined);

            // The other entry with the same name stays.
            expect(od.findEntry('Shared').map((entry) => entry.index))
                .to.deep.equal([0x2001]);

            expect(() => od.removeEntry(0x2000)).to.throw(EdsError);
        });

        it('should emit when an entry is added or removed', function () {
            const od = new ObjectDictionary();

            const events = [];
            od.on('newEntry', (obj) => events.push(['new', obj.index]));
            od.on('removeEntry', (obj) => events.push(['remove', obj.index]));

            od.addEntry(0x2000, var8);
            od.removeEntry(0x2000);

            expect(events).to.deep.equal([['new', 0x2000], ['remove', 0x2000]]);
        });

        it('should iterate the entries', function () {
            const od = new ObjectDictionary();
            const obj = od.addEntry(0x2000, var8);

            expect([...od]).to.include(obj);
            expect([...od]).to.deep.equal([...od.values()]);
            expect([...od.keys()]).to.include(0x2000).and.to.include(0x1018);
            expect([...od.entries()]).to.deep.include([0x2000, obj]);

            // The order is the order of the index.
            od.addEntry(0x1FFF, var8);
            const keys = [...od.keys()];
            expect(keys).to.deep.equal(keys.slice().sort((a, b) => a - b));
            expect([...od.values()].map((entry) => entry.index))
                .to.deep.equal(keys);
        });
    });

    describe('Sub-entries', function () {
        let od;
        let entry;

        beforeEach(function () {
            od = new ObjectDictionary();
            entry = od.addEntry(0x2000, {
                parameterName: 'Test entry',
                objectType: ObjectType.ARRAY,
            });
        });

        it('should keep the highest sub-index in sub-entry 0', function () {
            expect(entry.subNumber).to.equal(1);
            expect(entry[0].value).to.equal(0);

            od.addSubEntry(0x2000, 1, sub8);
            expect(entry.subNumber).to.equal(2);
            expect(entry[0].value).to.equal(1);

            // Sub-indexes can have gaps.
            od.addSubEntry(0x2000, 10, sub8);
            expect(entry.subNumber).to.equal(3);
            expect(entry[0].value).to.equal(10);

            od.removeSubEntry(0x2000, 10);
            expect(entry.subNumber).to.equal(2);
            expect(entry[0].value).to.equal(1);

            od.removeSubEntry(0x2000, 1);
            expect(entry.subNumber).to.equal(1);
            expect(entry[0].value).to.equal(0);
        });

        it('should take the access of sub-entry 0 from the model', function () {
            const model = new Eds().model;
            model.objects[0x1018].subObjects[0].accessType
                = AccessType.CONSTANT;

            const loaded = new ObjectDictionary(model);
            expect(loaded.getEntry(0x1018).at(0).accessType)
                .to.equal(AccessType.CONSTANT);

            // The default is read-only.
            const obj = loaded.addEntry(0x2000, {
                parameterName: 'ARRAY',
                objectType: ObjectType.ARRAY,
            });

            expect(obj.at(0).accessType).to.equal(AccessType.READ_ONLY);
        });

        it('should get a sub-entry', function () {
            const sub = od.addSubEntry(0x2000, 1, sub8);

            expect(sub.index).to.equal(0x2000);
            expect(sub.subIndex).to.equal(1);

            expect(od.getSubEntry(0x2000, 1)).to.equal(sub);
            expect(entry.at(1)).to.equal(sub);
            expect(entry[1]).to.equal(sub);

            expect(od.getSubEntry(0x2000, 2)).to.equal(undefined);
        });

        it('should not remove sub-entry 0', function () {
            expect(() => od.removeSubEntry(0x2000, 0)).to.throw(EdsError);
            expect(entry[0]).to.exist;
        });

        it('should require an entry that has sub-entries', function () {
            od.addEntry(0x2001, sub8);

            expect(() => od.addSubEntry(0x2001, 1, sub8)).to.throw(EdsError);
            expect(() => od.addSubEntry(0x3000, 1, sub8)).to.throw(EdsError);

            // A get of something that does not exist gives undefined.
            expect(od.getSubEntry(0x2001, 1)).to.equal(undefined);
            expect(od.getSubEntry(0x3000, 1)).to.equal(undefined);
        });

        it('should give the values of the sub-entries', function () {
            od.addSubEntry(0x2000, 1, sub8).value = 1;
            od.addSubEntry(0x2000, 2, {
                ...sub8,
                dataType: DataType.UNSIGNED16,
            }).value = 2;

            // Sub-entry 0 is not part of the data.
            expect(entry.value).to.deep.equal([1, 2]);
            expect(entry.raw).to.deep.equal(
                [Buffer.from([1]), Buffer.from([2, 0])]);
            expect(entry.size).to.equal(3);

            expect(() => entry.value = 1).to.throw(EdsError);
            expect(() => entry.raw = Buffer.alloc(3)).to.throw(EdsError);
        });
    });

    describe('Values', function () {
        let od;
        let obj;

        beforeEach(function () {
            od = new ObjectDictionary();
            obj = od.addEntry(0x2000, {
                parameterName: 'VAR',
                dataType: DataType.INTEGER16,
                defaultValue: 2,
            });
        });

        it('should start with the default value', function () {
            expect(obj.value).to.equal(2);
            expect(obj.raw).to.deep.equal(Buffer.from([2, 0]));
        });

        it('should replace $NODEID in a default value', function () {
            const cobId = od.addEntry(0x2001, {
                parameterName: 'COB-ID',
                dataType: DataType.UNSIGNED32,
                defaultValue: '$NODEID+0x600',
            });

            expect(cobId.value).to.equal(0x600);

            od.nodeId = 0x0A;
            expect(cobId.value).to.equal(0x60A);

            // A new entry uses the node id.
            const other = od.addEntry(0x2002, {
                parameterName: 'COB-ID 2',
                dataType: DataType.UNSIGNED32,
                defaultValue: '0x80000200 + $NODEID',
            });

            expect(other.value).to.equal(0x8000020A);

            // A value that was changed does not follow the node id.
            cobId.value = 0x123;
            od.nodeId = 0x0B;
            expect(cobId.value).to.equal(0x123);
            expect(other.value).to.equal(0x8000020B);

            od.reset();
            expect(cobId.value).to.equal(0x60B);
            expect(od.toModel().objects[0x2001].defaultValue)
                .to.equal('$NODEID+0x600');
        });

        it('should convert between the value and the raw data', function () {
            obj.value = -2;
            expect(obj.raw).to.deep.equal(Buffer.from([0xFE, 0xFF]));

            obj.raw = Buffer.from([0x34, 0x12]);
            expect(obj.value).to.equal(0x1234);
            expect(obj.valueOf()).to.equal(0x1234);
        });

        it('should emit update only when the value changes', function () {
            const updates = [];
            obj.on('update', (updated) => updates.push(updated.value));

            obj.value = 2; // The same as the default value
            obj.value = 3;
            obj.value = 3;
            obj.raw = Buffer.from([4, 0]);

            expect(updates).to.deep.equal([3, 4]);
        });

        it('should emit update on a sub-entry and on its parent', function () {
            const parent = od.addEntry(0x2001, {
                parameterName: 'ARRAY',
                objectType: ObjectType.ARRAY,
            });

            const sub = od.addSubEntry(0x2001, 1, {
                parameterName: 'Sub-entry',
                dataType: DataType.UNSIGNED8,
            });

            const updates = [];
            sub.on('update', (updated) => updates.push(['sub', updated]));
            parent.on('update', (updated) => updates.push(['parent', updated]));

            sub.value = 1;
            expect(updates).to.have.deep.members(
                [['sub', sub], ['parent', sub]]);
        });

        it('should scale numeric values', function () {
            // 2 * 10 = 20
            obj.scaleFactor = 10;
            expect(obj.value).to.equal(20);

            // 2 * 0.5 = 1
            obj.scaleFactor = 0.5;
            expect(obj.value).to.equal(1);

            // 5 / 0.5 = 10
            obj.value = 5;
            obj.scaleFactor = 1;
            expect(obj.value).to.equal(10);
        });

        it('should reset to the default values', function () {
            od.setDeviceName('Default name', { saveDefault: true });
            od.setDeviceName('Current name');
            obj.value = 9;

            // The application data is not in the communication area.
            od.reset({ communication: true });
            expect(obj.value).to.equal(9);
            expect(od.getDeviceName()).to.equal('Default name');

            od.reset();
            expect(obj.value).to.equal(2);
        });

        it('should reset the sub-entries', function () {
            od.addHeartbeatConsumer(0xA, 100, { saveDefault: true });
            od.addTransmitPdo({
                cobId: 0x18A,
                inhibitTime: 10,
                dataObjects: [obj],
            }, { saveDefault: true });

            // Change the values, for example from an SDO client.
            od.getSubEntry(0x1016, 1).value = 0;
            od.getSubEntry(0x1800, 1).value = 0x18B;
            od.getSubEntry(0x1800, 3).value = 20;

            od.reset({ communication: true });

            expect(od.getHeartbeatConsumers()).to.deep.equal(
                [{ nodeId: 0xA, heartbeatTime: 100 }]);
            expect(od.getTransmitPdos()[0]).to.include({
                cobId: 0x18A,
                inhibitTime: 10,
            });
        });

        it('should not reset a value that has no default', function () {
            const noDefault = od.addEntry(0x2001, {
                parameterName: 'No default',
                dataType: DataType.UNSIGNED8,
            });

            noDefault.value = 5;
            od.setHeartbeatProducerTime(500);
            od.addEmcyConsumer(0x8A);
            od.addSdoClientParameter(0xA, 0x60A, 0x58A);

            od.reset();

            expect(noDefault.value).to.equal(5);
            expect(od.getHeartbeatProducerTime()).to.equal(500);
            expect(od.getEmcyConsumers()).to.deep.equal([0x8A]);
            expect(od.getSdoClientParameters()[0]).to.include(
                { nodeId: 0xA, cobIdTx: 0x60A, cobIdRx: 0x58A });
        });
    });

    describe('Accessors', function () {
        it('should get the value that was set', function () {
            const accessors = [
                [0x1002, 'StatusRegister', 0x12345678],
                [0x1006, 'SyncCyclePeriod', 333],
                [0x1008, 'DeviceName', 'node-canopen'],
                [0x1009, 'HardwareVersion', 'A'],
                [0x100A, 'SoftwareVersion', '1.0'],
                [0x1015, 'EmcyInhibitTime', 100],
                [0x1017, 'HeartbeatProducerTime', 500],
                [0x1019, 'SyncOverflow', 10],
            ];

            for (const [index, name, value] of accessors) {
                const od = new ObjectDictionary();
                expect(od.getEntry(index), name).to.equal(undefined);

                od['set' + name](value);
                expect(od['get' + name](), name).to.equal(value);
                expect(od.getEntry(index).value, name).to.equal(value);
            }
        });

        it('should make the heartbeat producer time an UNSIGNED16', function () {
            const od = new ObjectDictionary();
            od.setHeartbeatProducerTime(5);
            expect(od.getEntry(0x1017).dataType).to.equal(DataType.UNSIGNED16);
        });

        it('should set single flags of the error register (0x1001)', function () {
            const od = new ObjectDictionary();

            const flags = {
                generic: 0x01,
                current: 0x02,
                voltage: 0x04,
                temperature: 0x08,
                communication: 0x10,
                device: 0x20,
                manufacturer: 0x80,
            };

            let expected = 0;
            for (const [name, bit] of Object.entries(flags)) {
                expected |= bit;
                od.setErrorRegister({ [name]: true });
                expect(od.getErrorRegister(), name).to.equal(expected);
            }

            for (const [name, bit] of Object.entries(flags)) {
                expected &= ~bit;
                od.setErrorRegister({ [name]: false });
                expect(od.getErrorRegister(), name).to.equal(expected);
            }

            od.setErrorRegister(0x81);
            expect(od.getErrorRegister()).to.equal(0x81);
        });

        it('should keep the newest errors in the history (0x1003)', function () {
            const od = new ObjectDictionary();
            expect(() => od.pushErrorHistory(0x1000)).to.throw(EdsError);

            od.setErrorHistoryLength(2);
            expect(od.getErrorHistory()).to.deep.equal([]);

            od.pushErrorHistory(0x1000);
            od.pushErrorHistory(0x2000, 'CO');
            expect(od.getErrorHistory()).to.deep.equal([
                { code: 0x2000, info: 0x4f43 },
                { code: 0x1000, info: 0 },
            ]);

            // The oldest error drops out when the history is full.
            od.pushErrorHistory(0x3000, 7);
            expect(od.getErrorHistory()).to.deep.equal([
                { code: 0x3000, info: 7 },
                { code: 0x2000, info: 0x4f43 },
            ]);
        });

        it('should keep errors when 0x1003 has fewer sub-entries than sub-index 0', function () {
            const od = new ObjectDictionary();
            od.setErrorHistoryLength(2);

            // Sub-index 0 says 4, but only sub-entries 1 and 2 exist.
            od.getEntry(0x1003).at(0).value = 4;

            od.pushErrorHistory(0x1000);
            od.pushErrorHistory(0x2000);
            od.pushErrorHistory(0x3000);
            expect(od.getErrorHistory()).to.deep.equal([
                { code: 0x3000, info: 0 },
                { code: 0x2000, info: 0 },
            ]);
        });

        it('should keep the COB-ID and the flags of SYNC apart (0x1005)', function () {
            const od = new ObjectDictionary();
            expect(od.getSyncCobId()).to.equal(undefined);
            expect(od.getSyncGenerationEnable()).to.equal(false);

            od.setSyncCobId(0x80);
            od.setSyncGenerationEnable(true);
            expect(od.getSyncCobId()).to.equal(0x80);
            expect(od.getSyncGenerationEnable()).to.equal(true);

            od.setSyncCobId(0x81);
            expect(od.getSyncGenerationEnable()).to.equal(true);

            od.setSyncGenerationEnable(false);
            expect(od.getSyncCobId()).to.equal(0x81);
            expect(od.getSyncGenerationEnable()).to.equal(false);
        });

        it('should keep the COB-ID and the flags of TIME apart (0x1012)', function () {
            const od = new ObjectDictionary();
            expect(od.getTimeCobId()).to.equal(undefined);
            expect(od.getTimeProducerEnable()).to.equal(false);
            expect(od.getTimeConsumerEnable()).to.equal(false);

            od.setTimeCobId(0x100);
            od.setTimeProducerEnable(true);
            expect(od.getTimeCobId()).to.equal(0x100);
            expect(od.getTimeProducerEnable()).to.equal(true);
            expect(od.getTimeConsumerEnable()).to.equal(false);

            od.setTimeProducerEnable(false);
            od.setTimeConsumerEnable(true);
            expect(od.getTimeCobId()).to.equal(0x100);
            expect(od.getTimeProducerEnable()).to.equal(false);
            expect(od.getTimeConsumerEnable()).to.equal(true);

            od.setTimeCobId(0x101);
            expect(od.getTimeConsumerEnable()).to.equal(true);
        });

        it('should take a $NODEID COB-ID for EMCY (0x1014)', function () {
            const od = new ObjectDictionary();
            od.setEmcyCobId('$NODEID+0x80');
            od.nodeId = 0x0A;

            expect(od.getEmcyCobId()).to.equal(0x8A);
            expect(od.getEmcyValid()).to.equal(true);
            expect(od.toModel().objects[0x1014].defaultValue)
                .to.equal('$NODEID+0x80');
        });

        it('should reject a COB-ID SYNC or TIME that is not an integer', function () {
            const od = new ObjectDictionary();
            for (const cobId of ['$NODEID+0x80', '0x80', 1.5, undefined]) {
                expect(() => od.setSyncCobId(cobId)).to.throw(TypeError);
                expect(() => od.setTimeCobId(cobId)).to.throw(TypeError);
            }

            expect(od.getEntry(0x1005)).to.equal(undefined);
            expect(od.getEntry(0x1012)).to.equal(undefined);
        });

        it('should take a $NODEID COB-ID for an SDO client', function () {
            const od = new ObjectDictionary();
            od.addSdoClientParameter(5, '$NODEID+0x600', '$NODEID+0x580');
            od.nodeId = 0x0A;

            expect(od.getSdoClientParameters()[0]).to.include(
                { nodeId: 5, cobIdTx: 0x60A, cobIdRx: 0x58A });
            expect(od.toModel().objects[0x1280].subObjects[1].defaultValue)
                .to.equal('$NODEID+0x600');
        });

        it('should keep the COB-ID and the flags of EMCY apart (0x1014)', function () {
            const od = new ObjectDictionary();
            expect(od.getEmcyCobId()).to.equal(undefined);
            expect(od.getEmcyValid()).to.equal(false);

            od.setEmcyCobId(0x8A);
            expect(od.getEmcyCobId()).to.equal(0x8A);
            expect(od.getEmcyValid()).to.equal(true);

            od.setEmcyValid(false);
            expect(od.getEmcyCobId()).to.equal(0x8A);
            expect(od.getEmcyValid()).to.equal(false);

            od.setEmcyValid(true);
            expect(od.getEmcyCobId()).to.equal(0x8A);
            expect(od.getEmcyValid()).to.equal(true);
        });

        it('should manage the heartbeat consumers (0x1016)', function () {
            const od = new ObjectDictionary();
            expect(od.getHeartbeatConsumers()).to.deep.equal([]);

            od.addHeartbeatConsumer(0xB, 100);
            od.addHeartbeatConsumer(0xC, 200);
            expect(od.getHeartbeatConsumers()).to.deep.equal([
                { nodeId: 0xB, heartbeatTime: 100 },
                { nodeId: 0xC, heartbeatTime: 200 },
            ]);

            expect(() => od.addHeartbeatConsumer(0xB, 100)).to.throw(EdsError);
            expect(() => od.addHeartbeatConsumer(0, 100)).to.throw(RangeError);
            expect(() => od.addHeartbeatConsumer(128, 100))
                .to.throw(RangeError);
            expect(() => od.addHeartbeatConsumer(0xD, 0x10000))
                .to.throw(RangeError);

            od.removeHeartbeatConsumer(0xB);
            expect(od.getHeartbeatConsumers()).to.deep.equal([
                { nodeId: 0xC, heartbeatTime: 200 },
            ]);

            // An entry with a heartbeat time of 0 is not used.
            od.addHeartbeatConsumer(0xD, 0);
            expect(od.getHeartbeatConsumers().map((c) => c.nodeId))
                .to.deep.equal([0xC]);
        });

        it('should set parts of the identity (0x1018)', function () {
            const od = new ObjectDictionary();
            od.setIdentity({
                vendorId: 0xFFFFFFFF,
                productCode: 2,
                revisionNumber: 3,
                serialNumber: 4,
            });

            od.setIdentity({ serialNumber: 5 });
            expect(od.getIdentity()).to.deep.equal({
                vendorId: 0xFFFFFFFF,
                productCode: 2,
                revisionNumber: 3,
                serialNumber: 5,
            });
        });

        it('should manage the emergency consumers (0x1028)', function () {
            const od = new ObjectDictionary();
            expect(od.getEmcyConsumers()).to.deep.equal([]);

            od.addEmcyConsumer(0x8B);
            od.addEmcyConsumer(0x8C);
            expect(od.getEmcyConsumers()).to.deep.equal([0x8B, 0x8C]);

            expect(() => od.addEmcyConsumer(0x8B)).to.throw(EdsError);
            expect(() => od.addEmcyConsumer(0x800)).to.throw(RangeError);

            od.removeEmcyConsumer(0x8B);
            expect(od.getEmcyConsumers()).to.deep.equal([0x8C]);
        });

        it('should use the node-ID as the sub-index of 0x1028', function () {
            const od = new ObjectDictionary();

            od.addEmcyConsumer(0x8C);
            expect(od.getSubEntry(0x1028, 0x0C).value).to.equal(0x8C);

            // A COB-ID that has no node-ID uses the first free sub-index.
            od.addEmcyConsumer(0x123);
            expect(od.getSubEntry(0x1028, 1).value).to.equal(0x123);

            od.addEmcyConsumer(0x8D, { subIndex: 5 });
            expect(od.getSubEntry(0x1028, 5).value).to.equal(0x8D);
        });

        it('should clear the error history (0x1003)', function () {
            const od = new ObjectDictionary();
            od.setErrorHistoryLength(2);
            od.pushErrorHistory(0x1000);

            od.clearErrorHistory();
            expect(od.getErrorHistory()).to.deep.equal([]);
        });
    });

    describe('SDO parameters', function () {
        // A server parameter that has a client node-ID cannot use 0x1200,
        // so it starts at 0x1201, which is SDO number 2.
        const roles = [
            ['Server', 0x1201, 2],
            ['Client', 0x1280, 1],
        ];

        for (const [role, index, number] of roles) {
            it(`should manage the SDO ${role} parameters`, function () {
                const od = new ObjectDictionary();
                const add = `addSdo${role}Parameter`;
                const get = `getSdo${role}Parameters`;
                const remove = `removeSdo${role}Parameter`;

                // The events have the names of the parameter objects.
                const addEvent = `newSdo${role}Parameter`;
                const removeEvent = remove;

                const events = [];
                od.on(addEvent, (args) => events.push(['add', args.nodeId]));
                od.on(removeEvent, (args) => events.push(['remove', args.nodeId]));

                expect(od[get]()).to.deep.equal([]);

                od[add](0xA, 0x123, 0x456);
                od[add](0xB, 0x321, 0x654);

                // The SDO number is the position of the parameter object.
                expect(od[get]()).to.deep.equal([
                    {
                        index,
                        sdoNumber: number,
                        nodeId: 0xA,
                        cobIdTx: 0x123,
                        cobIdRx: 0x456,
                    },
                    {
                        index: index + 1,
                        sdoNumber: number + 1,
                        nodeId: 0xB,
                        cobIdTx: 0x321,
                        cobIdRx: 0x654,
                    },
                ]);

                expect(od.getEntry(index)).to.exist;
                expect(od.getEntry(index + 1)).to.exist;

                od[remove](0xA);
                expect(od[get]()).to.deep.equal([{
                    index: index + 1,
                    sdoNumber: number + 1,
                    nodeId: 0xB,
                    cobIdTx: 0x321,
                    cobIdRx: 0x654,
                }]);

                expect(events).to.deep.equal(
                    [['add', 0xA], ['add', 0xB], ['remove', 0xA]]);

                expect(() => od[add](128)).to.throw(RangeError);
            });
        }

        it('should give 0x1200 the form of the predefined SDO', function () {
            const od = new ObjectDictionary();
            od.addSdoServerParameter(0);

            const model = od.toModel().objects[0x1200];
            expect(Number(model.subObjects[0].defaultValue)).to.equal(2);
            expect(model.subObjects[3]).to.equal(undefined);
            expect(model.subObjects[1].accessType)
                .to.equal(AccessType.CONSTANT);
            expect(model.subObjects[2].accessType)
                .to.equal(AccessType.READ_ONLY);

            expect(() => new ObjectDictionary().addSdoServerParameter(
                0xA, 0x58A, 0x60A, { index: 0x1200 })).to.throw(RangeError);
        });
    });

    describe('PDO parameters', function () {
        it('should map a sub-index above 9', function () {
            const od = new ObjectDictionary();
            const entry = od.addEntry(0x2000, {
                parameterName: 'Entry',
                objectType: ObjectType.ARRAY,
                dataType: DataType.UNSIGNED8,
                pdoMapping: true,
                compactSubObj: 16,
            });

            od.addTransmitPdo({ cobId: 0x180, dataObjects: [entry.at(10)] });

            expect(od.getValue(0x1A00, 1)).to.equal(0x20000A08);
            expect(od.getTransmitPdos()[0].dataObjects[0])
                .to.equal(entry.at(10));
        });

        const directions = [
            ['Receive', 'newRpdo', 'removeRpdo', 'nrOfRXPDO', 0x1400],
            ['Transmit', 'newTpdo', 'removeTpdo', 'nrOfTXPDO', 0x1800],
        ];

        for (const [direction, addEvent, removeEvent, count, index]
            of directions) {
            it(`should manage the ${direction} PDOs`, function () {
                const od = new ObjectDictionary();
                const add = `add${direction}Pdo`;
                const get = `get${direction}Pdos`;
                const remove = `remove${direction}Pdo`;

                const obj2000 = od.addEntry(0x2000, {
                    parameterName: 'Word',
                    dataType: DataType.UNSIGNED16,
                });

                od.addEntry(0x2001, {
                    parameterName: 'Record',
                    objectType: ObjectType.RECORD,
                });

                const obj2001sub3 = od.addSubEntry(0x2001, 3, {
                    parameterName: 'Byte',
                    dataType: DataType.UNSIGNED8,
                });

                const events = [];
                od.on(addEvent, (pdo) => events.push(['add', pdo.cobId]));
                od.on(removeEvent, (pdo) => events.push(['remove', pdo.cobId]));

                od[add]({
                    cobId: 0x18A,
                    transmissionType: 1,
                    inhibitTime: 20,
                    dataObjects: [obj2000, obj2001sub3],
                });

                od[add]({ cobId: 0x18B, dataObjects: [obj2000] });

                expect(od[count]).to.equal(2);

                const [first, second] = od[get]();
                expect(first).to.include({
                    cobId: 0x18A,
                    transmissionType: 1,
                    inhibitTime: 20,
                    dataSize: 3,
                });

                expect(first.dataObjects).to.deep.equal([obj2000, obj2001sub3]);

                // The default is an event-driven PDO.
                expect(second).to.include({
                    cobId: 0x18B,
                    transmissionType: 254,
                    inhibitTime: 0,
                    dataSize: 2,
                });

                // Mapping parameter: index, sub-index and bit length.
                const mapping = od.getEntry(index + 0x200);
                expect(mapping[0].value).to.equal(2);
                expect(mapping[1].value).to.equal(0x20000010);
                expect(mapping[2].value).to.equal(0x20010308);

                expect(() => od[add]({ cobId: 0x18A, dataObjects: [obj2000] }))
                    .to.throw(EdsError);

                expect(od[remove](0x18A).cobId).to.equal(0x18A);
                expect(od[remove](0x18A)).to.equal(undefined);
                expect(od[get]().map((pdo) => pdo.cobId))
                    .to.deep.equal([0x18B]);
                expect(od[count]).to.equal(1);

                // Remove by a reference from the list.
                const [listed] = od[get]();
                expect(listed.index).to.equal(index + 1);
                expect(od[remove](listed).cobId).to.equal(0x18B);
                expect(od[remove](listed)).to.equal(undefined);
                expect(od[get]()).to.be.empty;

                expect(events).to.deep.equal([
                    ['add', 0x18A],
                    ['add', 0x18B],
                    ['remove', 0x18A],
                    ['remove', 0x18B],
                ]);
            });

            it(`should skip a ${direction} PDO that is not valid`, function () {
                const od = new ObjectDictionary();
                const add = `add${direction}Pdo`;
                const get = `get${direction}Pdos`;
                const remove = `remove${direction}Pdo`;

                const obj2000 = od.addEntry(0x2000, {
                    parameterName: 'Word',
                    dataType: DataType.UNSIGNED16,
                });

                const events = [];
                od.on(addEvent, (pdo) => events.push(['add', pdo.cobId]));
                od.on(removeEvent, (pdo) => events.push(['remove', pdo.cobId]));

                // Bit 31 of the COB-ID marks the PDO as not valid.
                od[add]({ cobId: 0x8000018A, dataObjects: [obj2000] });
                od[add]({ cobId: 0x18B, dataObjects: [obj2000] });

                expect(od[get]().map((pdo) => pdo.cobId))
                    .to.deep.equal([0x18B]);

                expect(od[remove](0x18B).cobId).to.equal(0x18B);
                expect(od[remove](0x18C)).to.equal(undefined);

                // Only the index can find a PDO that is not valid.
                expect(od[remove](0x18A)).to.equal(undefined);
                expect(od[remove](0x8000018A)).to.equal(undefined);
                expect(od[remove]({ index: index + 0x1000 }))
                    .to.equal(undefined);
                expect(od[remove]({ index }))
                    .to.deep.equal({ index, pdoNumber: 1 });
                expect(od.getEntry(index)).to.equal(undefined);
                expect(od.getEntry(index + 0x200)).to.equal(undefined);
                expect(od[remove]({ index })).to.equal(undefined);

                // The index also removes a PDO with no mapping parameter.
                od.addEntry(index, {
                    parameterName: 'Broken PDO',
                    objectType: ObjectType.RECORD,
                });
                expect(od[remove]({ index }))
                    .to.deep.equal({ index, pdoNumber: 1 });
                expect(od.getEntry(index)).to.equal(undefined);

                // A PDO that is not valid was never announced, so its
                // removal is not announced either.
                expect(events).to.deep.equal(
                    [['add', 0x18B], ['remove', 0x18B]]);
            });
        }

        for (const [direction, , , , index] of directions) {
            const add = `add${direction}Pdo`;
            const get = `get${direction}Pdos`;

            it(`should leave free mapping sub-indexes in a ${direction} PDO`,
                function () {
                    const od = new ObjectDictionary(new Eds());
                    od[add]({
                        cobId: 0x18A,
                        dataObjects: [od.getEntry(0x1001)],
                    }, { saveDefault: true });

                    // Sub-index 0 is the number of mapped objects.
                    const mapping = od.getEntry(index + 0x200);
                    expect(mapping.subNumber).to.equal(9);
                    expect(mapping[0].value).to.equal(1);
                    expect(mapping[2].value).to.equal(0);
                    expect(mapping[8].value).to.equal(0);

                    // A master maps a second object.
                    mapping[2].value = 0x10010008;
                    mapping[0].value = 2;
                    expect(od[get]()[0].dataObjects).to.have.lengthOf(2);

                    // The defaults come back after a reset.
                    od.reset();
                    expect(mapping[0].value).to.equal(1);
                    expect(mapping[2].value).to.equal(0);

                    // An EDS file keeps the free sub-indexes and the count.
                    const text = serializeEds(od.toModel());
                    const loaded = new ObjectDictionary(parseEds(text));
                    const loadedMapping = loaded.getEntry(index + 0x200);
                    expect(loadedMapping.subNumber).to.equal(9);
                    expect(loadedMapping[0].value).to.equal(1);
                    expect(loaded[get]()[0].dataObjects)
                        .to.deep.equal([loaded.getEntry(0x1001)]);
                });

            it(`should give a ${direction} PDO the mapping size`, function () {
                const od = new ObjectDictionary();
                const obj = od.getEntry(0x1001);

                od[add]({ cobId: 0x18A, dataObjects: [obj] },
                    { mappingSize: 2 });
                expect(od.getEntry(index + 0x200).subNumber).to.equal(3);

                const many = new Array(10).fill(obj);
                od[add]({ cobId: 0x18B, dataObjects: many });
                expect(od.getEntry(index + 0x201).subNumber).to.equal(11);

                for (const mappingSize of [0, 65, 1.5]) {
                    expect(() => od[add](
                        { cobId: 0x18C, dataObjects: [obj] },
                        { mappingSize })).to.throw(RangeError);
                }

                expect(() => od[add](
                    { cobId: 0x18C, dataObjects: [obj, obj] },
                    { mappingSize: 1 })).to.throw(RangeError);

                // Nothing was added for the PDOs that failed.
                expect(od.getEntry(index + 2)).to.equal(undefined);
            });

            it(`should add COB-ID SYNC for a synchronous ${direction} PDO`,
                function () {
                    const od = new ObjectDictionary();
                    const dataObjects = [od.getEntry(0x1001)];
                    expect(od.getEntry(0x1005)).to.equal(undefined);

                    od[add]({ cobId: 0x18A, dataObjects });
                    expect(od.getEntry(0x1005)).to.equal(undefined);

                    od[add]({
                        cobId: 0x18B,
                        transmissionType: 0,
                        dataObjects,
                    });
                    expect(od.getSyncCobId()).to.equal(0x80);
                    expect(od.getEntry(0x1005).defaultValue).to.equal(0x80);

                    // A COB-ID SYNC that is there does not change.
                    od.setSyncCobId(0x81);
                    od[add]({
                        cobId: 0x18C,
                        transmissionType: 240,
                        dataObjects,
                    });
                    expect(od.getSyncCobId()).to.equal(0x81);
                });
        }

        it('should give the RTR bit only to a transmit PDO', function () {
            const od = new ObjectDictionary();
            const dataObjects = [od.getEntry(0x1001)];
            od.addReceivePdo({ cobId: 0x18A, dataObjects });
            od.addTransmitPdo({ cobId: 0x18A, dataObjects });
            od.addTransmitPdo({ cobId: 0x4000018B, dataObjects });

            expect(od.getReceivePdos()[0]).to.not.have.property('rtrAllowed');
            expect(od.getTransmitPdos().map((pdo) => pdo.rtrAllowed))
                .to.deep.equal([true, false]);
            expect(od.getTransmitPdos()[1].cobId).to.equal(0x18B);
        });

        it('should give the bit position of each mapped object', function () {
            const od = new ObjectDictionary();
            const flag = od.addEntry(0x2000, {
                parameterName: 'Flag',
                dataType: DataType.BOOLEAN,
            });

            const long = od.addEntry(0x2001, {
                parameterName: 'Long',
                dataType: DataType.INTEGER32,
            });

            od.addTransmitPdo({ cobId: 0x18A, dataObjects: [flag, long] });
            od.getEntry(0x1A00)[1].value = 0x20000001;

            const pdo = od.getTransmitPdos()[0];
            expect(pdo.mapping.map((m) => [m.bitOffset, m.bitLength]))
                .to.deep.equal([[0, 1], [1, 32]]);
            expect(pdo.mapping.map((m) => [m.offset, m.size]))
                .to.deep.equal([[0, 1], [0, 4]]);
            expect(pdo.dataSize).to.equal(5);
        });

        it('should give the SYNC start value only to a transmit PDO', function () {
            const od = new ObjectDictionary();
            const args = { cobId: 0x18A, dataObjects: [od.getEntry(0x1001)] };
            od.addReceivePdo(args);
            od.addTransmitPdo(args);

            // Sub-index 5 is the event timer.
            expect(od.getSubEntry(0x1400, 5)).to.exist;
            expect(od.getSubEntry(0x1400, 6)).to.equal(undefined);
            expect(od.getSubEntry(0x1800, 6)).to.exist;
        });

        it('should keep the timing of a transmit PDO', function () {
            const od = new ObjectDictionary();
            od.addTransmitPdo({
                cobId: 0x18A,
                transmissionType: 0,
                eventTime: 100,
                syncStart: 3,
                dataObjects: [od.getEntry(0x1001)],
            });

            expect(od.getTransmitPdos()[0]).to.include({
                transmissionType: 0,
                eventTime: 100,
                syncStart: 3,
            });
        });
    });
});
