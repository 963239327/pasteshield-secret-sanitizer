'use strict';

// In this repository the extension uses bin/editor-recommendation.js, which the CLI shares (#146). scripts/release.mjs
// replaces this file with a copy of it inside the packaged .vsix, so there is only one copy of the code.
module.exports = require('../bin/editor-recommendation.js');
