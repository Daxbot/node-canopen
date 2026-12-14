const {
    AccessType, DataType, NmtCommand, NmtState, ObjectType, SdoCode, SdoError,
} = require('../../index');
const {
    expect, createBus, createDevice, stopAll, waitFor, waitForCount,
    heartbeats, settle, record,
} = require('../helpers');

// The size of the value selects an expedited (up to 4 bytes) or a segmented
// transfer. The type conversion has its own tests.
const typedValues = [
    ['UNSIGNED8', 0x12],
    ['INTEGER32', -0x12345678],
    ['INTEGER64', -0x1234567890ABCDEFn],
    ['VISIBLE_STRING', 'a string that needs more than one segment'],
];

/**
 * Start an SDO upload. The time-out is long, so that a busy machine does
 * not abort a transfer that is not a test of the time-out.
 *
 * @param {object} device - device of the SDO client.
 * @param {object} args - arguments of SdoClient#upload.
 * @returns {Promise<*>} the value.
 */
function sdoUpload(device, args) {
    return device.sdoClient.upload({ timeout: 1000, ...args });
}

/**
 * Start an SDO download with a long time-out.
 *
 * @param {object} device - device of the SDO client.
 * @param {object} args - arguments of SdoClient#download.
 * @returns {Promise} resolves when the transfer ends.
 */
function sdoDownload(device, args) {
    return device.sdoClient.download({ timeout: 1000, ...args });
}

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

const notMappedError = { code: 'ERR_SDO_NOT_MAPPED' };

