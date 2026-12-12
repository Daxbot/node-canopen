const odCreation = require('./od/od_creation');
const edsDevice = require('./eds/eds_device');
const edsRemote = require('./eds/eds_remote');
const emcyConsumer = require('./emcy/emcy_consumer');
const emcyProducer = require('./emcy/emcy_producer');
const lssFastscan = require('./lss/lss_fastscan');
const lssGlobal = require('./lss/lss_global');
const lssSlave = require('./lss/lss_slave');
const nmtConsumer = require('./nmt/nmt_consumer');
const nmtMaster = require('./nmt/nmt_master');
const nmtProducer = require('./nmt/nmt_producer');
const nmtSlave = require('./nmt/nmt_slave');
const pdoConsumer = require('./pdo/pdo_consumer');
const pdoProducer = require('./pdo/pdo_producer');
const sdoClient = require('./sdo/basic/sdo_client');
const sdoServer = require('./sdo/basic/sdo_server');
const fileRead = require('./sdo/file_transfer/file_read');
const fileServer = require('./sdo/file_transfer/file_server');
const fileWrite = require('./sdo/file_transfer/file_write');
const storageClient = require('./storage/storage_client');
const storageDevice = require('./storage/storage_device');
const syncConsumer = require('./sync/sync_consumer');
const syncProducer = require('./sync/sync_producer');
const timeConsumer = require('./time/time_consumer');
const timeProducer = require('./time/time_producer');

module.exports = {
    odCreation,
    edsDevice,
    edsRemote,
    emcyConsumer,
    emcyProducer,
    lssFastscan,
    lssGlobal,
    lssSlave,
    nmtConsumer,
    nmtMaster,
    nmtProducer,
    nmtSlave,
    pdoConsumer,
    pdoProducer,
    sdoClient,
    sdoServer,
    fileRead,
    fileServer,
    fileWrite,
    storageClient,
    storageDevice,
    syncConsumer,
    syncProducer,
    timeConsumer,
    timeProducer,
};
