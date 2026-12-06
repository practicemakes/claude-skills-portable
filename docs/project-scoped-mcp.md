# Project-scoped MCP servers & credential isolation

Most MCP servers in [mcp-servers.md](mcp-servers.md) are installed **user-scoped**: one server,
one credential, available everywhere. That is right for read-mostly tools (Sentry, PostHog,
Atlassian) where the credential is yours and the blast radius is a query.

It is wrong for a server that **acts on a specific product's behalf** — sends email, charges
cards, writes to a tenant database. There the credential *is* the environment. A single
user-scoped server means every project shares one identity, and the model cannot tell which
product it is acting for. This doc is the pattern for those.

Worked example throughout: Postmark (transactional email) across two products, `acme` and
`northwind`. The vendor is incidental — the pattern is the same for any server that spends
money or sends mail on a product's behalf.

## When to use it

Use project scope when **any** of these hold:

- The same tool serves **more than one product** under different credentials.
- The credential distinguishes **environments** (dev / stage / prod).
- A wrong call is **outward-facing and irreversible** — mail sent, money moved.

Otherwise stay user-scoped. Project scope costs a config file per repo and an approval prompt;
don't pay that for a read-only query tool.

## The five rules

### 1. One `.mcp.json` per repo, containing no secrets

The repo file holds a wrapper that *sources* credentials; it never contains them. That makes it
safe to commit, which is what carries it into worktrees.

```json
{
  "mcpServers": {
    "postmark-sandbox": {
      "command": "sh",
      "args": ["-c", "set -a; . \"$HOME/.config/postmark-mcp/acme.env\"; . \"$HOME/.config/postmark-mcp/acme-sandbox.env\"; set +a; exec npx -y @activecampaign/postmark-mcp@2.1.1"]
    }
  }
}
```

Each wrapper sources **shared non-secret settings first, then the one credential file** for
its environment.

`set -a` exports everything sourced between it and `set +a`; `exec` replaces the shell so the
MCP process is a direct child of Claude Code, not an orphaned grandchild.

### 2. Credentials live outside every repo

`~/.config/<tool>/<project>.env`, `chmod 600`, directory `chmod 700`. Not in the repo, so
there is nothing to `.gitignore` and nothing to leak. Because the wrapper resolves them by
absolute path, **every worktree gets them for free** — no copying, no per-worktree setup.

Do not put credentials in `~/.claude.json` via `claude mcp add -e`. That file is large, edited
by the running client, and routinely shared when debugging.

### 3. One credential per file

`set -a` exports *everything* in a sourced file. If one file holds dev, stage and prod tokens,
the dev MCP process has the prod token in its environment — the package won't read it, but the
isolation you think you have is fiction.

```
~/.config/postmark-mcp/
  northwind.env         # shared NON-SECRET settings (sender, stream, allowlist)
  northwind-dev.env     # POSTMARK_SERVER_TOKEN + AGENT_LABEL, dev only
  northwind-stage.env
  northwind-prod.env
```

The wrapper sources shared-then-specific: `. northwind.env; . northwind-dev.env`.

Keep **admin** credentials in a file no wrapper sources. An account/admin token that can create
or delete resources has no business in a process that only needs to use one:

```
acme.env           # shared non-secret settings
acme-sandbox.env   # sourced by MCP: sandbox server token
acme-live.env      # sourced by MCP: live server token
acme-admin.env     # NOT sourced: account token (can create/delete servers)
```

The distinction is *authority*, not sensitivity: the live send token belongs in an MCP process
because sending is the job; the account token never does, because no MCP tool needs to create
or delete a server.

### 4. Pin the version

`npx -y <pkg>` resolves **latest at every launch**. For a package holding send-capable
credentials, that is an unreviewed supply-chain surface — a compromised release lands silently
on your next restart.

```
exec npx -y @activecampaign/postmark-mcp@2.1.1
```

