const {
    AccessType, DataType, ObjectType, SdoCode, SdoError,
} = require('../../index');
const {
    expect, createBus, createDevice, stopAll, collect, sleep,
} = require('../helpers');

const date = new Date('2024-02-29T12:34:56.789Z');

// Values for each data type. The size of the value selects an expedited
// (up to 4 bytes) or a segmented transfer.
const typedValues = [
    ['BOOLEAN', true],
    ['INTEGER8', -0x12],
    ['INTEGER16', -0x1234],
    ['INTEGER24', -0x123456],
    ['INTEGER32', -0x12345678],
    ['INTEGER40', -0x1234567890],
    ['INTEGER48', -0x1234567890AB],
    ['INTEGER56', -0x1234567890ABCDn],
    ['INTEGER64', -0x1234567890ABCDEFn],
    ['UNSIGNED8', 0x12],
    ['UNSIGNED16', 0x1234],
    ['UNSIGNED24', 0x123456],
    ['UNSIGNED32', 0x12345678],
    ['UNSIGNED40', 0x1234567890],
    ['UNSIGNED48', 0x1234567890AB],
    ['UNSIGNED56', 0x1234567890ABCDn],
    ['UNSIGNED64', 0x1234567890ABCDEFn],
    ['REAL32', 1.5],
    ['REAL64', Math.PI],
    ['VISIBLE_STRING', 'test'],
    ['VISIBLE_STRING', 'a string that needs more than one segment', 'long'],
    ['OCTET_STRING', Buffer.from([1, 2, 3, 4])],
    ['OCTET_STRING', Buffer.from([1, 2, 3, 4, 5, 6, 7, 8]), 'long'],
    ['UNICODE_STRING', 'α'],
    ['UNICODE_STRING', 'αβγδεζ', 'long'],
    ['TIME_OF_DAY', date],
    ['TIME_DIFFERENCE', 86401000],
];

/**
 * Make a buffer of test data.
 *
 * @param {number} size - size in bytes.
 * @returns {Buffer} test data.
 */
function pattern(size) {
    const data = Buffer.alloc(size);
    for (let i = 0; i < size; ++i)
        data[i] = (i * 7 + 1) & 0xff;

    return data;
}

