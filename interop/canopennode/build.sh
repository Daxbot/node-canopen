#!/usr/bin/env bash
# Build canopend, the CANopenLinux device, with the object dictionary in
# od/. The source goes to $INTEROP_OUT/CANopenLinux and the program to
# $INTEROP_OUT/canopend.
#
# Environment:
#   INTEROP_OUT          folder for the source and the program
#                        (default interop/out)
#   CANOPENLINUX_REF     commit, tag or branch of CANopenLinux
#                        (default: the commit in this file)
#   CANOPENNODE_REF      commit, tag or branch of CANopenNode. The default
#                        is the commit of the release v4.1, which is newer
#                        than the submodule commit of CANopenLinux. Give
#                        "master" to test the latest CANopenNode.

set -eu

HERE="$(cd "$(dirname "$0")" && pwd)"
OUT="${INTEROP_OUT:-$HERE/../out}"
SRC="$OUT/CANopenLinux"
LINUX_URL=https://github.com/CANopenNode/CANopenLinux.git
LINUX_REF="${CANOPENLINUX_REF:-f1348d4072cdabea4c3435a13c721ac29ab4cc91}"
NODE_REF="${CANOPENNODE_REF:-ac2140717c3c498d9b0351bce052bab630a74764}"

# Check out a ref in a repository. A commit that the repository has needs
# no network. A branch or a tag is fetched, so that it is the latest one.
checkout() {
    local repo="$1" ref="$2"
    if [[ "$ref" =~ ^[0-9a-f]{40}$ ]] \
        && git -C "$repo" cat-file -e "$ref^{commit}" 2>/dev/null; then
        git -C "$repo" checkout --quiet --detach "$ref"
        return
    fi
    git -C "$repo" fetch --quiet --tags origin
    git -C "$repo" checkout --quiet --detach "origin/$ref" 2>/dev/null \
        || git -C "$repo" checkout --quiet --detach "$ref"
}

mkdir -p "$OUT"
if [ ! -d "$SRC/.git" ]; then
    git clone --quiet "$LINUX_URL" "$SRC"
fi
checkout "$SRC" "$LINUX_REF"
git -C "$SRC" submodule update --quiet --init
checkout "$SRC/CANopenNode" "$NODE_REF"

# The application folder of the Makefile holds OD.h and OD.c. Copy them,
# because make writes the object files next to the source files.
APP="$OUT/canopend_od"
mkdir -p "$APP"
cp "$HERE/od/OD.h" "$HERE/od/OD.c" "$APP/"

make --no-print-directory -s -C "$SRC" clean
make --no-print-directory -s -C "$SRC" APPL_SRC="$APP" canopend
cp "$SRC/canopend" "$OUT/canopend"
# The storage files of an old build can have a different dictionary.
rm -rf "$OUT/canopend_storage"

echo "CANopenLinux $(git -C "$SRC" describe --always --tags)"
echo "CANopenNode $(git -C "$SRC/CANopenNode" describe --always --tags)"
