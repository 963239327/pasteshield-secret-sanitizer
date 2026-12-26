'use strict';
/**
 * Adds PasteShield to a repository's .vscode/extensions.json "recommendations", so VS Code (and Cursor, Windsurf,
 * VSCodium) offers the extension to every teammate who opens the repository (#146). Shared by the CLI (init-policy,
 * hook install --project) and the editor extension (Init Team Policy, Protect AI Coding Agents in this project).
 */
var fs = require('fs');
var path = require('path');

var EXTENSION_ID = 'craftleaf-studio.pasteshield-ai-secret-sanitizer';
var RELATIVE_FILE = path.join('.vscode', 'extensions.json');

function listed(list) {
  return Array.isArray(list) && list.some(function (id) { return String(id).toLowerCase() === EXTENSION_ID; });
}

/**
 * Returns { status, file }: 'created' or 'added' when it wrote the file; 'present' or 'unwanted' when the ID is already
 * listed in recommendations or unwantedRecommendations; 'unreadable' when the file is not plain JSON (comments, for
 * example) and was left as it is.
 */
function recommend(folder) {
  var file = path.join(folder, RELATIVE_FILE);
  if (!fs.existsSync(file)) {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, JSON.stringify({ recommendations: [EXTENSION_ID] }, null, 2) + '\n', 'utf8');
    return { status: 'created', file: file };
  }
  var config;
  try {
    config = JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch (_e) {
    config = null;
  }
  var plain = config && typeof config === 'object' && !Array.isArray(config) &&
    (config.recommendations === undefined || Array.isArray(config.recommendations));
  if (!plain) return { status: 'unreadable', file: file };
  if (listed(config.recommendations)) return { status: 'present', file: file };
  if (listed(config.unwantedRecommendations)) return { status: 'unwanted', file: file };
  config.recommendations = (config.recommendations || []).concat(EXTENSION_ID);
  fs.writeFileSync(file, JSON.stringify(config, null, 2) + '\n', 'utf8');
  return { status: 'added', file: file };
}

/** The one line to print for a result, or '' when nothing changed and nothing needs doing. */
function describe(result) {
  if (result.status === 'created' || result.status === 'added') {
    return 'Recommended the VS Code extension to teammates: ' + result.file;
  }
  if (result.status === 'unreadable') {
    return 'Left ' + result.file + ' unchanged (not plain JSON). To recommend PasteShield to teammates, add "' +
      EXTENSION_ID + '" to its "recommendations".';
  }
  return '';
}

module.exports = { EXTENSION_ID: EXTENSION_ID, recommend: recommend, describe: describe };
