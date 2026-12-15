# Interoperability tests

These tests run node-canopen against
[python-canopen](https://github.com/canopen-python/canopen) on a virtual CAN
bus. Each test is a pair: a node-canopen peer in `node/` and a
python-canopen script in `python/`. The GitHub workflow `interop.yml` runs
the pairs against the latest python-canopen release and against its master
branch.

## Pairs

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

## Run the tests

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
   pip install -r interop/requirements.txt
   ```

3. Run all pairs:

   ```sh
   npm run test:interop
   ```

To run some pairs only, name them, for example
`interop/run.sh sdo_client pdo`.

These environment variables change the defaults:

- `INTEROP_CHANNEL` is the vcan interface. The default is vcan0.
- `INTEROP_OUT` is the folder for files and logs. The default is
  `interop/out`.
- `PYTHON` is the Python that has python-canopen. The default is python3.

The runner refuses an interface that is not vcan, because the tests send
NMT and LSS commands to all nodes. Do not run two pairs on one interface
at the same time, because each pair spoils the results of the other.

## Results

Each script prints a PASS or FAIL line for each check, and a SUMMARY line.
The logs are in `interop/out/logs`. A pair passes if the python script
prints a SUMMARY line and no log of the pair has a FAIL line.

## Not tested yet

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
