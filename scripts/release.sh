#!/usr/bin/env bash
# scripts/release.sh — cut a new hivemind release.
#
# What it does (in order):
#   1. Verifies a clean working tree and that you're on main.
#   2. Computes the next version: YYYY.M.N, the Nth release of that month (from 0).
#   3. Updates `version` in apps/*/package.json + packages/*/package.json
#      + root package.json. Keeps them in lockstep.
#   4. Adds a CHANGELOG.md skeleton entry for the new version (if missing).
#   5. Commits "chore(release): vX.Y.Z" and creates an annotated tag.
#   6. Pushes branch + tag → fires .github/workflows/release.yml on GitHub
#      Actions, which builds the CLI + AppImage and publishes the Release.
#
# Usage:
#   ./scripts/release.sh                # 2026.9.0, then 2026.9.1 …; 2026.10.0 next month
#   ./scripts/release.sh 2026.9.4       # explicit
#   ./scripts/release.sh --dry-run      # show the plan, don't write anything
#
# Pre-flight is intentionally strict — releases are visible to users.
#
set -euo pipefail

RED='\033[0;31m'; GREEN='\033[0;32m'; YELLOW='\033[1;33m'; BLUE='\033[0;34m'; NC='\033[0m'
say()  { printf '%b\n' "${BLUE}▸${NC} $*"; }
ok()   { printf '%b\n' "${GREEN}✓${NC} $*"; }
warn() { printf '%b\n' "${YELLOW}!${NC} $*"; }
die()  { printf '%b\n' "${RED}✗${NC} $*" >&2; exit 1; }

DRY=0
ARG=""
for a in "$@"; do
  case "$a" in
    --dry-run) DRY=1 ;;
    *.*.*) ARG="$a" ;;
    -h|--help) sed -n '2,22p' "$0"; exit 0 ;;
    *) die "unknown arg: $a" ;;
  esac
done

# Resolve repo root + cd to it.
ROOT="$(git rev-parse --show-toplevel 2>/dev/null)" || die "not in a git repo"
cd "$ROOT"

# 1. Clean tree + on main + remote up-to-date.
say "pre-flight checks"
git diff --quiet || die "working tree dirty — commit or stash first"
git diff --cached --quiet || die "staged but uncommitted changes — commit first"
BRANCH=$(git rev-parse --abbrev-ref HEAD)
[ "$BRANCH" = "main" ] || die "not on main (on '$BRANCH'). Switch: git switch main"
say "fetching origin/main"
git fetch origin main --tags --quiet
LOCAL=$(git rev-parse HEAD)
REMOTE=$(git rev-parse origin/main)
[ "$LOCAL" = "$REMOTE" ] || die "local main is not up-to-date with origin/main. Run: git pull --ff-only"
ok "tree clean, on main, in sync with origin"

