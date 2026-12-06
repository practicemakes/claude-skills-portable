#!/usr/bin/env python3
"""
session-audit-command.py — deterministic extraction pass for Claude Code transcripts.

The on-demand companion to the context/cost strategy (docs/context-cost-strategy.md):
walks this project's on-disk JSONL transcripts and grades each session against the
delegation / context-cost rules — turn density, main-thread vs subagent offloading,
context dwell above the compact threshold, and fat tool payloads landing on the main
thread. This is the CHEAP, deterministic half; a model pass renders verdicts on top.

Usage:
  python3 session-audit-command.py                # all sessions in the CURRENT project
  python3 session-audit-command.py <project-dir>  # explicit ~/.claude/projects/<slug> dir
  python3 session-audit-command.py session <path-to.jsonl>   # one transcript

Reads transcripts so raw JSONL never enters the calling model's context.
"""
import json, os, sys, glob
from collections import Counter
from datetime import datetime

# Transcripts record UTC. Printing that raw made every session look ~4-5h later than it was
# lived, which quietly broke any reading of *when* work happens -- the whole point of the
# `start` column. Render in the machine's local zone instead.
LOCAL_TZ = datetime.now().astimezone().tzinfo


# The tmux-era Stop renamer (retired 2026-10-16) wrote "<repo>/<story> MM-DD HH:MM" here, keyed by
# full session id, once a rename landed. Nothing writes new entries; the old ones still label
# rows from before then. A hash identifies a row uniquely but tells a human nothing, so prefer the
# name and keep the hash only as the disambiguator; the branch fallback carries everything newer.
SESSION_NAMES_DIR = os.path.expanduser("~/.claude/session-names")


def session_label(session_id, branch):
    """'acme/ACME-123 (1a2b3c4d)' when named, else 'main (1a2b3c4d)'."""
    short = session_id[:8]
    try:
        with open(os.path.join(SESSION_NAMES_DIR, session_id)) as fh:
            name = fh.read().strip()
        if name:
            return f"{name} ({short})"
    except OSError:
        pass
    return f"{branch or '?'} ({short})"


def to_local(iso):
    """'2026-07-30T00:09:11.123Z' -> '07-29 20:09 EDT' (local)."""
    try:
        dt = datetime.fromisoformat(iso.replace("Z", "+00:00")).astimezone(LOCAL_TZ)
        return dt.strftime("%m-%d %a %H:%M")
    except Exception:
        return (iso or "?")[:16].replace("T", " ")

YELLOW = 100_000            # docs/context-cost-strategy.md §thresholds (was 130k until 2026-07-27)
COMPACT = 150_000           # "compact by ~150k"
FAT_PAYLOAD_TOKENS = 6_000  # a single tool_result bigger than this on main = flagged
CHARS_PER_TOK = 4           # rough char->token estimate for on-disk payload sizing

def toks(chars): return chars // CHARS_PER_TOK

def project_dir_from_cwd():
    """Mirror Claude Code's transcript path: ~/.claude/projects/<cwd-with-slashes-as-dashes>."""
    slug = os.getcwd().replace("/", "-")
    return os.path.expanduser(f"~/.claude/projects/{slug}")

def content_blocks(rec):
    msg = rec.get("message")
    if not isinstance(msg, dict):
        return []
    c = msg.get("content")
    return c if isinstance(c, list) else []

def tool_result_text_chars(block):
    """
    Size the *textual* payload of a tool_result, not the JSON envelope. tool_result
    .content is either a string or a list of {type:text,text:...} / image blocks. We
    count text chars and count images as a flat proxy so a screenshot doesn't read as 0.
    """
    c = block.get("content")
    if isinstance(c, str):
        return len(c)
    total = 0
    if isinstance(c, list):
        for part in c:
            if not isinstance(part, dict):
                total += len(str(part)); continue
            if part.get("type") == "text":
                total += len(part.get("text", ""))
            elif part.get("type") == "image":
                total += 4000  # flat proxy: an image block is ~a big payload on the thread
            else:
                total += len(json.dumps(part, ensure_ascii=False))
    else:
        total += len(json.dumps(c, ensure_ascii=False)) if c is not None else 0
    return total

def load_jsonl(path):
    out = []
    with open(path, "r", errors="replace") as f:
        for line in f:
            line = line.strip()
            if line:
                try:
                    out.append(json.loads(line))
                except json.JSONDecodeError:
                    pass
    return out

