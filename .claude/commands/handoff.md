---
description: Snapshot this session into HANDOFF.md so you can resume in a fresh context window or another AI editor
argument-hint: "[--archive] [optional focus notes]"
allowed-tools: Bash(node:*), Bash(git status:*), Bash(git log:*), Bash(git diff:*), Bash(git branch:*), Bash(git rev-parse:*), Read, Write, Glob
---

# /handoff — write HANDOFF.md for the next session

You are about to hand this coding session off to a **fresh context window or a different AI tool** that has none of your memory. Write a `HANDOFF.md` that lets it continue immediately, without re-discovering anything or repeating mistakes.

Arguments: `$ARGUMENTS`
- If the arguments contain `--archive`, pass `--archive` to the script (it moves the previous `HANDOFF.md` into `.handoff-history/`).
- Treat any other text in the arguments as the user's focus notes for this handoff.

## Step 1 — Gather live repo facts

Run the context script **from the project root**. Find it with one quick lookup (e.g. Glob or `ls`) and use the first location that exists, where `~` is the user's home directory:

1. `~/.claude/plugins/cache/*/agent-handoff/*/scripts/gather-context.js` — installed as a Claude Code plugin (if several versions match, use the highest)
2. `~/.claude/plugins/marketplaces/agent-handoff/scripts/gather-context.js` — plugin marketplace checkout
3. `~/.claude/skills/agent-handoff/scripts/gather-context.js` — installed as a skill
4. `scripts/gather-context.js` — only if the current repo *is* agent-handoff

Pass the script an **absolute** path — expand `~` yourself, because some shells (e.g. Windows PowerShell) do not:

```bash
node "/absolute/path/to/gather-context.js"            # add --archive if requested
```

If Node or the script is unavailable, collect the same facts directly and keep going — never stop at this step:
`git branch --show-current`, `git log -5 --oneline`, `git status --short`, `git diff --stat`, and read the project manifest (`package.json`, `pyproject.toml`, `Cargo.toml`, `go.mod`).

## Step 2 — Combine facts with your memory of this session

- **The script is ground truth for files.** Your memory is ground truth for intent, decisions, dead ends and error messages. If they disagree (e.g. you remember editing a file but git shows no change), trust the repo and note the discrepancy.
- If the snapshot shows a previous handoff's next steps, carry over anything still unfinished.
- Copy error messages and failing test names **verbatim** — trimmed to the relevant lines, never paraphrased.
- Never invent progress, tests, or errors. If something is unknown, say so.
- **Never include secrets** (API keys, tokens, passwords, `.env` values, private URLs with credentials). Write `<redacted>` instead.

## Step 3 — Write `HANDOFF.md` at the repo root

Use the path the script prints as "Write handoff to". Overwrite any existing file. Follow this structure exactly, keep it under ~150 lines, and use repo-relative paths:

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
3. One line: *Start a fresh session (e.g. `/clear`) or open another editor, then paste the prompt.*

Do not commit `HANDOFF.md` unless the user asks.
