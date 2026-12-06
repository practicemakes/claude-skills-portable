#!/usr/bin/env bash
# SessionStart hook: surface DURABLE PLANS and UNFINISHED HANDOFFS for the current project.
#
# stdout is injected into session context so Claude can mention both at the start of a
# session. Silent (no output) when there are none, to avoid taxing context — which is the
# whole point of the strategy this supports.
#
# Two document types, deliberately kept apart (see commands/plans.md §Plan vs handoff):
#
#   PLANS    ~/.claude/plans/<KEY>-<slug>.md — per-epic, undated, decisions-of-record, NO
#            terminal state. Never swept. Matched to this project by `ticket_prefix` from
#            .claude/iterate.config.md, because a plan is global while a handoff is per-repo.
#   HANDOFFS ~/.claude/handoffs/<project>/YYYY-MM-DD-<slug>.md — per-session snapshots that
#            are designed to die. Status semantics (commands/handoffs.md): `resolved` = work
#            verified complete, `consumed` = a session picked it up but may not have finished.
#            So `resolved` is the only trustworthy done-signal and the only status hidden
#            here; `consumed` is still unfinished work and gets surfaced, tagged so it reads
#            as started-not-done.
#
# Plans print FIRST: a plan is the context a handoff is read against, and reversing that
# order has the session resume a ticket before it knows the epic's decisions of record.
#
# Paths only, never contents — these files run to tens of KB and inlining one would cost
# more than the re-derivation it saves.
#
# Registered in ~/.claude/settings.json under SessionStart. See:
#   claude-skills/docs/context-cost-strategy.md  (§6 Handoff protocol)

HANDOFF_ROOT="$HOME/.claude/handoffs"
PLANS_ROOT="$HOME/.claude/plans"

# Project name: git top-level basename, else cwd basename.
if root=$(git rev-parse --show-toplevel 2>/dev/null); then
  proj=$(basename "$root")
else
  root="$PWD"
  proj=$(basename "$PWD")
fi

# --- Durable plans, keyed off ticket_prefix (worktrees carry their own config, so this
# --- resolves correctly from a per-ticket worktree as well as the primary checkout).
cfg="$root/.claude/iterate.config.md"
if [ -r "$cfg" ] && [ -d "$PLANS_ROOT" ]; then
  prefix=$(grep -m1 '^ticket_prefix:' "$cfg" 2>/dev/null \
    | sed 's/^ticket_prefix:[[:space:]]*//; s/[[:space:]#].*$//')
  if [ -n "$prefix" ]; then
    shown=0; extra=0
    for f in "$PLANS_ROOT/$prefix"-*.md; do
      [ -e "$f" ] || continue
      if [ "$shown" -ge 5 ]; then extra=$((extra + 1)); continue; fi
      slug=$(basename "$f" .md)
      key=${slug%%-[a-z]*}                      # ACME-123-payments-compliance -> ACME-123
      # Title = first H1, minus a leading "KEY — " so the key isn't printed twice.
      title=$(grep -m1 '^# ' "$f" 2>/dev/null | sed 's/^#[[:space:]]*//')
      title=${title#"$key"}
      title=$(printf '%s' "$title" | sed 's/^[[:space:]]*[—–-][[:space:]]*//')
      if [ "$shown" -eq 0 ]; then
        echo "Durable plans for ${prefix} (decisions-of-record in ~/.claude/plans/ — read the"
        echo "matching one BEFORE working its epic; /plans to list, /plans note to append):"
      fi
      echo "  - ${slug} — ${title:-(no title)}"
      shown=$((shown + 1))
    done
    [ "$extra" -gt 0 ] && echo "  …and ${extra} more (/plans)"
  fi
fi

# --- Unfinished handoffs for this project.
dir="$HANDOFF_ROOT/$proj"
[ -d "$dir" ] || exit 0

# Age in whole days from a YYYY-MM-DD `created:` line; empty when unparseable. BSD date first
# (this machine), GNU second.
age_days() {
  local s
  s=$(date -j -f %Y-%m-%d "$1" +%s 2>/dev/null || date -d "$1" +%s 2>/dev/null) || return
  echo $(( ($(date +%s) - s) / 86400 ))
}

# Past this, an unresolved handoff is almost never resumed — it is either done and never
# resolved, or abandoned. On 2026-10-13 four open ones were 48–68 days old and still printing
# here every session as if fresh. Tag them so the row asks for a decision, not a resume.
STALE_DAYS=14

found=0; resolved=0
for f in "$dir"/*.md; do
  [ -e "$f" ] || continue
  status=$(grep -m1 '^status:' "$f" 2>/dev/null | sed 's/^status:[[:space:]]*//; s/[[:space:]]*$//')
  # resolved is the only verified-done state — hidden, but counted so they get swept: six sat
  # unswept on 2026-10-13 because nothing ever mentioned them.
  [ "$status" = "resolved" ] && { resolved=$((resolved + 1)); continue; }
  task=$(grep -m1 '^task:' "$f" 2>/dev/null | sed 's/^task:[[:space:]]*//')
  created=$(grep -m1 '^created:' "$f" 2>/dev/null | sed 's/^created:[[:space:]]*//')
  # The slug is the addressable ID (see commands/handoffs.md §Addressing a handoff): the
  # basename minus the YYYY-MM-DD- prefix. Print it — this hook names handoffs the user is
  # told to resume, so it has to hand them something they can actually type back. It used to
  # say "continue <n>" while printing no ordinal at all, which pushed them to fetch a number
  # from some other render, and those numbers shift on every create/delete/resolve.
  slug=$(basename "$f" .md); slug=${slug#[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]-}
  # `consumed` means started, not finished — flag it so it doesn't read as fresh work.
  [ "$status" = "consumed" ] && tag=" [consumed — started, not confirmed done]" || tag=""
  age=$(age_days "$created")
  [ -n "$age" ] && [ "$age" -gt "$STALE_DAYS" ] && tag="${tag} [STALE ${age}d — resolve or delete, don't resume blind]"
  if [ "$found" -eq 0 ]; then
    echo "Unfinished handoffs for ${proj} (run /handoffs to review, /handoffs continue <slug> to resume):"
    found=1
  fi
  echo "  - ${slug} — ${task:-(no task line)} (saved ${created:-unknown})${tag}"
done

[ "$resolved" -gt 0 ] && echo "  (${resolved} resolved handoff(s) for ${proj} are sweepable — /handoffs clean)"

exit 0
