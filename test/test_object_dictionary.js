const chai = require('chai');
const chaiAsPromised = require('chai-as-promised');
const { Eds, parseEds, serializeEds } = require('canopen-eds');
const { serializeXdd } = require('canopen-xdd');
const {
    DataType,
    AccessType,
    ObjectType,
    EdsError,
    ObjectDictionary,
} = require('../index');
const fs = require('fs');
const os = require('os');
const path = require('path');

const expect = chai.expect;
chai.use(chaiAsPromised);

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
                .to.throw(EdsError, /^0x2000: /);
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
                .to.throw(EdsError, /^0x2000sub1: /);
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

    describe('Add entry', function () {
        it('should require parameterName', function () {
            const od = new ObjectDictionary();
            return expect(() => {
                od.addEntry(0x2000, {
                    dataType: DataType.UNSIGNED8,
                    accessType: AccessType.READ_WRITE,
                });
            }).to.throw(EdsError);
        });

        it('should not allow an unknown objectType', function () {
            const od = new ObjectDictionary();
            return expect(() => {
                od.addEntry(0x2000, {
                    parameterName: 'DataObject',
                    objectType: -1,
                    dataType: DataType.UNSIGNED8,
                    accessType: AccessType.READ_WRITE,
                });
            }).to.throw(EdsError);
        });

        describe('ObjectType is DEFTYPE or VAR', function () {
            it('should require dataType', function () {
                const od = new ObjectDictionary();
                return expect(() => {
                    od.addEntry(0x2000, {
                        parameterName: 'VAR',
                        objectType: ObjectType.VAR,
                        accessType: AccessType.READ_WRITE,
                    });
                }).to.throw(EdsError);
            });
            it('should not allow compactSubObj', function () {
                const od = new ObjectDictionary();
                return expect(() => {
                    od.addEntry(0x2000, {
                        parameterName: 'VAR',
                        objectType: ObjectType.VAR,
                        dataType: DataType.UNSIGNED8,
                        accessType: AccessType.READ_WRITE,
                        compactSubObj: true, // Not allowed
                    }).to.throw(EdsError);
                });
            });
            it('should emit on value update', function (done) {
                const od = new ObjectDictionary();
                const obj = od.addEntry(0x2000, {
                    parameterName: 'VAR',
                    objectType: ObjectType.VAR,
                    dataType: DataType.UNSIGNED8,
                    accessType: AccessType.READ_WRITE,
                });

                obj.addListener('update', () => {
                    done();
                });
                obj.value = 1;
            });
        });

        describe('ObjectType is DEFSTRUCT, ARRAY, or RECORD', function () {
            describe('compactSubObj is false', function () {
                it('should not allow dataType', function () {
                    const od = new ObjectDictionary();
                    return expect(() => {
                        od.addEntry(0x2000, {
                            parameterName: 'ARRAY',
                            objectType: ObjectType.ARRAY,
                            dataType: DataType.UNSIGNED8,
                        }).to.throw(EdsError);
                    });
                });
                it('should not allow defaultValue', function () {
                    const od = new ObjectDictionary();
                    return expect(() => {
                        od.addEntry(0x2000, {
                            parameterName: 'ARRAY',
                            objectType: ObjectType.ARRAY,
                            defaultValue: 0,
                        }).to.throw(EdsError);
                    });
                });
                it('should not allow pdoMapping', function () {
                    const od = new ObjectDictionary();
                    return expect(() => {
                        od.addEntry(0x2000, {
                            parameterName: 'ARRAY',
                            objectType: ObjectType.ARRAY,
                            pdoMapping: false,
                        }).to.throw(EdsError);
                    });
                });
                it('should not allow lowLimit', function () {
                    const od = new ObjectDictionary();
                    return expect(() => {
                        od.addEntry(0x2000, {
                            parameterName: 'ARRAY',
                            objectType: ObjectType.ARRAY,
                            lowLimit: null,
                        }).to.throw(EdsError);
                    });
                });
                it('should not allow highLimit', function () {
                    const od = new ObjectDictionary();
                    return expect(() => {
                        od.addEntry(0x2000, {
                            parameterName: 'ARRAY',
                            objectType: ObjectType.ARRAY,
                            highLimit: null,
                        }).to.throw(EdsError);
                    });
                });
            });
            describe('CompactSubObj is true', function () {
                it('should require dataType', function () {
                    const od = new ObjectDictionary();
                    return expect(() => {
                        od.addEntry(0x2000, {
                            parameterName: 'ARRAY',
                            objectType: ObjectType.ARRAY,
                            accessType: AccessType.READ_WRITE,
                            compactSubObj: true,
                        });
                    }).to.throw(EdsError);
                });
            });
        });

        describe('ObjectType is DOMAIN', function () {
            it('should not allow pdoMapping', function () {
                const od = new ObjectDictionary();
                return expect(() => {
                    od.addEntry(0x2000, {
                        parameterName: 'ARRAY',
                        objectType: ObjectType.ARRAY,
                        pdoMapping: false,
                    }).to.throw(EdsError);
                });
            });
            it('should not allow lowLimit', function () {
                const od = new ObjectDictionary();
                return expect(() => {
                    od.addEntry(0x2000, {
                        parameterName: 'DOMAIN',
                        objectType: ObjectType.DOMAIN,
                        lowLimit: null,
                    }).to.throw(EdsError);
                });
            });
            it('should not allow highLimit', function () {
                const od = new ObjectDictionary();
                return expect(() => {
                    od.addEntry(0x2000, {
                        parameterName: 'DOMAIN',
                        objectType: ObjectType.DOMAIN,
                        highLimit: null,
                    }).to.throw(EdsError);
                });
            });
            it('should not allow compactSubObj', function () {
                const od = new ObjectDictionary();
                return expect(() => {
                    od.addEntry(0x2000, {
                        parameterName: 'DOMAIN',
                        objectType: ObjectType.DOMAIN,
                        compactSubObj: false,
                    }).to.throw(EdsError);
                });
            });
        });
    });

    describe('Remove entry', function () {
        it('should remove an entry', function () {
            const od = new ObjectDictionary();
            od.addEntry(0x2000, {
                parameterName: 'Test entry',
                dataType: DataType.UNSIGNED8,
            });

            od.removeEntry(0x2000);
            return expect(od.getEntry(0x2000)).to.equal(undefined);
        });

        it('should remove exactly one entry from the name lookup', function () {
            const od = new ObjectDictionary();
            od.addEntry(0x2000, {
                parameterName: 'Test entry',
                objectType: ObjectType.VAR,
                dataType: DataType.UNSIGNED8,
                accessType: AccessType.READ_WRITE,
            });
            od.addEntry(0x2001, {
                parameterName: 'Test entry',
                objectType: ObjectType.VAR,
                dataType: DataType.UNSIGNED8,
                accessType: AccessType.READ_WRITE,
            });
            od.addEntry(0x2002, {
                parameterName: 'Test entry',
                objectType: ObjectType.VAR,
                dataType: DataType.UNSIGNED8,
                accessType: AccessType.READ_WRITE,
            });

            expect(od.findEntry('Test entry').length).to.equal(3);
            od.removeEntry(0x2000);

            const entries = od.findEntry('Test entry');
            return Promise.all([
                expect(entries.length).to.equal(2),
                expect(entries[0].index).to.equal(0x2001),
                expect(entries[1].index).to.equal(0x2002),
            ]);
        });

        it('should throw if an entry does not exist', function () {
            const od = new ObjectDictionary();
            expect(() => od.removeEntry(0x2003)).to.throw(EdsError);
        });
    });

    describe('Sub-entries', function () {
        it('should create sub-entry 0', function () {
            const od = new ObjectDictionary();
            const entry = od.addEntry(0x2000, {
                parameterName: 'Test entry',
                objectType: ObjectType.ARRAY,
            });

            expect(entry[0]).to.exist;
        });

        it('should add sub-entires', function () {
            const od = new ObjectDictionary();
            const entry = od.addEntry(0x2000, {
                parameterName: 'Test entry',
                objectType: ObjectType.ARRAY,
            });

            expect(entry.subNumber).to.equal(1);
            expect(entry[0].value).to.equal(0);

            od.addSubEntry(0x2000, 1, {
                parameterName: 'Sub-entry 1',
                objectType: ObjectType.VAR,
                dataType: DataType.UNSIGNED8,
                accessType: AccessType.READ_WRITE,
            });

            expect(entry.subNumber).to.equal(2);
            expect(entry[0].value).to.equal(1);

            od.addSubEntry(0x2000, 10, {
                parameterName: 'Sub-entry 10',
                objectType: ObjectType.VAR,
                dataType: DataType.UNSIGNED8,
                accessType: AccessType.READ_WRITE,
            });

            expect(entry.subNumber).to.equal(3);
            expect(entry[0].value).to.equal(10);
        });

        it('should remove sub-entries', function () {
            const od = new ObjectDictionary();
            const entry = od.addEntry(0x2000, {
                parameterName: 'Test entry',
                objectType: ObjectType.ARRAY,
            });

            od.addSubEntry(0x2000, 1, {
                parameterName: 'Sub-entry 1',
                objectType: ObjectType.VAR,
                dataType: DataType.UNSIGNED8,
                accessType: AccessType.READ_WRITE,
            });

            od.addSubEntry(0x2000, 10, {
                parameterName: 'Sub-entry 10',
                objectType: ObjectType.VAR,
                dataType: DataType.UNSIGNED8,
                accessType: AccessType.READ_WRITE,
            });

            od.removeSubEntry(0x2000, 10);
            expect(entry.subNumber).to.equal(2);
            expect(entry[0].value).to.equal(1);

            od.removeSubEntry(0x2000, 1);
            expect(entry.subNumber).to.equal(1);
            expect(entry[0].value).to.equal(0);
        });

        it('should not remove sub-entry 0', function () {
            const od = new ObjectDictionary();
            expect(() => od.removeSubEntry(0x2000, 0)).to.throw(EdsError);
        });
    });

    describe('Scaling', function () {
        it('should scale numeric values', function () {
            const od = new ObjectDictionary();
            const obj = od.addEntry(0x2000, {
                parameterName: 'VAR',
                objectType: ObjectType.VAR,
                dataType: DataType.UNSIGNED8,
                accessType: AccessType.READ_WRITE,
                defaultValue: 2,
            });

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
    });

    describe('Accessors', function() {
        it('should get 0x1002', function () {
            const od = new ObjectDictionary();
            od.setStatusRegister(100);
            expect(od.getStatusRegister()).to.equal(100);
        });

        it('should get 0x1001', function () {
            const od = new ObjectDictionary();

            od.setErrorRegister({ generic: true });
            expect(od.getErrorRegister()).to.equal(1);

            od.setErrorRegister({ current: true });
            expect(od.getErrorRegister()).to.equal(3);

            od.setErrorRegister({ voltage: true });
            expect(od.getErrorRegister()).to.equal(7);

            od.setErrorRegister({ temperature: true });
            expect(od.getErrorRegister()).to.equal(15);

            od.setErrorRegister({ generic: false, communication: true });
            expect(od.getErrorRegister()).to.equal(30);

            od.setErrorRegister({ current: false, device: true });
            expect(od.getErrorRegister()).to.equal(60);

            od.setErrorRegister({ voltage: false, manufacturer: true });
            expect(od.getErrorRegister()).to.equal(184);

            od.setErrorRegister({ temperature: false });
            expect(od.getErrorRegister()).to.equal(176);
        });

        it('should get 0x1003', function () {
            const od = new ObjectDictionary();
            od.setErrorHistoryLength(2);

            od.pushErrorHistory(0x1000);
            expect(od.getErrorHistory()[0].code).to.equal(0x1000);
            expect(od.getErrorHistory()[0].info).to.equal(0);

            od.pushErrorHistory(0x2000, 'CO');
            expect(od.getErrorHistory()[0].code).to.equal(0x2000);
            expect(od.getErrorHistory()[0].info).to.equal(0x4f43);

            expect(od.getErrorHistory()[1].code).to.equal(0x1000);
            expect(od.getErrorHistory()[1].info).to.equal(0);

            od.pushErrorHistory(0x3000, 7);
            expect(od.getErrorHistory()[0].code).to.equal(0x3000);
            expect(od.getErrorHistory()[0].info).to.equal(7);

            expect(od.getErrorHistory()[1].code).to.equal(0x2000);
            expect(od.getErrorHistory()[1].info).to.equal(0x4f43);
        });

        it('should get 0x1005', function () {
            const od = new ObjectDictionary();
            expect(od.getSyncCobId()).to.be.null;
            expect(od.getSyncGenerationEnable()).to.be.false;

            od.setSyncCobId(0x80);
            od.setSyncGenerationEnable(true);

            expect(od.getSyncCobId()).to.equal(0x80);
            expect(od.getSyncGenerationEnable()).to.be.true;
        });

        it('should get 0x1006', function () {
            const od = new ObjectDictionary();
            expect(od.getSyncCyclePeriod()).to.be.null;

            od.setSyncCyclePeriod(333);
            expect(od.getSyncCyclePeriod()).to.equal(333);
        });

        it('should get 0x1008', function () {
            const od = new ObjectDictionary();
            od.setDeviceName('node-canopen');
            expect(od.getDeviceName()).to.equal('node-canopen');
        });

        it('should get 0x1009', function () {
            const od = new ObjectDictionary();
            od.setHardwareVersion('A');
            expect(od.getHardwareVersion()).to.equal('A');
        });

        it('should get 0x1019', function () {
            const od = new ObjectDictionary();
            expect(od.getSyncOverflow()).to.be.null;

            od.setSyncOverflow(10);
            expect(od.getSyncOverflow()).to.equal(10);
        });

        it('should get 0x1012', function () {
            const od = new ObjectDictionary();
            expect(od.getTimeCobId()).to.be.null;
            expect(od.getTimeProducerEnable()).to.be.false;
            expect(od.getTimeConsumerEnable()).to.be.false;

            od.setTimeCobId(0x100);
            expect(od.getTimeCobId()).to.equal(0x100);

            od.setTimeProducerEnable(true);
            expect(od.getTimeProducerEnable()).to.be.true;
            expect(od.getTimeConsumerEnable()).to.be.false;
            od.setTimeProducerEnable(false);

            od.setTimeConsumerEnable(true);
            expect(od.getTimeProducerEnable()).to.be.false;
            expect(od.getTimeConsumerEnable()).to.be.true;
            od.setTimeConsumerEnable(false);

            expect(od.getTimeProducerEnable()).to.be.false;
            expect(od.getTimeConsumerEnable()).to.be.false;
        });

        it('should get 0x100A', function () {
            const od = new ObjectDictionary();
            od.setSoftwareVersion('1.0');
            expect(od.getSoftwareVersion()).to.equal('1.0');
        });

        it('should get 0x1014', function () {
            const od = new ObjectDictionary();
            expect(od.getEmcyCobId()).to.be.null;
            expect(od.getEmcyValid()).to.be.false;

            od.setEmcyCobId(0x8A);
            expect(od.getEmcyCobId()).to.equal(0x8A);
            expect(od.getEmcyValid()).to.be.true;
        });

        it('should get 0x1015', function () {
            const od = new ObjectDictionary();
            expect(od.getEmcyInhibitTime()).to.be.null;

            od.setEmcyInhibitTime(100);
            expect(od.getEmcyInhibitTime()).to.equal(100);
        });

        it('should get 0x1016', function () {
            const od = new ObjectDictionary();

            od.addHeartbeatConsumer(0xB, 100);

            const consumers = od.getHeartbeatConsumers();
            expect(consumers[0].deviceId).to.equal(0xB);
            expect(consumers[0].heartbeatTime).to.equal(100);

            od.removeHeartbeatConsumer(0xB);
            expect(od.getHeartbeatConsumers()).to.be.an('array').that.is.empty;
        });

        it('should get 0x1017', function () {
            const od = new ObjectDictionary();
            expect(od.getHeartbeatProducerTime()).to.be.null;

            od.setHeartbeatProducerTime(500);
            expect(od.getHeartbeatProducerTime()).to.equal(500);
        });

        it('should get 0x1018', function () {
            const od = new ObjectDictionary();
            od.setIdentity({
                vendorId: 1,
                productCode: 2,
                revisionNumber: 3,
                serialNumber: 4,
            });

            const identity = od.getIdentity();
            expect(identity.vendorId).to.equal(1);
            expect(identity.productCode).to.equal(2);
            expect(identity.revisionNumber).to.equal(3);
            expect(identity.serialNumber).to.equal(4);
        });

        it('should get 0x1028', function () {
            const od = new ObjectDictionary();

            od.addEmcyConsumer(0x3);
            expect(od.getEmcyConsumers()[0]).to.equal(0x3);

            od.removeEmcyConsumer(0x3);
            expect(od.getEmcyConsumers()).to.be.an('array').that.is.empty;
        });
    });
});