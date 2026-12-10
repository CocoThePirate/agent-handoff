#!/usr/bin/env node
/**
 * agent-handoff — gather-context.js
 *
 * Zero-dependency snapshot of the current workspace, used by the /handoff
 * command (and the agent-handoff SKILL.md) to ground HANDOFF.md in facts.
 *
 * Collects:
 *   - git branch, HEAD, last commits, `git status --short`, `git diff --stat`
 *   - recently modified files (respects .gitignore inside git repos)
 *   - project stack + scripts (package.json, pyproject.toml, requirements.txt,
 *     Cargo.toml, go.mod)
 *   - existing HANDOFF.md + .handoff-history/ (optionally archiving it)
 *
 * Design rule: this script must never crash. Every probe is isolated; failures
 * become entries in `warnings` and the script still prints a usable report.
 *
 * Usage: node gather-context.js [--archive] [--json] [--cwd <dir>] [--max-files <n>]
 * Requires Node.js 18+.
 */
'use strict';

const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');

const VERSION = '1.0.0';
const HANDOFF_FILE = 'HANDOFF.md';
const HISTORY_DIR = '.handoff-history';
const DEFAULT_MAX_FILES = 10;
const MAX_COMMITS = 5;
const MAX_STATUS_LINES = 50;
const MAX_WALK_FILES = 20000;
const MAX_WALK_DEPTH = 8;

const IGNORED_DIRS = new Set([
  '.git', 'node_modules', HISTORY_DIR, '.hg', '.svn',
  'dist', 'build', 'out', 'target', 'coverage', '.nyc_output',
  '.next', '.nuxt', '.svelte-kit', '.turbo', '.vercel', '.cache', '.parcel-cache',
  '__pycache__', '.pytest_cache', '.mypy_cache', '.ruff_cache', '.tox',
  'venv', '.venv', 'env', '.env', 'vendor', '.gradle', '.idea', '.terraform',
]);
const IGNORED_FILES = new Set(['.DS_Store', 'Thumbs.db']);
const IGNORED_FILE_PATTERNS = [/\.pyc$/i, /\.log$/i, /\.lock$/i, /-lock\.(json|yaml)$/i, /\.min\.(js|css)$/i];

const FRAMEWORK_HINTS = {
  node: [
    'next', 'react', 'vue', 'nuxt', 'svelte', '@sveltejs/kit', 'astro', '@remix-run/react',
    '@angular/core', 'solid-js', 'express', 'fastify', 'koa', 'hono', '@nestjs/core',
    'electron', 'vite', 'webpack', 'typescript', 'jest', 'vitest', 'mocha', 'playwright',
    '@playwright/test', 'cypress', 'prisma', 'drizzle-orm', 'tailwindcss',
  ],
  python: [
    'django', 'flask', 'fastapi', 'starlette', 'pydantic', 'sqlalchemy', 'pytest',
    'numpy', 'pandas', 'torch', 'tensorflow', 'langchain', 'anthropic', 'openai', 'streamlit',
  ],
  rust: ['tokio', 'axum', 'actix-web', 'serde', 'clap', 'bevy', 'tauri'],
  go: ['gin-gonic/gin', 'labstack/echo', 'gofiber/fiber', 'spf13/cobra', 'gorm.io/gorm'],
};

// ---------------------------------------------------------------------------
// Small helpers
// ---------------------------------------------------------------------------

function safe(fn, fallback, warnings, label) {
  try {
    return fn();
  } catch (err) {
    if (warnings && label) warnings.push(`${label}: ${oneLine(err && err.message ? err.message : String(err))}`);
    return fallback;
  }
}

function oneLine(s) {
  return String(s).split(/\r?\n/).filter(Boolean)[0] || '';
}

function readText(file) {
  return fs.readFileSync(file, 'utf8').replace(/^﻿/, '');
}

function exists(file) {
  try {
    fs.accessSync(file);
    return true;
  } catch {
    return false;
  }
}

function toPosix(p) {
  return p.split(path.sep).join('/');
}

