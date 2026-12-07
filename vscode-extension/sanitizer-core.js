'use strict';

// In this repository the extension uses the root sanitizer-core.js. scripts/build-release.mjs replaces
// this file with a copy of the core inside the packaged .vsix, so there is only one copy of the code.
module.exports = require('../sanitizer-core.js');