describe('Sdo', function () {
    let client;
    let server;

    beforeEach(function () {
        [client, server] = createBus(0xA, 0xB);

        server.od.addSdoServerParameter(client.id, 0x58B, 0x60B);
        client.od.addSdoClientParameter(server.id, 0x60B, 0x58B);

        server.od.addEntry(0x2000, {
            parameterName: 'Domain',
            objectType: ObjectType.DOMAIN,
        }).raw = Buffer.from('domain');

        client.start();
        server.start();
    });

    afterEach(stopAll);

    describe('Data types', function () {
        for (const [type, value, note] of typedValues) {
            const title = note ? `${type} (${note})` : type;
            it(`should transfer ${title}`, async function () {
                server.od.addEntry(0x3000, {
                    parameterName: type,
                    dataType: DataType[type],
                });

                await client.sdo.download({
                    serverId: server.id,
                    index: 0x3000,
                    dataType: type,
                    data: value,
                });

                expect(server.getValue(0x3000)).to.deep.equal(value);

                const result = await client.sdo.upload({
                    serverId: server.id,
                    index: 0x3000,
                    dataType: DataType[type],
                });

                expect(result).to.deep.equal(value);
            });
        }

        it('should transfer raw data without a data type', async function () {
            const obj = server.od.addEntry(0x3000, {
                parameterName: 'Word',
                dataType: DataType.UNSIGNED16,
            });

            // Raw data comes from a Buffer or from a DataObject.
            await client.sdo.download({
                serverId: server.id,
                index: 0x3000,
                data: Buffer.from([0x34, 0x12]),
            });

            expect(server.getValue(0x3000)).to.equal(0x1234);

            await client.sdo.download({
                serverId: server.id,
                index: 0x2000,
                data: obj,
            });

            const result = await client.sdo.upload({
                serverId: server.id,
                index: 0x2000,
            });

            expect(result).to.deep.equal(Buffer.from([0x34, 0x12]));
        });

        it('should transfer sub-entries', async function () {
            server.od.addEntry(0x3000, {
                parameterName: 'Record',
                objectType: ObjectType.RECORD,
            });

            server.od.addSubEntry(0x3000, 1, {
                parameterName: 'Word',
                dataType: DataType.UNSIGNED16,
            });

            server.od.addSubEntry(0x3000, 2, {
                parameterName: 'Text',
                dataType: DataType.VISIBLE_STRING,
            });

            await client.sdo.download({
                serverId: server.id,
                index: 0x3000,
                subIndex: 1,
                dataType: DataType.UNSIGNED16,
                data: 0xBEEF,
            });

            await client.sdo.download({
                serverId: server.id,
                index: 0x3000,
                subIndex: 2,
                dataType: DataType.VISIBLE_STRING,
                data: 'sub-entry text',
            });

            expect(server.getValueArray(0x3000, 1)).to.equal(0xBEEF);
            expect(server.getValueArray(0x3000, 2)).to.equal('sub-entry text');

            // Sub-index 0 has the highest sub-index.
            const maxSubIndex = await client.sdo.upload({
                serverId: server.id,
                index: 0x3000,
                subIndex: 0,
                dataType: DataType.UNSIGNED8,
            });

            expect(maxSubIndex).to.equal(2);
        });
    });

    for (const blockTransfer of [false, true]) {
        const mode = blockTransfer ? 'Block' : 'Segmented';

        describe(`${mode} transfer`, function () {
            it('should transfer data of any size', async function () {
                // A small block size makes more than one block.
                client.sdo.setBlockSize(3);
                server.sdoServer.setBlockSize(3);

                for (const size of [1, 4, 5, 6, 7, 8, 14, 21, 22, 100]) {
                    const data = pattern(size);

                    await client.sdo.download({
                        serverId: server.id,
                        index: 0x2000,
                        data,
                        blockTransfer,
                    });

                    expect(server.getRaw(0x2000), `download ${size}`)
                        .to.deep.equal(data);

                    const result = await client.sdo.upload({
                        serverId: server.id,
                        index: 0x2000,
                        blockTransfer,
                    });

                    expect(result, `upload ${size}`).to.deep.equal(data);
                }
            });

            it('should transfer a large file', async function () {
                const data = pattern(65 * 1024);

                server.sdoServer.setBlockInterval(0);
                await client.sdo.download({
                    serverId: server.id,
                    index: 0x2000,
                    data,
                    blockTransfer,
                    blockInterval: 0,
                });

                const result = await client.sdo.upload({
                    serverId: server.id,
                    index: 0x2000,
                    blockTransfer,
                });

                expect(result.equals(data)).to.equal(true);
            });

            it('should abort a transfer that is not permitted', async function () {
                server.od.addEntry(0x3000, {
                    parameterName: 'Read only',
                    dataType: DataType.OCTET_STRING,
                    accessType: AccessType.READ_ONLY,
                });

                server.od.addEntry(0x3001, {
                    parameterName: 'Write only',
                    dataType: DataType.OCTET_STRING,
                    accessType: AccessType.WRITE_ONLY,
                });

                server.od.addEntry(0x3002, {
                    parameterName: 'Limited',
                    dataType: DataType.UNSIGNED48,
                    lowLimit: 10,
                    highLimit: 20,
                });

                server.od.addEntry(0x3003, {
                    parameterName: 'Record',
                    objectType: ObjectType.RECORD,
                });

                server.od.addEntry(0x3004, {
                    parameterName: 'Empty domain',
                    objectType: ObjectType.DOMAIN,
                });

                const download = (index, data, subIndex) => {
                    return client.sdo.download({
                        serverId: server.id,
                        index,
                        subIndex,
                        data,
                        dataType: DataType.UNSIGNED48,
                        blockTransfer,
                    });
                };

                const upload = (index, subIndex) => {
                    return client.sdo.upload({
                        serverId: server.id,
                        index,
                        subIndex,
                        blockTransfer,
                    });
                };

                const cases = [
                    [upload(0x4000), SdoCode.OBJECT_UNDEFINED],
                    [download(0x4000, 1), SdoCode.OBJECT_UNDEFINED],
                    [upload(0x3003, 5), SdoCode.BAD_SUB_INDEX],
                    [download(0x3003, 1, 5), SdoCode.BAD_SUB_INDEX],
                    [download(0x3000, 1), SdoCode.READ_ONLY],
                    [upload(0x3001), SdoCode.WRITE_ONLY],
                    [upload(0x3004), SdoCode.NO_DATA],
                    [download(0x3002, 9), SdoCode.VALUE_LOW],
                    [download(0x3002, 21), SdoCode.VALUE_HIGH],
                ];

                for (const [transfer, code] of cases) {
                    const error = await transfer.then(() => null, (e) => e);
                    expect(error).to.be.an.instanceof(SdoError);
                    expect(error.code.toString(16)).to.equal(code.toString(16));
                }

                // The server did not change, and still serves transfers.
                expect(server.getValue(0x3002)).to.equal(0);
                await download(0x3002, 15);
                expect(server.getValue(0x3002)).to.equal(15);
            });
        });
    }

    describe('Data length', function () {
        for (const blockTransfer of [false, true]) {
            const mode = blockTransfer ? 'block' : 'segmented';
            it(`should transfer data of length 0 (${mode})`, async function () {
                server.od.addEntry(0x3000, {
                    parameterName: 'String',
                    dataType: DataType.VISIBLE_STRING,
                    defaultValue: 'text',
                });

                const args = {
                    serverId: server.id,
                    index: 0x3000,
                    dataType: DataType.VISIBLE_STRING,
                    blockTransfer,
                };

                await client.sdo.download({ ...args, data: '' });
                expect(server.getRaw(0x3000)).to.have.lengthOf(0);
                expect(await client.sdo.upload(args)).to.equal('');
            });
        }

        it('should abort a download of the wrong length', async function () {
            server.od.addEntry(0x3000, {
                parameterName: 'Number',
                dataType: DataType.UNSIGNED16,
                defaultValue: 0x1234,
            });

            const download = (data, blockTransfer) => client.sdo.download({
                serverId: server.id,
                index: 0x3000,
                data: Buffer.alloc(data),
                blockTransfer,
            }).then(() => null, (e) => e);

            const cases = [
                [1, false, SdoCode.DATA_SHORT],
                [4, false, SdoCode.DATA_LONG],
                [8, false, SdoCode.DATA_LONG],
                [1, true, SdoCode.DATA_SHORT],
                [8, true, SdoCode.DATA_LONG],
            ];

            for (const [size, blockTransfer, code] of cases) {
                const error = await download(size, blockTransfer);
                expect(error).to.be.an.instanceof(SdoError);
                expect(error.code.toString(16)).to.equal(code.toString(16));
            }

            expect(server.getValue(0x3000)).to.equal(0x1234);
        });

        it('should use the size of the type if none is given', function () {
            server.od.addEntry(0x3000, {
                parameterName: 'Number',
                dataType: DataType.UNSIGNED16,
            });

            // Expedited download, size not indicated
            server.receive({
                id: 0x60B,
                data: Buffer.from('2200300034120000', 'hex'),
            });

            expect(server.getValue(0x3000)).to.equal(0x1234);
        });

        it('should abort a sub-index of a VAR', async function () {
            const args = { serverId: server.id, index: 0x2000, subIndex: 1 };

            for (const blockTransfer of [false, true]) {
                const error = await client.sdo
                    .upload({ ...args, blockTransfer })
                    .then(() => null, (e) => e);

                expect(error).to.be.an.instanceof(SdoError);
                expect(error.code).to.equal(SdoCode.BAD_SUB_INDEX);
            }
        });

        it('should end an upload with the last data segment', async function () {
            // 7 bytes fit in one segment.
            server.setRaw(0x2000, pattern(7));

            const messages = collect(server, 'message', 30);
            await client.sdo.upload({ serverId: server.id, index: 0x2000 });

            // Initiate response and one segment
            expect(await messages).to.have.lengthOf(2);
        });
    });

    describe('Pre-defined error field (0x1003)', function () {
        let args;

        beforeEach(function () {
            args = {
                serverId: server.id,
                index: 0x1003,
                dataType: DataType.UNSIGNED32,
            };

            server.od.setErrorHistoryLength(4);
            server.od.pushErrorHistory(0x1000);
            server.od.pushErrorHistory(0x2000, 7);
        });

        it('should give the number of errors at sub-index 0', async function () {
            expect(await client.sdo.upload({
                ...args, subIndex: 0, dataType: DataType.UNSIGNED8,
            })).to.equal(2);

            expect(await client.sdo.upload({ ...args, subIndex: 1 }))
                .to.equal(0x00072000);

            // There is no third error.
            const error = await client.sdo.upload({ ...args, subIndex: 3 })
                .then(() => null, (e) => e);

            expect(error).to.be.an.instanceof(SdoError);
            expect(error.code).to.equal(SdoCode.NO_DATA);
        });

        it('should clear the errors on a write of 0', async function () {
            const download = (subIndex, data) => client.sdo.download({
                ...args, subIndex, data, dataType: DataType.UNSIGNED8,
            }).then(() => null, (e) => e);

            // Only the value 0 is permitted.
            expect((await download(0, 1)).code).to.equal(SdoCode.BAD_VALUE);
            expect(server.od.getErrorHistory()).to.have.lengthOf(2);

            expect(await download(0, 0)).to.equal(null);
            expect(server.od.getErrorHistory()).to.deep.equal([]);
        });

        it('should not accept a write to an error', async function () {
            const error = await client.sdo.download({
                ...args, subIndex: 1, data: 0,
            }).then(() => null, (e) => e);

            expect(error.code).to.equal(SdoCode.READ_ONLY);
        });
    });

    describe('Block recovery', function () {
        let a;
        let b;
        let drop;

        beforeEach(function () {
            // A bus that can lose messages
            a = createDevice({ id: 0x30 });
            b = createDevice({ id: 0x31 });
            drop = () => false;

            for (const [from, to] of [[a, b], [b, a]]) {
                from.addListener('message', (m) => {
                    if (!drop(m))
                        setImmediate(() => to.receive(m));
                });
            }

            b.od.addSdoServerParameter(a.id, 0x5B1, 0x631);
            a.od.addSdoClientParameter(b.id, 0x631, 0x5B1);
            b.od.addEntry(0x2000, {
                parameterName: 'Domain',
                objectType: ObjectType.DOMAIN,
            }).raw = pattern(200);

            a.sdo.setBlockSize(5);
            b.sdoServer.setBlockSize(5);
            a.start();
            b.start();
        });

        /**
         * Lose one segment of a block.
         *
         * @param {number} id - CAN identifier of the segments.
         * @param {number} sequence - sequence number to lose.
         */
        function dropOnce(id, sequence) {
            let done = false;
            drop = (m) => {
                if (done || m.id !== id || m.data[0] !== sequence)
                    return false;

                done = true;
                return true;
            };
        }

        it('should send a lost download segment again', async function () {
            const data = pattern(150);

            dropOnce(0x631, 3);
            await a.sdo.download({
                serverId: b.id,
                index: 0x2000,
                data,
                blockTransfer: true,
                timeout: 200,
            });

            expect(b.getRaw(0x2000)).to.deep.equal(data);
        });

        it('should send a lost upload segment again', async function () {
            dropOnce(0x5B1, 3);
            const result = await a.sdo.upload({
                serverId: b.id,
                index: 0x2000,
                blockTransfer: true,
                timeout: 200,
            });

            expect(result).to.deep.equal(pattern(200));
        });

        it('should follow a change of the block size', async function () {
            const data = pattern(300);

            // The server gives a new block size in each response.
            b.addListener('message', () => {
                const size = (b.sdoServer.blockSize % 7) + 1;
                b.sdoServer.setBlockSize(size);
            });

            await a.sdo.download({
                serverId: b.id,
                index: 0x2000,
                data,
                blockTransfer: true,
                timeout: 200,
            });

            expect(b.getRaw(0x2000)).to.deep.equal(data);
            await sleep(1);
        });
    });

    describe('Simultaneous block transfers', function () {
        // Each transfer has its own data, and is long enough for more than
        // one block, so that the blocks of different transfers interleave.
        const blockData = (i) => pattern(50 + i).map((b) => b ^ (i + 1));

        it('should queue block transfers to one server', async function () {
            client.sdo.setBlockSize(3);
            server.sdoServer.setBlockSize(3);

            const transfers = [];
            for (let i = 0; i < 4; ++i) {
                server.od.addEntry(0x3000 + i, {
                    parameterName: `Upload ${i}`,
                    objectType: ObjectType.DOMAIN,
                }).raw = blockData(i);

                server.od.addEntry(0x3100 + i, {
                    parameterName: `Download ${i}`,
                    objectType: ObjectType.DOMAIN,
                });

                transfers.push(client.sdo.upload({
                    serverId: server.id,
                    index: 0x3000 + i,
                    blockTransfer: true,
                }));

                transfers.push(client.sdo.download({
                    serverId: server.id,
                    index: 0x3100 + i,
                    data: blockData(i + 4),
                    blockTransfer: true,
                }));
            }

            const results = await Promise.all(transfers);
            for (let i = 0; i < 4; ++i) {
                expect(results[2 * i]).to.deep.equal(blockData(i));
                expect(server.getRaw(0x3100 + i))
                    .to.deep.equal(blockData(i + 4));
            }
        });

        it('should run block transfers to many servers', async function () {
            const [master, ...servers] = createBus(0x1, 0x2, 0x3, 0x4);
            master.sdo.setBlockSize(3);

            for (const device of servers) {
                const cobIdRx = 0x600 + device.id;
                const cobIdTx = 0x580 + device.id;

                device.od.addSdoServerParameter(master.id, cobIdTx, cobIdRx);
                master.od.addSdoClientParameter(device.id, cobIdRx, cobIdTx);

                device.od.addEntry(0x3000, {
                    parameterName: 'Upload',
                    objectType: ObjectType.DOMAIN,
                }).raw = blockData(device.id);

                device.od.addEntry(0x3001, {
                    parameterName: 'Download',
                    objectType: ObjectType.DOMAIN,
                });

                device.sdoServer.setBlockSize(3);
                device.start();
            }

            master.start();

            const [uploads] = await Promise.all([
                Promise.all(servers.map((device) => master.sdo.upload({
                    serverId: device.id,
                    index: 0x3000,
                    blockTransfer: true,
                }))),
                Promise.all(servers.map((device) => master.sdo.download({
                    serverId: device.id,
                    index: 0x3001,
                    data: blockData(device.id + 0x10),
                    blockTransfer: true,
                }))),
            ]);

            for (const [i, device] of servers.entries()) {
                expect(uploads[i]).to.deep.equal(blockData(device.id));
                expect(device.getRaw(0x3001))
                    .to.deep.equal(blockData(device.id + 0x10));
            }
        });

        it('should serve block transfers to many clients', async function () {
            const [device, ...clients] = createBus(0x1, 0x2, 0x3, 0x4);
            device.sdoServer.setBlockSize(3);

            for (const master of clients) {
                const cobIdRx = 0x640 + master.id;
                const cobIdTx = 0x5C0 + master.id;

                device.od.addSdoServerParameter(master.id, cobIdTx, cobIdRx);
                master.od.addSdoClientParameter(device.id, cobIdRx, cobIdTx);

                device.od.addEntry(0x3000 + master.id, {
                    parameterName: `Upload ${master.id}`,
                    objectType: ObjectType.DOMAIN,
                }).raw = blockData(master.id);

                device.od.addEntry(0x3100 + master.id, {
                    parameterName: `Download ${master.id}`,
                    objectType: ObjectType.DOMAIN,
                });

                master.sdo.setBlockSize(3);
                master.start();
            }

            device.start();

            const [uploads] = await Promise.all([
                Promise.all(clients.map((master) => master.sdo.upload({
                    serverId: device.id,
                    index: 0x3000 + master.id,
                    blockTransfer: true,
                }))),
                Promise.all(clients.map((master) => master.sdo.download({
                    serverId: device.id,
                    index: 0x3100 + master.id,
                    data: blockData(master.id + 0x10),
                    blockTransfer: true,
                }))),
            ]);

            for (const [i, master] of clients.entries()) {
                expect(uploads[i]).to.deep.equal(blockData(master.id));
                expect(device.getRaw(0x3100 + master.id))
                    .to.deep.equal(blockData(master.id + 0x10));
            }
        });
    });

    describe('Client', function () {
        it('should run the transfers of a server one at a time', async function () {
            const transfers = [];
            for (let i = 0; i < 5; ++i) {
                server.od.addEntry(0x3000 + i, {
                    parameterName: `Entry ${i}`,
                    dataType: DataType.VISIBLE_STRING,
                    defaultValue: `value of entry ${i}`,
                });

                transfers.push(client.sdo.upload({
                    serverId: server.id,
                    index: 0x3000 + i,
                    dataType: DataType.VISIBLE_STRING,
                }));
            }

            expect(await Promise.all(transfers)).to.deep.equal([
                'value of entry 0',
                'value of entry 1',
                'value of entry 2',
                'value of entry 3',
                'value of entry 4',
            ]);
        });

        it('should use more than one server at the same time', async function () {
            const [master, ...servers] = createBus(0x1, 0x2, 0x3);
            for (const device of servers) {
                const cobIdRx = 0x600 + device.id;
                const cobIdTx = 0x580 + device.id;

                device.od.addSdoServerParameter(master.id, cobIdTx, cobIdRx);
                master.od.addSdoClientParameter(device.id, cobIdRx, cobIdTx);

                device.od.addEntry(0x3000, {
                    parameterName: 'Name',
                    dataType: DataType.VISIBLE_STRING,
                    defaultValue: `the name of device ${device.id}`,
                });

                device.start();
            }

            master.start();

            const results = await Promise.all(servers.map((device) => {
                return master.sdo.upload({
                    serverId: device.id,
                    index: 0x3000,
                    dataType: DataType.VISIBLE_STRING,
                });
            }));

            expect(results).to.deep.equal([
                'the name of device 2',
                'the name of device 3',
            ]);
        });

        it('should time out if the server does not answer', async function () {
            server.nmt.stopNode();

            const error = await client.sdo.upload({
                serverId: server.id,
                index: 0x2000,
                timeout: 20,
            }).then(() => null, (e) => e);

            expect(error).to.be.an.instanceof(SdoError);
            expect(error.code).to.equal(SdoCode.TIMEOUT);
            expect(error.message).to.match(/timed out.*0x2000/);

            // The server answers again after it leaves the STOPPED state.
            server.nmt.enterPreOperational();
            await client.sdo.upload({ serverId: server.id, index: 0x2000 });
        });

        it('should accept an upload without a size', async function () {
            // A server that is not on the bus
            client.od.addSdoClientParameter(0x20, 0x620, 0x5A0);

            const upload = client.sdo.upload({ serverId: 0x20, index: 0x2000 });
            const send = (hex) => client.receive({
                id: 0x5A0,
                data: Buffer.from(hex, 'hex'),
            });

            // Segmented upload: initiate, then one segment of 3 bytes
            send('4000200000000000');
            send('0901020300000000');
            expect(await upload).to.deep.equal(Buffer.from([1, 2, 3]));

            // Block upload: initiate, one segment of 3 bytes, then end
            const block = client.sdo.upload({
                serverId: 0x20,
                index: 0x2000,
                blockTransfer: true,
            });

            send('c000200000000000');
            send('8101020300000000');
            send('d100000000000000');
            expect(await block).to.deep.equal(Buffer.from([1, 2, 3]));
        });

        it('should not answer an abort from the server', async function () {
            const messages = collect(client, 'message', 30);
            await expect(client.sdo.upload({
                serverId: server.id,
                index: 0x4000,
            })).to.be.rejectedWith(SdoError);

            // Only the upload request
            expect(await messages).to.have.lengthOf(1);
        });

        it('should not use an SDO that is not valid', async function () {
            client.od.addSdoClientParameter(0x20, 0x80000620, 0x5A0);

            await expect(client.sdo.upload({ serverId: 0x20, index: 0x2000 }))
                .to.be.rejectedWith(ReferenceError);
        });

        it('should reject a transfer that it cannot start', async function () {
            const args = {
                serverId: server.id,
                index: 0x2000,
                data: 1,
                dataType: DataType.UNSIGNED8,
            };

            // The server is not in the object dictionary.
            await expect(client.sdo.upload({ ...args, serverId: 0x7F }))
                .to.be.rejectedWith(ReferenceError);
            await expect(client.sdo.download({ ...args, serverId: 0x7F }))
                .to.be.rejectedWith(ReferenceError);

            // An argument is missing.
            await expect(client.sdo.upload({ ...args, index: undefined }))
                .to.be.rejectedWith(ReferenceError);
            await expect(client.sdo.download({ ...args, index: undefined }))
                .to.be.rejectedWith(ReferenceError);
            await expect(client.sdo.download({ ...args, dataType: undefined }))
                .to.be.rejectedWith(ReferenceError);
        });

        it('should follow object dictionary changes while it runs', async function () {
            client.od.removeSdoClientParameter(server.id);
            const args = { serverId: server.id, index: 0x2000 };

            await expect(client.sdo.upload(args))
                .to.be.rejectedWith(ReferenceError);

            client.od.addSdoClientParameter(server.id, 0x60B, 0x58B);
            await client.sdo.upload(args);
        });

        it('should read only one byte of the block size', async function () {
            server.setRaw(0x2000, pattern(100));

            // Block upload with a block size of 4 and a protocol switch
            // threshold of 21.
            const messages = collect(server, 'message', 30);
            const send = (hex) => server.receive({
                id: 0x60B,
                data: Buffer.from(hex, 'hex'),
            });

            send('a400200004150000');
            send('a300000000000000');

            // Initiate response, then a block of 4 segments
            const sent = await messages;
            expect(sent).to.have.lengthOf(5);
            expect(sent[4].data[0]).to.equal(4);

            // A block size of 0 is not valid.
            const abort = collect(server, 'message', 10);
            send('a400200000000000');
            expect((await abort)[0].data.readUInt32LE(4))
                .to.equal(SdoCode.BAD_BLOCK_SIZE);
        });

        it('should limit the block size to [1-127]', function () {
            for (const module of [client.sdo, server.sdoServer]) {
                expect(() => module.setBlockSize(0)).to.throw(RangeError);
                expect(() => module.setBlockSize(128)).to.throw(RangeError);

                module.setBlockSize(64);
                expect(module.blockSize).to.equal(64);
            }
        });
    });
});
