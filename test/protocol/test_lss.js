const { LssError, LssMode, NmtState } = require('../../index');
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

describe('Lss', function () {
    let master;
    let nodeA;
    let nodeB;

    beforeEach(function () {
        // The nodes have no id yet. The master gives them one.
        master = createDevice({ id: 0x1 });
        nodeA = createDevice({ enableLss: true });
        nodeB = createDevice({ enableLss: true });

        nodeA.od.setIdentity(identityA);
        nodeB.od.setIdentity(identityB);
    });

    afterEach(stopAll);

    /**
     * Switch node A to configuration mode.
     *
     * @returns {Promise<number>} the mode that node A confirms.
     */
    function selectNodeA() {
        return master.lss.switchModeSelective(identityA);
    }

    describe('Mode switching', function () {
        beforeEach(function () {
            connect(master, nodeA, nodeB);
        });

        it('should switch all nodes', async function () {
            for (const mode of [LssMode.CONFIGURATION, LssMode.OPERATION]) {
                const changed = Promise.all([
                    waitFor(nodeA.lss, 'changeMode'),
                    waitFor(nodeB.lss, 'changeMode'),
                ]);

                master.lss.switchModeGlobal(mode);

                expect(await changed).to.deep.equal([mode, mode]);
                expect(nodeA.lss.mode).to.equal(mode);
                expect(nodeB.lss.mode).to.equal(mode);
            }
        });

        it('should ignore a mode value that is reserved', async function () {
            const changed = record(nodeA.lss, 'changeMode');
            master.lss.switchModeGlobal(2);
            await settle();
            expect(changed).to.be.empty;

            master.lss.switchModeGlobal(LssMode.CONFIGURATION);
            await settle();
            expect(changed).to.deep.equal([LssMode.CONFIGURATION]);
        });

        it('should switch only the node with the identity', async function () {
            const other = record(nodeB.lss, 'changeMode');

            expect(await selectNodeA()).to.equal(LssMode.CONFIGURATION);
            expect(nodeA.lss.mode).to.equal(LssMode.CONFIGURATION);
            expect(other).to.be.empty;
            expect(nodeB.lss.mode).to.equal(LssMode.OPERATION);
        });

        it('should time out if no node has the identity', async function () {
            const request = master.lss.switchModeSelective({
                ...identityA,
                serialNumber: 1,
                timeout: 10,
            });

            await expect(request).to.be.rejectedWith(LssError, 'timeout');
            expect(nodeA.lss.mode).to.equal(LssMode.OPERATION);
            expect(nodeB.lss.mode).to.equal(LssMode.OPERATION);
        });
    });

    describe('Configuration', function () {
        beforeEach(function () {
            connect(master, nodeA, nodeB);
        });

        it('should inquire the identity of the selected node', async function () {
            await selectNodeA();

            expect({
                vendorId: await master.lss.inquireVendorId(),
                productCode: await master.lss.inquireProductCode(),
                revisionNumber: await master.lss.inquireRevisionNumber(),
                serialNumber: await master.lss.inquireSerialNumber(),
            }).to.deep.equal(identityA);
        });

        it('should follow identity changes while it runs', async function () {
            await selectNodeA();
            nodeA.od.setIdentity({ ...identityA, serialNumber: 99 });

            expect(await master.lss.inquireSerialNumber()).to.equal(99);
        });

        it('should set the id of the selected node', async function () {
            await selectNodeA();
            await master.lss.configureNodeId(0x30);

            expect(nodeA.id).to.equal(0x30);
            expect(nodeB.id).to.equal(undefined);

            // The id 255 removes the configuration.
            await master.lss.configureNodeId(255);
            expect(nodeA.id).to.equal(undefined);
        });

        it('should inquire the id of the selected node', async function () {
            await selectNodeA();
            expect(await master.lss.inquireNodeId()).to.equal(255);

            await master.lss.configureNodeId(0x30);
            expect(await master.lss.inquireNodeId()).to.equal(0x30);
        });

        it('should use a new id after a reset if it runs', async function () {
            await selectNodeA();
            await master.lss.configureNodeId(0x30);
            nodeA.start();

            await master.lss.configureNodeId(0x31);
            expect(nodeA.id).to.equal(0x30);

            nodeA.nmt.resetCommunication();
            await waitFor(nodeA.nmt, 'changeState',
                (state) => state === NmtState.PRE_OPERATIONAL);

            expect(nodeA.id).to.equal(0x31);
        });

        it('should stay available after a reset', async function () {
            // A reset restores the default values.
            nodeA.od.setIdentity(identityA, { saveDefault: true });

            await selectNodeA();
            await master.lss.configureNodeId(0x30);
            nodeA.start();

            nodeA.nmt.resetNode();
            await waitFor(nodeA.nmt, 'changeState',
                (state) => state === NmtState.PRE_OPERATIONAL);

            expect(await master.lss.inquireSerialNumber())
                .to.equal(identityA.serialNumber);
        });

        it('should reject an id that is out of range', async function () {
            await selectNodeA();
            await master.lss.configureNodeId(0x30);

            for (const id of [0, 128, 200]) {
                const error = await master.lss.configureNodeId(id)
                    .then(() => null, (e) => e);

                expect(error, id).to.be.an.instanceof(LssError);
                expect(error.code, id).to.equal(1);
            }

            expect(nodeA.id).to.equal(0x30);
        });

        it('should report services that the node does not support', async function () {
            await selectNodeA();

            const requests = [
                master.lss.configureBitTiming(0, 4),
                master.lss.storeConfiguration(),
            ];

            for (const request of requests) {
                const error = await request.then(() => null, (e) => e);
                expect(error).to.be.an.instanceof(LssError);
                expect(error.code).to.equal(1);
            }
        });

        it('should time out if no node is selected', async function () {
            await expect(master.lss.inquireVendorId(10))
                .to.be.rejectedWith(LssError, 'timeout');
            await expect(master.lss.configureNodeId(0x30, 10))
                .to.be.rejectedWith(LssError, 'timeout');

            expect(nodeA.id).to.equal(undefined);
        });
    });

    describe('Fastscan', function () {
        // Fastscan finds one node, so only node A is on the bus.
        it('should find the identity of a node', async function () {
            connect(master, nodeA);

            const identity = await master.lss.fastscan({ timeout: 10 });

            expect(identity).to.deep.equal(identityA);
            expect(nodeA.lss.mode).to.equal(LssMode.CONFIGURATION);
        });

        it('should not find a node that has an id', async function () {
            connect(master, nodeA);
            nodeA.id = 0x30;

            expect(await master.lss.fastscan({ timeout: 10 })).to.equal(null);
        });

        it('should use the parts of the identity that it gets', async function () {
            connect(master, nodeA);

            const identity = await master.lss.fastscan({
                vendorId: identityA.vendorId,
                revisionNumber: identityA.revisionNumber,
                timeout: 10,
            });

            expect(identity).to.deep.equal(identityA);
        });

        it('should reject an identity that no node has', async function () {
            connect(master, nodeA);

            await expect(master.lss.fastscan({ vendorId: 5, timeout: 10 }))
                .to.be.rejectedWith(LssError);
        });

        it('should return null if no node answers', async function () {
            connect(master);
            expect(await master.lss.fastscan({ timeout: 10 })).to.equal(null);
        });
    });
});