# 2. Compute next version.
CUR=$(node -p "require('./package.json').version")
say "current version: $CUR"
# Calendar versions: YYYY.M.N. No leading zeros, so it stays a valid semver for npm and
# electron-builder, and it sorts above every 1.x the updater has seen.
NEXT="${ARG:-$(node -e "
  const d = new Date(), month = \`\${d.getUTCFullYear()}.\${d.getUTCMonth() + 1}\`;
  const [y, m, n] = process.argv[1].split('.');
  console.log(\`\${month}.\${\`\${y}.\${m}\` === month ? Number(n) + 1 : 0}\`);
" "$CUR")}"
[[ "$NEXT" =~ ^[0-9]+\.[0-9]+\.[0-9]+$ ]] || die "invalid next version: $NEXT"
node -e "
  const a = process.argv[1].split('.').map(Number), b = process.argv[2].split('.').map(Number);
  process.exit((a[0] - b[0] || a[1] - b[1] || a[2] - b[2]) > 0 ? 0 : 1);
" "$NEXT" "$CUR" || die "$NEXT is not newer than $CUR"
TAG="v$NEXT"
say "next version:    $NEXT  (tag: $TAG)"

# Tag must not already exist.
if git rev-parse "$TAG" >/dev/null 2>&1; then
  die "tag $TAG already exists locally"
fi
if git ls-remote --exit-code --tags origin "refs/tags/$TAG" >/dev/null 2>&1; then
  die "tag $TAG already exists on origin"
fi

# 3. Update all package.json files in lockstep.
files=()
while IFS= read -r f; do files+=("$f"); done < <(find . -maxdepth 4 -type f -name package.json \
  ! -path './node_modules/*' ! -path './**/node_modules/*' \
  ! -path './apps/desktop/dist-electron/*' ! -path './*/dist/*' )

say "updating ${#files[@]} package.json files"
for f in "${files[@]}"; do
  # Only update files that ALREADY have a "version" field — packages/tsconfig has no version.
  if grep -q '"version"' "$f"; then
    if [ "$DRY" = "1" ]; then
      printf "  (dry) %s\n" "$f"
    else
      # The FIRST "version": "..." (top-level field). Perl: a Mac's sed has no first-match form,
      # and changed nothing without an error.
      NEXT="$NEXT" perl -0pi -e 's/("version"\s*:\s*")[^"]+/$1$ENV{NEXT}/' "$f"
      grep -q "\"version\": *\"$NEXT\"" "$f" || die "$f: the version was not changed"
      printf "  %s\n" "$f"
    fi
  fi
done

# The Python SDK's version, in lockstep with the rest.
PY_VERSION=packages/sdk-python/src/hivemind_api/__init__.py
if [ "$DRY" = "1" ]; then
  printf "  (dry) %s\n" "$PY_VERSION"
else
  sed -i.bak -E "s/^__version__ = \"[^\"]+\"/__version__ = \"$NEXT\"/" "$PY_VERSION"
  rm -f "$PY_VERSION.bak"
  printf "  %s\n" "$PY_VERSION"
fi

# 4. CHANGELOG entry (template if Unreleased section is empty).
if [ -f CHANGELOG.md ] && [ "$DRY" = "0" ]; then
  TODAY=$(date +%Y-%m-%d)
  if grep -q "^## \[Unreleased\]" CHANGELOG.md; then
    if ! grep -q "^## \[$NEXT\]" CHANGELOG.md; then
      # Insert a new versioned section right after [Unreleased].
      tmp=$(mktemp)
      awk -v ver="$NEXT" -v date="$TODAY" '
        /^## \[Unreleased\]/ { print; print ""; print "## [" ver "] — " date; next }
        { print }
      ' CHANGELOG.md > "$tmp" && mv "$tmp" CHANGELOG.md
      # Update the comparison link footer.
      NEXT="$NEXT" perl -pi -e 's{^\[Unreleased\]: .*$}{[Unreleased]: https://github.com/dip497/hivemind/compare/v$ENV{NEXT}...HEAD\n[$ENV{NEXT}]: https://github.com/dip497/hivemind/releases/tag/v$ENV{NEXT}}' CHANGELOG.md
      say "CHANGELOG.md: added [$NEXT] section. EDIT IT before pushing."
    fi
  fi
fi

if [ "$DRY" = "1" ]; then
  ok "dry-run complete — no files changed, no tag created"
  exit 0
fi

# Sanity: re-check we DID write something.
git diff --quiet && die "nothing changed (was the version already $NEXT?)"

# 5. Commit + tag.
say "committing + tagging"
# Only files git knows: an untracked one of yours is never released.
git add -u
git commit -m "chore(release): $TAG"
git tag -a "$TAG" -m "$TAG"

# 6. Push (branch + tag in one go).
say "pushing main + $TAG → origin"
git push origin main
git push origin "$TAG"

ok "released $TAG"
say "release workflow: https://github.com/dip497/hivemind/actions"
say "the release will appear at: https://github.com/dip497/hivemind/releases/tag/$TAG"
