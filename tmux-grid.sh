#!/usr/bin/env bash
# tmux-grid.sh — open a tiled tmux session of N columns x M rows, every pane in one directory.
#
# The doctrine in CLAUDE.md assumes a workstation rather than a single terminal: several Claude
# Code sessions side by side, each on its own repo, fanned out so no one thread carries the whole
# job. This is the launcher for that workstation — otherwise the only part of the setup that
# lives in muscle memory instead of in the repo.
#
# Usage:
#   ./tmux-grid.sh                 prompt for columns, rows, and directory
#   ./tmux-grid.sh 5 2             5 columns x 2 rows (10 panes)
#   ./tmux-grid.sh 5 2 ~/src       ... rooted at ~/src
#   ./tmux-grid.sh 5 2 --claude    ... with `claude` started in every pane
#   ./tmux-grid.sh 3 2 --attach    ... and attach once it is built
#
# Options:
#   --name <name>  session name (default: $GRID_SESSION below)
#   --cmd <cmd>    run <cmd> in each pane once built; --claude is shorthand for --cmd claude
#   --panes <n>    apply --cmd to the first <n> panes only, leaving the rest plain shells
#   --attach       attach when done (switch-client if already inside tmux)
#
# Safety: this only ever CREATES a new named session, and refuses when that name is already
# taken. It never kills a server, a session, or a pane — an existing grid is never at risk.

set -euo pipefail

SCRIPT_DIR="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)"

# ---- config -----------------------------------------------------------------
# Edit these to match your machine. Every one is overridable per run by the
# arguments and options above.
GRID_COLS="${GRID_COLS:-3}"       # default columns
GRID_ROWS="${GRID_ROWS:-2}"       # default rows
GRID_ROOT="${GRID_ROOT:-$HOME}"   # directory every pane opens in
GRID_SESSION="${GRID_SESSION:-grid}"
GRID_CMD="${GRID_CMD:-}"          # command to run in each pane; empty means plain shells
GRID_CMD_PANES="${GRID_CMD_PANES:-0}"  # 0 = every pane
GRID_STAGGER="${GRID_STAGGER:-0.5}"    # seconds between command launches
# -----------------------------------------------------------------------------

die() { echo "tmux-grid: $*" >&2; exit 1; }

command -v tmux >/dev/null 2>&1 || die "tmux is not installed"

cols="" rows="" root="" attach=0

while [ $# -gt 0 ]; do
  case "$1" in
    # The header comment is the help text: print it until the first line of code.
    -h|--help)   awk 'NR>1 && /^#/ { sub(/^# ?/, ""); print; next } NR>1 { exit }' "${BASH_SOURCE[0]}"; exit 0 ;;
    --attach)    attach=1 ;;
    --claude)    GRID_CMD="claude" ;;
    --cmd)       shift; [ $# -gt 0 ] || die "--cmd needs a command"; GRID_CMD="$1" ;;
    --panes)     shift; [ $# -gt 0 ] || die "--panes needs a number"; GRID_CMD_PANES="$1" ;;
    --name)      shift; [ $# -gt 0 ] || die "--name needs a session name"; GRID_SESSION="$1" ;;
    -*)          die "unknown option: $1" ;;
    *)
      if   [ -z "$cols" ]; then cols="$1"
      elif [ -z "$rows" ]; then rows="$1"
      elif [ -z "$root" ]; then root="$1"
      else die "unexpected argument: $1"
      fi ;;
  esac
  shift
done

# No dimensions given and someone is watching — ask.
if [ -z "$cols" ] && [ -z "$rows" ] && [ -t 0 ]; then
  read -r -p "Columns [$GRID_COLS]: " cols
  read -r -p "Rows [$GRID_ROWS]: " rows
  read -r -p "Directory [$GRID_ROOT]: " root
fi

cols="${cols:-$GRID_COLS}"
rows="${rows:-$GRID_ROWS}"
root="${root:-$GRID_ROOT}"

case "$cols" in ''|*[!0-9]*) die "columns must be a number, got '$cols'" ;; esac
case "$rows" in ''|*[!0-9]*) die "rows must be a number, got '$rows'" ;; esac
[ "$cols" -ge 1 ] && [ "$rows" -ge 1 ] || die "need at least 1 column and 1 row"

