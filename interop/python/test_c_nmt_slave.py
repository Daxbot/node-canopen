#!/usr/bin/env python3
"""Test C2: node nmt_master.js (0x0A) -> python LocalNode NmtSlave (0x0B).

Start this script first, then node nmt_master.js. Python sends a boot-up,
goes to PRE-OPERATIONAL and produces a 100 ms heartbeat (from 0x1017).
After the first "stop" command that follows a "reset node" command, python
stops its heartbeat, waits, checks and exits.

By default python-canopen handles NMT commands on its own (as-is test).
With --app-reset the script also does what an application must do today
on a reset command: send a boot-up and go to PRE-OPERATIONAL.
"""

import signal
import threading
import time

import canopen
from canopen.objectdictionary import UNSIGNED16, UNSIGNED32, ODVariable

from common import Checker, base_args, connect

p = base_args(__doc__, default_timeout=90)
p.add_argument("--duration", type=float, default=60.0, help="max seconds to serve")
p.add_argument("--app-reset", action="store_true",
               help="emulate reset handling in the application (send boot-up, enter PRE-OP)")
args = p.parse_args()
chk = Checker(args.timeout)
net = connect(args.channel, args.verbose, args.interface)

od = canopen.ObjectDictionary()
for name, idx, dt, default in (("Device type", 0x1000, UNSIGNED32, 0),
                               ("Producer heartbeat time", 0x1017, UNSIGNED16, 100)):
    v = ODVariable(name, idx)
    v.data_type = dt
    v.access_type = "rw" if idx == 0x1017 else "ro"
    v.default = default
    od.add_object(v)

node = canopen.LocalNode(args.local, od)
net.add_node(node)

NAMES = {1: "start", 2: "stop", 0x80: "preop", 0x81: "reset_node", 0x82: "reset_comm"}
EXPECT = {1: "OPERATIONAL", 2: "STOPPED", 0x80: "PRE-OPERATIONAL",
          0x81: "PRE-OPERATIONAL", 0x82: "PRE-OPERATIONAL"}
log = []          # (time, cmd, target)
done = threading.Event()
seen_reset_node = False


def app_reset():
    # Stop the heartbeat first: python already set the heartbeat data to 0x00,
    # so the periodic task would send a second 0x00 frame (a false boot-up).
    node.nmt.stop_heartbeat()
    node.nmt.send_command(0x81)  # INITIALISING -> boot-up message
    node.nmt.send_command(0x80)  # PRE-OPERATIONAL -> heartbeat from 0x1017


def on_nmt(can_id, data, ts):
    # Registered after LocalNode's own handler, so python's state is updated.
    global seen_reset_node
    cmd, target = data[0], data[1]
    if target not in (0, args.local):
        return
    log.append((time.time(), cmd, target))
    print(f"INFO nmt {NAMES.get(cmd, hex(cmd))} target=0x{target:02X} "
          f"python_state={node.nmt.state}", flush=True)
    if cmd in (0x81, 0x82) and args.app_reset:
        app_reset()
    if cmd == 0x81:
        seen_reset_node = True
    elif cmd == 2 and seen_reset_node:
        node.nmt.stop_heartbeat()
        print("INFO heartbeat stopped after stop command that follows reset node", flush=True)
        threading.Timer(2.0, done.set).start()


net.subscribe(0, on_nmt)

# Our own heartbeat frames, seen with a second bus handle (socketcan does not
# loop back our own frames to the sending socket).
hb = []
mon = None
if args.interface == "socketcan":
    import can
    mon = can.Bus(interface="socketcan", channel=args.channel,
                  can_filters=[{"can_id": 0x700 + args.local, "can_mask": 0x7FF}])

    def monitor():
        while not done.is_set():
            m = mon.recv(0.2)
            if m is not None:
                hb.append((m.timestamp, bytes(m.data), m.is_remote_frame))
    threading.Thread(target=monitor, daemon=True).start()

signal.signal(signal.SIGTERM, lambda *a: done.set())
signal.signal(signal.SIGINT, lambda *a: done.set())

# Boot: boot-up message, then PRE-OPERATIONAL with heartbeat from 0x1017
node.nmt.send_command(0x81)
node.nmt.send_command(0x80)
print(f"INFO LocalNode 0x{args.local:02X} booted, state={node.nmt.state}, heartbeat 100 ms",
      flush=True)

done.wait(args.duration)

# Checks
cmds = [c for _, c, _ in log]
chk.check("nmt.commands_seen", len(cmds) > 0,
          f"commands={[NAMES.get(c, hex(c)) for c in cmds]}")
chk.check("nmt.reset_node_seen", 0x81 in cmds)
chk.check("nmt.reset_comm_seen", 0x82 in cmds)


if mon is not None:
    # Each command is followed by the next one as soon as the master sees the
    # new state, so use the window from this command to the next one.
    t_first = log[0][0] if log else 0
    ends = [t for t, _, _ in log[1:]] + [time.time()]
    for i, ((t, cmd, target), t_next) in enumerate(zip(log, ends)):
        last = i == len(log) - 1
        win = [d for tt, d, rtr in hb
               if t < tt <= (t_next + 0.05 if last else t_next) and not rtr and d]
        sts = [d[0] & 0x7F for d in win]
        want = canopen.nmt.COMMAND_TO_STATE[cmd]
        want = 127 if want == 0 else want
        name = f"hb.after_{NAMES.get(cmd, hex(cmd))}@{t - t_first:.2f}s"
        if cmd == 2 and seen_reset_node and i == len(log) - 1:
            late = [d for tt, d, rtr in hb if tt > t + 0.15 and not rtr]
            chk.check(name + "_heartbeat_stopped", not late, f"frames_after_150ms={len(late)}")
            continue
        # The state must be reached; after that, no other state may appear.
        reached = want in sts
        tail = sts[sts.index(want):] if reached else []
        chk.check(name, reached and all(x == want for x in tail),
                  f"expected={want} states={sts}")
        if cmd in (0x81, 0x82):
            boot = sum(1 for x in sts if x == 0)
            chk.check(f"bootup.after_{NAMES[cmd]}@{t - t_first:.2f}s", boot == 1,
                      f"bootup_frames={boot}")
    ts = [t for t, d, rtr in hb if not rtr and d and d[0] != 0]
    per = [b - a for a, b in zip(ts, ts[1:]) if b - a < 0.5]
    avg = sum(per) / len(per) if per else 0
    chk.check("hb.period_100ms", per and 0.08 <= avg <= 0.12,
              f"avg={avg * 1000:.1f}ms frames={len(ts)}")
    rtrs = [1 for _, _, rtr in hb if rtr]
    if rtrs:
        print(f"INFO node sent {len(rtrs)} RTR frames to 0x{0x700 + args.local:03X} "
              f"(python LocalNode does not answer node guarding)", flush=True)

chk.check("nmt.final_state_stopped", node.nmt.state == "STOPPED", f"state={node.nmt.state}")
chk.finish()