def audit_session(main_path):
    recs = load_jsonl(main_path)
    session_id = os.path.basename(main_path)[:-6]

    # pass 1: tool_use id -> name; dispatch + skill inventory
    tooluse_name, tool_use_count = {}, Counter()
    agent_dispatches, skills = [], []
    for r in recs:
        if r.get("type") != "assistant":
            continue
        for b in content_blocks(r):
            if b.get("type") == "tool_use":
                name = b.get("name", "?")
                if b.get("id"):
                    tooluse_name[b["id"]] = name
                tool_use_count[name] += 1
                inp = b.get("input") if isinstance(b.get("input"), dict) else {}
                if name == "Agent":
                    agent_dispatches.append({
                        "desc": inp.get("description", ""),
                        "type": inp.get("subagent_type", ""),
                        "model": inp.get("model", "(inherit)"),
                    })
                elif name == "Skill":
                    skills.append(inp.get("skill", inp.get("command", "?")))

    # pass 2: ctx dwell + token totals
    peak_ctx = peak_turn = 0
    dwell_yellow = dwell_compact = 0
    first_yellow = first_compact = None
    out_tokens = cache_read = cache_creation = 0
    assistant_turns = 0
    zero_tool_turns = wide_turns = max_batch = 0
    models = Counter()

    # Claude Code writes ONE record per content block (thinking / text / each
    # tool_use), and copies the SAME usage dict onto every record of that API
    # turn. Counting records therefore inflates turns, dwell and out_tokens by
    # ~3x and makes every turn look like it fired at most one tool. Group by
    # message.id so one API turn counts once.
    turns = []            # [(usage, [tool_use blocks]), ...] in first-seen order
    turn_index = {}
    for r in recs:
        if r.get("type") != "assistant":
            continue
        msg = r.get("message", {}) or {}
        if msg.get("model"):
            models[msg["model"]] += 1
        u = msg.get("usage")
        key = msg.get("id") or f"__rec{len(turns)}"
        if key not in turn_index:
            turn_index[key] = len(turns)
            turns.append([u if isinstance(u, dict) else None, []])
        slot = turns[turn_index[key]]
        if slot[0] is None and isinstance(u, dict):
            slot[0] = u
        slot[1].extend(b for b in content_blocks(r) if b.get("type") == "tool_use")

    for u, tool_blocks in turns:
        if not isinstance(u, dict):
            continue
        assistant_turns += 1
        # turn density: how many main-thread tools this single API turn fired.
        # 0 = a pure-text turn (pays a full context re-read, buys nothing).
        # >=2 = an actual batch. Splitting these apart matters because a bare
        # tools/turn ratio can't tell chatter from serial single-file reads.
        batch = sum(1 for b in tool_blocks if b.get("name") != "Agent")
        if batch == 0:
            zero_tool_turns += 1
        elif batch >= 2:
            wide_turns += 1
        max_batch = max(max_batch, batch)
        ctx = (u.get("input_tokens", 0)
               + u.get("cache_read_input_tokens", 0)
               + u.get("cache_creation_input_tokens", 0))
        if ctx > peak_ctx:
            peak_ctx, peak_turn = ctx, assistant_turns
        if ctx >= YELLOW:
            dwell_yellow += 1
            if first_yellow is None: first_yellow = assistant_turns
        if ctx >= COMPACT:
            dwell_compact += 1
            if first_compact is None: first_compact = assistant_turns
        out_tokens += u.get("output_tokens", 0)
        cache_read += u.get("cache_read_input_tokens", 0)
        cache_creation += u.get("cache_creation_input_tokens", 0)

    # pass 3: fat tool_results on the MAIN thread (+ keep ALL sizes for the diagnostic)
    all_payloads = []   # (tokens, name) every main-thread tool_result, any size
    for r in recs:
        if r.get("type") != "user":
            continue
        for b in content_blocks(r):
            if b.get("type") == "tool_result":
                sz = toks(tool_result_text_chars(b))
                name = tooluse_name.get(b.get("tool_use_id"), "?")
                all_payloads.append((sz, name))
    all_payloads.sort(reverse=True)
    fat = [p for p in all_payloads if p[0] >= FAT_PAYLOAD_TOKENS]

    # subagent transcripts on disk
    sub_dir = os.path.join(os.path.dirname(main_path), session_id, "subagents")
    sub_metas, sub_tokens = [], 0
    for meta_path in glob.glob(os.path.join(sub_dir, "*.meta.json")):
        try:
            with open(meta_path) as f:
                sub_metas.append(json.load(f))
        except Exception:
            pass
        jp = meta_path.replace(".meta.json", ".jsonl")
        if os.path.exists(jp):
            for sr in load_jsonl(jp):
                if sr.get("type") == "assistant":
                    su = (sr.get("message", {}) or {}).get("usage")
                    if isinstance(su, dict):
                        sub_tokens += su.get("output_tokens", 0)

    ts = sorted(r.get("timestamp") for r in recs if r.get("timestamp"))
    branch = next((r.get("gitBranch") for r in recs if r.get("gitBranch")), "")
    main_tool_uses = sum(v for k, v in tool_use_count.items() if k != "Agent")

    return {
        "session": session_label(session_id, branch), "branch": branch,
        "start": to_local(ts[0]) if ts else "?",
        # Sort on the raw UTC string: the rendered form drops the year, so it would
        # mis-order a run that spans New Year.
        "start_raw": ts[0] if ts else "",
        "user_turns": Counter(r.get("type") for r in recs).get("user", 0),
        "asst_turns": assistant_turns, "main_tools": main_tool_uses,
        "agents": len(agent_dispatches), "sub_files": len(sub_metas),
        "tools_per_turn": round(main_tool_uses / assistant_turns, 1) if assistant_turns else 0,
        "zero_tool_turns": zero_tool_turns, "wide_turns": wide_turns, "max_batch": max_batch,
        "peak_ctx": peak_ctx, "peak_turn": peak_turn,
        "dwell_compact": dwell_compact, "dwell_yellow": dwell_yellow,
        "first_compact": first_compact, "first_yellow": first_yellow,
        "out_tokens": out_tokens, "cache_read": cache_read, "sub_out_tokens": sub_tokens,
        "fat": fat[:5], "biggest_payloads": all_payloads[:3],
        "skills": skills, "agent_dispatches": agent_dispatches, "models": dict(models),
    }

