# Migration Guide

This file tells you how to update code that uses node-canopen from one major
version to the next. The newest version comes first.

## Version 7 to 8

When you update from version 7 to version 8, make the changes in the list
that follows.

1. The `ERR_EMCY_NOT_SENT` warning has `module` set to `'Emcy'`, not
`'Device'`. The Emcy module now sends the emergency object of a fault, so it
is the source of the warning. Device still emits the warning, and
`device.emcy` now emits it too. If your code compares `warning.module` with
`'Device'` for this warning, compare it with `'Emcy'`.

2. If the SDO client is stopped, an SDO upload or download now fails with a
different error. The device stops the client in the NMT state stopped and
during a reset, because CiA 301 permits no SDO in these states. The promise
is now rejected with an SdoError that has the code `SdoCode.DEVICE_STATE`
(0x08000022). In version 7 it was rejected with an Error that has the code
`ERR_SDO_NOT_MAPPED`. If the client stops during a transfer, the transfer already got
`SdoCode.DEVICE_STATE`. `ERR_SDO_NOT_MAPPED` now means only that the SDO has
no SDO client parameter. If your code finds the stopped state from
`ERR_SDO_NOT_MAPPED`, compare the code with `SdoCode.DEVICE_STATE`.

3. `addSdoServerParameter()` gives object 0x1200 the form that CiA 301
defines. Object 0x1200 is the SDO of the predefined connection set, and it
serves any client. It now has only sub-index 1 (const) and sub-index 2 (read
only), so sub-index 0 is 2. Objects 0x1201 to 0x127F keep sub-index 3, the
node-ID of the SDO client. This changes the following:

  - A parameter that has a client node-ID other than 0 goes to the first
    free index from 0x1201. On a new object dictionary,
    `addSdoServerParameter(0x0A, 0x58A, 0x60A)` makes object 0x1201, which
    is SDO number 2. In version 7 it made object 0x1200, which is SDO
    number 1. If your code reads the object by its index or by its SDO
    number, use the index that `getSdoServerParameters()` gives.
  - `addSdoServerParameter()` with the option `index: 0x1200` and a node-ID
    other than 0 throws a RangeError. Give the node-ID 0, or use a
    different index.
  - An SDO client that writes sub-index 1 or 2 of object 0x1200 gets the
    abort code `SdoCode.READ_ONLY`. To keep the old access type, give the
    option `accessType`.
  - An EDS file that you save from the object dictionary has the new form of
    object 0x1200.

  The COB-IDs and the node-ID in `getSdoServerParameters()` did not change,
  and the SDO server answers on the same COB-IDs.

4. The emergency error code alone identifies a fault. The error info is only
data that the emergency object carries. This changes the following:

  - `device.clearFault(code)` ends the active fault of the application that
    has the code, whatever its info. It has no `options.info` argument. In
    version 7 the call had to give the same info as `raiseFault()`, or the
    fault stayed active.
  - While a fault is active, `device.raiseFault()` with the same code does
    nothing, also with a different info. In version 7 a different info
    made a second fault and sent a second emergency object. If one code
    reports more than one condition, give each condition its own code.
    Or, clear the fault only after the last condition ends.
  - A module that finds the same fault for more than one instance, for
    example a lost heartbeat of two nodes, sends one emergency object. After
    the last instance ends, the fault ends. In version 7 each node had its
    own fault and its own emergency object.
  - The `faultCleared` event of Device gives the info that the fault had
    when it started.

5. The Lss class is now two classes, as in CiA 305. `device.lssMaster` has
the LSS master services, and `device.lssSlave` is the LSS slave. There is
no `device.lss`.

  Old code                                | New code
  --------------------------------------- | ---------------------------------------------
  `device.lss.fastscan()`                 | `device.lssMaster.fastscan()`
  `device.lss.switchModeGlobal(mode)`     | `device.lssMaster.switchModeGlobal(mode)`
  `device.lss.configureNodeId(nodeId)`    | `device.lssMaster.configureNodeId(nodeId)`
  `device.lss.timeout`                    | `device.lssMaster.timeout`
  `device.lss.mode`                       | `device.lssSlave.mode`
  `device.lss.on('changeNodeId', ...)`    | `device.lssSlave.on('changeNodeId', ...)`

  All services, the `timeout` property and `changeTimeout()` are in
  `device.lssMaster`. The `mode` property, `setMode()` and the events
  `changeMode`, `changeNodeId`, `changeBitTiming`, `activateBitTiming` and
  `storeConfiguration` are in `device.lssSlave`. A warning from LSS has
  `module` set to `'LssMaster'` or `'LssSlave'`, not `'Lss'`. The
  `enableLss` argument of Device enables the LSS slave. The LSS master is
  always available.

