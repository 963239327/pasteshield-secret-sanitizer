'use strict';

// Corpus for the context-gated entropy detector (#24): provider-less fake secrets in everyday shapes, and
// look-alike values that must stay readable. Every random value is generated at runtime from a fixed seed,
// so the repository holds no literal token (push protection stays quiet) and the numbers are reproducible.

function generator(seed) {
  var state = seed >>> 0;
  return function next() {
    state = (state + 0x6d2b79f5) >>> 0;
    var t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

var rand = generator(24);
var B62 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789';
var B64 = B62 + '+/';
var B64URL = B62 + '-_';
var HEX = '0123456789abcdef';
var UPPER36 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789';

function fake(alphabet, n) {
  var out = '';
  for (var i = 0; i < n; i++) out += alphabet.charAt(Math.floor(rand() * alphabet.length));
  return out;
}

function uuid() {
  var h = fake(HEX, 32);
  return [h.slice(0, 8), h.slice(8, 12), '4' + h.slice(13, 16), '8' + h.slice(17, 20), h.slice(20)].join('-');
}

var licenseKey = [fake(UPPER36, 5), fake(UPPER36, 5), fake(UPPER36, 5), fake(UPPER36, 5), fake(UPPER36, 5)].join('-');

// Each entry is the text before the secret, the fake secret, and the text after it.
function entry(before, secret, after) {
  return { line: before + secret + (after || ''), secret: secret };
}

var SECRETS = [
  entry('const client = new Client("', 'S' + fake(B62, 39), '");'),
  entry('mixpanel.init("', fake(HEX, 32), '");'),
  entry('{ "auth": "', fake(B64URL, 64), '" }'),
  entry('passphrase: "', 'violet-anchor-Moss-42!', '"'),
  entry('export MAPBOX=', fake(B62, 48)),
  entry('DATADOG_API=', fake(HEX, 32)),
  entry('X-Auth: ', fake(B62, 32)),
  entry('X-Partner-Access: ', fake(B64URL, 40)),
  entry('const key = "', fake(B64, 42) + '==', '";'),
  entry('curl -H "X-Session: ', fake(B62, 36), '" https://api.example.com/v1/me'),
  entry('sdk.configure({ token: process.env.SDK_TOKEN || "', fake(B62, 30), '" });'),
  entry('credentials: "', fake(B64, 40), '"'),
  entry('"dsn": "', fake(HEX, 40), '"'),
  entry('analytics.load("', fake(B62, 32), '");'),
  entry('Authorization: Token ', fake(HEX, 40)),
  entry('svc = Service(api="', fake(B62, 28), '", region="eu-west-1")'),
  entry('  access: ', fake(B64URL, 43)),
  entry('cfg := Config{Bearer: "', fake(B62, 26), '"}'),
  entry('license_key = "', licenseKey, '"'),
  entry('ws.send(JSON.stringify({ type: "hello", session: "', fake(B64URL, 32), '" }));'),
  entry('{"pk": "', fake(B62, 32), '"}'),
  entry('private static final String SIGNATURE = "', fake(B64, 28), '";'),
  entry('docker login -u ci -p ', fake(B62, 32), ' registry.example.com'),
  entry('ALGOLIA_ADMIN=', fake(HEX, 32))
];

var LOOKALIKES = [
  '"integrity": "sha512-' + fake(B64, 86) + '=="',
  '  resolved "https://registry.yarnpkg.com/left-pad/-/left-pad-1.3.0.tgz#' + fake(HEX, 40) + '"',
  '  integrity sha512-' + fake(B64, 86) + '==',
  'commit ' + fake(HEX, 40),
  '"id": "' + uuid() + '"',
  'image: nginx@sha256:' + fake(HEX, 64),
  '"digest": "sha256:' + fake(HEX, 64) + '"',
  '<img src="data:image/png;base64,' + fake(B64, 120) + '">',
  'const handleUserProfileSettingsChange = useCallback(onChange, []);',
  'if (process.env.REACT_APP_FEATURE_FLAG_CHECKOUT_V2 === "enabled") start();',
  'import { createApi } from "@reduxjs/toolkit/dist/query/react";',
  'color: #1a2b3c; background-color: "rgba(12, 34, 56, 0.5)";',
  '"version": "1.2.10-beta.3+build.20261212"',
  'var e="ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";function t(n){return e.charAt(n)}',
  '"main.js": "/static/js/main.4f9c1a2b.chunk.js", "runtime": "runtime-main.7e3d5f60a1b2c3d4.js"',
  'See https://github.com/acme/app/commit/' + fake(HEX, 40) + ' for the fix.',
  'expect(sha256("abc")).toBe("' + fake(HEX, 64) + '");',
  'const file = "/Users/dev/projects/app/src/components/Button2.tsx";',
  'package com.example.payments2.internal.service;',
  'throw new TypeError("ERR_INVALID_ARG_TYPE_FOR_STREAM_2");',
  '"createdAt": "2026-12-12T20:57:07.602Z"',
  '"build": "tsc -p tsconfig.build.json && vite build --mode production"',
  '      - uses: actions/checkout@' + fake(HEX, 40),
  'slug: how-to-rotate-your-api-keys-safely-2026',
  'require github.com/aws/aws-sdk-go-v2/service/s3 v1.47.3',
  '<li key="user-profile-avatar-2" className="Button_primary__3xK9a">',
  '//# sourceMappingURL=main.4f9c1a2b7e3d5f60.js.map',
  'resourceVersion: "123456789012345678901"',
  'const ALPHABET_URL_SAFE = "0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz-_";',
  'Merge: 1a2b3c4 5d6e7f8'
];

module.exports = { SECRETS: SECRETS, LOOKALIKES: LOOKALIKES };
