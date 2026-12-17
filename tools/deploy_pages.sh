#!/usr/bin/env bash
# Publish the built site to the gh-pages branch, which GitHub Pages serves from its root.
#
#   npm run build            # writes dist/
#   tools/deploy_pages.sh    # commits dist/ (plus .nojekyll) to gh-pages and pushes it
#
# The site is committed straight from dist/ through a temporary index, so the working tree and the
# current branch are not touched. Each deploy is a new commit on top of the previous one.
# DEPLOY_MESSAGE overrides the commit message; DEPLOY_REMOTE the remote (default origin).
set -euo pipefail
cd "$(dirname "$0")/.."
REPO="$(pwd)"
SITE="${1:-dist}"
REMOTE="${DEPLOY_REMOTE:-origin}"
BRANCH=gh-pages
[ -f "$SITE/index.html" ] || { echo "no $SITE/index.html: run 'npm run build' first" >&2; exit 1; }

SRC="$(git rev-parse --short HEAD)"
git diff --quiet HEAD -- src pipeline tools package.json 2>/dev/null || SRC="$SRC plus uncommitted changes"
MSG="${DEPLOY_MESSAGE:-Deploy site built from $SRC}"

TMP="$(mktemp -d)"; trap 'rm -rf "$TMP"' EXIT
export GIT_DIR="$REPO/.git" GIT_INDEX_FILE="$TMP/index"
# -f: dist/ is ignored on the source branch
(cd "$SITE" && git --work-tree=. add -A -f .)
# without .nojekyll, Pages runs the files through Jekyll, which is slow and drops some names
git update-index --add --cacheinfo "100644,$(git hash-object -w --stdin </dev/null),.nojekyll"
TREE="$(git write-tree)"

PARENT=()
if git fetch -q "$REMOTE" "$BRANCH" 2>/dev/null; then
  PREV="$(git rev-parse FETCH_HEAD)"
  if [ "$(git rev-parse "$PREV^{tree}")" = "$TREE" ]; then echo "gh-pages already holds this build ($PREV)"; exit 0; fi
  PARENT=(-p "$PREV")
fi
COMMIT="$(printf '%s\n' "$MSG" | git commit-tree "$TREE" "${PARENT[@]}")"
echo "site: $(git ls-tree -r --name-only "$TREE" | wc -l) files, commit $COMMIT"
git push "$REMOTE" "$COMMIT:refs/heads/$BRANCH"
