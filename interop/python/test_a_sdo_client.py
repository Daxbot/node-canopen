#!/usr/bin/env python3
"""Test A: python SdoClient -> node-canopen SdoServer (node-canopen sdo_server.js)."""

import math
import os
import struct

import canopen
from canopen.sdo import SdoAbortedError

from common import NODE_OUT, Checker, base_args, connect, load_eds, wait_for_sdo


p = base_args(__doc__, default_timeout=120)
p.add_argument("--eds", default=os.path.join(NODE_OUT, "node_sdo_server.eds"), help="EDS written by the node-canopen server")
args = p.parse_args()
chk = Checker(args.timeout)
net = connect(args.channel, args.verbose, args.interface)


od = load_eds(chk, args.eds, args.node, "eds.import_od_node_eds")
node = canopen.RemoteNode(args.node, od)
net.add_node(node)
node.sdo.RESPONSE_TIMEOUT = 1.0
sdo = node.sdo

if not chk.check("peer.sdo_reachable", wait_for_sdo(node, args.wait),
                 f"node 0x{args.node:02X} on {args.channel}"):
    chk.finish()


def same(a, b):
    if isinstance(a, float) or isinstance(b, float):
        return math.isclose(a, b, rel_tol=1e-6, abs_tol=1e-300)
    return a == b


def f32(x):
    return struct.unpack("<f", struct.pack("<f", x))[0]


# 1. Initial values set by the node script
initial = [
    (0x2000, "BOOLEAN", True),
    (0x2001, "INTEGER8", -100),
    (0x2002, "INTEGER16", -30000),
    (0x2003, "INTEGER24", -8000000),
    (0x2004, "INTEGER32", -2000000000),
    (0x2005, "INTEGER40", -500000000000),
    (0x2006, "INTEGER48", -100000000000000),
    (0x2007, "INTEGER56", -30000000000000000),
    (0x2008, "INTEGER64", -9000000000000000000),
    (0x2009, "UNSIGNED8", 200),
    (0x200A, "UNSIGNED16", 60000),
    (0x200B, "UNSIGNED24", 16000000),
    (0x200C, "UNSIGNED32", 4000000000),
    (0x200D, "UNSIGNED40", 1000000000000),
    (0x200E, "UNSIGNED48", 200000000000000),
    (0x200F, "UNSIGNED56", 60000000000000000),
    (0x2010, "UNSIGNED64", 18000000000000000000),
    (0x2011, "REAL32", 1.5),
    (0x2012, "REAL64", -2.25e100),
    (0x2013, "VISIBLE_STRING", "Hello interop"),
    (0x2014, "OCTET_STRING", b"\x01\x02\x03\x04\x05"),
    (0x2015, "UNICODE_STRING", "Uni"),
    (0x2016, "TIME_OF_DAY", b"\x00" * 6),
    (0x2017, "TIME_DIFFERENCE", b"\x00" * 6),
    (0x2018, "DOMAIN", b""),
    (0x2100, "RO_U32", 0x12345678),
    (0x2102, "CONST_U16", 0xBEEF),
    (0x2400, "LIMITED_U8", 15),
    (0x1008, "DEVICE_NAME", "node-canopen interop"),
]
for idx, name, exp in initial:
    def t(idx=idx, exp=exp):
        got = sdo[idx].raw
        return same(got, exp), f"0x{idx:04X} got={got!r} expected={exp!r}"
    chk.run(f"initial.{name}", t)

identity = {1: 0x1234, 2: 0x5678, 3: 1, 4: 0xABCD}
for sub, exp in identity.items():
    chk.run(f"initial.IDENTITY.sub{sub}",
            lambda sub=sub, exp=exp: (sdo[0x1018][sub].raw == exp,
                                      f"got=0x{sdo[0x1018][sub].raw:X} expected=0x{exp:X}"))

