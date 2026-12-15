#!/usr/bin/env python3
"""Test H: python LssMaster -> node lss_slave.js.

Start node "lss_slave.js unconfigured" (or "configured") first, then this
script with the same mode. The script calls every LssMaster method and
prints the exact behavior.
"""

import time

from canopen import lss
from canopen.lss import LssError

from common import Checker, Monitor, base_args, connect

p = base_args(__doc__, default_timeout=90)
p.add_argument("mode", choices=("unconfigured", "configured"))
args = p.parse_args()
chk = Checker(args.timeout)
net = connect(args.channel, args.verbose, args.interface)
mon = Monitor(args.channel, args.interface)
m = net.lss
m.RESPONSE_TIMEOUT = 0.5
ID = (0x1234, 0x5678, 0x0102, 0xABCD0001)
NEW_ID = 0x0B if args.mode == "unconfigured" else 0x0C
INQ = (("vendor", lss.CS_INQUIRE_VENDOR_ID), ("product", lss.CS_INQUIRE_PRODUCT_CODE),
       ("revision", lss.CS_INQUIRE_REVISION_NUMBER), ("serial", lss.CS_INQUIRE_SERIAL_NUMBER))


def lss_replies(cs, since):
    return [f for f in mon.get(0x7E4, since=since) if f[2] and f[2][0] == cs]


def expect_reply(name, fn, cs, want=True, wait=0.3):
    t = time.time()
    fn()
    time.sleep(wait)
    n = len(lss_replies(cs, t))
    chk.check(name, (n >= 1) == want,
              f"replies_0x{cs:02X}={n} expected={'reply' if want else 'none'}")


def configure(name, fn, want_ok=True):
    try:
        fn()
        chk.check(name, want_ok, "accepted (error code 0)")
    except LssError as e:
        chk.check(name, not want_ok, f"LssError: {e}")


# Wait for the device: heartbeat or boot-up of any node, or 1 s
end = time.time() + args.wait
while not mon.get() and time.time() < end:
    time.sleep(0.1)
time.sleep(0.5)

# 0. Identify non-configured remote slave (0x4C -> 0x50)
expect_reply("identify_non_configured", m.send_identify_non_configured_remote_slave,
             lss.CS_IDENTIFY_NON_CONFIGURED_SLAVE, want=args.mode == "unconfigured")

# 1. Identify remote slave with ranges (0x46..0x4B -> 0x4F)
expect_reply("identify_remote.match",
             lambda: m.send_identify_remote_slave(ID[0], ID[1], 0, 0xFFFF, 0, 0xFFFFFFFF),
             lss.CS_IDENTIFY_SLAVE, wait=0.5)
expect_reply("identify_remote.exact",
             lambda: m.send_identify_remote_slave(*ID[:2], ID[2], ID[2], ID[3], ID[3]),
             lss.CS_IDENTIFY_SLAVE, wait=0.5)
expect_reply("identify_remote.no_match_serial",
             lambda: m.send_identify_remote_slave(ID[0], ID[1], 0, 0xFFFF, 0, 0x1000),
             lss.CS_IDENTIFY_SLAVE, want=False, wait=0.5)
expect_reply("identify_remote.no_match_vendor",
             lambda: m.send_identify_remote_slave(0x9999, ID[1], 0, 0xFFFF, 0, 0xFFFFFFFF),
             lss.CS_IDENTIFY_SLAVE, want=False, wait=0.5)
print("INFO send_identify_remote_slave() returns None: python does not wait for 0x4F; "
      "the script counts replies on 0x7E4", flush=True)

# 2. Inquire in waiting state must give no answer
try:
    v = m.inquire_node_id()
    chk.fail("waiting.inquire_no_reply", f"answered node_id={v}")
except LssError as e:
    chk.ok("waiting.inquire_no_reply", str(e))

# 3. Fast scan (selects the device into configuration state)
t0 = time.time()
try:
    found, ident = m.fast_scan()
except LssError as e:
    found, ident = False, str(e)
dt = time.time() - t0
fast_ok = found and tuple(ident or ()) == ID
chk.check("fast_scan", fast_ok if args.mode == "unconfigured" else True,
          f"found={found} id={[hex(x) for x in ident] if isinstance(ident, list) else ident} "
          f"time={dt:.1f}s")

# 4. Select by switch state selective (also when fast scan already selected it)
m.send_switch_state_global(m.WAITING_STATE)
time.sleep(0.1)
try:
    ok = m.send_switch_state_selective(*ID)
    chk.check("switch_state_selective.match", ok, f"returned={ok}")
