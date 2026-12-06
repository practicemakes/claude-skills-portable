# Where the planning gate lives, and why it isn't plan mode

`/iterate` Step 5 stops and asks for approval before it writes code. That gate is written into the
command, not delegated to the harness's built-in plan mode, and the plan it presents is deliberately
**not** persisted to a document. Both choices get questioned about once a quarter, usually as "am I
missing edges by not using plan mode?" — so this is the argument and the measurements behind it.

The specifics that produced these numbers — ticket keys, class names, per-run tables — are kept in a
separate local-only evidence file that is **deliberately not part of the portable bundle**, so if you
imported this setup it is absent and nothing here depends on it. This file is the portable half: the
measurements are stated as magnitudes and shapes rather than named incidents, which is enough to act
on and enough to argue with. Re-derive your own numbers from your own transcripts; the method is
`/session-audit` plus a subagent sweep, and the observables are listed under "What would change this
verdict."

## Plan mode is the wrong shape for this loop

Plan mode is a **harness-level read-only lock**: it suppresses writes until you approve, across the
whole session. That is exactly right for "explore this codebase and tell me how you'd change it,"
where reading is the entire job until the plan exists.

The story loop is not that shape. Before it has anything worth planning, `/iterate` must:

- transition the ticket and set the assignee — the atomic claim that stops parallel agents colliding
- create a worktree and bootstrap it (dependency links, decrypted secrets, generated files)
- read the acceptance criteria and the code the change touches

Three of those are writes, and the first is a write to a **shared external system** that other agents
race against. Under plan mode you would either fight the lock through the first four steps or defer
the claim until after approval, which is worse: the claim is what makes the plan yours to act on. You
would be spending the lock's whole benefit to duplicate a gate the command already has at Step 5.

So the verdict is not "planning is unnecessary." It is that **the gate belongs at the step that has
something to gate**, and by then the harness-level lock has nothing left to protect.

A corollary worth stating: because the gate is in the command, the user never has to ask for it. The
planning phase is not opt-in, and "I didn't request a plan" is not a way to skip it.

## What the plan phase measurably does well

Sampled across real runs that reached a review report:

- **Verification is not narrated.** Every sampled run executed the configured build/lint/test
  commands and reported real captured output before opening the PR. Zero cases of a check being
  claimed rather than run. This is the failure mode the loop is most often *accused* of, and the
  evidence does not support it.
- **Approved plans were not redirected.** No run produced a "no, do it differently" reversal, a
  revert, or a second plan for the same ticket. The approach chosen at Step 5 held.
- **Discovery sometimes kills the ticket, cheaply.** In one run, reading before planning established
  that most of the scope had already shipped elsewhere — caught before any code was written.

Consistently, approval took exactly **one** user turn. Read alone that looks like rubber-stamping;
combined with the zero-redirect record it is better read as plans being correct about everything they
named. Which turns out to be the precise limitation.

## The one hole worth engineering against: sibling fan-out

Where defects escaped planning and were caught by review instead, they had a single recurring shape:
**a correct pattern applied to one site and not propagated to its siblings.**

Two independent instances, in different codebases and different languages:

- An authorization check added to one request handler and not to the parallel handler exposing the
  same write paths — a real access-control gap.
- A field normalized at its primary write site, while the same object continued to flow unmodified
  into several denormalized copies downstream — reintroducing the exact inconsistency the change
  existed to prevent. One file in the affected set had it right; its siblings did not.

Both were substantive (an auth gap, a data-consistency bug), neither was a nit, and each cost **two
to three extra review cycles** to find and close. Neither was a judgment failure — the approach was
right both times. The plans were simply silent about how far the approach had to reach, which is also
why they read as complete and were approved without pushback.

This is cheap to close at plan time and expensive to close at review time. Enumerating the sites a
pattern already applies to is a search — one turn, or a subagent when it spans more than a couple of
files. A missed sibling is a full review round trip. So Step 5 requires enumerating sibling sites and
naming each one in the plan as in scope or out; "out" is a fine answer, silence is not.

Generalize the trigger, not the examples: any change to a **cross-cutting concern** — an
authorization check, a normalization, a null guard, a new required field, an audit hook — has a site
set, and the plan is incomplete until that set is enumerated.

## The path where the gate never fires, and what runs instead

The loop can be pointed at a story whose PR already exists — a resume, or someone else's branch. It
then attaches to the workspace and enters at the review step, which means **Step 5 never executes**,
and neither do the two things it carries: the acceptance-criteria read and the sibling enumeration
above. In the sampled runs this happened on two of nine, and it is invisible: the loop behaves
normally and produces a normal-looking review.

