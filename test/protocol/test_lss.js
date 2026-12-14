const { LssError, LssMode, NmtCommand, NmtState } = require('../../index');
const {
    expect, connect, createDevice, stopAll, waitFor, settle, record,
} = require('../helpers');

const identityA = {
    vendorId: 0x80000001,
    productCode: 0,
    revisionNumber: 0xFFFF0000,
    serialNumber: 0x12345678,
};

const identityB = { ...identityA, serialNumber: 0x12345679 };
const identityC = { ...identityA, serialNumber: 0x02345678 };

// The parts of the LSS address that the three nodes share.
const shared = {
    vendorId: identityA.vendorId,
    productCode: identityA.productCode,
    revisionNumber: identityA.revisionNumber,
};

/**
 * Get the error of a promise that must be rejected.
 *
 * @param {Promise} promise - promise to wait for.
 * @returns {Promise<Error | null>} the error, or null if there is none.
 */
function errorOf(promise) {
    return promise.then(() => null, (e) => e);
}

describe('Lss', function () {
    let master;
    let nodeA;
    let nodeB;

    /**
     * Create an LSS slave that has no node-ID. It starts in the LSS init
     * state, where only the layer setting services are available.
     *
     * @param {object} identity - LSS address of the node.
     * @returns {object} the new device.
     */
    function createSlave(identity) {
        const device = createDevice({ enableLss: true });
        device.od.setIdentity(identity);
        device.start();
        return device;
    }

    beforeEach(function () {
        // The nodes have no id yet. The master gives them one.
        master = createDevice({ nodeId: 0x1 });
        nodeA = createSlave(identityA);
        nodeB = createSlave(identityB);
    });

    afterEach(stopAll);

    /**
     * Switch node A to configuration mode.
     *
     * @returns {Promise} resolves when node A confirms.
     */
    function selectNodeA() {
        return master.lssMaster.switchModeSelective(identityA);
    }

    describe('LSS init state', function () {
        it('should start only LSS on a device that has no node-ID', function () {
            expect(nodeA.lssSlave.started).to.equal(true);
            expect(nodeA.nmt.started).to.equal(false);
            expect(nodeA.state).to.equal(NmtState.INITIALIZING);
        });

        it('should not answer before the device starts', async function () {
            const idle = createDevice({ enableLss: true });
            idle.od.setIdentity(identityC);
            connect(master, idle);

            expect(await master.lssMaster.fastscan({ timeout: 5 }))
                .to.equal(null);
        });

        it('should not start a device that has no node-ID and no LSS', function () {
            const device = createDevice();
            expect(() => device.start())
                .to.throw().with.property('code', 'ERR_NO_NODE_ID');
        });
    });

    describe('Mode switching', function () {
        beforeEach(function () {
            connect(master, nodeA, nodeB);
        });

        it('should switch all nodes', async function () {
            for (const mode of [LssMode.CONFIGURATION, LssMode.OPERATION]) {
                const changed = Promise.all([
                    waitFor(nodeA.lssSlave, 'changeMode'),
                    waitFor(nodeB.lssSlave, 'changeMode'),
                ]);

                master.lssMaster.switchModeGlobal(mode);

                expect(await changed).to.deep.equal([mode, mode]);
                expect(nodeA.lssSlave.mode).to.equal(mode);
                expect(nodeB.lssSlave.mode).to.equal(mode);
            }
        });

        it('should ignore a mode value that is reserved', async function () {
            // The LSS master does not send a mode that is reserved.
            expect(() => master.lssMaster.switchModeGlobal(2))
                .to.throw(TypeError);
            expect(() => master.lssMaster.switchModeGlobal())
                .to.throw(TypeError);

            const changed = record(nodeA.lssSlave, 'changeMode');
            const data = Buffer.from([4, 2, 0, 0, 0, 0, 0, 0]);
            nodeA.receive({ id: 0x7E5, data });
            expect(changed).to.be.empty;

            master.lssMaster.switchModeGlobal(LssMode.CONFIGURATION);
            await settle();
            expect(changed).to.deep.equal([LssMode.CONFIGURATION]);
        });

        it('should switch only the node with the LSS address', async function () {
            const other = record(nodeB.lssSlave, 'changeMode');

            // The service has no result value (CiA 305).
            expect(await selectNodeA()).to.equal(undefined);
            expect(nodeA.lssSlave.mode).to.equal(LssMode.CONFIGURATION);
            expect(other).to.be.empty;
            expect(nodeB.lssSlave.mode).to.equal(LssMode.OPERATION);
        });

        it('should require a complete LSS address', async function () {
            const { vendorId, productCode, revisionNumber } = identityA;

            await expect(master.lssMaster.switchModeSelective(
                { vendorId, productCode, revisionNumber }))
                .to.be.rejectedWith(TypeError);

            // The parts of the address are not positional arguments.
            await expect(master.lssMaster.switchModeSelective(
                vendorId, productCode, revisionNumber, 1))
                .to.be.rejectedWith(TypeError);
        });

        it('should time out if no node has the LSS address', async function () {
            const request = master.lssMaster.switchModeSelective(
                { ...identityA, serialNumber: 1 }, { timeout: 10 });

            // A time-out is not a failure that a node confirmed.
            const error = await errorOf(request);
            expect(error).to.be.an.instanceof(LssError);
            expect(error.code).to.equal('ERR_LSS_TIMEOUT');
            expect(error.errorCode).to.equal(undefined);

            expect(nodeA.lssSlave.mode).to.equal(LssMode.OPERATION);
            expect(nodeB.lssSlave.mode).to.equal(LssMode.OPERATION);
        });
    });

    describe('Configuration', function () {
        beforeEach(function () {
            connect(master, nodeA, nodeB);
        });

        it('should inquire the LSS address of the selected node', async function () {
            await selectNodeA();

            expect({
                vendorId: await master.lssMaster.inquireVendorId(),
                productCode: await master.lssMaster.inquireProductCode(),
                revisionNumber: await master.lssMaster.inquireRevisionNumber(),
                serialNumber: await master.lssMaster.inquireSerialNumber(),
            }).to.deep.equal(identityA);

            expect(await master.lssMaster.inquireLssAddress())
                .to.deep.equal(identityA);
        });

        it('should follow identity changes while it runs', async function () {
            await selectNodeA();
            nodeA.od.setIdentity({ ...identityA, serialNumber: 99 });

            expect(await master.lssMaster.inquireSerialNumber()).to.equal(99);
        });

        it('should set the node-ID of the selected node', async function () {
            const changed = record(nodeA.lssSlave, 'changeNodeId');

            await selectNodeA();
            await master.lssMaster.configureNodeId(0x30);

            expect(changed).to.deep.equal([0x30]);
            expect(nodeA.nodeId).to.equal(0x30);
            expect(nodeB.nodeId).to.equal(undefined);

            // The node-ID 255 removes the configuration.
            await master.lssMaster.configureNodeId(255);
            expect(nodeA.nodeId).to.equal(undefined);
        });

        it('should inquire the node-ID of the selected node', async function () {
            await selectNodeA();
            expect(await master.lssMaster.inquireNodeId()).to.equal(255);

            await master.lssMaster.configureNodeId(0x30);
            expect(await master.lssMaster.inquireNodeId()).to.equal(0x30);
        });

        it('should use a new node-ID after a reset if it runs', async function () {
            await selectNodeA();
            await master.lssMaster.configureNodeId(0x30);
            nodeA.start();
            expect(nodeA.state).to.equal(NmtState.PRE_OPERATIONAL);

            await master.lssMaster.configureNodeId(0x31);
            expect(nodeA.nodeId).to.equal(0x30);

            nodeA.nmt.sendInternalCommand(NmtCommand.RESET_COMMUNICATION);
            await waitFor(nodeA.nmt, 'changeState',
                (state) => state === NmtState.PRE_OPERATIONAL);

            expect(nodeA.nodeId).to.equal(0x31);
        });

        it('should start NMT when it leaves the LSS init state', async function () {
            const log = record(nodeA, 'message');

            await selectNodeA();
            await master.lssMaster.configureNodeId(0x30);
            expect(nodeA.nmt.started).to.equal(false);

            // The switch to the waiting state starts NMT (CiA305).
            const started = waitFor(nodeA.nmt, 'changeState',
                (state) => state === NmtState.PRE_OPERATIONAL);
            master.lssMaster.switchModeGlobal(LssMode.OPERATION);
            await started;

            expect(nodeA.nodeId).to.equal(0x30);
            expect(nodeA.lssSlave.started).to.equal(true);
            expect(log.some((m) => m.id === 0x730 && m.data[0] === 0))
                .to.equal(true);

            // A device that has no node-ID stays in the LSS init state.
            expect(nodeB.nmt.started).to.equal(false);
        });

        it('should stay in the LSS init state without a node-ID', async function () {
            await selectNodeA();
            await master.lssMaster.configureNodeId(0x30);
            await master.lssMaster.configureNodeId(255);

            master.lssMaster.switchModeGlobal(LssMode.OPERATION);
            await settle();
            await new Promise((resolve) => {
                setImmediate(resolve);
            });

            expect(nodeA.nmt.started).to.equal(false);
            expect(nodeA.state).to.equal(NmtState.INITIALIZING);
        });

        it('should stay available after a reset', async function () {
            // A reset restores the default values.
            nodeA.od.setIdentity(identityA, { saveDefault: true });

            await selectNodeA();
            await master.lssMaster.configureNodeId(0x30);
            nodeA.start();

            nodeA.nmt.sendInternalCommand(NmtCommand.RESET_NODE);
            await waitFor(nodeA.nmt, 'changeState',
                (state) => state === NmtState.PRE_OPERATIONAL);

            expect(await master.lssMaster.inquireSerialNumber())
                .to.equal(identityA.serialNumber);
        });

        it('should report a node-ID that the node rejects', async function () {
            await selectNodeA();
            await master.lssMaster.configureNodeId(0x30);

            for (const id of [0, 128, 200]) {
                const error = await errorOf(
                    master.lssMaster.configureNodeId(id));

                // The node confirmed the failure with an error code.
                expect(error, id).to.be.an.instanceof(LssError);
                expect(error.code, id).to.equal('ERR_LSS_FAILURE');
                expect(error.errorCode, id).to.equal(1);
                expect(error.specificErrorCode, id).to.equal(0);
            }

            expect(nodeA.nodeId).to.equal(0x30);
        });

        it('should configure and activate a bit rate', async function () {
            const configured = record(nodeA.lssSlave, 'changeBitTiming');
            const activated = waitFor(nodeA.lssSlave, 'activateBitTiming');

            await selectNodeA();
            await master.lssMaster.configureBitTiming(0, 3);
            expect(configured.map((e) => e.bitRate)).to.deep.equal([250]);

            master.lssMaster.activateBitTiming(100);
            const { switchDelay, bitRate } = await activated;
            expect(switchDelay).to.equal(100);
            expect(bitRate).to.equal(250);
        });

        it('should store the pending configuration', async function () {
            const stored = record(nodeA.lssSlave, 'storeConfiguration');

            await selectNodeA();
            await master.lssMaster.configureNodeId(0x30);
            nodeA.start();

            // A device that runs keeps the node-ID 0x30 until a reset, so
            // the node-ID 0x31 is pending.
            await master.lssMaster.configureNodeId(0x31);
            await master.lssMaster.storeConfiguration();
            expect(stored.map((e) => e.nodeId)).to.deep.equal([0x31]);

            // A listener that throws is a failure of the storage.
            nodeA.lssSlave.prependListener('storeConfiguration', () => {
                throw new Error('disk full');
            });

            const error = await errorOf(master.lssMaster.storeConfiguration());
            expect(error).to.be.an.instanceof(LssError);
            expect(error.errorCode).to.equal(2);
        });

        it('should report services that the node does not support', async function () {
            await selectNodeA();

            const requests = [
                () => master.lssMaster.configureBitTiming(0, 4),
                () => master.lssMaster.storeConfiguration(),
            ];

            for (const request of requests) {
                const error = await errorOf(request());
                expect(error).to.be.an.instanceof(LssError);
                expect(error.code).to.equal('ERR_LSS_FAILURE');
                expect(error.errorCode).to.equal(1);
            }
        });

        it('should time out if no node is selected', async function () {
            const requests = [
                () => master.lssMaster.inquireVendorId({ timeout: 10 }),
                () => master.lssMaster.configureNodeId(0x30, { timeout: 10 }),
            ];

            for (const request of requests) {
                const error = await errorOf(request());
                expect(error).to.be.an.instanceof(LssError);
                expect(error.code).to.equal('ERR_LSS_TIMEOUT');
            }

            expect(nodeA.nodeId).to.equal(undefined);
        });

        it('should take the time-out as an option', async function () {
            expect(() => master.lssMaster.changeTimeout(0))
                .to.throw(RangeError);

            // The time-out is not a positional argument.
            await expect(master.lssMaster.inquireVendorId(10))
                .to.be.rejectedWith(TypeError);
            await expect(master.lssMaster.configureNodeId(0x30, 10))
                .to.be.rejectedWith(TypeError);
        });

        it('should do one service at a time', async function () {
            await selectNodeA();

            const first = master.lssMaster.inquireVendorId();
            const error = await errorOf(master.lssMaster.inquireSerialNumber());

            expect(error).to.be.an.instanceof(LssError);
            expect(error.code).to.equal('ERR_LSS_BUSY');
            expect(await first).to.equal(identityA.vendorId);
        });

        it('should ignore a response that no service waits for', async function () {
            await selectNodeA();

            // A late response to an inquire of the serial-number.
            const late = Buffer.alloc(8);
            late[0] = 93;
            late.writeUInt32LE(1234, 1);

            const request = master.lssMaster.inquireVendorId();
            master.receive({ id: 0x7E4, data: late });
            expect(await request).to.equal(identityA.vendorId);
        });
    });

    describe('Identification', function () {
        const timeout = 5;

        beforeEach(function () {
            connect(master, nodeA, nodeB);
        });

        it('should identify a node in a range of LSS addresses', async function () {
            const { vendorId, productCode, revisionNumber } = identityA;
            const sel = {
                vendorId,
                productCode,
                revisionNumberLow: revisionNumber,
                revisionNumberHigh: revisionNumber,
            };

            // The limits of a range are included.
            expect(await master.lssMaster.identifyRemoteSlave({
                ...sel,
                serialNumberLow: identityA.serialNumber,
                serialNumberHigh: identityA.serialNumber,
            }, { timeout })).to.equal(true);

            expect(await master.lssMaster.identifyRemoteSlave({
                ...sel,
                serialNumberLow: identityB.serialNumber + 1,
                serialNumberHigh: 0xFFFFFFFF,
            }, { timeout })).to.equal(false);

            // The service does not change the mode.
            expect(nodeA.lssSlave.mode).to.equal(LssMode.OPERATION);
        });

        it('should identify a node that has no node-ID', async function () {
            nodeA.nodeId = 0x30;
            expect(await master.lssMaster.identifyNonConfiguredRemoteSlave(
                { timeout })).to.equal(true);

            nodeB.nodeId = 0x31;
            expect(await master.lssMaster.identifyNonConfiguredRemoteSlave(
                { timeout })).to.equal(false);
        });
    });

    describe('Fastscan', function () {
        const timeout = 5;

        it('should find the LSS address of a node', async function () {
            connect(master, nodeA);

            const address = await master.lssMaster.fastscan({ timeout });

            expect(address).to.deep.equal(identityA);
            expect(nodeA.lssSlave.mode).to.equal(LssMode.CONFIGURATION);
        });

        it('should select one node when several nodes have no node-ID', async function () {
            const nodeC = createSlave(identityC);
            connect(master, nodeA, nodeB, nodeC);

            // All nodes that match send a response to each message. The
            // scan finds the node that has the lowest serial-number.
            const address = await master.lssMaster.fastscan(
                { ...shared, timeout });

            expect(address).to.deep.equal(identityC);
            expect(nodeC.lssSlave.mode).to.equal(LssMode.CONFIGURATION);
            expect(nodeA.lssSlave.mode).to.equal(LssMode.OPERATION);
            expect(nodeB.lssSlave.mode).to.equal(LssMode.OPERATION);
        });

        it('should find each node in turn', async function () {
            connect(master, nodeA, nodeB);

            const found = [];
            for (let nodeId = 0x30; ; ++nodeId) {
                const address = await master.lssMaster.fastscan(
                    { ...shared, timeout });

                if (address === null)
                    break;

                found.push(address.serialNumber);
                await master.lssMaster.configureNodeId(nodeId);
                master.lssMaster.switchModeGlobal(LssMode.OPERATION);
                await settle();
            }

            expect(found).to.deep.equal(
                [identityA.serialNumber, identityB.serialNumber]);
            expect(nodeA.nodeId).to.equal(0x30);
            expect(nodeB.nodeId).to.equal(0x31);
        });

        it('should not count a response that is late for the next message', async function () {
            // Node B answers one turn of the event loop after node A, as
            // on a real bus.
            master.addListener('message', (m) => {
                setImmediate(() => nodeA.receive(m));
                setImmediate(() => nodeB.receive(m));
            });
            nodeA.addListener('message',
                (m) => setImmediate(() => master.receive(m)));
            nodeB.addListener('message', (m) => setImmediate(
                () => setImmediate(() => master.receive(m))));

            const address = await master.lssMaster.fastscan(
                { ...shared, timeout: 10 });

            expect(address).to.deep.equal(identityA);
        });

        it('should not find a node that has a node-ID', async function () {
            connect(master, nodeA);
            nodeA.nodeId = 0x30;

            expect(await master.lssMaster.fastscan({ timeout })).to.equal(null);
        });

        it('should match the parts of the LSS address that it gets', async function () {
            const log = connect(master, nodeA);

            const address = await master.lssMaster.fastscan({
                vendorId: identityA.vendorId,
                revisionNumber: identityA.revisionNumber,
                timeout,
            });

            expect(address).to.deep.equal(identityA);

            // 1 message to start, 1 for each part to match, and 33 for
            // each part to scan.
            const requests = log.filter((m) => m.id === 0x7E5);
            expect(requests).to.have.lengthOf(1 + 1 + 33 + 1 + 33);
        });

        it('should skip the parts of the LSS address in the skip option', async function () {
            const log = connect(master, nodeA);

            const address = await master.lssMaster.fastscan({
                vendorId: identityA.vendorId,
                skip: ['productCode', 'revisionNumber'],
                timeout,
            });

            expect(address).to.deep.equal({
                vendorId: identityA.vendorId,
                productCode: undefined,
                revisionNumber: undefined,
                serialNumber: identityA.serialNumber,
            });

            expect(nodeA.lssSlave.mode).to.equal(LssMode.CONFIGURATION);
            expect(log.filter((m) => m.id === 0x7E5))
                .to.have.lengthOf(1 + 1 + 33);

            // Inquire the parts that were skipped.
            expect(await master.lssMaster.inquireLssAddress())
                .to.deep.equal(identityA);
        });

        it('should limit the parts that can be skipped', async function () {
            const scans = [
                [{ skip: ['vendorId'] }, RangeError],
                [{ skip: ['productCode', 'revisionNumber', 'serialNumber'] },
                    RangeError],
                [{ skip: ['serial'] }, TypeError],
                [{ serialNumber: 1, skip: ['serialNumber'] }, TypeError],
                [{ skip: 'serialNumber' }, TypeError],
            ];

            for (const [options, type] of scans) {
                await expect(master.lssMaster.fastscan(options))
                    .to.be.rejectedWith(type);
            }
        });

        it('should return null if no node has the values to match', async function () {
            connect(master, nodeA);

            // No response is the negative answer, not an error.
            expect(await master.lssMaster.fastscan({ vendorId: 5, timeout }))
                .to.equal(null);
            expect(nodeA.lssSlave.mode).to.equal(LssMode.OPERATION);
        });

        it('should return null if no node answers', async function () {
            connect(master);
            expect(await master.lssMaster.fastscan({ timeout })).to.equal(null);
        });

        it('should fail if no node confirms the value that it found', async function () {
            // A node that answers each message of the scan, but not the
            // message that makes sure of the complete value.
            master.addListener('message', (m) => {
                if (m.id !== 0x7E5 || m.data[0] !== 81)
                    return;

                const bitCheck = m.data[5];
                if (bitCheck !== 0) {
                    const data = Buffer.alloc(8);
                    data[0] = 79;
                    setImmediate(() => master.receive({ id: 0x7E4, data }));
                }
            });

            const error = await errorOf(master.lssMaster.fastscan(
                { skip: ['productCode', 'revisionNumber'], timeout }));

            expect(error).to.be.an.instanceof(LssError);
            expect(error.code).to.equal('ERR_LSS_SCAN_FAILED');
        });

        it('should do one scan at a time', async function () {
            connect(master, nodeA);

            const first = master.lssMaster.fastscan({ ...shared, timeout });
            const error = await errorOf(master.lssMaster.fastscan({ timeout }));

            expect(error.code).to.equal('ERR_LSS_BUSY');
            expect(await first).to.deep.equal(identityA);
        });
    });
});