6. Device has no `getValue()`, `setValue()`, `getRaw()`, `setRaw()`,
`getScale()` and `setScale()`. Call the same method of `device.od`.

  Old code                          | New code
  --------------------------------- | ------------------------------------
  `device.getValue(0x2000)`         | `device.od.getValue(0x2000)`
  `device.setValue(0x2000, 0, 1)`   | `device.od.setValue(0x2000, 0, 1)`

7. The names of version 6 do not throw a TypeError that gives the new name.
In version 7, `args.eds` and `args.id` of Device, `device.id`,
`device.sdo`, `args.id` of `mapRemoteNode()`, and `deviceId` and `serverId`
of the SDO client did this. Version 8 ignores an old argument name, and an
old property is undefined. Make sure that your code uses the names of
version 7 before you update.

8. The internal data of the protocol modules is private. These properties
had no documentation, but the TypeScript declarations showed them as public.
Each name now starts with `_`, and the declarations show it as private:

  - Nmt: `consumers`, `heartbeatTimer`.
  - Pdo: `receiveMap`, `transmitMap`, `eventTimers`, `inhibitTimers`,
    `syncTpdo`, `syncRpdo`, `syncData`, `rtrData`, `updateFlags`,
    `pendingWrites`, `activePdos`, `lengthFaults`.
  - SdoClient: `transfers`.
  - SdoServer: `transfers`.
  - Sync: `syncCounter`, `syncTimer`.

  The object of the `pdo` event has no `started` and `counter` properties.

9. `od.getHeartbeatConsumers()` and `nmt.getConsumerTime()` ignore an entry
of object 0x1016 that has a heartbeat time of 0. CiA 301 does not use such
an entry, and the NMT module already ignored it. In version 7,
`getHeartbeatConsumers()` gave the entry with `heartbeatTime: 0`, and
`getConsumerTime()` gave 0.

## Version 6 to 7