Re-running the plan gate there is the wrong fix. The code already exists, so asking for approval of a
reconstructed plan gates nothing — the diff is a better description of the change than any plan you
could rebuild from it, and the request reads as ceremony. So the fix splits on a question the loop can
answer cheaply: **did anyone plan this PR here?** A local session-state file, a resumed handoff, or
your own commits from a session still in context all mean yes — nothing to reconstruct. Otherwise it
is an *unplanned attach*, and two checks are added to the brief of the subagent that is already
fetching the diff and the criteria, so they cost an instruction rather than a second fetch:

- **Acceptance-criteria coverage** — each criterion mapped to the files that satisfy it, or marked not
  addressed. Nothing else in the loop asks whether the PR does what the ticket asked; the review step
  cross-references *findings* against standards, which is a different question. A clean review on a
  PR satisfying three of five criteria renders identically to one that is genuinely ready — the same
  failure shape as an empty finding set reading like a clean review, which the loop already guards
  against elsewhere.
- **Sibling enumeration against the diff** rather than against a plan — the same discipline, same
  rationale, applied to code that already exists.

Both are reported and never auto-fixed: an uncovered criterion is often deliberate scope, and a missed
sibling may belong to another ticket. But an uncovered criterion must be raised *before* merge and
explicitly waived or fixed. "Ready to merge" answers *is the code good*; nobody on this path has been
asked *is the story done*. Waiving is a fine answer; not asking is not.

Worth stating plainly: this rests on a mechanical argument — those checks demonstrably do not run on
the attach path — and not on measured defects from it. The runs that skipped the gate were never
classified for preventable findings. If they are, and their profile matches the planned runs, this
should be reconsidered rather than defended.

## Why the plan is rendered for a terminal, and not written to a file

**Rendered for a terminal**, because that is where it is read. Left unspecified, plans came out as a
single dense turn of roughly 3,400 characters — fine at 24–41 lines — but reached for wide markdown
tables whose rows ran 300–490 characters. At normal terminal width every such row wraps to three or
five lines and loses the column alignment that motivated the table, so a six-row table consumes the
screen and communicates less than a plain list. Hence: one path per line, description indented under
it, and no `File | Change` table. The report step had a rendering template from the start; the plan
step needed one for the same reason.

**Not written to a file**, because the evidence for a plan document is absent and the cost is not.
Across every sampled run there was no context compaction during planning, no user re-asking what the
plan was, and no case of a plan being re-derived after loss. A plan document would therefore solve an
unobserved problem while adding a write and a read of the same content, and would become a third
place — after the ticket and the PR description — asserting what the change does. Two of those three
go stale, and the diff supersedes all of them the moment it lands.

What *is* worth persisting is narrower and different in kind: **the decisions**, not the plan. When
the approval gate resolves a real fork in the road, the losing option and the reason it lost exist
nowhere else once the session ends — the ticket predates the decision, and the loop deletes its own
session state at close-out. Those go into the PR description as a short `## Decisions` section: one
line per call, what was picked, what was rejected. That lands them where reviewers already look,
creates no new artifact, and is omitted entirely when nothing was contested.

The same asymmetry governs the epic map in `/plan`, for a different reason: there, status churns
constantly, so a persisted map would go stale against the very field it reports. Here the plan is
superseded rather than stale. Different mechanism, same conclusion — persist the durable
*decisions*, not the reconstructible *description*.

## How the gate asks

Two approval mechanics showed up in roughly equal proportion, and they are not equivalent. Half the
runs closed the plan with numbered questions in prose, answerable only in free text. The other half
paired the plan with a structured question carrying pre-populated options — and that half is where
the user actually overrode a recommendation rather than replying "go ahead."

Structured options give the reader something to push against; prose questions make disagreement the
more effortful reply, which quietly biases toward assent. Since nothing in the command specified
either, which one you got was chance. It is now specified: at most three questions, each a genuine
fork in the road, recommended option first. Anything that would be built the same way regardless of
the answer is not a question — decide it, state it in one line, and move on.

## What would change this verdict

Held deliberately falsifiable:

- **Plan mode becomes right** if the loop's pre-plan writes disappear — a tracker with an advisory
  claim, or workspace setup that moves after approval. Then the read-only lock costs nothing.
- **A plan document becomes right** the first time a plan is genuinely lost — a compaction mid-plan,
  or a plan re-derived from scratch in a later session. That is a measurement, not a preference, and
  the sampled runs do not show it yet.
- **The sibling-enumeration rule is working** if cross-cutting defects start being caught at Step 5
  instead of by review. The observable is review cycles to clean on tickets that change a
  cross-cutting concern: the two instances above took two and three. If that stays at two or more,
  enumeration is being performed as a formality rather than as a search.
