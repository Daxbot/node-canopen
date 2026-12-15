# Interoperability tests

These tests run node-canopen against two other CANopen implementations on a
virtual CAN bus:

- [python-canopen](https://github.com/canopen-python/canopen), the Python
  implementation.
- [CANopenNode](https://github.com/CANopenNode/CANopenNode), the C
  implementation, in the Linux program of
  [CANopenLinux](https://github.com/CANopenNode/CANopenLinux).

The GitHub workflow `interop.yml` runs both sets of tests, each against the
latest release and against the master branch.

The folders are:

- `python/` has the python-canopen tests: the python scripts, the
  node-canopen peers that they run against, and their runner. Its README
  tells what each test does.
- `canopennode/` has the CANopenNode tests and their runner.
- `common.js` opens a node-canopen device on the vcan interface, for the
  scripts in both folders. `test_od.js` makes the object dictionary of the
  SDO tests, which both folders use.

To run both sets, run `npm run test:interop`.

## python-canopen

Each test is a pair: a node-canopen peer and a python-canopen script, both
in `python/`. See `python/README.md` for the tests A to J.

### Pairs

| Pair | python-canopen | node-canopen | Services |
| --- | --- | --- | --- |
| `sdo_client` | SdoClient | SdoServer | SDO expedited, segmented and block transfers, aborts, EDS import |
| `sdo_server` | LocalNode SdoServer | SdoClient | SDO downloads of each data type |
| `nmt_master` | NmtMaster | NMT slave | NMT commands, heartbeat producer and consumer, node guarding |
| `nmt_slave` | LocalNode NmtSlave | NMT master | NMT commands, heartbeat consumer |
| `pdo` | RemoteNode PDO | TPDO and RPDO | PDO configuration, event, SYNC and RTR transmission, bit mapping |
| `services_consume` | SYNC, TIME and EMCY producers | consumers | SYNC counter, TIME, EMCY |
| `services_produce` | EMCY consumer | SYNC, TIME and EMCY producers | SYNC, TIME, EMCY, 0x1001 and 0x1003 |
| `lss_unconfigured` | LssMaster | LSS slave without a node-ID | LSS switch, inquire, configure, Fastscan |
| `lss_configured` | LssMaster | LSS slave with a node-ID | The same, for a configured device |
| `od_files` | import_od and export_od | ObjectDictionary | EDS and DCF files in both directions |
| `scanner` | NodeScanner | two devices | Node search |

### Run the tests

The tests need a vcan interface, Node.js and a Python that has
python-canopen.

1. Make the interface vcan0:

   ```sh
   sudo modprobe vcan
   sudo ip link add dev vcan0 type vcan
   sudo ip link set up vcan0
   ```

2. Install python-canopen:

   ```sh
   pip install -r interop/python/requirements-test.txt
   ```

3. Run all pairs:

   ```sh
   npm run test:interop:python
   ```

To run some pairs only, name them, for example
`interop/python/run.sh sdo_client pdo`.

These environment variables change the defaults:

- `INTEROP_CHANNEL` is the vcan interface. The default is vcan0.
- `INTEROP_OUT` is the folder for files and logs. The default is
  `interop/out`.
- `PYTHON` is the Python that has python-canopen. The default is python3.

The runner refuses an interface that is not vcan, because the tests send
NMT and LSS commands to all nodes. Do not run two pairs on one interface
at the same time, because each pair spoils the results of the other.

### Results

Each script prints a PASS or FAIL line for each check, and a SUMMARY line.
The logs are in `interop/out/logs`. A pair passes if the python script
prints a SUMMARY line and no log of the pair has a FAIL line.

### Not tested yet

python-canopen does not support some services, or does them in a way that
does not agree with the CiA standards. The tests leave out these cases,
because python-canopen cannot be the peer for them yet. When python-canopen
fixes a gap, add the case back to the test.

| Service | Gap in python-canopen | What the tests leave out |
| --- | --- | --- |
| SDO block upload | The client checks the CRC also when it did not ask for CRC. CiA 301 7.2.4.3.15 says that the CRC is valid only if the client and the server both support CRC. | Block upload without CRC (`test_a_sdo_client.py`). |
| SDO block download | The LocalNode SDO server has no block download. | Block download from node-canopen to python (`sdo_client.js`). |
| SDO value limits | The LocalNode SDO server does not check LowLimit and HighLimit. | Writes outside the limits of 0x2400 (`sdo_client.js`, `test_b_sdo_server.py`). |
| NMT reset | A LocalNode stays in INITIALISING after a reset command and sends a heartbeat of 0x00. CiA 301 7.3.2.2.1 says that the node sends one boot-up message and then enters PRE-OPERATIONAL. | The script sends the boot-up message and enters PRE-OPERATIONAL itself (`--app-reset`). |
| PDO bit mapping | A value at a bit offset is packed into a signed 32-bit field. A negative value loses its top bits, and a value of 2^29 or more at bit 2 raises an error. | RPDO values that are negative or 2^29 or more, at bit 2 (`test_d_pdo.py`). |
| TIME producer | The milliseconds go through a float, so some times lose 1 ms, for example 05.678 becomes 05.677. | TIME values that python-canopen rounds (`test_efg_services.py`). |
| EDS export | `export_od` writes a negative number as `0x-64`, writes a relative COB-ID without `$NODEID`, and writes REAL limits that `import_od` cannot read back. | node-canopen reads copies of the python files with these values fixed (`test_i_od_files.py`). |
| EDS import | `import_od` reads an empty `DefaultValue=` as no value. CiA 306 allows the empty field, which node-canopen writes for an entry that has no default value. | The value of such an entry in a DCF (`od_files.js`). |

## CANopenNode

CANopenNode runs as canopend, the CANopen device program of CANopenLinux.
Each pair is one script in `canopennode/`. The script runs a node-canopen
device and starts canopend. It sends commands to canopend through the CiA
309-3 ASCII gateway of canopend on a local socket. It also reads the log
lines that canopend prints, for example a received EMCY or the NMT state of
a remote node.

The node-canopen device has the node-ID 0x0A, and canopend has 0x0B.

### Pairs

| Pair | CANopenNode | node-canopen | Services |
| --- | --- | --- | --- |
| `sdo_client` | SDO client (gateway) | SdoServer | SDO expedited, segmented and block transfers of each data type, aborts |
| `sdo_server` | SDO server | SdoClient, mapRemoteNode | Default values of the EDS file, downloads of each data type, segmented and block transfers, aborts |
| `nmt_master` | NMT master (gateway), heartbeat consumer | NMT slave | NMT commands, heartbeat consumer and its EMCY |
| `nmt_slave` | NMT slave | NMT master, heartbeat consumer | NMT commands, boot-up, heartbeat time-out |
| `pdo` | TPDO, RPDO, SYNC producer | configureRemoteNode, mapRemoteNode, TPDO, RPDO, SYNC producer | DCF download, event timer, synchronous and event-driven PDOs |
| `services` | SYNC, TIME and EMCY producers, EMCY consumer | consumers, EMCY producer | SYNC counter, TIME, EMCY, 0x1001 and 0x1003 |
| `lss_master` | LSS master (gateway) | LSS slave without a node-ID | LSS Fastscan, inquire, configure, store, switch |
| `lss_slave` | LSS slave without a node-ID | LSS master | LSS Fastscan, inquire, configure, store, switch |

### Run the tests

The tests need a vcan interface, Node.js, git, make and a C compiler. The
first build also needs network access to GitHub.

1. Make the interface vcan0, as for the python-canopen tests.

2. Run all pairs:

   ```sh
   npm run test:interop:canopennode
   ```

The command first runs `canopennode/build.sh`. That script clones
CANopenLinux to `interop/out/CANopenLinux`, checks out CANopenNode, and
builds canopend with the object dictionary in `canopennode/od`. The
default CANopenNode is the release v4.1.

To run some pairs only, name them, for example
`interop/canopennode/run.sh sdo_client pdo`.

These environment variables change the defaults:

- `INTEROP_CHANNEL` and `INTEROP_OUT`, as for the python-canopen tests.
- `CANOPENNODE_REF` is the CANopenNode commit, tag or branch to build, for
  example `master`.
- `CANOPENLINUX_REF` is the CANopenLinux commit, tag or branch to build.
- `CANOPEND` is a canopend program to use. The runner then does not build
  canopend.

Do not start canopend with the option `-r`. With `-r`, the NMT command
reset node restarts the computer.

### The object dictionary of canopend

`canopennode/od/device.eds` is the object dictionary of canopend. It starts
from `example/DS301_profile.eds` of CANopenNode, with test objects at
0x2000 to 0x2301. `OD.h` and `OD.c` are made from the EDS file. If you
change the EDS file, make `OD.h` and `OD.c` again with a tool that writes
CANopenNode V4 files, for example
[CANopenEditor](https://github.com/CANopenNode/CANopenEditor).

canopend reports an error when it has no storage files. With the error,
canopend does not enter OPERATIONAL. As the CANopenLinux README tells, the
scripts let canopend store its parameters (0x1010 sub-index 1) once, and
start each run with a copy of the files. With the stored parameters,
canopend enters OPERATIONAL itself after the boot-up. The pair `services`
starts canopend without the files, to receive the EMCY of the error.

### Results

Each script prints a PASS or FAIL line for each check, and a SUMMARY line.
A SKIP line is a check that this version of CANopenNode cannot do. The
logs are in `interop/out/logs/canopennode_<pair>.log`. A pair passes if the
script ends with exit code 0, prints a SUMMARY line, and prints no FAIL
line.

### Not tested yet

CANopenNode or CANopenLinux does not support some services, or has a
fault. The tests leave out these cases.

| Service | Gap in CANopenNode or CANopenLinux | What the tests leave out |
| --- | --- | --- |
| SDO REAL64 | The gateway reads an `r64` value with `strtof`, so the value has the precision of a REAL32. | A REAL64 download from the gateway that needs more precision (`sdo_client.js`). |
| LSS activate bit timing | The gateway of v4.1 and older cannot read the command `lss_activate_bitrate`, because its token buffer is too small. The master branch has the fix (commit cf85a4c). | The check prints a SKIP line (`lss_master.js`). |
| LSS configure bit timing | canopend has no bit rate function, so its LSS slave does not answer the request. A SocketCAN program cannot change the bit rate. | Bit timing services to canopend (`lss_slave.js`). |
| TIME consumer | canopend gives no sign of a TIME object that it receives. | TIME from node-canopen to canopend. |
| NMT reset node | canopend does the application reset when the program ends. | The boot-up after reset node. The test checks that canopend ends and that the heartbeat consumer reports the time-out (`nmt_slave.js`). |
| Node guarding | CANopenLinux does not build the node guarding module of CANopenNode. | Node guarding in both directions. |
