#!/usr/bin/env python3
"""Test D: python RemoteNode PDO master -> node pdo_node.js (0x0A).

Start node pdo_node.js first (without "op": python sends the NMT start).
"""

import os
import struct
import time

import canopen

from common import NODE_OUT, Checker, Monitor, base_args, connect, load_eds, wait_file

p = base_args(__doc__, default_timeout=120)
p.add_argument("--eds", default=os.path.join(NODE_OUT, "node_pdo.eds"))
args = p.parse_args()
chk = Checker(args.timeout)
net = connect(args.channel, args.verbose, args.interface)
mon = Monitor(args.channel, args.interface)
N = args.node

if not chk.check("peer.eds_written", wait_file(args.eds, args.wait), args.eds):
    chk.finish()
od = load_eds(chk, args.eds, N, "eds.import_od_node_pdo")


def new_node():
    n = canopen.RemoteNode(N, od)
    n.sdo.RESPONSE_TIMEOUT = 1.0
    return n


node = new_node()
net.add_node(node)

# Wait until the SDO server answers
end = time.time() + args.wait
while time.time() < end:
    try:
        node.sdo.upload(0x1000, 0)
        break
    except canopen.SdoCommunicationError:
        time.sleep(0.2)
    except canopen.SdoAbortedError:
        break


def mapping(m):
    return [(v.index, v.subindex, v.length) for v in m.map]


# 1. Read the PDO configuration over SDO
EXPECT_T = {
    1: (0x180 + N, 254, 200, [(0x2000, 0, 8), (0x2001, 0, 16)]),
    2: (0x280 + N, 2, None, [(0x2002, 0, 32)]),
    3: (0x380 + N, 0, None, [(0x2003, 0, 32)]),
    4: (0x480 + N, 254, None, [(0x2100, 0, 8), (0x2101, 0, 16), (0x2102, 0, 32)]),
}
EXPECT_R = {
    1: (0x200 + N, 254, [(0x2100, 0, 8), (0x2101, 0, 16)]),
    2: (0x300 + N, 254, [(0x2102, 0, 32)]),
}
chk.run("pdo.read", lambda: node.pdo.read())
for i, (cob, tt, et, mp) in EXPECT_T.items():
    m = node.tpdo[i]
    got = (m.cob_id, m.trans_type, mp)
    chk.check(f"pdo.read.tpdo{i}",
              m.enabled and m.cob_id == cob and m.trans_type == tt and mapping(m) == mp
              and (et is None or m.event_timer == et),
              f"enabled={m.enabled} cob=0x{m.cob_id:X} tt={m.trans_type} et={m.event_timer} "
              f"inhibit={m.inhibit_time} rtr_allowed={m.rtr_allowed} map={mapping(m)}")
for i, (cob, tt, mp) in EXPECT_R.items():
    m = node.rpdo[i]
    chk.check(f"pdo.read.rpdo{i}",
              m.enabled and m.cob_id == cob and m.trans_type == tt and mapping(m) == mp,
              f"enabled={m.enabled} cob=0x{m.cob_id:X} tt={m.trans_type} map={mapping(m)}")
for i in range(5, 9):
    if i in node.tpdo.map:
        print(f"INFO tpdo{i} enabled={node.tpdo[i].enabled}", flush=True)

# 2. No TPDO in PRE-OPERATIONAL
mon.clear()
time.sleep(0.6)
tp = [f for f in mon.get() if 0x180 <= f[1] < 0x500 and (f[1] & 0x7F) == N]
chk.check("pdo.none_in_preop", not tp, f"frames={len(tp)}")

# 3. Operational: event-driven TPDO1 (values change every 100 ms, event timer 200 ms)
node.nmt.state = "OPERATIONAL"
t0 = time.time()
time.sleep(0.3)
mon.clear()
time.sleep(2.0)
f1 = mon.get(0x180 + N, rtr=False)
gaps = [b[0] - a[0] for a, b in zip(f1, f1[1:])]
chk.check("tpdo1.event_frames", len(f1) >= 9,
          f"frames_in_2s={len(f1)} max_gap={max(gaps, default=0) * 1000:.0f}ms")