Version 7 uses the names and the service arguments of CiA 301 and CiA 305.
Where the standards give no rule, version 7 does what
[CANopenNode](https://github.com/CANopenNode/CANopenNode) does. Most of the
old names throw a TypeError that gives the new name.

When you update from version 6 to version 7, make the changes in the
sections that follow.

### Object dictionary

1. The Eds class moved to the
[canopen-eds](https://www.npmjs.com/package/canopen-eds) package. This
library now uses the ObjectDictionary class for the entries of a device. The
methods that get and set entries, for example `setHeartbeatProducerTime()`,
did not change.

2. Device takes `args.od` instead of `args.eds`, and has `device.od` instead
of `device.eds`. The protocol modules also have `od` instead of `eds`. There
is no alias for the old names. If you give `args.eds`, Device throws a
TypeError. `args.od` must be an ObjectDictionary. Device does not read a
file.

  Old code                                   | New code
  ------------------------------------------ | -------------------------------------------------------
  `new Device({ eds: 'device.eds' })`        | `new Device({ od: ObjectDictionary.fromFile('device.eds') })`
  `device.eds.setEmcyCobId(0x8A)`            | `device.od.setEmcyCobId(0x8A)`
  `Eds.fromFile('device.eds')`               | `ObjectDictionary.fromFile('device.eds')`
  `eds.save('device.eds')`                   | `fs.writeFileSync('device.eds', serializeEds(od.toModel()))`
  `eds.vendorName`                           | `od.deviceInfo.vendorName`

3. ObjectDictionary.fromFile() reads EDS files and XDD files, and also the
DCF and XDC files that configure a device. It selects the format from the
file extension. For an extension that it does not know, it reads a file that
starts with "<" as XDD, and other files as EDS.

4. ObjectDictionary keeps the file info and device info of the source file as
the plain objects `od.fileInfo` and `od.deviceInfo`. To change them with
setters, change a canopen-eds Eds, then make an ObjectDictionary from it.

5. ObjectDictionary.toModel() gives the default value of each entry, not its
current value. This is the same as Eds.save() in version 6. To change a
default value, give the `saveDefault` option to a setter.

6. Use DataObject.at(subIndex) to get a sub-entry. Bracket notation, for
example `entry[1]`, still works.

7. If an entry of the source file is not valid, ObjectDictionary throws an
EdsError. The error message starts with the index of the entry.

8. `od.keys()` and `od.entries()` give each index as a number, not as a hex
string. The iterators give the entries in the order of the index.

9. `od.getEntry(index)` takes only a number. To find entries by name, call
`od.findEntry(name)`. It gives an array, because a name can select more than
one entry.

10. A getter gives `undefined`, not `null`, for an object that does not
exist. Examples are `od.getSyncCobId()` and `od.getEmcyCobId()`.
`od.getSubEntry()` also gives `undefined` if the entry does not exist. It
does not throw.

11. The events for the SDO parameters have the names of the parameter
objects. In version 6, the event for a new SDO server parameter had the name
`newSdoClient`.

  Old event          | New event
  ------------------ | --------------------------
  `newSdoClient`     | `newSdoServerParameter`
  `removeSdoClient`  | `removeSdoServerParameter`
  `newSdoServer`     | `newSdoClientParameter`
  `removeSdoServer`  | `removeSdoClientParameter`

12. Two data types have a new value:
    - A TIME_DIFFERENCE value is a number of milliseconds, not a Date. If you
      write a Date to a TIME_DIFFERENCE entry, the entry throws a TypeError.
    - A UNICODE_STRING value is encoded as UTF-16LE, not UTF-8. CiA 301
      defines a UNICODE_STRING as an array of UNSIGNED16.

13. ObjectDictionary reads the values of an EDS file as CiA 306 gives them.
`entry.defaultValue` is a value of the data type, not the text of the file.
For example, `DefaultValue=0x10` gives the number 16, and
`DefaultValue=0102` on an OCTET_STRING gives a Buffer of 2 bytes. An integer
with a leading 0 is octal. A default value with $NODEID stays a string.

14. The default COB-IDs of `od.addSdoServerParameter()` are
`'$NODEID+0x580'` and `'$NODEID+0x600'`, from the predefined connection set.
Version 6 used 0x580 and 0x600 with no node-ID. A COB-ID that you give as a
number is still used as it is.

15. The value of sub-index 0 of an ARRAY or a RECORD comes from the file. In
version 6, the value was the highest sub-index if that was more. For a PDO
mapping parameter, sub-index 0 is the number of mapped objects, not the
highest sub-index. `od.toModel()` exports each sub-index that exists. In
version 6, it exported only the sub-indexes up to the value of sub-index 0.

### Node-ID

16. CiA 301 gives each device a node-ID. Version 7 uses the name `nodeId`
where version 6 used `id`, `deviceId` or `serverId`.

  Old code                                    | New code
  ------------------------------------------- | ----------------------------------------------
  `new Device({ id: 0xA })`                   | `new Device({ nodeId: 0xA })`
  `device.id`                                 | `device.nodeId`
  `device.mapRemoteNode({ id: 0xB, od })`     | `device.mapRemoteNode({ nodeId: 0xB, od })`
  `device.sdo.upload({ serverId: 0xB, ... })` | `device.sdoClient.upload({ nodeId: 0xB, ... })`
  `od.getHeartbeatConsumers()[0].deviceId`    | `od.getHeartbeatConsumers()[0].nodeId`
  `od.getSdoClientParameters()[0].deviceId`   | `od.getSdoClientParameters()[0].nodeId`
  `lss.on('changeDeviceId', ...)`             | `lss.on('changeNodeId', ...)`

### Device

17. Give Device a `send` function to connect it to the CAN bus. A listener
for the `message` event still works. If a device has no `send` function and
no listener, it drops the frames. It then emits one `warning` event with the
code `ERR_NO_TRANSPORT`.

    ```js
    const device = new Device({
        nodeId: 0xA,
        send: (message) => channel.send(message),
    });
    ```

18. The SDO client module is `device.sdoClient`, not `device.sdo`. The
`device.protocol` object is not available. Use the module properties, for
example `device.nmt`.

19. The accessors take the index and the sub-index, which is the address of
data in CiA 301. Sub-index 0 selects an entry that has no sub-entries. The
`Array` accessors are not available, and the accessors do not take a name.
`device.od` has the same six accessors.

  Old code                               | New code
  -------------------------------------- | --------------------------------------
  `device.setValue(0x2000, 5)`           | `device.setValue(0x2000, 0, 5)`
  `device.setValueArray(0x2001, 1, 5)`   | `device.setValue(0x2001, 1, 5)`
  `device.getValueArray(0x2001, 1)`      | `device.getValue(0x2001, 1)`
  `device.setRaw(0x2000, raw)`           | `device.setRaw(0x2000, 0, raw)`
  `device.setScale(0x2000, 0.5)`         | `device.setScale(0x2000, 0, 0.5)`
  `device.getValue('Speed')`             | `device.od.findEntry('Speed')[0].value`

20. The constructor does not start the layer setting services (LSS). Call
`device.start()`. A device that has no node-ID then starts only LSS, and
waits for an LSS master. This is the LSS init state of CiA 305. When the LSS
master sets the node-ID, call `device.start()` again to start the other
modules. If a device has no node-ID and LSS is not enabled, `device.start()`
throws an error with the code `ERR_NO_NODE_ID`.

21. The ObjectDictionary emits an `update` event when the value of an entry
or a sub-entry changes. You do not need a listener on each DataObject.
An RPDO that changes a value also emits the `update` event of the DataObject
and of the ObjectDictionary. In version 6, an RPDO emitted only the `pdo`
event. If an event-driven TPDO maps the same object, the device now sends
that TPDO when the RPDO changes the value.

### NMT

22. The NMT node control services take a node-ID, or 0 for all nodes. This
is the argument that CiA 301 defines. A call with no argument throws a
TypeError. To change only the state of the device itself, call
`sendInternalCommand()`. A command for the node-ID of the device itself, or
for all nodes, changes the state of the device and also goes to the bus.

  Old code                             | New code
  ------------------------------------ | ---------------------------------------------------------------
  `device.nmt.startNode()`             | `device.nmt.sendInternalCommand(NmtCommand.ENTER_OPERATIONAL)`
  `device.nmt.stopNode()`              | `device.nmt.sendInternalCommand(NmtCommand.ENTER_STOPPED)`
  `device.nmt.enterPreOperational()`   | `device.nmt.sendInternalCommand(NmtCommand.ENTER_PRE_OPERATIONAL)`
  `device.nmt.resetNode()`             | `device.nmt.sendInternalCommand(NmtCommand.RESET_NODE)`
  `device.nmt.resetCommunication()`    | `device.nmt.sendInternalCommand(NmtCommand.RESET_COMMUNICATION)`

23. The `heartbeatEvent` event replaces the `heartbeat` event and the
`timeout` event. It has the parameters of the heartbeat event service of
CiA 301: `nodeId`, `state` and `reason`. It also has `nmtState`.

  Old code                                         | New code
  ------------------------------------------------ | -----------------------------------------------------------
  `nmt.on('heartbeat', ({ deviceId, state }) => ...)` | `nmt.on('heartbeatEvent', ...)` with `reason: 'stateChange'`. The NMT state is `nmtState`.
  `nmt.on('timeout', (deviceId) => ...)`           | `nmt.on('heartbeatEvent', ...)` with `reason: 'timeout'` and `state: 'occurred'`

    When the heartbeat comes back after a time-out, the event has
    `reason: 'timeout'` and `state: 'resolved'`. The new `bootUp` event
    reports the boot-up message of each node on the bus.

24. `nmt.getNodeState()` takes the node-ID, then the options. If no
heartbeat arrives, the promise rejects with the code `ERR_NMT_TIMEOUT`. It
does not resolve with `null`. If the node has no heartbeat consumer entry,
the promise rejects with the code `ERR_NMT_NO_CONSUMER`.

  Old code                                    | New code
  ------------------------------------------- | -------------------------------------------
  `nmt.getNodeState({ deviceId: 0xB, timeout: 50 })` | `nmt.getNodeState(0xB, { timeout: 50 })`
  `nmt.getNodeState(0xB, 50)`                 | `nmt.getNodeState(0xB, { timeout: 50 })`

### SDO

25. `upload()` and `download()` select the SDO with `nodeId`, or with
`sdoNumber`. The SDO number is the argument of the SDO services in CiA 301.
SDO number 1 uses the SDO client parameter object 0x1280. The results of
`od.getSdoClientParameters()` and `od.getSdoServerParameters()` have
`sdoNumber` and `index`.

26. An SDO upload of a new DOMAIN gives 0 bytes. In version 6, the upload
aborted with the code 0x08000024 (No data available).

27. If the SDO has no SDO client parameter object, the promise rejects with
the code `ERR_SDO_NOT_MAPPED`. If an argument is missing, the promise
rejects with a TypeError. Version 6 used a ReferenceError for both.

28. A `timeout` of 0 means that the transfer has no time-out. In version 6,
0 selected the default of 30 ms. To stop a transfer, give an AbortSignal in
`signal`. The SDO client then sends an abort to the SDO server.

### PDO

29. `pdo.write()` takes the PDO number, which is the argument of the PDO
write service in CiA 301. TPDO number 1 uses the parameter object 0x1800.
To select a TPDO by its COB-ID, give an object. If the TPDO is not mapped,
`pdo.write()` throws an error with the code `ERR_PDO_NOT_MAPPED`.

  Old code                 | New code
  ------------------------ | ---------------------------------------------
  `pdo.write(0x18A)`       | `pdo.write(1)` or `pdo.write({ cobId: 0x18A })`

30. The PDO objects of `od.getTransmitPdos()`, `od.getReceivePdos()` and
the `pdo` event have the PDO number in `pdoNumber`.

31. A synchronous RPDO (transmission type 0 to 240) writes its data to the
mapped objects at the next SYNC, as CiA 301 says. In version 6, it wrote the
data at once. To keep the old behavior, use the transmission type 254.

32. `od.addReceivePdo()` and `od.addTransmitPdo()` make a mapping parameter
with 8 sub-indexes, or one for each object if the PDO maps more than 8. A
master can then map more objects with SDO. The `mappingSize` option sets the
number of sub-indexes. If the PDO is synchronous and the object dictionary
has no 0x1005 (COB-ID SYNC), the methods add 0x1005 with the value 0x80.

33. The device answers a remote frame (RTR) for a TPDO if bit 30 of the
COB-ID of the TPDO is 0. A TPDO with the transmission type 252 or 253 is sent
only on a remote frame. In version 6, the device ignored remote frames. To
stop the answers, set bit 30 of the COB-ID. `pdo.request()` sends a remote
frame for an RPDO. The send function of the device must send the `rtr`
property of the frame.

34. A mapped object can start at any bit and have any bit length. In
version 6, each object started at a whole byte. Each item of the `mapping`
of a PDO has `bitOffset` and `bitLength`.

### EMCY, SYNC and TIME

35. `emcy.write()` takes the emergency error code, then the options. The
EmcyMessage constructor takes one object.

  Old code                                   | New code
  ------------------------------------------ | --------------------------------------------
  `emcy.write({ code, info })`               | `emcy.write(code, { info })`
  `emcy.write(code, info)`                   | `emcy.write(code, { info })`
  `new EmcyMessage(code, register, info)`    | `new EmcyMessage({ code, register, info })`

36. If the object dictionary does not enable the producer, `write()` throws
an Error with a code, not an EdsError. The codes are `ERR_EMCY_DISABLED`,
`ERR_SYNC_DISABLED` and `ERR_TIME_DISABLED`.

### LSS

37. The documentation uses the terms LSS master and LSS slave of CiA 305,
not LSS producer and LSS consumer.

38. The time-out of a service is an option, not a positional argument. To
change the default of 20 ms for all services, call
`lss.changeTimeout(ms)`.

  Old code                                         | New code
  ------------------------------------------------ | --------------------------------------------------
  `lss.inquireVendorId(50)`                        | `lss.inquireVendorId({ timeout: 50 })`
  `lss.configureNodeId(0x20, 50)`                  | `lss.configureNodeId(0x20, { timeout: 50 })`
  `lss.switchModeSelective({ ...address, timeout: 50 })` | `lss.switchModeSelective(address, { timeout: 50 })`
  `lss.switchModeSelective(vendorId, productCode, revisionNumber, serialNumber)` | `lss.switchModeSelective({ vendorId, productCode, revisionNumber, serialNumber })`

39. `lss.switchModeSelective()` resolves with no value, because the service
of CiA 305 has no result.

40. LssError has a string in `code`. The values are `ERR_LSS_TIMEOUT`,
`ERR_LSS_FAILURE`, `ERR_LSS_SCAN_FAILED` and `ERR_LSS_BUSY`. For a failure
that the LSS slave reports, `errorCode` and `specificErrorCode` have the
numbers from the response. In version 6, `code` and `info` had those
numbers.

41. The LSS master does one service at a time. If you start a second
service before the first one ends, the promise rejects with the code
`ERR_LSS_BUSY`.

42. `lss.fastscan()` waits the complete time-out for each message of the
scan, as CANopenNode does. In version 6, a scan continued at the first
response. With more than one unconfigured LSS slave on the bus, a late
response then made the scan fail. A complete scan sends approximately 130
messages, so it takes approximately 2.7 seconds with the default time-out.
To make a scan shorter, give the parts of the LSS address that you know.
You can also give the `skip` option, and then call
`lss.inquireLssAddress()`.

43. `lss.fastscan()` resolves with `null` if no LSS slave has the values
that you give. Version 6 rejected the promise. If no LSS slave confirms a
value that the scan found, the promise rejects with the code
`ERR_LSS_SCAN_FAILED`.

### Removed functions

44. Version 7 removes all functions, accessors and events that version 6
marked as deprecated. Before you update, run your code on version 6 and
remove each call that prints a DeprecationWarning. The table shows some
examples:

  Removed in version 7                 | Use instead
  ------------------------------------ | ----------------------------------------------
  `device.init()`                      | `device.start()`
  `device.on('pdo', ...)`, and the other Device events that `init()` enabled | `device.pdo.on('pdo', ...)`, and the events of the other protocol modules
  `device.setTransmitFunction(send)`   | `new Device({ send })`
  `device.mapEds(args)`                | `device.mapRemoteNode(args)`
  `device.dataObjects`, `od.dataObjects` | `od.entries()`, `od.values()`, `od.keys()`
  `device.sync.cobId = 0x80`           | `device.od.setSyncCobId(0x80)`
  `device.nmt.producerTime = 500`      | `device.od.setHeartbeatProducerTime(500)`
  `device.sdo.addServer(0x8B)`         | `device.od.addSdoClientParameter(0x8B)`
  `device.pdo.addTransmit(...)`        | `device.od.addTransmitPdo(...)`

### Package

45. Version 7 requires Node.js 18 or later.

46. The library has no native addon. The CRC of the SDO block transfer is
JavaScript, so the installation does not need a compiler.

47. The package has an `exports` field. `require('canopen')` is the only
entry point. A path into the package, for example
`require('canopen/source/device')`, does not work.

## Version 5 to 6

When updating from version 5 to version 6 be aware of the following changes:

1. Modifying the Eds via the protocol modules has been deprecated and the
preferred method is to use the new dedicated methods in the Eds class itself.
This change was made to allow configuration without needing to create
a Device object first. The following table is non-exhaustive and serves only
to illustrate the change:

  Old method                      | New method
  ------------------------------- | --------------------------------
  `device.emcy.cobId = 0x8A`      | `device.eds.setEmcyCobId(0x8A)`
  `device.nmt.producerTime = 500` | `device.eds.setHeartbeatProducerTime(500)`
  `device.sdo.addServer(0x8B)`    | `device.eds.addSdoClientParameter(0x8B)`
  `device.sync.generate = true`   | `device.eds.setSyncGenerationEnable(true)`

2. NMT state now matters. Prior to version 6 the NMT state was available, but
not used internally. The Device object is now aware of the NMT state and will
bring up and shutdown protocol objects as the state changes. If your PDOs are
not firing after the update make sure you are calling Nmt#startNode to switch
to NmtState.OPERATIONAL. This new behavior should only take effect upon calling
Device#start().

3. Events have been refactored and moved to their respective protocol modules.
Old events are still available, but will only fire if the Device#init() method
has been called.

4. The internal Eds array of DataObjects is now keyed from the hex index rather
than the decimal index to make debug printing less confusing. A getter with the
old indexing is provided so that iterating directly on Eds.dataObjects will
still work as expected, however you should switch to using the new iterator
methods (Eds.values(), Eds.entries(), Eds.keys()).

5. SDO client/server parameters will no longer assume you want to add the
node ID if you choose 0x580/0x600 for the SDO COB-IDs. As far as I can tell this
is not officially in the standard, but was a convienence added to some other
libraries.