function relativeTime(date, now = Date.now()) {
  const secs = Math.max(0, Math.round((now - date.getTime()) / 1000));
  if (secs < 60) return `${secs}s ago`;
  const mins = Math.round(secs / 60);
  if (mins < 60) return `${mins}m ago`;
  const hours = Math.round(mins / 60);
  if (hours < 48) return `${hours}h ago`;
  return `${Math.round(hours / 24)}d ago`;
}

function fileTimestamp(date) {
  // 2026-12-10T14-32-05 (filesystem-safe on every OS)
  return date.toISOString().replace(/\.\d{3}Z$/, '').replace(/:/g, '-');
}

// ---------------------------------------------------------------------------
// Git
// ---------------------------------------------------------------------------

/** Run git with fixed, non-interactive config. Throws on non-zero exit. */
function git(args, cwd) {
  return execFileSync(
    'git',
    ['-c', 'core.quotepath=false', '-c', 'color.ui=never', '--no-pager', ...args],
    {
      cwd,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
      windowsHide: true,
      maxBuffer: 32 * 1024 * 1024,
      env: { ...process.env, GIT_TERMINAL_PROMPT: '0', GIT_OPTIONAL_LOCKS: '0' },
    },
  ).replace(/\s+$/, '');
}

function tryGit(args, cwd) {
  try {
    return git(args, cwd);
  } catch {
    return null;
  }
}

function gatherGit(cwd, warnings) {
  const info = {
    available: false,
    isRepo: false,
    root: null,
    branch: null,
    detached: false,
    head: null,
    hasCommits: false,
    commits: [],
    status: [],
    statusTruncated: 0,
    clean: null,
    diffStat: '',
    stagedDiffStat: '',
  };

  // Is git installed at all?
  try {
    git(['--version'], cwd);
    info.available = true;
  } catch (err) {
    warnings.push(err && err.code === 'ENOENT' ? 'git is not installed or not on PATH' : `git unavailable: ${oneLine(err.message)}`);
    return info;
  }

  const inside = tryGit(['rev-parse', '--is-inside-work-tree'], cwd);
  if (inside !== 'true') return info;
  info.isRepo = true;
  info.root = tryGit(['rev-parse', '--show-toplevel'], cwd);
  if (info.root) info.root = path.resolve(info.root);

  const head = tryGit(['rev-parse', '--short', 'HEAD'], cwd);
  info.hasCommits = Boolean(head);
  info.head = head;

  // Branch: works even before the first commit ("unborn" branch).
  const branch = tryGit(['symbolic-ref', '--quiet', '--short', 'HEAD'], cwd);
  if (branch) {
    info.branch = branch;
  } else {
    info.detached = true;
    info.branch = head ? `(detached at ${head})` : '(unknown)';
  }

  if (info.hasCommits) {
    const log = tryGit(['log', `-${MAX_COMMITS}`, '--pretty=format:%h%x1f%s%x1f%cr%x1f%an'], cwd);
    if (log) {
      info.commits = log.split('\n').filter(Boolean).map((line) => {
        const [hash, subject, when, author] = line.split('\x1f');
        return { hash, subject, when, author };
      });
    }
  }

  const status = tryGit(['status', '--short'], cwd);
  if (status === null) {
    warnings.push('git status failed');
  } else {
    const lines = status.split('\n').filter((l) => l.trim());
    info.clean = lines.length === 0;
    info.status = lines.slice(0, MAX_STATUS_LINES).map((line) => ({
      code: line.slice(0, 2),
      path: line.slice(3),
    }));
    info.statusTruncated = Math.max(0, lines.length - MAX_STATUS_LINES);
  }

  info.diffStat = tryGit(['diff', '--stat'], cwd) || '';
  info.stagedDiffStat = tryGit(['diff', '--cached', '--stat'], cwd) || '';
  return info;
}

// ---------------------------------------------------------------------------
// Recently modified files
// ---------------------------------------------------------------------------

function isIgnoredPath(relPosix) {
  const parts = relPosix.split('/');
  const base = parts[parts.length - 1];
  if (IGNORED_FILES.has(base)) return true;
  if (IGNORED_FILE_PATTERNS.some((re) => re.test(base))) return true;
  return parts.slice(0, -1).some((dir) => IGNORED_DIRS.has(dir));
}