counters = [f[2][0] for f in f1 if len(f[2]) >= 1]
steps = [(b - a) & 0xFF for a, b in zip(counters, counters[1:])]
chk.check("tpdo1.counter_increments", steps and all(s in (0, 1, 2) for s in steps),
          f"counters={counters[:12]}")
chk.check("tpdo1.length_3", all(len(f[2]) == 3 for f in f1),
          f"lengths={sorted(set(len(f[2]) for f in f1))}")
ts = node.tpdo[1].wait_for_reception(1.0)
chk.check("tpdo1.wait_for_reception", ts is not None, "")
if ts:
    v0, v1 = node.tpdo[1]["Counter"].raw, node.tpdo[1]["Word"].raw
    chk.check("tpdo1.decode", 0x1234 <= v1 < 0x1300, f"Counter={v0} Word=0x{v1:04X}")
none_sync = mon.get(0x280 + N) + mon.get(0x380 + N)
chk.check("tpdo2_3.none_without_sync", not none_sync, f"frames={len(none_sync)}")

# 4. SYNC from python: TPDO2 every 2nd SYNC, TPDO3 acyclic (on change, at SYNC)
mon.clear()
net.sync.start(0.05)
time.sleep(3.0)
net.sync.stop()
time.sleep(0.1)
syncs = [f[0] for f in mon.get(0x80)]
f2 = mon.get(0x280 + N)
f3 = mon.get(0x380 + N)
chk.check("sync.produced", 50 <= len(syncs) <= 70, f"sync_frames={len(syncs)}")
ratio = len(f2) / len(syncs) if syncs else 0
chk.check("tpdo2.every_2nd_sync", abs(ratio - 0.5) < 0.05,
          f"tpdo2={len(f2)} syncs={len(syncs)} ratio={ratio:.2f}")


def after_sync(t):
    prev = [s for s in syncs if s <= t]
    return (t - prev[-1]) if prev else None


lat2 = [after_sync(f[0]) for f in f2]
chk.check("tpdo2.follows_sync", lat2 and all(x is not None and x < 0.02 for x in lat2),
          f"max_latency={max((x or 1) for x in lat2) * 1000 if lat2 else 0:.1f}ms")
vals2 = [struct.unpack("<i", f[2])[0] for f in f2 if len(f[2]) == 4]
chk.check("tpdo2.values_decrease", len(vals2) > 2 and all(b < a for a, b in zip(vals2, vals2[1:])),
          f"values={vals2[:6]}")
lat3 = [after_sync(f[0]) for f in f3]
vals3 = [struct.unpack("<f", f[2])[0] for f in f3 if len(f[2]) == 4]
chk.check("tpdo3.acyclic_count", 6 <= len(f3) <= 14,
          f"tpdo3={len(f3)} in 3 s (value changes every 300 ms) values={vals3[:6]}")
chk.check("tpdo3.follows_sync", lat3 and all(x is not None and x < 0.02 for x in lat3),
          f"max_latency={max((x or 1) for x in lat3) * 1000 if lat3 else 0:.1f}ms")
chk.check("tpdo3.only_on_change", all(a != b for a, b in zip(vals3, vals3[1:])),
          f"values={vals3[:8]}")

# 5. RPDOs from python, echoed by TPDO4 (event driven)
def rpdo_echo():
    # The node echoes each RPDO at once, maybe before a call to
    # wait_for_reception() starts. So keep the time of the last TPDO4, and
    # poll for a newer one that has the values.
    want = (0x55, 0xBEEF, -123456)
    tpdo4 = node.tpdo[4]
    before = tpdo4.timestamp
    node.rpdo[1]["Rx U8"].raw = want[0]
    node.rpdo[1]["Rx U16"].raw = want[1]
    node.rpdo[2]["Rx I32"].raw = want[2]
    node.rpdo[1].transmit()
    node.rpdo[2].transmit()
    end = time.time() + 1.0
    got = None
    while time.time() < end:
        if tpdo4.timestamp != before:
            got = (tpdo4["Rx U8"].raw, tpdo4["Rx U16"].raw, tpdo4["Rx I32"].raw)
            if got == want:
                break
        time.sleep(0.01)
    return got == want, f"tpdo4={got}"


