const Device = require('./source/device');
const { DataObject, ObjectDictionary } = require('./source/object_dictionary');
const { ObjectType, AccessType, DataType, EdsError } = require('canopen-eds');

const {
    EmcyType,
    EmcyCode,
    EmcyMessage,
    LssError,
    LssMode,
    NmtCommand,
    NmtState,
    SdoCode,
    SdoError
} = require('./source/protocol');

const {
    calculateCrc,
    typeToRaw,
    rawToType,
    dateToTime,
    timeToDate
} = require('./source/functions');

module.exports = exports = {
    Device,
    DataObject,
    ObjectDictionary,
    EdsError,
    SdoError,
    SdoCode,
    EmcyMessage,
    EmcyCode,
    EmcyType,
    AccessType,
    DataType,
    LssError,
    LssMode,
    NmtCommand,
    NmtState,
    ObjectType,
    calculateCrc,
    typeToRaw,
    rawToType,
    dateToTime,
    timeToDate,
};
