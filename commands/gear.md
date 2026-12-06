# /gear — fit this setup to the repos that are actually here

Inspect the repos on this machine and gear the transplanted setup to them: project grouping,
stack, verify commands, ticket prefix, review bot, worktree applicability, generated-file traps.
Then write the per-project config that `/iterate`, `/next`, `/plan`, and `/queue` read — and, on a machine
with more than one project, the namespaced command wrappers that pin each config by path.

Run this **once per machine after `./install.sh`**, and again whenever a new repo joins the
rotation. It is the step that turns a generic transplant into something that knows where it is.

## Usage

```
/gear                       # inspect every candidate repo it can find, ask before writing
/gear ~/src/foo ~/src/bar   # inspect exactly these
/gear --report              # inspect and report only; write nothing
```

## Working agreement

- **Inspect, don't interrogate.** Everything below is discoverable from the repo. Ask the user
  only for what the filesystem cannot answer: which sibling checkouts belong to one project,
  which Jira project a repo files against when history is ambiguous, and what is expensive to get
  wrong here (Step 6).
- **Read-only until approved.** Propose everything, get an explicit yes, then write. Exactly three
  kinds of path are ever written:
  - `<repo>/.claude/iterate.config.md` — one per project
  - `~/.claude/commands/<namespace>-{iterate,next,plan,queue,refine}.md` — generated wrappers, only for
    projects that got a `namespace` in Step 2, and only from `templates/namespaced-command.md`
  - `~/.config/walter/spaces.toml` — the Herdr board and dashboard project list, only
    when the workstation is installed (Step 7, **Board**)

  Never touch source, CI, `.gitignore`, or anything else under `~/.config`. Never write a wrapper for
  a command name that already exists in `~/.claude/commands/` as a **symlink** — that is an
  installed command from the setup repo, and overwriting it would shadow the real thing.
- **Report what you could not determine.** A blank field the user knows about beats a guessed one
  that surfaces as a confusing failure ten steps into `/iterate`.
- **Never run installs, builds, migrations, or network writes** as part of discovery. Reading
  files and `git`/`gh` *reads* only.

## Step 1: Find the candidate repos

Unless paths were passed, look one level under the common checkout roots (`~/src`, `~/code`,
`~/repos`, `~/IdeaProjects`, `~/Projects`, `~/workspace`) for directories containing `.git`.
Skip anything under a `*-worktrees/` sibling — those are worktrees of a repo you already have.

List what you found and let the user strike any that aren't in the rotation. Don't gear a repo
nobody works in; each one costs a config file and a maintenance obligation.

## Step 2: Group the repos into projects, and name each one

A *project* is the set of repos a single story can touch — they share a Jira project key and
usually ship together. It is the unit a config file describes, so get the grouping right before
inspecting anything else. Most machines have several.

Group by evidence, then confirm: a shared ticket prefix in recent branches across two repos is
the strongest signal, followed by a shared GitHub owner, cross-repo imports, and sibling
directory naming (`acme-web` / `acme-api`). **Ask** rather than guess — this is the one thing in
this command the filesystem genuinely cannot settle, and a wrong grouping produces a config that
sends `/iterate` to set up a branch in a repo the story never touches.

Then give each project a **namespace** — a short lowercase token used as the command prefix:

- Derive it from the product name, not the repo name (`acme`, not `acme-web`). Keep it short;
  it is typed at the start of every command.
- Must be unique across projects on this machine, and must not collide with an installed command
  name (`iterate`, `next`, `plan`, `queue`, `gear`, `worktree`, `spend`, `route`, `handoffs`,
  `session-audit`).
- **Skip it entirely if this machine has exactly one project.** The wrapper's only real job is
  pinning a config path so the command runs from any cwd; with one project the bare `/iterate`
  already resolves it from the working directory, and a namespace is pure typing. Say so rather
  than generating a wrapper nobody needs.

Record it as `namespace:` in that project's config. Step 7 turns it into `/<ns>-iterate`,
`/<ns>-next`, `/<ns>-plan`, and `/<ns>-queue`.

## Step 3: Identify the stack per repo

Detect by build-manifest signature, not by file extension counts. First match wins per repo; a
polyglot repo can hit several, so record all of them:

| Signature | Stack | Verify commands live in |
|---|---|---|
| `package.json` + `yarn.lock`/`package-lock.json`/`pnpm-lock.yaml` | Node/JS | `scripts` — prefer `lint`, `test`, `type-check`, `build` |
| `build.gradle{,.kts}` / `pom.xml` | JVM (Kotlin/Java) | `./gradlew` tasks, `mvn` phases |
| `go.mod` | Go | `go build ./...`, `go test ./...`, `golangci-lint run` |
| `pyproject.toml` / `setup.cfg` / `requirements.txt` | Python | `[tool.*]` sections — `pytest`, `ruff`, `mypy` |
| `Cargo.toml` | Rust | `cargo check`, `cargo test`, `cargo clippy` |
| `*.csproj` / `*.sln` | .NET | `dotnet build`, `dotnet test` |
| `Gemfile` | Ruby | `bundle exec rspec`, `rubocop` |
| `Makefile` | any | targets — often the real entry point; prefer it over guessing |

