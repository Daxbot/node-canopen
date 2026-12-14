"""Shared helpers for the python-canopen <-> node-canopen interop scripts."""

import argparse
import os
import sys
import threading
import time
import traceback

import canopen

HERE = os.path.dirname(os.path.abspath(__file__))


def base_args(description, default_timeout=60.0):
    p = argparse.ArgumentParser(description=description)
    p.add_argument("--channel", default=os.environ.get("INTEROP_CHANNEL", "vcan0"),
                   help="SocketCAN interface (default $INTEROP_CHANNEL or vcan0)")
    p.add_argument("--interface", default="socketcan",
                   help="python-can interface (default socketcan; 'virtual' for self-tests)")
    p.add_argument("--node", type=lambda s: int(s, 0), default=0x0A,
                   help="node-canopen device node ID (default 0x0A)")
    p.add_argument("--local", type=lambda s: int(s, 0), default=0x0B,
                   help="python node ID when python is a node (default 0x0B)")
    p.add_argument("--timeout", type=float, default=default_timeout,
                   help="hard limit for the whole script in seconds")
    p.add_argument("--wait", type=float, default=15.0,
                   help="seconds to wait for the peer to appear")
    p.add_argument("-v", "--verbose", action="store_true", help="debug logging")
    return p


class Checker:
    def __init__(self, timeout):
        self.passed = 0
        self.failed = 0
        self._lock = threading.Lock()
        t = threading.Timer(timeout, self._on_timeout)
        t.daemon = True
        t.start()

    def _on_timeout(self):
        print(f"FAIL watchdog script exceeded timeout "
              f"(passed={self.passed} failed={self.failed})", flush=True)
        os._exit(3)

    def ok(self, name, detail=""):
        with self._lock:
            self.passed += 1
        print(f"PASS {name} {detail}".rstrip(), flush=True)

    def fail(self, name, detail=""):
        with self._lock:
            self.failed += 1
        print(f"FAIL {name} {detail}".rstrip(), flush=True)

    def check(self, name, cond, detail=""):
        (self.ok if cond else self.fail)(name, detail)
        return cond

    def run(self, name, fn):
        """Run fn(); an exception is a FAIL. fn returns (cond, detail) or None (= pass)."""
        try:
            res = fn()
        except Exception as e:  # noqa: BLE001
            self.fail(name, f"exception {type(e).__name__}: {e}")
            if os.environ.get("INTEROP_TRACE"):
                traceback.print_exc()
            return False
        if res is None:
            self.ok(name)
            return True
        cond, detail = res
        return self.check(name, cond, detail)

    def finish(self):
        print(f"SUMMARY passed={self.passed} failed={self.failed}", flush=True)
        sys.stdout.flush()
        os._exit(0 if self.failed == 0 else 1)


def connect(channel, verbose=False, interface="socketcan"):
    if verbose:
        import logging
        logging.basicConfig(level=logging.DEBUG)
    net = canopen.Network()
    net.connect(interface=interface, channel=channel)
    return net


def wait_for_sdo(node, seconds, index=0x1000):
    """Poll an SDO upload until the server answers (any answer, abort included)."""
    end = time.time() + seconds
    while time.time() < end:
        try:
            node.sdo.upload(index, 0)
            return True
        except canopen.SdoAbortedError:
            return True
        except canopen.SdoCommunicationError:
            time.sleep(0.2)
    return False


# Files that the Node peers write, and files that the scripts make.
NODE_OUT = os.environ.get("INTEROP_OUT", os.path.join(HERE, "..", "out"))
SCRATCH = os.path.join(NODE_OUT, "scratch")


def load_eds(chk, path, node_id, check_name="eds.import_od"):
    """import_od the file; on failure record a FAIL, remove an empty
    [DummyUsage] section in a scratch copy and try again."""
    import re
    try:
        od = canopen.import_od(path, node_id)
        chk.ok(check_name, path)
        return od
    except Exception as e:  # noqa: BLE001
        chk.fail(check_name, f"{type(e).__name__}: {e}")
    text = open(path, newline="").read()
    text = re.sub(r"\[DummyUsage\]\r?\n(?=\r?\n|\[)", "", text)
    os.makedirs(SCRATCH, exist_ok=True)
    patched = os.path.join(SCRATCH, "patched_" + os.path.basename(path))
    with open(patched, "w", newline="") as f:
        f.write(text)
    od = canopen.import_od(patched, node_id)
    print(f"INFO using patched EDS {patched} (empty [DummyUsage] removed)", flush=True)
    return od


class Monitor:
    """Second bus handle that records every frame on the bus, including the
    frames this process sends (SocketCAN loops them back to other sockets)."""

    def __init__(self, channel, interface="socketcan"):
        import can
        self.frames = []  # (timestamp, can_id, data, is_rtr)
        self._lock = threading.Lock()
        self._stop = threading.Event()
        self._bus = can.Bus(interface=interface, channel=channel)
        threading.Thread(target=self._run, daemon=True).start()

    def _run(self):
        while not self._stop.is_set():
            m = self._bus.recv(0.1)
            if m is not None and not m.is_error_frame:
                with self._lock:
                    self.frames.append((m.timestamp, m.arbitration_id, bytes(m.data),
                                        m.is_remote_frame))

    def clear(self):
        with self._lock:
            self.frames.clear()

    def get(self, can_id=None, rtr=None, since=None):
        with self._lock:
            return [f for f in self.frames
                    if (can_id is None or f[1] == can_id)
                    and (rtr is None or f[3] == rtr)
                    and (since is None or f[0] >= since)]

    def stop(self):
        self._stop.set()


def wait_file(path, seconds):
    end = time.time() + seconds
    while not os.path.exists(path) and time.time() < end:
        time.sleep(0.2)
    return os.path.exists(path)
