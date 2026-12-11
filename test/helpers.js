/**
 * @file Shared helpers for the tests.
 */

const chai = require('chai');
const chaiAsPromised = require('chai-as-promised');
const { Device } = require('../index');

chai.use(chaiAsPromised);
const expect = chai.expect;

const created = [];

// The number of messages that are on a bus and not yet received.
let pending = 0;

/**
 * Connect devices together to simulate a CAN bus.
 *
 * A message that one device sends is received by all the other devices, but
 * not by the sender.
 *
 * @param {...Device} devices - devices to connect.
 * @returns {Array<object>} every message sent on the bus.
 */
function connect(...devices) {
    const log = [];
    for (const sender of devices) {
        sender.addListener('message', (m) => {
            log.push(m);
            pending += 1;
            setImmediate(() => {
                pending -= 1;
                for (const receiver of devices) {
                    if (receiver !== sender)
                        receiver.receive(m);
                }
            });
        });
    }

    return log;
}

/**
 * Create devices that share a bus.
 *
 * @param {...number} ids - device identifiers.
 * @returns {Array<Device>} the new devices.
 */
function createBus(...ids) {
    const devices = ids.map((id) => createDevice({ id }));
    connect(...devices);
    return devices;
}

/**
 * Create a device that stopAll() will stop.
 *
 * @param {object} args - Device arguments.
 * @returns {Device} the new device.
 */
function createDevice(args) {
    const device = new Device(args);
    created.push(device);
    return device;
}

/**
 * Stop every device that createDevice() or createBus() made, so that no
 * timers stay active after a test. Call this from afterEach().
 */
function stopAll() {
    for (const device of created.splice(0))
        device.stop();
}

/**
 * Wait for an event.
 *
 * @param {object} emitter - event source.
 * @param {string} eventName - name of the event.
 * @param {Function} [filter] - ignore events that do not pass.
 * @returns {Promise<*>} the first event argument.
 */
function waitFor(emitter, eventName, filter) {
    return new Promise((resolve) => {
        const listener = (...args) => {
            if (filter && !filter(...args))
                return;

            emitter.removeListener(eventName, listener);
            resolve(args[0]);
        };

        emitter.addListener(eventName, listener);
    });
}

/**
 * Wait until every bus that connect() made is idle. Use this when a test
 * must know that no more messages will come.
 *
 * A device that waits on a timer is not seen. This includes a heartbeat, an
 * inhibit time and an SDO block transfer. Wait for an event in those cases.
 *
 * @returns {Promise} resolves when no message is on a bus.
 */
function settle() {
    return new Promise((resolve) => {
        const check = () => {
            if (pending > 0)
                setImmediate(check);
            else
                resolve();
        };

        setImmediate(check);
    });
}

/**
 * Record the events of an emitter in a list.
 *
 * @param {object} emitter - event source.
 * @param {string} eventName - name of the event.
 * @returns {Array} the first argument of each event so far.
 */
function record(emitter, eventName) {
    const events = [];
    emitter.addListener(eventName, (arg) => events.push(arg));
    return events;
}

/**
 * Collect the events that occur during a period of time.
 *
 * @param {object} emitter - event source.
 * @param {string} eventName - name of the event.
 * @param {number} ms - how long to listen.
 * @returns {Promise<Array>} the first argument of each event.
 */
async function collect(emitter, eventName, ms) {
    const events = [];
    const listener = (arg) => events.push(arg);

    emitter.addListener(eventName, listener);
    await sleep(ms);
    emitter.removeListener(eventName, listener);

    return events;
}

/**
 * Wait for some time.
 *
 * @param {number} ms - time in milliseconds.
 * @returns {Promise} resolves after the time.
 */
function sleep(ms) {
    return new Promise((resolve) => {
        setTimeout(resolve, ms);
    });
}

module.exports = exports = {
    expect,
    connect,
    createBus,
    createDevice,
    stopAll,
    waitFor,
    settle,
    record,
    collect,
    sleep,
};
