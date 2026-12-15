const chai = require('chai');
const chaiAsPromised = require('chai-as-promised');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { Device, ObjectDictionary } = require('../../index');
const examples = require('../../examples');

chai.use(chaiAsPromised);

describe('Examples', function () {
    let deviceA;
    let deviceB;

    beforeEach(function () {
        deviceA = new Device({
            nodeId: 0xA,
            enableLss: true
        });

        deviceB = new Device({
            nodeId: 0xB,
            enableLss: true
        });

        deviceA.addListener('message', (m) => {
            setImmediate(() => deviceB.receive(m));
        });

        deviceB.addListener('message', (m) => {
            setImmediate(() => deviceA.receive(m));
        });
    });

    it('should run od', function () {
        return examples.odCreation(true);
    });

    it('should run emcy', function () {
        return Promise.all([
            examples.emcyConsumer(deviceA),
            examples.emcyProducer(deviceB),
        ]);
    });

    it('should run lss', function () {
        return Promise.all([
            examples.lssSlave(deviceA),
            examples.lssGlobal(deviceB),
        ]);
    });

    it('should run fastscan', function () {
        // Fastscan finds only a node that has no node-ID.
        deviceA.nodeId = undefined;

        // A short time-out, because the bus is in memory.
        return Promise.all([
            examples.lssSlave(deviceA),
            examples.lssFastscan(deviceB, 0x20, { timeout: 5 }),
        ]);
    });

    it('should run nmt', function () {
        return Promise.all([
            examples.nmtConsumer(deviceA, deviceB.nodeId),
            examples.nmtProducer(deviceB),
        ]);
    });

    it('should run nmt master', function () {
        return Promise.all([
            examples.nmtSlave(deviceA),
            examples.nmtMaster(deviceB, deviceA.nodeId),
        ]);
    });

    it('should run eds', function () {
        const sensor = new Device({
            nodeId: 0xA,
            od: ObjectDictionary.fromFile(
                path.join(__dirname, '../../examples/eds/sensor.eds')),
        });

        sensor.addListener('message', (m) => {
            setImmediate(() => deviceB.receive(m));
        });

        deviceB.addListener('message', (m) => {
            setImmediate(() => sensor.receive(m));
        });

        return Promise.all([
            examples.edsRemote(deviceB, sensor.nodeId),
            examples.edsDevice(sensor),
        ]);
    });

    it('should run pdo', function () {
        return Promise.all([
            examples.pdoConsumer(deviceA),
            examples.pdoProducer(deviceB),
        ]);
    });

    it('should run sdo', function () {
        return Promise.all([
            examples.sdoServer(deviceA, deviceB.nodeId),
            examples.sdoClient(deviceB, deviceA.nodeId),
        ]);
    });

    it('should run file transfer', async function () {
        const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'canopen-'));
        const raw = path.join(dir, 'raw.bin');
        const copy1 = path.join(dir, 'copy1.bin');
        const copy2 = path.join(dir, 'copy2.bin');

        const data = Buffer.alloc(2048);
        for (let i = 0; i < data.length; ++i)
            data[i] = i * 7;

        fs.writeFileSync(raw, data);

        try {
            // The server runs until the device stops.
            examples.fileServer(deviceA, deviceB.nodeId);

            // Write a file, then read the same file back.
            await examples.fileWrite(deviceB, deviceA.nodeId, raw, copy1);
            await examples.fileRead(deviceB, deviceA.nodeId, copy1, copy2);

            chai.expect(fs.readFileSync(copy1).equals(data)).to.equal(true);
            chai.expect(fs.readFileSync(copy2).equals(data)).to.equal(true);
        }
        finally {
            deviceA.stop();
            fs.rmSync(dir, { recursive: true });
        }
    });

    it('should run storage', async function () {
        const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'canopen-'));
        const filePath = path.join(dir, 'device.dcf');

        // Make a new device from the file for each run, as a program
        // does when it starts.
        const run = (restore) => {
            const device = new Device({
                nodeId: 0xA,
                od: examples.storageDevice.createDictionary(
                    filePath, 0xA, deviceB.nodeId),
            });

            const toDevice = (m) => setImmediate(() => device.receive(m));
            device.addListener('message',
                (m) => setImmediate(() => deviceB.receive(m)));
            deviceB.addListener('message', toDevice);

            return Promise.all([
                examples.storageDevice(device, filePath),
                examples.storageClient(deviceB, device.nodeId, restore),
            ]).then(() => {
                deviceB.removeListener('message', toDevice);
                return device;
            });
        };

        try {
            await run(false);
            const second = await run(false);
            chai.expect(second.od.getValue(0x2000)).to.equal(2);

            await run(true);
            chai.expect(fs.existsSync(filePath)).to.equal(false);
        }
        finally {
            fs.rmSync(dir, { recursive: true });
        }
    });

    it('should run sync', function () {
        return Promise.all([
            examples.syncConsumer(deviceA),
            examples.syncProducer(deviceB),
        ]);
    });

    it('should run time', function () {
        return Promise.all([
            examples.timeConsumer(deviceA),
            examples.timeProducer(deviceB),
        ]);
    });
});
