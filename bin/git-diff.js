'use strict';

/**
 * The added lines of a git diff, whatever the user's git settings are (#219). The CLI and the VS Code extension share
 * it. `git(command)` runs a command and returns its output, or a promise of it; what it throws reaches the caller.
 */
var fs = require('fs');
var path = require('path');
var PasteShieldCore = require('../sanitizer-core');

// Colours, an external tool such as difftastic, a textconv filter, `diff.submodule = log` and `diff.relative` all change
// what `git diff` prints. An older git ignores a `-c` setting it does not know, but stops at an unknown option.
var DIFF = 'git --no-pager -c diff.relative=false diff --no-color --no-ext-diff --no-textconv --submodule=short';
var NO_BLOB = /^0+$/;

function diffCommand(scope) {
  return (DIFF + ' ' + scope).trim();
}

/** The files git shows as "Binary files differ", from `git diff --raw --numstat -z`: `{ path, oldSha, newSha }`. */
function binaryFiles(listing) {
  var tokens = listing.split('\0');
  var changed = {};
  var binary = [];
  for (var i = 0; i < tokens.length; i++) {
    var raw = /^:\d+ \d+ (\w+) (\w+) ([A-Z])/.exec(tokens[i]);
    var counts = /^(\S+)\t(\S+)\t([^]*)$/.exec(tokens[i]);
    if (raw) {
      i += /[RC]/.test(raw[3]) ? 2 : 1;
      if (raw[3] !== 'D') changed[tokens[i]] = { path: tokens[i], oldSha: raw[1], newSha: raw[2] };
    } else if (counts) {
      var file = counts[3];
      if (!file) file = tokens[i += 2];
      if (counts[1] === '-' && changed[file]) binary.push(changed[file]);
    }
  }
  return binary;
}

/** The lines of `text` that `before` does not have, as a scan target. */
function newLines(file, text, before) {
  var known = {};
  before.split(/\r?\n/).forEach(function (line) { known['=' + line] = true; });
  var target = { path: file, content: '', lineNumbers: [] };
  target.content = text.split(/\r?\n/).filter(function (line, i) {
    if (known['=' + line]) return false;
    target.lineNumbers.push(i + 1);
    return true;
  }).join('\n');
  return target;
}

/**
 * Reads `git diff <scope>`: `{ empty, targets, notRead }`. A file git calls binary, because of its bytes (UTF-16) or a
 * `-diff` attribute, is read from git itself and compared line by line.
 */
async function readGitDiff(git, scope, label) {
  var diff = String(await git(diffCommand(scope)));
  var result = { empty: !diff.trim(), targets: PasteShieldCore.diffToScanTargets(diff, label), notRead: [] };
  if (result.empty) return result;
  if (!PasteShieldCore.parseUnifiedDiff(diff).length) result.notRead.push(label + ': not a diff PasteShield can read');
  if (!/^Binary files /m.test(diff)) return result;

  var files = binaryFiles(String(await git(diffCommand('--raw --no-abbrev --numstat -z ' + scope))));
  var top = '';
  for (var i = 0; i < files.length; i++) {
    var file = files[i];
    var bytes;
    try {
      if (NO_BLOB.test(file.newSha)) {
        top = top || String(await git('git rev-parse --show-toplevel')).trim();
        bytes = fs.readFileSync(path.join(top, file.path));
      } else {
        bytes = await git('git cat-file blob ' + file.newSha);
      }
    } catch (_e) {
      result.notRead.push(file.path + ': cannot be read');
      continue;
    }
    var text = PasteShieldCore.readText(bytes, file.path, result.notRead);
    if (text === null) continue;
    var before = NO_BLOB.test(file.oldSha) ? null : PasteShieldCore.decodeText(await git('git cat-file blob ' + file.oldSha));
    var target = newLines(file.path, text, before ? before.text : '');
    if (target.lineNumbers.length) result.targets.push(target);
  }
  return result;
}

module.exports = { diffCommand: diffCommand, readGitDiff: readGitDiff };