root="${root/#\~/$HOME}"
[ -d "$root" ] || die "not a directory: $root"
root="$(cd "$root" && pwd)"

total=$((cols * rows))
[ "$GRID_CMD_PANES" -gt 0 ] 2>/dev/null || GRID_CMD_PANES="$total"
[ "$GRID_CMD_PANES" -le "$total" ] || GRID_CMD_PANES="$total"

# Refuse to touch an existing session — the whole point is that a running grid is safe.
if tmux has-session -t "=$GRID_SESSION" 2>/dev/null; then
  die "session '$GRID_SESSION' already exists. Attach with 'tmux attach -t $GRID_SESSION', or pass --name to build a second one."
fi

# `split-window -p` was deprecated in favour of `-l <n>%` in tmux 3.1. Pick once.
if tmux -V | awk '{ gsub(/[^0-9.]/, "", $2); exit !($2 + 0 >= 3.1) }'; then
  size_arg() { printf -- '-l\n%s%%\n' "$1"; }
else
  size_arg() { printf -- '-p\n%s\n' "$1"; }
fi

# Split $1 along $2 (-h|-v) so the NEW pane takes $3 percent; echo the new pane's id.
# Pane ids are captured rather than indexed because other sessions share the server.
split() {
  local target="$1" dir="$2" pct="$3" args=()
  while IFS= read -r a; do args+=("$a"); done < <(size_arg "$pct")
  tmux split-window "$dir" -t "$target" "${args[@]}" -c "$root" -P -F '#{pane_id}'
}

# Build a row of `cols` equal columns, then split each column into `rows` equal panes.
# Splitting the newest pane each time and shrinking the percentage keeps every cell equal:
# with 5 columns the cuts are 80%, 75%, 66%, 50%.
first="$(tmux new-session -d -s "$GRID_SESSION" -c "$root" -P -F '#{pane_id}')"

columns=("$first")
cur="$first"
for ((i = 1; i < cols; i++)); do
  cur="$(split "$cur" -h $((100 * (cols - i) / (cols - i + 1))))" \
    || die "no room for $cols columns — widen the terminal or ask for fewer"
  columns+=("$cur")
done

panes=()
for col in "${columns[@]}"; do
  panes+=("$col")
  cur="$col"
  for ((j = 1; j < rows; j++)); do
    cur="$(split "$cur" -v $((100 * (rows - j) / (rows - j + 1))))" \
      || die "no room for $rows rows — make the terminal taller or ask for fewer"
    panes+=("$cur")
  done
done

# Stagger the launches: a dozen Claude Code processes booting MCP servers in the same instant
# is a thundering herd, and the slow ones lose.
if [ -n "$GRID_CMD" ]; then
  n=0
  for pane in "${panes[@]}"; do
    n=$((n + 1))
    [ "$n" -le "$GRID_CMD_PANES" ] || break
    cmd="$GRID_CMD"
    # Name Claude sessions at launch: `acme-backend/main 07-28 22:10` instead of the derived
    # `acme-backend-82`, so `/resume` and remote control list something you can read. The
    # ` p<N>` suffix is the disambiguator — every pane starts in the same directory on the same
    # branch in the same minute, so without it a five-pane grid produces five identical names.
    if [ "$cmd" = "claude" ] && [ -x "$SCRIPT_DIR/hooks/session-name.sh" ]; then
      sess_name=$("$SCRIPT_DIR/hooks/session-name.sh" --cwd "$root" 2>/dev/null)
      [ -n "$sess_name" ] && cmd="claude --name \"$sess_name p$n\""
    fi
    tmux send-keys -t "$pane" "$cmd" C-m
    [ "$n" -lt "$GRID_CMD_PANES" ] && sleep "$GRID_STAGGER"
  done
fi

tmux select-pane -t "$first"

echo "tmux-grid: '$GRID_SESSION' — ${cols}x${rows} ($total pane$([ "$total" -eq 1 ] || echo s)) in $root"
[ -n "$GRID_CMD" ] && echo "           running '$GRID_CMD' in the first $GRID_CMD_PANES"

if [ "$attach" -eq 1 ]; then
  if [ -n "${TMUX:-}" ]; then tmux switch-client -t "$GRID_SESSION"
  else tmux attach-session -t "$GRID_SESSION"
  fi
else
  echo "           attach: tmux attach -t $GRID_SESSION"
fi