**Trust CI over the README.** Read `.github/workflows/*.yml` (or `.gitlab-ci.yml`, `Jenkinsfile`)
and take the commands the pipeline actually runs on a pull request. A README's "getting started"
rots; a required check does not. If CI and the manifest disagree, use CI and note the difference.

Prefer the **fast** subset for the loop's verify list — lint + unit tests + type-check. A
15-minute integration suite belongs in CI, not in a loop that runs it after every fix round.

**Record the stack, don't just use it.** Write it to the repo's entry in the config as
`stack: <build system>, <language>, <framework>` — e.g. `JVM/Gradle, Kotlin, Spring Boot`. It is
a **per-repo** field precisely because one project routinely spans a TypeScript frontend and a
JVM backend; a project-level stack would be wrong for at least one repo on every multi-repo
project you gear.

This field has one consumer, and it is the reason to bother: `/iterate` puts it in the brief for
the reviewer — the local reviewer subagent in its Step 8, and the standards cross-reference in
its Step 10. A reviewer told "Kotlin, Spring Boot" checks for constructor injection and
transaction boundaries; one told nothing checks for whatever the diff resembles. On a polyglot
project it is what stops the frontend PR from being reviewed against backend idioms.

Two rules keep it useful rather than decorative:

- **Three components at most**, shortest useful form. `Node/pnpm, TypeScript, React` is a lens.
  A twelve-item dependency inventory is noise the reviewer has to wade through every iteration.
- **Omit the field when you could not determine it.** A repo with no recognizable manifest gets
  no `stack:` line and a note in the report. A guess is worse than a blank here, because the
  reviewer trusts it and hunts for idioms the codebase does not use.

## Step 4: Ticket prefix, remote, and review bot

- **Ticket prefix** — `git branch -r --sort=-committerdate | head -30` and recent commit subjects;
  look for a `ABC-123` pattern. Confirm with `listJiraProjects` (via `executeRead`) if two prefixes compete or
  none appears.
- **Remote & default branch** — `git remote -v`, `git symbolic-ref refs/remotes/origin/HEAD`.
  Record the `owner/name` slug and the real trunk (do not assume `main`).
- **Jira components → repo** — multi-repo projects only, and worth the one call it costs. Read
  the project's component list, then write the literal names onto each repo entry as
  `jira_components: [...]`. This is what lets `/next` and `/queue` route a story to a repo by
  lookup; without it they fall back to matching components against `repos[].slug`, then to a
  summary area tag, then to a guess — and that guess provisions a worktree in the wrong repo
  while `/queue` prints a repo column that looks just as confident as a known one. If the board
  has no components, or none of them map cleanly to a repo, **leave the field off and say so in
  the report** — the same rule as `stack:`. Then say plainly that adding components to the board
  is the cheapest way to make dispatch deterministic; a half-filled map routes some stories
  silently worse than an empty one, because the fallback never runs for the repo that *is*
  mapped.
- **Merge strategy** — `gh api repos/{owner}/{repo}` → `allow_squash_merge` / `allow_merge_commit`
  / `allow_rebase_merge`, plus branch-protection required checks. What the repo permits beats what
  you prefer.
- **Review bot** — required. Inspect the last ~10 merged PRs (`gh pr list --state merged --limit
  10`, then `gh pr view <n> --comments`) and `.github/workflows/`. Identify the reviewing bot
  login, then record **three independent facts**, not one either/or: `auto_on_open` (the workflow
  lists `opened`/`ready_for_review`), `auto_on_push` (it lists `synchronize`), and `trigger` (an
  `if:` on `issue_comment`). A workflow commonly has the first and third but not the second, so
  the first review arrives unasked and every later one must be requested — collapsing these into
  "automatic **or** trigger comment" leaves `/iterate` Step 8 relying on a timing race to avoid a
  redundant `@claude review` on a PR already under review. The workflow's `on:`/`if:` conditions are authoritative; comment
  archaeology is the fallback, and it *cannot* distinguish these cases — a first review with no
  trigger comment in front of it is the tell. If there is no bot, record `review_bot: none`
  explicitly — `/iterate` then dispatches a local reviewer subagent instead of polling for ten
  minutes against nothing.

## Step 5: Worktree applicability

Decide per repo whether `/worktree` earns its keep, and say so in the report:

- `du -sh node_modules` (or the vendored-dependency equivalent). A multi-GB install is the whole
  case for symlink-from-main; a repo whose deps live in a HOME-global cache (Gradle, Go modules,
  a shared venv) needs almost nothing and can branch freely.
- **Does the repo use a PR workflow at all?** A trunk-based repo that commits direct to the
  default branch should never get a worktree — it is pure overhead.
- **Generated-file traps.** This is the one that silently costs an hour. Look for build outputs
  that are **git-ignored but imported by source**: cross-reference `.gitignore` entries against
  imports, and look for `generate:*` / `codegen` / `prebuild` scripts that only run as part of
  `build`. A fresh checkout will fail type-check on those even though the main checkout is fine.
  Report each one with the exact command that produces it. If it is offline and dependency-free,
  say so — those are the ones `hooks/worktree-setup.sh` can run automatically; add the script name
  to its generator list.
- **Secret files.** Which git-ignored files must exist for the app to boot (`.env*`, service
  account JSON, decrypted credentials). Confirm the setup script's patterns cover them; report any
  it would miss rather than widening the sweep silently.

## Step 6: Domains, conventions, anti-patterns

Seed from what the repo already states about itself — its `CLAUDE.md`, `CONTRIBUTING.md`, lint
config, and top-level directory layout. Three or four entries each is right; these are meant to
grow across iterations, and a long invented list is worse than a short observed one.

For `severity_overrides`, ask one question the repo cannot answer: **what is expensive to get
wrong here?** Payments, tenant data, auth, anything outward-facing. That answer is the whole
point of the severity table and is not inferable from the code.

## Step 7: Propose, approve, write

Show the full proposed `iterate.config.md` **per project** (not per repo — a multi-repo project
gets one config listing every repo), plus the list of wrappers you intend to generate. Get an
explicit yes, then write.

**Configs.** Write to `<primary-repo>/.claude/iterate.config.md`. If a config already exists,
**diff against it** and show only what would change — never clobber a hand-tuned file. Preserve
anything the user has grown by hand (`anti_patterns`, `conventions`, `severity_overrides`) unless
they say otherwise; those are the fields the loop is supposed to accrete over time, and silently
resetting them to a fresh-discovery baseline undoes months of iteration.

**Wrappers.** For each project with a `namespace`, generate four files from
`templates/namespaced-command.md` — substituting `{namespace}`, `{command}`, `{project_name}`,
`{config_path}` (absolute, not `~`-relative), `{PREFIX}`, and `{command_title}`:

| File | Wraps |
|---|---|
| `~/.claude/commands/<ns>-iterate.md` | `/iterate` |
| `~/.claude/commands/<ns>-next.md` | `/next` |
| `~/.claude/commands/<ns>-plan.md` | `/plan` |
| `~/.claude/commands/<ns>-queue.md` | `/queue` |

`{command_title}` is **the wrapped command's own H1, minus the leading `#`** — so `/next`'s
"Claim Next Story" makes the wrapper's first line `# Acme Claim Next Story`. Read it from
`~/.claude/commands/<command>.md` rather than inventing one. It is not cosmetic: Claude Code
shows a command's first heading as its description in the command list, so a wrapper titled
`# /acme-next` lists as "/acme-next" and tells the reader nothing the name did not.

Those four, and only those four: they are the commands that read `iterate.config.md`. The rest
(`/worktree`, `/spend`, `/route`, `/handoffs`, `/session-audit`, `/gear`) are machine-scoped and
have no project to pin — a namespaced copy of them would be a synonym, not a tool.

Before writing each one: if the target exists **as a symlink**, stop and report — it is an
installed command and must not be shadowed. If it exists as a regular file carrying the
`generated by /gear` marker, overwrite it. If it exists as a regular file **without** the marker,
it is hand-written; show a diff and ask.

**Never generate a wrapper that inlines the loop.** The wrapper is ~25 lines that name a config
and delegate. A namespaced command containing its own copy of the 14 steps is the exact
duplication this replaces: it drifts from `/iterate` the first time either is edited, and the
divergence is invisible until a fix lands in one and not the other.

**Board.** Only if the workstation is installed — `herdr plugin list` shows `walter`, or
`~/.config/walter/` exists. Otherwise skip it and say `Board: workstation not installed`.
The board is one `[[space]]` per project, in the format `workstation/templates/spaces.example.toml`
documents; the dashboard's project list, Jira column and Start buttons all read from it, so it is
the same facts as the configs, in the shape Herdr needs:

| Key | From |
|---|---|
| `label` | the namespace, or the product name for a single-project machine; on a multi-repo project, `<label>-<role>` per repo (below) |
| `dirs` | the space's one repo, written against `[vars] root` (the common parent of the repos) |
| `jira` | `{ project = "<PREFIX>", prompt = "/<ns>-next {key}" }` — `/next {key}` with no namespace; omit when the project has no ticket prefix |
| `presets` | `["/<ns>-next", "/<ns>-queue"]` — the bare names with no namespace; omit with no `jira` |
| `[[space.tab]]` | one tab named after the label, one pane: `{ cwd = <the space's repo>, agent = "<label>1" }` |