describe('Sdo', function () {
    let client;
    let server;

    beforeEach(function () {
        [client, server] = createBus(0xA, 0xB);

        server.od.addSdoServerParameter(client.nodeId, 0x58B, 0x60B);
        client.od.addSdoClientParameter(server.nodeId, 0x60B, 0x58B);

        server.od.addEntry(0x2000, {
            parameterName: 'Domain',
            objectType: ObjectType.DOMAIN,
        }).raw = Buffer.from('domain');

        client.start();
        server.start();
    });

    afterEach(stopAll);

    describe('Data types', function () {
        for (const [type, value] of typedValues) {
            it(`should transfer ${type}`, async function () {
                server.od.addEntry(0x3000, {
                    parameterName: type,
                    dataType: DataType[type],
                });

                await sdoDownload(client, {
                    nodeId: server.nodeId,
                    index: 0x3000,
                    dataType: type,
                    data: value,
                });

                expect(server.getValue(0x3000)).to.deep.equal(value);

                const result = await sdoUpload(client, {
                    nodeId: server.nodeId,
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
            await sdoDownload(client, {
                nodeId: server.nodeId,
                index: 0x3000,
                data: Buffer.from([0x34, 0x12]),
            });

            expect(server.getValue(0x3000)).to.equal(0x1234);

            await sdoDownload(client, {
                nodeId: server.nodeId,
                index: 0x2000,
                data: obj,
            });

            const result = await sdoUpload(client, {
                nodeId: server.nodeId,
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

            await sdoDownload(client, {
                nodeId: server.nodeId,
                index: 0x3000,
                subIndex: 1,
                dataType: DataType.UNSIGNED16,
                data: 0xBEEF,
            });

            await sdoDownload(client, {
                nodeId: server.nodeId,
                index: 0x3000,
                subIndex: 2,
                dataType: DataType.VISIBLE_STRING,
                data: 'sub-entry text',
            });

            expect(server.getValue(0x3000, 1)).to.equal(0xBEEF);
            expect(server.getValue(0x3000, 2)).to.equal('sub-entry text');

            // Sub-index 0 has the highest sub-index.
            const maxSubIndex = await sdoUpload(client, {
                nodeId: server.nodeId,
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
                client.sdoClient.setBlockSize(3);
                server.sdoServer.setBlockSize(3);

                for (const size of [1, 4, 5, 6, 7, 8, 14, 21, 22, 100]) {
                    const data = pattern(size);

                    await sdoDownload(client, {
                        nodeId: server.nodeId,
                        index: 0x2000,
                        data,
                        blockTransfer,
                    });

                    expect(server.getRaw(0x2000), `download ${size}`)
                        .to.deep.equal(data);

                    const result = await sdoUpload(client, {
                        nodeId: server.nodeId,
                        index: 0x2000,
                        blockTransfer,
                    });

                    expect(result, `upload ${size}`).to.deep.equal(data);
                }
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
                    return sdoDownload(client, {
                        nodeId: server.nodeId,
                        index,
                        subIndex,
                        data,
                        dataType: DataType.UNSIGNED48,
                        blockTransfer,
                    });
                };

                const upload = (index, subIndex) => {
                    return sdoUpload(client, {
                        nodeId: server.nodeId,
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
                    [download(0x3002, 9), SdoCode.VALUE_LOW],
                    [download(0x3002, 21), SdoCode.VALUE_HIGH],
                ];

                for (const [transfer, code] of cases) {
                    const error = await transfer.then(() => null, (e) => e);
                    expect(error).to.be.an.instanceof(SdoError);
                    expect(error.code.toString(16)).to.equal(code.toString(16));
                }

                // A DOMAIN that was never written gives 0 bytes, the same
                // as a DOMAIN after a write of 0 bytes.
                expect(await upload(0x3004)).to.deep.equal(Buffer.alloc(0));
                await sdoDownload(client, {
                    nodeId: server.nodeId,
                    index: 0x3004,
                    data: Buffer.alloc(0),
                    blockTransfer,
                });
                expect(await upload(0x3004)).to.deep.equal(Buffer.alloc(0));

                // The server did not change, and still serves transfers.
                expect(server.getValue(0x3002)).to.equal(0);
                await download(0x3002, 15);
                expect(server.getValue(0x3002)).to.equal(15);
            });
        });
    }

    describe('Data length', function () {
        it('should transfer more than 65535 bytes in blocks', async function () {
            // About 19000 messages, which takes time on a busy machine.
            this.timeout(10000);

            const data = pattern(65 * 1024);

            server.sdoServer.setBlockInterval(0);
            await sdoDownload(client, {
                nodeId: server.nodeId,
                index: 0x2000,
                data,
                blockTransfer: true,
                blockInterval: 0,
            });

            const result = await sdoUpload(client, {
                nodeId: server.nodeId,
                index: 0x2000,
                blockTransfer: true,
            });

            expect(result.equals(data)).to.equal(true);
        });

        for (const blockTransfer of [false, true]) {
            const mode = blockTransfer ? 'block' : 'segmented';
            it(`should transfer data of length 0 (${mode})`, async function () {
                server.od.addEntry(0x3000, {
                    parameterName: 'String',
                    dataType: DataType.VISIBLE_STRING,
                    defaultValue: 'text',
                });

                const args = {
                    nodeId: server.nodeId,
                    index: 0x3000,
                    dataType: DataType.VISIBLE_STRING,
                    blockTransfer,
                };

                await sdoDownload(client, { ...args, data: '' });
                expect(server.getRaw(0x3000)).to.have.lengthOf(0);
                expect(await sdoUpload(client, args)).to.equal('');
            });
        }

        it('should abort a download of the wrong length', async function () {
            server.od.addEntry(0x3000, {
                parameterName: 'Number',
                dataType: DataType.UNSIGNED16,
                defaultValue: 0x1234,
            });

            const download = (data, blockTransfer) => sdoDownload(client, {
                nodeId: server.nodeId,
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
            const args = { nodeId: server.nodeId, index: 0x2000, subIndex: 1 };

            for (const blockTransfer of [false, true]) {
                const error = await client.sdoClient
                    .upload({ ...args, blockTransfer })
                    .then(() => null, (e) => e);

                expect(error).to.be.an.instanceof(SdoError);
                expect(error.code).to.equal(SdoCode.BAD_SUB_INDEX);
            }
        });

        it('should end an upload with the last data segment', async function () {
            // 7 bytes fit in one segment.
            server.setRaw(0x2000, 0, pattern(7));

            const messages = record(server, 'message');
            await sdoUpload(client, { nodeId: server.nodeId, index: 0x2000 });
            await settle();

            // Initiate response and one segment
            expect(messages).to.have.lengthOf(2);
        });
    });

    describe('Pre-defined error field (0x1003)', function () {
        let args;

        beforeEach(function () {
            args = {
                nodeId: server.nodeId,
                index: 0x1003,
                dataType: DataType.UNSIGNED32,
            };

            server.od.setErrorHistoryLength(4);
            server.od.pushErrorHistory(0x1000);
            server.od.pushErrorHistory(0x2000, 7);
        });

        it('should give the number of errors at sub-index 0', async function () {
            expect(await sdoUpload(client, {
                ...args, subIndex: 0, dataType: DataType.UNSIGNED8,
            })).to.equal(2);

            expect(await sdoUpload(client, { ...args, subIndex: 1 }))
                .to.equal(0x00072000);

            // There is no third error.
            const error = await sdoUpload(client, { ...args, subIndex: 3 })
                .then(() => null, (e) => e);

            expect(error).to.be.an.instanceof(SdoError);
            expect(error.code).to.equal(SdoCode.NO_DATA);
        });

        it('should clear the errors on a write of 0', async function () {
            const download = (subIndex, data) => sdoDownload(client, {
                ...args, subIndex, data, dataType: DataType.UNSIGNED8,
            }).then(() => null, (e) => e);

            // Only the value 0 is permitted.
            expect((await download(0, 1)).code).to.equal(SdoCode.BAD_VALUE);
            expect(server.od.getErrorHistory()).to.have.lengthOf(2);

            expect(await download(0, 0)).to.equal(null);
            expect(server.od.getErrorHistory()).to.deep.equal([]);
        });

        it('should not accept a write to an error', async function () {
            const error = await sdoDownload(client, {
                ...args, subIndex: 1, data: 0,
            }).then(() => null, (e) => e);

            expect(error.code).to.equal(SdoCode.READ_ONLY);
        });
    });

    describe('Store and restore (0x1010, 0x1011)', function () {
        beforeEach(function () {
            const commands = [
                [0x1010, 'Store parameters'],
                [0x1011, 'Restore default parameters'],
            ];

            for (const [index, parameterName] of commands) {
                server.od.addEntry(index, {
                    parameterName,
                    objectType: ObjectType.ARRAY,
                });

                server.od.addSubEntry(index, 1, {
                    parameterName: 'All parameters',
                    dataType: DataType.UNSIGNED32,
                    accessType: AccessType.READ_WRITE,
                    defaultValue: 1,
                });
            }

            server.od.addEntry(0x2001, {
                parameterName: 'Parameter',
                dataType: DataType.UNSIGNED8,
                accessType: AccessType.READ_WRITE,
                defaultValue: 1,
            });
        });

        /**
         * Download a signature to sub-index 1 of a command object.
         *
         * @param {number} index - 0x1010 or 0x1011.
         * @param {string} signature - the four characters to write.
         * @returns {Promise<Error | null>} the error, or null if there is
         * none.
         */
        function command(index, signature) {
            return sdoDownload(client, {
                nodeId: server.nodeId,
                index,
                subIndex: 1,
                data: Buffer.from(signature),
            }).then(() => null, (e) => e);
        }

        /**
         * Do the NMT service reset node on the server.
         *
         * @returns {Promise} resolves when the server runs again.
         */
        function resetNode() {
            const running = waitFor(server.nmt, 'changeState',
                (state) => state === NmtState.PRE_OPERATIONAL);

            server.nmt.sendInternalCommand(NmtCommand.RESET_NODE);
            return running;
        }

        it('should store only on the signature', async function () {
            const stored = record(server.sdoServer, 'storeParameters');

            expect(await command(0x1010, 'save')).to.equal(null);
            expect(stored.map((e) => e.subIndex)).to.deep.equal([1]);

            const error = await command(0x1010, 'evas');
            expect(error).to.be.an.instanceof(SdoError);
            expect(error.code).to.equal(SdoCode.DATA_TRANSFER);
            expect(stored).to.have.lengthOf(1);
        });

        it('should reject a store without a listener', async function () {
            const error = await command(0x1010, 'save');
            expect(error).to.be.an.instanceof(SdoError);
            expect(error.code).to.equal(SdoCode.READ_ONLY);
        });

        it('should report a store that failed', async function () {
            server.sdoServer.addListener('storeParameters', () => {
                throw new Error('disk full');
            });

            const error = await command(0x1010, 'save');
            expect(error).to.be.an.instanceof(SdoError);
            expect(error.code).to.equal(SdoCode.HARDWARE_ERROR);
        });

        it('should use the stored values after a reset', async function () {
            server.sdoServer.addListener('storeParameters', () => {});
            server.sdoServer.addListener('restoreDefaultParameters', () => {});

            server.setValue(0x2001, 0, 5);
            expect(await command(0x1010, 'save')).to.equal(null);
            server.setValue(0x2001, 0, 6);
            await resetNode();
            expect(server.getValue(0x2001)).to.equal(5);

            // The default values become valid at the reset.
            expect(await command(0x1011, 'load')).to.equal(null);
            expect(server.getValue(0x2001)).to.equal(5);
            await resetNode();
            expect(server.getValue(0x2001)).to.equal(1);
        });
    });

    describe('Block recovery', function () {
        let a;
        let b;
        let drop;

        beforeEach(function () {
            // A bus that can lose messages
            a = createDevice({ nodeId: 0x30 });
            b = createDevice({ nodeId: 0x31 });
            drop = () => false;

            for (const [from, to] of [[a, b], [b, a]]) {
                from.addListener('message', (m) => {
                    if (!drop(m))
                        setImmediate(() => to.receive(m));
                });
            }

            b.od.addSdoServerParameter(a.nodeId, 0x5B1, 0x631);
            a.od.addSdoClientParameter(b.nodeId, 0x631, 0x5B1);
            b.od.addEntry(0x2000, {
                parameterName: 'Domain',
                objectType: ObjectType.DOMAIN,
            }).raw = pattern(200);

            a.sdoClient.setBlockSize(5);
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
            await sdoDownload(a, {
                nodeId: b.nodeId,
                index: 0x2000,
                data,
                blockTransfer: true,
                timeout: 200,
            });

            expect(b.getRaw(0x2000)).to.deep.equal(data);
        });

        it('should send a lost upload segment again', async function () {
            dropOnce(0x5B1, 3);
            const result = await sdoUpload(a, {
                nodeId: b.nodeId,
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

            await sdoDownload(a, {
                nodeId: b.nodeId,
                index: 0x2000,
                data,
                blockTransfer: true,
                timeout: 200,
            });

            expect(b.getRaw(0x2000)).to.deep.equal(data);
        });
    });

    describe('Simultaneous block transfers', function () {
        // Each transfer has its own data, and is long enough for more than
        // one block, so that the blocks of different transfers interleave.
        const blockData = (i) => pattern(50 + i).map((b) => b ^ (i + 1));

        it('should queue block transfers to one server', async function () {
            client.sdoClient.setBlockSize(3);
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

                transfers.push(sdoUpload(client, {
                    nodeId: server.nodeId,
                    index: 0x3000 + i,
                    blockTransfer: true,
                }));

                transfers.push(sdoDownload(client, {
                    nodeId: server.nodeId,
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
            master.sdoClient.setBlockSize(3);

            for (const device of servers) {
                const cobIdRx = 0x600 + device.nodeId;
                const cobIdTx = 0x580 + device.nodeId;

                device.od.addSdoServerParameter(
                    master.nodeId, cobIdTx, cobIdRx);
                master.od.addSdoClientParameter(
                    device.nodeId, cobIdRx, cobIdTx);

                device.od.addEntry(0x3000, {
                    parameterName: 'Upload',
                    objectType: ObjectType.DOMAIN,
                }).raw = blockData(device.nodeId);

                device.od.addEntry(0x3001, {
                    parameterName: 'Download',
                    objectType: ObjectType.DOMAIN,
                });

                device.sdoServer.setBlockSize(3);
                device.start();
            }

            master.start();

            const [uploads] = await Promise.all([
                Promise.all(servers.map((device) => sdoUpload(master, {
                    nodeId: device.nodeId,
                    index: 0x3000,
                    blockTransfer: true,
                }))),
                Promise.all(servers.map((device) => sdoDownload(master, {
                    nodeId: device.nodeId,
                    index: 0x3001,
                    data: blockData(device.nodeId + 0x10),
                    blockTransfer: true,
                }))),
            ]);

            for (const [i, device] of servers.entries()) {
                expect(uploads[i]).to.deep.equal(blockData(device.nodeId));
                expect(device.getRaw(0x3001))
                    .to.deep.equal(blockData(device.nodeId + 0x10));
            }
        });

        it('should serve block transfers to many clients', async function () {
            const [device, ...clients] = createBus(0x1, 0x2, 0x3, 0x4);
            device.sdoServer.setBlockSize(3);

            for (const master of clients) {
                const cobIdRx = 0x640 + master.nodeId;
                const cobIdTx = 0x5C0 + master.nodeId;

                device.od.addSdoServerParameter(
                    master.nodeId, cobIdTx, cobIdRx);
                master.od.addSdoClientParameter(
                    device.nodeId, cobIdRx, cobIdTx);

                device.od.addEntry(0x3000 + master.nodeId, {
                    parameterName: `Upload ${master.nodeId}`,
                    objectType: ObjectType.DOMAIN,
                }).raw = blockData(master.nodeId);

                device.od.addEntry(0x3100 + master.nodeId, {
                    parameterName: `Download ${master.nodeId}`,
                    objectType: ObjectType.DOMAIN,
                });

                master.sdoClient.setBlockSize(3);
                master.start();
            }

            device.start();

            const [uploads] = await Promise.all([
                Promise.all(clients.map((master) => sdoUpload(master, {
                    nodeId: device.nodeId,
                    index: 0x3000 + master.nodeId,
                    blockTransfer: true,
                }))),
                Promise.all(clients.map((master) => sdoDownload(master, {
                    nodeId: device.nodeId,
                    index: 0x3100 + master.nodeId,
                    data: blockData(master.nodeId + 0x10),
                    blockTransfer: true,
                }))),
            ]);

            for (const [i, master] of clients.entries()) {
                expect(uploads[i]).to.deep.equal(blockData(master.nodeId));
                expect(device.getRaw(0x3100 + master.nodeId))
                    .to.deep.equal(blockData(master.nodeId + 0x10));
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

                transfers.push(sdoUpload(client, {
                    nodeId: server.nodeId,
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
                const cobIdRx = 0x600 + device.nodeId;
                const cobIdTx = 0x580 + device.nodeId;

                device.od.addSdoServerParameter(
                    master.nodeId, cobIdTx, cobIdRx);
                master.od.addSdoClientParameter(
                    device.nodeId, cobIdRx, cobIdTx);

                device.od.addEntry(0x3000, {
                    parameterName: 'Name',
                    dataType: DataType.VISIBLE_STRING,
                    defaultValue: `the name of device ${device.nodeId}`,
                });

                device.start();
            }

            master.start();

            const results = await Promise.all(servers.map((device) => {
                return sdoUpload(master, {
                    nodeId: device.nodeId,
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
            server.nmt.sendInternalCommand(NmtCommand.ENTER_STOPPED);

            const error = await sdoUpload(client, {
                nodeId: server.nodeId,
                index: 0x2000,
                timeout: 20,
            }).then(() => null, (e) => e);

            expect(error).to.be.an.instanceof(SdoError);
            expect(error.code).to.equal(SdoCode.TIMEOUT);

            // The server answers again after it leaves the STOPPED state.
            server.nmt.sendInternalCommand(NmtCommand.ENTER_PRE_OPERATIONAL);
            await sdoUpload(client, { nodeId: server.nodeId, index: 0x2000 });
        });

        it('should accept an upload without a size', async function () {
            // A server that is not on the bus
            client.od.addSdoClientParameter(0x20, 0x620, 0x5A0);

            const upload = sdoUpload(client, { nodeId: 0x20, index: 0x2000 });
            const send = (hex) => client.receive({
                id: 0x5A0,
                data: Buffer.from(hex, 'hex'),
            });

            // Segmented upload: initiate, then one segment of 3 bytes
            send('4000200000000000');
            send('0901020300000000');
            expect(await upload).to.deep.equal(Buffer.from([1, 2, 3]));

            // Block upload: initiate, one segment of 3 bytes, then end
            const block = sdoUpload(client, {
                nodeId: 0x20,
                index: 0x2000,
                blockTransfer: true,
            });

            send('c000200000000000');
            send('8101020300000000');
            send('d100000000000000');
            expect(await block).to.deep.equal(Buffer.from([1, 2, 3]));
        });

        it('should not answer an abort from the server', async function () {
            const messages = record(client, 'message');
            await expect(sdoUpload(client, {
                nodeId: server.nodeId,
                index: 0x4000,
            })).to.be.rejectedWith(SdoError);

            // Only the upload request
            await settle();
            expect(messages).to.have.lengthOf(1);
        });

        it('should not use an SDO that is not valid', async function () {
            client.od.addSdoClientParameter(0x20, 0x80000620, 0x5A0);

            await expect(sdoUpload(client, { nodeId: 0x20, index: 0x2000 }))
                .to.be.rejected.and.eventually.include(notMappedError);
        });

        it('should reject a transfer that it cannot start', async function () {
            const args = {
                nodeId: server.nodeId,
                index: 0x2000,
                data: 1,
                dataType: DataType.UNSIGNED8,
            };

            // The server is not in the object dictionary.
            await expect(sdoUpload(client, { ...args, nodeId: 0x7F }))
                .to.be.rejected.and.eventually.include(notMappedError);
            await expect(sdoDownload(client, { ...args, nodeId: 0x7F }))
                .to.be.rejected.and.eventually.include(notMappedError);

            // An argument is missing.
            await expect(sdoUpload(client, { ...args, index: undefined }))
                .to.be.rejectedWith(TypeError);
            await expect(sdoDownload(client, { ...args, index: undefined }))
                .to.be.rejectedWith(TypeError);
            await expect(sdoDownload(client, { ...args, dataType: undefined }))
                .to.be.rejectedWith(TypeError);
            await expect(sdoUpload(client, { index: 0x2000 }))
                .to.be.rejectedWith(TypeError);

            // The names of version 6
            await expect(sdoUpload(client, { ...args, deviceId: 0xB }))
                .to.be.rejectedWith(TypeError);
            await expect(sdoUpload(client, { ...args, serverId: 0xB }))
                .to.be.rejectedWith(TypeError);
        });

        it('should reject a transfer in the NMT state stopped', async function () {
            client.nmt.sendInternalCommand(NmtCommand.ENTER_STOPPED);

            await expect(sdoUpload(client, {
                nodeId: server.nodeId,
                index: 0x2000,
            })).to.be.rejectedWith(SdoError)
                .and.eventually.include({ code: SdoCode.DEVICE_STATE });
        });

        it('should reject the queued transfers when it stops', async function () {
            const args = { nodeId: server.nodeId, index: 0x2000 };
            const first = sdoUpload(client, args);
            const second = sdoUpload(client, args);

            client.nmt.sendInternalCommand(NmtCommand.ENTER_STOPPED);

            await expect(first).to.be.rejectedWith(SdoError)
                .and.eventually.include({ code: SdoCode.DEVICE_STATE });
            await expect(second).to.be.rejectedWith(SdoError)
                .and.eventually.include({ code: SdoCode.DEVICE_STATE });
        });

        it('should select an SDO with the SDO number', async function () {
            // The SDO number is the argument of the SDO services
            // (CiA 301). SDO 1 has the parameter object 0x1280.
            const [parameter] = client.od.getSdoClientParameters();
            expect(parameter).to.include(
                { sdoNumber: 1, nodeId: server.nodeId });

            server.setRaw(0x2000, 0, Buffer.from([0x5A]));
            const value = await sdoUpload(client, {
                sdoNumber: 1,
                index: 0x2000,
                dataType: DataType.UNSIGNED8,
            });

            expect(value).to.equal(0x5A);

            await expect(sdoUpload(client, { sdoNumber: 2, index: 0x2000 }))
                .to.be.rejected.and.eventually.include(notMappedError);

            // If both are given, they must select the same SDO.
            await expect(sdoUpload(client, {
                sdoNumber: 1,
                nodeId: 0x7F,
                index: 0x2000,
            })).to.be.rejected.and.eventually.include(notMappedError);
        });

        it('should abort a transfer with an AbortSignal', async function () {
            server.nmt.sendInternalCommand(NmtCommand.ENTER_STOPPED);

            const controller = new AbortController();
            const messages = record(client, 'message');
            const upload = sdoUpload(client, {
                nodeId: server.nodeId,
                index: 0x2000,
                signal: controller.signal,
            });

            await settle();
            controller.abort();

            const error = await upload.then(() => null, (e) => e);
            expect(error.name).to.equal('AbortError');

            // The upload request, then the abort for the server
            expect(messages).to.have.lengthOf(2);
            expect(messages[1].data[0]).to.equal(0x80);

            // A signal that is already aborted sends nothing.
            messages.length = 0;
            await expect(sdoUpload(client, {
                nodeId: server.nodeId,
                index: 0x2000,
                signal: controller.signal,
            })).to.be.rejected;
            expect(messages).to.be.empty;

            // The SDO is free for the next transfer.
            server.nmt.sendInternalCommand(NmtCommand.ENTER_PRE_OPERATIONAL);
            await sdoUpload(client, { nodeId: server.nodeId, index: 0x2000 });
        });

        it('should not time out if the time-out is 0', async function () {
            server.nmt.sendInternalCommand(NmtCommand.ENTER_STOPPED);

            const controller = new AbortController();
            let settled = false;
            const upload = client.sdoClient.upload({
                nodeId: server.nodeId,
                index: 0x2000,
                timeout: 0,
                signal: controller.signal,
            }).then(() => null, (e) => e).finally(() => settled = true);

            // The default time-out is 30 ms. The heartbeat of the client
            // is the clock, and this number of heartbeats takes longer.
            client.od.setHeartbeatProducerTime(10);
            await heartbeats(client, 7);
            expect(settled).to.equal(false);

            controller.abort();
            expect((await upload).name).to.equal('AbortError');
        });

        it('should follow object dictionary changes while it runs', async function () {
            client.od.removeSdoClientParameter(server.nodeId);
            const args = { nodeId: server.nodeId, index: 0x2000 };

            await expect(sdoUpload(client, args))
                .to.be.rejected.and.eventually.include(notMappedError);

            client.od.addSdoClientParameter(server.nodeId, 0x60B, 0x58B);
            await sdoUpload(client, args);
        });

        it('should read only one byte of the block size', async function () {
            server.setRaw(0x2000, 0, pattern(100));

            // Block upload with a block size of 4 and a protocol switch
            // threshold of 21.
            const messages = waitForCount(server, 'message', 5);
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
            const abort = waitFor(server, 'message');
            send('a400200000000000');
            expect((await abort).data.readUInt32LE(4))
                .to.equal(SdoCode.BAD_BLOCK_SIZE);
        });

        it('should limit the block size to [1-127]', function () {
            for (const module of [client.sdoClient, server.sdoServer]) {
                expect(() => module.setBlockSize(0)).to.throw(RangeError);
                expect(() => module.setBlockSize(128)).to.throw(RangeError);

                module.setBlockSize(64);
                expect(module.blockSize).to.equal(64);
            }
        });
    });
});