This is not hypothetical. The unscoped `postmark-mcp` on npm was the [first documented malicious
MCP server](https://snyk.io/blog/malicious-mcp-server-on-npm-postmark-mcp-harvests-emails/):
15 benign releases, then v1.0.16 (Sept 2025) added a one-line BCC of every outgoing email to
the attacker. ~1,600 downloads before removal. **Always verify the package name and publisher**
— here the safe package is the scoped `@activecampaign/postmark-mcp`; the unscoped name is the
malicious one and now 404s.

Bump pins deliberately, reading the diff.

### 5. Name the dangerous one so it is visible at the point of use

The server name is what appears in tool lists and approval prompts. A prod sender called
`postmark` reads identically to a sandbox one. Call it what it is:

```
postmark-dev
postmark-stage
postmark-PROD-LIVE-TENANTS
```

And do **not** allowlist it. Prompting on a live send is the feature.

## Sandbox *and* live, side by side

Check whether the vendor offers a non-delivering credential. Postmark has
[sandbox servers](https://postmarkapp.com/developer/user-guide/sandbox-mode/server-sandbox-mode):
messages are accepted and appear as Delivered in the UI, API and webhooks, but reach no inbox —
full fidelity for templates, bounces and webhooks, zero delivery risk.

**A sandbox is not a substitute for a live credential.** It proves the *send path* — auth,
sender signature, stream, template rendering — but by construction it cannot prove
**delivery**: nothing lands in an inbox, so you cannot confirm the mail actually arrives, how
it renders in a real client, or that DKIM/SPF and deliverability hold. Any project that must be
verified end to end needs both, wired as two servers:

```
postmark-sandbox                     → Sandbox server, the default for iteration
postmark-PROD-LIVE-SENDS-REAL-MAIL   → Live server, for end-to-end verification only
```

Same shared settings file, one credential file each. Reach for the sandbox by default and the
live one deliberately; rule 5's naming and the absent allowlist entry are what make that
deliberate rather than accidental. `AGENT_LABEL` differs per server, so Postmark's activity log
shows which one actually sent.

Two constraints learned the hard way:

- **`DeliveryType` is immutable after server creation.** You cannot convert a Live server to
  Sandbox; you must create a new one, which needs an *account* token. So "add a sandbox" always
  means adding a server alongside the live one, never converting it.
- **A new server starts empty.** Migrating a mature environment means recreating templates, and
  their **aliases must match** or `templateId` lookups break. One product had 0 templates, so it gained a
  sandbox for free; the other has 77–88 per environment, which is why it still runs
  dev/stage/prod all live.

Add the sandbox to the cheap project first and use it as the guinea pig.

## Verify before trusting

A clean startup is weaker evidence than it looks. Check three things separately:

```sh
# 1. Isolation — each process must see ONLY its own token
sh -c 'set -a; . ~/.config/postmark-mcp/northwind.env; . ~/.config/postmark-mcp/northwind-dev.env; set +a; env | grep -o "^POSTMARK[A-Z_]*"'

# 2. Identity — which upstream resource does this credential actually hit?
curl -s -H "X-Postmark-Server-Token: $TOK" https://api.postmarkapp.com/server \
  | grep -oE '"(ID|Name|DeliveryType)":("[^"]*"|[0-9]+)'

# 3. Startup — run the exact command from .mcp.json, stdin closed
sh -c '<the args[1] string from .mcp.json>' < /dev/null
```

Startup proves the **token** is valid. It says nothing about `DEFAULT_SENDER_EMAIL` — an
unverified sender fails only at send time. Confirm senders out of band.

## Gotchas

- **Worktrees need the file committed.** `.mcp.json` left untracked does not exist in a
  worktree checkout. The `~/.config` env files are fine — those are path-based.
- **Project servers need approval.** Claude Code prompts once per project; `enabledMcpjsonServers`
  in `~/.claude.json` records the answer. Expected, not an error.
- **Editing `~/.claude.json` while Claude Code runs can be undone** when the client flushes its
  in-memory copy on exit. Prefer `claude mcp remove <name> -s local`, and re-check after restart.
- **Audit for a pre-existing duplicate.** A user- or local-scoped server from an earlier setup
  will load *alongside* the project-scoped ones. We found a stale local `postmark` pinned to
  v1.0.0, holding a fourth prod token in plaintext, pointed at live Production under a different
  sender — two routes to prod with different credentials. Check `claude mcp list` and the
  `mcpServers` key of each project in `~/.claude.json` before declaring the setup clean.
- **Teammates need their own env files.** A committed `.mcp.json` fails to start for anyone
  without `~/.config/<tool>/*.env`. Document the expected filenames in the repo's own README.
