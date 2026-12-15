# python-canopen tests

Each test has a letter. A test is a python-canopen script `test_<letter>_*.py`
and the node-canopen peer that it runs against. The device of the peer has
the node-ID 0x0A, and a python node has 0x0B. `run.sh` runs each test as a
pair, by the pair name. See `../README.md` for how to run the tests.

| Test | Pair | Script | Peer | What the test does |
| --- | --- | --- | --- | --- |
| A | `sdo_client` | `test_a_sdo_client.py` | `sdo_server.js` | python SdoClient reads and writes the dictionary of `../test_od.js` on the node SDO server, with expedited, segmented and block transfers. It checks the abort codes, and imports the EDS file that the peer writes. |
| B | `sdo_server` | `test_b_sdo_server.py` | `sdo_client.js` | The node SdoClient writes a value of each data type to a python LocalNode. The script then checks the values that it stored. |
| C1 | `nmt_master` | `test_c_nmt_master.py` | `nmt_slave.js` | python NmtMaster sends each NMT command to the node and reads the state from its heartbeat. It checks the heartbeat producer and consumer of the node, and node guarding. |
| C2 | `nmt_slave` | `test_c_nmt_slave.py` | `nmt_master.js` | The node NMT master sends each NMT command to a python LocalNode, and checks the state in the python heartbeat. |
| D | `pdo` | `test_d_pdo.py` | `pdo_node.js` | python reads and changes the PDO parameters of the node with SDO. It checks event-driven, synchronous and RTR TPDOs, RPDOs from python, and bit mapping. |
| E, F, G | `services_consume`, `services_produce` | `test_efg_services.py` | `services_node.js` | SYNC (E), EMCY (F) and TIME (G) in both directions. In `services_consume` python produces and the node consumes. In `services_produce` the node produces, and python also reads 0x1001 and 0x1003. |
| H | `lss_unconfigured`, `lss_configured` | `test_h_lss.py` | `lss_slave.js` | python LssMaster calls each LSS service on a node without a node-ID, then on a node that has one: switch, inquire, configure, store and Fastscan. |
| I | `od_files` | `test_i_od_files.py` | `od_files.js` | EDS and DCF files in both directions. Each library reads the files of the other, and python writes the node files again. No CAN bus is used. |
| J | `scanner` | `test_j_scanner.py` | `pdo_node.js` and `sdo_server.js` | python NodeScanner searches the bus and must find the two node devices 0x0A and 0x0C. |

`common.py` has the shared python code, and `../common.js` opens the node
device on the vcan interface.