chk.run("rpdo.echo_by_tpdo4", rpdo_echo)
chk.run("rpdo.values_over_sdo", lambda: (lambda v: (v == (0x55, 0xBEEF, -123456), f"sdo={v}"))(
    (node.sdo[0x2100].raw, node.sdo[0x2101].raw, node.sdo[0x2102].raw)))


def rpdo_periodic():
    mon.clear()
    node.rpdo[2]["Rx I32"].raw = 1
    node.rpdo[2].start(0.1)
    for v in range(2, 6):
        time.sleep(0.1)
        node.rpdo[2]["Rx I32"].raw = v
        node.rpdo[2].update()
    time.sleep(0.15)
    node.rpdo[2].stop()
    sent = len(mon.get(0x300 + N))
    v = node.sdo[0x2102].raw
    return v == 5 and sent >= 5, f"rpdo2_frames={sent} 0x2102={v}"


chk.run("rpdo.periodic_start_update", rpdo_periodic)

# 6. RTR remote PDO request on TPDO4 (event driven, so it sends only on change)
time.sleep(0.3)
mon.clear()
t_rtr = time.time()
net.send_message(0x480 + N, b"", remote=True)
time.sleep(0.3)
rtr_frames = [f for f in mon.get(0x480 + N, rtr=False)]
chk.check("tpdo4.rtr_answered", len(rtr_frames) >= 1,
          f"replies={len(rtr_frames)} rtr_allowed_in_cobid={node.tpdo[4].rtr_allowed}")
mon.clear()
node.tpdo[4].remote_request()
time.sleep(0.3)
chk.check("tpdo4.remote_request_api", len(mon.get(0x480 + N, rtr=True)) == 1 or
          not node.tpdo[4].rtr_allowed,
          f"rtr_sent={len(mon.get(0x480 + N, rtr=True))} rtr_allowed={node.tpdo[4].rtr_allowed}")

# 7. Reconfigure with pdo.save() in PRE-OPERATIONAL
node.nmt.state = "PRE-OPERATIONAL"
time.sleep(0.2)


def reconfigure():
    t1 = node.tpdo[1]
    t1.inhibit_time = 3000  # 300 ms in 100 us units
    t1.event_timer = 1000
    t2 = node.tpdo[2]
    t2.enabled = False
    t3 = node.tpdo[3]
    t3.clear()
    t3.add_variable(0x2003)
    t3.add_variable(0x2001)
    t3.add_variable(0x2000)
    t3.trans_type = 254
    t3.event_timer = 250
    t3.cob_id = 0x390 + N
    t3.enabled = True
    r1 = node.rpdo[1]
    r1.clear()
    r1.add_variable(0x2102)
    r1.add_variable(0x2100)
    r1.enabled = True
    node.tpdo[1].save()
    node.tpdo[2].save()
    node.tpdo[3].save()
    node.rpdo[1].save()


chk.run("pdo.save", reconfigure)

# A second RemoteNode with no cached PDO state reads the configuration back.
# (net.add_node replaces "node", which is not used after this point.)
node2 = new_node()
net.add_node(node2)


def readback():
    node2.pdo.read()
    t1, t2, t3, r1 = node2.tpdo[1], node2.tpdo[2], node2.tpdo[3], node2.rpdo[1]
    ok = (t1.inhibit_time == 3000 and t1.event_timer == 1000 and not t2.enabled
          and t3.enabled and t3.cob_id == 0x390 + N and t3.trans_type == 254
          and t3.event_timer == 250
          and mapping(t3) == [(0x2003, 0, 32), (0x2001, 0, 16), (0x2000, 0, 8)]
          and mapping(r1) == [(0x2102, 0, 32), (0x2100, 0, 8)])
    return ok, (f"t1.inhibit={t1.inhibit_time} t1.et={t1.event_timer} t2.enabled={t2.enabled} "
                f"t3.cob=0x{t3.cob_id:X} t3.tt={t3.trans_type} t3.et={t3.event_timer} "
                f"t3.map={mapping(t3)} r1.map={mapping(r1)}")


