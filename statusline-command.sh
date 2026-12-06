#!/usr/bin/env bash
# Claude Code status line — Starship-style with ANSI colors

input=$(cat)

# --- ANSI color codes ---
RESET="\033[0m"
BOLD_CYAN="\033[1;36m"       # Directory
BOLD_MAGENTA="\033[1;35m"    # Git branch
BOLD_RED="\033[1;31m"        # Git dirty flags
BOLD_GREEN="\033[1;32m"      # Git clean indicator
GREEN="\033[0;32m"           # Node version
BOLD_BLUE="\033[1;34m"       # Model name
BOLD_YELLOW="\033[1;33m"     # Claimed story key (work happening outside the session's cwd)
CTX_GREEN="\033[0;32m"       # Context bar: low usage
CTX_YELLOW="\033[0;33m"      # Context bar: medium usage (>60%)
CTX_RED="\033[1;31m"         # Context bar: high usage (>85%)
DIM="\033[2m"                # Context bar: empty blocks
# De-emphasised readouts (`$`, `⑃`). Deliberately a fixed mid-gray from the 256-color cube
# (xterm 244 ≈ #808080), NOT SGR 2 (DIM). DIM is *relative to the theme foreground*: on a dark
# theme it dims toward black and on a light theme toward white, so a low-contrast light theme can
# render it almost invisible — and some terminals/multiplexers drop SGR 2 entirely, which would
# silently promote `$` back to full-intensity and undo the demotion. #808080 sits near the middle
# of the range instead, clearing ~5.3:1 contrast on black and ~3.9:1 on white, so the segment
# reads as clearly secondary — but still readable — on either background.
GRAY="\033[38;5;244m"        # $ and ⑃: readable on light AND dark, never theme-dependent

