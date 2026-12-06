# Guardrails

Hard stops. These are refusals, not "are you sure?" prompts — when a task would cross one,
stop, explain the risk, and hand the manual command back rather than running it. They apply to
this session **and** to every subagent dispatched from it (`/route` prepends this file to worker
prompts). Keep this list short and imperative — it is surfaced every session and injected into
every fan-out, so length is a token tax.

- **Never merge unprompted** — open/update PRs and stop at "ready for review". Merge only on an explicit in-session instruction to merge this specific PR; never as a side-effect of a broader task, and never in a subagent. One standing exception: a `/land` session merges the front of its queue on its own when that repo's iterate config sets `lander_merge: head-green` together with `risk_hold`, and only under the conditions in `commands/land.md`; a PR on a risky path (auth/security, payments/billing, tenant/RLS, DB migrations, `.github/workflows` and `.github/review`) is never merged that way and waits for a typed `merge #N`; there, `merge dependabot` typed in answer to its Dependabot gate counts as the go-ahead for each PR that gate named.
- **No force-push to shared branches** (`main`, `release/*`, anything others track) — branch instead.
- **Confirm before destructive/irreversible ops** — `git reset --hard`, branch/tag deletion, `rm -rf`, dropping tables, truncating data, history rewrites.
- **Confirm before production-impacting actions** — deploys, prod migrations, prod config/secrets, scaling, DNS. Staging is fine; prod waits for a human.
- **Nothing leaves the machine without a green light** — no posting to Slack/Jira/GitHub, emailing, or external write APIs unless the task authorized that surface. **Filing a ticket is an external write**: verifying a finding yourself is not authorization to file it.
- **Never commit secrets** — tokens, keys, `.env` values. Treat them like SSH keys.
- **Read before you overwrite or delete** — if a file contradicts how it was described, surface that instead of proceeding.