chk.run("pdo.save_readback", readback)

node2.nmt.state = "OPERATIONAL"
time.sleep(0.3)
mon.clear()
time.sleep(2.0)
f1 = mon.get(0x180 + N, rtr=False)
gaps = [b[0] - a[0] for a, b in zip(f1, f1[1:])]
chk.check("tpdo1.inhibit_300ms", len(f1) >= 3 and min(gaps, default=0) >= 0.28,
          f"frames={len(f1)} min_gap={min(gaps, default=0) * 1000:.0f}ms")
chk.check("tpdo2.disabled", not mon.get(0x280 + N), f"frames={len(mon.get(0x280 + N))}")
f3 = mon.get(0x390 + N, rtr=False)
chk.check("tpdo3.new_cobid_frames", len(f3) >= 4 and not mon.get(0x380 + N),
          f"frames_0x{0x390 + N:X}={len(f3)} frames_0x{0x380 + N:X}={len(mon.get(0x380 + N))}")
chk.check("tpdo3.new_length_7", f3 and all(len(f[2]) == 7 for f in f3),
          f"lengths={sorted(set(len(f[2]) for f in f3))}")
if f3:
    r, w, c = struct.unpack("<fHB", f3[-1][2])
    chk.check("tpdo3.new_decode", r >= 0.5 and 0x1234 <= w < 0x1300,
              f"Float={r} Word=0x{w:04X} Counter={c}")
    t = node2.tpdo[3].wait_for_reception(1.0)
    chk.check("tpdo3.python_decode", t is not None and node2.tpdo[3]["Float"].raw >= 0.5,
              f"Float={node2.tpdo[3]['Float'].raw} Word=0x{node2.tpdo[3]['Word'].raw:04X}")


def new_rpdo1():
    node2.rpdo[1]["Rx I32"].raw = 0x7EADBEEF
    node2.rpdo[1]["Rx U8"].raw = 0x42
    node2.rpdo[1].transmit()
    time.sleep(0.2)
    v = (node2.sdo[0x2102].raw, node2.sdo[0x2100].raw)
    return v == (0x7EADBEEF, 0x42), f"sdo=({v[0]:#x}, {v[1]:#x})"


chk.run("rpdo1.new_mapping", new_rpdo1)

# 8. Sub-byte mapping: 1-bit BOOLEANs in TPDO2 and RPDO2
node2.nmt.state = "PRE-OPERATIONAL"
time.sleep(0.2)


def map_bits():
    t2 = node2.tpdo[2]
    t2.clear()
    t2.add_variable(0x2004, length=1)
    t2.add_variable(0x2005, length=1)
    t2.add_variable(0x2000)
    t2.trans_type = 254
    t2.event_timer = 100
    t2.enabled = True
    t2.save()
    r2 = node2.rpdo[2]
    r2.clear()
    r2.add_variable(0x2104, length=1)
    r2.add_variable(0x2105, length=1)
    r2.add_variable(0x2102)
    r2.enabled = True
    r2.save()
    # Read back with the same node: net.add_node() of a second RemoteNode with
    # the same ID would remove this one from the network.
    node2.tpdo.read()
    node2.rpdo.read()
    return (mapping(node2.tpdo[2]) == [(0x2004, 0, 1), (0x2005, 0, 1), (0x2000, 0, 8)]
            and mapping(node2.rpdo[2]) == [(0x2104, 0, 1), (0x2105, 0, 1), (0x2102, 0, 32)]), \
        f"tpdo2={mapping(node2.tpdo[2])} rpdo2={mapping(node2.rpdo[2])}"