# 2. Write and read back each type, limits included.
# Each value is written once normally (expedited if it fits) and once with
# a forced segmented download, then read back with an SDO upload.
roundtrips = [
    (0x2000, "BOOLEAN", [False, True]),
    (0x2001, "INTEGER8", [-128, 127]),
    (0x2002, "INTEGER16", [-32768, 32767]),
    (0x2003, "INTEGER24", [-(2**23), 2**23 - 1, -1]),
    (0x2004, "INTEGER32", [-(2**31), 2**31 - 1]),
    (0x2005, "INTEGER40", [-(2**39), 2**39 - 1, -1]),
    (0x2006, "INTEGER48", [-(2**47), 2**47 - 1]),
    (0x2007, "INTEGER56", [-(2**55), 2**55 - 1]),
    (0x2008, "INTEGER64", [-(2**63), 2**63 - 1, -1]),
    (0x2009, "UNSIGNED8", [0, 255]),
    (0x200A, "UNSIGNED16", [0, 65535]),
    (0x200B, "UNSIGNED24", [0, 2**24 - 1]),
    (0x200C, "UNSIGNED32", [0, 2**32 - 1]),
    (0x200D, "UNSIGNED40", [0, 2**40 - 1]),
    (0x200E, "UNSIGNED48", [0, 2**48 - 1]),
    (0x200F, "UNSIGNED56", [0, 2**56 - 1]),
    (0x2010, "UNSIGNED64", [0, 2**64 - 1, 0x8000000000000001]),
    (0x2011, "REAL32", [f32(-3.25), f32(1e-20), f32(3.4e38)]),
    (0x2012, "REAL64", [-1.0e300, math.pi, 0.0]),
    (0x2016, "TIME_OF_DAY", [bytes([0x10, 0x20, 0x30, 0x0F, 0x34, 0x12])]),
    (0x2017, "TIME_DIFFERENCE", [bytes([0xFF, 0xFF, 0xFF, 0x0F, 0xFF, 0xFF])]),
]
for idx, name, values in roundtrips:
    var = sdo[idx]
    for v in values:
        def t_norm(var=var, v=v):
            var.raw = v
            got = var.raw
            return same(got, v), f"0x{var.index:04X} wrote={v!r} read={got!r}"
        chk.run(f"rw.{name}={v!r}", t_norm)

        def t_seg(var=var, v=v):
            data = var.od.encode_raw(v)
            sdo.download(var.index, 0, data, force_segment=True)
            got = var.od.decode_raw(sdo.upload(var.index, 0))
            return same(got, v), f"0x{var.index:04X} wrote={v!r} read={got!r}"
        chk.run(f"rw_forced_segment.{name}={v!r}", t_seg)

# 3. Strings of different lengths (expedited 1..4, segmented above)
for n in (1, 4, 5, 7, 8, 13, 14, 100):
    s = "".join(chr(0x41 + i % 26) for i in range(n))
    def t(s=s):
        sdo[0x2013].raw = s
        got = sdo[0x2013].raw
        return got == s, f"len={len(s)} read={got!r}"
    chk.run(f"string.VISIBLE_STRING.len{n}", t)

for s in ("A", "Uni", "Hällo ünïcode €", "x" * 60):
    def t(s=s):
        sdo[0x2015].raw = s
        got = sdo[0x2015].raw
        return got == s, f"wrote={s!r} read={got!r}"
    chk.run(f"string.UNICODE_STRING.len{len(s)}", t)

for n in (1, 3, 4, 5, 7, 14, 300):
    data = bytes((i * 37 + 11) & 0xFF for i in range(n))
    def t(data=data):
        sdo.download(0x2014, 0, data)
        got = sdo.upload(0x2014, 0)
        return got == data, f"len={len(data)} read_len={len(got)}"
    chk.run(f"string.OCTET_STRING.len{n}", t)


# Zero-length writes are an edge case: report them separately.
def zero_len(idx):
    def t():
        sdo.download(idx, 0, b"")
        got = sdo.upload(idx, 0)
        return got == b"", f"read={got!r}"
    return t
chk.run("string.OCTET_STRING.len0", zero_len(0x2014))
chk.run("string.DOMAIN_2018.len0", zero_len(0x2018))


# 4. DOMAIN transfers
def pattern(n, seed):
    return bytes((i * 131 + seed * 7 + (i >> 8)) & 0xFF for i in range(n))


def crc_flag(f):
    return getattr(getattr(f, "raw", f), "crc_supported", None)


def block_down(idx, data, crc):
    with sdo.open(idx, 0, "wb", size=len(data), block_transfer=True,
                  request_crc_support=crc) as f:
        f.write(data)
        return crc_flag(f)


def block_up(idx, crc):
    with sdo.open(idx, 0, "rb", block_transfer=True, request_crc_support=crc) as f:
        data = f.read()
        return data, crc_flag(f)


def describe(got, exp):
    diff = next((i for i, (a, b) in enumerate(zip(got, exp)) if a != b), None)
    return f"len={len(exp)} read_len={len(got)} first_diff={diff}"


