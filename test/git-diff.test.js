'use strict';

// The pre-commit gate and `scan --git-diff` against real git repositories, whose settings and file types used to hide
// added lines from them (#219, #220).

var test = require('node:test');
var assert = require('node:assert/strict');
var childProcess = require('node:child_process');
var fs = require('node:fs');
var path = require('node:path');

var h = require('./helpers/harness');
var GitDiff = require('../bin/git-diff');

var SCRATCH = h.scratchDir('git-diff');
var PASSWORD = 'Abcd3fgh!' + 'Jklm92';
var SECRET = 'NAME=app\nDB_PASSWORD=' + PASSWORD + '\n';
var CLEAN = 'NAME=app\nREGION=eu\n';
var ENV = { GIT_CONFIG_GLOBAL: path.join(SCRATCH, 'none'), GIT_CONFIG_NOSYSTEM: '1' };

function git(dir, args) {
  return childProcess.spawnSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.com'].concat(args),
    { cwd: dir, encoding: 'utf8', env: Object.assign({}, process.env, ENV) });
}

function run(dir) {
  return function (command) { return childProcess.execSync(command, { cwd: dir, stdio: ['ignore', 'pipe', 'pipe'] }); };
}

/** A repository with one commit and the gate installed. */
function repo(files) {
  var dir = fs.mkdtempSync(path.join(SCRATCH, 'repo-'));
  git(dir, ['init', '-q']);
  h.writeTree(dir, files);
  git(dir, ['add', '.']);
  assert.equal(git(dir, ['commit', '-qm', 'base']).status, 0);
  fs.writeFileSync(path.join(dir, '.git', 'hooks', 'pre-commit'),
    '#!/bin/sh\nexec "' + process.execPath + '" "' + h.CLI_PATH + '" pre-commit\n', { mode: 0o755 });
  return dir;
}

function utf16(text, encoding) {
  var bytes = Buffer.from('\ufeff' + text, 'utf16le');
  return encoding === 'be' ? bytes.swap16() : bytes;
}

test('a real commit with a password is stopped and a clean one passes, whatever the git settings are (#219)', function () {
  var tool = path.join(SCRATCH, 'side-by-side.sh');
  fs.writeFileSync(tool, '#!/bin/sh\necho "app.env --- Text"\necho "1 NAME=app    1 NAME=app"\n', { mode: 0o755 });
  var settings = [
    ['color.ui', 'always'], ['color.diff', 'always'], ['diff.external', tool], ['diff.external', '/nowhere/difft'],
    ['diff.noprefix', 'true'], ['diff.mnemonicPrefix', 'true'], ['diff.submodule', 'log']
  ];
  settings.forEach(function (setting) {
    var dir = repo({ 'app.env': 'NAME=app\n' });
    git(dir, ['config'].concat(setting));
    fs.writeFileSync(path.join(dir, 'app.env'), SECRET);
    var scan = h.runCli(['scan', '--git-diff'], { cwd: dir, env: ENV });
    assert.match(scan.stdout, /app\.env:2 {2}ENV_SECRET/, setting.join(' '));
    git(dir, ['add', '.']);
    var commit = git(dir, ['commit', '-m', 'x']);
    assert.equal(commit.status, 1, setting.join(' '));
    assert.match(commit.stdout + commit.stderr, /app\.env:2 {2}ENV_SECRET/);

    fs.writeFileSync(path.join(dir, 'app.env'), CLEAN);
    git(dir, ['add', '.']);
    assert.equal(git(dir, ['commit', '-m', 'x']).status, 0, 'clean: ' + setting.join(' '));
  });
});

