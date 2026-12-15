#!/usr/bin/env python3
"""Test C1: python NmtMaster + heartbeat consumer/producer -> node nmt_slave.js (0x0A).

Start node nmt_slave.js first (heartbeat 100 ms, consumes 0x0B at 500 ms).
"""

import os
import struct
import threading
import time

import canopen
from canopen.nmt import NmtError

from common import NODE_OUT, Checker, base_args, connect, load_eds

p = base_args(__doc__, default_timeout=90)
p.add_argument("--eds", default=os.path.join(NODE_OUT, "node_nmt_slave.eds"))
args = p.parse_args()
chk = Checker(args.timeout)
net = connect(args.channel, args.verbose, args.interface)

# Wait for the node to write its EDS, then load it (EDS interop check).
end = time.time() + args.wait
while not os.path.exists(args.eds) and time.time() < end:
    time.sleep(0.2)
od = load_eds(chk, args.eds, args.node, "eds.import_od_node_nmt_slave") \
    if os.path.exists(args.eds) else canopen.ObjectDictionary()
node = canopen.RemoteNode(args.node, od)
net.add_node(node)
node.sdo.RESPONSE_TIMEOUT = 0.5
nmt = node.nmt

# Record every 0x700+node frame with its time
hb = []
hb_lock = threading.Lock()


def on_hb(can_id, data, ts):
    with hb_lock:
        hb.append((ts, bytes(data)))


net.subscribe(0x700 + args.node, on_hb)

emcys = []
net.subscribe(0x80 + args.node, lambda cid, data, ts: emcys.append(bytes(data)))


def wait_state(want, timeout=2.0):
    end = time.time() + timeout
    st = None
    while time.time() < end:
        try:
            st = nmt.wait_for_heartbeat(min(0.5, end - time.time()))
        except NmtError:
            continue
        if st == want:
            return st
    return st


# 1. Heartbeat present and period
try:
    st = nmt.wait_for_heartbeat(args.wait)
    chk.ok("hb.received", f"state={st}")
except NmtError as e:
    chk.fail("hb.received", str(e))
    chk.finish()
chk.check("hb.initial_preop", st == "PRE-OPERATIONAL", f"state={st}")

with hb_lock:
    hb.clear()
time.sleep(2.0)
with hb_lock:
    ts = [t for t, d in hb]
periods = [b - a for a, b in zip(ts, ts[1:])]
avg = sum(periods) / len(periods) if periods else 0
chk.check("hb.period_100ms", periods and 0.08 <= avg <= 0.12,
          f"count={len(ts)} avg={avg * 1000:.1f}ms "
          f"min={min(periods, default=0) * 1000:.1f} max={max(periods, default=0) * 1000:.1f}")
chk.check("hb.frame_len_1", all(len(d) == 1 for _, d in hb), "")


# 2. Configuration over SDO
def read_u(index, sub, fmt):
    return struct.unpack(fmt, node.sdo.upload(index, sub))[0]


chk.run("sdo.1017_heartbeat_time",
        lambda: (lambda v: (v == 100, f"0x1017={v}"))(read_u(0x1017, 0, "<H")))
chk.run("sdo.1016_consumer_0B_500ms",
        lambda: (lambda v: (v == (0x0B << 16) | 500, f"0x1016:01=0x{v:08X}"))(read_u(0x1016, 1, "<I")))

# 3. NMT commands to the node
for name, want in (("OPERATIONAL", "OPERATIONAL"), ("STOPPED", "STOPPED"),
                   ("PRE-OPERATIONAL", "PRE-OPERATIONAL")):
    nmt.state = name
    st = wait_state(want)
    chk.check(f"nmt.{name}", st == want, f"heartbeat_state={st}")
    if name == "STOPPED":
        # SDO must not answer in STOPPED
        try:
            node.sdo.upload(0x1017, 0)
            chk.fail("nmt.STOPPED_no_sdo", "SDO answered in STOPPED")
        except canopen.SdoCommunicationError:
            chk.ok("nmt.STOPPED_no_sdo", "SDO timed out as expected")
        except canopen.SdoAbortedError as e:
            chk.fail("nmt.STOPPED_no_sdo", f"SDO aborted {e}")

# Broadcast commands (node ID 0)
net.nmt.state = "OPERATIONAL"
st = wait_state("OPERATIONAL")
chk.check("nmt.broadcast_OPERATIONAL", st == "OPERATIONAL", f"heartbeat_state={st}")
net.nmt.state = "PRE-OPERATIONAL"
st = wait_state("PRE-OPERATIONAL")
chk.check("nmt.broadcast_PRE-OPERATIONAL", st == "PRE-OPERATIONAL", f"heartbeat_state={st}")

