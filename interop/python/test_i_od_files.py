#!/usr/bin/env python3
"""Test I: object dictionary files between python-canopen and node-canopen.

  export DIR      Write python-made files for node ObjectDictionary.fromFile:
                  DIR/py_full.eds, DIR/py_full.dcf (node-ID 0x0B), and
                  DIR/py_expected.json (what a reader must find).
  import FILE     import_od FILE (an EDS/DCF from node-canopen), check it
                  against FILE's JSON sidecar (FILE + ".json") if present,
                  and print a JSON dump of every entry.
  roundtrip FILE  import_od FILE, export_od as EDS and DCF, import again,
                  and compare the two dictionaries.
No CAN bus is used.
"""

import argparse
import io
import json
import os
import sys

import canopen
from canopen import objectdictionary as odm
from canopen.objectdictionary import datatypes as dt

TYPES = [  # (name, type, default, min, max)
    ("BOOLEAN", dt.BOOLEAN, True, None, None),
    ("INTEGER8", dt.INTEGER8, -100, -120, 120),
    ("INTEGER16", dt.INTEGER16, -30000, None, None),
    ("INTEGER24", dt.INTEGER24, -8000000, None, None),
    ("INTEGER32", dt.INTEGER32, -2000000000, -2000000001, 2000000000),
    ("INTEGER40", dt.INTEGER40, -500000000000, None, None),
    ("INTEGER48", dt.INTEGER48, -100000000000000, None, None),
    ("INTEGER56", dt.INTEGER56, -30000000000000000, None, None),
    ("INTEGER64", dt.INTEGER64, -9000000000000000000, None, None),
    ("UNSIGNED8", dt.UNSIGNED8, 200, 10, 250),
    ("UNSIGNED16", dt.UNSIGNED16, 60000, None, None),
    ("UNSIGNED24", dt.UNSIGNED24, 16000000, None, None),
    ("UNSIGNED32", dt.UNSIGNED32, 4000000000, None, None),
    ("UNSIGNED40", dt.UNSIGNED40, 1000000000000, None, None),
    ("UNSIGNED48", dt.UNSIGNED48, 200000000000000, None, None),
    ("UNSIGNED56", dt.UNSIGNED56, 60000000000000000, None, None),
    ("UNSIGNED64", dt.UNSIGNED64, 18000000000000000000, None, None),
    ("REAL32", dt.REAL32, 1.5, -10.0, 10.0),
    ("REAL64", dt.REAL64, -2.25e100, None, None),
    ("VISIBLE_STRING", dt.VISIBLE_STRING, "Hello interop", None, None),
    ("OCTET_STRING", dt.OCTET_STRING, b"\x01\x02\x03\x04\x05", None, None),
    ("UNICODE_STRING", dt.UNICODE_STRING, "Uni", None, None),
    ("DOMAIN", dt.DOMAIN, None, None, None),
]


def var(name, index, sub, dtype, access="rw", default=None, pdo=False, **kw):
    v = odm.ODVariable(name, index, sub)
    v.data_type = dtype
    v.access_type = access
    v.default = default
    v.pdo_mappable = pdo
    for k, val in kw.items():
        setattr(v, k, val)
    return v


