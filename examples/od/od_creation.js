#!/usr/bin/env node

const { Eds, parseEds, serializeEds } = require('canopen-eds');
const { serializeXdd } = require('canopen-xdd');
const { ObjectDictionary, ObjectType, DataType } = require('../../index');
const os = require('os');
const fs = require('fs');

/* eslint no-console: "off" */

/**
 * Object dictionary creation example.
 *
 * This example shows how to create a new object dictionary, add entries, and
 * save it to disk as an EDS file and as an XDD file.
 *
 * @param {boolean} cleanup - if true, then remove the created files.
 */
function main(cleanup=false) {
    // Use canopen-eds to set the file and device info
    let od = new ObjectDictionary(new Eds({
        fileName: 'example.eds',
        description: 'An example EDS file',
        createdBy: os.userInfo().username,
    }));

    // Add objects manually ...
    od.addEntry(0x1016, {
        parameterName: 'Consumer heartbeat time',
        objectType: ObjectType.ARRAY
    });

    od.addSubEntry(0x1016, 1, {
        parameterName: 'Heartbeat consumer 1',
        dataType: DataType.UNSIGNED32,
        defaultValue: (0x3 << 16) | 10, // deviceId: 0x3, timeout: 10
    });

    // ... or use the helper methods
    od.addHeartbeatConsumer(0x4, 10, {
        parameterName: 'Heartbeat consumer 2',
        saveDefault: true,
    });

    // Write to disk
    const model = od.toModel();
    fs.writeFileSync('example.eds', serializeEds(model));
    fs.writeFileSync('example.xdd', serializeXdd(model));

    // Load from disk
    od = ObjectDictionary.fromFile('example.eds');
    console.log(od.getHeartbeatConsumers());

    // Or parse the text yourself
    od = new ObjectDictionary(parseEds(fs.readFileSync('example.eds', 'utf-8')));

    if(cleanup) {
        fs.unlinkSync('example.eds');
        fs.unlinkSync('example.xdd');
    }
}

module.exports = exports = main;

if (require.main === module)
    main();
