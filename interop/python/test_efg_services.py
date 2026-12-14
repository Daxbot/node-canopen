#!/usr/bin/env python3
"""Tests E/F/G: SYNC, EMCY and TIME against node services_node.js (0x0A).

Mode "produce" = python produces SYNC/TIME/EMCY, node consumes
  (start node "services_node.js consume" first, then this script).
Mode "consume" = node produces, python consumes and reads 0x1003
  (start this script first, then "services_node.js produce").
"""

import datetime as dt
import json
import struct
import time

import canopen

from common import Checker, Monitor, base_args, connect

p = base_args(__doc__, default_timeout=40)
p.add_argument("mode", choices=("produce", "consume"))
args = p.parse_args()
chk = Checker(args.timeout)
net = connect(args.channel, args.verbose, args.interface)
mon = Monitor(args.channel, args.interface)
N, L = args.node, args.local
EPOCH_1984 = dt.datetime(1984, 1, 1, tzinfo=dt.timezone.utc)


def ts(iso):
    return dt.datetime.fromisoformat(iso.replace("Z", "+00:00")).timestamp()


def decode_time(data):
    ms, days = struct.unpack("<LH", data[:6])
    ms &= 0x0FFFFFFF
    return EPOCH_1984 + dt.timedelta(days=days, milliseconds=ms)


def iso(d):
    return d.isoformat(timespec="milliseconds").replace("+00:00", "Z")


if args.mode == "produce":
    expect = {"sync": [], "time": [], "emcy": []}
    time.sleep(1.0)  # let the node start

    # SYNC without counter (DLC 0), 5 frames
    for _ in range(5):
        net.sync.transmit()
        expect["sync"].append(None)
        time.sleep(0.1)
    # SYNC with counter 1..10, then 1 again (overflow 10)
    for c in list(range(1, 11)) + [1]:
        net.sync.transmit(c)
        expect["sync"].append(c)
        time.sleep(0.1)
    # Periodic SYNC (no counter) for 1 s
    t0 = time.time()
    net.sync.start(0.1)
    time.sleep(1.0)
    net.sync.stop()
    time.sleep(0.3)  # let the monitor socket receive the last frames
    periodic = [f for f in mon.get(0x80) if f[0] >= t0]
    expect["sync"] += [None] * len(periodic)
    syncs = mon.get(0x80)
    chk.check("sync.frames_sent", len(syncs) == len(expect["sync"]),
              f"sent={len(syncs)} periodic={len(periodic)}")
    chk.check("sync.dlc", [len(f[2]) for f in syncs[:16]] == [0] * 5 + [1] * 11,
              f"dlc={[len(f[2]) for f in syncs[:16]]}")

    # TIME (TimeProducer.transmit with fixed timestamps)
    # Some times lose 1 ms in python-canopen: see "Not tested yet" in
    # interop/README.md.
    for when in ("2026-01-02T03:04:05.500Z", "1984-01-01T00:00:00.000Z",
                 "2026-12-11T23:59:59.999Z", "2000-02-29T12:00:00.250Z"):
        mon.clear()
        net.time.transmit(ts(when))
        time.sleep(0.15)
        f = mon.get(0x100)
        got = iso(decode_time(f[-1][2])) if f else None
        chk.check(f"time.encode.{when}", got == when and len(f[-1][2]) == 6,
                  f"frame={f[-1][2].hex() if f else None} decodes_to={got}")
        # The node must decode what is on the bus (python may truncate ms).
        expect["time"].append(got)

    # EMCY from python LocalNode 0x0B
    od = canopen.ObjectDictionary()
    local = canopen.LocalNode(L, od)
    net.add_node(local)
    emcys = [(0x2310, 0x03, b"\x01\x02\x03\x04\x05"), (0x5000, 0x81, b"\xaa\xbb"),
             (0xFF01, 0x80, b"")]
    for code, reg, data in emcys:
        local.emcy.send(code, reg, data)
        expect["emcy"].append({"cobId": 0x80 + L, "code": code, "register": reg,
                               "info": (data + b"\x00" * 5)[:5].hex()})
        time.sleep(0.2)
    local.emcy.reset()
    expect["emcy"].append({"cobId": 0x80 + L, "code": 0, "register": 0, "info": "0000000000"})
    time.sleep(0.2)
    em = mon.get(0x80 + L)
    chk.check("emcy.frames_sent", len(em) == 4 and all(len(f[2]) == 8 for f in em),
              f"frames={[f[2].hex() for f in em]}")
    print("EXPECT " + json.dumps(expect), flush=True)
    print("INFO compare EXPECT with the node SUMMARY line "
          "(sync counters, time ISO strings, emcy code/register/info)", flush=True)

