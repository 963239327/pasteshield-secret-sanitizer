'use strict';

// A fake Gumroad license API (POST /v2/licenses/verify) for tests. It never touches the network.
// It answers like Gumroad: it requires the canonical product_id of the requested permalink and
// only knows the license keys below.

var VERIFY_URL = 'https://api.gumroad.com/v2/licenses/verify';
var PRODUCT_IDS = {
  'pasteshield-pro': 'bZpK_yrf74s1q7yszWnN-g==',
  'craftleaf-all-access': '_ozQI3vwerYovvH_VYeHYw=='
};
var KEYS = {
  PRO: 'TEST-PRO-KEY-0001',
  ALL_ACCESS: 'TEST-ALL-ACCESS-KEY-0001',
  REFUNDED: 'TEST-REFUNDED-KEY-0001',
  UNKNOWN: 'TEST-UNKNOWN-KEY-0001'
};
var LICENSES = {};
LICENSES[KEYS.PRO] = { permalink: 'pasteshield-pro' };
LICENSES[KEYS.ALL_ACCESS] = { permalink: 'craftleaf-all-access' };
LICENSES[KEYS.REFUNDED] = { permalink: 'pasteshield-pro', refunded: true };

function createFakeGumroad() {
  var calls = [];
  async function fetch(url, init) {
    var form = new URLSearchParams(String((init && init.body) || ''));
    var call = {
      url: url,
      method: init && init.method,
      contentType: init && init.headers && init.headers['Content-Type'],
      form: Object.fromEntries(form)
    };
    calls.push(call);
    var permalink = form.get('product_permalink');
    var license = LICENSES[form.get('license_key')];
    var body;
    if (url !== VERIFY_URL || call.method !== 'POST' || form.get('product_id') !== PRODUCT_IDS[permalink]) {
      body = { success: false, message: 'Bad request' };
    } else if (!license || license.permalink !== permalink) {
      body = { success: false, message: 'That license does not exist for the provided product.' };
    } else {
      body = {
        success: true,
        uses: 0,
        purchase: {
          product_id: PRODUCT_IDS[permalink],
          permalink: permalink,
          refunded: Boolean(license.refunded),
          chargebacked: false,
          disputed: false
        }
      };
    }
    return { ok: body.success, status: body.success ? 200 : 404, json: async function () { return body; } };
  }
  return { fetch: fetch, calls: calls };
}

module.exports = { VERIFY_URL: VERIFY_URL, PRODUCT_IDS: PRODUCT_IDS, KEYS: KEYS, createFakeGumroad: createFakeGumroad };
