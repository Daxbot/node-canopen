const chai = require('chai');
const chaiAsPromised = require('chai-as-promised');
const { Eds } = require('canopen-eds');
const { Device, DataType, ObjectDictionary } = require('../index');

const expect = chai.expect;
chai.use(chaiAsPromised);

describe('Device', function () {
    it('should require id be in range [1-127]', function () {
        expect(() => {
            new Device({ id: null, loopback: true });
        }).to.throw(RangeError);
        expect(() => {
            new Device({ id: 0, loopback: true });
        }).to.throw(RangeError);
        expect(() => {
            new Device({ id: 128, loopback: true });
        }).to.throw(RangeError);
        expect(() => {
            new Device({ id: 0xFFFF, loopback: true });
        }).to.throw(RangeError);
    });

    it('should throw if args.eds is given', function () {
        expect(() => new Device({ eds: new ObjectDictionary() }))
            .to.throw(TypeError, /args.od/);
    });

    it('should start LSS if the device info supports it', function () {
        let od = new ObjectDictionary(new Eds({ lssSupported: false }));
        expect(new Device({ id: 0xA, od }).lss.started).to.equal(false);

        od = new ObjectDictionary(new Eds({ lssSupported: true }));
        expect(new Device({ id: 0xA, od }).lss.started).to.equal(true);
    });

    describe('mapRemoteNode', function() {
        it('should map Emcy', function() {
            const remote = new Device({ id: 0xA });
            remote.od.setEmcyCobId(0x8B);

            const local = new Device({ id: 0xB });
            local.mapRemoteNode(remote);

            expect(local.od.getEmcyConsumers()).to.be.an('array');
            expect(local.od.getEmcyConsumers()[0]).to.equal(0x8B);
        });

        it('should map Nmt', function() {
            const remote = new Device({ id: 0xA });
            remote.od.setHeartbeatProducerTime(500);

            const local = new Device({ id: 0xB });
            local.mapRemoteNode(remote);

            const consumers = local.od.getHeartbeatConsumers();
            expect(consumers).to.be.an('array');
            expect(consumers[0]).to.exist;
            expect(consumers[0].deviceId).to.equal(0xA);
            expect(consumers[0].heartbeatTime).to.equal(1000);
        });

        it('should map Sdo', function() {
            const remote = new Device({ id: 0xA });
            remote.od.addSdoServerParameter(0xB);

            const local = new Device({ id: 0xB });
            local.mapRemoteNode(remote);

            const servers = local.od.getSdoClientParameters();
            expect(servers).to.be.an('array');
            expect(servers[0]).to.exist;
            expect(servers[0].deviceId).to.equal(0xA);
        });

        it('should map Pdo', function() {
            const remote = new Device({ id: 0xA });

            const obj2000 = remote.od.addEntry(0x2000, {
                parameterName: 'Test object',
                dataType: DataType.UNSIGNED8,
            });

            remote.od.addTransmitPdo({
                cobId: 0x180,
                dataObjects: [ obj2000 ]
            });

            const local = new Device({ id: 0xB });
            local.mapRemoteNode(remote);

            expect(local.od.getEntry(0x2000)).to.exist;

            const rpdo = local.od.getReceivePdos();
            expect(rpdo).to.be.an('array');
            expect(rpdo[0]).to.exist;
            expect(rpdo[0].cobId).to.equal(0x180);
        });
    });
});