function listFilesViaGit(root) {
  const out = tryGit(['ls-files', '-z', '--cached', '--others', '--exclude-standard'], root);
  if (out === null) return null;
  return out.split('\0').filter(Boolean).slice(0, MAX_WALK_FILES);
}

function listFilesViaWalk(root) {
  const results = [];
  const stack = [{ dir: root, depth: 0 }];
  while (stack.length && results.length < MAX_WALK_FILES) {
    const { dir, depth } = stack.pop();
    let entries;
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      continue; // unreadable directory: skip
    }
    for (const entry of entries) {
      if (entry.isSymbolicLink()) continue; // avoid loops
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        if (!IGNORED_DIRS.has(entry.name) && depth < MAX_WALK_DEPTH) stack.push({ dir: full, depth: depth + 1 });
      } else if (entry.isFile()) {
        results.push(toPosix(path.relative(root, full)));
        if (results.length >= MAX_WALK_FILES) break;
      }
    }
  }
  return results;
}

function gatherRecentFiles(root, useGit, limit) {
  const files = (useGit && listFilesViaGit(root)) || listFilesViaWalk(root);
  const now = Date.now();
  const stats = [];
  for (const rel of files) {
    if (isIgnoredPath(rel)) continue;
    try {
      const st = fs.statSync(path.join(root, rel));
      if (st.isFile()) stats.push({ path: rel, mtime: st.mtime });
    } catch {
      // deleted-but-tracked or unreadable: skip
    }
  }
  stats.sort((a, b) => b.mtime - a.mtime);
  return stats.slice(0, limit).map((f) => ({
    path: f.path,
    modified: f.mtime.toISOString(),
    ago: relativeTime(f.mtime, now),
  }));
}

// ---------------------------------------------------------------------------
// Stack detection
// ---------------------------------------------------------------------------