big = bytes(i & 0xFF for i in range(2048))
chk.run("domain_2200.upload_segmented",
        lambda: (lambda g: (g == big, describe(g, big)))(sdo.upload(0x2200, 0)))
# A block upload without CRC is not tested: see "Not tested yet" in
# interop/README.md.
for crc in (True,):
    def t(crc=crc):
        got, neg = block_up(0x2200, crc)
        return got == big, f"{describe(got, big)} crc_requested={crc} crc_negotiated={neg}"
    chk.run(f"domain_2200.upload_block_{'crc' if crc else 'nocrc'}", t)

seed = 1
for n in (2048, 889, 890, 7, 1):
    for down in ("seg", "block_crc", "block_nocrc"):
        for up in ("seg", "block_crc"):
            seed += 1
            data = pattern(n, seed)
            def t(data=data, down=down, up=up):
                notes = []
                if down == "seg":
                    sdo.download(0x2201, 0, data)
                else:
                    neg = block_down(0x2201, data, down == "block_crc")
                    notes.append(f"down_crc_negotiated={neg}")
                if up == "seg":
                    got = sdo.upload(0x2201, 0)
                else:
                    got, neg = block_up(0x2201, up == "block_crc")
                    notes.append(f"up_crc_negotiated={neg}")
                notes.append(describe(got, data))
                return got == data, " ".join(notes)
            chk.run(f"domain_2201.len{n}.down_{down}.up_{up}", t)

# 5. Aborts
aborts = [
    ("abort.read_missing_index", lambda: sdo.upload(0x5FFF, 0), 0x06020000),
    ("abort.write_missing_index", lambda: sdo.download(0x5FFF, 0, b"\x01"), 0x06020000),
    ("abort.read_missing_subindex", lambda: sdo.upload(0x2300, 9), 0x06090011),
    ("abort.write_missing_subindex", lambda: sdo.download(0x2300, 9, b"\x01\x00"), 0x06090011),
    ("abort.write_ro", lambda: sdo.download(0x2100, 0, b"\x00\x00\x00\x00"), 0x06010002),
    ("abort.write_const", lambda: sdo.download(0x2102, 0, b"\x00\x00"), 0x06010002),
    ("abort.write_array_sub0", lambda: sdo.download(0x2300, 0, b"\x02"), 0x06010002),
    ("abort.read_wo", lambda: sdo.upload(0x2101, 0), 0x06010001),
    ("abort.read_wo_block", lambda: block_up(0x2101, True), 0x06010001),
    ("abort.write_limit_low", lambda: sdo.download(0x2400, 0, b"\x05"), 0x06090032),
    ("abort.write_limit_high", lambda: sdo.download(0x2400, 0, b"\x19"), 0x06090031),
    ("abort.write_length_too_high", lambda: sdo.download(0x200A, 0, b"\x01\x02\x03\x04"),
     (0x06070010, 0x06070012)),
    ("abort.write_length_too_low", lambda: sdo.download(0x200C, 0, b"\x01"),
     (0x06070010, 0x06070013)),
    ("abort.write_length_too_high_segmented",
     lambda: sdo.download(0x2004, 0, b"\x01" * 9, force_segment=True), (0x06070010, 0x06070012)),
    ("abort.block_download_ro", lambda: block_down(0x2100, b"\x00" * 4, True), 0x06010002),
]
for name, fn, exp in aborts:
    exp_t = exp if isinstance(exp, tuple) else (exp,)
    exp_s = "|".join(f"0x{c:08X}" for c in exp_t)
    def t(fn=fn, exp_t=exp_t, exp_s=exp_s):
        try:
            fn()
        except SdoAbortedError as e:
            return e.code in exp_t, f"code=0x{e.code:08X} expected={exp_s}"
        return False, f"no abort, expected={exp_s}"
    chk.run(name, t)

for v in (10, 20):
    def t(v=v):
        sdo[0x2400].raw = v
        got = sdo[0x2400].raw
        return got == v, f"wrote={v} read={got}"
    chk.run(f"limits.write_in_range={v}", t)
chk.run("limits.value_after_rejects", lambda: (sdo[0x2400].raw == 20, f"read={sdo[0x2400].raw}"))
chk.run("rw.write_only_accepts_write", lambda: sdo.download(0x2101, 0, struct.pack("<I", 7)))
chk.run("abort.server_recovers",
        lambda: (sdo[0x2100].raw == 0x12345678, f"read=0x{sdo[0x2100].raw:08X}"))


