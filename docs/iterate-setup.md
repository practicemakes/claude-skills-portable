# Iterate — bootstrap a new project's config

Loaded on demand by `/iterate` (and the `/gear`-generated wrappers) **only when
`.claude/iterate.config.md` does not exist**. It is the first-run branch of the loop, split out
of `commands/iterate.md` because an established project never takes it and every `/iterate` turn
would otherwise pay for it. It lives under `docs/` rather than `commands/` on purpose: `install.sh`
symlinks every `commands/*.md` into `~/.claude/commands/`, so a fragment placed there would become
a bogus `/iterate-setup` slash command.

Stop and bootstrap the config **before Step 1**. Don't infer values mid-loop; a wrong repo slug
or verify command surfaces as a confusing failure ten steps later. Discover, propose the config,
get approval, write it, then start.

Discover by inspection, not by asking the user to recite what's already in the repo:

1. **Repos & trunk** — `git remote -v`, `git symbolic-ref refs/remotes/origin/HEAD`. For a
   multi-repo project ask which sibling checkouts belong to it and record their paths.
2. **Ticket prefix** — read recent branch names (`git branch -r --sort=-committerdate | head`)
   and commit subjects for a `ABC-123` pattern. Confirm against Jira with
   `listJiraProjects` (via `executeRead`) if ambiguous.
3. **Stack and verify commands, per repo** — identify each repo's build system from its manifest
   (`package.json`, `build.gradle{,.kts}`, `pom.xml`, `go.mod`, `pyproject.toml`, `Cargo.toml`,
   `Gemfile`, `Makefile`), then take the verify commands from CI rather than the README — prefer
   what a required check actually runs. Record both: `stack:` on the repo entry (build system,
   language, framework — three components at most) and the commands under `verify:`. Stack is
   per repo, not per project; a frontend/backend project has two different ones, and Steps 8 and
   10 brief the reviewer from whichever repo the file under review lives in. Leave `stack:` off a
   repo you could not identify rather than guessing.
4. **Jira components → repo**, on a multi-repo project — list the Jira project's components and
   map the literal names onto each repo entry as `jira_components: [...]`. `/next` Step 5.2 and
   `/queue` Step 3 use it to decide which repo a story lands in; without it they infer, and the
   last rung of that inference is a guess that shows up as a worktree in the wrong repo rather
   than as an error. Omit the field if the board has no components that map to repos — and flag
   that to the user, because it is cheap to fix on the board and expensive to keep guessing.
5. **Review bot** — **required discovery step.** Do not assume it's Claude. Inspect the last
   ~10 merged PRs (`gh pr list --state merged --limit 10`, then `gh pr view <n> --comments`) and
   `.github/workflows/`:
   - Identify the bot login that leaves reviews — `claude[bot]`, `cursor[bot]`, `coderabbitai[bot]`,
     `github-actions[bot]`, or none.
   - Determine whether it reviews **automatically on push** or needs a **trigger comment**
     (`@claude review`, `@cursor review`, `@coderabbitai review`). Read the workflow's `on:` and
     `if:` conditions — that's authoritative; comment archaeology is the fallback.
   - These are not exclusive, and the mixed case is a common one: a workflow that fires on
     `pull_request: [opened, ready_for_review]` **and** on an `@claude review` comment, but
     *not* on `synchronize`. There the first review arrives unprompted while every re-review
     after a push still has to be asked for. Record `auto_on_open` separately from
     `auto_on_push` — collapsing them makes the loop either skip a needed re-trigger or poll
     forever for a review nobody requested.
   - Record `login`, `trigger`, `auto_on_open`, `auto_on_push` in the config.
   - **If no bot is installed**, record `review_bot: none` explicitly. Steps 8–9 then skip
     triggering and dispatch a local reviewer subagent against the diff instead. Tell the user
     this is the degraded path and that installing a review app would improve it — don't leave
     it silently blank, or the loop will poll for ten minutes against nothing.
6. **Domains, anti-patterns, conventions** — seed from the project's `CLAUDE.md` and directory
   layout. Start small; these are meant to grow across iterations.

Show the proposed config, get approval, write it to `.claude/iterate.config.md`, then continue
at Step 1. Template: `claude-skills/templates/iterate.config.md`.
