# node-canopen

[![Tests](https://github.com/DaxBot/node-canopen/actions/workflows/test.yml/badge.svg?branch=main)](https://github.com/DaxBot/node-canopen/actions/workflows/test.yml)
[![Interop with python-canopen and CANopenNode](https://github.com/DaxBot/node-canopen/actions/workflows/interop.yml/badge.svg?branch=main)](https://github.com/DaxBot/node-canopen/blob/main/interop/README.md)

CANopen is the internationally standardized (EN 50325-4) CAN-based
higher-layer protocol for embedded control system. More information on CANopen
can be found on the [CiA site](http://www.can-cia.org/)

This library allows the manipulation of CANopen devices as defined in CiA 301.

## Migration Guide

To update from an earlier major version, read [MIGRATION.md](https://github.com/DaxBot/node-canopen/blob/main/MIGRATION.md).

## Documentation

Pre-built documentation for the latest release is available
[here](https://daxbot.github.io/node-canopen/).

Examples for each protocol are also available in the `examples` folder.

## Interoperability

Each push runs node-canopen against
[python-canopen](https://github.com/canopen-python/canopen) and
[CANopenNode](https://github.com/CANopenNode/CANopenNode) on a virtual CAN
bus. The tests cover SDO, NMT, PDO, SYNC, TIME, EMCY, LSS and EDS files. To
read about the tests and how to run them, see
[interop/README.md](https://github.com/DaxBot/node-canopen/blob/main/interop/README.md).

## TypeScript

The package includes TypeScript declarations. The TypeScript compiler makes
them from the JSDoc comments in the source when npm packs the package, so they
always agree with the code. The repository does not contain them.

To make the declarations in a clone of the repository, run `npm run types`.
The compiler writes them to the `types` folder. To make the declarations and
compile a test file against them, run `npm run test:types`.

## Device
The Device class represents a CANopen device and provides context for the
protocol objects as well as access methods for the manufacturer data fields.
It contains the ObjectDictionary and protocol objects.

The Device does not open a CAN interface. Give it a `send` function that
writes a CAN frame to the bus, and call `device.receive()` for each frame
that arrives. This example uses the
[socketcan](https://www.npmjs.com/package/socketcan) package:

```js
const can = require('socketcan');
const { Device, NmtCommand } = require('canopen');

const channel = can.createRawChannel('can0');
const device = new Device({
    nodeId: 0xA,
    send: (message) => channel.send(message),
});

channel.addListener('onMessage', (message) => device.receive(message));
channel.start();

// Send the boot-up message and enter NMT state pre-operational.
device.start();

// Enter NMT state operational.
device.nmt.sendInternalCommand(NmtCommand.ENTER_OPERATIONAL);
```

 OD Entry | Description                   | Supported
 -------- | ----------------------------- | ------------------------
  0x1000  | Device type                   | :x:
  0x1002  | Manufacturer status register  | :heavy_check_mark:
  0x1008  | Manufacturer device name      | :heavy_check_mark:
  0x1009  | Manufacturer hardware version | :heavy_check_mark:
  0x100A  | Manufacturer software version | :heavy_check_mark:
  0x1010  | Store parameters              | :heavy_check_mark:
  0x1011  | Restore default parameters    | :heavy_check_mark:

## ObjectDictionary
The ObjectDictionary class holds the entries of a CANopen device. It can load
an electronic data sheet (EDS) file as defined in CiA 306, or an XML device
description (XDD) file as defined in CiA 311. To write a file, give the output
of ObjectDictionary.toModel() to serializeEds() from
[canopen-eds](https://www.npmjs.com/package/canopen-eds) or to serializeXdd()
from [canopen-xdd](https://www.npmjs.com/package/canopen-xdd). A device
configuration file (DCF) loads in the same way: each object starts with its
ParameterValue, and the node-ID comes from the DeviceComissioning section.
To write each ParameterValue of a DCF file to a remote node with SDO, call
Device.configureRemoteNode().

To create an ARRAY whose elements are all the same, set `compactSubObj` in the
data for ObjectDictionary.addEntry(). Its value is the number of elements,
from 1 to 254. The value `true` means one element. From version 8.1.0,
addEntry() creates these elements, and a saved file contains each one in full:

```js
od.addEntry(0x2000, {
    parameterName: 'Gains',
    objectType: ObjectType.ARRAY,
    dataType: DataType.UNSIGNED16,
    defaultValue: 7,
    compactSubObj: 3,
});
```

To create or edit an EDS file, you can use the online editor here:
[node-canopen-editor](https://daxbot.github.io/node-canopen-editor/)

ObjectDictionary provides setters for many of the communication profile
objects that are defined in CiA 301. Most of the protocol objects require one
or more entries in the ObjectDictionary before they can function. Typically
the user will want to create or set those entries before calling
[Device.start()][1].

[1]: https://daxbot.github.io/node-canopen/Device.html#start

## Protocols

### Emergency - EMCY
The CANopen emergency protocol is used to indicate internal errors with a
CANopen device. Call [Emcy.write()][2] to produce an emergency object. If a
valid 'Emergency consumer object entry' is present, the Emcy module will emit
[event:emergency][3] when the matching COB-ID is consumed.

 OD Entry | Description               | Supported
 -------- | ------------------------- | ------------------------
  0x1001  | Error register            | :heavy_check_mark:
  0x1003  | Pre-defined error field   | :heavy_check_mark:
  0x1014  | COB_ID EMCY               | :heavy_check_mark:
  0x1015  | Inhibit time EMCY         | :heavy_check_mark:
  0x1028  | Emergency consumer object | :heavy_check_mark:
  0x1029  | Error behavior object     | :heavy_check_mark:

The Device uses only sub-index 1 (communication error) of object 0x1029. On
a heartbeat time-out or a life guarding error, the value selects the NMT
state that the device enters. If the object does not exist, a device in NMT
state operational enters NMT state pre-operational.

[2]: https://daxbot.github.io/node-canopen/Emcy.html#write
[3]: https://daxbot.github.io/node-canopen/Emcy.html#event:emergency

### Layer Setting Services - LSS
The CANopen layer setting services protocol lets an LSS master change the
node-ID and the bit rate of an LSS slave. You can then set up a network of
identical devices without DIP switches. The LSS master finds each LSS slave
by its LSS address, which is the content of the identity object (0x1018).

An LSS slave that has no node-ID starts only LSS when you call
[Device.start()][1]. The LSS master services are in `device.lssMaster`, and
the LSS slave is `device.lssSlave`. Call [LssMaster.fastscan()][13] to find
an LSS slave that has no node-ID, then call
[LssMaster.configureNodeId()][14].
When the LSS master switches the LSS slave back to the waiting state, the
device starts NMT with the new node-ID and sends the boot-up message.

The application owns the CAN channel and the storage. So the LSS slave
reports the bit timing and the store configuration services as the events
`changeBitTiming`, `activateBitTiming` and `storeConfiguration` of
`device.lssSlave`. If an
event has no listener, the LSS slave answers that it does not support the
service.

 OD Entry | Description             | Supported
 -------- | ----------------------- | ------------------------
  0x1018  | Identity object         | :heavy_check_mark:

Supported Features:
 - LSS master :heavy_check_mark:
 - LSS slave :heavy_check_mark:
   - Switch mode global and selective :heavy_check_mark:
   - Configure node-ID :heavy_check_mark:
   - Configure and activate bit timing :heavy_check_mark:
   - Store configuration :heavy_check_mark:
   - Inquire LSS address and node-ID :heavy_check_mark:
   - LSS identify remote slave :heavy_check_mark:
   - LSS identify non-configured remote slave :heavy_check_mark:
   - LSS Fastscan :heavy_check_mark:

[13]: https://daxbot.github.io/node-canopen/LssMaster.html#fastscan
[14]: https://daxbot.github.io/node-canopen/LssMaster.html#configureNodeId

### Network Management - NMT
The CANopen network management protocol is used to manipulate the state of
NMT consumer devices on the network and is responsible for the device heartbeat.
Heartbeat generation will begin automatically when 'Producer heartbeat time'
is set. If a 'Consumer heartbeat time' entry is present, then the Nmt module
emits [event:heartbeatEvent][5] when the NMT state of the heartbeat producer
changes, and when its heartbeat is lost.

The node control services, for example `Nmt.startNode(nodeId)`, command the
node with that node-ID. The node-ID 0 commands all nodes. To change only the
state of the device itself, call `Nmt.sendInternalCommand()`.

The device also supports node guarding, which some old devices use instead of
the heartbeat. The device answers each node guarding request (a remote frame
on 0x700 + node-ID) while 'Producer heartbeat time' is 0. If 'Guard time' and 'Life time factor' are not 0, the
Nmt module emits [event:lifeGuardingEvent][15] when the requests stop. To
guard a remote node, call [Nmt.startNodeGuarding()][16]. The Nmt module then
emits [event:nodeGuardingEvent][17]. Node guarding needs remote frames, so
the send function and the receive() calls must keep the `rtr` property of a
CAN frame.

 OD Entry | Description             | Supported
 -------- | ----------------------- | ------------------------
  0x100C  | Guard time              | :heavy_check_mark:
  0x100D  | Life time factor        | :heavy_check_mark:
  0x1016  | Consumer heartbeat time | :heavy_check_mark:
  0x1017  | Producer heartbeat time | :heavy_check_mark:

Supported Features:
 - Remote state changes :heavy_check_mark:
 - Heartbeat
   - Generation :heavy_check_mark:
   - Monitoring :heavy_check_mark:
 - Node guarding
   - Slave, with life guarding :heavy_check_mark:
   - Master :heavy_check_mark:
 - Command processing
    - State changes :heavy_check_mark:
    - Reset node :heavy_check_mark:
    - Reset communications :heavy_check_mark:

[4]: https://daxbot.github.io/node-canopen/Nmt.html#event:changeState
[5]: https://daxbot.github.io/node-canopen/Nmt.html#event:heartbeatEvent
[15]: https://daxbot.github.io/node-canopen/Nmt.html#event:lifeGuardingEvent
[16]: https://daxbot.github.io/node-canopen/Nmt.html#startNodeGuarding
[17]: https://daxbot.github.io/node-canopen/Nmt.html#event:nodeGuardingEvent

### Process Data Object - PDO
The CANopen process data object protocol is used for broadcasting data changes
with minimal overhead, similar to a more traditional CAN network architecture.
A mapped TPDO can be sent with the [Pdo.write()][6] method. Event driven TPDOs
will be sent automatically when the device is in NmtState.OPERATIONAL. The Pdo
module will emit [event:pdo][7] when a mapped RPDO is consumed.

 OD Entry        | Description                  | Supported
 --------------- | ---------------------------- | ------------------
 0x1400 - 0x15FF | RPDO communication parameter | :heavy_check_mark:
 0x1600 - 0x17FF | RPDO mapping parameter       | :heavy_check_mark:
 0x1800 - 0x19FF | TPDO communication parameter | :heavy_check_mark:
 0x1A00 - 0x1BFF | TPDO mapping parameter       | :heavy_check_mark:

[6]: https://daxbot.github.io/node-canopen/Pdo.html#write
[7]: https://daxbot.github.io/node-canopen/Pdo.html#event:pdo

### Service Data Object - SDO
The CANopen service data object protocol provides direct access to a device's
object dictionary. Call the [SdoClient.upload()][8] or [SdoClient.download()][9]
methods to initiate a transfer.

An SDO client stores the parameters of a device with a download of the
signature "save" to object 0x1010. A download of the signature "load" to
object 0x1011 restores the default values. The application owns the
storage, so the SDO server reports the commands as the events
`storeParameters` and `restoreDefaultParameters`. If an event has no
listener, the SDO server rejects the download. The `examples/storage`
folder has a device that stores its parameters in a DCF file.

 OD Entry        | Description          | Supported
 --------------- | -------------------- | --------------------
 0x1200 - 0x127F | SDO server parameter | :heavy_check_mark:
 0x1280 - 0x12FF | SDO client parameter | :heavy_check_mark:

[8]: https://daxbot.github.io/node-canopen/SdoClient.html#upload
[9]: https://daxbot.github.io/node-canopen/SdoClient.html#download

### Synchronization - SYNC
The CANopen sync protocol is used to synchronize actions between devices on the
network. If enabled, Sync message generation will begin automatically when
[Device.start()][1] is called. Sync will emit [event:sync][10] when a Sync
object is consumed.

 OD Entry | Description                 | Supported
 -------- | --------------------------- | -----------------------------
  0x1005  | COB-ID SYNC                 | :heavy_check_mark:
  0x1006  | Communication cycle period  | :heavy_check_mark:
  0x1007  | Sync window length          | :x:
  0x1019  | Sync counter overflow value | :heavy_check_mark:

[10]: https://daxbot.github.io/node-canopen/Sync.html#event:sync

###  Time stamp - TIME
The CANopen time protocol is used to provide a simple network clock. Call
[Time.write()][11] to produce a time stamp object. Time will emit
[event:time][12] when a time stamp object is consumed.

 OD Entry | Description                | Supported
 -------- | -------------------------- | ---------
  0x1012  | COB-ID TIME                | :heavy_check_mark:
  0x1013  | High resolution time stamp | :x:

[11]: https://daxbot.github.io/node-canopen/Time.html#write
[12]: https://daxbot.github.io/node-canopen/Time.html#event:time

## AI-Assisted Code

Version 6 and earlier contain only code that a person wrote. The `6.x` branch
keeps that code, and a person writes each fix that goes into it.

Version 7 and later can contain code that a person wrote with help from an AI
coding assistant. Each of those commits names the assistant in an
`Assisted-by:` or `Co-Authored-By:` trailer. A person reviewed each commit and
signed it off with a `Signed-off-by:` trailer. To list the assisted commits,
run this command:

```
git log -i -E --grep='^(Assisted-by|Co-Authored-By):'
```
