---
name: agent-handoff
description: Snapshot the current coding session into a structured HANDOFF.md (goal and status, completed changes, what is broken right now, exact next steps, and a ready-to-paste resume prompt) so work continues seamlessly in a fresh context window or a different AI editor (Claude Code, Cursor, Windsurf, Copilot, Codex). Use when the user says "handoff", "/handoff", "save my progress", "write a handoff", "I'm switching editors", when the context window is nearly full, or before ending a long session.
license: MIT
compatibility: Works in any agent that can run shell commands and write files. The optional context script needs Node.js 18+ and git; without them the agent gathers the same facts with plain git commands.
metadata:
  author: Connor Doerr
  version: 1.0.1
---

# agent-handoff

Write a `HANDOFF.md` at the repo root that lets a **fresh session with zero memory** — in this tool or another one — continue the work immediately, without re-discovering context or repeating mistakes.

## Inputs

- `--archive` — move the previous `HANDOFF.md` into `.handoff-history/` before writing a new one.
- Any other text from the user — focus notes for this handoff.

## Step 1 — Gather live repo facts

From the project root, run the context script that ships with this skill (it lives in `scripts/` next to this `SKILL.md`):

```bash
node <this-skill-directory>/scripts/gather-context.js            # add --archive if requested
node <this-skill-directory>/scripts/gather-context.js --json     # machine-readable variant
```

If you don't know this skill's directory, use the first of these that exists (`~` is the user's home directory; pass `node` an absolute path):
`~/.claude/plugins/cache/*/agent-handoff/*/scripts/gather-context.js` (highest version), `~/.claude/plugins/marketplaces/agent-handoff/scripts/gather-context.js`, `~/.claude/skills/agent-handoff/scripts/gather-context.js`.

It prints the branch, last 5 commits, `git status --short`, `git diff --stat`, recently modified files, the detected stack and scripts, and any previous handoff. It never crashes; problems appear under **Warnings**.

If Node or the script is unavailable, collect the same facts directly — never stop at this step:
`git branch --show-current`, `git log -5 --oneline`, `git status --short`, `git diff --stat`, and read the project manifest (`package.json`, `pyproject.toml`, `Cargo.toml`, `go.mod`).

## Step 2 — Combine facts with your memory of this session

- **The script is ground truth for files.** Your memory is ground truth for intent, decisions, dead ends and error messages. If they disagree, trust the repo and note the discrepancy.
- If the snapshot shows a previous handoff's next steps, carry over anything still unfinished.
- Copy error messages and failing test names **verbatim** — trimmed, never paraphrased.
- Never invent progress, tests, or errors. If something is unknown, say so.
- **Never include secrets** (API keys, tokens, passwords, `.env` values). Write `<redacted>` instead.

## Step 3 — Write `HANDOFF.md` at the repo root

Overwrite any existing file. Follow this structure exactly, keep it under ~150 lines, and use repo-relative paths:

````markdown
# Handoff: <short title of the work>

> <YYYY-MM-DD HH:MM> · branch `<branch>` @ `<short-sha>` · <N> uncommitted file(s) · written by <agent/tool name>

## 1. Goal & Current Status
<Exactly two sentences. Sentence 1: what we are building or debugging, and why. Sentence 2: exactly where we stopped.>

## 2. Completed Changes
- `path/to/file.ext` — what changed and why (one line per file; group trivial files)

## 3. In-Progress / Broken Right Now
- **Failing:** `<exact test name or command>`
  ```text
  <exact error output, trimmed to the relevant lines>
  ```
- **Half-finished:** <what is partially implemented, with `file:line`>
- **Tried and ruled out:** <approaches that did not work, and why — so they are not retried>

<If nothing is broken, write "Nothing known to be broken." — do not invent problems.>

## 4. Exact Next Steps
1. [ ] <the very next command to run or edit to make — concrete and copy-pasteable>
2. [ ] <next>
3. [ ] <how to verify it is done, e.g. the test command that should pass>

## 5. Resume Prompt
```text
<A self-contained prompt for a brand-new session in any AI editor. It must include:
 - the project and stack in one line
 - the goal and where we stopped
 - the key files to open first
 - what is broken right now, with the exact error
 - important decisions/constraints and what NOT to retry
 - the first next step, phrased as an instruction
 - "Read HANDOFF.md first, then run <verification command> to confirm the current state."
It must not refer to "the previous conversation" or anything only you remember.>
```
````

## Step 4 — Confirm in chat

Reply briefly:
1. `✅ HANDOFF.md written` (plus the archive path if `--archive` was used).
2. The Resume Prompt again in a fenced block, so the user can copy it straight from chat.
3. One line: *Start a fresh session or open another editor, then paste the prompt.*

Do not commit `HANDOFF.md` unless the user asks.

## Resuming from a handoff

When a session starts with a Resume Prompt or the user says "resume from HANDOFF.md": read `HANDOFF.md`, run the verification command it names, confirm the state matches section 3, then start on step 1 of **Exact Next Steps**.