test('a file git calls binary is read from git: by attribute (#219), or as UTF-16 (#220)', function () {
  [
    ['*.env -diff\n', SECRET, CLEAN],
    ['*.env binary\n', SECRET, CLEAN],
    ['', utf16(SECRET), utf16(CLEAN)],
    ['', utf16(SECRET, 'be'), utf16(CLEAN, 'be')]
  ].forEach(function (c, i) {
    var dir = repo({ '.gitattributes': c[0], 'app.env': 'NAME=app\n' });
    fs.writeFileSync(path.join(dir, 'app.env'), c[1]);
    fs.writeFileSync(path.join(dir, 'logo.png'), h.BINARY_HEAD);
    git(dir, ['add', '.']);
    var commit = git(dir, ['commit', '-m', 'x']);
    assert.equal(commit.status, 1, 'case ' + i);
    assert.match(commit.stdout + commit.stderr, /app\.env:2 {2}ENV_SECRET/);

    fs.writeFileSync(path.join(dir, 'app.env'), c[2]);
    git(dir, ['add', '.']);
    commit = git(dir, ['commit', '-m', 'x']);
    assert.equal(commit.status, 0, 'clean: case ' + i);
    assert.doesNotMatch(commit.stdout + commit.stderr, /Not read/, 'an image is no noise');
  });
});

test('a commit the gate cannot check in full does not pass (#219)', function () {
  var dir = repo({ 'a.txt': 'x\n' });
  h.writeTree(dir, { 'app.env': h.BINARY_HEAD, 'b.txt': 'read and clean\n' });
  git(dir, ['add', '.']);
  var commit = git(dir, ['commit', '-m', 'x']);
  assert.equal(commit.status, 1);
  assert.match(commit.stdout + commit.stderr, /app\.env: not readable as text/);
  assert.match(commit.stderr, /Commit stopped: part of it could not be checked/);
});

test('readGitDiff: only new lines of a binary file count; renames, deletions and files in the working tree (#219)', async function () {
  var dir = repo({
    '.gitattributes': '*.env -diff\n', 'kept.env': 'OLD=1\nB=2\n', 'moved.env': 'M=1\nN=2\nO=3\nP=4\n', 'gone.env': 'G=1\n', 'same.env': 'S=1\nS2=1\n',
    'was.env': h.BINARY_HEAD
  });
  git(dir, ['mv', 'moved.env', 'new name.env']);
  fs.appendFileSync(path.join(dir, 'new name.env'), 'Q=5\n');
  git(dir, ['rm', '-q', 'gone.env']);
  fs.writeFileSync(path.join(dir, 'same.env'), 'S=1\n');
  fs.writeFileSync(path.join(dir, 'was.env'), 'W=1');
  fs.writeFileSync(path.join(dir, 'zero.txt'), utf16('Z=1'));
  git(dir, ['add', '.']);
  fs.writeFileSync(path.join(dir, 'kept.env'), 'OLD=1\nNEW=3\nB=2\n');
  var diff = await GitDiff.readGitDiff(run(dir), 'HEAD', 'd');
  assert.equal(diff.empty, false);
  assert.deepEqual(diff.notRead, []);
  assert.deepEqual(diff.targets.sort(function (a, b) { return a.path < b.path ? -1 : 1; }), [
    { path: 'kept.env', content: 'NEW=3', lineNumbers: [2] },
    { path: 'new name.env', content: 'Q=5', lineNumbers: [5] },
    { path: 'was.env', content: 'W=1', lineNumbers: [1] },
    { path: 'zero.txt', content: 'Z=1', lineNumbers: [1] }
  ]);
  assert.equal((await GitDiff.readGitDiff(function () { return '\n'; }, '', 'd')).empty, true);
  var real = run(dir);
  diff = await GitDiff.readGitDiff(function (command) {
    if (/cat-file/.test(command)) throw new Error('bad object');
    return real(command);
  }, '--cached', 'd');
  assert.deepEqual(diff.notRead, ['new name.env: cannot be read', 'same.env: cannot be read', 'was.env: cannot be read', 'zero.txt: cannot be read']);
  assert.deepEqual((await GitDiff.readGitDiff(function () { return 'app.env --- Text\n'; }, 'HEAD', 'git-diff-HEAD')).notRead,
    ['git-diff-HEAD: not a diff PasteShield can read']);
});