except LssError as e:
    chk.fail("switch_state_selective.match", f"LssError: {e}")

# 5. Inquire services in configuration state
for name, cs in INQ:
    def t(cs=cs, i=INQ.index((name, cs))):
        v = m.inquire_lss_address(cs)
        return v == ID[i], f"0x{v:08X}"
    chk.run(f"inquire.{name}", t)


def inq_id():
    v = m.inquire_node_id()
    want = 0xFF if args.mode == "unconfigured" else args.node
    return v == want, f"node_id=0x{v:02X} expected=0x{want:02X}"


chk.run("inquire.node_id", inq_id)

# 6. Configure node-ID: invalid values first
configure("configure_node_id.0_rejected", lambda: m.configure_node_id(0), want_ok=False)
configure("configure_node_id.128_rejected", lambda: m.configure_node_id(128), want_ok=False)
configure(f"configure_node_id.0x{NEW_ID:02X}", lambda: m.configure_node_id(NEW_ID))
chk.run("inquire.node_id_after_configure",
        lambda: (True, f"node_id=0x{m.inquire_node_id():02X} "
                       f"(CiA 305: inquire returns the active ID, the new one applies later)"))

# 7. Bit timing and store (node expected to reject or not support)
configure("configure_bit_timing.500k_table0_idx2", lambda: m.configure_bit_timing(2))
# CiA 305 v3.0.0 table 0: index 9 is automatic bit rate detection, so
# index 10 is the first index that is not valid.
configure("configure_bit_timing.invalid_idx10", lambda: m.configure_bit_timing(10), want_ok=False)
configure("store_configuration", m.store_configuration)

# 8. Switch to waiting state: the new node-ID becomes active
t_wait = time.time()
m.send_switch_state_global(m.WAITING_STATE)
time.sleep(1.0)
if args.mode == "configured":
    print("INFO configured device: sending NMT reset communication to apply the new ID",
          flush=True)
    t_wait = time.time()
    net.send_message(0, [0x82, args.node])
    time.sleep(1.0)
boots = [f for f in mon.get(0x700 + NEW_ID, since=t_wait) if f[2] == b"\x00"]
chk.check(f"bootup_with_new_id_0x{NEW_ID:02X}", len(boots) == 1,
          f"bootups={len(boots)} old_id_frames="
          f"{len(mon.get(0x700 + args.node, since=t_wait + 0.6))}")
hb_new = [f for f in mon.get(0x700 + NEW_ID, since=t_wait) if f[2] and f[2][0] != 0]
print(f"INFO heartbeats_from_new_id={len(hb_new)}", flush=True)

# 9. Select again, the node-ID now reads back as the new one
try:
    m.send_switch_state_selective(*ID)
    v = m.inquire_node_id()
    chk.check("inquire.node_id_after_apply", v == NEW_ID, f"node_id=0x{v:02X}")
except LssError as e:
    chk.fail("inquire.node_id_after_apply", f"LssError: {e}")

# 10. Configured device must not answer identify non-configured
m.send_switch_state_global(m.WAITING_STATE)
time.sleep(0.1)
expect_reply("identify_non_configured.after_config",
             m.send_identify_non_configured_remote_slave,
             lss.CS_IDENTIFY_NON_CONFIGURED_SLAVE, want=False)

# 11. Selective with a wrong serial: no response
try:
    ok = m.send_switch_state_selective(ID[0], ID[1], ID[2], 0x1)
    chk.check("switch_state_selective.no_match", not ok, f"returned={ok}")
except LssError as e:
    chk.ok("switch_state_selective.no_match", f"LssError: {e}")

# 12. Global switch to configuration state, inquire, then activate bit timing
m.send_switch_state_global(m.CONFIGURATION_STATE)
time.sleep(0.1)
chk.run("switch_state_global.config_inquire",
        lambda: (lambda v: (v == ID[3], f"serial=0x{v:08X}"))(
            m.inquire_lss_address(lss.CS_INQUIRE_SERIAL_NUMBER)))
t_act = time.time()
m.activate_bit_timing(100)
time.sleep(0.5)
after = [f for f in mon.get(since=t_act + 0.05) if f[1] != 0x7E5]
print(f"INFO activate_bit_timing(100 ms): frames from the bus in 50-500 ms after: "
      f"{len(after)} (CiA 305: the slave must be silent during 2 x switch delay)", flush=True)
time.sleep(0.5)
m.send_switch_state_global(m.WAITING_STATE)
mon.stop()
chk.finish()
