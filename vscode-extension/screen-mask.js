'use strict';

// Hide secrets on screen (#161): secret values in .env and credential files are drawn as dots. The ranges come from
// the free detector of sanitizer-core (a fresh vault, no licence, no custom rules), so a Pro key changes nothing here.

var path = require('path');
var PasteShieldCore = require('./sanitizer-core');

var CREDENTIAL_FILE_RE = /^(?:\.env.*|\.npmrc|\.pypirc|credentials|.+\.tfvars|secrets.*\.(?:ya?ml|json)|appsettings.*\.json|docker-compose.*\.ya?ml)$/i;
var DOTS = '••••••••';
// Whole documents up to this size; larger ones are scanned around the visible lines only (~1 ms per 300 lines).
var FULL_SCAN_LIMIT = 512 * 1024;
var WINDOW_MARGIN_LINES = 300;
var EDIT_DELAY_MS = 150;

function isCredentialFile(fileName) {
  return CREDENTIAL_FILE_RE.test(path.basename(String(fileName || '')));
}

function settings(vscode) {
  var cfg = vscode.workspace.getConfiguration('pasteshield');
  return { enabled: cfg.get('hideOnScreen.enabled', true), allFiles: cfg.get('hideOnScreen.allFiles', false) };
}

function shouldMask(document, s) {
  return s.enabled && (s.allFiles || isCredentialFile(document.fileName));
}

/** Pushes [start, end) for each line of a range, so every line of a multi-line key shows its own dots. */
function pushPerLine(ranges, text, start, end) {
  var at = start;
  while (at < end) {
    var nl = text.indexOf('\n', at);
    var lineEnd = nl === -1 || nl >= end ? end : nl;
    var segEnd = lineEnd > at && text[lineEnd - 1] === '\r' ? lineEnd - 1 : lineEnd;
    if (segEnd > at) ranges.push([at, segEnd]);
    at = lineEnd + 1;
  }
}

/** Value side of a line: after the first '=' or ':', else the whole line. */
function valueSide(text, lineStart, lineEnd) {
  var line = text.slice(lineStart, lineEnd);
  var sep = line.search(/[=:]/);
  return sep === -1 ? lineStart : lineStart + sep + 1;
}

function eachLine(text, fn) {
  for (var start = 0; start <= text.length;) {
    var nl = text.indexOf('\n', start);
    var end = nl === -1 ? text.length : nl;
    fn(start, end);
    start = end + 1;
  }
}

/**
 * A value the vault holds but that is not in the text verbatim fails closed: the line it was on in the sanitized
 * text is found by the text before the placeholder and masked from there; with no such line, every line's value side.
 */
function fallbackRanges(text, sanitized, placeholder, ranges) {
  var idx = sanitized.indexOf(placeholder);
  var prefix = sanitized.slice(sanitized.lastIndexOf('\n', idx) + 1, idx);
  var found = false;
  if (prefix.trim()) {
    eachLine(text, function (start, end) {
      if (text.slice(start, end).indexOf(prefix) === 0) {
        found = true;
        pushPerLine(ranges, text, start + prefix.length, end);
      }
    });
  }
  if (found) return;
  eachLine(text, function (start, end) {
    pushPerLine(ranges, text, valueSide(text, start, end), end);
  });
}

/**
 * [start, end) of each value the sanitizer replaced, found by walking the sanitized text beside the original: the text
 * between placeholders and every value must match exactly, else null. A string that equals a value elsewhere in the
 * file (a service name, a key) is not a secret and stays visible.
 */
function replacedRanges(text, res, tokenToSecret) {
  var used = new Set(res.placeholdersUsed);
  var ranges = [];
  var at = 0;
  var exact = res.sanitizedText.split(/(<[A-Z0-9_]+_\d+>)/).every(function (part) {
    var isValue = used.has(part);
    var original = isValue ? tokenToSecret[part] : part;
    if (isValue && !original || !text.startsWith(original, at)) return false;
    if (isValue) ranges.push([at, at + original.length]);
    at += original.length;
    return true;
  });
  return exact && at === text.length ? ranges : null;
}

/** Fail closed when the walk does not match: every occurrence of every value, and fallbackRanges for the rest. */
function everyOccurrence(text, res, tokenToSecret) {
  var ranges = [];
  res.placeholdersUsed.forEach(function (placeholder) {
    var value = tokenToSecret[placeholder];
    var at = value ? text.indexOf(value) : -1;
    if (at === -1) {
      fallbackRanges(text, res.sanitizedText, placeholder, ranges);
      return;
    }
    for (; at !== -1; at = text.indexOf(value, at + value.length)) pushPerLine(ranges, text, at, at + value.length);
  });
  ranges.sort(function (a, b) { return a[0] - b[0]; });
  var merged = [];
  ranges.forEach(function (r) {
    var last = merged[merged.length - 1];
    if (last && r[0] <= last[1]) last[1] = Math.max(last[1], r[1]);
    else merged.push([r[0], r[1]]);
  });
  return merged;
}