**A multi-repo project gets one space per repo**, each with the same `jira` and `presets`
(`acme-be` and `acme-fe`). A session's MCP servers are fixed by the directory it
starts in, and local-scope servers belong to one repo, so the repo is chosen per session: the
dashboard lists each ticket once with a **Start in** button per space. `<role>` is `be`/`fe`
when the repos split that way (from `stack:`), else the repo's short name. Backend first.

Projects marked **Not geared** may still want a space (a notes repo, a trunk-based tool) — list
them as candidates without `jira`/`presets` and ask. If the file exists, **diff against it**:
add missing spaces at the end and update `dirs`/`jira`/`presets` on matching labels, but never
reorder (space order is keyboard order — prefix+shift+N jumps by position), never drop a space
you did not discover, and keep hand-written comments. The dashboard re-reads it on change; Herdr
only seeds from it on the next server start or `herdr-spaces.py --space <label>`.

Finish with this report:

```
## Geared — <n> projects, <m> repos

### acme (namespace: acme)
| Repo | Stack | Verify | Ticket | Review bot | Worktree |
|---|---|---|---|---|---|
| acme/web | Node/pnpm, TypeScript, React | lint, test, type-check | ACME | claude[bot] (auto) | yes — 1.4G node_modules |
| acme/api | JVM/Gradle, Kotlin, Spring Boot | ./gradlew check | ACME | none — local reviewer | branch freely |

Config:   ~/IdeaProjects/acme-web/.claude/iterate.config.md
Commands: /acme-iterate, /acme-next, /acme-plan, /acme-queue

### northwind (namespace: northwind)
| Repo | Stack | Verify | Ticket | Review bot | Worktree |
|---|---|---|---|---|---|
| northwind/app | Go, chi | go test ./..., golangci-lint | NW | coderabbitai[bot] (comment) | branch freely |

Config:   ~/src/northwind/.claude/iterate.config.md
Commands: /northwind-iterate, /northwind-next, /northwind-plan, /northwind-queue

Board:    ~/.config/walter/spaces.toml — acme, northwind (2 added, 0 changed)

### Needs your input
- acme/api: two ticket prefixes in recent branches (ACME, PLAT) — which files here?
- tooling/scripts: no build manifest I recognize — stack left blank. What is it?

### Traps found
- acme/web: `src/buildInfo.generated.ts` is git-ignored and only written by `build:*`.
  Fresh checkouts fail `type-check` until `pnpm generate:build-info` runs. Added to the
  worktree setup script's generator list.

### Not geared
- acme/docs: no PR workflow, no tests — nothing for /iterate to drive.
```

If the machine held **one** project, say so and skip the namespace entirely: report
`Commands: /iterate, /next, /plan, /queue (no namespace — single project)`. Generating wrappers there
adds keystrokes and a second file to keep current, and buys nothing.

## Notes

- **This does not install credentials.** MCP servers, tokens, and `~/.config` env files
  (including the dashboard's `~/.config/walter/jira.env`) are machine-specific and stay
  out of scope. Nor does it install the workstation — that is `workstation/install.sh`, run first. See `docs/project-scoped-mcp.md` for the pattern to
  follow when you add a server that acts on a product's behalf.
- **Jira + GitHub are assumed.** They are the two integrations the loop is built on: the parallel
  claim in `/next` *is* an atomic Jira status transition, and `/iterate` drives a PR. Neither is
  swappable without rewriting those commands.
- **Re-running is safe** — it re-inspects and diffs. Do it after a stack migration, a CI rewrite,
  or when a review bot is added or removed. A stack migration is the case that most needs it:
  `stack:` is a snapshot, and a repo that moved from Maven to Gradle or JS to TS keeps briefing
  the reviewer with the old lens until re-geared.
- **The namespace is a pointer, not a fork.** Everything a namespaced command does lives in
  `/iterate`, `/next`, `/plan` and the config it names. Fix loop behaviour once in the shared
  command and every project gets it; there is deliberately nowhere in a wrapper to put a
  project-specific step. If a project truly needs one, that is a config field or a new command
  of its own — not a divergent copy of the loop.
- **Retiring an existing fork.** A checkout may still hold a project-specific *fork* of
  `/iterate` — the same 14 steps with values inlined, predating the config. Every fix upstream has
  to be re-applied by hand in each one and the drift is invisible until it misbehaves. Retire it
  by moving its inlined values into `iterate.config.md` and re-running `/gear`; the generated
  wrapper is ~25 lines that name a config and delegate, so there is only ever one copy of the loop.
