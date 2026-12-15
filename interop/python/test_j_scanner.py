#!/usr/bin/env python3
"""Test J: python NodeScanner against node devices (pdo_node.js 0x0A, sdo_server.js 0x0C).

Start both node scripts first. The script listens passively, then runs
network.scanner.search(), and checks the nodes found and the 0x1000 answers.
"""

import struct
import time

import canopen

from common import Checker, Monitor, base_args, connect

p = base_args(__doc__, default_timeout=60)
p.add_argument("--expect", default="0x0A,0x0C", help="node IDs that must be found")
args = p.parse_args()
chk = Checker(args.timeout)
net = connect(args.channel, args.verbose, args.interface)
mon = Monitor(args.channel, args.interface)
expect = sorted(int(x, 0) for x in args.expect.split(","))
sc = net.scanner


SCAN_REQ = bytes.fromhex("4000100000000000")


def answer(frame):
    d = frame[2]
    cmd, idx, sub = d[0], struct.unpack_from("<H", d, 1)[0], d[3]
    if cmd == 0x80:
        return f"abort 0x{struct.unpack_from('<I', d, 4)[0]:08X}", idx, sub
    if cmd & 0xE0 == 0x40 and cmd & 0x02:  # expedited upload response
        n = 4 - ((cmd >> 2) & 3) if cmd & 0x01 else 4
        return f"value 0x{int.from_bytes(d[4:4 + n], 'little'):0{2 * n}X} ({n} bytes)", idx, sub
    return f"cmd 0x{cmd:02X} data {d.hex()}", idx, sub


# 1. Passive: what the scanner learns from normal traffic in 2.5 s
time.sleep(0.5)
sc.reset()
time.sleep(2.5)
passive = sorted(sc.nodes)
print(f"INFO passive nodes after 2.5 s: {[hex(n) for n in passive]} "
      f"(heartbeat, TPDO and EMCY frames add nodes without search)", flush=True)

# 2. Active search of 1..127
sc.reset()
mon.clear()
t0 = time.time()
try:
    sc.search()
    t_sent = time.time()
    chk.ok("search.send", f"127 requests sent in {(t_sent - t0) * 1000:.1f} ms")
except Exception as e:  # noqa: BLE001
    t_sent = time.time()
    chk.fail("search.send", f"{type(e).__name__}: {e} after {(t_sent - t0) * 1000:.1f} ms")
time.sleep(1.0)
reqs = [f for f in mon.get() if 0x601 <= f[1] <= 0x67F and f[0] >= t0 - 0.01]
chk.check("search.requests_on_bus", len(reqs) == 127,
          f"frames={len(reqs)} ids=0x{min(f[1] for f in reqs):03X}..0x{max(f[1] for f in reqs):03X}"
          if reqs else "frames=0")
if reqs:
    chk.check("search.request_bytes", all(f[2] == SCAN_REQ for f in reqs),
              f"first={reqs[0][2].hex()}")
found = sorted(sc.nodes)
chk.check("search.nodes_found", found == expect,
          f"found={[hex(n) for n in found]} expected={[hex(n) for n in expect]}")

# 3. The SDO answer from each node, and the time from the request to it
for n in expect:
    req = [f for f in reqs if f[1] == 0x600 + n]
    res = [f for f in mon.get(0x580 + n) if f[0] >= t0 - 0.01]
    if not res:
        chk.fail(f"answer.0x{n:02X}", "no SDO response")
        continue
    text, idx, sub = answer(res[0])
    lat = (res[0][0] - req[0][0]) * 1000 if req else float("nan")
    chk.check(f"answer.0x{n:02X}", idx == 0x1000 and sub == 0 and len(res) == 1,
              f"{text} index=0x{idx:04X}:{sub} responses={len(res)} "
              f"latency={lat:.1f}ms after_start={(res[0][0] - t0) * 1000:.1f}ms")
others = sorted({f[1] for f in mon.get() if 0x581 <= f[1] <= 0x5FF and f[0] >= t0 - 0.01}
                - {0x580 + n for n in expect})
chk.check("search.no_other_responders", not others, f"others={[hex(x) for x in others]}")

# 4. Read 0x1000 with a RemoteNode SDO client
for n in expect:
    node = canopen.RemoteNode(n, canopen.ObjectDictionary())
    net.add_node(node)
    node.sdo.RESPONSE_TIMEOUT = 1.0

    def rd(node=node):
        try:
            v = struct.unpack("<I", node.sdo.upload(0x1000, 0))[0]
            return True, f"0x1000=0x{v:08X}"
        except canopen.SdoAbortedError as e:
            return True, f"abort {e}"
    chk.run(f"sdo.1000.0x{n:02X}", rd)

# 5. search(limit) only asks nodes 1..limit
sc.reset()
mon.clear()
t1 = time.time()
sc.search(limit=expect[0])
time.sleep(0.5)
reqs = [f for f in mon.get() if 0x601 <= f[1] <= 0x67F and f[0] >= t1 - 0.01
        and f[2] == SCAN_REQ]
chk.check("search.limit", sorted(sc.nodes) == expect[:1] and len(reqs) == expect[0],
          f"limit={expect[0]} requests={len(reqs)} found={[hex(n) for n in sorted(sc.nodes)]}")

mon.stop()
chk.finish()