# 6. Array and record access through SdoArray / SdoRecord
def array_read():
    arr = sdo[0x2300]
    n = len(arr)
    vals = [arr[i].raw for i in range(1, n + 1)]
    return (n == 4 and vals == [11, 22, 33, 44]), f"len={n} values={vals}"
chk.run("array.len_and_raw", array_read)


def array_phys():
    vals = [sdo[0x2300][i].phys for i in range(1, 5)]
    return vals == [11, 22, 33, 44], f"phys={vals}"
chk.run("array.phys", array_phys)


def array_write():
    sdo[0x2300][3].phys = 3333
    by_name = sdo[0x2300]["Element 3"].raw
    return by_name == 3333, f"read_by_name={by_name}"
chk.run("array.write_phys_read_by_name", array_write)


def array_iter():
    subs = list(iter(sdo[0x2300]))
    return subs == [1, 2, 3, 4], f"subindexes={subs}"
chk.run("array.iter", array_iter)


def record_read():
    rec = sdo[0x2301]
    vals = (rec[1].raw, rec[2].raw, rec[3].raw)
    return vals == (7, "rec", -5), f"values={vals}"
chk.run("record.raw", record_read)


def record_by_name():
    rec = sdo[0x2301]
    rec["u8"].phys = 99
    rec["str"].raw = "record string longer than four"
    rec["i32"].raw = -123456
    vals = (rec["u8"].raw, rec["str"].raw, rec["i32"].phys)
    return vals == (99, "record string longer than four", -123456), f"values={vals}"
chk.run("record.write_read_by_name", record_by_name)


def record_desc():
    # No value descriptions exist in the EDS, so .desc must raise.
    try:
        d = sdo[0x2301]["u8"].desc
    except Exception as e:  # noqa: BLE001
        return True, f"raised {type(e).__name__} as expected (no value descriptions)"
    return False, f"returned {d!r}"
chk.run("record.desc_without_descriptions", record_desc)


def record_len():
    n = len(sdo[0x2301])
    return n == 3, f"len={n}"
chk.run("record.len", record_len)


# 7. File-like stream API
def stream_text():
    text = "stream text " * 5
    with sdo[0x2013].open("w", encoding="ascii", size=len(text)) as f:
        f.write(text)
    with sdo[0x2013].open("r", encoding="ascii") as f:
        got = f.read()
    return got == text, f"len={len(text)} read={got!r}"
chk.run("stream.text_rw", stream_text)


def stream_read_chunks(block):
    def t():
        parts = []
        with sdo.open(0x2200, 0, "rb", block_transfer=block, buffering=0 if not block else 1024) as f:
            while True:
                c = f.read(77)
                if not c:
                    break
                parts.append(c)
        got = b"".join(parts)
        return got == big, f"{describe(got, big)} chunks={len(parts)}"
    return t
chk.run("stream.read_2200_segmented_chunks", stream_read_chunks(False))
chk.run("stream.read_2200_block_chunks", stream_read_chunks(True))


def stream_write_chunks(block):
    def t():
        data = pattern(2000, 123 + block)
        with sdo.open(0x2201, 0, "wb", size=len(data), block_transfer=block) as f:
            for i in range(0, len(data), 333):
                f.write(data[i:i + 333])
        got = sdo.upload(0x2201, 0)
        return got == data, describe(got, data)
    return t
chk.run("stream.write_2201_segmented_chunks", stream_write_chunks(False))
chk.run("stream.write_2201_block_chunks", stream_write_chunks(True))


def stream_unknown_size():
    data = pattern(600, 7)
    with sdo.open(0x2201, 0, "wb") as f:  # size not indicated
        f.write(data)
    got = sdo.upload(0x2201, 0)
    return got == data, describe(got, data)
chk.run("stream.write_size_not_indicated", stream_unknown_size)


def stream_tell():
    # python-canopen ignores the size of a raw read and returns one segment
    # (1 to 7 bytes), so read until at least 100 bytes arrive. tell() must
    # then give the number of bytes read.
    with sdo.open(0x2200, 0, "rb", buffering=0) as f:
        got = b""
        while len(got) < 100:
            c = f.read(100 - len(got))
            if not c:
                break
            got += c
        pos = f.tell()
    return pos == len(got) and got == big[:len(got)], f"tell={pos} read_len={len(got)}"


chk.run("stream.tell", stream_tell)

chk.finish()