def build_od():
    od = canopen.ObjectDictionary()
    od.device_information.vendor_name = "Interop"
    od.device_information.vendor_number = 0x1234
    od.device_information.product_name = "py_full"
    od.device_information.product_number = 0x5678
    od.device_information.revision_number = 0x0102
    od.device_information.order_code = "PY-1"
    od.device_information.allowed_baudrates = {125000, 250000, 500000, 1000000}
    od.device_information.simple_boot_up_slave = True
    od.device_information.nr_of_RXPDO = 1
    od.device_information.nr_of_TXPDO = 1
    od.device_information.LSS_supported = True
    od.add_object(var("Device type", 0x1000, 0, dt.UNSIGNED32, "ro", 0x00020192))
    od.add_object(var("Error register", 0x1001, 0, dt.UNSIGNED8, "ro", 0, pdo=True))
    od.add_object(var("Manufacturer device name", 0x1008, 0, dt.VISIBLE_STRING,
                      "const", "py_full device"))
    od.add_object(var("Producer heartbeat time", 0x1017, 0, dt.UNSIGNED16, "rw", 100))
    ident = odm.ODRecord("Identity object", 0x1018)
    for s, n, d in ((0, "Highest sub-index supported", 4), (1, "Vendor-ID", 0x1234),
                    (2, "Product code", 0x5678), (3, "Revision number", 0x0102),
                    (4, "Serial number", 0xABCD0001)):
        ident.add_member(var(n, 0x1018, s, dt.UNSIGNED8 if s == 0 else dt.UNSIGNED32,
                             "const" if s == 0 else "ro", d))
    od.add_object(ident)
    # SDO server parameter with $NODEID relative COB-IDs
    sdo = odm.ODRecord("SDO server parameter", 0x1200)
    sdo.add_member(var("Highest sub-index supported", 0x1200, 0, dt.UNSIGNED8, "const", 2))
    sdo.add_member(var("COB-ID client to server", 0x1200, 1, dt.UNSIGNED32, "ro", 0x600,
                       relative=True))
    sdo.add_member(var("COB-ID server to client", 0x1200, 2, dt.UNSIGNED32, "ro", 0x580,
                       relative=True))
    od.add_object(sdo)
    # RPDO1 / TPDO1 parameters and mapping
    for base, kind, cob, maps in ((0x1400, "RPDO", 0x200, [0x21000008, 0x21010010]),
                                  (0x1800, "TPDO", 0x180, [0x20090008, 0x200A0010])):
        com = odm.ODRecord(f"{kind} communication parameter", base)
        com.add_member(var("Highest sub-index supported", base, 0, dt.UNSIGNED8, "const",
                           5 if kind == "TPDO" else 2))
        com.add_member(var("COB-ID used by PDO", base, 1, dt.UNSIGNED32, "rw", cob,
                           relative=True))
        com.add_member(var("Transmission type", base, 2, dt.UNSIGNED8, "rw", 254))
        if kind == "TPDO":
            com.add_member(var("Inhibit time", base, 3, dt.UNSIGNED16, "rw", 100))
            com.add_member(var("Event timer", base, 5, dt.UNSIGNED16, "rw", 500))
        od.add_object(com)
        mp = odm.ODRecord(f"{kind} mapping parameter", base + 0x200)
        mp.add_member(var("Number of mapped objects", base + 0x200, 0, dt.UNSIGNED8, "rw",
                          len(maps)))
        for i in range(1, 9):
            mp.add_member(var(f"Mapping entry {i}", base + 0x200, i, dt.UNSIGNED32, "rw",
                              maps[i - 1] if i <= len(maps) else 0))
        od.add_object(mp)
    # One VAR per type at 0x2000 + i
    for i, (name, t, d, lo, hi) in enumerate(TYPES):
        v = var(name, 0x2000 + i, 0, t, "rw", d, pdo=t not in dt.DATA_TYPES)
        v.min, v.max = lo, hi
        od.add_object(v)
    # Access types
    od.add_object(var("RO U32", 0x2100, 0, dt.UNSIGNED32, "ro", 0x12345678, pdo=True))
    od.add_object(var("WO U32", 0x2101, 0, dt.UNSIGNED32, "wo", 0, pdo=True))
    od.add_object(var("CONST U16", 0x2102, 0, dt.UNSIGNED16, "const", 0xBEEF))
    od.add_object(var("RWR U8", 0x2103, 0, dt.UNSIGNED8, "rwr", 1, pdo=True))
    od.add_object(var("RWW U8", 0x2104, 0, dt.UNSIGNED8, "rww", 2, pdo=True))
    # ARRAY of 4 U16, RECORD of mixed types
    arr = odm.ODArray("U16 array", 0x2300)
    arr.add_member(var("Highest sub-index supported", 0x2300, 0, dt.UNSIGNED8, "ro", 4))
    for s, d in zip(range(1, 5), (11, 22, 33, 44)):
        arr.add_member(var(f"Element {s}", 0x2300, s, dt.UNSIGNED16, "rw", d, pdo=True))
    od.add_object(arr)
    rec = odm.ODRecord("Mixed record", 0x2301)
    rec.add_member(var("Highest sub-index supported", 0x2301, 0, dt.UNSIGNED8, "const", 3))
    rec.add_member(var("u8", 0x2301, 1, dt.UNSIGNED8, "rw", 7))
    rec.add_member(var("str", 0x2301, 2, dt.VISIBLE_STRING, "rw", "rec"))
    rec.add_member(var("i32", 0x2301, 3, dt.INTEGER32, "rw", -5))
    od.add_object(rec)
    # Factor, unit, description, value descriptions, bit definitions
    v = var("Scaled temperature", 0x2400, 0, dt.INTEGER16, "ro", 250, pdo=True,
            factor=0.1, unit="degC", description="Temperature in 0.1 degC")
    od.add_object(v)
    v = var("Mode", 0x2401, 0, dt.UNSIGNED8, "rw", 1)
    v.add_value_description(0, "Off")
    v.add_value_description(1, "On")
    v.add_value_description(2, "Auto")
    od.add_object(v)
    v = var("Status bits", 0x2402, 0, dt.UNSIGNED16, "ro", 0)
    v.add_bit_definition("READY", [0])
    v.add_bit_definition("FAULT", [3])
    od.add_object(v)
    return od


