#!/usr/bin/env bash
# Run the CANopenNode interop pairs: node-canopen and canopend, the
# CANopenLinux device, on a virtual CAN interface. Run with no argument for
# all pairs, or name the pairs, for example:
#   interop/canopennode/run.sh sdo_client pdo
#
# Environment:
#   INTEROP_CHANNEL  vcan interface (default vcan0). A real interface is
#                    refused, because the tests send NMT and LSS commands.
#   INTEROP_OUT      folder for the build, files and logs
#                    (default interop/out)
#   CANOPENLINUX_REF, CANOPENNODE_REF
#                    the versions to build, see build.sh
#   CANOPEND         a canopend program to use. The script then does not
#                    build canopend.

set -u

HERE="$(cd "$(dirname "$0")" && pwd)"
export INTEROP_CHANNEL="${INTEROP_CHANNEL:-vcan0}"
export INTEROP_OUT="${INTEROP_OUT:-$HERE/../out}"
NODE="${NODE:-node}"

if ! ip -d link show "$INTEROP_CHANNEL" 2>/dev/null | grep -qw vcan; then
    echo "ERROR $INTEROP_CHANNEL is not a vcan interface" >&2
    exit 2
fi

if [ -z "${CANOPEND:-}" ]; then
    "$HERE/build.sh" || exit 2
fi

mkdir -p "$INTEROP_OUT/logs"
RESULTS="$INTEROP_OUT/results_canopennode.txt"
: > "$RESULTS"
FAILED=0

# Run one pair. The pair passes if the script exits with 0, prints a
# SUMMARY line, and prints no FAIL line.
run() {
    local name="$1"
    local log="$INTEROP_OUT/logs/canopennode_$name.log"
    if [ ! -f "$HERE/$name.js" ]; then
        echo "ERROR unknown pair $name" >&2
        FAILED=1
        return
    fi

    "$NODE" "$HERE/$name.js" > "$log" 2>&1
    local code=$?
    local summary fails
    summary="$(grep '^SUMMARY' "$log" | tail -1)"
    fails="$(grep '^FAIL' "$log")"
    if [ "$code" -eq 0 ] && [ -n "$summary" ] && [ -z "$fails" ]; then
        echo "PASS $name $summary" | tee -a "$RESULTS"
    else
        echo "FAIL $name ${summary:-no SUMMARY} exit=$code" | tee -a "$RESULTS"
        [ -n "$fails" ] && sed 's/^/    /' <<< "$fails"
        FAILED=1
    fi
}

ALL=(sdo_client sdo_server nmt_master nmt_slave pdo services
    lss_master lss_slave)
for pair in "${@:-${ALL[@]}}"; do
    run "$pair"
done

echo
cat "$RESULTS"
exit "$FAILED"