/** Sorted, disjoint [start, end) offsets of every secret value in `text`. */
function findSecretRanges(text, createVault) {
  var vault = (createVault || function () { return new PasteShieldCore.SessionVault(); })();
  var res = vault.sanitize(text);
  var replaced = replacedRanges(text, res, vault.tokenToSecret);
  if (!replaced) return everyOccurrence(text, res, vault.tokenToSecret);
  var ranges = [];
  replaced.forEach(function (r) { pushPerLine(ranges, text, r[0], r[1]); });
  return ranges;
}

/** Offsets of the lines from `firstLine - margin` to `lastLine + margin`, snapped to line starts and ends. */
function lineWindow(text, firstLine, lastLine, margin) {
  var from = Math.max(0, firstLine - margin);
  var to = lastLine + margin;
  var start = 0;
  var line = 0;
  for (; line < from; line++) start = text.indexOf('\n', start) + 1;
  var end = start;
  for (; line <= to; line++) {
    var nl = text.indexOf('\n', end);
    if (nl === -1) return { start: start, end: text.length };
    end = nl + 1;
  }
  return { start: start, end: end - 1 };
}

/** Ranges for an editor: the whole document when small, else the visible lines with a margin. */
function rangesForEditor(editor, opts) {
  var text = editor.document.getText();
  var limit = opts.fullScanLimit;
  if (text.length <= limit) return findSecretRanges(text, opts.createVault);
  var visible = editor.visibleRanges;
  var first = Math.min.apply(null, visible.map(function (r) { return r.start.line; }));
  var last = Math.max.apply(null, visible.map(function (r) { return r.end.line; }));
  var win = lineWindow(text, first, last, opts.margin);
  return findSecretRanges(text.slice(win.start, win.end), opts.createVault).map(function (r) {
    return [r[0] + win.start, r[1] + win.start];
  });
}

/**
 * Starts masking in `vscode`'s visible editors. Returns { refresh, toggle, enabled }. Editors are masked at once on
 * activation and when they become visible; only edits wait `editDelay` ms.
 */
function register(vscode, context, opts) {
  opts = Object.assign({ fullScanLimit: FULL_SCAN_LIMIT, margin: WINDOW_MARGIN_LINES, editDelay: EDIT_DELAY_MS }, opts);
  var decoration = vscode.window.createTextEditorDecorationType({
    opacity: '0',
    color: 'transparent',
    before: { contentText: DOTS, color: new vscode.ThemeColor('editorCodeLens.foreground') }
  });
  var timers = new Map();

  function apply(editor) {
    var s = settings(vscode);
    if (!shouldMask(editor.document, s)) {
      editor.setDecorations(decoration, []);
      return;
    }
    var doc = editor.document;
    editor.setDecorations(decoration, rangesForEditor(editor, opts).map(function (r) {
      return new vscode.Range(doc.positionAt(r[0]), doc.positionAt(r[1]));
    }));
  }

  function refresh() {
    vscode.window.visibleTextEditors.forEach(apply);
  }

  function onEdit(event) {
    var doc = event.document;
    clearTimeout(timers.get(doc));
    timers.set(doc, setTimeout(function () {
      timers.delete(doc);
      vscode.window.visibleTextEditors.forEach(function (editor) {
        if (editor.document === doc) apply(editor);
      });
    }, opts.editDelay));
  }

  context.subscriptions.push(
    decoration,
    vscode.window.onDidChangeVisibleTextEditors(function (editors) { editors.forEach(apply); }),
    vscode.window.onDidChangeTextEditorVisibleRanges(function (event) {
      if (event.textEditor.document.getText().length > opts.fullScanLimit) apply(event.textEditor);
    }),
    vscode.workspace.onDidChangeTextDocument(onEdit),
    vscode.workspace.onDidChangeConfiguration(function (event) {
      if (event.affectsConfiguration('pasteshield.hideOnScreen')) refresh();
    }),
    { dispose: function () { timers.forEach(clearTimeout); timers.clear(); } }
  );
  refresh();

  return {
    refresh: refresh,
    enabled: function () { return settings(vscode).enabled; },
    toggle: async function () {
      var cfg = vscode.workspace.getConfiguration('pasteshield');
      // a workspace value overrides the user setting, so change the one in effect and report what is in effect after
      var inWorkspace = cfg.inspect('hideOnScreen.enabled').workspaceValue !== undefined;
      await cfg.update('hideOnScreen.enabled', !settings(vscode).enabled,
        inWorkspace ? vscode.ConfigurationTarget.Workspace : vscode.ConfigurationTarget.Global);
      return settings(vscode).enabled;
    }
  };
}

module.exports = {
  DOTS: DOTS,
  isCredentialFile: isCredentialFile,
  findSecretRanges: findSecretRanges,
  lineWindow: lineWindow,
  register: register
};