# --- Data from Claude Code (single jq pass → fewer forks per render) ---
# Was 6 separate `echo | jq` pipelines (12 forks); now one. Fields are joined with the ASCII
# unit-separator (\x1f) rather than a tab: `read` COLLAPSES runs of *whitespace* IFS chars
# (tab included) and strips empties, which on a fresh session (empty ctx%/tokens/transcript)
# shifted every field left and dropped the session-id into $total_cost_usd. \x1f is not
# whitespace, so empty fields are preserved and alignment holds. Empty fields render as ""
# (the // "" below), so downstream [ -n "$x" ] guards behave exactly as with // empty.
IFS=$'\x1f' read -r cwd model used_pct used_tokens transcript_path total_cost_usd session_id < <(
  echo "$input" | jq -r '[
    (.workspace.current_dir // .cwd // ""),
    (.model.display_name // ""),
    (.context_window.used_percentage // "" | tostring),
    (.context_window.total_input_tokens // "" | tostring),
    (.transcript_path // ""),
    (.cost.total_cost_usd // "" | tostring),
    (.session_id // "")
  ] | join("\u001f")')

# --- Debug instrumentation (inert unless ~/.claude/statusline-debug.on exists) ---
# Investigating the "$8 on a freshly /clear'd session" anomaly (handoff: statusline-cost-dogfood,
# next-step 1): log every render's cost + session id so we can watch whether/when `$` drops to
# ~$0 after a /clear on Claude Code >=2.1.211. Enable: `touch ~/.claude/statusline-debug.on`.
# Disable: `rm ~/.claude/statusline-debug.on`. Log: ~/.claude/statusline-debug.log.
if [ -f "$HOME/.claude/statusline-debug.on" ]; then
  # session_id now comes from the single jq pass above; ${x##*/} replaces a basename fork.
  printf '%s\tcost=%s\tpct=%s\tsid=%s\ttx=%s\n' \
    "$(date '+%Y-%m-%d %H:%M:%S')" "${total_cost_usd:-NA}" "${used_pct:-NA}" \
    "${session_id:-NA}" "${transcript_path##*/}" \
    >> "$HOME/.claude/statusline-debug.log" 2>/dev/null
fi
# --- Session name: the identity line above the input box, when there is one ---
# Claude Code draws a *set* name in the frame directly over the prompt
# (`──  acme-backend/ACME-123 07-28 22:10 ──`). A DERIVED name (acme-backend-82) is never drawn
# there, so the bar cannot assume the identity is already on screen — it has to check.
# When it IS on screen, the directory segment below is the same fact twice, and in a five-wide
# grid that duplication costs columns the bar does not have. The rule that falls out: **the name
# owns identity, the bar owns state** — the repo moves up, dirty flags, context, turns and cost
# stay here.
#
# The STORY is the exception, and stays in the bar unconditionally: the frame is painted only
# while the pane is idle, so a name-owns-it rule blanks the story for the whole of a long turn.
# See the story segment near the end of this file.
# The tell is the session record: `nameSource` is present only while the name is still derived,
# and is dropped the moment one is set (by `claude --name` or a /rename). Read with builtins over ~10 single-line
# files — this runs on every render, so it must not cost a fork.
session_name=""
if [ -n "$session_id" ]; then
  for rec_file in "$HOME"/.claude/sessions/*.json; do
    [ -f "$rec_file" ] || continue
    # No `|| continue` on the read: these records are written WITHOUT a trailing newline, so
    # `read` sets the variable and then returns 1 at EOF. Treating that as failure skipped every
    # file and the detection never fired once.
    read -r rec_line < "$rec_file"
    [ -n "$rec_line" ] || continue
    case "$rec_line" in
      *"\"sessionId\":\"$session_id\""*)
        case "$rec_line" in
          *'"nameSource"'*) ;;              # derived — not displayed, so the bar must still say it
          *'"name":"'*)
            session_name="${rec_line#*\"name\":\"}"
            session_name="${session_name%%\"*}" ;;
        esac
        break ;;
    esac
  done
fi
# `<repo>/<label> MM-DD HH:MM` → its two halves, so each segment below can check whether the
# name already carries *its* fact rather than trusting a blanket "a name exists". A hand-typed
# name that says something else keeps the bar verbose, which is the safe direction.
name_repo="${session_name%%/*}"
name_label=""
case "$session_name" in
  */*) name_label="${session_name#*/}"; name_label="${name_label%% *}" ;;
esac

# --- Directory: truncate to last 2 path components, strip IdeaProjects/ ---
dir_display=""
if [ -n "$cwd" ]; then
  short="${cwd/#$HOME/\~}"
  IFS='/' read -ra parts <<< "$short"
  count=${#parts[@]}
  if [ "$count" -le 2 ]; then
    dir_display="$short"
  else
    dir_display="${parts[$((count-2))]}/${parts[$((count-1))]}"
  fi
  # Remove "IdeaProjects/" prefix if present
  dir_display="${dir_display#IdeaProjects/}"

  # --- Worktree: collapse to <repo>/<name>, whichever layout is in use ---
  # Inside a linked worktree the last-2-components rule above would show a deep subdir
  # (e.g. apps/web) and lose the worktree identity. Detect the worktree layout — the
  # sibling <repo>-worktrees/ that hooks/worktree-setup.sh now defaults to, or an in-repo
  # .worktrees//worktrees/ — and pin the display to the REPO NAME + the worktree name.
  #
  # All three layouts render the same `<repo>/<KEY>` shape. They used to render their own
  # spelling, which cost the in-repo case the one thing you can't recover from the rest of the
  # bar: `.worktrees/ACME-123` never says *which repo*, so two sessions in sibling repos were
  # indistinguishable. The layout word itself carries no information — you know how your own
  # trees are laid out — and dropping it also settles a width spread the length of the repo name
  # (`acme-worktrees/ACME-123` against `.worktrees/ACME-123`: both spend 11 columns on the layout
  # word, so the sibling form runs longer by exactly the repo — 14 columns in the case that
  # prompted this).
  #
  # The worktree's own name is then collapsed to its story key (ACME-244-load-and-authorize →
  # ACME-244): in practice the trees are named <KEY>-<slug>, and the slug is exactly what pushed
  # this segment off-screen. Uppercase-only key match, so a non-story worktree keeps its name.
  wt_name=""
  case "$cwd" in
    *-worktrees/*)  wt_after="${cwd#*-worktrees/}" ;;
    */.worktrees/*) wt_after="${cwd#*/.worktrees/}" ;;
    */worktrees/*)  wt_after="${cwd#*/worktrees/}" ;;
  esac
  if [ -n "${wt_after:-}" ]; then
    wt_name="${wt_after%%/*}"
    [[ "$wt_name" =~ ^([A-Z][A-Z0-9]*-[0-9]+)([-/]|$) ]] && wt_name="${BASH_REMATCH[1]}"
  fi
  case "$cwd" in
    *-worktrees/*)  wt_repo="${cwd%%-worktrees/*}" ;;
    */.worktrees/*) wt_repo="${cwd%%/.worktrees/*}" ;;
    */worktrees/*)  wt_repo="${cwd%%/worktrees/*}" ;;
  esac
  [ -n "${wt_repo:-}" ] && dir_display="${wt_repo##*/}/${wt_name}"
fi

# --- Transcript scan: turns, claimed story, worktree path, fan-out count ---
# Deliberately placed BEFORE the git block, which consumes `tx_wt_path` — see the worktree
# redirection note there. One awk pass over the transcript serves all four outputs.
#
# Claimed story, cwd-independent: the /iterate family works a story inside a worktree but the
# session's cwd stays in the main checkout (verified: `.cwd` is identical on every line of every
# recent transcript — a Bash `cd` does not move it; 108 sessions in a 14-day sample had worktree
# paths throughout while `.cwd` never once entered one). So neither the dir nor the branch segment
# can show the story. The transcript can: every Read/Edit/Bash into the tree carries a
# `<repo>-worktrees/<KEY>-<slug>` path. Pick the **most frequent** key, not the most recent — a
# late `git worktree list` dump names sibling stories once each and would win a last-wins rule
# (real case: session 6e630fa8, 88 hits on one key, then 3 stragglers on the final line).
# Ties break toward the later mention, which is what makes a mid-session switch land. Sidechain
# lines count: a subagent working the tree is still this story.
#
# The same pass now also records the winning key's **full worktree path**. Keys are still only
# recorded when the directory name starts with a story key, so `tx_story` means exactly what it
# did before; the path just rides along. `tx_wt_path` is printed last so `read` assigns the rest
# of the line to it — a path containing spaces survives.
# A CLAIMED key beats a scraped one. `/iterate` writes the claim it is actually working to
# <project>/memory/iterate-session-<KEY>.json, next to the transcript — so the directory is
# already session-scoped and needs no fork to find. That file is a statement ("this project
# claimed ACME-201"); a worktree path in the transcript is only a sighting, which is why the
# scraper needed most-frequent-wins, a sibling-prefix gate and an uppercase gate to stay honest.
# The claim list can't identify a PANE on its own (two sessions in one repo share the directory,
# and the record carries no session id or cwd), so it is used as a whitelist over what THIS
# transcript mentions, never as the answer by itself. Builtins only — glob, two substitutions.
claim_keys=""
if [ -n "$transcript_path" ]; then
  for claim_file in "${transcript_path%/*}"/memory/iterate-session-*.json; do
    [ -e "$claim_file" ] || continue
    claim_key="${claim_file##*/iterate-session-}"
    claim_keys="${claim_keys}${claim_key%.json},"
  done
fi

turns=""; tx_story=""; tx_claimed=0; tx_wt_path=""; sub_count=0
if [ -n "$transcript_path" ] && [ -f "$transcript_path" ]; then
  read -r turns tx_story tx_claimed tx_wt_path < <(awk -v PATHRE='/[A-Za-z0-9._/-]+worktrees/[A-Za-z0-9._-]+' -v CLAIMED="$claim_keys" '
    BEGIN { n = split(CLAIMED, ca, ","); for (i = 1; i <= n; i++) if (ca[i] != "") claimed[ca[i]] = 1 }
    /"type":"assistant"/ && $0 !~ /"isSidechain":true/ { t++ }
    # A LEAD works no tree of its own: /orchestrate and /land look into each peer worktree to
    # check on it, so the most-operated tree is just the peer it watched hardest. An /orchestrate
    # RMM-321 started by hand ran most of its calls in the RMM-348 tree and wore RMM-348 on its bar
    # and its Herdr row, beside the real rmm-348 (2026-11-21).
    /"type":"user"/ && $0 !~ /"isSidechain":true/ && /<command-name>\/(orchestrate|land)<\/command-name>/ { lead = 1 }
    # OPERATIONS, NOT SIGHTINGS. Only assistant lines carry tool-call *inputs* — the file_path,
    # cwd and Bash command of work actually being done. Tool RESULTS land on user lines, and that
    # is where every observed false positive came from: a `git worktree list` dump naming three
    # sibling ACME-204 trees, an `ls` over another repo, this file quoting its own example key.
    # Measured on two live sessions, the restriction removes the whole noise floor without
    # touching the real key (ACME-201: 153 user-line hits + 6 ACME-204 + 4 ACME-205 -> 10 hits,
    # ACME-201 only; ACME-202: 14 + the same noise -> 17, ACME-202 only).
    /"type":"assistant"/ && /worktrees\// {
      line = $0
      while (match(line, PATHRE)) {
        rs = RSTART; rl = RLENGTH            # save: the inner match() below clobbers both
        p = substr(line, rs, rl)             # <...>/<repo>-worktrees/<KEY>-<slug>, no trailing path
        # Drop a leading run of non-slash characters. The transcript is JSON, so a path preceded by
        # an escaped newline reads as `\n/Users/...` on the raw line; `\` is outside the PATHRE class
        # but `n` is inside it, so the match starts one character early and records `n/Users/...`.
        # That spelling can never prefix-match cwd, so whenever it out-counted the clean one it
        # silently killed both the story segment and the worktree git redirect (measured: 152 hits
        # as `n/Users/...` against 8 clean on one session, which then showed `main` all day).
        sub(/^[^\/]+\//, "/", p)
        # Collapse `file:///Users/...` to `/Users/...`: PATHRE starts matching at the first slash
        # of `://`, so Gradle warning lines record a three-slash path. wtp is last-wins, so one
        # such mention landing last hands `wt_is_sibling` a path no prefix can match, dropping
        # both the story segment and the worktree git redirect for the rest of the session.
        sub(/^\/\/+/, "/", p)
        seg = p; sub(/.*worktrees\//, "", seg)
        # Anchored with (-|$) to match the two key regexes below (dir collapse, branch label):
        # unanchored, a tree named ACME-123x was recorded here as ACME-123 while those two
        # declined to collapse it, so the yellow story segment could name a key no path did.
        if (match(seg, /^[A-Z][A-Z0-9]*-[0-9]+(-|$)/)) {
          k = substr(seg, 1, RLENGTH); sub(/-$/, "", k)
          cnt[k]++; last[k] = NR; wtp[k] = p
        }
        line = substr(line, rs + rl)
      }
    }
    END {
      best = ""; bc = 0; bl = 0
      if (!lead) for (k in cnt)
        if (cnt[k] > bc || (cnt[k] == bc && last[k] > bl)) { best = k; bc = cnt[k]; bl = last[k] }
      # TRUST decides whether the key may skip the sibling-prefix gate, which is what the common
      # /iterate shape needs: the session is launched in acme while the worktree it
      # works lives in northwind-worktrees, and no prefix test can express that. Two ways to
      # earn it — a claim record for this key in this project, or >= 3 operations on the tree.
      # Both are now safe only because counting is restricted to assistant lines; on sightings
      # this same threshold showed ACME-204 off a doubled `git worktree list`.
      #
      # A claim AUTHORIZES the scraped key, it never outranks it. Ranking by claim mentions was
      # tried and regressed twice: ACME-203, claimed elsewhere in the repo and merely discussed
      # here, beat the ACME-202 this session had 24 operations on; and a bare-mention fallback
      # rendered ACME-206 off one sentence ("Tracks: **ACME-206**") repeated three times in a
      # description. A claim file records a PROJECT claim with no session in it, so it can only
      # ever confirm a key this transcript is already working.
      #
      # The git redirect stays prefix-gated regardless, so a cross-repo story labels the bar
      # without ever retargeting branch or dirty state at a repo you are not in.
      print t+0, best, ((best != "" && ((best in claimed) || bc >= 3)) ? 1 : 0), (best == "" ? "" : wtp[best])
    }' "$transcript_path" 2>/dev/null)
  # Fan-out count: subagent transcripts are written to a SIBLING DIRECTORY,
  # <transcript-stem>/subagents/*.jsonl — they are NOT inlined into the parent transcript.
  # The previous rule grepped the parent for `"isSidechain":true`, which cannot ever match:
  # across 377 main transcripts in a 30-day window, every occurrence of the key was
  # `"isSidechain":false`, so the marker never rendered once despite 622 Agent dispatches in 138
  # sessions. spend-command.sh:94 and session-audit-command.py:177 already glob the right place.
  #
  # Rendered as a COUNT (⑃3), not a boolean. As a boolean it was close to noise: across sessions
  # ≥20 turns, the ones carrying it had a *higher* median $/turn ($0.116 vs $0.086) and a higher
  # median peak context (154k vs 120k) than those without — you fan out because the work is hard,
  # so the flag mostly restated "this is a big session", which `ctx` and `⟳` already say. A count
  # at least answers a question you can act on mid-session — "have I delegated anything yet, and
  # how much?" — which is the habit the ctx-cost strategy is trying to build.
  #
  # Array glob rather than `compgen`: same zero forks, but the count falls out for free. Without
  # nullglob a no-match leaves the literal pattern in [0], which `-e` correctly rejects.
  sub_files=( "${transcript_path%.jsonl}"/subagents/*.jsonl )
  [ -e "${sub_files[0]}" ] && sub_count=${#sub_files[@]}
fi

# --- Git info: one `status --porcelain=v2 --branch` fork + one stash check ---
# Replaces ~10 git forks (rev-parse guard, symbolic-ref, 4× diff/ls-files/stash each piped
# through wc|tr, 2× rev-list) with a single porcelain-v2 read parsed in pure bash. The v2
# --branch header carries branch name, detached oid, and ahead/behind; per-file lines carry
# the staged (X) / worktree (Y) status. Flags and their order (+ ! ? $ ⇡ ⇣) are unchanged.
git_branch=""
git_status_flags=""

# Worktree redirection: report the tree the edits are actually landing in.
#
# `git -C` handles a linked worktree correctly, so when the session's cwd IS the worktree every
# flag was already right. The failure was the /iterate shape, where cwd stays in the main checkout
# while the work happens in <repo>-worktrees/<KEY>: git was asked about main and answered
# truthfully — with a bold green ✓ — while the worktree sat dirty. Measured live: main clean at 0
# changed files while its ACME-123 worktree had 5, and northwind main at 2 against 11 in
# ACME-124. A stale flag is bad; a false all-clear is worse, and that is the direction this one
# failed in.
#
# So when cwd is not itself inside a worktree and the transcript names one, ask git about that
# instead. Still exactly one `git` fork per render — same call, different -C. The label comes for
# free: the redirected branch IS the story branch, so the git segment renders `ACME-123` and the
# separate yellow story segment suppresses itself (see the story_key logic below). The bar then
# reads "sitting in acme, working ACME-123, which is dirty".
#
# `-d` guard so a deleted/pruned worktree silently falls back to cwd rather than blanking the
# segment. The most-frequent-key rule in the transcript scan is what keeps a stray
# `git worktree list` from hijacking this.
# The path must be a worktree OF THIS REPO — a prefix match against cwd, no forks. Without it the
# redirect is hijackable by any absolute worktree path that happens to appear in the transcript,
# including one belonging to a different repository: a session merely *discussing* another
# project's worktree (a `git worktree list` dump, an `ls` of a sibling checkout) would retarget
# the segment at that repo and report a branch and dirty state from somewhere you are not.
# Caught live — this very session scraped `/IdeaProjects/acme-worktrees/ACME-123-…` out
# of its own shell output while sitting in claude-skills, and only failed to act on it because the
# leading `~` had truncated the path into something `-d` rejected. Matching the three layouts
# `dir_display` already understands keeps the redirect inside the repo you are actually in.
wt_is_sibling=0
case "$tx_wt_path" in
  "${cwd}-worktrees/"*|"${cwd}/.worktrees/"*|"${cwd}/worktrees/"*) wt_is_sibling=1 ;;
esac

# No transcript-roll fallback — deliberately. One stood here: when the scan found no key, the bar
# read it back off the session name, on the premise that Claude Code starts a fresh transcript on
# compaction. Re-measured on 2.1.220 (2026-08-02), that premise is false. `/compact` writes a
# `compact_boundary` line INLINE and keeps the same file and the same sessionId, so every
# pre-boundary tool call the scan reads is still in the file (session 0c912f02: boundary at line
# 247 of 1012 — the awk pass still sees all 247). Compaction never needed protecting.
#
# The event that does produce the empty 9-line transcript the fallback was built for is `/clear`,
# which mints a new sessionId inside the same process. The session record is keyed by PID, not by
# conversation (~/.claude/sessions/<pid>.json), so the name a /rename set survives the clear — the
# key is a property of the process, and `nameSource` was dropped when the rename landed, so it
# never expires. The original measurement (a startedAt four days old against a 9-line transcript,
# two of eight live panes) was real; the attribution to compaction was wrong. `startedAt` is the
# PROCESS start — those panes had been cleared, not compacted.
#
# So the fallback's only remaining effect was to re-attach a cleared session's old story key: a
# ticket outliving the conversation it belonged to, with nothing but a repo change to end it. A
# cleared session is a fresh slate. The key returns as soon as this conversation's own tool calls
# name the tree — which is one Read into the worktree — and until they do, the bar declines to
# claim a story on the strength of a name the process happens to still be wearing.

git_target="$cwd"
case "$cwd" in
  *worktrees/*) ;;                                    # already in one — nothing to redirect
  *) [ "$wt_is_sibling" -eq 1 ] && [ -d "$tx_wt_path" ] && git_target="$tx_wt_path" ;;
esac
git_out=$(git -C "$git_target" status --porcelain=v2 --branch 2>/dev/null)
if [ $? -eq 0 ]; then
  ahead=0; behind=0; staged=0; modified=0; untracked=0; oid=""
  while IFS= read -r line; do
    case "$line" in
      '# branch.head '*) git_branch="${line#\# branch.head }" ;;
      '# branch.oid '*)  oid="${line#\# branch.oid }" ;;
      '# branch.ab '*)   ab="${line#\# branch.ab }"
                         ahead="${ab%% *}"; ahead="${ahead#+}"
                         behind="${ab##* }"; behind="${behind#-}" ;;
      '1 '*|'2 '*|'u '*) xy="${line:2:2}"
                         [ "${xy:0:1}" != "." ] && staged=1
                         [ "${xy:1:1}" != "." ] && modified=1 ;;
      '? '*)             untracked=1 ;;
    esac
  done <<< "$git_out"

  # Detached HEAD reports branch.head as "(detached)"; fall back to short oid like before.
  [ "$git_branch" = "(detached)" ] && git_branch="${oid:0:7}"

  # Flags: + staged, ! modified, ? untracked, ⇡/⇣ ahead/behind. The stash flag ($) was dropped —
  # a stash is long-lived, so it pinned a character on screen for days without ever prompting an
  # action, and detecting it cost a `git rev-parse refs/stash` fork on every render.
  flags=""
  [ "$staged" -gt 0 ]    && flags="${flags}+"
  [ "$modified" -gt 0 ]  && flags="${flags}!"
  [ "$untracked" -gt 0 ] && flags="${flags}?"
  [ "$ahead" -gt 0 ]  && flags="${flags}⇡${ahead}"
  [ "$behind" -gt 0 ] && flags="${flags}⇣${behind}"

  git_status_flags="$flags"
fi

# --- Context usage: numeric tokens + percentage, no bar ---
# Thresholds tuned for a "compact mid-session or when over 150k" workflow.
context_segment=""
ctx_band=""
if [ -n "$used_pct" ]; then
  used_int=${used_pct%.*}

  # Format tokens as e.g. 142k (falls back to raw if field is missing)
  tok_display=""
  if [ -n "$used_tokens" ]; then
    tok_display="$(( (used_tokens + 500) / 1000 ))k"
  fi

  # Color: red once we're at/over the 150k compact line (or ≥85%),
  # yellow from 100k (or ≥60%), green otherwise.
  #
  # Yellow moved 130k → 100k on 2026-07-27 transcript evidence: the old 130k–150k band is a
  # 20k window — one or two turns of work — and only 8% of 320 sessions ever *ended* in it.
  # Red therefore arrived with no runway. 100k sits just under the observed median session
  # (105k), so yellow now means "you are at a normal session's context and still growing",
  # which is a warning you can act on before the compact line.
  #
  # `ctx_band` is the same decision under a name a second renderer can read. The Herdr rail at
  # the end of this file cannot use `bar_color` — a sidebar token's style is fixed in config, so
  # the rail picks between three differently-styled tokens instead of coloring one. Naming the
  # band here keeps that from becoming a second copy of these thresholds.
  if   { [ -n "$used_tokens" ] && [ "$used_tokens" -ge 150000 ]; } || [ "$used_int" -ge 85 ]; then
    bar_color="$CTX_RED"; ctx_band="red"
  elif { [ -n "$used_tokens" ] && [ "$used_tokens" -ge 100000 ]; } || [ "$used_int" -ge 60 ]; then
    bar_color="$CTX_YELLOW"; ctx_band="yellow"
  else
    bar_color="$CTX_GREEN"; ctx_band="green"
  fi

  # Display the TOKEN COUNT, not the percentage. The percentage actively fought the color it
  # was printed in: on a 1M window the red line (150k) renders as "15%", and across 320 sessions
  # the median ended showing "10%" while p90 showed "21%" — a reassuring number in an alarming
  # color. §2/§7 of the ctx-cost doc are explicit that on big windows the token count is the
  # signal, so print the signal. The % is kept only as a fallback when the harness sends a
  # percentage but no token count (and on a 200K model, where % genuinely is the wall).
  if [ -n "$tok_display" ]; then
    context_segment="${bar_color}${tok_display}${RESET}"
  else
    context_segment="${bar_color}${used_int}%${RESET}"
  fi
  # Two escalation tiers, because "crossed the compact line" and "this session is a runaway" are
  # different situations and want different actions:
  #
  #   ≥150k  ⚠          — shed: subagent the next sweep, or /compact.
  #   ≥250k  ⚠ handoff  — the ladder above has stopped working; split the session.
  #
  # The second tier is not a guess. Of 88 sampled sessions that crossed 150k, 28% ENDED within
  # 10 turns of crossing — for them a handoff prompt at 150k is pure noise, and the median
  # crossing had only 25 turns left. But 30% went on past 250k, and those averaged $42.55 each;
  # the 10 worst above-compact sessions alone account for 32% of a month's entire spend. 250k is
  # where "keep going" stops being defensible, so that is where the bar says so in words rather
  # than asking you to remember what a color means.
  if [ -n "$used_tokens" ] && [ "$used_tokens" -ge 250000 ]; then
    context_segment="${context_segment}${CTX_RED}⚠ handoff${RESET}"
  elif [ "$bar_color" = "$CTX_RED" ]; then
    context_segment="${context_segment}${CTX_RED}⚠${RESET}"
  fi
fi

# --- Turn count: each non-sidechain assistant message is one API round-trip ---
# Turns matter only in proportion to context — the true cost driver is turns × context
# (§3/§7 of the ctx-cost doc), so the counter escalates ONLY when context is also loaded.
# A high turn count over a tiny context is cheap and must not cry wolf; the cost segment
# below is the precise signal, this is the secondary "am I accumulating?" hint. Falls back
# to a pure count when context size is unavailable.
turns_segment=""
if [ -n "$turns" ] && [ "$turns" -gt 0 ]; then
  # Context gates: "warming" (≥60k or ≥30%) unlocks yellow; "elevated" — the ctx segment is no
  # longer green — unlocks red. Gates default open if no token/pct data.
  #
  # Elevated is read off `bar_color` rather than a second literal threshold, the same technique
  # the ⑃0 alarm uses below, because the literal had already drifted: it was written as "≥130k,
  # the ctx-yellow line" and then ctx-yellow moved 130k → 100k without it. That left a dead band
  # — 100k–130k — where ctx said "you are at a normal session's context and still growing" while
  # ⟳ refused to escalate at any turn count. Observed live on two near-identical sessions: 134k
  # at 88 turns rendered red, 113k at 77 turns rendered yellow. Now the gate tracks whatever the
  # ctx line is by construction.
  ctx_warm=1; ctx_elevated=1
  if [ -n "$used_tokens" ] || [ -n "$used_int" ]; then
    ctx_warm=0; ctx_elevated=0
    if { [ -n "$used_tokens" ] && [ "$used_tokens" -ge 60000 ]; } || { [ -n "$used_int" ] && [ "$used_int" -ge 30 ]; }; then
      ctx_warm=1
    fi
    # Unset bar_color (harness sent no percentage) means "no ctx data" — gate opens, as above.
    [ "${bar_color:-}" != "$CTX_GREEN" ] && ctx_elevated=1
  fi
  # Lines moved 20/40 → 30/75 on 2026-07-27 transcript evidence. The median session across
  # 320 transcripts is 34 turns, so the old 40-turn red fired on a perfectly ordinary session
  # and then — being a monotonic counter — stayed lit for a median of 29 more turns (p90 164,
  # max 541). 37% of all turns worked were spent under a red ⟳. 75 sits between p75 (66) and
  # p90 (99): reached by a genuinely long session, not by a normal one.
  if   [ "$turns" -ge 75 ] && [ "$ctx_elevated" -eq 1 ]; then turn_color="$CTX_RED"
  elif [ "$turns" -ge 30 ] && [ "$ctx_warm" -eq 1 ];     then turn_color="$CTX_YELLOW"
  else turn_color="$CTX_GREEN"
  fi
  turns_segment="${turn_color}${turns}⟳${RESET}"
fi

# --- Session cost ---
# `.cost.total_cost_usd` is Claude Code's own cumulative figure (the same client-side estimate
# /cost and /usage report): API-call usage × rates over ALL components — output, cache-creation,
# cache-read, input — AND subagent/sidechain spend (it is NOT main-thread-only). Scope: it is
# session-cumulative and resets to $0 on /clear as of Claude Code v2.1.211 (older builds kept
# accumulating across /clear for the life of the process); /compact does not reset it and a
# resumed session carries the prior total forward. It's an estimate, not a bill. Fall back to
# the turns×ctx heuristic (labeled ~$) only if the field is absent (older Claude Code).
# For a per-transcript or per-day breakdown, use /spend — this segment is the whole session.
cost_segment=""
if [ -n "$total_cost_usd" ]; then
  cents=$(awk -v c="$total_cost_usd" 'BEGIN { printf "%d", (c * 100) + 0.5 }')
  # DIM, never colored — this is the budget dial, and CLAUDE.md is explicit that high spend with
  # a lean `ctx` is the DESIRED fan-out state. Coloring it red contradicted the doctrine the bar
  # exists to serve. The old green/yellow/red at <$1 / $1 / $3 also had no discriminating power:
  # across 320 sessions the median cost $3.39 — the red line sat ON the median, so it fired in
  # 54% of sessions and 49% of all turns worked. And it was near-redundant with ⟳ anyway
  # (corr(turns,$) = 0.925; the two segments agreed on color in 70% of sessions).
  #
  # Not replaced by a $/turn rate either, which was the obvious alternative: $/turn is 67%
  # explained by context size alone (R² = 0.673 vs mean ctx) and would have differed in color
  # from the ctx segment in only 18% of sessions — a third view of a variable already on screen.
  # The alarm channel belongs to `ctx`; `$` is here to be read, not obeyed. Use /spend to audit.
  cost_segment="${GRAY}\$$(( cents / 100 )).$(printf '%02d' $(( cents % 100 )))${RESET}"
elif [ -n "$turns" ] && [ -n "$used_tokens" ] && [ "$turns" -gt 0 ]; then
  # Fallback proxy: turns × context × per-token cache-read rate (re-carry cost only).
  # Per-model numerator over a common 100000 denominator → cents per (turn·token).
  case "$model" in
    *Opus*)   rate_num=5 ;;
    *Sonnet*) rate_num=3 ;;
    *Haiku*)  rate_num=1 ;;
    *)        rate_num=5 ;;   # unknown → assume most expensive (Opus)
  esac
  cents=$(( turns * used_tokens * rate_num / 100000 ))
  cost_segment="${GRAY}~\$$(( cents / 100 )).$(printf '%02d' $(( cents % 100 )))${RESET}"
fi

# --- Fan-out marker: a gray readout when you HAVE delegated, an alarm when you haven't ---
# Two states, and the second is the one that earns the segment its place:
#
#   ⑃3   gray  — subagents dispatched. Informational; the `$` already includes their spend.
#   ⑃0   RED   — context is past the compact line and NOTHING has been offloaded.
#
# The inversion is the point. A badge that only lights up on good behavior can't prompt the
# behavior, and as a positive signal it was near-redundant with `ctx`/`⟳` (see the note above).
# Its absence at depth is the actionable state: §*Explore in a subagent from the start* says the
# cheapest exploration turns never touch this thread, and by 150k the chance to route them
# elsewhere is being missed turn after turn. This is /session-audit's strongest flag, computed
# live from two inputs already on hand instead of after the fact.
#
# Measured over 322 sessions in the 30 days to 2026-07-27, the red state fires on 33 of them
# (10%) — a genuine minority, unlike the 54%-of-sessions `$` red it replaces in the alarm role.
# Critically it is NOT just a restatement of ctx-red: of the 89 sessions that crossed 150k it
# selects 37%, staying dark for the 56 that did fan out (median 2 subagents). The ones it picks
# are the expensive shape the whole strategy is aimed at — median 93 turns and a 195k peak, and
# 9 of them ran past 250k. In the top-20 costliest sessions, 7 were exactly this (deep context,
# zero offload) and cost $308 between them.
#
# Gated on `bar_color` rather than a second literal 150000 so the alarm tracks the ctx red line
# by construction — including the `used_int` percentage path on 200K-window models — and cannot
# drift out of sync if that line moves again. No ctx data ⇒ bar_color unset ⇒ silent, which is
# right: absence of fan-out is only damning when you know the context is deep.
fanout_marker=""
if [ "$sub_count" -gt 0 ]; then
  fanout_marker=" ${GRAY}⑃${sub_count}${RESET}"
elif [ "${bar_color:-}" = "$CTX_RED" ]; then
  fanout_marker=" ${CTX_RED}⑃0${RESET}"
fi
# Rides on the cost segment, but is NOT conditional on it: `$` goes missing on pre-2.1.211
# builds and whenever the proxy fallback lacks inputs, and silently swallowing an alarm is the
# wrong failure direction. With no `$` to attach to, the marker becomes its own segment (the
# leading space is then redundant — the separator supplies it).
if [ -n "$cost_segment" ]; then
  cost_segment="${cost_segment}${fanout_marker}"
else
  cost_segment="${fanout_marker# }"
fi

# --- Assemble colored segments ---
segments=()

# Directory — bold cyan. Always present: it is the one thing you locate a pane by at a glance in
# a grid, and dropping it entirely made the bar start on a bare red flag with no subject. What it
# sheds instead is its second component — when the name above the box is already spelling out
# `<repo>/<story>`, the bar only needs to say WHICH REPO THIS SESSION STARTED IN, so a worktree
# or subdirectory collapses to the repo alone rather than repeating the story a second time.
[ -n "$name_repo" ] && dir_display="${dir_display%%/*}"
[ -n "$dir_display" ] && segments+=("${BOLD_CYAN}${dir_display}${RESET}")

# Git branch — bold magenta; flags — bold red (dirty) or bold green (clean)
#
# Claimed-story display: /next (and any project-specific fork of it) claims a Jira story and
# names the branch
# `{PREFIX}-<n>-<slug>` — so the story key IS the leading component, no extra data source
# needed. When the branch starts with one, show just the key: it's the identifier you quote in
# Jira/PRs, and the slug is the part that was getting truncated away at 16 chars anyway.
# Non-story branches (main, feature/foo, detached oid) render as before.
if [ -n "$git_branch" ]; then
  branch_label="$git_branch"
  story_key=""
  # The convention is `{KEY}-<slug>` (ACME-244-load-and-authorize) — `/` is banned because it
  # makes git store the branch as a directory. `/` is still accepted here so pre-existing
  # slash branches keep rendering. Uppercase-only, matching the Jira project-key rule — lowercase
  # branches like `release-2/foo` share the <word>-<digits> shape and must keep their full name.
  if [[ "$git_branch" =~ ^([A-Z][A-Z0-9]*-[0-9]+)([-/]|$) ]]; then
    story_key="${BASH_REMATCH[1]}"; branch_label="$story_key"
  fi
  # In a worktree the dir segment already ends in the story key (<repo>/{KEY}); don't print it
  # twice — the git segment collapses to flags alone.
  if [ -n "$story_key" ] && [ "${dir_display##*/}" = "$story_key" ]; then
    branch_label=""
  fi
  # Same again against the session name — but a story key is exempt. The frame is drawn only while
  # the pane is idle: verified live, an idle pane paints `<repo>/{KEY} MM-DD HH:MM pN` in its
  # border and a working one leaves that line blank. Collapsing the key against it therefore hides
  # the story for exactly the stretch you are watching a long run, which is when "which story is
  # this pane on" is hardest to answer from anywhere else. The bar renders in every state, so the
  # key stays here and `main` still drops on a `<repo>/main` name.
  [ -n "$name_label" ] && [ -z "$story_key" ] && [ "$branch_label" = "$name_label" ] \
    && branch_label=""
  [ ${#branch_label} -gt 16 ] && branch_label="${branch_label:0:16}…"
  # Emitted only when there IS a label. The collapse above used to leave behind a zero-width
  # magenta segment and its padding, so a worktree line carried four spaces where every other
  # line carries the joiner's two — a ragged left edge on exactly the sessions the bar is
  # busiest describing. The label's own leading space goes with it: the separator between
  # segments is the two-space join, everywhere, with nothing extra tucked inside a segment.
  git_seg=""
  [ -n "$branch_label" ] && git_seg="${BOLD_MAGENTA}${branch_label}${RESET} "
  if [ -n "$git_status_flags" ]; then
    git_seg="${git_seg}${BOLD_RED}[${git_status_flags}]${RESET}"
  else
    git_seg="${git_seg}${BOLD_GREEN}✓${RESET}"
  fi
  segments+=("$git_seg")
fi

# Claimed story — only when the cwd can't already tell you. If the session sits in the worktree
# or on the story branch, `story_key` is set and the dir/git segments carry it; this segment is
# for the case where cwd stays in the main checkout on `main` while the actual work
# happens in <repo>-worktrees/<KEY>-<slug>. Bold yellow, next to the git segment, so the pair
# reads as "the session is on `main`, but the story is ACME-247".
# Gated on `wt_is_sibling` for the same reason the git redirect is: without it, any story key
# scraped from a *different* repo's worktree path renders here as though this session had claimed
# it. (Observed: a claude-skills session showing `ACME-123` because it had run `ls` over
# acme's worktrees — 7 incidental hits against 187 turns of unrelated work.) The `-d`
# check is deliberately NOT applied: a pruned worktree means the tree is gone, not that the story
# stopped being the one this session worked.
# NOT suppressed when the session name already names this story. It used to be, on the reasoning
# that the frame above was showing the same fact — but the frame goes blank while the pane is
# working, so deferring to it blanked the story for the whole of a long turn. The rename is a
# silent side effect now: it keeps /resume, the remote-control list and /session-audit labelled,
# and the bar is what you actually read. The bar is on screen in every state, so it always carries
# the key and accepts the duplication on the turns the frame happens to be showing it too.
# `tx_claimed` is the second way in: an <project>/memory/iterate-session-<KEY>.json record for a key
# this transcript actually works. That is a claim rather than a sighting, so it is trusted where a
# bare path is not — including across repos, which the prefix gate cannot express and which is the
# common /iterate shape (session launched in acme, worktree living in northwind).
if [ -z "$story_key" ] && [ -n "$tx_story" ] && { [ "$wt_is_sibling" -eq 1 ] || [ "$tx_claimed" = "1" ]; }; then
  segments+=("${BOLD_YELLOW}${tx_story}${RESET}")
fi

# Context bar — bare "NN%"; the "ctx" label was redundant once the reading is memorized.
[ -n "$context_segment" ] && segments+=("${context_segment}")

# Turn count
[ -n "$turns_segment" ] && segments+=("${turns_segment}")

# Session cost — session-cumulative, includes subagents, resets on /clear (Claude Code ≥ 2.1.211)
[ -n "$cost_segment" ] && segments+=("${cost_segment}")

# Model — last so it doesn't push the context readout off screen.
#
# Abbreviated to family-initial + version ("Opus 4.8" → O4.8, "Haiku 4.5" → H4.5, "Sonnet 5" → S5),
# which recovers ~5 columns for the segments that change.
#
# Colored by *surprise*, not by identity. Across 30 days the main thread ran Opus in 305 of 321
# sessions (192 on 4.8, 113 on 5) against 11 Haiku, 3 Opus 4.7 and 2 Fable — so rendering the
# model prominently spends a permanent slot restating the default 95% of the time. Opus is
# therefore drawn in the same gray as `$` (present, checkable, silent), and anything else in bold
# blue. That inverts the segment's job: it now catches the case that actually costs you — a Haiku
# session you assumed was Opus, or an Opus session you assumed was Haiku, where the per-token
# rate differs 5×.
if [ -n "$model" ]; then
  model_label="$model"
  m_strip="${model#Claude }"                       # some builds prefix the vendor name
  if [[ "$m_strip" =~ ^([A-Za-z]+)[[:space:]]*([0-9][0-9.]*)? ]]; then
    model_label="${BASH_REMATCH[1]:0:1}${BASH_REMATCH[2]:-}"
  fi
  case "$m_strip" in
    [Oo]pus*) model_color="$GRAY" ;;               # the default — stay quiet
    *)        model_color="$BOLD_BLUE" ;;          # anything else is worth a glance
  esac
  segments+=("${model_color}${model_label}${RESET}")
fi

# Join segments with separator
result=""
for seg in "${segments[@]}"; do
  if [ -z "$result" ]; then
    result="$seg"
  else
    result="${result}  ${seg}"
  fi
done

printf '%b' "$result"

# --- Herdr sidebar mirror: two facts, one pane over ---
# The bar answers "how is THIS session doing" for the pane you are looking at. At fan-out the
# question that actually costs you is "which story is the pane I am NOT looking at on, and how
# close is it to the compact line" — and the Herdr sidebar, which lists every agent across every
# space, had only a state icon to answer it with.
#
# Deliberately just those two. Turns, cost and dirty flags all render in the bar of whichever
# pane you focus, and none of them changes what you do from across the grid; the ticket and the
# context reading do. A rail of eighteen agents pays for every extra column in rows you scan
# past, so the rail carries the decision inputs and the bar keeps the detail.
#
# This runs after the bar is drawn and reuses the variables it was drawn from — same values,
# same formatting, no second source of truth. Backgrounded and fully guarded: a missing herdr, a
# missing repo, or a pane outside Herdr all no-op, and nothing here can delay or fail a render.
# The push itself dedupes, so the steady state on a quiet pane is one fork and no socket traffic.
# The hook ships in this repo's workstation/; ~/.claude/statusline-command.sh is a symlink here
# (install.sh links it by absolute path), so resolve it rather than assume where the checkout lives.
skills_dir="$(cd "$(dirname "$(readlink "${BASH_SOURCE[0]}" || echo "${BASH_SOURCE[0]}")")" && pwd)"
herdr_metadata_hook="$skills_dir/workstation/hooks/herdr-pane-metadata.sh"
if [ "${HERDR_ENV:-}" = 1 ] && [ -x "$herdr_metadata_hook" ]; then
  # Ticket, under exactly the rule the bar draws by: the branch's own story key when the session
  # sits on the story branch or in its worktree, else the transcript's key once it has earned
  # trust (a sibling worktree path, or an /iterate claim record for a key this transcript works).
  # Both gates are already computed above; repeating the condition rather than the derivation
  # keeps the rail and the bar from ever naming different stories.
  herdr_ticket="${story_key:-}"
  if [ -z "$herdr_ticket" ] && [ -n "$tx_story" ] \
     && { [ "$wt_is_sibling" -eq 1 ] || [ "$tx_claimed" = "1" ]; }; then
    herdr_ticket="$tx_story"
  fi

  # Context, in the bar's own three colors. A sidebar token's style is fixed in config, so the
  # value cannot carry its own color the way the bar's does — Herdr strips ESC out of metadata,
  # and a token painted one static color would fight the reading on every pane but one. The way
  # through is the same mutual exclusion $ticket and $space already use: three tokens, one per
  # threshold band, each styled to match the bar, and exactly one ever holding the number.
  #
  # The band comes from `ctx_band` above rather than from a second threshold test here, so the
  # rail can never disagree with the bar about whether a session is past the compact line.
  #
  # The %-fallback rides along too: on a 200K model, or whenever the harness sends a percentage
  # but no token count, the bar prints `NN%` and so should the rail.
  herdr_ctx="${tok_display:-}"
  [ -z "$herdr_ctx" ] && [ -n "${used_int:-}" ] && herdr_ctx="${used_int}%"
  herdr_ctx_green=""; herdr_ctx_yellow=""; herdr_ctx_red=""
  case "${ctx_band:-}" in
    red)    herdr_ctx_red="$herdr_ctx" ;;
    yellow) herdr_ctx_yellow="$herdr_ctx" ;;
    green)  herdr_ctx_green="$herdr_ctx" ;;
  esac

  # Every token is pushed even when empty — an empty value is how a token is *retired*. A session
  # that moves off a story has to overwrite the key it published, and a session that crosses 100k
  # has to blank the green token it was previously filling, or the rail shows the same number
  # twice in two colors.
  "$herdr_metadata_hook" \
    "ticket=$herdr_ticket" \
    "ctx_green=$herdr_ctx_green" "ctx_yellow=$herdr_ctx_yellow" "ctx_red=$herdr_ctx_red" \
    >/dev/null 2>&1 &
  disown 2>/dev/null || true
fi
