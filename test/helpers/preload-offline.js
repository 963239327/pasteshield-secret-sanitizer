'use strict';

// Preloaded (`node --require`) into every CLI / MCP process the tests start: fetch is replaced by the
// fake Gumroad API, so no test can reach the real license server or any other host.
globalThis.fetch = require('./fake-gumroad').createFakeGumroad().fetch;
