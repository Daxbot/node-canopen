const { expect } = require('chai');
const { Device, ObjectDictionary } = require('../../index');
const { Protocol } = require('../../source/protocol/protocol');

describe('Protocol', function () {
    it('should report a fault as an event', function () {
        const protocol = new Protocol(new ObjectDictionary());

        // A fault with no listener is not an error.
        protocol.reportFault(0x1000);

        const faults = [];
        protocol.addListener('fault', (fault) => faults.push(fault));
        protocol.reportFault(0x8210, Buffer.from([1]));

        expect(faults).to.deep.equal([
            { code: 0x8210, info: Buffer.from([1]) },
        ]);

        const cleared = [];
        protocol.addListener('faultCleared', (fault) => cleared.push(fault));
        protocol.clearFault(0x8210, Buffer.from([1]));
        expect(cleared).to.deep.equal(faults);
    });

    it('should end a fault when its last instance ends', function () {
        const protocol = new Protocol(new ObjectDictionary());
        const faults = [];
        const cleared = [];
        protocol.addListener('fault', (fault) => faults.push(fault));
        protocol.addListener('faultCleared', (fault) => cleared.push(fault));

        // A lost heartbeat of two nodes is one fault.
        protocol.reportFault(0x8130, Buffer.from([1]));
        protocol.reportFault(0x8130, Buffer.from([2]));
        expect(faults).to.have.lengthOf(1);

        protocol.clearFault(0x8130, Buffer.from([1]));
        expect(cleared).to.have.lengthOf(0);

        protocol.clearFault(0x8130, Buffer.from([2]));
        expect(cleared).to.have.lengthOf(1);
    });

    it('should report a warning as an event', function () {
        const protocol = new Protocol(new ObjectDictionary());
        const cause = new Error('cause');

        // A warning with no listener is not an error.
        protocol.reportWarning('ERR_TEST', 'test');

        const warnings = [];
        protocol.addListener('warning', (warning) => warnings.push(warning));
        protocol.reportWarning('ERR_TEST', 'test', cause);

        expect(warnings).to.have.lengthOf(1);
        expect(warnings[0]).to.be.an.instanceof(Error);
        expect(warnings[0].message).to.equal('test');
        expect(warnings[0].code).to.equal('ERR_TEST');
        expect(warnings[0].module).to.equal('Protocol');
        expect(warnings[0].cause).to.equal(cause);
    });

    it('should require an ObjectDictionary', function () {
        expect(() => new Protocol({})).to.throw(TypeError);
        expect(() => new Protocol(new ObjectDictionary())).to.not.throw();
    });

    const modules = [
        'emcy', 'lssMaster', 'lssSlave', 'nmt', 'pdo', 'sdoClient', 'sdoServer',
        'sync', 'time',
    ];

    for (const name of modules) {
        it(`should start and stop ${name} only once`, function () {
            const module = new Device({ nodeId: 0xA })[name];

            const events = [];
            module.on('start', () => events.push('start'));
            module.on('stop', () => events.push('stop'));

            expect(module.started).to.equal(false);

            module.start();
            module.start();
            expect(module.started).to.equal(true);

            module.stop();
            module.stop();
            expect(module.started).to.equal(false);

            expect(events).to.deep.equal(['start', 'stop']);
        });
    }
});
