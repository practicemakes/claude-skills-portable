---
# Per-project configuration for /iterate, /next, /plan, and /queue.
# Install to: <project-root>/.claude/iterate.config.md
# Every field below is read by name. Delete what doesn't apply; don't rename keys.

# --- Identity -----------------------------------------------------------------
project_name: Acme            # human name, used in report headers
ticket_prefix: ACME           # Jira project key, no trailing dash

# Command prefix for this project: /acme-iterate, /acme-next, /acme-plan.
# OPTIONAL, and only worth setting on a machine with more than one project. The
# generated wrappers pin this config file by absolute path, so the namespaced
# commands work from any cwd — that, not the nicer name, is the reason they exist.
# Lowercase, no spaces, unique per project on this machine. Omit it on a
# single-project machine: bare /iterate resolves the config from cwd and is enough.
# /gear writes the wrappers; see /gear Step 7.
namespace: acme

# --- Repos --------------------------------------------------------------------
# One entry per repo the story can touch. Single-repo projects list one.
# `path` is the primary checkout on this machine; /iterate resolves worktrees from it.
#
# `stack` is per repo, not per project — one project routinely spans a TS frontend
# and a JVM backend, and the reviewer needs to know which it is looking at. Write
# what /gear detected from the build manifest: build system first, then language,
# then the framework that shapes the code. Free text, comma-separated, kept short.
# Read by /iterate Steps 8 and 10 to brief the reviewer; nothing parses it.
# Delete the field for a repo whose stack /gear could not determine — a blank is
# honest, a guess sends the reviewer looking for the wrong idioms.
#
# `contract` turns on the cross-repo contract check (/iterate Steps 6.6 and 10). It only runs
# when one repo declares `produces` and another declares `consumes` AND the story has a PR in
# both — a single-repo project simply omits it. These are match patterns for reading an API
# surface out of a diff, so write what the *code* looks like, not what the API is called:
# the producer's route declarations and the shapes they return, the consumer's call sites and
# the types they import. Omit the key entirely rather than guessing; a half-configured contract
# check reports like a clean one, which is the failure this field exists to prevent.
#
# `jira_components` maps Jira component names onto this repo, exactly. Declare it and /next and
# /queue route a story by lookup; omit it and they infer — component against `slug`, then an area
# tag in the summary, then what the ticket obviously touches. That last rung is a guess, and a
# wrong guess is invisible in the output: /queue prints a confident repo column and /next
# provisions the wrong worktree, or every worktree. List the literal component strings as they
# appear on the board. Matching is case-insensitive and whole-string, not substring, so a repo
# that stories arrive under two names lists both. Omit on a single-repo project — routing has
# nothing to decide there. Declaring it also makes the field mandatory when tickets are filed:
# /refine, /next and the pattern-ticket paths set it on every create, and
# hooks/atlassian-payload-guard.py denies a create in this project that has no component. Only
# list components that exist on the board.
repos:
  - slug: acme/web
    path: ~/IdeaProjects/acme-web
    role: frontend
    jira_components: [Web, Frontend]
    stack: Node/pnpm, TypeScript, React
    contract:
      consumes: [useQuery, useMutation, fetch, axios, "import type"]
    # lander_merge: head-green   # /land merges a green, unflagged QUEUE'd PR unattended
    # draft_until_review: true   # open PRs as drafts; /iterate marks ready after review
    #                             # converges (Step 14). Only with a CI that skips drafts.
    # risk_hold:                  # REQUIRED with head-green: without it /land grants nothing.
    #   label: high-risk          # A repo workflow named `check` sets the label from the repo's
    #   check: Risk tier          # one path list (auth/security, payments, tenant/RLS, DB
    #                             # migrations, .github/workflows and .github/review); /land
    #                             # never merges a labelled PR unattended, and holds until the
    #                             # check passed on the head. Extend the list in the repo, not here.
  - slug: acme/api
    path: ~/IdeaProjects/acme-api
    role: backend
    jira_components: [API, Backend]
    stack: JVM/Gradle, Kotlin, Spring Boot
    contract:
      produces: ["@RequestMapping", "@GetMapping", "@PostMapping", "data class"]