/** Minimal TOML reader: returns { 'section.name': { key: rawValue } } for simple key = value lines. */
function parseTomlLite(text) {
  const sections = { '': {} };
  let current = '';
  for (const rawLine of text.split(/\r?\n/)) {
    const line = rawLine.replace(/\s+#.*$/, '').trim();
    if (!line || line.startsWith('#')) continue;
    const header = line.match(/^\[\[?\s*([^\]]+?)\s*\]\]?$/);
    if (header) {
      current = header[1].replace(/["']/g, '');
      if (!sections[current]) sections[current] = {};
      continue;
    }
    const kv = line.match(/^("?[\w.\-]+"?)\s*=\s*(.+)$/);
    if (kv) sections[current][kv[1].replace(/"/g, '')] = kv[2].trim();
  }
  return sections;
}

function tomlString(raw) {
  if (!raw) return null;
  const m = raw.match(/^["'](.*)["']$/);
  return m ? m[1] : raw;
}

function findHints(text, hints) {
  const lower = text.toLowerCase();
  return hints.filter((h) => {
    const escaped = h.toLowerCase().replace(/[.*+?^${}()|[\]\\/]/g, '\\$&');
    // A hint matches as a whole token; "/" counts as a boundary so Go module
    // paths like github.com/gin-gonic/gin still match "gin-gonic/gin".
    return new RegExp(`(^|[^a-z0-9_@-])${escaped}([^a-z0-9_-]|$)`, 'm').test(lower);
  });
}

function detectNode(root) {
  const file = path.join(root, 'package.json');
  if (!exists(file)) return null;
  const pkg = JSON.parse(readText(file)); // malformed JSON -> caught by caller
  const deps = { ...(pkg.dependencies || {}), ...(pkg.devDependencies || {}), ...(pkg.peerDependencies || {}) };
  let packageManager = pkg.packageManager ? String(pkg.packageManager).split('@')[0] : null;
  if (!packageManager) {
    if (exists(path.join(root, 'pnpm-lock.yaml'))) packageManager = 'pnpm';
    else if (exists(path.join(root, 'yarn.lock'))) packageManager = 'yarn';
    else if (exists(path.join(root, 'bun.lockb')) || exists(path.join(root, 'bun.lock'))) packageManager = 'bun';
    else if (exists(path.join(root, 'package-lock.json'))) packageManager = 'npm';
  }
  return {
    type: 'node',
    manifest: 'package.json',
    name: pkg.name || null,
    version: pkg.version || null,
    packageManager: packageManager || 'npm',
    scripts: pkg.scripts && typeof pkg.scripts === 'object' ? pkg.scripts : {},
    frameworks: FRAMEWORK_HINTS.node.filter((f) => Object.prototype.hasOwnProperty.call(deps, f)),
    dependencyCount: Object.keys(deps).length,
  };
}

function detectPython(root) {
  const pyproject = path.join(root, 'pyproject.toml');
  const requirements = path.join(root, 'requirements.txt');
  if (exists(pyproject)) {
    const text = readText(pyproject);
    const toml = parseTomlLite(text);
    const project = toml.project || {};
    const poetry = toml['tool.poetry'] || {};
    const scripts = { ...(toml['tool.poetry.scripts'] || {}), ...(toml['project.scripts'] || {}) };
    for (const k of Object.keys(scripts)) scripts[k] = tomlString(scripts[k]);
    let tooling = null;
    if (toml['tool.poetry']) tooling = 'poetry';
    else if (toml['tool.uv'] || exists(path.join(root, 'uv.lock'))) tooling = 'uv';
    else if (toml['tool.hatch'] || /hatchling/.test(text)) tooling = 'hatch';
    else if (toml['tool.pdm']) tooling = 'pdm';
    return {
      type: 'python',
      manifest: 'pyproject.toml',
      name: tomlString(project.name || poetry.name) || null,
      version: tomlString(project.version || poetry.version) || null,
      requiresPython: tomlString(project['requires-python']) || null,
      tooling,
      scripts,
      frameworks: findHints(text, FRAMEWORK_HINTS.python),
    };
  }
  if (exists(requirements)) {
    const text = readText(requirements);
    return {
      type: 'python',
      manifest: 'requirements.txt',
      name: null,
      version: null,
      tooling: 'pip',
      scripts: {},
      frameworks: findHints(text, FRAMEWORK_HINTS.python),
      dependencyCount: text.split(/\r?\n/).filter((l) => l.trim() && !l.trim().startsWith('#')).length,
    };
  }
  return null;
}

function detectRust(root) {
  const file = path.join(root, 'Cargo.toml');
  if (!exists(file)) return null;
  const text = readText(file);
  const toml = parseTomlLite(text);
  const pkg = toml.package || {};
  const workspace = toml.workspace ? true : false;
  return {
    type: 'rust',
    manifest: 'Cargo.toml',
    name: tomlString(pkg.name) || null,
    version: tomlString(pkg.version) || null,
    edition: tomlString(pkg.edition) || null,
    workspace,
    scripts: { build: 'cargo build', test: 'cargo test', run: 'cargo run' },
    frameworks: findHints(text, FRAMEWORK_HINTS.rust),
  };
}

function detectGo(root) {
  const file = path.join(root, 'go.mod');
  if (!exists(file)) return null;
  const text = readText(file);
  const mod = text.match(/^module\s+(\S+)/m);
  const goVersion = text.match(/^go\s+(\S+)/m);
  return {
    type: 'go',
    manifest: 'go.mod',
    name: mod ? mod[1] : null,
    version: null,
    goVersion: goVersion ? goVersion[1] : null,
    scripts: { build: 'go build ./...', test: 'go test ./...' },
    frameworks: findHints(text, FRAMEWORK_HINTS.go),
  };
}

function gatherStack(root, warnings) {
  const detectors = [
    ['package.json', detectNode],
    ['pyproject.toml / requirements.txt', detectPython],
    ['Cargo.toml', detectRust],
    ['go.mod', detectGo],
  ];
  const detected = [];
  for (const [label, detect] of detectors) {
    const result = safe(() => detect(root), null, warnings, `could not parse ${label}`);
    if (result) detected.push(result);
  }
  return detected;
}

// ---------------------------------------------------------------------------
// HANDOFF.md + history
// ---------------------------------------------------------------------------

function extractSection(markdown, headingRegex, maxChars = 400) {
  const lines = markdown.split(/\r?\n/);
  const start = lines.findIndex((l) => /^#{1,3}\s/.test(l) && headingRegex.test(l));
  if (start === -1) return null;
  const body = [];
  for (let i = start + 1; i < lines.length; i++) {
    if (/^#{1,3}\s/.test(lines[i])) break;
    body.push(lines[i]);
  }
  const text = body.join('\n').trim();
  if (!text) return null;
  return text.length > maxChars ? `${text.slice(0, maxChars).trimEnd()}…` : text;
}

function listHistory(root) {
  const dir = path.join(root, HISTORY_DIR);
  let names;
  try {
    names = fs.readdirSync(dir);
  } catch {
    return [];
  }
  return names
    .filter((n) => n.toLowerCase().endsWith('.md'))
    .sort()
    .reverse()
    .map((n) => `${HISTORY_DIR}/${n}`);
}

function archiveHandoff(root, file, mtime) {
  const dir = path.join(root, HISTORY_DIR);
  fs.mkdirSync(dir, { recursive: true });
  const base = `HANDOFF-${fileTimestamp(mtime)}`;
  let target = path.join(dir, `${base}.md`);
  for (let i = 1; exists(target); i++) target = path.join(dir, `${base}-${i}.md`);
  try {
    fs.renameSync(file, target);
  } catch {
    // cross-device or locked file: fall back to copy + delete
    fs.copyFileSync(file, target);
    fs.unlinkSync(file);
  }
  return toPosix(path.relative(root, target));
}

function gatherHandoff(root, { archive }, warnings) {
  const file = path.join(root, HANDOFF_FILE);
  const info = {
    path: HANDOFF_FILE,
    exists: false,
    modified: null,
    ago: null,
    title: null,
    previousGoal: null,
    previousNextSteps: null,
    archivedTo: null,
    history: [],
  };

  let stat = null;
  try {
    stat = fs.statSync(file);
  } catch {
    stat = null;
  }

  if (stat && stat.isFile()) {
    info.exists = true;
    info.modified = stat.mtime.toISOString();
    info.ago = relativeTime(stat.mtime);
    const text = safe(() => readText(file), '', warnings, 'could not read HANDOFF.md');
    const title = text.match(/^#\s+(.+)$/m);
    info.title = title ? title[1].trim() : null;
    info.previousGoal = extractSection(text, /goal|status/i);
    info.previousNextSteps = extractSection(text, /next step/i, 600);

    if (archive) {
      info.archivedTo = safe(() => archiveHandoff(root, file, stat.mtime), null, warnings, 'could not archive HANDOFF.md');
      if (info.archivedTo) info.exists = false;
    }
  } else if (archive) {
    warnings.push('--archive: no existing HANDOFF.md to archive');
  }

  info.history = listHistory(root);
  return info;
}

// ---------------------------------------------------------------------------
// Orchestration
// ---------------------------------------------------------------------------

/**
 * Collect the full context snapshot. Never throws.
 * @param {{cwd?: string, archive?: boolean, maxFiles?: number}} options
 */
function gatherContext(options = {}) {
  const warnings = [];
  const cwd = path.resolve(options.cwd || process.cwd());
  const maxFiles = Number.isInteger(options.maxFiles) && options.maxFiles > 0 ? options.maxFiles : DEFAULT_MAX_FILES;

  const gitInfo = safe(() => gatherGit(cwd, warnings), { available: false, isRepo: false }, warnings, 'git probe failed');
  const root = gitInfo.isRepo && gitInfo.root ? gitInfo.root : cwd;

  const recentFiles = safe(() => gatherRecentFiles(root, gitInfo.isRepo, maxFiles), [], warnings, 'could not list recent files');
  const stack = safe(() => gatherStack(root, warnings), [], warnings, 'stack detection failed');
  const handoff = safe(
    () => gatherHandoff(root, { archive: Boolean(options.archive) }, warnings),
    { path: HANDOFF_FILE, exists: false, history: [] },
    warnings,
    'handoff probe failed',
  );

  return {
    tool: 'agent-handoff',
    version: VERSION,
    generatedAt: new Date().toISOString(),
    cwd,
    root,
    handoffPath: toPosix(path.join(root, HANDOFF_FILE)),
    git: gitInfo,
    recentFiles,
    stack,
    handoff,
    warnings,
  };
}

// ---------------------------------------------------------------------------
// Markdown rendering
// ---------------------------------------------------------------------------

function codeBlock(text, lang = '') {
  return ['```' + lang, text, '```'].join('\n');
}

function renderMarkdown(ctx) {
  const out = [];
  const g = ctx.git || {};
  out.push('# agent-handoff context snapshot');
  out.push('');
  out.push(`- Generated: ${ctx.generatedAt}`);
  out.push(`- Root: \`${toPosix(ctx.root)}\``);
  out.push(`- Write handoff to: \`${ctx.handoffPath}\``);
  out.push('');

  out.push('## Git');
  if (!g.available) {
    out.push('_git not available._');
  } else if (!g.isRepo) {
    out.push('_Not a git repository._');
  } else {
    out.push(`- Branch: \`${g.branch}\`${g.head ? ` @ \`${g.head}\`` : ' (no commits yet)'}`);
    out.push(`- Working tree: ${g.clean === null ? 'unknown' : g.clean ? 'clean' : `${g.status.length + (g.statusTruncated || 0)} changed path(s)`}`);
    out.push('');
    out.push(`### Last ${MAX_COMMITS} commits`);
    if (g.commits && g.commits.length) {
      for (const c of g.commits) out.push(`- \`${c.hash}\` ${c.subject} _(${c.when})_`);
    } else {
      out.push('_No commits yet._');
    }
    if (g.status && g.status.length) {
      out.push('');
      out.push('### Uncommitted changes (`git status --short`)');
      const lines = g.status.map((s) => `${s.code} ${s.path}`);
      if (g.statusTruncated) lines.push(`… and ${g.statusTruncated} more`);
      out.push(codeBlock(lines.join('\n')));
    }
    if (g.diffStat) {
      out.push('');
      out.push('### Unstaged diff (`git diff --stat`)');
      out.push(codeBlock(g.diffStat));
    }
    if (g.stagedDiffStat) {
      out.push('');
      out.push('### Staged diff (`git diff --cached --stat`)');
      out.push(codeBlock(g.stagedDiffStat));
    }
  }
  out.push('');

  out.push('## Recently modified files');
  if (ctx.recentFiles && ctx.recentFiles.length) {
    for (const f of ctx.recentFiles) out.push(`- \`${f.path}\` — ${f.ago}`);
  } else {
    out.push('_None found._');
  }
  out.push('');

  out.push('## Project stack');
  if (ctx.stack && ctx.stack.length) {
    for (const s of ctx.stack) {
      const label = [s.name, s.version].filter(Boolean).join('@');
      const extras = [s.packageManager, s.tooling, s.edition && `edition ${s.edition}`, s.goVersion && `go ${s.goVersion}`, s.requiresPython && `python ${s.requiresPython}`]
        .filter(Boolean)
        .join(', ');
      out.push(`- **${s.type}** (\`${s.manifest}\`)${label ? ` — ${label}` : ''}${extras ? ` — ${extras}` : ''}`);
      if (s.frameworks && s.frameworks.length) out.push(`  - Frameworks/tools: ${s.frameworks.join(', ')}`);
      const scripts = Object.entries(s.scripts || {});
      if (scripts.length) {
        out.push('  - Scripts:');
        for (const [k, v] of scripts.slice(0, 15)) out.push(`    - \`${k}\`: \`${v}\``);
        if (scripts.length > 15) out.push(`    - … and ${scripts.length - 15} more`);
      }
    }
  } else {
    out.push('_No recognised manifest (package.json, pyproject.toml, requirements.txt, Cargo.toml, go.mod)._');
  }
  out.push('');

  const h = ctx.handoff || {};
  out.push('## Existing handoff');
  if (h.archivedTo) {
    out.push(`- Previous HANDOFF.md archived to \`${h.archivedTo}\``);
  } else if (h.exists) {
    out.push(`- \`HANDOFF.md\` exists (updated ${h.ago})${h.title ? `: "${h.title}"` : ''} — it will be overwritten.`);
  } else {
    out.push('- No existing HANDOFF.md.');
  }
  if (h.previousGoal) {
    out.push('');
    out.push('### Previous goal & status');
    out.push(h.previousGoal.split('\n').map((l) => `> ${l}`).join('\n'));
  }
  if (h.previousNextSteps) {
    out.push('');
    out.push('### Previous next steps (carry over anything unfinished)');
    out.push(h.previousNextSteps.split('\n').map((l) => `> ${l}`).join('\n'));
  }
  if (h.history && h.history.length) {
    out.push('');
    out.push(`### History (${h.history.length})`);
    for (const f of h.history.slice(0, 5)) out.push(`- \`${f}\``);
    if (h.history.length > 5) out.push(`- … and ${h.history.length - 5} more`);
  }

  if (ctx.warnings && ctx.warnings.length) {
    out.push('');
    out.push('## Warnings');
    for (const w of ctx.warnings) out.push(`- ${w}`);
  }
  out.push('');
  return out.join('\n');
}

// ---------------------------------------------------------------------------
// CLI
// ---------------------------------------------------------------------------

const HELP = `agent-handoff gather-context v${VERSION}

Snapshot the current workspace for writing HANDOFF.md.

Usage:
  node gather-context.js [options]

Options:
  --archive          Move an existing HANDOFF.md into ${HISTORY_DIR}/ first
  --json             Print JSON instead of markdown
  --markdown, --md   Print markdown (default)
  --cwd <dir>        Inspect <dir> instead of the current directory
  --max-files <n>    Number of recently modified files to list (default ${DEFAULT_MAX_FILES})
  -h, --help         Show this help
  -v, --version      Show version
`;

function parseArgs(argv) {
  const opts = { archive: false, format: 'markdown', cwd: undefined, maxFiles: undefined, help: false, version: false, unknown: [] };
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    const [flag, inline] = arg.startsWith('--') && arg.includes('=') ? [arg.slice(0, arg.indexOf('=')), arg.slice(arg.indexOf('=') + 1)] : [arg, undefined];
    switch (flag) {
      case '--archive': opts.archive = true; break;
      case '--json': opts.format = 'json'; break;
      case '--markdown':
      case '--md': opts.format = 'markdown'; break;
      case '-h':
      case '--help': opts.help = true; break;
      case '-v':
      case '--version': opts.version = true; break;
      case '--cwd': opts.cwd = inline !== undefined ? inline : argv[++i]; break;
      case '--max-files': {
        const n = parseInt(inline !== undefined ? inline : argv[++i], 10);
        if (Number.isInteger(n) && n > 0) opts.maxFiles = n;
        else opts.unknown.push(`${flag} (expects a positive integer)`);
        break;
      }
      default: opts.unknown.push(arg);
    }
  }
  return opts;
}

function main(argv = process.argv.slice(2), io = { stdout: process.stdout, stderr: process.stderr }) {
  const opts = parseArgs(argv);
  if (opts.help) {
    io.stdout.write(HELP);
    return 0;
  }
  if (opts.version) {
    io.stdout.write(`${VERSION}\n`);
    return 0;
  }
  if (opts.cwd !== undefined) {
    let isDir = false;
    try {
      isDir = Boolean(opts.cwd) && fs.statSync(opts.cwd).isDirectory();
    } catch {
      isDir = false;
    }
    if (!isDir) {
      io.stderr.write(`agent-handoff: --cwd is not a directory: ${opts.cwd || '(empty)'}\n`);
      return 2;
    }
  }

  const ctx = gatherContext({ cwd: opts.cwd, archive: opts.archive, maxFiles: opts.maxFiles });
  for (const u of opts.unknown) ctx.warnings.push(`ignored unknown argument: ${u}`);
  io.stdout.write(opts.format === 'json' ? `${JSON.stringify(ctx, null, 2)}\n` : renderMarkdown(ctx));
  return 0;
}

module.exports = {
  VERSION,
  gatherContext,
  renderMarkdown,
  parseArgs,
  parseTomlLite,
  relativeTime,
  isIgnoredPath,
  main,
};

if (require.main === module) {
  try {
    process.exitCode = main();
  } catch (err) {
    // Last-resort guard: never leave the agent with a stack trace and nothing else.
    process.stdout.write(`# agent-handoff context snapshot\n\n_Context gathering failed unexpectedly: ${oneLine(err && err.message)}._\nFall back to running \`git status --short\`, \`git log -5 --oneline\` and \`git diff --stat\` manually.\n`);
    process.exitCode = 0;
  }
}