# Command to another node ID must be ignored
net.send_message(0, [0x01, 0x7E])
time.sleep(0.4)
st = wait_state("PRE-OPERATIONAL", 0.5)
chk.check("nmt.other_node_ignored", st == "PRE-OPERATIONAL", f"heartbeat_state={st}")

# Resets: boot-up then PRE-OPERATIONAL
for cmd in ("RESET COMMUNICATION", "RESET"):
    nmt.state = "OPERATIONAL"
    wait_state("OPERATIONAL")
    t0 = time.time()
    nmt.state = cmd
    try:
        nmt.wait_for_bootup(3)
        chk.ok(f"nmt.{cmd}.bootup", f"after {(time.time() - t0) * 1000:.0f}ms")
    except NmtError as e:
        chk.fail(f"nmt.{cmd}.bootup", str(e))
    st = wait_state("PRE-OPERATIONAL")
    chk.check(f"nmt.{cmd}.state_after", st == "PRE-OPERATIONAL", f"heartbeat_state={st}")
    chk.run(f"nmt.{cmd}.sdo_after",
            lambda: (lambda v: (v == 100, f"0x1017={v}"))(read_u(0x1017, 0, "<H")))

# 4. Heartbeat stop and restart through 0x1017
chk.run("hb.write_1017_0", lambda: node.sdo.download(0x1017, 0, struct.pack("<H", 0)))
time.sleep(0.3)
with hb_lock:
    hb.clear()
time.sleep(0.6)
with hb_lock:
    n = len(hb)
chk.check("hb.stops_when_1017_0", n == 0, f"frames_in_600ms={n}")

# 5. Node guarding (RTR on 0x700+node) while heartbeat is off
with hb_lock:
    hb.clear()
nmt.start_node_guarding(0.1)
time.sleep(1.05)
nmt.stop_node_guarding()
time.sleep(0.2)
with hb_lock:
    replies = [d for _, d in hb]
toggles = [d[0] >> 7 for d in replies if d]
alternates = all(a != b for a, b in zip(toggles, toggles[1:]))
chk.check("guarding.replies", len(replies) >= 8,
          f"replies={len(replies)} to ~10 RTR (node-canopen may not support guarding)")
if replies:
    chk.check("guarding.toggle_alternates", alternates, f"toggles={toggles}")
    chk.check("guarding.state_preop", all(d[0] & 0x7F == 127 for d in replies),
              f"states={[d[0] & 0x7F for d in replies]}")

chk.run("hb.write_1017_100", lambda: node.sdo.download(0x1017, 0, struct.pack("<H", 100)))
try:
    st = nmt.wait_for_heartbeat(1.0)
    chk.ok("hb.restarts_when_1017_100", f"state={st}")
except NmtError as e:
    chk.fail("hb.restarts_when_1017_100", str(e))

# 6. Python heartbeat producer 0x0B -> node consumer (0x1016, 500 ms)
od_local = canopen.ObjectDictionary()
var = canopen.objectdictionary.ODVariable("Producer heartbeat time", 0x1017)
var.data_type = canopen.objectdictionary.UNSIGNED16
var.access_type = "rw"
var.default = 0
od_local.add_object(var)
local = canopen.LocalNode(args.local, od_local)
net.add_node(local)
local.nmt.send_command(0x81)  # INITIALISING: sends boot-up
local.nmt.send_command(0x80)  # PRE-OPERATIONAL
local.nmt.start_heartbeat(100)
print(f"INFO python 0x{args.local:02X} heartbeat producer started (100 ms)", flush=True)
time.sleep(2.0)
local.nmt.state = "OPERATIONAL"
time.sleep(1.0)
emcys.clear()
local.nmt.stop_heartbeat()
print("INFO python heartbeat producer stopped; node consumer should time out in 500 ms",
      flush=True)
time.sleep(1.5)
codes = [struct.unpack_from("<H", d)[0] for d in emcys if len(d) >= 2]
# Not a CiA 301 requirement: CiA 301 says the consumer signals the event to
# the application. Many stacks send EMCY 0x8130.
print(f"INFO consumer_timeout_emcy codes={[hex(c) for c in codes]} "
      f"(0x8130 = heartbeat error; the node log is the authority)", flush=True)
local.nmt.start_heartbeat(100)
time.sleep(1.0)
local.nmt.stop_heartbeat()

chk.finish()