default_branch: main          # trunk. NOT master unless it really is.
merge_strategy: squash        # squash | merge | rebase
# merge_admin: true          # merge with --admin when the ruleset demands a review nobody else
                              # can give (solo code owner). Bypasses required checks too, so
                              # /iterate uses it only on a green head. Omit = never --admin.
# lander_reviews: [alice]    # /land spawns one reviewer session per login here when that teammate's
                              # PR is green and unreviewed. It approves or posts only on words you
                              # type in its pane. Omit = /land never spawns a reviewer.
branch_pattern: "{prefix}-{n}-{slug}"

# Where a merged ticket should STOP. Omit it and /iterate walks to Done/Complete, which is right
# when merging ships. Set it when merging does NOT ship — the value is the holding column for
# merged-but-unreleased work, and the release cut is what drains it. Matched on target status,
# not transition name. Getting this wrong marks every merged story Done while unreleased and
# destroys the only signal that a release is still pending.
# merge_terminal_status: Post-Release Confirmation

# The named status that means "groomed and dispatchable", read by /queue to narrow the
# To Do half of its pool. OPTIONAL. Set it only on a board with a grooming column
# (Triage -> To Do -> Ready): there the To Do *category* still holds ungroomed tickets,
# and handing one to an agent means the agent invents the requirements. Omit it and
# /queue uses statusCategory = "To Do", which is right for a board without that column.
# ready_status: Ready

# The Jira custom field that holds a ticket's size (a select with options S, M, L), read by
# the definition of ready (/next Step 2, cited by /plan, /queue, /orchestrate). OPTIONAL.
# Find the id with executeRead getJiraIssueTypeMetaWithFields. When set, the field wins and the
# description's first-line `Size: X` is only the fallback for a ticket whose field is
# empty; omit it and the first line is the only source. In JQL write it as cf[<number>],
# because `Size` is a reserved word there.
# size_field: customfield_10273

# Sibling sites of a pattern left out of a PR (/iterate Step 5.1, /orchestrate Step 5).
# `file` files them as one pattern ticket in the current epic without asking (deduped, with
# the sites as a checklist) and reports the key afterward. `ask` (the default) asks first.
# Setting `file` is a standing authorization for that one kind of Jira write.
# pattern_tickets: ask

# The shared shell: files every screen runs through (layout, nav, providers, settings
# index). OPTIONAL. Read by /orchestrate Step 1, which runs any ticket that touches one
# of these one at a time, never beside another ticket that touches it. Paths or
# component names, keyed by repo slug.
# shared_shell:
#   acme/frontend: [AppShell, NavDrawer, ThemeProvider, "settings/index"]

# --- Verification -------------------------------------------------------------
# Run before claiming done and after applying fixes. Keyed by repo slug.
# Report actual output; a failure stops the loop, it does not get narrated past.
# `~/.claude/bin/verify-run` runs these, and `gh pr create` is denied until it has passed.
# Each command starts at the repo root, in its own shell.
verify:
  acme/web:
    - pnpm lint
    - pnpm test
  acme/api:
    - ./gradlew build

# --- Post-fix hooks -----------------------------------------------------------
# Run after fixes are applied and BEFORE `verify` (/iterate Step 13.2). For the build that has
# to happen in between — typically a shared package downstream code compiles against. Without
# it, verify passes against a stale artifact. A failing hook stops the round like a failing
# verify. Omit if nothing needs rebuilding.
# post_fix_hooks:
#   - repo: acme/web
#     when: "packages/core/**"
#     run: pnpm --filter @acme/core clean-build

# --- Build-label re-trigger ----------------------------------------------------
# For CI that fires on a LABEL rather than on push (/iterate Step 13.5). Needs its own field
# because it isn't a command: if the label is already present, its build predates the commits
# just pushed, so the loop must remove and re-add it. Adding an already-present label is a
# silent no-op — that's the bug this prevents. Omit unless a label really gates a build.
# label_retrigger:
#   repo: acme/web
#   label: preview-build
#   when: ["packages/mobile/package.json", "packages/mobile/ios/**", "app.config.js"]

