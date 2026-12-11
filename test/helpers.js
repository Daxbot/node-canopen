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
 * @param {...number} ids - node-IDs.
 * @returns {Array<Device>} the new devices.
 */
function createBus(...ids) {
    const devices = ids.map((nodeId) => createDevice({ nodeId }));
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
 * Wait until an event occurs a number of times.
 *
 * @param {object} emitter - event source.
 * @param {string} eventName - name of the event.
 * @param {number} count - number of events to wait for.
 * @param {Function} [filter] - ignore events that do not pass.
 * @returns {Promise<Array>} the first argument of each event.
 */
function waitForCount(emitter, eventName, count, filter) {
    const events = [];
    return waitFor(emitter, eventName, (...args) => {
        if (filter && !filter(...args))
            return false;

        events.push(args[0]);
        return events.length >= count;
    }).then(() => events);
}

/**
 * Wait until a device sends a number of heartbeat messages.
 *
 * Use the heartbeat as a clock when a test must show that a timer of the
 * library did not fire. A fixed delay can be too short on a busy machine,
 * but the heartbeat is late by the same amount as the timer.
 *
 * @param {Device} device - device that produces the heartbeat.
 * @param {number} count - number of heartbeat messages to wait for.
 * @returns {Promise<Array>} the heartbeat messages.
 */
function heartbeats(device, count) {
    return waitForCount(device, 'message', count,
        (m) => m.id === 0x700 + device.nodeId && !m.rtr);
}

module.exports = {
    expect,
    connect,
    createBus,
    createDevice,
    stopAll,
    waitFor,
    waitForCount,
    heartbeats,
    settle,
    record,
};