def describe(od):
    out = {}
    for obj in od.values():
        subs = list(obj.values()) if isinstance(obj, (odm.ODRecord, odm.ODArray)) else [obj]
        kind = type(obj).__name__
        for v in subs:
            d = v.default
            val = getattr(v, "value", None)
            out[f"{v.index:04X}sub{v.subindex}"] = {
                "kind": kind, "name": v.name, "type": v.data_type, "access": v.access_type,
                "default": d.hex() if isinstance(d, bytes) else d,
                "value": val.hex() if isinstance(val, bytes) else val,
                "min": v.min, "max": v.max, "pdo": v.pdo_mappable,
                "relative": v.relative, "factor": v.factor, "unit": v.unit,
                "value_descriptions": {str(k): x for k, x in v.value_descriptions.items()}
                or None,
            }
    return out


def load(path, node_id, check):
    """import_od; on failure report it and retry with an empty [DummyUsage]
    section removed."""
    import re
    import tempfile
    try:
        od = canopen.import_od(path, node_id)
        check("import_od", True, path)
        return od
    except Exception as e:  # noqa: BLE001
        check("import_od", False, f"{type(e).__name__}: {e}")
    text = open(path, newline="").read()
    text = re.sub(r"\[DummyUsage\]\r?\n(?=\r?\n|\[)", "", text)
    with tempfile.NamedTemporaryFile("w", suffix=os.path.splitext(path)[1], delete=False,
                                     newline="") as f:
        f.write(text)
    od = canopen.import_od(f.name, node_id)
    os.unlink(f.name)
    print("INFO continuing with the empty [DummyUsage] section removed", flush=True)
    return od


