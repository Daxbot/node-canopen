#!/usr/bin/env node

/* eslint no-console: "off" */

/**
 * Peer for test D (python PDO master) and test J (python NodeScanner).
 *
 * The device has four TPDOs and two RPDOs. The python script reads and
 * changes their configuration with SDO, and sends the NMT start command.
 * The script writes the dictionary to OUT/node_pdo.eds.
 *
 *   TPDO1  0x180+N  type 254, event timer 200 ms   Counter (U8), Word (U16)
 *   TPDO2  0x280+N  type 2 (every 2nd SYNC)        Down (I32)
 *   TPDO3  0x380+N  type 0 (acyclic)               Float (REAL32)
 *   TPDO4  0x480+N  type 254                       Rx U8, Rx U16, Rx I32
 *   RPDO1  0x200+N  type 254                       Rx U8, Rx U16
 *   RPDO2  0x300+N  type 254                       Rx I32
 *
 * The values change on timers: Counter, Word and Flag A every 100 ms,
 * Down every 20 ms, and Float every 300 ms.
 *
 * Usage: pdo_node.js
 */

const { AccessType, DataType } = require('../../index.js');
const { openDevice, writeEds, runUntilStopped } = require('../common');

const nodeId = 0x0A;
const masterId = 0x0B;

const { device, close } = openDevice({ nodeId });
const od = device.od;
od.addSdoServerParameter(masterId, 0x580 | nodeId, 0x600 | nodeId,
    { saveDefault: true });

/**
 * Add a mappable VAR entry.
 *
 * @param {number} index - index.
 * @param {string} parameterName - name.
 * @param {DataType} dataType - data type.
 * @param {*} defaultValue - default value.
 * @returns {object} the DataObject.
 */
function addVar(index, parameterName, dataType, defaultValue) {
    return od.addEntry(index, {
        parameterName,
        dataType,
        accessType: AccessType.READ_WRITE,
        pdoMapping: true,
        defaultValue,
    });
}

const counter = addVar(0x2000, 'Counter', DataType.UNSIGNED8, 0);
const word = addVar(0x2001, 'Word', DataType.UNSIGNED16, 0x1234);
const down = addVar(0x2002, 'Down', DataType.INTEGER32, 1000000);
const float = addVar(0x2003, 'Float', DataType.REAL32, 0.5);
addVar(0x2004, 'Flag A', DataType.BOOLEAN, false);
addVar(0x2005, 'Flag B', DataType.BOOLEAN, false);
const rxU8 = addVar(0x2100, 'Rx U8', DataType.UNSIGNED8, 0);
const rxU16 = addVar(0x2101, 'Rx U16', DataType.UNSIGNED16, 0);
const rxI32 = addVar(0x2102, 'Rx I32', DataType.INTEGER32, 0);
addVar(0x2104, 'Rx flag A', DataType.BOOLEAN, false);
addVar(0x2105, 'Rx flag B', DataType.BOOLEAN, false);

const save = { saveDefault: true };
od.addTransmitPdo({
    cobId: '$NODEID+0x180',
    transmissionType: 254,
    eventTime: 200,
    dataObjects: [counter, word],
}, save);
od.addTransmitPdo({
    cobId: '$NODEID+0x280',
    transmissionType: 2,
    dataObjects: [down],
}, save);
od.addTransmitPdo({
    cobId: '$NODEID+0x380',
    transmissionType: 0,
    dataObjects: [float],
}, save);
od.addTransmitPdo({
    cobId: '$NODEID+0x480',
    transmissionType: 254,
    dataObjects: [rxU8, rxU16, rxI32],
}, save);
od.addReceivePdo({
    cobId: '$NODEID+0x200',
    transmissionType: 254,
    dataObjects: [rxU8, rxU16],
}, save);
od.addReceivePdo({
    cobId: '$NODEID+0x300',
    transmissionType: 254,
    dataObjects: [rxI32],
}, save);

writeEds(od, 'node_pdo.eds');

let tick = 0;
const timers = [
    setInterval(() => {
        tick += 1;
        device.od.setValue(0x2000, 0, tick & 0xFF);
        device.od.setValue(0x2001, 0, 0x1234 + (tick % 0xCC));
        device.od.setValue(0x2004, 0, (tick & 1) === 1);
    }, 100),
    setInterval(() => {
        device.od.setValue(0x2002, 0, device.od.getValue(0x2002, 0) - 1);
    }, 20),
    setInterval(() => {
        device.od.setValue(0x2003, 0, device.od.getValue(0x2003, 0) + 0.25);
    }, 300),
];

device.start();
console.log('READY pdo_node');

runUntilStopped(() => {
    timers.forEach(clearInterval);
    close();
});
