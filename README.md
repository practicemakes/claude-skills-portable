# claude-skills (portable)

The setup I use to run several Claude Code agents at once on production repos, from a Jira
story to a reviewed, merged PR. It is built around one objective: the most merged PRs per usage
window, without letting context bloat or code quality slip. Each rule is backed by measurements
from my own session transcripts.

What's worth reading:

- **`CLAUDE.md`, the context and cost ruleset.** Every turn re-reads the whole conversation, so
  cost grows roughly with the square of session length. The rules cover when to hand work to a
  subagent, when to compact, how to batch tool calls, and what a code comment has to earn.
  `docs/context-cost-strategy.md` has the derivations.
- **Guardrails and hooks.** `GUARDRAILS.md` sets hard stops that every session loads: no
  unprompted merges, no force-pushes to shared branches, and nothing leaves the machine without
  approval. The hooks in `hooks/` enforce the habits that prompts alone don't keep, for example
  denying hand-rolled CI polling loops and oversized Jira queries.
- **Subagent model routing.** Haiku for searches and sweeps, Sonnet for implementation and
  review, Opus only where a wrong conclusion is expensive. Each dispatch states its model, and a
  hook denies it when the model doesn't fit the task.
- **The story loop.** `/next` claims a story, `/plan` and `/iterate` take it to a green PR,
  `/land` merges the queue, and `/orchestrate` runs several stories in parallel worktrees.
  Handoffs carry state between sessions.
- **Walter (`workstation/`).** A board and triage dashboard for the terminal panes the agents run
  in.

This repo is a one-way, read-only mirror. A script publishes it from a private source repo and
strips anything project-specific. Nothing is ever pulled back from it.

**View only.** All rights reserved: see `LICENSE`. You may read the code, but you may not use,
copy or adapt it without a written agreement with the author. The install steps below are for
machines the author sets up.

## Install

1. **Clone with a read-only deploy key**, so this machine can pull and can never push:

   ```bash
   ssh-keygen -t ed25519 -f ~/.ssh/claude-skills-portable -N '' -C "claude-skills-portable read-only"
   cat >> ~/.ssh/config <<'EOF'
   Host claude-skills-portable
     HostName github.com
     User git
     IdentityFile ~/.ssh/claude-skills-portable
     IdentitiesOnly yes
   EOF
   # The owner adds ~/.ssh/claude-skills-portable.pub as a deploy key, with write access OFF.
   git clone claude-skills-portable:OWNER/claude-skills-portable.git ~/src/claude-skills
   git -C ~/src/claude-skills remote set-url --push origin no-push   # belt and braces
   ```

   **Upgrading from a pasted bundle** (an earlier `EXPORT-PORTABLE.md` import): move the old copy
   aside (`mv ~/src/claude-setup ~/src/claude-setup.prev`) and clone to **that same path**. Every
   command link and hook already points there, so the installer only has to drop what is gone.
   Copy any local edits across by hand, then delete `.prev`.

2. `cd` into the clone and run `./install.sh`. It links `commands/*.md` into `~/.claude/commands/`,
   links `CLAUDE.md` to `~/.claude/CLAUDE.md` only if you have none, and wires the hooks into
   `~/.claude/settings.json`, backing it up once first. It also drops command links that point at
   nothing (`[drop]`) and unwires hooks whose script is gone (`[prune]`).
   - **Other skill sets.** If another set (a Spec Kit `/plan`, say) already holds a command name,
     the installer leaves that command alone and lists it as `[held]`. Re-run with
     `CLAUDE_SKILLS_PREFIX=cs-` to get `/cs-plan`. The commands call each other by plain name,
     so removing the other copy is cleaner where you use both.
3. Point `statusLine.command` in `~/.claude/settings.json` at `statusline-command.sh` in the clone.
4. **Run `/gear`.** It inventories this machine's repos, groups them into projects, detects each
   one's stack and verify commands, and writes `<repo>/.claude/iterate.config.md` once you approve.
   `/iterate` and `/next` have nothing to read until it does.
5. Optional: Walter. See `workstation/README.md` (macOS, Herdr 0.8.2+, Node, yarn), then run
   `workstation/install.sh`.

## Extending it on this machine: the overlay

Never edit files inside the clone. Edits made in place block `claude-skills-update`, which only
fast-forwards, and mix the author's code with this machine's. If the clone has local changes, a
line at session start says so.

Put this machine's own commands and integrations (team skills, Spec Kit glue) in an
**overlay**: a folder you own, ideally its own repo, laid out as `commands/*.md` plus an
optional executable `install.sh`.

```bash
CLAUDE_SKILLS_OVERLAY=~/src/team-claude ./install.sh   # remembered from then on
```

The installer links the overlay's commands alongside these. When names clash, the overlay's
version wins, and if the overlay later drops a command, this repo's version comes back. The
overlay's `install.sh` runs last, which is the place to wire its own hooks. Rules belong in each
project's `CLAUDE.md`, never in this clone's.

## Updating

`claude-skills-update` fast-forwards the clone and re-runs whichever installer the pull touched.
A SessionStart line, and Walter's header, say when the clone is behind.

Start with `CLAUDE.md`, then `docs/orchestration.md`.
