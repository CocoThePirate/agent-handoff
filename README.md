# agent-handoff

**Type `/handoff`. Get a `HANDOFF.md`. Resume anywhere.**

[![test](https://github.com/CocoThePirate/agent-handoff/actions/workflows/test.yml/badge.svg)](https://github.com/CocoThePirate/agent-handoff/actions/workflows/test.yml)
![License: MIT](https://img.shields.io/badge/license-MIT-blue.svg)
![Dependencies: 0](https://img.shields.io/badge/dependencies-0-brightgreen.svg)
![Node 18+](https://img.shields.io/badge/node-%3E%3D18-339933.svg)

`agent-handoff` snapshots your current AI coding session into a structured `HANDOFF.md` — what you were building, what changed, what's broken *right now*, the exact next step, and a ready-to-paste resume prompt — so you can jump to a fresh context window, or from Claude Code to Cursor, Windsurf, Copilot, or Codex, without losing momentum.

It ships as a native **Claude Code slash command / plugin** *and* an open **`SKILL.md`**, backed by a zero-dependency Node script that grounds the handoff in real repo state instead of the model's memory alone.

---

## Why I built this

Long agent sessions die in one of two ways: the context window fills up, or you want to switch tools. Either way, the next session starts cold. It re-reads the codebase, re-asks what you were doing, and — worst of all — re-tries the approach you already ruled out an hour ago.

`/compact` helps within one tool, but its summary is invisible, lossy, and stuck in that tool. I wanted something that is:

- **Durable** — a real file in the repo you can read, edit, and diff.
- **Portable** — plain Markdown plus a self-contained prompt that works in *any* AI editor.
- **Grounded** — branch, commits, uncommitted changes, and recently touched files come from `git` and the filesystem, not from what the model *thinks* it changed.
- **Honest about failure** — the exact failing test and error message, plus what *not* to retry, are first-class sections.

## What you get

`/handoff` writes `HANDOFF.md` at the repo root with five sections:

| # | Section | Purpose |
|---|---|---|
| 1 | **Goal & Current Status** | Two sentences: what we're building and exactly where we stopped |
| 2 | **Completed Changes** | Each modified file and what changed |
| 3 | **In-Progress / Broken Right Now** | Exact failing test, verbatim error, half-finished logic, dead ends |
| 4 | **Exact Next Steps** | Numbered checklist starting with the very next command or edit |
| 5 | **Resume Prompt** | A self-contained prompt to paste into a brand-new session, in any tool |

### Example

<details open>
<summary><code>HANDOFF.md</code> (abridged — <a href="examples/HANDOFF.example.md">full example</a>)</summary>

````markdown
# Handoff: Per-user rate limiting for the public API

> 2026-12-10 16:42 · branch `feat/rate-limit` @ `a41c9e2` · 3 uncommitted file(s) · written by Claude Code

## 1. Goal & Current Status
We're adding per-API-key rate limiting (100 req/min, Redis-backed sliding window) to the Express API
so one noisy client can't starve the rest. The middleware works and is wired into `/v1/*`, but the
integration test for the `Retry-After` header still fails because it's sent in milliseconds, not seconds.

## 2. Completed Changes
- `src/middleware/rateLimit.ts` — new sliding-window limiter using `MULTI` + `ZREMRANGEBYSCORE`
- `src/app.ts` — mounted `rateLimit()` after `authenticate()` on the `/v1` router

## 3. In-Progress / Broken Right Now
- **Failing:** `npm test -- test/integration/rateLimit.test.ts -t "sets Retry-After"`
  ```text
  Expected: "37"
  Received: "37412"
  ```
- **Tried and ruled out:** `express-rate-limit` — its fixed window allows 2× bursts. Don't reintroduce it.

## 4. Exact Next Steps
1. [ ] In `src/middleware/rateLimit.ts:51`, change the header to `String(Math.ceil(retryAfterMs / 1000))`
2. [ ] Run `npm test -- test/integration/rateLimit.test.ts` — all 9 tests should pass

## 5. Resume Prompt
```text
I'm working on a TypeScript Express API (Node 20, Redis, Vitest). On branch feat/rate-limit ...
Read HANDOFF.md first, then run `npm test -- test/integration/rateLimit.test.ts` to confirm the current state.
```
````

</details>

---

## Install

### Claude Code — plugin (recommended)

Inside Claude Code:

```text
/plugin marketplace add CocoThePirate/agent-handoff
/plugin install agent-handoff@agent-handoff
```

That's it — `/handoff` is now available in every project.

### Claude Code — one-line manual install

Installs the skill and the `/handoff` command for your user account:

```bash
git clone https://github.com/CocoThePirate/agent-handoff ~/.claude/skills/agent-handoff && mkdir -p ~/.claude/commands && cp ~/.claude/skills/agent-handoff/.claude/commands/handoff.md ~/.claude/commands/
```

<details>
<summary>PowerShell (Windows)</summary>

```powershell
git clone https://github.com/CocoThePirate/agent-handoff "$HOME\.claude\skills\agent-handoff"; New-Item -ItemType Directory -Force "$HOME\.claude\commands" | Out-Null; Copy-Item "$HOME\.claude\skills\agent-handoff\.claude\commands\handoff.md" "$HOME\.claude\commands\"
```

</details>

### Other AI editors (Cursor, Windsurf, Copilot, Codex, …)

The root [`SKILL.md`](SKILL.md) follows the open **Agent Skills** format (`name` + `description` YAML frontmatter, instructions in Markdown, bundled `scripts/`), so the same repo can be imported anywhere that format is supported, including skill marketplaces such as Agensi.

1. Clone the repo once — the instructions look for the script at `~/.claude/skills/agent-handoff/scripts/`, so that path works for every tool:
   ```bash
   git clone https://github.com/CocoThePirate/agent-handoff ~/.claude/skills/agent-handoff
   ```
2. Point your editor at it:

| Tool | How to add it |
|---|---|
| **Codex / Copilot / other Agent Skills tools** | Put (or symlink) the cloned folder in the tool's skills directory |
| **Cursor** | Copy `.claude/commands/handoff.md` into your project's `.cursor/commands/` to get `/handoff` |
| **Windsurf** | Copy `.claude/commands/handoff.md` into `.windsurf/workflows/` to get `/handoff` |
| **Anything else** | Ask the agent: *"Follow the instructions in ~/.claude/skills/agent-handoff/SKILL.md"* |

> Skill and command folder locations change between editor versions — check your editor's docs if a path above doesn't work.

---

## Usage

```text
/handoff                          # write HANDOFF.md from the current session
/handoff --archive                # first move the old HANDOFF.md to .handoff-history/
/handoff focus on the auth bug    # extra text becomes focus notes for the handoff
```

The agent will:

1. Run `node scripts/gather-context.js` to collect live repo facts.
2. Combine them with its memory of the conversation (intent, decisions, dead ends, exact errors).
3. Write `HANDOFF.md`, then echo the **Resume Prompt** in chat so you can copy it immediately.

### Resuming a session

1. Start fresh: `/clear` in Claude Code, a new chat in Cursor/Windsurf/Copilot, or a different tool entirely.
2. Paste the **Resume Prompt** from section 5 — it is fully self-contained.
3. Or simply say: *"Resume from HANDOFF.md."* The skill tells the agent to read it, run the verification command, and start on next step #1.

### Archiving

`/handoff --archive` moves the previous file to `.handoff-history/HANDOFF-<timestamp>.md` before writing a new one, so you keep a trail across a multi-day task. `.handoff-history/` is git-ignored by default. Unfinished next steps from the previous handoff are surfaced to the agent so they carry over.

---

## The context script

`scripts/gather-context.js` is a standalone, zero-dependency Node 18+ CLI. You can run it on its own:

```bash
node scripts/gather-context.js             # markdown summary (default)
node scripts/gather-context.js --json      # structured JSON
node scripts/gather-context.js --archive   # archive HANDOFF.md, then summarize
node scripts/gather-context.js --cwd ../other-repo --max-files 20
```

It reports:

- **Git** — branch (handles detached HEAD and repos with no commits), HEAD, last 5 commits, `git status --short`, `git diff --stat` and `git diff --cached --stat`
- **Recently modified files** — newest first; respects `.gitignore` inside repos and skips `node_modules`, `.git`, build output, caches, and lockfiles everywhere
- **Project stack** — name, version, scripts, package manager / tooling, and notable frameworks from `package.json`, `pyproject.toml`, `requirements.txt`, `Cargo.toml`, `go.mod`
- **Handoff history** — the existing `HANDOFF.md`'s title, goal, and unfinished next steps, plus `.handoff-history/`

**It never crashes.** Not a git repo, git not installed, an empty folder, a malformed `package.json` — each becomes an entry under `warnings` and the rest of the report still prints.

<details>
<summary>Sample output</summary>

```markdown
# agent-handoff context snapshot

- Generated: 2026-12-10T22:30:56.773Z
- Root: `/home/me/code/agent-handoff`
- Write handoff to: `/home/me/code/agent-handoff/HANDOFF.md`

## Git
- Branch: `main` @ `75a9ba6`
- Working tree: 2 changed path(s)

### Last 5 commits
- `75a9ba6` feat: gather-context script and /handoff command _(2 minutes ago)_

### Uncommitted changes (`git status --short`)
 M scripts/gather-context.js
?? notes.txt

### Unstaged diff (`git diff --stat`)
 scripts/gather-context.js | 1 +
 1 file changed, 1 insertion(+)

## Recently modified files
- `notes.txt` — 1m ago
- `scripts/gather-context.js` — 1m ago

## Project stack
- **node** (`package.json`) — agent-handoff@1.0.0 — npm
  - Scripts:
    - `test`: `node --test test/gather-context.test.js`

## Existing handoff
- No existing HANDOFF.md.
```

</details>

---

## Repo layout

```text
agent-handoff/
├── .claude/commands/handoff.md   # the /handoff slash command (Claude Code)
├── .claude-plugin/
│   ├── plugin.json               # Claude Code plugin manifest
│   └── marketplace.json          # lets `/plugin marketplace add` install it
├── SKILL.md                      # open Agent Skills entry point (any editor)
├── scripts/gather-context.js     # zero-dependency context collector
├── test/gather-context.test.js   # node:test suite (41 tests)
├── examples/HANDOFF.example.md   # a complete generated handoff
└── .github/workflows/test.yml    # CI: Node 18–24 on Linux, macOS, Windows
```

## Development

```bash
npm test
```

No install step — there are no dependencies. The suite builds throwaway workspaces in your temp dir and covers: a non-git folder, an empty folder, a repo with no commits, a clean repo, a dirty working tree (staged, unstaged, untracked, ignored), detached HEAD, running from a subdirectory, `--archive` (including timestamp collisions), every supported manifest, a malformed `package.json`, git missing from `PATH`, and CLI argument handling. It also checks that `SKILL.md`, the command, and the plugin manifests stay in sync.

## FAQ

**Should I commit `HANDOFF.md`?**
Your call. Committing it on a feature branch is a nice way to hand work to a teammate. If you'd rather not, add `HANDOFF.md` to your `.gitignore`.

**Does it send my code anywhere?**
No. The script only reads local files and runs read-only git commands. The agent writing the handoff is whatever agent you're already using.

**Will secrets end up in the handoff?**
The instructions tell the agent to redact keys, tokens, passwords and `.env` values, and the script never reads file contents beyond project manifests and the previous `HANDOFF.md`. Still review the file before sharing it.

## License

[MIT](LICENSE) © 2026 Connor Doerr
