#!/usr/bin/env python3
"""Test B: node-canopen SdoClient (0x0A) -> python LocalNode SdoServer (0x0B).

Start this script first, then node sdo_client.js. The script serves for
--duration seconds (or until 3 s pass with no write after
the first write), then checks the values the node client wrote.
"""

import os
import signal
import threading
import time

import canopen

from common import NODE_OUT, Checker, base_args, connect, load_eds

p = base_args(__doc__, default_timeout=90)
p.add_argument("--eds", default=os.path.join(NODE_OUT, "node_sdo_server.eds"))
p.add_argument("--duration", type=float, default=60.0,
               help="seconds to serve before the checks (default 60)")
args = p.parse_args()
chk = Checker(args.timeout)
net = connect(args.channel, args.verbose, args.interface)

od = load_eds(chk, args.eds, args.local, "eds.import_od_node_eds")
node = canopen.LocalNode(args.local, od)
net.add_node(node)

# Live values that sdo_client.js expects (same as node sdo_server.js).
INITIAL = {
    0x2000: True, 0x2001: -100, 0x2002: -30000, 0x2003: -8000000,
    0x2004: -2000000000, 0x2005: -500000000000, 0x2006: -100000000000000,
    0x2007: -30000000000000000, 0x2008: -9000000000000000000,
    0x2009: 200, 0x200A: 60000, 0x200B: 16000000, 0x200C: 4000000000,
    0x200D: 1000000000000, 0x200E: 200000000000000, 0x200F: 60000000000000000,
    0x2010: 18000000000000000000, 0x2011: 1.5, 0x2012: -2.25e100,
    0x2013: "Hello interop", 0x2014: b"\x01\x02\x03\x04\x05", 0x2015: "Uni",
    0x2016: b"\x00" * 6, 0x2017: b"\x00" * 6,
    0x2100: 0x12345678, 0x2102: 0xBEEF, 0x2400: 15,
}
# Report each place where the EDS default differs from the live value.
for idx, v in INITIAL.items():
    var = od[idx]
    if var.default != v and not (isinstance(v, bytes) and var.default is None):
        print(f"INFO eds_default_differs 0x{idx:04X} eds={var.default!r} live={v!r}", flush=True)
    node.sdo[idx].raw = v
node.sdo[0x2200].raw = bytes(i & 0xFF for i in range(2048))
node.data_store.setdefault(0x1018, {})

writes = []
done = threading.Event()


def on_write(index, subindex, od, data):
    writes.append((time.time(), index, subindex, len(data)))
    print(f"INFO write 0x{index:04X}:{subindex:02X} len={len(data)}", flush=True)


node.add_write_callback(on_write)
signal.signal(signal.SIGTERM, lambda *a: done.set())
signal.signal(signal.SIGINT, lambda *a: done.set())
net.send_message(0x700 + args.local, b"\x00")  # boot-up, so the peer sees us
print(f"INFO LocalNode 0x{args.local:02X} serving on {args.channel} for {args.duration}s",
      flush=True)

# Serve until duration ends, or 3 s after the last write once writes started.
end = time.time() + args.duration
while not done.is_set() and time.time() < end:
    if writes and time.time() - writes[-1][0] > 3.0:
        break
    done.wait(0.2)

# Values the node client wrote (NEW in sdo_client.js)
NEW = {
    0x2000: False, 0x2001: 99, 0x2002: 1234, 0x2003: 7000000, 0x2004: 123456789,
    0x2005: 400000000000, 0x2006: -99999999999999, 0x2007: 12345678901234567,
    0x2008: 1234567890123456789, 0x2009: 1, 0x200A: 2, 0x200B: 3,
    0x200C: 4,
    0x200D: 5, 0x200E: 6, 0x200F: 7, 0x2010: 8, 0x2011: -0.25, 0x2012: 3.5e-200,
    0x2013: "A much longer string that needs a segmented transfer",
    0x2014: bytes.fromhex("deadbeefcafe"), 0x2015: "Unicode ok",
}
for idx, exp in NEW.items():
    def t(idx=idx, exp=exp):
        got = node.sdo[idx].raw
        if isinstance(exp, float):
            ok = abs(got - exp) <= abs(exp) * 1e-6
        elif isinstance(exp, tuple):
            ok = got in exp
        else:
            ok = got == exp
        return ok, f"0x{idx:04X} stored={got!r} expected={exp!r}"
    chk.run(f"stored.{od[idx].name}", t)

big = bytes((i * 7) & 0xFF for i in range(3000))
chk.run("stored.domain_2201",
        lambda: (lambda g: (g == big, f"len={len(g)} equals={g == big}"))(node.sdo[0x2201].raw))
chk.run("stored.ro_unchanged",
        lambda: (node.sdo[0x2100].raw == 0x12345678, f"0x2100=0x{node.sdo[0x2100].raw:08X}"))
chk.run("stored.const_unchanged",
        lambda: (node.sdo[0x2102].raw == 0xBEEF, f"0x2102=0x{node.sdo[0x2102].raw:04X}"))
chk.check("peer.writes_seen", len(writes) > 0, f"count={len(writes)}")
chk.finish()