def main():
    ap = argparse.ArgumentParser(description=__doc__,
                                 formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("cmd", choices=("export", "import", "roundtrip"))
    ap.add_argument("path")
    ap.add_argument("--node", type=lambda s: int(s, 0), default=0x0B)
    a = ap.parse_args()
    failed = 0

    def check(name, cond, detail=""):
        nonlocal failed
        failed += not cond
        print(f"{'PASS' if cond else 'FAIL'} {name} {detail}".rstrip(), flush=True)

    if a.cmd == "export":
        os.makedirs(a.path, exist_ok=True)
        od = build_od()
        eds = os.path.join(a.path, "py_full.eds")
        dcf = os.path.join(a.path, "py_full.dcf")
        canopen.export_od(od, eds)
        od.node_id = a.node
        od.bitrate = 500000
        # ParameterValue in the DCF for a few entries
        od[0x2009].value = 201
        od[0x2013].value = "dcf value"
        od[0x2300][2].value = 222
        canopen.export_od(od, dcf)
        exp = describe(build_od())
        exp["_dcf"] = {"node_id": a.node, "bitrate": 500000,
                       "ParameterValue": {"2009sub0": 201, "2013sub0": "dcf value",
                                          "2300sub2": 222},
                       "1200sub1_resolved": 0x600 + a.node, "1800sub1_resolved": 0x180 + a.node}
        with open(os.path.join(a.path, "py_expected.json"), "w") as f:
            json.dump(exp, f, indent=1, sort_keys=True)
        for path in (eds, dcf):
            try:
                od2 = canopen.import_od(path, a.node)
                check(f"self_import.{os.path.basename(path)}", len(od2) == len(od),
                      f"objects={len(od2)}")
            except Exception as e:  # noqa: BLE001
                check(f"self_import.{os.path.basename(path)}", False, f"{type(e).__name__}: {e}")
        # Patched copies: python export bugs fixed by text, so a reader can test
        # the rest of the file. Raw files show what python really writes.
        import re
        for path in (eds, dcf):
            text = open(path).read()
            text = re.sub(r"(DefaultValue|ParameterValue)=0x-([0-9A-F]+)",
                          lambda m: f"{m.group(1)}=-{int(m.group(2), 16)}", text)
            text = re.sub(r"(\[(?:1200sub[12]|1400sub1|1800sub1)\]\n(?:.*\n)*?DefaultValue=)(0x[0-9A-F]+)",
                          lambda m: f"{m.group(1)}$NODEID+{m.group(2)}", text)
            patched = path.replace("py_full", "py_full_patched")
            open(patched, "w").write(text)
            print(f"INFO wrote {patched}")
        print(f"INFO wrote {eds} {dcf} {os.path.join(a.path, 'py_expected.json')}")

    elif a.cmd == "import":
        od = load(a.path, a.node, check)
        got = describe(od)
        side = a.path + ".json"
        if not os.path.exists(side):
            side = os.path.splitext(a.path)[0] + ".json"
        if os.path.exists(side):
            exp = json.load(open(side))
            for key, e in sorted(exp.items()):
                if key.startswith("_"):
                    continue
                g = got.get(key)
                if g is None:
                    check(f"entry.{key}", False, "missing")
                    continue
                diffs = {k: (g.get(k), v) for k, v in e.items()
                         if k in g and v is not None and g.get(k) != v
                         and not (isinstance(v, float) and isinstance(g.get(k), float)
                                  and abs(v - g[k]) <= abs(v) * 1e-6)
                         # JS sidecars hold 64-bit integers as strings
                         and not (isinstance(v, str) and isinstance(g.get(k), int)
                                  and str(g[k]) == v)}
                check(f"entry.{key}", not diffs,
                      " ".join(f"{k}: got={gv!r} want={wv!r}" for k, (gv, wv) in diffs.items()))
            extra = sorted(set(got) - set(k for k in exp if not k.startswith("_")))
            if extra:
                print(f"INFO entries not in sidecar: {extra}")
        print("DUMP " + json.dumps(got, sort_keys=True, default=str))

    else:
        od = load(a.path, a.node, check)
        for doc_type in ("eds", "dcf"):
            buf = io.StringIO()
            canopen.export_od(od, buf, doc_type=doc_type)
            buf.seek(0)
            buf.name = f"roundtrip.{doc_type}"
            od2 = canopen.import_od(buf, a.node)
            d1, d2 = describe(od), describe(od2)
            if doc_type == "eds":  # EDS has no ParameterValue
                for d in (d1, d2):
                    for e in d.values():
                        e["value"] = None
            diff = {k: (d1.get(k), d2.get(k)) for k in set(d1) | set(d2) if d1.get(k) != d2.get(k)}
            check(f"roundtrip.{doc_type}", not diff,
                  "; ".join(f"{k}: {v[0]} -> {v[1]}" for k, v in sorted(diff.items())[:5]))
    sys.exit(1 if failed else 0)


if __name__ == "__main__":
    main()
