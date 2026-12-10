'use strict';

/**
 * Tests for scripts/gather-context.js — zero dependencies, run with:
 *   node --test test/gather-context.test.js
 *
 * Every scenario builds a throwaway workspace in the OS temp dir, so the suite
 * never touches the real repo. GIT_CEILING_DIRECTORIES stops git from walking
 * up into a parent repository and turning "non-git folder" into a lie.
 */

const { test, describe, before, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFileSync, spawnSync } = require('child_process');

const REPO_ROOT = path.resolve(__dirname, '..');
const SCRIPT = path.join(REPO_ROOT, 'scripts', 'gather-context.js');
const ctxLib = require(SCRIPT);

const TMP_PARENT = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'agent-handoff-test-')));
process.env.GIT_CEILING_DIRECTORIES = TMP_PARENT;

const GIT_ENV = {
  ...process.env,
  GIT_AUTHOR_NAME: 'Test Bot',
  GIT_AUTHOR_EMAIL: 'test@example.com',
  GIT_COMMITTER_NAME: 'Test Bot',
  GIT_COMMITTER_EMAIL: 'test@example.com',
  GIT_CEILING_DIRECTORIES: TMP_PARENT,
};

let counter = 0;
function makeDir(name = 'ws') {
  const dir = path.join(TMP_PARENT, `${name}-${++counter}`);
  fs.mkdirSync(dir, { recursive: true });
  return dir;
}

function write(dir, rel, content = '') {
  const file = path.join(dir, rel);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, content);
  return file;
}

function touch(dir, rel, secondsAgo) {
  const t = new Date(Date.now() - secondsAgo * 1000);
  fs.utimesSync(path.join(dir, rel), t, t);
}

function git(dir, ...args) {
  return execFileSync('git', ['-c', 'commit.gpgsign=false', '-c', 'core.autocrlf=false', ...args], {
    cwd: dir,
    env: GIT_ENV,
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
  }).trim();
}

function initRepo(dir) {
  git(dir, '-c', 'init.defaultBranch=main', 'init', '-q');
  return dir;
}

function commitAll(dir, message) {
  git(dir, 'add', '-A');
  git(dir, 'commit', '-q', '-m', message);
}

function samePath(a, b) {
  const norm = (p) => fs.realpathSync.native(p).toLowerCase();
  return norm(a) === norm(b);
}

function runCli(args, opts = {}) {
  return spawnSync(process.execPath, [SCRIPT, ...args], {
    cwd: opts.cwd || REPO_ROOT,
    env: opts.env || { ...process.env, GIT_CEILING_DIRECTORIES: TMP_PARENT },
    encoding: 'utf8',
  });
}

after(() => {
  fs.rmSync(TMP_PARENT, { recursive: true, force: true });
});

// ---------------------------------------------------------------------------

describe('non-git folder', () => {
  let dir;
  let ctx;
  before(() => {
    dir = makeDir('plain');
    write(dir, 'old.txt', 'old');
    write(dir, 'src/new.js', 'console.log(1)');
    write(dir, 'node_modules/pkg/index.js', 'ignored');
    write(dir, 'dist/bundle.js', 'ignored');
    write(dir, '.handoff-history/HANDOFF-2026-01-01T00-00-00.md', '# old');
    touch(dir, 'old.txt', 3600);
    touch(dir, 'src/new.js', 10);
    ctx = ctxLib.gatherContext({ cwd: dir });
  });

  test('reports not-a-repo without crashing', () => {
    assert.equal(ctx.git.isRepo, false);
    assert.equal(ctx.git.commits.length, 0);
    assert.ok(samePath(ctx.root, dir));
  });

  test('lists recent files newest first and skips ignored dirs', () => {
    const paths = ctx.recentFiles.map((f) => f.path);
    assert.deepEqual(paths, ['src/new.js', 'old.txt']);
  });

  test('still reports handoff history', () => {
    assert.deepEqual(ctx.handoff.history, ['.handoff-history/HANDOFF-2026-01-01T00-00-00.md']);
  });

  test('renders markdown', () => {
    const md = ctxLib.renderMarkdown(ctx);
    assert.match(md, /_Not a git repository\._/);
    assert.match(md, /`src\/new\.js`/);
  });
});

