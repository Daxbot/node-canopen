const { Eds } = require('canopen-eds');
const {
    AccessType, Device, DataType, EdsError, EmcyCode, EmcyType, NmtCommand,
    NmtState, ObjectDictionary, ObjectType, SdoCode, SdoError,
} = require('../index');
const {
    expect, connect, createBus, createDevice, stopAll, waitFor, settle,
    record,
} = require('./helpers');

describe('Device', function () {
    afterEach(stopAll);

    describe('Construction', function () {
        it('should require nodeId be in range [1-127]', function () {
            for (const nodeId of [0, 128, 0xFFFF, 1.5, '1'])
                expect(() => new Device({ nodeId })).to.throw(RangeError);

            expect(new Device({ nodeId: 1 }).nodeId).to.equal(1);
            expect(new Device({ nodeId: 127 }).nodeId).to.equal(127);
            expect(new Device().nodeId).to.equal(undefined);

            // An LSS slave can start with no node-ID (CiA 305).
            expect(new Device({ nodeId: null }).nodeId).to.equal(undefined);
            expect(new Device({ nodeId: 0xFF }).nodeId).to.equal(undefined);
        });

        it('should not start without a node-ID', function () {
            expect(() => new Device().start())
                .to.throw().with.property('code', 'ERR_NO_NODE_ID');
        });

        it('should reject an object dictionary that is a file name', function () {
            expect(() => new Device({ nodeId: 0xA, od: 'device.eds' }))
                .to.throw(TypeError);
        });

        it('should give its node-ID to the $NODEID default values', function () {
            const od = new ObjectDictionary();
            od.addEntry(0x1014, {
                parameterName: 'COB-ID EMCY',
                dataType: DataType.UNSIGNED32,
                defaultValue: '$NODEID+0x80',
            });

            const device = createDevice({ od, nodeId: 0x0A });
            expect(device.od.getEmcyCobId()).to.equal(0x8A);
        });

        it('should take the node-ID of a DCF file', function () {
            const model = new Eds().model;
            model.deviceComissioning = { nodeId: 0x0B };

            const od = new ObjectDictionary(model);
            expect(new Device({ od }).nodeId).to.equal(0x0B);
            expect(new Device({ od, nodeId: 0x0C }).nodeId).to.equal(0x0C);
        });

        it('should start LSS if the device info supports it', function () {
            const lssStarted = (args) => {
                const device = createDevice({ nodeId: 0xA, ...args });
                device.start();
                return device.lssSlave.started;
            };

            let od = new ObjectDictionary(new Eds({ lssSupported: false }));
            expect(lssStarted({ od })).to.equal(false);

            od = new ObjectDictionary(new Eds({ lssSupported: true }));
            expect(lssStarted({ od })).to.equal(true);

            // The argument has priority.
            expect(lssStarted({ od, enableLss: false })).to.equal(false);

            // The constructor starts nothing.
            expect(new Device({ nodeId: 0xA, od }).lssSlave.started)
                .to.equal(false);
        });
    });

    describe('Transport', function () {
        it('should send with the send function', function () {
            const sent = [];
            const device = createDevice(
                { nodeId: 0xA, send: (message) => sent.push(message) });

            const events = record(device, 'message');
            const warnings = record(device, 'warning');
            device.start();

            // The boot-up message
            expect(sent).to.have.lengthOf(1);
            expect(sent[0].id).to.equal(0x70A);

            // The event stays, for example for a log.
            expect(events).to.deep.equal(sent);
            expect(warnings).to.be.empty;

            expect(() => new Device({ nodeId: 0xA, send: 'can0' }))
                .to.throw(TypeError);
        });

        it('should send with a listener of the message event', function () {
            const device = createDevice({ nodeId: 0xA });
            const sent = record(device, 'message');
            const warnings = record(device, 'warning');

            device.start();
            expect(sent).to.have.lengthOf(1);
            expect(warnings).to.be.empty;
        });

        it('should warn one time if it cannot send', function () {
            const device = createDevice({ nodeId: 0xA });
            const warnings = record(device, 'warning');

            device.start();
            device.nmt.startNode(0);

            expect(warnings).to.have.lengthOf(1);
            expect(warnings[0].code).to.equal('ERR_NO_TRANSPORT');
            expect(warnings[0].module).to.equal('Device');
        });

        it('should receive its own messages with loopback', async function () {
            const device = createDevice({ nodeId: 0xA, loopback: true });
            const warnings = record(device, 'warning');
            device.od.addHeartbeatConsumer(0xA, 100);

            const bootUp = waitFor(device.nmt, 'bootUp');
            device.start();

            expect(await bootUp).to.deep.equal({ nodeId: 0xA });
            expect(warnings).to.be.empty;
        });
    });

    describe('Lifecycle', function () {
        /**
         * Get the names of the modules that run.
         *
         * @param {Device} device - device to examine.
         * @returns {Array<string>} sorted module names.
         */
        function running(device) {
            const names = ['emcy', 'lssMaster', 'lssSlave', 'nmt', 'pdo',
                'sdoClient', 'sdoServer', 'sync', 'time'];

            return names.filter((name) => device[name].started);
        }

        it('should run the modules that the NMT state permits', function () {
            const device = createDevice({ nodeId: 0xA });
            expect(device.state).to.equal(NmtState.INITIALIZING);
            expect(running(device)).to.be.empty;

            const noPdo = [
                'emcy', 'lssMaster', 'nmt', 'sdoClient', 'sdoServer', 'sync',
                'time',
            ];

            device.start();
            expect(device.state).to.equal(NmtState.PRE_OPERATIONAL);
            expect(running(device)).to.deep.equal(noPdo);

            device.nmt.sendInternalCommand(NmtCommand.ENTER_OPERATIONAL);
            expect(device.state).to.equal(NmtState.OPERATIONAL);
            expect(running(device)).to.deep.equal([...noPdo, 'pdo'].sort());

            device.nmt.sendInternalCommand(NmtCommand.ENTER_STOPPED);
            expect(device.state).to.equal(NmtState.STOPPED);
            expect(running(device)).to.deep.equal(['lssMaster', 'nmt']);

            device.nmt.sendInternalCommand(NmtCommand.ENTER_PRE_OPERATIONAL);
            expect(running(device)).to.deep.equal(noPdo);

            device.stop();
            expect(device.state).to.equal(NmtState.INITIALIZING);
            expect(running(device)).to.be.empty;
        });

        it('should restore the default values on a reset', async function () {
            const [master, device] = createBus(0x1, 0xA);
            device.od.setDeviceName('Default name', { saveDefault: true });
            device.od.addEntry(0x2000, {
                parameterName: 'Value',
                dataType: DataType.UNSIGNED8,
                defaultValue: 7,
            });

            master.start();
            device.start();

            /**
             * Change the values, send a reset command from the master, and
             * wait until the device runs again.
             *
             * @param {string} command - name of the Nmt method.
             */
            async function reset(command) {
                device.nmt.sendInternalCommand(NmtCommand.ENTER_OPERATIONAL);
                device.od.setDeviceName('Current name');
                device.od.setValue(0x2000, 0, 9);

                const restarted = waitFor(device.nmt, 'changeState',
                    (state) => state === NmtState.PRE_OPERATIONAL);

                master.nmt[command](device.nodeId);
                await restarted;
            }

            // A communication reset keeps the application data.
            await reset('resetCommunication');
            expect(device.od.getDeviceName()).to.equal('Default name');
            expect(device.od.getValue(0x2000)).to.equal(9);

            await reset('resetNode');
            expect(device.od.getDeviceName()).to.equal('Default name');
            expect(device.od.getValue(0x2000)).to.equal(7);
        });

        it('should ignore remote and extended frames', function () {
            const device = createDevice({ nodeId: 0xA });
            device.start();

            // An NMT start command, but not in a standard data frame
            const data = Buffer.from([1, 0]);
            device.receive({ id: 0x0, data, rtr: true });
            device.receive({ id: 0x0, data, ext: true });
            expect(device.state).to.equal(NmtState.PRE_OPERATIONAL);

            device.receive({ id: 0x0, data });
            expect(device.state).to.equal(NmtState.OPERATIONAL);
        });

        it('should remove its listeners when it stops', function () {
            const device = createDevice({ nodeId: 0xA });
            device.od.setHeartbeatProducerTime(100);
            const obj1017 = device.od.getEntry(0x1017);

            // The object dictionary has listeners of its own.
            const before = obj1017.listenerCount('update');

            for (let i = 0; i < 3; ++i) {
                device.start();
                device.nmt.sendInternalCommand(NmtCommand.ENTER_OPERATIONAL);
                device.stop();
            }

            for (const name of device.od.eventNames())
                expect(device.od.listenerCount(name), name).to.equal(0);

            expect(obj1017.listenerCount('update')).to.equal(before);
        });
    });

    describe('Faults', function () {
        let device;
        let consumer;
        let emergencies;

        beforeEach(function () {
            [device, consumer] = createBus(0xA, 0xB);
            device.od.setEmcyCobId(0x8A);
            consumer.od.addEmcyConsumer(0x8A);

            emergencies = [];
            consumer.emcy.on('emergency', ({ em }) => emergencies.push(em));

            device.start();
            consumer.start();
        });

        it('should send a fault of the application once', async function () {
            const info = Buffer.from([7]);
            const faults = record(device, 'fault');

            // The code identifies the fault. The info is only data.
            device.raiseFault(0xFF01, { info });
            device.raiseFault(0xFF01, { info: Buffer.from([8]) });
            await settle();

            expect(faults).to.deep.equal([{ code: 0xFF01, info }]);
            expect(emergencies).to.have.lengthOf(1);
            expect(emergencies[0].code).to.equal(0xFF01);
            expect(emergencies[0].register).to.equal(0x01);
            expect(emergencies[0].info[0]).to.equal(7);
        });

        it('should clear a fault with its code only', function () {
            device.raiseFault(0xFF01, { info: Buffer.from([1]) });

            const cleared = record(device, 'faultCleared');
            device.clearFault(0xFF01);

            expect(cleared).to.have.lengthOf(1);
            expect(cleared[0].info[0]).to.equal(1);
            expect(device.od.getErrorRegister()).to.equal(0);
        });

        it('should handle a fault when the emergency send throws', function () {
            const error = new Error('bus off');
            device.on('message', () => {
                throw error;
            });

            const faults = record(device, 'fault');
            const warnings = record(device, 'warning');

            expect(() => device.raiseFault(0xFF01)).to.not.throw();
            expect(faults).to.have.lengthOf(1);
            expect(device.od.getErrorRegister()).to.equal(0x01);
            expect(warnings).to.have.lengthOf(1);
            expect(warnings[0].code).to.equal('ERR_EMCY_NOT_SENT');
            expect(warnings[0].cause).to.equal(error);
        });

        it('should set the error register flags it is given', async function () {
            device.raiseFault(0xFF01, { register: { manufacturer: true } });
            device.raiseFault(0x3100);

            // Generic, voltage and manufacturer
            expect(device.od.getErrorRegister()).to.equal(0x85);

            const cleared = record(device, 'faultCleared');

            device.clearFault(0xFF01);
            expect(device.od.getErrorRegister()).to.equal(0x05);

            device.clearFault(0x3100);
            expect(device.od.getErrorRegister()).to.equal(0);
            expect(cleared.map((fault) => fault.code))
                .to.deep.equal([0xFF01, 0x3100]);

            // A fault that is not active has no error reset.
            device.clearFault(0x3100);
            await settle();

            expect(emergencies.map((em) => em.code))
                .to.deep.equal([0xFF01, 0x3100, 0x0000, 0x0000]);
            expect(emergencies[2].register).to.equal(0x05);
        });

        it('should keep the register flags that other faults use', function () {
            // The application has an error of its own.
            device.od.setErrorRegister({ generic: true, voltage: true });

            // Two communication errors
            device.raiseFault(0x8100);
            device.raiseFault(0x8200);
            expect(device.od.getErrorRegister()).to.equal(0x15);

            device.clearFault(0x8100);
            expect(device.od.getErrorRegister()).to.equal(0x15);

            device.clearFault(0x8200);
            expect(device.od.getErrorRegister()).to.equal(0x05);
        });

        it('should handle the faults of the modules', async function () {
            device.od.addHeartbeatConsumer(consumer.nodeId, 20);
            consumer.od.setHeartbeatProducerTime(5);

            // The boot-up message does not start the monitoring.
            await waitFor(device.nmt, 'heartbeatEvent',
                ({ nmtState }) => nmtState === NmtState.PRE_OPERATIONAL);

            const fault = waitFor(device, 'fault');
            consumer.od.setHeartbeatProducerTime(0);
            expect((await fault).code).to.equal(EmcyCode.HEARTBEAT);

            // Generic and communication
            await settle();
            expect(device.od.getErrorRegister()).to.equal(0x11);
            expect(emergencies).to.have.lengthOf(1);
            expect(emergencies[0].code).to.equal(EmcyCode.HEARTBEAT);
            expect(emergencies[0].register).to.equal(0x11);

            const cleared = waitFor(device, 'faultCleared');
            consumer.od.setHeartbeatProducerTime(5);
            expect((await cleared).code).to.equal(EmcyCode.HEARTBEAT);

            await settle();
            expect(device.od.getErrorRegister()).to.equal(0);
            expect(emergencies).to.have.lengthOf(2);
            expect(emergencies[1].code).to.equal(EmcyType.ERROR_RESET);
            expect(emergencies[1].register).to.equal(0);
        });

        it('should keep a fault of the application over a reset', async function () {
            device.raiseFault(0xFF01, { register: { manufacturer: true } });

            device.nmt.sendInternalCommand(NmtCommand.RESET_NODE);
            await waitFor(device.nmt, 'changeState',
                (state) => state === NmtState.PRE_OPERATIONAL);

            expect(device.od.getErrorRegister()).to.equal(0x81);

            device.clearFault(0xFF01);
            expect(device.od.getErrorRegister()).to.equal(0);
        });

        it('should reject arguments that are not valid', function () {
            expect(() => device.raiseFault(0)).to.throw(RangeError);
            expect(() => device.raiseFault(0x10000)).to.throw(RangeError);
            expect(() => device.raiseFault(0xFF01, { info: 'text' }))
                .to.throw(TypeError);
            expect(() => device.raiseFault(0xFF01, { info: Buffer.alloc(6) }))
                .to.throw(TypeError);
            expect(device.od.getErrorRegister()).to.equal(0);
        });
    });

    describe('Warnings and errors', function () {
        let device;
        let warnings;

        beforeEach(function () {
            device = createDevice({ nodeId: 0xA, send: () => {} });
            device.od.addSdoServerParameter(0xB, 0x58A, 0x60A);
            device.od.addEmcyConsumer(0x8B);
            device.od.setTimeCobId(0x100);
            device.od.setTimeConsumerEnable(true);

            warnings = [];
            device.on('warning', (warning) => warnings.push(warning));
            device.start();
        });

        it('should warn about a frame of the wrong length', function () {
            const short = Buffer.from([1, 2, 3]);
            const frames = [
                [0x000, 'Nmt', Buffer.from([1])],
                [0x60A, 'SdoServer', short],
                [0x08B, 'Emcy', short],
                [0x100, 'Time', short],
                [0x7E5, 'LssSlave', short],
                [0x7E4, 'LssMaster', short],
            ];

            for (const [id, module, data] of frames) {
                warnings.length = 0;
                device.receive({ id, data });

                expect(warnings, module).to.have.lengthOf(1);
                expect(warnings[0]).to.be.an.instanceof(Error);
                expect(warnings[0].name).to.equal('Warning');
                expect(warnings[0].code).to.equal('ERR_FRAME_LENGTH');
                expect(warnings[0].module).to.equal(module);
            }

            // A short frame that no module uses has no warning.
            warnings.length = 0;
            device.receive({ id: 0x08C, data: short });
            expect(warnings).to.be.empty;
        });

        it('should warn about an aborted SDO transfer', function () {
            // Upload of an object that does not exist
            device.receive({
                id: 0x60A,
                data: Buffer.from('4000400000000000', 'hex'),
            });

            expect(warnings).to.have.lengthOf(1);
            expect(warnings[0].code).to.equal('ERR_SDO_ABORT');
            expect(warnings[0].module).to.equal('SdoServer');
            expect(warnings[0].cause.code).to.equal(SdoCode.OBJECT_UNDEFINED);

            // Abort from the client
            device.receive({
                id: 0x60A,
                data: Buffer.from('8000400000000405', 'hex'),
            });

            expect(warnings).to.have.lengthOf(2);
            expect(warnings[1].code).to.equal('ERR_SDO_ABORT');
            expect(warnings[1].cause.code).to.equal(SdoCode.TIMEOUT);
        });

        it('should warn about a PDO that it cannot use', function () {
            const obj = device.od.addEntry(0x2000, {
                parameterName: 'Byte',
                dataType: DataType.UNSIGNED8,
            });

            device.od.addTransmitPdo({ cobId: 0x18A, dataObjects: [obj] });
            device.nmt.sendInternalCommand(NmtCommand.ENTER_OPERATIONAL);
            expect(warnings).to.be.empty;

            // An extended frame COB-ID is not supported.
            device.od.getEntry(0x1800).at(1).value = 0x2000018A;

            expect(warnings).to.have.lengthOf(1);
            expect(warnings[0].code).to.equal('ERR_PDO_MAPPING');
            expect(warnings[0].module).to.equal('Pdo');
            expect(warnings[0].cause).to.be.an.instanceof(EdsError);
        });

        it('should warn about an emergency that it cannot send', function () {
            // The device has no COB-ID EMCY.
            device.raiseFault(0xFF01);

            expect(warnings).to.have.lengthOf(1);
            expect(warnings[0].code).to.equal('ERR_EMCY_NOT_SENT');
            expect(warnings[0].module).to.equal('Emcy');
        });

        it('should emit an exception of a module as an error', function () {
            const fault = new Error('bad frame');
            device.time.receive = () => {
                throw fault;
            };

            const message = { id: 0x000, data: Buffer.from([1, 0]) };
            const other = { id: 0x123, data: Buffer.alloc(0) };

            // With no listener the exception is thrown.
            expect(() => device.receive(other)).to.throw(fault);

            const errors = [];
            device.on('error', (error) => errors.push(error));
            device.receive(other);

            expect(errors).to.have.lengthOf(1);
            expect(errors[0]).to.equal(fault);
            expect(errors[0].module).to.equal('Time');

            // The other modules still get their messages.
            device.receive(message);
            expect(device.state).to.equal(NmtState.OPERATIONAL);
        });

        it('should emit an exception of a reset as an error', async function () {
            const error = waitFor(device, 'error');

            // The device cannot start again after the reset.
            const fault = new Error('bad start');
            device.emcy.start = () => {
                throw fault;
            };

            device.nmt.sendInternalCommand(NmtCommand.RESET_COMMUNICATION);

            expect(await error).to.equal(fault);
            expect(fault.module).to.equal('Device');
        });
    });

    describe('Values', function () {
        let device;

        beforeEach(function () {
            device = createDevice({ nodeId: 0xA });
            device.od.addEntry(0x2000, {
                parameterName: 'Speed',
                dataType: DataType.INTEGER16,
            });

            device.od.addEntry(0x2001, {
                parameterName: 'Limits',
                objectType: ObjectType.ARRAY,
            });

            device.od.addSubEntry(0x2001, 1, {
                parameterName: 'Low',
                dataType: DataType.UNSIGNED16,
            });
        });

        it('should access an entry by index and sub-index', function () {
            // The address of data is the index and the sub-index
            // (CiA 301). Sub-index 0 of a VAR is the entry.
            device.od.setValue(0x2000, 0, -2);
            expect(device.od.getValue(0x2000)).to.equal(-2);
            expect(device.od.getValue(0x2000, 0)).to.equal(-2);
            expect(device.od.getRaw(0x2000))
                .to.deep.equal(Buffer.from([0xFE, 0xFF]));

            device.od.setRaw(0x2000, 0, Buffer.from([0x01, 0x02]));
            expect(device.od.getValue(0x2000)).to.equal(0x201);
        });

        it('should access a sub-entry', function () {
            device.od.setValue(0x2001, 1, 0x1234);
            expect(device.od.getValue(0x2001, 1)).to.equal(0x1234);
            expect(device.od.getRaw(0x2001, 1))
                .to.deep.equal(Buffer.from([0x34, 0x12]));

            device.od.setRaw(0x2001, 1, Buffer.from([0x01, 0x02]));
            expect(device.od.getValue(0x2001, 1)).to.equal(0x201);

            // Sub-index 0 of an ARRAY is the highest sub-index.
            expect(device.od.getValue(0x2001)).to.equal(1);
        });

        it('should give the same access on the object dictionary', function () {
            const updates = record(device.od, 'update');

            device.od.setValue(0x2000, 0, 5);
            device.od.setValue(0x2001, 1, 6);

            expect(device.od.getValue(0x2000)).to.equal(5);
            expect(device.od.getValue(0x2001, 1)).to.equal(6);

            // One event for each object that changed
            expect(updates.map((obj) => [obj.index, obj.subIndex]))
                .to.deep.equal([[0x2000, null], [0x2001, 1]]);
        });

        it('should not take a name or a call that has no sub-index', function () {
            // In version 6 the value was the second argument.
            expect(() => device.od.setValue(0x2000, 5)).to.throw(TypeError);
            expect(() => device.od.setRaw(0x2000, Buffer.alloc(2)))
                .to.throw(TypeError);
            expect(() => device.od.setScale(0x2000, 2)).to.throw(TypeError);

            expect(() => device.od.getValue('Speed')).to.throw(TypeError);
            expect(() => device.od.setValue('Speed', 0, 1)).to.throw(TypeError);
        });

        it('should apply the scale factor to a value', function () {
            device.od.setScale(0x2000, 0, 0.5);
            device.od.setValue(0x2000, 0, 10);

            expect(device.od.getScale(0x2000)).to.equal(0.5);
            expect(device.od.getValue(0x2000)).to.equal(10);
            expect(device.od.getRaw(0x2000).readInt16LE()).to.equal(20);

            device.od.setScale(0x2001, 1, 10);
            device.od.setRaw(0x2001, 1, Buffer.from([3, 0]));

            expect(device.od.getScale(0x2001, 1)).to.equal(10);
            expect(device.od.getValue(0x2001, 1)).to.equal(30);
        });

        it('should throw if the entry does not exist', function () {
            expect(() => device.od.getValue(0x3000)).to.throw(EdsError);
            expect(() => device.od.setValue(0x3000, 0, 1)).to.throw(EdsError);
            expect(() => device.od.getRaw(0x3000)).to.throw(EdsError);
            expect(() => device.od.setRaw(0x3000, 0, Buffer.alloc(1)))
                .to.throw(EdsError);
            expect(() => device.od.getValue(0x2001, 9)).to.throw(EdsError);
            expect(() => device.od.setValue(0x2001, 9, 1)).to.throw(EdsError);
            expect(() => device.od.getValue(0x2000, 1)).to.throw(EdsError);
        });
    });

    describe('mapRemoteNode', function () {
        let local;
        let remote;

        beforeEach(function () {
            [local, remote] = createBus(0xB, 0xA);

            remote.od.setEmcyCobId(0x8A);
            remote.od.setHeartbeatProducerTime(5);
            remote.od.addSdoServerParameter(local.nodeId, 0x58A, 0x60A);
            remote.od.setDeviceName('Remote device');

            const obj2000 = remote.od.addEntry(0x2000, {
                parameterName: 'Byte',
                dataType: DataType.UNSIGNED8,
            });

            remote.od.addEntry(0x2001, {
                parameterName: 'Record',
                objectType: ObjectType.RECORD,
            });

            remote.od.addSubEntry(0x2001, 1, {
                parameterName: 'First',
                dataType: DataType.UNSIGNED8,
            });

            const obj2001sub2 = remote.od.addSubEntry(0x2001, 2, {
                parameterName: 'Second',
                dataType: DataType.UNSIGNED16,
            });

            remote.od.addTransmitPdo({
                cobId: 0x18A,
                dataObjects: [obj2000, obj2001sub2],
            });
        });

        /**
         * Start the two devices and enter NmtState.OPERATIONAL.
         */
        function startAll() {
            for (const device of [local, remote]) {
                device.start();
                device.nmt.sendInternalCommand(NmtCommand.ENTER_OPERATIONAL);
            }
        }

        it('should consume the heartbeat of the remote node', async function () {
            local.mapRemoteNode({ nodeId: remote.nodeId, od: remote.od });

            // The consumer time is longer than the producer time.
            const [consumer] = local.od.getHeartbeatConsumers();
            expect(consumer.nodeId).to.equal(remote.nodeId);
            expect(consumer.heartbeatTime).to.be.above(5);

            const heartbeat = waitFor(local.nmt, 'heartbeatEvent');
            startAll();

            expect((await heartbeat).nodeId).to.equal(remote.nodeId);
        });

        it('should consume the emergencies of the remote node', async function () {
            local.mapRemoteNode({ nodeId: remote.nodeId, od: remote.od });
            startAll();

            const emergency = waitFor(local.emcy, 'emergency');
            remote.emcy.write(EmcyType.GENERIC_ERROR);

            expect((await emergency).em.code).to.equal(EmcyType.GENERIC_ERROR);
        });

        it('should be an SDO client of the remote node', async function () {
            local.mapRemoteNode({ nodeId: remote.nodeId, od: remote.od });
            startAll();

            const name = await local.sdoClient.upload({
                nodeId: remote.nodeId,
                index: 0x1008,
                dataType: DataType.VISIBLE_STRING,
                timeout: 1000,
            });

            expect(name).to.equal('Remote device');
        });

        it('should receive the TPDOs of the remote node', async function () {
            local.mapRemoteNode({ nodeId: remote.nodeId, od: remote.od });
            startAll();

            // Each change sends a PDO. Wait for the one with both values.
            const received = waitFor(local.pdo, 'pdo',
                (pdo) => pdo.dataObjects[0].value === 0x56);

            remote.od.setValue(0x2001, 2, 0x1234);
            remote.od.setValue(0x2000, 0, 0x56);

            const pdo = await received;
            expect(pdo.cobId).to.equal(0x18A);
            expect(pdo.dataObjects.map((obj) => obj.value))
                .to.deep.equal([0x56, 0x1234]);

            // The data objects are copies in the local object dictionary.
            for (const obj of pdo.dataObjects) {
                expect(local.od.getEntry(obj.index)).to.exist;
                expect(obj.index).to.be.at.least(0x2000);
            }
        });

        it('should put the PDO data objects at dataStart', function () {
            local.mapRemoteNode({
                nodeId: remote.nodeId,
                od: remote.od,
                dataStart: 0x4000,
            });

            const [rpdo] = local.od.getReceivePdos();
            expect(rpdo.dataObjects.map((obj) => obj.key))
                .to.deep.equal(['4000', '4001sub2']);

            // The indexes below 0x2000 are not for application data.
            expect(() => createDevice({ nodeId: 0xC }).mapRemoteNode({
                nodeId: remote.nodeId,
                od: remote.od,
                dataStart: 0x1FFF,
            })).to.throw(RangeError);
        });

        it('should skip the parts that the arguments exclude', function () {
            local.mapRemoteNode({
                nodeId: remote.nodeId,
                od: remote.od,
                skipEmcy: true,
                skipNmt: true,
                skipSdo: true,
                skipPdo: true,
            });

            expect(local.od.getEmcyConsumers()).to.be.empty;
            expect(local.od.getHeartbeatConsumers()).to.be.empty;
            expect(local.od.getSdoClientParameters()).to.be.empty;
            expect(local.od.getReceivePdos()).to.be.empty;
        });

        it('should require the node-ID of the remote node', function () {
            expect(() => local.mapRemoteNode({ od: remote.od }))
                .to.throw(TypeError);

        });

        it('should map more than one remote node', async function () {
            const other = createDevice({ nodeId: 0xC });
            connect(other, local);

            other.od.setHeartbeatProducerTime(5);
            other.od.addTransmitPdo({
                cobId: 0x18C,
                dataObjects: [other.od.addEntry(0x2000, {
                    parameterName: 'Byte',
                    dataType: DataType.UNSIGNED8,
                })],
            });

            local.mapRemoteNode({ nodeId: remote.nodeId, od: remote.od });
            local.mapRemoteNode({ nodeId: other.nodeId, od: other.od });

            expect(local.od.getHeartbeatConsumers().map((c) => c.nodeId))
                .to.deep.equal([remote.nodeId, other.nodeId]);

            startAll();
            other.start();
            other.nmt.sendInternalCommand(NmtCommand.ENTER_OPERATIONAL);

            const received = waitFor(local.pdo, 'pdo');
            other.od.setValue(0x2000, 0, 3);

            const pdo = await received;
            expect(pdo.cobId).to.equal(0x18C);
            expect(pdo.dataObjects[0].value).to.equal(3);
        });
    });

    describe('configureRemoteNode', function () {
        let local;
        let remote;

        beforeEach(function () {
            [local, remote] = createBus(0xB, 0xA);

            local.od.addSdoClientParameter(remote.nodeId, 0x60A, 0x58A);
            remote.od.addSdoServerParameter(local.nodeId, 0x58A, 0x60A);
            remote.od.setHeartbeatProducerTime(0);

            const obj2000 = remote.od.addEntry(0x2000, {
                parameterName: 'First',
                dataType: DataType.UNSIGNED8,
                accessType: AccessType.READ_WRITE,
            });

            remote.od.addEntry(0x2001, {
                parameterName: 'Second',
                dataType: DataType.UNSIGNED8,
                accessType: AccessType.READ_WRITE,
            });

            // The default values go to the file.
            remote.od.addTransmitPdo(
                { cobId: 0x18A, dataObjects: [obj2000] },
                { saveDefault: true });

            local.start();
            remote.start();
        });

        /**
         * Make the object dictionary of a DCF file for the remote node.
         *
         * @param {Array<Array>} values - the ParameterValue of each
         * object, as [index, sub-index or null, text].
         * @returns {ObjectDictionary} the object dictionary.
         */
        function dcf(values) {
            const model = remote.od.toModel();
            for (const [index, subIndex, text] of values) {
                const entry = (subIndex === null)
                    ? model.objects[index]
                    : model.objects[index].subObjects[subIndex];

                entry.parameterValue = text;
            }

            return new ObjectDictionary(model);
        }

        /**
         * Configure the remote node with a long SDO time-out.
         *
         * @param {ObjectDictionary} od - object dictionary of the DCF file.
         * @returns {Promise} resolves when the configuration ends.
         */
        function configure(od) {
            return local.configureRemoteNode(
                { nodeId: remote.nodeId, od, timeout: 1000 });
        }

        it('should download each ParameterValue', async function () {
            const od = dcf([[0x1017, null, '500'], [0x2000, null, '7']]);

            // The file has only a default value for this object.
            remote.od.setValue(0x2001, 0, 3);

            await configure(od);
            expect(remote.od.getValue(0x1017)).to.equal(500);
            expect(remote.od.getValue(0x2000)).to.equal(7);
            expect(remote.od.getValue(0x2001)).to.equal(3);
        });

        it('should change a PDO mapping while the PDO is not valid', async function () {
            const od = dcf([[0x1A00, 1, '0x20010008']]);
            const sent = record(local, 'message');

            await configure(od);

            // The SDO download requests, as [index, sub-index, value].
            const requests = sent
                .filter((m) => m.id === 0x60A && (m.data[0] >> 5) === 1)
                .map((m) => [m.data.readUInt16LE(1), m.data[3],
                    m.data.readUInt32LE(4)]);

            // The first request deletes the PDO, and the last request
            // creates it again.
            expect(requests[0]).to.deep.equal([0x1800, 1, 0x8000018A]);
            expect(requests.at(-1)).to.deep.equal([0x1800, 1, 0x18A]);

            const [pdo] = remote.od.getTransmitPdos();
            expect(pdo.dataObjects.map((obj) => obj.index))
                .to.deep.equal([0x2001]);
        });

        it('should keep its values if the node-ID changes', async function () {
            // The COB-ID of the PDO follows the node-ID.
            remote.od.removeTransmitPdo(0x18A);
            remote.od.addTransmitPdo({
                cobId: '$NODEID+0x180',
                dataObjects: [remote.od.getEntry(0x2000)],
            });

            const od = dcf([[0x1A00, 1, '0x20010008']]);
            const sent = record(local, 'message');

            // A second node of the same type uses the object dictionary
            // while the downloads are in progress.
            const done = configure(od);
            od.nodeId = 0xC;
            await done;

            const cobIds = sent
                .filter((m) => m.id === 0x60A && (m.data[0] >> 5) === 1
                    && m.data.readUInt16LE(1) === 0x1800 && m.data[3] === 1)
                .map((m) => m.data.readUInt32LE(4));

            expect(cobIds).to.deep.equal([0x8000018A, 0x18A]);
        });

        it('should stop at a download that the remote node aborts', async function () {
            const od = dcf([[0x2001, null, '9']]);
            remote.od.getEntry(0x2001).accessType = AccessType.READ_ONLY;

            const error = await configure(od).then(() => null, (e) => e);
            expect(error).to.be.an.instanceof(SdoError);
            expect(error.code).to.equal(SdoCode.READ_ONLY);
        });
    });
});
