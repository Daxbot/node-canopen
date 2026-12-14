#!/usr/bin/env bash
# Run the interop pairs: one node-canopen peer and one python-canopen script
# on a virtual CAN interface. Run with no argument for all pairs, or name
# the pairs, for example: interop/run.sh sdo_client nmt_master
#
# Environment:
#   INTEROP_CHANNEL  vcan interface (default vcan0). A real interface is
#                    refused, because the tests send NMT and LSS commands.
#   INTEROP_OUT      folder for files and logs (default interop/out)
#   PYTHON           Python that has canopen installed (default python3)

set -u

HERE="$(cd "$(dirname "$0")" && pwd)"
export INTEROP_CHANNEL="${INTEROP_CHANNEL:-vcan0}"
export INTEROP_OUT="${INTEROP_OUT:-$HERE/out}"
PYTHON="${PYTHON:-python3}"
NODE="${NODE:-node}"

if ! ip -d link show "$INTEROP_CHANNEL" 2>/dev/null | grep -qw vcan; then
    echo "ERROR $INTEROP_CHANNEL is not a vcan interface" >&2
    exit 2
fi

mkdir -p "$INTEROP_OUT/logs"
RESULTS="$INTEROP_OUT/results.txt"
: > "$RESULTS"
FAILED=0
PIDS=()

stop_peers() {
    for pid in "${PIDS[@]}"; do
        kill "$pid" 2>/dev/null
    done
    for pid in "${PIDS[@]}"; do
        wait "$pid" 2>/dev/null
    done
    PIDS=()
}
trap stop_peers EXIT

# Start a node peer in the background, and wait until it prints READY.
start_node() {
    local log="$1"; shift
    "$NODE" "$HERE/node/$1" "${@:2}" > "$log" 2>&1 &
    PIDS+=($!)
    for _ in $(seq 50); do
        grep -q '^READY' "$log" && return 0
        kill -0 "${PIDS[-1]}" 2>/dev/null || break
        sleep 0.1
    done
    echo "ERROR node peer $1 did not start" >&2
    cat "$log" >&2
    return 1
}

# Record the result of one pair. The python script must print a SUMMARY
# line, and neither the python log nor the node log can have a FAIL line.
record() {
    local name="$1" log="$2" nodelog="$3"
    local summary fails
    summary="$(grep '^SUMMARY' "$log" | tail -1)"
    fails="$(grep -h '^FAIL' "$log" "$nodelog" 2>/dev/null)"
    if [ -n "$summary" ] && [ -z "$fails" ]; then
        echo "PASS $name $summary" | tee -a "$RESULTS"
    else
        echo "FAIL $name ${summary:-no SUMMARY}" | tee -a "$RESULTS"
        [ -n "$fails" ] && sed 's/^/    /' <<< "$fails"
        FAILED=1
    fi
}

# Pair: the node peer starts first, then the python script runs.
node_first() {
    local name="$1" peer="$2" script="$3"; shift 3
    local log="$INTEROP_OUT/logs/$name"
    # A peer can read the python log at exit, for example its EXPECT line.
    export INTEROP_PY_LOG="$log.py.log"
    rm -f "$log.py.log"
    if start_node "$log.node.log" $peer; then
        "$PYTHON" "$HERE/python/$script" "$@" > "$log.py.log" 2>&1
        # Stop the peer first: it prints its own results when it stops.
        stop_peers
        record "$name" "$log.py.log" "$log.node.log"
    else
        stop_peers
        echo "FAIL $name node peer did not start" | tee -a "$RESULTS"
        FAILED=1
    fi
}

# Pair: the python script starts first, then the node peer runs.
python_first() {
    local name="$1" peer="$2" script="$3"; shift 3
    local log="$INTEROP_OUT/logs/$name"
    "$PYTHON" "$HERE/python/$script" "$@" > "$log.py.log" 2>&1 &
    local py=$!
    sleep 1
    start_node "$log.node.log" $peer
    wait "$py"
    record "$name" "$log.py.log" "$log.node.log"
    stop_peers
}

# Test I uses no bus. Python and node each read the files of the other.
od_files() {
    local dir="$INTEROP_OUT/od_files" log="$INTEROP_OUT/logs/od_files"
    local py="$HERE/python/test_i_od_files.py"
    rm -rf "$dir"
    {
        "$PYTHON" "$py" export "$dir"
        "$NODE" "$HERE/node/od_files.js" read "$dir"
        "$NODE" "$HERE/node/od_files.js" write "$dir"
        for f in node_full.eds node_full.dcf; do
            "$PYTHON" "$py" import "$dir/$f" --node 0x0A | grep -v '^DUMP' \
                | sed "s/^\(PASS\|FAIL\) /\1 $f./"
            "$PYTHON" "$py" roundtrip "$dir/$f" --node 0x0A \
                | sed "s/^\(PASS\|FAIL\) /\1 $f./"
        done
    } > "$log.py.log" 2>&1
    local pass fail
    pass=$(grep -c '^PASS' "$log.py.log")
    fail=$(grep -c '^FAIL' "$log.py.log")
    echo "SUMMARY passed=$pass failed=$fail" >> "$log.py.log"
    : > "$log.node.log"
    record od_files "$log.py.log" "$log.node.log"
}

# Test J needs two node devices on the bus.
scanner() {
    local log="$INTEROP_OUT/logs/scanner"
    if start_node "$log.node.log" pdo_node.js \
        && start_node "$log.node2.log" sdo_server.js 0x0C; then
        "$PYTHON" "$HERE/python/test_j_scanner.py" > "$log.py.log" 2>&1
        stop_peers
        cat "$log.node2.log" >> "$log.node.log"
        record scanner "$log.py.log" "$log.node.log"
    else
        stop_peers
        echo "FAIL scanner node peers did not start" | tee -a "$RESULTS"
        FAILED=1
    fi
}

run() {
    case "$1" in
        sdo_client) node_first sdo_client "sdo_server.js" test_a_sdo_client.py ;;
        sdo_server)
            "$NODE" "$HERE/node/test_od.js"
            python_first sdo_server "sdo_client.js" test_b_sdo_server.py --duration 30 ;;
        nmt_master)
            rm -f "$INTEROP_OUT/node_nmt_slave.eds"
            node_first nmt_master "nmt_slave.js" test_c_nmt_master.py ;;
        # python-canopen LocalNode does not leave INITIALISING after a
        # reset, so the script does the reset steps (--app-reset).
        nmt_slave)
            python_first nmt_slave "nmt_master.js" test_c_nmt_slave.py \
                --duration 40 --app-reset ;;
        pdo)
            rm -f "$INTEROP_OUT/node_pdo.eds"
            node_first pdo "pdo_node.js" test_d_pdo.py ;;
        services_consume)
            node_first services_consume "services_node.js consume" \
                test_efg_services.py produce ;;
        services_produce)
            python_first services_produce "services_node.js produce" \
                test_efg_services.py consume ;;
        lss_unconfigured)
            node_first lss_unconfigured "lss_slave.js unconfigured" \
                test_h_lss.py unconfigured ;;
        lss_configured)
            node_first lss_configured "lss_slave.js configured" \
                test_h_lss.py configured ;;
        od_files) od_files ;;
        scanner) scanner ;;
        *) echo "ERROR unknown pair $1" >&2; FAILED=1 ;;
    esac
}

ALL=(sdo_client sdo_server nmt_master nmt_slave pdo
    services_consume services_produce lss_unconfigured lss_configured
    od_files scanner)
for pair in "${@:-${ALL[@]}}"; do
    run "$pair"
done

echo
cat "$RESULTS"
exit "$FAILED"