# --- Review bot ---------------------------------------------------------------
# Discovered at setup (see /iterate §Setup). This is REQUIRED — the loop's whole
# shape assumes a bot reviews the PR. If discovery found none, say so in the
# config rather than leaving it blank, and the loop falls back to a local
# reviewer subagent.
review_bot:
  login: claude               # bot account login as it appears on PR comments
  trigger: "@claude review"   # comment that requests a review; "" if automatic
  auto_on_open: false         # true if opening/ready_for_review triggers a review
  auto_on_push: false         # true if it reviews every push unprompted
  poll_timeout_min: 10
  # auto_on_open and auto_on_push are independent, and the mixed case
  # (open: true, push: false, trigger set) is common — a workflow keyed on
  # `pull_request: [opened, ready_for_review]` but not `synchronize`. There the
  # first review arrives unasked and every later one must be requested.
  # Getting auto_on_open wrong doesn't break the loop today: Step 8's
  # already-current check catches the first review anyway, because the bot
  # posts in ~30s and no measured run reached Step 8 in under 8 minutes. It
  # removes a latent duplicate-review race, not an observed failure.
  # Fix-and-re-review rounds before the loop stops re-triggering and forces a
  # call on what's left (/iterate Step 13.6). OPTIONAL, default 3. RMM-61 ran
  # review passes 4–16 with no exit rule: each pass found gaps in the previous
  # pass's fixes, and the convergence rule was still being negotiated at the end.
  max_rounds: 3

# --- Domains ------------------------------------------------------------------
# Path prefixes used to group changed files in the report. Order matters —
# first match wins.
domains:
  - path: src/pages/
    label: Pages
  - path: src/components/
    label: Components
  - path: src/api/
    label: API handlers

# --- Severity overrides -------------------------------------------------------
# The base table lives in /iterate. Add rows for what is expensive to get wrong
# *in this codebase* — the categories where a bad merge costs money or data.
severity_overrides:
  - category: Payment Logic
    severity: High
    why: Stripe/billing errors move real money
  - category: Data Safety
    severity: High
    why: bad writes corrupt tenant records

# --- Anti-patterns ------------------------------------------------------------
# Codebase-specific smells the reviewer should cross-reference against.
# This is the field most worth growing over time.
anti_patterns: |
  - Debug console.log left in client code
  - Empty catch blocks
  - Missing null checks on documents that may not exist
  - Secrets, tokens, or PII in URLs or query params

# --- Conventions --------------------------------------------------------------
# Free text. Naming rules, layering rules, "use the existing util" rules.
conventions: |
  - Handlers live in src/api/<resource>/<action>.ts
  - Reuse helpers in src/lib/ before adding new ones

# --- Deploy -------------------------------------------------------------------
# What merging actually achieves, and what it does NOT. Surfaced at close-out so
# nobody thinks a merge shipped the change.
deploy: |
  Merging to main lands on DEV only. Promote main -> release/stage ->
  release/prod with fast-forward merges. See /acme-deploy.

# --- Smoke --------------------------------------------------------------------
# Paths where green `verify` + review is not enough, and a story isn't done until
# someone exercises it on a running environment. OPTIONAL. When a merged PR
# touches a `when` glob, /iterate Step 14 prints `how` and writes a smoke row to
# the epic's finish-line ledger, owned by `who`. On RMM-61, DEV smoke (RMM-292)
# found a bundler crash, a function OOM, and form bugs that CI and an Opus review
# had both passed.
# smoke:
#   - when: "functions/src/payments/**"
#     how: "On DEV: create a subscription with the test bank account; confirm the webhook lands"
#     who: you
---

# Iterate config — {project_name}

This file is read by `/iterate` and `/next`. Keep the frontmatter authoritative;
prose below it is for humans and is not parsed.