describe('empty folder', () => {
  test('produces a valid snapshot with nothing in it', () => {
    const ctx = ctxLib.gatherContext({ cwd: makeDir('empty') });
    assert.equal(ctx.git.isRepo, false);
    assert.deepEqual(ctx.recentFiles, []);
    assert.deepEqual(ctx.stack, []);
    assert.equal(ctx.handoff.exists, false);
    assert.doesNotThrow(() => ctxLib.renderMarkdown(ctx));
  });
});

describe('git repo with no commits', () => {
  test('reports the unborn branch and untracked files', () => {
    const dir = initRepo(makeDir('unborn'));
    write(dir, 'README.md', '# hi');
    const ctx = ctxLib.gatherContext({ cwd: dir });
    assert.equal(ctx.git.isRepo, true);
    assert.equal(ctx.git.branch, 'main');
    assert.equal(ctx.git.hasCommits, false);
    assert.equal(ctx.git.head, null);
    assert.deepEqual(ctx.git.commits, []);
    assert.equal(ctx.git.clean, false);
    assert.deepEqual(ctx.git.status, [{ code: '??', path: 'README.md' }]);
    assert.match(ctxLib.renderMarkdown(ctx), /no commits yet/);
  });
});

describe('clean git repo', () => {
  let dir;
  let ctx;
  before(() => {
    dir = initRepo(makeDir('clean'));
    for (let i = 1; i <= 7; i++) {
      write(dir, `file${i}.txt`, `v${i}`);
      commitAll(dir, `commit number ${i}`);
    }
    ctx = ctxLib.gatherContext({ cwd: dir });
  });

  test('reports branch, HEAD and a clean tree', () => {
    assert.equal(ctx.git.isRepo, true);
    assert.equal(ctx.git.branch, 'main');
    assert.equal(ctx.git.detached, false);
    assert.match(ctx.git.head, /^[0-9a-f]{7,}$/);
    assert.equal(ctx.git.clean, true);
    assert.deepEqual(ctx.git.status, []);
    assert.equal(ctx.git.diffStat, '');
    assert.equal(ctx.git.stagedDiffStat, '');
  });

  test('returns exactly the last 5 commits, newest first', () => {
    assert.equal(ctx.git.commits.length, 5);
    assert.equal(ctx.git.commits[0].subject, 'commit number 7');
    assert.equal(ctx.git.commits[4].subject, 'commit number 3');
    assert.equal(ctx.git.commits[0].author, 'Test Bot');
  });

  test('resolves the repo root from a subdirectory', () => {
    write(dir, 'pkg/sub/deep.txt', 'x');
    commitAll(dir, 'add deep');
    const sub = ctxLib.gatherContext({ cwd: path.join(dir, 'pkg', 'sub') });
    assert.ok(samePath(sub.root, dir));
    assert.ok(sub.handoffPath.endsWith('/HANDOFF.md'));
  });

  test('reports a detached HEAD', () => {
    const first = git(dir, 'rev-list', '--max-parents=0', 'HEAD');
    git(dir, 'checkout', '-q', '--detach', first);
    try {
      const detached = ctxLib.gatherContext({ cwd: dir });
      assert.equal(detached.git.detached, true);
      assert.match(detached.git.branch, /^\(detached at [0-9a-f]+\)$/);
    } finally {
      git(dir, 'checkout', '-q', 'main');
    }
  });
});