if chk.run("bits.save_readback", map_bits):
    node2.nmt.state = "OPERATIONAL"
    time.sleep(0.3)
    mon.clear()
    time.sleep(1.6)
    fb = mon.get(0x280 + N, rtr=False)
    chk.check("bits.tpdo2_length_2", fb and all(len(f[2]) == 2 for f in fb),
              f"frames={len(fb)} lengths={sorted(set(len(f[2]) for f in fb))}")
    a_bits = [f[2][0] & 1 for f in fb if f[2]]
    b_bits = [(f[2][0] >> 1) & 1 for f in fb if f[2]]
    chk.check("bits.flag_a_toggles", 0 in a_bits and 1 in a_bits, f"flag_a={a_bits}")
    chk.check("bits.flag_b_zero", b_bits and not any(b_bits), f"flag_b={b_bits}")
    cnt = [((f[2][0] >> 2) | (f[2][1] << 6)) & 0xFF for f in fb if len(f[2]) == 2]
    steps = [(b - a) & 0xFF for a, b in zip(cnt, cnt[1:])]
    chk.check("bits.counter_at_bit2", steps and all(x in (0, 1, 2) for x in steps),
              f"counter={cnt[:10]}")
    t = node2.tpdo[2].wait_for_reception(1.0)
    chk.check("bits.python_decode", t is not None,
              f"Flag A={node2.tpdo[2]['Flag A'].raw} Flag B={node2.tpdo[2]['Flag B'].raw} "
              f"Counter={node2.tpdo[2]['Counter'].raw}")
    # A negative I32 at bit 2, or one of 2**29 or more, is not tested: see
    # "Not tested yet" in interop/README.md.
    for a, b, v in ((True, True, 7), (True, False, 1000), (False, True, 0x1FFFFFFF)):
        def t_rx(a=a, b=b, v=v):
            node2.rpdo[2]["Rx flag A"].raw = a
            node2.rpdo[2]["Rx flag B"].raw = b
            node2.rpdo[2]["Rx I32"].raw = v
            node2.rpdo[2].transmit()
            time.sleep(0.2)
            frame = mon.get(0x300 + N)[-1][2]
            got = (node2.sdo[0x2104].raw, node2.sdo[0x2105].raw, node2.sdo[0x2102].raw)
            return got == (a, b, v), f"frame={frame.hex()} sdo={got} expected={(a, b, v)}"
        chk.run(f"bits.rpdo2_A{int(a)}_B{int(b)}_I32={v}", t_rx)

# 9. Synchronous RPDO (transmission type 1): data applies at the next SYNC
node2.nmt.state = "PRE-OPERATIONAL"
time.sleep(0.2)


def sync_rpdo_setup():
    r1 = node2.rpdo[1]
    r1.trans_type = 1
    r1.save()
    node2.rpdo.read()
    return node2.rpdo[1].trans_type == 1, f"rpdo1.tt={node2.rpdo[1].trans_type}"


if chk.run("sync_rpdo.save_tt1", sync_rpdo_setup):
    node2.nmt.state = "OPERATIONAL"
    time.sleep(0.3)
    node2.sdo[0x2100].raw = 0x11
    node2.sdo[0x2102].raw = 111
    node2.rpdo[1]["Rx I32"].raw = 222
    node2.rpdo[1]["Rx U8"].raw = 0x22
    node2.rpdo[1].transmit()
    time.sleep(0.2)
    before = (node2.sdo[0x2102].raw, node2.sdo[0x2100].raw)
    chk.check("sync_rpdo.not_applied_before_sync", before == (111, 0x11),
              f"sdo_before_sync={before} (CiA 301: apply at next SYNC)")
    net.sync.transmit()
    time.sleep(0.2)
    after = (node2.sdo[0x2102].raw, node2.sdo[0x2100].raw)
    chk.check("sync_rpdo.applied_after_sync", after == (222, 0x22), f"sdo_after_sync={after}")

node2.nmt.state = "PRE-OPERATIONAL"
mon.stop()
chk.finish()
