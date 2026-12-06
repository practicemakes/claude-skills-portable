#!/usr/bin/env bash
# Tests for bin/link-claude-md.
#
# The bug that motivated this file: install.sh used to move a teammate's own global CLAUDE.md
# to CLAUDE.md.bak and link the author's in its place. A symlink into their dotfiles was replaced with
# no backup at all, and a second install overwrote the first .bak. The rule now is that a
# CLAUDE.md this repo didn't create is never moved, renamed or written, so the "yours" cases
# come first and each one checks the bytes and the link target are exactly as they were.
#
# Everything runs under a `mktemp -d` HOME. The real ~/.claude is never touched.
#
# Run: bash tests/test-link-claude-md.sh

set -u
REPO="$(cd "$(dirname "$0")/.." && pwd)"
SCRIPT="$REPO/bin/link-claude-md"
pass=0; fail=0

ok()   { pass=$((pass + 1)); echo "  ok   $1"; }
bad()  { fail=$((fail + 1)); echo "  FAIL $1"; }
check() { if eval "$2"; then ok "$1"; else bad "$1"; fi; }

# A fresh HOME with a fake claude-skills clone (install.sh + commands/iterate.md mark it as one).
setup() {
    T="$(mktemp -d)"
    export HOME="$T/home"
    mkdir -p "$HOME/.claude" "$T/clone/commands"
    : > "$T/clone/install.sh"; : > "$T/clone/commands/iterate.md"
    echo "johns strategy" > "$T/clone/CLAUDE.md"
    SRC="$T/clone/CLAUDE.md"; TGT="$HOME/.claude/CLAUDE.md"
}
run() { OUT="$(bash "$SCRIPT" "$SRC" 2>&1)"; RC=$?; }

echo "yours is never touched"

setup; echo "my rules" > "$TGT"; run
check "regular file: content unchanged"        '[ "$(cat "$TGT")" = "my rules" ] && [ ! -L "$TGT" ]'
check "regular file: no .bak created"          '[ ! -e "$TGT.bak" ]'
check "regular file: says [keep] + @import"    '[[ "$OUT" == *"[keep]"* && "$OUT" == *"@$SRC"* ]]'
check "regular file: exits 0"                  '[ $RC -eq 0 ]'
run
check "second run: still unchanged, no .bak"   '[ "$(cat "$TGT")" = "my rules" ] && [ ! -e "$TGT.bak" ]'

setup; mkdir -p "$T/dotfiles"; echo "dotfile rules" > "$T/dotfiles/CLAUDE.md"
ln -s "$T/dotfiles/CLAUDE.md" "$TGT"; run
check "dotfiles symlink: still points at dotfiles" '[ "$(readlink "$TGT")" = "$T/dotfiles/CLAUDE.md" ]'
check "dotfiles symlink: says [keep]"          '[[ "$OUT" == *"[keep]"* ]]'

setup; ln -s "$T/nowhere/CLAUDE.md" "$TGT"; run
check "broken symlink of yours: left as is"    '[ "$(readlink "$TGT")" = "$T/nowhere/CLAUDE.md" ]'

setup; mkdir -p "$T/notaclone"; echo x > "$T/notaclone/CLAUDE.md"
ln -s "$T/notaclone/CLAUDE.md" "$TGT"; run
check "link to a non-clone CLAUDE.md: kept"    '[ "$(readlink "$TGT")" = "$T/notaclone/CLAUDE.md" ]'

setup; mkdir "$TGT"; run
check "directory at target: left as is"        '[ -d "$TGT" ] && [ ! -L "$TGT" ] && [ -z "$(ls -A "$TGT")" ]'

setup; touch "$HOME/.claude/claude-skills-keep-claude-md"; run
check "keep marker, empty slot: nothing linked" '[ ! -e "$TGT" ] && [ ! -L "$TGT" ]'
check "keep marker: says [keep]"               '[[ "$OUT" == *"[keep]"* ]]'

echo "ours is linked and kept current"

setup; run
check "empty slot: linked to source"           '[ "$(readlink "$TGT")" = "$SRC" ]'
check "empty slot: says [link]"                '[[ "$OUT" == *"[link]"* ]]'
run
check "already linked: [skip], still linked"   '[[ "$OUT" == *"[skip]"* ]] && [ "$(readlink "$TGT")" = "$SRC" ]'

setup; rm -rf "$HOME/.claude"; run
check "no ~/.claude yet: created and linked"   '[ "$(readlink "$TGT")" = "$SRC" ]'

setup; mkdir -p "$T/oldclone/commands"; : > "$T/oldclone/install.sh"; : > "$T/oldclone/commands/iterate.md"
echo old > "$T/oldclone/CLAUDE.md"; ln -s "$T/oldclone/CLAUDE.md" "$TGT"; run
check "moved clone: relinked to this clone"    '[ "$(readlink "$TGT")" = "$SRC" ]'

setup; echo "x" > "$SRC.missing"; rm "$SRC"; run
check "source missing: target untouched"       '[ ! -e "$TGT" ] && [ ! -L "$TGT" ] && [ $RC -eq 0 ]'

echo "recovery from the old installer"

setup; ln -s "$SRC" "$TGT"; echo "my old rules" > "$TGT.bak"; run
check ".bak from old install: left in place"   '[ "$(cat "$TGT.bak")" = "my old rules" ]'
check ".bak from old install: restore printed" '[[ "$OUT" == *"[note]"* && "$OUT" == *"mv "* ]]'

echo "install.sh uses it"
check "install.sh has no mv/ln -sf on CLAUDE.md" '! grep -nE "(mv|ln -sf?).*CLAUDE_MD|CLAUDE\.md\.bak" "$REPO/install.sh"'
check "install.sh calls bin/link-claude-md"    'grep -q "bin/link-claude-md" "$REPO/install.sh"'

echo
echo "$pass passed, $fail failed"
[ $fail -eq 0 ]
