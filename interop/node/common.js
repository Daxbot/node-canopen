/* eslint no-console: "off" */

const fs = require('fs');
const path = require('path');
const { serializeEds } = require('canopen-eds');
const { Device } = require('../../index.js');

/** Folder for the files that the peers and the Python scripts share. */
const OUT = process.env.INTEROP_OUT || path.join(__dirname, '..', 'out');

/** SocketCAN interface that the peers use. */
const CHANNEL = process.env.INTEROP_CHANNEL || 'vcan0';

/**
 * Make a Device and connect it to the SocketCAN interface.
 *
 * @param {object} options - options for the Device constructor.
 * @returns {{ device: Device, close: function(): void }} the device, and a
 * function that stops the device and closes the interface.
 */
function openDevice(options) {
    const can = require('socketcan');
    const channel = can.createRawChannel(CHANNEL);
    const device = new Device({
        ...options,
        send: (m) => channel.send(m),
    });

    channel.addListener('onMessage', (m) => device.receive(m));
    channel.start();

    let closed = false;
    const close = () => {
        if (closed)
            return;
        closed = true;
        device.stop();
        channel.stop();
    };

    return { device, close };
}

/**
 * Write the object dictionary as an EDS file in the output folder.
 *
 * @param {object} od - dictionary.
 * @param {string} name - file name.
 * @returns {string} the path of the file.
 */
function writeEds(od, name) {
    fs.mkdirSync(OUT, { recursive: true });
    const file = path.join(OUT, name);
    fs.writeFileSync(file, serializeEds(od.toModel()));
    return file;
}

/**
 * Run until the process gets SIGTERM or SIGINT, or until seconds pass.
 *
 * @param {function(): void} close - called before the process exits.
 * @param {number} [seconds] - time limit.
 */
function runUntilStopped(close, seconds = 300) {
    const stop = () => {
        close();
        process.exit(0);
    };
    process.on('SIGTERM', stop);
    process.on('SIGINT', stop);
    setTimeout(stop, seconds * 1000).unref();
    // Keep the event loop alive while the peer waits for the bus.
    setInterval(() => {}, 1 << 30);
}

module.exports = { OUT, CHANNEL, openDevice, writeEds, runUntilStopped };