else:
    node = canopen.RemoteNode(N, canopen.ObjectDictionary())
    net.add_node(node)
    node.sdo.RESPONSE_TIMEOUT = 1.0
    print("INFO waiting for node services_node.js produce", flush=True)

    # Wait for the first SYNC (node start)
    end = time.time() + args.wait
    while not mon.get(0x80) and time.time() < end:
        time.sleep(0.05)
    if not chk.check("peer.sync_seen", bool(mon.get(0x80))):
        chk.finish()
    t_start = mon.get(0x80)[0][0]

    # EMCY 0x2310 then 0x5000 then reset
    e1 = node.emcy.wait(0x2310, 4)
    chk.check("emcy.wait_2310", e1 is not None and e1.data == b"\x01\x02\x03\x04\x05",
              f"{e1} register=0x{e1.register:02X} data={e1.data.hex()}" if e1 else "timeout")
    if e1:
        chk.check("emcy.2310_register_bit1", e1.register & 0x03 == 0x03,
                  f"register=0x{e1.register:02X} (generic + current bits expected)")
        chk.check("emcy.2310_desc", e1.get_desc() == "Current", e1.get_desc())
    e2 = node.emcy.wait(0x5000, 4)
    chk.check("emcy.wait_5000", e2 is not None and e2.data == b"\xaa\xbb\x00\x00\x00",
              f"{e2} register=0x{e2.register:02X} data={e2.data.hex()}" if e2 else "timeout")
    if e2:
        chk.check("emcy.active_two", [e.code for e in node.emcy.active] == [0x2310, 0x5000],
                  f"active={[hex(e.code) for e in node.emcy.active]}")
    e3 = node.emcy.wait(None, 4)
    chk.check("emcy.reset_received", e3 is not None and e3.code == 0,
              f"code={e3.code:#06x} register=0x{e3.register:02X} data={e3.data.hex()}"
              if e3 else "timeout")
    if e3:
        print(f"INFO emcy.reset_register=0x{e3.register:02X} "
              f"(0x5000 was sent with emcy.write, not raiseFault)", flush=True)
    chk.check("emcy.active_cleared", node.emcy.active == [],
              f"active={[hex(e.code) for e in node.emcy.active]}")
    chk.check("emcy.log_three", [e.code for e in node.emcy.log] == [0x2310, 0x5000, 0],
              f"log={[hex(e.code) for e in node.emcy.log]}")

    # TIME frame (python has no TIME consumer; decode here)
    tf = mon.get(0x100)
    got = iso(decode_time(tf[0][2])) if tf else None
    chk.check("time.decode", got == "2026-01-02T03:04:05.678Z",
              f"frame={tf[0][2].hex() if tf else None} decodes_to={got} "
              f"at_t={tf[0][0] - t_start:.2f}s" if tf else "no TIME frame")
    if tf:
        chk.check("time.dlc_6", len(tf[0][2]) == 6, f"dlc={len(tf[0][2])}")
        chk.check("time.reserved_bits_zero", tf[0][2][3] & 0xF0 == 0,
                  f"byte3=0x{tf[0][2][3]:02X}")

    # 0x1003 error history
    def u32(i, s):
        return struct.unpack("<I", node.sdo.upload(i, s))[0]

    def hist():
        n = node.sdo.upload(0x1003, 0)[0]
        entries = [u32(0x1003, s) for s in range(1, n + 1)]
        ok = n == 2 and [e & 0xFFFF for e in entries] == [0x5000, 0x2310]
        return ok, f"count={n} entries={[f'0x{e:08X}' for e in entries]}"
    chk.run("sdo.1003_history", hist)
    chk.run("sdo.1001_after_reset",
            lambda: (lambda r: (r == 0, f"0x1001=0x{r:02X}"))(node.sdo.upload(0x1001, 0)[0]))

    def write_nonzero():
        try:
            node.sdo.download(0x1003, 0, b"\x01")
        except canopen.SdoAbortedError as e:
            return e.code == 0x06090030, f"code=0x{e.code:08X} expected=0x06090030"
        return False, "no abort"
    chk.run("sdo.1003_write_1_aborts", write_nonzero)

    def clear():
        node.sdo.download(0x1003, 0, b"\x00")
        n = node.sdo.upload(0x1003, 0)[0]
        return n == 0, f"count_after_clear={n}"
    chk.run("sdo.1003_clear", clear)

    # SYNC: 100 ms, DLC 1, counter 1..10
    time.sleep(max(0.0, t_start + 3.5 - time.time()))
    sy = mon.get(0x80)
    per = [b[0] - a[0] for a, b in zip(sy, sy[1:])]
    avg = sum(per) / len(per) if per else 0
    chk.check("sync.period_100ms", per and 0.095 <= avg <= 0.105,
              f"frames={len(sy)} avg={avg * 1000:.1f}ms max={max(per) * 1000:.1f}ms")
    chk.check("sync.dlc_1", all(len(f[2]) == 1 for f in sy),
              f"dlc={sorted(set(len(f[2]) for f in sy))}")
    cnt = [f[2][0] for f in sy if f[2]]
    seq_ok = all((b == a + 1) or (a == 10 and b == 1) for a, b in zip(cnt, cnt[1:]))
    chk.check("sync.counter_1_to_10", seq_ok and cnt and min(cnt) == 1 and max(cnt) == 10,
              f"counters={cnt[:25]}")
    chk.check("sync.first_counter_1", cnt and cnt[0] == 1, f"first={cnt[0] if cnt else None}")

mon.stop()
chk.finish()