def fmt_k(n):
    if n is None: return "-"
    return f"{n/1000:.0f}k" if n >= 1000 else str(n)

# Model ids carry a version suffix ("claude-opus-5-20260101") that is noise for a routing
# question — the tier is the whole signal. A `[1m]` or similar variant marker survives,
# because the long-context variant prices differently from its base model.
def short_model(m):
    if not m:
        return "?"
    s = m[len("claude-"):] if m.startswith("claude-") else m
    tail = s.rsplit("-", 1)[-1]
    if len(tail) == 8 and tail.isdigit():
        s = s[: -(len(tail) + 1)]
    return s


def report(rows):
    rows.sort(key=lambda r: r["start_raw"])
    print(f"\n{'='*104}")
    print(f"SESSION AUDIT — {len(rows)} session(s)   "
          f"[dwell = assistant turns with ctx ≥ compact {fmt_k(COMPACT)}; fat = tool_result ≥ {fmt_k(FAT_PAYLOAD_TOKENS)} tok]")
    print(f"{'='*104}\n")
    hdr = (f"{'start':16} {'uT':>3} {'aT':>3} {'tool':>4} {'t/T':>4} {'0T':>4} {'wide':>4} {'mxB':>3} "
           f"{'agt':>3} {'sub':>3} "
           f"{'dwell':>5} {'1st↑':>5} {'peak':>6} {'out':>6} {'fat':>3}")
    print(hdr); print("-" * len(hdr))
    for r in rows:
        # flag: dwelled above compact with no offload at all
        flag = "!" if (r["dwell_compact"] and not r["agents"]) else " "
        zt = f"{round(100*r['zero_tool_turns']/r['asst_turns'])}%" if r["asst_turns"] else "-"
        print(f"{r['start']:16} {r['user_turns']:>3} {r['asst_turns']:>3} "
              f"{r['main_tools']:>4} {r['tools_per_turn']:>4} {zt:>4} "
              f"{r['wide_turns']:>4} {r['max_batch']:>3} {r['agents']:>3} {r['sub_files']:>3} "
              f"{r['dwell_compact']:>5} "
              f"{('T'+str(r['first_compact'])) if r['first_compact'] else '-':>5} "
              f"{fmt_k(r['peak_ctx']):>6} {fmt_k(r['out_tokens']):>6} {len(r['fat']):>3} {flag}")

    print(f"\n{'='*104}")
    print("FLAGGED DETAIL (dwelled above compact, or fat payloads on main)")
    print(f"{'='*104}")
    any_flagged = False
    for r in rows:
        if not (r["dwell_compact"] or r["fat"]):
            continue
        any_flagged = True
        print(f"\n▶ {r['start']}  {r['session']}  branch={r['branch'] or '-'}")
        print(f"   dwell {r['dwell_compact']} turns ≥ compact"
              + (f" (first @ turn {r['first_compact']})" if r['first_compact'] else "")
              + f"  ·  peak {fmt_k(r['peak_ctx'])}  ·  {r['agents']} agent dispatch(es), {r['sub_files']} subagent file(s)")
        if r["models"]:
            print("   models: " + ", ".join(
                f"{short_model(m)}×{n}"
                for m, n in sorted(r["models"].items(), key=lambda kv: -kv[1])))
        if r["fat"]:
            print("   fat main-thread tool_results: "
                  + ", ".join(f"{fmt_k(sz)}tok←{name}" for sz, name in r["fat"]))
        for d in r["agent_dispatches"][:6]:
            print(f"     └ dispatch: type={d['type'] or '?'} model={d['model']}  «{d['desc'][:48]}»")
        if r["skills"]:
            print(f"   skills: {', '.join(r['skills'])}")
    if not any_flagged:
        print("\n  (none — every session stayed under compact with no fat main-thread payloads)")

    # Trust diagnostic: the largest payloads seen anywhere, so "0 fat" is provable not blind
    print(f"\n{'='*104}")
    print("PAYLOAD DIAGNOSTIC (largest main-thread tool_results seen — validates the fat detector)")
    print(f"{'='*104}")
    biggest = sorted((p for r in rows for p in r["biggest_payloads"]), reverse=True)[:12]
    if biggest:
        for sz, name in biggest:
            bar = "█" * min(40, sz // 500)
            print(f"  {fmt_k(sz):>6}tok  {name:<34} {bar}")
        print(f"\n  → detector threshold is {fmt_k(FAT_PAYLOAD_TOKENS)} tok. If the biggest MCP/Bash results")
        print(f"    above sit well under it, the '0 fat payloads' verdict is real, not a blind spot.")
    else:
        print("  (no tool_results found)")

    print(f"\n{'='*104}")
    print("TOTALS / RATIOS")
    print(f"{'='*104}")
    tot_main = sum(r["main_tools"] for r in rows)
    tot_agents = sum(r["agents"] for r in rows)
    tot_out = sum(r["out_tokens"] for r in rows)
    tot_sub_out = sum(r["sub_out_tokens"] for r in rows)
    over = [r for r in rows if r["dwell_compact"]]
    over_no_offload = [r for r in over if not r["agents"]]
    print(f"  main-thread tool_uses ............ {tot_main}")
    print(f"  Agent dispatches ................. {tot_agents}")
    print(f"  offload ratio (subagent out / total out) .. "
          f"{tot_sub_out/(tot_out+tot_sub_out):.1%}" if (tot_out+tot_sub_out) else "  offload ratio .. n/a"
          + f"   [{fmt_k(tot_sub_out)} kept off main]")
    if (tot_out + tot_sub_out):
        print(f"      ({fmt_k(tot_sub_out)} subagent output tokens kept off the main thread)")
    print(f"  sessions that dwelled ≥ compact .. {len(over)}/{len(rows)}")
    print(f"    …of those, ZERO offload ........ {len(over_no_offload)}  "
          f"(prime restructure candidates{': ' + ', '.join(r['session'] for r in over_no_offload) if over_no_offload else ''})")
    # Main-thread turns and dispatches are counted separately on purpose: the first is what
    # the pinned `model` setting bought, the second is whether the tier policy was applied.
    # Collapsing them would hide a thread running Opus over a fleet of Haiku dispatches.
    all_models = Counter()
    for r in rows:
        for m, n in r["models"].items():
            all_models[short_model(m)] += n
    if all_models:
        print("  main-thread turns by model ....... "
              + ", ".join(f"{m} {n}" for m, n in all_models.most_common()))
    disp_models = Counter(short_model(d["model"]) for r in rows for d in r["agent_dispatches"])
    if disp_models:
        print("  dispatch models .................. "
              + ", ".join(f"{m} {n}" for m, n in disp_models.most_common()))
    all_skills = Counter(s for r in rows for s in r["skills"])
    if all_skills:
        print(f"  skills invoked ................... {dict(all_skills)}")
    print()

def main():
    args = sys.argv[1:]
    if args and args[0] == "session" and len(args) > 1:
        rows = [audit_session(os.path.expanduser(args[1]))]
    else:
        proj = os.path.expanduser(args[0]) if args else project_dir_from_cwd()
        files = sorted(glob.glob(os.path.join(proj, "*.jsonl")))
        if not files:
            print(f"No transcripts under {proj}", file=sys.stderr); sys.exit(1)
        rows = [audit_session(p) for p in files]
    report(rows)

if __name__ == "__main__":
    main()
