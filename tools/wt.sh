#!/bin/bash
# Prepare a git worktree of this repo for isolated work alongside the main checkout.
# Downloads (data/cache) and node_modules are shared by symlink; built tiles (data/out) are
# either linked read-only or copied so that this checkout can rewrite them.
#   tools/wt.sh link   data/out -> symlink to the main checkout's (never write into it)
#   tools/wt.sh copy   data/out -> private copy (for work that rebuilds tiles or features)
#   tools/wt.sh sync   (copy mode) fetch tiles that exist in main but not here yet
set -e
MAIN=${BA_MAIN:-/home/user/big-alta-100k}
HERE=$(git rev-parse --show-toplevel)
if [ "$HERE" = "$MAIN" ]; then echo "this is the main checkout; nothing to do"; exit 0; fi
mkdir -p "$HERE/data"
[ -e "$HERE/node_modules" ] || ln -s "$MAIN/node_modules" "$HERE/node_modules"
# common.py creates empty data/cache and data/out on import; replace empties with links
for d in cache out; do
  if [ -d "$HERE/data/$d" ] && [ ! -L "$HERE/data/$d" ] && [ -z "$(ls -A "$HERE/data/$d" | grep -v '^src$')" ]; then rm -rf "$HERE/data/$d"; fi
done
[ -e "$HERE/data/cache" ] || ln -s "$MAIN/data/cache" "$HERE/data/cache"
case "$1" in
  link) [ -e "$HERE/data/out" ] || ln -s "$MAIN/data/out" "$HERE/data/out" ;;
  copy) if [ -L "$HERE/data/out" ]; then rm "$HERE/data/out"; fi; mkdir -p "$HERE/data/out"; rsync -a "$MAIN/data/out/" "$HERE/data/out/" ;;
  sync) if [ -L "$HERE/data/out" ]; then echo "data/out is a link; nothing to sync"; else rsync -a --ignore-existing "$MAIN/data/out/" "$HERE/data/out/"; fi ;;
  *) echo "usage: tools/wt.sh link|copy|sync"; exit 1 ;;
esac
ls -ld "$HERE/data/cache" "$HERE/data/out" "$HERE/node_modules"