describe('dirty working tree', () => {
  let dir;
  let ctx;
  before(() => {
    dir = initRepo(makeDir('dirty'));
    write(dir, '.gitignore', 'secret.log\nignored-dir/\n');
    write(dir, 'app.js', 'const a = 1;\n');
    write(dir, 'staged.js', 'one\n');
    commitAll(dir, 'initial');
    write(dir, 'app.js', 'const a = 2;\nconst b = 3;\n'); // unstaged modification
    write(dir, 'staged.js', 'one\ntwo\n');
    git(dir, 'add', 'staged.js'); // staged modification
    write(dir, 'brand-new.ts', 'export {};\n'); // untracked
    write(dir, 'ignored-dir/x.js', 'nope');
    for (const f of ['.gitignore', 'app.js', 'staged.js']) touch(dir, f, 120);
    touch(dir, 'ignored-dir/x.js', 0);
    touch(dir, 'brand-new.ts', 1);
    ctx = ctxLib.gatherContext({ cwd: dir });
  });

  test('parses git status --short', () => {
    assert.equal(ctx.git.clean, false);
    const byPath = Object.fromEntries(ctx.git.status.map((s) => [s.path, s.code]));
    assert.equal(byPath['app.js'], ' M');
    assert.equal(byPath['staged.js'], 'M ');
    assert.equal(byPath['brand-new.ts'], '??');
    assert.equal(byPath['ignored-dir/'], undefined);
  });

  test('includes unstaged and staged diff stats separately', () => {
    assert.match(ctx.git.diffStat, /app\.js/);
    assert.doesNotMatch(ctx.git.diffStat, /staged\.js/);
    assert.match(ctx.git.stagedDiffStat, /staged\.js/);
  });

  test('recent files respect .gitignore and include untracked files', () => {
    const paths = ctx.recentFiles.map((f) => f.path);
    assert.equal(paths[0], 'brand-new.ts');
    assert.ok(!paths.includes('ignored-dir/x.js'));
  });

  test('markdown shows the uncommitted changes section', () => {
    const md = ctxLib.renderMarkdown(ctx);
    assert.match(md, /### Uncommitted changes/);
    assert.match(md, /\?\? brand-new\.ts/);
    assert.match(md, /### Staged diff/);
  });
});

describe('HANDOFF.md history and --archive', () => {
  const PREVIOUS = [
    '# Handoff: Fix login redirect',
    '',
    '## 1. Goal & Current Status',
    'Fixing the OAuth redirect loop. Stopped after reproducing it in a test.',
    '',
    '## 4. Exact Next Steps',
    '1. [ ] Run `npm test -- auth`',
    '',
  ].join('\n');

  test('reads the previous handoff without archiving by default', () => {
    const dir = makeDir('handoff');
    write(dir, 'HANDOFF.md', PREVIOUS);
    const ctx = ctxLib.gatherContext({ cwd: dir });
    assert.equal(ctx.handoff.exists, true);
    assert.equal(ctx.handoff.title, 'Handoff: Fix login redirect');
    assert.match(ctx.handoff.previousGoal, /OAuth redirect loop/);
    assert.match(ctx.handoff.previousNextSteps, /npm test -- auth/);
    assert.equal(ctx.handoff.archivedTo, null);
    assert.ok(fs.existsSync(path.join(dir, 'HANDOFF.md')));
  });

  test('--archive moves HANDOFF.md into .handoff-history/', () => {
    const dir = makeDir('archive');
    write(dir, 'HANDOFF.md', PREVIOUS);
    const ctx = ctxLib.gatherContext({ cwd: dir, archive: true });
    assert.match(ctx.handoff.archivedTo, /^\.handoff-history\/HANDOFF-\d{4}-\d{2}-\d{2}T\d{2}-\d{2}-\d{2}\.md$/);
    assert.equal(ctx.handoff.exists, false);
    assert.ok(!fs.existsSync(path.join(dir, 'HANDOFF.md')));
    assert.equal(fs.readFileSync(path.join(dir, ctx.handoff.archivedTo), 'utf8'), PREVIOUS);
    assert.deepEqual(ctx.handoff.history, [ctx.handoff.archivedTo]);
    // previous content is still surfaced so unfinished steps can be carried over
    assert.match(ctx.handoff.previousNextSteps, /npm test -- auth/);
  });

  test('--archive never overwrites an existing archive with the same timestamp', () => {
    const dir = makeDir('archive-collide');
    const fixed = new Date('2026-03-04T05:06:07Z');
    for (const body of ['first', 'second']) {
      write(dir, 'HANDOFF.md', body);
      fs.utimesSync(path.join(dir, 'HANDOFF.md'), fixed, fixed);
      ctxLib.gatherContext({ cwd: dir, archive: true });
    }
    const files = fs.readdirSync(path.join(dir, '.handoff-history')).sort();
    assert.deepEqual(files, ['HANDOFF-2026-03-04T05-06-07-1.md', 'HANDOFF-2026-03-04T05-06-07.md']);
  });

  test('--archive with no HANDOFF.md warns instead of failing', () => {
    const ctx = ctxLib.gatherContext({ cwd: makeDir('archive-none'), archive: true });
    assert.equal(ctx.handoff.archivedTo, null);
    assert.ok(ctx.warnings.some((w) => /no existing HANDOFF\.md/.test(w)));
  });
});

describe('stack detection', () => {
  test('package.json: scripts, frameworks and package manager', () => {
    const dir = makeDir('node');
    write(dir, 'package.json', JSON.stringify({
      name: 'web-app',
      version: '2.1.0',
      scripts: { dev: 'next dev', test: 'vitest run' },
      dependencies: { next: '15.0.0', react: '19.0.0' },
      devDependencies: { typescript: '5.6.0', vitest: '2.0.0' },
    }));
    write(dir, 'pnpm-lock.yaml', '');
    const [node] = ctxLib.gatherContext({ cwd: dir }).stack;
    assert.equal(node.type, 'node');
    assert.equal(node.name, 'web-app');
    assert.equal(node.packageManager, 'pnpm');
    assert.deepEqual(node.scripts, { dev: 'next dev', test: 'vitest run' });
    assert.deepEqual(node.frameworks.sort(), ['next', 'react', 'typescript', 'vitest']);
  });

  test('pyproject.toml: name, scripts, tooling, frameworks', () => {
    const dir = makeDir('python');
    write(dir, 'pyproject.toml', [
      '[project]',
      'name = "api-service"',
      'version = "0.3.0"',
      'requires-python = ">=3.11"',
      'dependencies = [',
      '  "fastapi>=0.110",',
      '  "pydantic>=2",',
      ']',
      '',
      '[project.scripts]',
      'serve = "api_service.main:run"',
      '',
      '[tool.uv]',
      'dev-dependencies = ["pytest>=8"]',
    ].join('\n'));
    const [py] = ctxLib.gatherContext({ cwd: dir }).stack;
    assert.equal(py.type, 'python');
    assert.equal(py.name, 'api-service');
    assert.equal(py.version, '0.3.0');
    assert.equal(py.requiresPython, '>=3.11');
    assert.equal(py.tooling, 'uv');
    assert.deepEqual(py.scripts, { serve: 'api_service.main:run' });
    assert.deepEqual(py.frameworks.sort(), ['fastapi', 'pydantic', 'pytest']);
  });

  test('requirements.txt fallback', () => {
    const dir = makeDir('reqs');
    write(dir, 'requirements.txt', '# deps\nflask==3.0.0\nrequests\n');
    const [py] = ctxLib.gatherContext({ cwd: dir }).stack;
    assert.equal(py.manifest, 'requirements.txt');
    assert.equal(py.dependencyCount, 2);
    assert.deepEqual(py.frameworks, ['flask']);
  });

  test('Cargo.toml', () => {
    const dir = makeDir('rust');
    write(dir, 'Cargo.toml', '[package]\nname = "cli-tool"\nversion = "0.1.0"\nedition = "2021"\n\n[dependencies]\nclap = { version = "4", features = ["derive"] }\ntokio = "1"\n');
    const [rs] = ctxLib.gatherContext({ cwd: dir }).stack;
    assert.equal(rs.type, 'rust');
    assert.equal(rs.name, 'cli-tool');
    assert.equal(rs.edition, '2021');
    assert.deepEqual(rs.frameworks.sort(), ['clap', 'tokio']);
  });

  test('go.mod', () => {
    const dir = makeDir('go');
    write(dir, 'go.mod', 'module github.com/acme/svc\n\ngo 1.22\n\nrequire github.com/gin-gonic/gin v1.10.0\n');
    const [go] = ctxLib.gatherContext({ cwd: dir }).stack;
    assert.equal(go.type, 'go');
    assert.equal(go.name, 'github.com/acme/svc');
    assert.equal(go.goVersion, '1.22');
    assert.deepEqual(go.frameworks, ['gin-gonic/gin']);
  });

  test('polyglot repo reports every manifest', () => {
    const dir = makeDir('poly');
    write(dir, 'package.json', '{"name":"web"}');
    write(dir, 'go.mod', 'module example.com/x\n');
    const types = ctxLib.gatherContext({ cwd: dir }).stack.map((s) => s.type);
    assert.deepEqual(types, ['node', 'go']);
  });

  test('malformed package.json becomes a warning, not a crash', () => {
    const dir = makeDir('broken');
    write(dir, 'package.json', '{ "name": "oops", ');
    write(dir, 'go.mod', 'module example.com/still-works\n');
    const ctx = ctxLib.gatherContext({ cwd: dir });
    assert.ok(ctx.warnings.some((w) => /package\.json/.test(w)));
    assert.deepEqual(ctx.stack.map((s) => s.type), ['go']);
  });
});

describe('CLI', () => {
  test('--json prints valid JSON with the documented shape', () => {
    const dir = initRepo(makeDir('cli-json'));
    write(dir, 'a.txt', 'a');
    commitAll(dir, 'first');
    const res = runCli(['--json', '--cwd', dir]);
    assert.equal(res.status, 0, res.stderr);
    const data = JSON.parse(res.stdout);
    for (const key of ['tool', 'version', 'generatedAt', 'root', 'handoffPath', 'git', 'recentFiles', 'stack', 'handoff', 'warnings']) {
      assert.ok(key in data, `missing key ${key}`);
    }
    assert.equal(data.git.commits[0].subject, 'first');
  });

  test('markdown is the default output', () => {
    const res = runCli(['--cwd', makeDir('cli-md')]);
    assert.equal(res.status, 0, res.stderr);
    assert.match(res.stdout, /^# agent-handoff context snapshot/);
    for (const h of ['## Git', '## Recently modified files', '## Project stack', '## Existing handoff']) {
      assert.ok(res.stdout.includes(h), `missing ${h}`);
    }
  });

  test('--cwd=<dir> form and --max-files work', () => {
    const dir = makeDir('cli-max');
    for (let i = 0; i < 5; i++) write(dir, `f${i}.txt`, String(i));
    const data = JSON.parse(runCli(['--json', `--cwd=${dir}`, '--max-files', '2']).stdout);
    assert.equal(data.recentFiles.length, 2);
  });

  test('--archive works end to end', () => {
    const dir = makeDir('cli-archive');
    write(dir, 'HANDOFF.md', '# Handoff: x');
    const res = runCli(['--archive', '--cwd', dir]);
    assert.equal(res.status, 0, res.stderr);
    assert.match(res.stdout, /archived to `\.handoff-history\/HANDOFF-/);
    assert.ok(!fs.existsSync(path.join(dir, 'HANDOFF.md')));
  });

  test('--help and --version', () => {
    assert.match(runCli(['--help']).stdout, /Usage:/);
    const pkg = JSON.parse(fs.readFileSync(path.join(REPO_ROOT, 'package.json'), 'utf8'));
    assert.equal(runCli(['--version']).stdout.trim(), pkg.version);
  });

  test('unknown arguments are reported as warnings, not errors', () => {
    const res = runCli(['--json', '--frobnicate', '--cwd', makeDir('cli-unknown')]);
    assert.equal(res.status, 0);
    assert.ok(JSON.parse(res.stdout).warnings.includes('ignored unknown argument: --frobnicate'));
  });

  test('a missing --cwd exits 2 with a clear message', () => {
    const res = runCli(['--cwd', path.join(TMP_PARENT, 'does-not-exist')]);
    assert.equal(res.status, 2);
    assert.match(res.stderr, /--cwd is not a directory/);
  });

  test('git missing from PATH degrades gracefully', () => {
    const emptyBin = makeDir('no-git-bin');
    const env = { ...process.env, GIT_CEILING_DIRECTORIES: TMP_PARENT };
    for (const key of Object.keys(env)) if (key.toLowerCase() === 'path') env[key] = emptyBin;
    env.PATH = emptyBin;
    const dir = makeDir('no-git');
    write(dir, 'package.json', '{"name":"still-detected"}');
    const res = runCli(['--json', '--cwd', dir], { env });
    assert.equal(res.status, 0, res.stderr);
    const data = JSON.parse(res.stdout);
    assert.equal(data.git.available, false);
    assert.equal(data.git.isRepo, false);
    assert.ok(data.warnings.some((w) => /git/.test(w)));
    assert.equal(data.stack[0].name, 'still-detected');
  });
});

describe('helpers', () => {
  test('relativeTime', () => {
    const now = Date.parse('2026-01-01T12:00:00Z');
    assert.equal(ctxLib.relativeTime(new Date(now - 5_000), now), '5s ago');
    assert.equal(ctxLib.relativeTime(new Date(now - 5 * 60_000), now), '5m ago');
    assert.equal(ctxLib.relativeTime(new Date(now - 3 * 3_600_000), now), '3h ago');
    assert.equal(ctxLib.relativeTime(new Date(now - 3 * 86_400_000), now), '3d ago');
  });

  test('isIgnoredPath', () => {
    assert.equal(ctxLib.isIgnoredPath('node_modules/a/b.js'), true);
    assert.equal(ctxLib.isIgnoredPath('packages/x/node_modules/y.js'), true);
    assert.equal(ctxLib.isIgnoredPath('.handoff-history/HANDOFF-1.md'), true);
    assert.equal(ctxLib.isIgnoredPath('package-lock.json'), true);
    assert.equal(ctxLib.isIgnoredPath('src/index.ts'), false);
  });

  test('renderMarkdown tolerates a minimal context object', () => {
    assert.doesNotThrow(() => ctxLib.renderMarkdown({ root: '/x', handoffPath: '/x/HANDOFF.md', generatedAt: 'now' }));
  });
});

// ---------------------------------------------------------------------------
// Repo consistency: the command, the skill and the plugin metadata agree.
// ---------------------------------------------------------------------------

describe('repository packaging', () => {
  const read = (rel) => fs.readFileSync(path.join(REPO_ROOT, rel), 'utf8');
  const SECTIONS = [
    '## 1. Goal & Current Status',
    '## 2. Completed Changes',
    '## 3. In-Progress / Broken Right Now',
    '## 4. Exact Next Steps',
    '## 5. Resume Prompt',
  ];

  function frontmatter(text) {
    const m = text.match(/^---\r?\n([\s\S]*?)\r?\n---\r?\n/);
    assert.ok(m, 'missing YAML frontmatter');
    const fields = {};
    for (const line of m[1].split(/\r?\n/)) {
      const kv = line.match(/^([\w-]+):\s*(.*)$/);
      if (kv) fields[kv[1]] = kv[2].replace(/^"(.*)"$/, '$1');
    }
    return fields;
  }

  test('SKILL.md has valid Agent Skills frontmatter', () => {
    const fm = frontmatter(read('SKILL.md'));
    assert.equal(fm.name, 'agent-handoff');
    assert.match(fm.name, /^[a-z0-9]+(-[a-z0-9]+)*$/);
    assert.ok(fm.description && fm.description.length > 50 && fm.description.length <= 1024);
  });

  test('/handoff command has a description and the archive hint', () => {
    const fm = frontmatter(read('.claude/commands/handoff.md'));
    assert.ok(fm.description);
    assert.match(fm['argument-hint'], /--archive/);
  });

  test('command and skill both specify all five HANDOFF.md sections', () => {
    for (const file of ['SKILL.md', '.claude/commands/handoff.md']) {
      const text = read(file);
      for (const s of SECTIONS) assert.ok(text.includes(s), `${file} is missing "${s}"`);
    }
  });

  test('command locates the script without ${CLAUDE_PLUGIN_ROOT}', () => {
    // Claude Code does not substitute ${CLAUDE_PLUGIN_ROOT} inside command
    // markdown, so the agent must be pointed at real install locations.
    for (const file of ['.claude/commands/handoff.md', 'SKILL.md']) {
      const text = read(file);
      assert.ok(!text.includes('CLAUDE_PLUGIN_ROOT'), `${file} still relies on CLAUDE_PLUGIN_ROOT`);
      assert.ok(text.includes('~/.claude/plugins/cache/*/agent-handoff/*/scripts/gather-context.js'), `${file} lacks the plugin cache path`);
      assert.ok(text.includes('~/.claude/skills/agent-handoff/scripts/gather-context.js'), `${file} lacks the skill path`);
    }
  });

  test('plugin metadata is valid and points at real files', () => {
    const plugin = JSON.parse(read('.claude-plugin/plugin.json'));
    const market = JSON.parse(read('.claude-plugin/marketplace.json'));
    const pkg = JSON.parse(read('package.json'));
    assert.equal(plugin.name, 'agent-handoff');
    for (const cmd of plugin.commands) assert.ok(fs.existsSync(path.join(REPO_ROOT, cmd)), `${cmd} not found`);
    assert.equal(market.plugins[0].name, plugin.name);
    assert.equal(plugin.version, pkg.version);
    assert.equal(market.plugins[0].version, pkg.version);
    assert.equal(ctxLib.VERSION, pkg.version);
    assert.match(read('SKILL.md'), new RegExp(`version: ${pkg.version.replace(/\./g, '\\.')}`));
  });

  test('.gitignore ignores .handoff-history/', () => {
    assert.match(read('.gitignore'), /^\.handoff-history\/$/m);
  });
});
