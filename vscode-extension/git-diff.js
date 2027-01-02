'use strict';

// In this repository the extension uses bin/git-diff.js, which the CLI shares (#219). scripts/release.mjs replaces this
// file with a copy of it inside the packaged .vsix, next to a copy of sanitizer-core.js.
module.exports = require('../bin/git-diff.js');
