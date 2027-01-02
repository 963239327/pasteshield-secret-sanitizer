/**
 * PasteShield Core — Reversible AI Prompt Secret Sanitizer & Local Redaction Engine
 * Zero-dependency universal module compatible with:
 *   - VS Code / Cursor Node.js Extension Host (CommonJS)
 *   - macOS JavaScriptCore (`jsc`) CLI unit tests
 *   - Browser static live playground (`window.PasteShieldCore`)
 *
 * 100% local in-memory processing. Zero network calls, zero telemetry.
 */
(function (root) {
  'use strict';

  var GUMROAD_VERIFY_URL = 'https://api.gumroad.com/v2/licenses/verify';
  var GUMROAD_PRODUCT_IDS = {
    'pasteshield-pro': 'bZpK_yrf74s1q7yszWnN-g==',
    'craftleaf-all-access': '_ozQI3vwerYovvH_VYeHYw=='
  };
  var ALLOWED_PREFIXES = ['SHIELDPRO', 'STUDIOALL'];
  var verifiedVaultMap = typeof WeakMap === 'function' ? new WeakMap() : null;
  var PLACEHOLDER_EXACT_RE = /^<[A-Z][A-Z0-9_]{1,40}_[1-9]\d*>$/;
  // The placeholder as restore reads it: plain, and as XML, a URL, JSON and Markdown source write it (#212).
  // browser-extension/src/page-clipboard.js has a copy: it runs in the page, without this file.
  var RESTORABLE_SOURCE = ['\\\\<@\\\\>', '<@>', '&lt;@&gt;', '%3[Cc]@%3[Ee]', '\\\\u003[Cc]@\\\\u003[Ee]'].join('|')
    .replace(/@/g, '[A-Z](?:[A-Z0-9]|\\\\?_){1,40}\\\\?_[1-9]\\d*');
  var RESTORABLE_RE = new RegExp(RESTORABLE_SOURCE);

  var IGNORED_ENV_VALUES = {
    'true': true,
    'false': true,
    'null': true,
    'none': true,
    'undefined': true,
    'changeme': true,
    'password': true,
    'secret': true,
    'example': true,
    'redacted': true,
    'your_api_key': true,
    'your_api_key_here': true,
    'your_secret_here': true,
    'replace_me': true,
    'todo': true,
    // Type names after `secret:` in TypeScript, Rust or pydantic code (#33)
    'string': true,
    'number': true,
    'boolean': true,
    'object': true,
    'unknown': true,
    'bigint': true,
    'symbol': true,
    'buffer': true,
    'secretstr': true,
    'optional': true
  };
  // The words that name a secret, in one place (#173). A stem counts anywhere in a key, an ending only as its last
  // word, so max_tokens, compass and BYPASS_MODE stay. The rules ignore case, so `dbPass` needs its own
  // case-sensitive ending; those copies run only on text that holds one (CAMEL_KEY_RE).
  var SECRET_STEMS = 'SECRET|PASSWORD|PASSPHRASE|PASSWD|PWD|API[_-]?KEY|PRIVATE[_-]?KEY|ACCESS[_-]?KEY|AUTH[_-]?TOKEN|' +
    'SIGNING[_-]?KEY|ENCRYPTION[_-]?KEY|MASTER[_-]?KEY';
  var SECRET_ENDINGS = 'TOKEN|PASSCODE|JWT[_-]?KEY|(?<![A-Za-z])(?:PASS|PW|PSK)';
  var CAMEL_ENDINGS = '(?<=[a-z])(?:Pass|PASS|Pw|PW|Psk|PSK)';
  var CAMEL_KEY_RE = /[a-z]P(?:ass|ASS|w|W|sk|SK)(?![A-Za-z])/;
  // a name given as a value (`name: DB_PASSWORD`, <add key="ApiKey">) must end in one of these
  var SECRET_NAME_ENDINGS = SECRET_STEMS + '|SECRET[_.-]?KEY(?:[_-]?BASE)?|' + SECRET_ENDINGS;
  // The same names in Chinese and the word for a password in other languages (#201)
  var LOCAL_PASSWORDS = '密码|密碼|口令|passwort|kennwort|contrase(?:ñ|n\u0303|n)a|mot[ \\t]de[ \\t]passe|senha|パスワード|비밀번호|пароль';
  var LOCAL_KEYS = '密钥|密匙|密鑰|私钥|私鑰|令牌|权杖|權杖|授权码|授權碼';
  var LOCAL_NAMES = LOCAL_PASSWORDS + '|' + LOCAL_KEYS;
  var LOCAL_PASSWORD_RE = new RegExp('^(?:' + LOCAL_PASSWORDS + ')$', 'i');
  // Code that reads a secret instead of holding one (#33): generic types and environment-variable lookups.
  var CODE_REFERENCE_RE = /^(?:[A-Z]\w*<[\w.<>,[\]]+>\??|(?:process\.env|import\.meta\.env|Deno\.env|os\.environ)\b.*|(?:os\.getenv|System\.getenv|getenv|ENV\.fetch)\(.*)$/;

  // Provider tokens with a fixed, documented prefix (#18). Bounded so they never match inside a longer word;
  // Telegram bot tokens may follow "bot" in an API URL, so they only need a non-digit before them.
  var MIXED = '(?=[\\w-]*[\\dA-Z])'; // a digit or a capital, so snake_case and kebab-case names stay
  var PROVIDER_TOKEN_RE = new RegExp([
    'https?://[0-9a-f]{32}(?::[0-9a-f]{32})?@[A-Za-z0-9.-]+/\\d+', // Sentry DSN (its key@host looks like an email)
    'gl(?:pat|dt|rt|ptt)-[A-Za-z0-9_-]{20,}', // GitLab personal, deploy, runner, pipeline trigger
    'hf_[A-Za-z0-9]{30,}', // Hugging Face
    'gsk_[A-Za-z0-9]{40,}', // Groq
    'xai-[A-Za-z0-9]{40,}', // xAI
    'r8_[A-Za-z0-9]{30,}', // Replicate
    'pplx-[A-Za-z0-9]{40,}', // Perplexity
    'shp(?:at|ss|ca|pa)_[a-fA-F0-9]{32}', // Shopify
    'do[opr]_v1_[a-f0-9]{64}', // DigitalOcean
    'lin_api_[A-Za-z0-9]{32,}', // Linear
    'ntn_[A-Za-z0-9]{40,}', // Notion
    'sb_secret_[A-Za-z0-9_-]{20,}|sbp_[a-f0-9]{40}', // Supabase secret key, personal access token
    'dp\\.(?:pt|st|sa|ct|scim|audit)\\.[A-Za-z0-9]{40,}', // Doppler
    'sntry[su]_[A-Za-z0-9+/=_]{40,}', // Sentry auth tokens
    'SK[0-9a-f]{32}', // Twilio API key
    '[MNO][A-Za-z0-9_-]{23,25}\\.[A-Za-z0-9_-]{6}\\.[A-Za-z0-9_-]{27,38}', // Discord bot token
    'key-[0-9a-f]{32}', // Mailgun
    'ATATT[A-Za-z0-9_=-]{100,}', // Atlassian API token
    'dapi[a-f0-9]{32}(?:-\\d)?', // Databricks
    'PMAK-[a-f0-9]{24}-[a-f0-9]{34}', // Postman
    // Cloud and infrastructure (#184). Where the prefix is short, the exact length or MIXED keeps identifiers out.
    'GOCSPX-[A-Za-z0-9_-]{20,}', // Google OAuth client secret
    'ya29\\.[A-Za-z0-9._-]{19,}[A-Za-z0-9_-]|1//0[A-Za-z0-9_-]{30,}', // Google access and refresh tokens
    'hv[sbr]\\.' + MIXED + '[A-Za-z0-9_-]{20,}', // HashiCorp Vault service, batch, recovery
    '[A-Za-z0-9]{14}\\.atlasv1\\.[A-Za-z0-9_-]{50,}', // Terraform Cloud
    'pul-[a-f0-9]{40}', // Pulumi
    'dckr_[po]at_[A-Za-z0-9_-]{20,}', // Docker Hub
    'fo1_' + MIXED + '[A-Za-z0-9_-]{35,}|fm(?:1[ar]|2)_[A-Za-z0-9+/=_-]{60,}', // Fly.io
    'HRKU-[A-Za-z0-9_-]{30,}', // Heroku
    'nf[pcoub]_[A-Za-z0-9]{36,}', // Netlify
    '[A-Za-z0-9_~.-]{3}\\dQ~[A-Za-z0-9_~.-]{30,33}[A-Za-z0-9_~-]', // Azure (Entra) client secret
    'ABSK[A-Za-z0-9+/]{80,}={0,2}|bedrock-api-key-[A-Za-z0-9+/]{80,}={0,2}', // Amazon Bedrock
    'pscale_(?:pw|tkn|oauth)_[A-Za-z0-9_.=-]{30,}[A-Za-z0-9_=-]', // PlanetScale
    'vercel_blob_rw_[A-Za-z0-9_]{30,}', // Vercel Blob
    // CI, packages, monitoring
    'bkua_[A-Za-z0-9]{32,}', // Buildkite
    'CCI(?:PAT|PRJ)_[A-Za-z0-9_]{40,}', // CircleCI
    'rubygems_[a-f0-9]{48}', // RubyGems
    'snyk_[us]at\\.[A-Za-z0-9_.-]{40,}[A-Za-z0-9_-]', // Snyk
    'glsa_[A-Za-z0-9]{32}_[A-Fa-f0-9]{8}|glc_' + MIXED + '[A-Za-z0-9+/]{32,}={0,3}', // Grafana service account, Cloud
    'NRAK-[A-Z0-9]{27}', // New Relic
    'dt0[a-z]\\d{2}\\.[A-Za-z0-9]{24}\\.[A-Za-z0-9]{64}', // Dynatrace
    'phx_' + MIXED + '[A-Za-z0-9]{32,}', // PostHog personal key (phc_ is public)
    // AI
    'nvapi-' + MIXED + '[A-Za-z0-9_-]{40,}', // NVIDIA
    'tvly-' + MIXED + '[A-Za-z0-9_-]{28,}', // Tavily
    'lsv2_(?:pt|sk)_[A-Za-z0-9_]{32,}', // LangSmith
    'fc-[a-f0-9]{32}', // Firecrawl
    'sk_[a-f0-9]{48}', // ElevenLabs
    // Apps, payments, keys
    '(?:xapp|xoxe)-\\d-[A-Za-z0-9-]{40,}', // Slack app-level and refresh tokens
    'sq0(?:atp|csp)-[A-Za-z0-9_-]{22,}|EAAA' + MIXED + '[A-Za-z0-9_-]{60}', // Square
    'EAA[A-Z]' + MIXED + '[A-Za-z0-9]{90,}', // Facebook
    'pat[A-Za-z0-9]{14}\\.[a-f0-9]{64}', // Airtable
    '[0-2]/\\d{10,20}(?:/\\d{10,20})?:[a-f0-9]{32}', // Asana
    'figd_' + MIXED + '[A-Za-z0-9_-]{36,}', // Figma
    'CFPAT-[A-Za-z0-9_-]{40,}', // Contentful
    're_' + MIXED + '[A-Za-z0-9]{8,9}_[A-Za-z0-9]{20,30}', // Resend
    'sk\\.eyJ[A-Za-z0-9_-]{20,}\\.[A-Za-z0-9_-]{20,}', // Mapbox secret token (pk. is public)
    'ops_eyJ[A-Za-z0-9_-]{60,}={0,2}', // 1Password service account
    'AGE-SECRET-KEY-(?:PQ-)?1[0-9A-Z]{58,}' // age
  ].map(function (src) {
    return '(?<![A-Za-z0-9_-])(?:' + src + ')(?![A-Za-z0-9_-])';
  }).concat('(?<!\\d)\\d{8,10}:AA[A-Za-z0-9_-]{33}(?![A-Za-z0-9_-])').join('|'), 'g'); // + Telegram bot token

  var CATEGORY_SEVERITY = {
    PRIVATE_KEY_BLOCK: 'CRITICAL',
    AZURE_CONN_STR: 'CRITICAL',
    DB_URI: 'CRITICAL',
    URL_PASSWORD: 'CRITICAL',
    WEBHOOK_URL: 'CRITICAL',
    HTTP_AUTH: 'CRITICAL',
    CLI_PASSWORD: 'CRITICAL',
    OPENAI_KEY: 'CRITICAL',
    AWS_ACCESS_KEY: 'CRITICAL',
    GITHUB_TOKEN: 'CRITICAL',
    BEARER_JWT: 'HIGH',
    ENV_SECRET: 'HIGH',
    COMPANY_DOMAIN: 'HIGH',
    INTERNAL_IP: 'MEDIUM',
    EMAIL: 'MEDIUM',
    CARD_NUMBER: 'HIGH',
    IBAN: 'HIGH',
    SSN: 'HIGH',
    PHONE: 'MEDIUM',
    NAME: 'MEDIUM'
  };

  // Personal data (#90): every rule is checked beyond its shape, so ids, versions and order numbers stay readable.
  function luhnValid(digits) {
    var sum = 0;
    for (var i = digits.length - 1, dbl = false; i >= 0; i--, dbl = !dbl) {
      var d = digits.charCodeAt(i) - 48;
      if (dbl) d = d > 4 ? d * 2 - 9 : d * 2;
      sum += d;
    }
    return sum % 10 === 0;
  }

  // Issuer ranges and lengths: Visa, Mastercard, Amex, Discover, UnionPay, JCB, Diners.
  function isCardNumber(digits) {
    var n = digits.length;
    var p2 = Number(digits.slice(0, 2));
    var p3 = Number(digits.slice(0, 3));
    var p4 = Number(digits.slice(0, 4));
    var issued =
      (digits.charAt(0) === '4' && (n === 13 || n === 16 || n === 19)) ||
      (((p2 >= 51 && p2 <= 55) || (p4 >= 2221 && p4 <= 2720)) && n === 16) ||
      ((p2 === 34 || p2 === 37) && n === 15) ||
      ((p4 === 6011 || p2 === 65 || (p3 >= 644 && p3 <= 649) || p2 === 62 || (p4 >= 3528 && p4 <= 3589)) && n >= 16) ||
      ((p2 === 36 || p2 === 38 || p2 === 39 || (p3 >= 300 && p3 <= 305)) && n >= 14);
    return issued && luhnValid(digits);
  }

  var IBAN_LENGTHS = {
    AD: 24, AE: 23, AL: 28, AT: 20, AZ: 28, BA: 20, BE: 16, BG: 22, BH: 22, BR: 29, BY: 28, CH: 21, CR: 22, CY: 28,
    CZ: 24, DE: 22, DK: 18, DO: 28, EE: 20, EG: 29, ES: 24, FI: 18, FO: 18, FR: 27, GB: 22, GE: 22, GI: 23, GL: 18,
    GR: 27, GT: 28, HR: 21, HU: 28, IE: 22, IL: 23, IQ: 23, IS: 26, IT: 27, JO: 30, KW: 30, KZ: 20, LB: 28, LC: 32,
    LI: 21, LT: 20, LU: 20, LV: 21, MC: 27, MD: 24, ME: 22, MK: 19, MR: 27, MT: 31, MU: 30, NL: 18, NO: 15, PK: 24,
    PL: 28, PS: 29, PT: 25, QA: 29, RO: 24, RS: 22, SA: 24, SC: 31, SE: 24, SI: 19, SK: 24, SM: 27, ST: 25, SV: 28,
    TL: 23, TN: 24, TR: 26, UA: 29, VA: 22, VG: 24, XK: 20
  };

  // ISO 13616: the country's length, then mod 97 of the rearranged number is 1.
  function isIban(compact) {
    if (IBAN_LENGTHS[compact.slice(0, 2)] !== compact.length) return false;
    var moved = compact.slice(4) + compact.slice(0, 4);
    var rest = 0;
    for (var i = 0; i < moved.length; i++) {
      var val = parseInt(moved.charAt(i), 36);
      rest = (val > 9 ? rest * 100 + val : rest * 10 + val) % 97;
    }
    return rest === 1;
  }

  // The SSA never issues area 000, 666 or 900-999, group 00 or serial 0000.
  function isSsn(area, group, serial) {
    return area !== '000' && area !== '666' && area.charAt(0) !== '9' && group !== '00' && serial !== '0000';
  }

  // A match must not continue a longer word, number, path or version on either side.
  // A comma after it ends a CSV field (#96): a 13-19 digit run or an IBAN cannot be part of a thousands group.
  function standsAlone(whole, offset, length) {
    var before = whole.charAt(offset - 1);
    var after = whole.slice(offset + length, offset + length + 2);
    return !/[\w.\/+-]/.test(before) && !/^(?:\w|[.\/-]\w)/.test(after);
  }

  function normalizeLicenseKey(raw) {
    return String(raw || '').trim();
  }

  function encodeGumroadBody(permalink, trimmedKey) {
    /* node:coverage ignore next 2 */ // both permalinks verified below have a product_id, so these fallbacks never run
    var pid = GUMROAD_PRODUCT_IDS[permalink] || '';
    return (pid ? 'product_id=' + encodeURIComponent(pid) + '&' : '') +
      'product_permalink=' + encodeURIComponent(permalink) +
      '&license_key=' + encodeURIComponent(trimmedKey) +
      '&increment_uses_count=false';
  }

  async function verifyGumroadPermalink(permalink, trimmedKey) {
    /* node:coverage ignore next */ // both permalinks verified have a product_id, so the fallback never runs
    var expectedPid = GUMROAD_PRODUCT_IDS[permalink] || '';
    var resp = await fetch(GUMROAD_VERIFY_URL, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: encodeGumroadBody(permalink, trimmedKey)
    });
    var data = await resp.json();
    if (data && data.success === true) {
      var p = data.purchase || null;
      if (p && (p.refunded || p.chargebacked || p.disputed)) {
        return { valid: false, reason: 'refunded' };
      }
      if (p && p.product_id && expectedPid && String(p.product_id) !== String(expectedPid)) {
        return { valid: false, reason: 'invalid' };
      }
      if (p && (!p.product_id || !expectedPid) && p.permalink && String(p.permalink) !== String(permalink)) {
        return { valid: false, reason: 'invalid' };
      }
      return { valid: true };
    }
    return { valid: false, reason: 'invalid' };
  }

  /**
   * Synchronous offline key checks are permanently disabled (#4, #22).
   * Call `await vault.verifyGumroadLicense(rawKey)` to verify against Gumroad.
   */
  function verifyLicenseKey(rawKey) {
    var key = normalizeLicenseKey(rawKey);
    if (!key) return { valid: false, reason: 'empty' };
    return { valid: false, reason: 'gumroad_verification_required' };
  }

  function sanitizeCategoryName(rawName, fallback) {
    /* node:coverage ignore next */ // every caller passes a non-empty name
    var cleaned = String(rawName || '')
      .trim()
      .toUpperCase()
      .replace(/[^A-Z0-9_]+/g, '_')
      .replace(/^_+|_+$/g, '');
    if (!cleaned || !/^[A-Z]/.test(cleaned)) {
      /* node:coverage ignore next */ // every caller passes a fallback
      cleaned = fallback || 'CUSTOM_SECRET';
    }
    return cleaned.slice(0, 32);
  }

  function escapeRegex(literal) {
    return String(literal).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  }

  function hasExistingPlaceholder(str) {
    /* node:coverage ignore next */ // callers only pass non-empty matches
    if (!str) return false;
    return RESTORABLE_RE.test(str);
  }

  // A value that starts with '$' and is made only of references (#174): `$NAME`, `${…}`, `$(…)`, `$env:NAME`, `$obj->prop`,
  // also joined by punctuation and plain words (`$DB_PASS-suffix`). `$ummer2026!Prod` is a password.
  var REFERENCE = '\\$\\$?(?:(?:env|script|global|local|private|using|variable):)?(?:[A-Za-z_]\\w*|\\d)' +
    '(?:(?:\\??->|::|\\?\\.|\\.)\\$?[A-Za-z_]\\w*|\\[[^\\]]*\\]?|\\{[^{}]*\\}?)*';
  var REFERENCES_RE = new RegExp('^' + REFERENCE + '(?:' + REFERENCE + '|\\$[{(].*|(?:[/:._-]|\\\\[nrt])+(?:\\w+|(?=\\$)|$)|[,;](?=\\$))*$');
  var CRYPT_HASH_RE = /^\$(?:1|2[abxy]?|5|6|7|y|gy|md5|sha1|apr1|argon2(?:id|i|d)|scrypt|pbkdf2[\w-]*|bcrypt[\w-]*|P|H|S)\$/;
  function isShellReference(val) {
    if (val.charAt(0) !== '$') return false;
    // `${`, `$(`, `$[`, an escaped `$$`, `$@` and the like, a crypt hash, a price, a call, a sentence that starts with a variable
    if (/^\$(?:[${([]|[@*#?!-]$|\d[\d,.]*(?:[/ ]|$)|[\w.]+\(|\w+(?:(?:->|::|\.)\w+)+\(|\w+\s)/.test(val) || CRYPT_HASH_RE.test(val)) return true;
    // `$DB_PASS@host`; `$PASS&user=…` and `$PASS>file` end the reference
    if (/^\$[A-Z_][A-Z0-9_]+@/.test(val)) return true;
    return REFERENCES_RE.test(val.replace(/(?:&[\w.-]+=|[<>]).*$/, '').replace(/[)\]},;.'"]+$/, ''));
  }

  // `/8Kx!pQ2vN7` is a password, not a path: one segment with a digit, a letter and a symbol or mixed case (#174)
  var SLASH_PASSWORD_RE = /^\/(?=[^\/]*\d)(?=[^\/]*[A-Za-z])(?:(?=[^\/]*[!#^*$+]|[^\/]*=$)|(?=[^\/]*[a-z])(?=[^\/]*[A-Z]))[^\/\s]+$/;

  function isSkippableEnvValue(val) {
    /* node:coverage ignore next */ // the assignment regexes only capture values of 6+ characters
    if (!val) return true;
    var trimmed = String(val).trim();
    if (trimmed.length < 6) return true;
    if (PLACEHOLDER_EXACT_RE.test(trimmed) || hasExistingPlaceholder(trimmed)) return true;
    if (isShellReference(trimmed)) return true;
    if (/^\{\{.*\}\}$/.test(trimmed) || /^<.*>$/.test(trimmed)) return true;
    if (/^#\{[^{}]*\}$/.test(trimmed)) return true; // Ruby interpolation (#163)
    if (/^(?:https?:\/\/|\/|\.\/|\.\.\/)/.test(trimmed) && !/:\/\/[^/\s]+:[^/\s]+@/.test(trimmed)) {
      return !SLASH_PASSWORD_RE.test(trimmed);
    }
    var lower = trimmed.toLowerCase();
    if (IGNORED_ENV_VALUES[lower.replace(/\?$/, '')]) return true; // also a nullable type: `password: String?` (#164)
    return CODE_REFERENCE_RE.test(trimmed);
  }

  // An unquoted value that is code reading a secret (#45): a call, a member of a common code object,
  // or a variable named like the key (`api_key = api_key`). Quoted strings never get here.
  var CODE_CALL_RE = /^(?:[A-Za-z_$][\w$]*(?:(?:\.|::|->)[A-Za-z_$][\w$]*)+\(.*|[A-Za-z_$][\w$]*\((?:\)|[A-Za-z_$][\w$]*(?:\.[A-Za-z_$][\w$]*)+\))?)$/;
  var CODE_MEMBER_RE = /^(?:self|this|cls|req|request|res|ctx|context|config|cfg|conf|settings|options|opts|props|params|args|kwargs|env|app|data|body|form|input|state|store|secrets|credentials|creds|window|global|globalThis|module|NodeJS)(?:\.|::|->|\?\.)[A-Za-z_$][\w$.?]*$|^this\.#[\w$.?!]+$|^[A-Za-z_$.]+\?\.[A-Za-z_$.?]+$/;
  function isUnquotedCodeValue(assignmentPrefix, val) {
    // a keyword argument's value ends where its call closes: `f(a,password=password)`, `f(pwd=get_pwd())` (#59)
    var unclosed = val.split(')').length - val.split('(').length;
    var end = val.length;
    while (unclosed > 0 && val.charAt(end - 1) === ')') { end--; unclosed--; }
    val = val.slice(0, end);
    if (CODE_CALL_RE.test(val) || CODE_MEMBER_RE.test(val)) return true;
    var key = assignmentPrefix.replace(/[ \t]*(?:\?\?|\|\||[?:+])?[=:][ \t]*$/, '').split(/[.:>-]/).pop();
    // a CLI subcommand such as `eas secret:create` (#53)
    if (/^secrets?:$/.test(assignmentPrefix) && /^[a-z]+$/.test(val)) return true;
    return key.toLowerCase() === val.toLowerCase();
  }

  // a longer word that starts as code: `getPassword(a,b);`
  function startsAsCode(assignmentPrefix, strict) {
    return isUnquotedCodeValue(assignmentPrefix, strict) || CODE_REFERENCE_RE.test(strict);
  }

  // Where an unquoted value ends (#172). A key inside other text (`Server=db;Password=…;Encrypt=true`, `{password: a, b: c}`)
  // gives its value up to the next separator. A key that starts its line, or follows `docker run -e`, owns the rest of
  // the word, so `#`, `,`, `;`, quotes and brackets in it belong to the value unless the word reads as code.
  var BARE_VALUE_RE = /(?:[^\s"'#;,}{[\]]|#(?!\{))*/y;
  var BARE_WORD_RE = /\S*/y;
  var OWN_LINE_RE = /(?:(?:^|\n)[+-]?[ \t]*(?:(?:export|ENV|set|-)[ \t]+)*|(?:^|[ \t])(?:-e|--env|--build-arg)[ \t=])$/;
  function stickyMatch(re, text, at) {
    re.lastIndex = at;
    return re.exec(text)[0];
  }
  function ownsLine(text, keyStart) {
    var from = Math.max(0, keyStart - 60);
    return OWN_LINE_RE.test((from ? ' ' : '') + text.slice(from, keyStart));
  }
  function closesOutside(word) {
    var depth = 0;
    for (var i = 0; i < word.length; i++) {
      var ch = word.charAt(i);
      if (ch === '{' || ch === '[') depth++;
      else if ((ch === '}' || ch === ']') && --depth < 0) {
        if (/^[\]})]*(?:$|[,;=.])/.test(word.slice(i, i + 20))) return i;
        depth = 0;
      }
    }
    return word.length;
  }
  function readBareValue(text, at, keyStart, prefix) {
    var strict = stickyMatch(BARE_VALUE_RE, text, at);
    if (strict.charAt(0) === '#') strict = '';
    if (/^[A-Za-z_$][\w$.]*$/.test(strict) && /^\[["'`]/.test(text.substr(at + strict.length, 2))) return ''; // `config["db"]`
    if (/^[A-Za-z_$.]+\([A-Za-z_$.]*$/.test(strict) && /^,[ \t]/.test(text.substr(at + strict.length, 2))) return ''; // `hash(pw, salt)`
    if (!ownsLine(text, keyStart)) return strict;
    var word = stickyMatch(BARE_WORD_RE, text, at);
    if (word === strict) return strict;
    if (hasExistingPlaceholder(word)) return strict;
    if (/^[A-Za-z_$][\w$.]*\([\w$.]+(?:,[\w$.]+)+\);?$/.test(word)) return ''; // `hash(pw,salt);`
    var next = (/:[ \t]*$/.test(prefix) ? /[;,][\w.-]+[=:]/ : /[;,][\w.-]+=/).exec(word);
    if (next) word = word.slice(0, next.index);
    var trimmed = word.replace(/[,;]+$/, '');
    // `NAME=value` with nothing around '=' and no code punctuation after it: an .env line, where brackets are ordinary
    var env = trimmed === word && /^[A-Z][A-Z0-9_]*=$/.test(prefix);
    if (/^#/.test(trimmed) && !(/=$/.test(prefix) && !/^#\{/.test(trimmed))) return '';
    if (/^[{[]/.test(trimmed) && (!env || /^(?:\{[{%]|\[\[|\{[^{}]*\}$|\[[^[\]]*\]$)/.test(trimmed))) return '';
    // `code[i - 1]`
    if (/^[A-Za-z_$][\w$.]*\[[\w$.]+$/.test(trimmed) && /^ [-+*\/%] /.test(text.substr(at + word.length, 3))) return '';
    if (!env) {
      trimmed = trimmed.slice(0, closesOutside(trimmed)).replace(/[,;]+$/, '');
      if (/^[A-Za-z_$][\w$.]*\[(?:-?\d{1,3}|(?:\+\+|--)?[A-Za-z](?:\+\+|--)?|index|idx|\w*:\w*)?\]$/.test(trimmed)) return ''; // `argv[1]`, `tokens[i]`, `s[1:]`, `string[]`
      if (/^(?:typing\.|t\.)?(?:Optional|Union|List|Dict|Tuple|Set|Literal|Annotated|Final|ClassVar|list|dict|tuple|set)\[/.test(trimmed)) return '';
    }
    if ((env ? /["`]/ : /(?:^|[^\w])["'`]|["'`](?:[^\w]|$)/).test(trimmed)) return strict; // a string starts or ends inside: code
    return trimmed;
  }

  // CREDENTIALS often names a file, a mode (`credentials: "include"`) or a type, so its value must look like a password
  function isPlainCredentialsValue(prefix, val) {
    return /credentials?["']?[ \t]*(?:\?\?|\|\||[?:+])?[=:]?[ \t]*$/i.test(prefix) &&
      (!/[A-Za-z]/.test(val) || !/[\d!@#$%^&*+=?|]/.test(val) || /^(?:arn:|~|[A-Za-z]:\\|%)|\//.test(val) || ASSET_NAME_RE.test(val));
  }

  // Prose that names a password and then gives it (#62). Each rule starts at its password word or verb, and the
  // value is bounded, so a long line costs one short attempt per word.
  var PROSE_SECRET_WORD = '(?:password|passphrase|passwd|passcode|pwd|pw)';
  var PROSE_VALUE = '(?:(["\'`])([^"\'`\\r\\n]{6,100})\\2|([^\\s"\'`]{6,200})(?![^\\s"\'`]))';
  var PROSE_FAILS = '(?=[ \\t]+(?:does|did|is|was|has|no[ \\t]+longer|still|stopped|works?|worked|fails?|failed|expired?|expires|isn|doesn|didn|won)\\b)';
  var PROSE_PASSWORD_RES = [
    new RegExp('(\\b' + PROSE_SECRET_WORD + '(?:[ \\t]+(?:for|of|on|to|at)(?:[ \\t]+[^\\s:]{1,40}){1,3}?)?' +
      '(?:[ \\t]+(?:is|was|has[ \\t]+been|will[ \\t]+be|should[ \\t]+be)' +
      '(?:[ \\t]+(?:now|still|(?:reset|changed|set|updated)[ \\t]+to))?(?:[ \\t]*:)?|[ \\t]+[-\u2013\u2014])[ \\t]+)' + PROSE_VALUE, 'gi'),
    new RegExp('(\\b(?:use|using|with|enter|type)[ \\t]+(?:the[ \\t]+|a[ \\t]+)?(?:new[ \\t]+)?' + PROSE_SECRET_WORD + '[ \\t]+)' +
      PROSE_VALUE, 'gi'),
    // "changed the password to X", "password X does not work", "log in as ann with X", "my pass is X" (#213)
    new RegExp('(\\b(?:set|sets|changed?|reset|updated?|rotated?)[ \\t]+(?:(?:the|my|our|your|his|her|its|a|new|old|admin|root|user|db|database)[ \\t]+){0,3}' + PROSE_SECRET_WORD +
      '(?:[ \\t]+(?:for|of|on)(?:[ \\t]+[^\\s:]{1,40}){1,3}?)?[ \\t]+to[ \\t]+)' + PROSE_VALUE, 'gi'),
    new RegExp('(\\b' + PROSE_SECRET_WORD + '[ \\t]+)' + PROSE_VALUE + PROSE_FAILS, 'gi'),
    new RegExp('(\\b(?:log|sign|logged|signed|logging|signing)[ \\t-]?in(?:[ \\t]+(?:as|to|on|at)[ \\t]+[^\\s:]{1,64}(?:[ \\t]+[^\\s:]{1,40}){0,2}?){1,2}[ \\t]+(?:with|using)[ \\t]+)' + PROSE_VALUE, 'gi'),
    new RegExp('(\\b(?:my|our|the|your|his|her|admin|root)[ \\t]+pass[ \\t]+(?:is|was)[ \\t]+)' + PROSE_VALUE, 'gi')
  ];
  // The same sentences about a key or a token (#213): "our stripe key is X", "use api key X", "the token X expired". These words
  // are everyday English too, so the value must look random.
  var PROSE_KEY_WORD = '(?:key|token|secret|credential)';
  var PROSE_KEY_VALUE = '(["\'`]?)([A-Za-z0-9][\\w.+\\/=~-]{15,400})';
  var PROSE_KEY_RES = [
    new RegExp('(\\b' + PROSE_KEY_WORD + '(?:[ \\t]+(?:for|of|on|to|at)(?:[ \\t]+[^\\s:]{1,40}){1,3}?)?' +
      '(?:[ \\t]+(?:is|was|has[ \\t]+been|will[ \\t]+be|should[ \\t]+be)(?:[ \\t]+(?:now|still|(?:reset|changed|set|updated|rotated)[ \\t]+to))?(?:[ \\t]*:)?|[ \\t]+[-\u2013\u2014])[ \\t]+)' +
      PROSE_KEY_VALUE, 'gi'),
    new RegExp('(\\b(?:set|changed?|reset|updated?|rotated?)[ \\t]+(?:[\\w-]{1,20}[ \\t]+){0,3}' + PROSE_KEY_WORD + '[ \\t]+to[ \\t]+)' + PROSE_KEY_VALUE, 'gi'),
    new RegExp('(\\b(?:use|using|with|enter|type|is|have|got|paste|try)[ \\t]+(?:[\\w-]{1,20}[ \\t]+){0,3}' + PROSE_KEY_WORD + '[ \\t]+)' + PROSE_KEY_VALUE, 'gi'),
    new RegExp('(\\b' + PROSE_KEY_WORD + '[ \\t]+)' + PROSE_KEY_VALUE + '(?=["\'`]?' + PROSE_FAILS + ')', 'gi')
  ];
  function isProseKey(val) {
    // a PGP key id or fingerprint is public, and `shift+alt+k2` is a shortcut
    if (/^(?:[0-9A-F]{16}|[0-9A-F]{40})$/.test(val) || /^[a-z]+(?:\+[a-z]+\d?)+$/i.test(val)) return false;
    return val.length >= 16 && !/^\d{4}-\d\d|^[a-z\d_.-]+(?:\/[a-z\d_.-]+)+$/.test(val) && !CODE_MEMBER_RE.test(val) && looksLikeRandomSecret(val, true);
  }
  var ALGORITHM_NAME_RE = /^(?:sha|md|bcrypt|argon|pbkdf|scrypt|hmac|aes|rsa|ed|utf|base|des|crc|x)[-_]?\d/i;
  function isProsePassword(val) {
    if (isSkippableEnvValue(val) || isVariableReference(val) || /^%/.test(val)) return false;
    if (!/[A-Za-z]/.test(val) || !/[\d!@#$%^&*+=?~_|\\]/.test(val)) return false;
    // env var names, algorithm names, file names and code (`config.db_pass`, `get_password()`)
    if (/^[A-Z][A-Z0-9]*_[A-Z0-9_]+$/.test(val) || /^[A-Za-z]+(?:_[A-Za-z]+)+$/.test(val) ||
      ALGORITHM_NAME_RE.test(val) || ASSET_NAME_RE.test(val)) return false;
    return !CODE_CALL_RE.test(val) && !CODE_MEMBER_RE.test(val);
  }

  function isVariableReference(val) {
    return isShellReference(val) || /^(?:\{\{|%[A-Za-z_][A-Za-z0-9_]*%$)/.test(val);
  }

  // A command-line password flag's value (#28): not a $VAR, an existing placeholder, the next flag or a port mapping.
  function isCliPassword(val) {
    return !isVariableReference(val) && !hasExistingPlaceholder(val) && !/^(?:-|[\\`^]$)/.test(val) &&
      !/^[\d.]+(?::[\d.]+)+(?:\/(?:tcp|udp))?$/.test(val);
  }

  // Long flags whose name only ends in a secret word (#214): `--admin-password X`, `--bot-token X`, `--jwt-secret X`, also as
  // one item of a JSON / YAML exec array. What the flag ends in decides how much its value must look like a secret.
  var LONG_FLAG_NAME = '(?!-)([\\w-]{0,40}(?:password|passwd|passphrase|token|secret|api-?key|access-?key|secret-?key|private-?key))';
  var LONG_FLAG_RES = [
    new RegExp('((?:^|[ \\t])--' + LONG_FLAG_NAME + '[ \\t]+[\'"]?)([^\\s\'"<{][^\\s\'"]*)', 'gim'),
    new RegExp('(["\']--' + LONG_FLAG_NAME + '["\'][ \\t]*,[ \\t]*["\'])([^"\'\\r\\n<{][^"\'\\r\\n]*)(?=["\'])', 'gi')
  ];
  // `psql --no-password shop`, `--reset-password ann2`: a switch, and the next word is something else
  var SWITCH_FLAG_RE = /^(?:no|ask|prompt|skip|without|allow|use|show|store|save|print|reset|change|generate|random|disable|enable|require|update|rotate|revoke|check|verify|with|is|has)(?![a-z0-9])/i;
  function isLongFlagSecret(name, val) {
    if (!isCliPassword(val) || isSkippableEnvValue(val) || SWITCH_FLAG_RE.test(name)) return false;
    if (/pass(?:word|wd|phrase)$/i.test(name)) return true;
    // `--eos-token </s>`, `--secret id=aws`, `--private-key ~/.ssh/id_rsa`, `--jwt-secret prod/jwt-2`: names, settings and paths
    if (val.length < 16 || /^(?:[~.]?\/|[A-Za-z]:\\)|^[a-z]+=|^arn:|:\/\//.test(val)) return false;
    return looksLikeRandomSecret(val, true);
  }

  // Each rule captures the text before the password and the password. One command line ends at a newline that is not
  // escaped with '\', or at '|', ';' or '&'.
  var SECRET_STDIN_STORE = '(?:vercel[ \\t]+env[ \\t]+add|gh[ \\t]+secret[ \\t]+set|wrangler[ \\t]+(?:pages[ \\t]+)?secret[ \\t]+put|' +
    'firebase[ \\t]+functions:secrets:set|(?:docker|podman)[ \\t]+secret[ \\t]+create|gcloud[ \\t]+secrets[ \\t]+(?:create|versions[ \\t]+add)|' +
    'doppler[ \\t]+secrets[ \\t]+set)';
  // commands that read a password on stdin: `sudo -S`, registry `login --password-stdin` (#55)
  var STDIN_PASSWORD_READER = '(?:sudo(?:[ \\t]+-[A-Za-z]+)*?[ \\t]+-[A-Za-z]*S\\b|' +
    '(?:docker|podman|nerdctl|buildah|skopeo|oras|helm[ \\t]+registry)[ \\t]+login\\b[^\\r\\n|;&]*?[ \\t]--password-stdin\\b)';
  // A rule that scans to the end of the command runs only when the text holds its marker, so a long line of
  // repeated command words costs nothing extra (#53)
  function whenPresent(marker, re) {
    re.marker = marker;
    return re;
  }
  var CLI_PASSWORD_RES = [
    // mysql family: only the attached -pVALUE; a separate word after -p is the database name
    /(\b(?:mysql|mysqldump|mysqladmin|mysqlimport|mysqlshow|mysqlcheck|mysqlsh|mariadb(?:-dump|-admin|-import|-check)?)[ \t](?:(?:(?!\b(?:mysql|mysqldump|mysqladmin|mysqlimport|mysqlshow|mysqlcheck|mysqlsh|mariadb(?:-dump|-admin|-import|-check)?)[ \t])[^\r\n|;&]|\\\r?\n)*?[ \t])?-p['"]?)([^\s'"]+)/g,
    // registry logins (--password-stdin never matches: '-' follows --password)
    /(\b(?:docker|podman|nerdctl|buildah|skopeo|oras|helm[ \t]+registry|az)[ \t]+login\b(?:(?!\b(?:docker|podman|nerdctl|buildah|skopeo|oras|helm[ \t]+registry|az)[ \t]+login\b)[^\r\n|;&]|\\\r?\n)*?[ \t](?:-p|--password)(?:[ \t]+|=)['"]?)([^\s'"]+)/g,
    // MongoDB shells and tools, redis-cli -a / --pass
    /(\b(?:mongosh|mongo|mongodump|mongorestore|mongoexport|mongoimport|mongostat|mongotop)[ \t](?:(?:(?!\bmongo(?:sh|dump|restore|export|import|stat|top)?[ \t])[^\r\n|;&]|\\\r?\n)*?[ \t])?(?:-p|--password)(?:[ \t]+|=)['"]?)([^\s'"]+)/g,
    /(\bredis-cli[ \t](?:(?:(?!\bredis-cli[ \t])[^\r\n|;&]|\\\r?\n)*?[ \t])?(?:-a|--pass)[ \t]+['"]?)([^\s'"]+)/g,
    // sshpass -p must come before the command it runs, so `ssh -p 2222` is a port
    /(\bsshpass(?:[ \t]+-[vVeh])*[ \t]+-p[ \t]*['"]?)([^\s'"]+)/g,
    // smbclient -U user%password
    /(\bsmbclient[ \t](?:(?:(?!\bsmbclient[ \t])[^\r\n|;&]|\\\r?\n)*?[ \t])?(?:-U|--user)(?:[ \t]+|=)['"]?[^\s%'"]+%)([^\s'"]+)/g,
    // archive, LDAP, SQL Server, MQTT and Java keystore tools take their password as a tool-specific option (#55):
    // zip/unzip -P, 7z -p<pw>, rar -p<pw>/-hp<pw>, ldap* -w, sqlcmd/bcp/osql -P, mosquitto_* -P, -storepass/-keypass;
    // the scan stops at the next same command word, so a run of them stays linear
    whenPresent(' -P', /(\b(?:zip|unzip|sqlcmd|bcp|osql|mosquitto_(?:pub|sub|rr))[ \t](?:(?:(?!\b(?:zip|unzip|sqlcmd|bcp|osql|mosquitto_(?:pub|sub|rr))[ \t])[^\r\n|;&]|\\\r?\n)*?[ \t])?-P[ \t]*['"]?)([^\s'"<{,][^\s'"]*)/g),
    /(\b(?:7z[arz]?|rar|unrar)[ \t](?:(?:(?!\b(?:7z[arz]?|rar|unrar)[ \t])[^\r\n|;&]|\\\r?\n)*?[ \t])?-h?p['"]?)([^\s'"<{,][^\s'"]*)/g,
    whenPresent(' -w', /(\bldap(?:search|add|modify|delete|whoami|passwd|compare|modrdn|exop|url)[ \t](?:(?:(?!\bldap(?:search|add|modify|delete|whoami|passwd|compare|modrdn|exop|url)[ \t])[^\r\n|;&]|\\\r?\n)*?[ \t])?-w[ \t]+['"]?)([^\s'"<{,][^\s'"]*)/g),
    /((?:^|[ \t])-(?:src|dest|new)?(?:store|key)pass[ \t]+['"]?)([^\s'"<{,][^\s'"]*)/gm,
    // htpasswd -b takes the password last, after the user (and after the file unless -n prints to stdout)
    /(\bhtpasswd(?=(?:[ \t]+-[A-Za-z]+)*?[ \t]+-[A-Za-z]*b)(?=(?:[ \t]+-[A-Za-z]+)*?[ \t]+-[A-Za-z]*n)(?:[ \t]+-[A-Za-z]+)+[ \t]+['"]?[^\s'"]+['"]?[ \t]+['"]?)([^\s'"]+)(?=['"]?[ \t]*(?:[\r\n|;&)`]|$))/g,
    /(\bhtpasswd(?=(?:[ \t]+-[A-Za-z]+)*?[ \t]+-[A-Za-z]*b)(?!(?:[ \t]+-[A-Za-z]+)*?[ \t]+-[A-Za-z]*n)(?:[ \t]+-[A-Za-z]+)+[ \t]+['"]?[^\s'"]+['"]?[ \t]+['"]?[^\s'"]+['"]?[ \t]+['"]?)([^\s'"]+)(?=['"]?[ \t]*(?:[\r\n|;&)`]|$))/g,
    // Windows `net use [drive] \\host\share <pw> [/user:…]` and `net user <name> <pw> [/add]`: the password is the
    // positional word followed only by /options (#56)
    /(\bnet[ \t]+use(?:[ \t]+(?:[A-Za-z]:|\*))?[ \t]+(?:"\\\\[^"\r\n]+"|\\\\[^\s"]+)(?:[ \t]+\/[^\s"]+)*[ \t]+['"]?)([^\s'"\/*][^\s'"]*)(?=['"]?(?:[ \t]+\/[^\s"]+)*[ \t]*(?:[\r\n|;&]|$))/gi,
    /(\bnet[ \t]+user[ \t]+(?:"[^"\r\n]+"|[^\s"\/]+)[ \t]+['"]?)([^\s'"\/*][^\s'"]*)(?=['"]?(?:[ \t]+\/[^\s"]+)*[ \t]*(?:[\r\n|;&]|$))/gi,
    // PowerShell and Windows admin tools (#159): the string given to `ConvertTo-SecureString … -AsPlainText` (the switch
    // before or after it), a parameter named for a secret (`-Password "…"`, `-ApiKey:…`; an unquoted lower-case word is
    // prose), `cmdkey /pass:`, `psexec|paexec -p` and `rabbitmqctl add_user|change_password <user> <password>`
    /(\bConvertTo-SecureString\b(?=(?:(?!\bConvertTo-SecureString\b)[^\r\n|;)])*?[ \t]-AsPlainText\b)(?:[ \t]+-(?:AsPlainText|Force)\b)*[ \t]+(?:-String[ \t]+)?['"]?)([^\s'"$(][^\s'"]*)/gi,
    /((?:^|[ \t])-[A-Za-z]*(?:[Pp]assword|[Ss]ecret|[Tt]oken|[Aa]pi[Kk]ey)(?::|[ \t]+)(?:['"]|(?![a-z]+(?![^\s'"]))))([^\s'"$(][^\s'"]*)/gm,
    /(\bcmdkey\b(?:(?!\bcmdkey\b)[^\r\n|;&])*?[ \t]\/pass:['"]?)([^\s'"]+)/gi,
    /(\b(?:psexec(?:64)?|paexec)(?:\.exe)?[ \t](?:(?:(?!\b(?:psexec|paexec))[^\r\n|;&])*?[ \t])?-p[ \t]+['"]?)([^\s'"]+)/gi,
    // `mysqladmin … password <new>` and `wpa_passphrase <ssid> <passphrase>` (#210), not a sentence about the command
    /(\b(?:mysqladmin|mariadb-admin)[ \t](?:(?:(?!\b(?:mysqladmin|mariadb-admin)[ \t])[^\r\n|;&]|\\\r?\n)*?[ \t])?password[ \t]+)(?![a-z]+[ \t]+\w)([^\s'"<[][^\s'"]*)/g,
    /(\bwpa_passphrase[ \t]+(?:"[^"\r\n]{1,64}"|'[^'\r\n]{1,64}'|[^\s'"<>|;&]{1,64})[ \t]+['"]?)((?<=['"])[^'"\r\n]{8,63}|(?![a-z]+[ \t]+\w|passphrase\b)[^\s'"<>[|;&][^\s'"<>|;&]{7,62})/g,
    /(\brabbitmqctl\b(?:(?!\brabbitmqctl\b)[^\r\n|;&])*?[ \t](?:add_user|change_password)[ \t]+(?:"[^"\r\n]*"|'[^'\r\n]*'|[^\s'"]+)[ \t]+['"]?)([^\s'"]+)/g,
    // expect/Tcl: `send [--] "value"` answering a prompt that asks for a password or passphrase, after `;`, `{` or a
    // newline; the value stops before an escaped \r or \n (#57)
    whenPresent('send', /((?:"[^"\r\n]*?(?:ass(?:word|wd|phrase)|ASS(?:WORD|WD|PHRASE))[^"\r\n]*"|\{[^{}\r\n]*?(?:ass(?:word|wd|phrase)|ASS(?:WORD|WD|PHRASE))[^{}\r\n]*\})[ \t]*(?:[;{][ \t]*|\r?\n[ \t]*)+(?:exp_)?send(?:[ \t]+--)?[ \t]+["{])((?:[^"{}\\\s]|\\(?![rn]).)(?:[^"{}\\\r\n]|\\(?![rn]).)*)/g),
    // .pgpass / PGPASSFILE: a whole line host:port:database:user:password, '\' escaping ':' and '\'; the host holds a
    // letter, '.', '*' or an escape, so a clock time such as 12:30:45:00:01 stays (#58)
    /^((?!#)(?=[^:\s]*[A-Za-z.*\\])(?:[^:\s\\]|\\.)+:(?:\*|\d{1,5}):(?:[^:\s\\]|\\.)+:(?:[^:\s\\]|\\.)+:)((?:[^:\s\\]|\\.)+)(?=[ \t]*$)/gm,
    // .netrc: machine <host> [login <user>] [account <a>] password <value>, on one line or several
    /(\bmachine[ \t]+\S+(?:\s+(?:login|account|port)[ \t]+\S+)*\s+password[ \t]+['"]?)([^\s'"]+)/g,
    // any other command's long flag named only for a secret, value after a space (#48),
    // not a doc placeholder (<your-key>, {{ … }}); `--name=value` is rule 11b
    /((?:^|[ \t])--(?:password|passwd|passphrase|client-secret|api-key|apikey|token|auth-token|access-key|secret-key)[ \t]+['"]?)([^\s'"<{][^\s'"]*)/gm,
    // the same flags as one item of a JSON / YAML exec array: ["redis-server", "--requirepass", "value"] (#153)
    /(["']--(?:password|passwd|passphrase|client-secret|api-key|apikey|token|auth-token|access-key|secret-key|requirepass|masterauth)["'][ \t]*,[ \t]*["'])([^"'\r\n<{][^"'\r\n]*)(?=["'])/g,
    // Redis / Valkey / KeyDB server passwords (#153): `redis-server --requirepass X`, `--masterauth=X`, redis.conf
    // `requirepass X` / `masterauth X` and sentinel.conf `sentinel auth-pass <master> X` alone on their line
    /((?:^|[ \t])--(?:requirepass|masterauth)(?:[ \t]+|=)['"]?)([^\s'"<{][^\s'"]*)/gm,
    /^([ \t]*(?:requirepass|masterauth|sentinel[ \t]+auth-pass[ \t]+[^\s'"]+|sentinel[ \t]+sentinel-pass)[ \t]+['"]?)([^\s'"]+)(?=['"]?[ \t]*(?:#[^\r\n]*)?$)/gm,
    // secret stores whose value flag is secret only there (#51)
    /(\bgh[ \t]+secret[ \t]+set\b(?:(?!\bgh[ \t]+secret[ \t]+set\b)[^\r\n|;&]|\\\r?\n)*?[ \t](?:--body|-b)(?:[ \t]+|=)['"]?)([^\s'"]+)/g,
    /(\baz[ \t]+keyvault[ \t]+secret[ \t]+set\b(?:(?!\baz[ \t]+keyvault[ \t]+secret[ \t]+set\b)[^\r\n|;&]|\\\r?\n)*?[ \t]--value(?:[ \t]+|=)['"]?)([^\s'"]+)/g,
    // secret stores whose every value is a secret (#53): AWS Secrets Manager (not file:// or inline JSON, which 11a
    // reads), SSM SecureString, the macOS keychain, .NET user secrets, EAS secrets
    /((?:^|[ \t])--secret-string(?:[ \t]+|=)['"]?)((?!fileb?:\/\/)[^\s'"{][^\s'"]*)/gm,
    whenPresent('SecureString', /(\baws[ \t]+ssm[ \t]+put-parameter\b(?=(?:[^\r\n|;&]|\\\r?\n)*?SecureString)(?:[^\r\n|;&]|\\\r?\n)*?[ \t]--value(?:[ \t]+|=)['"]?)([^\s'"]+)/g),
    whenPresent(' -w', /(\bsecurity[ \t]+add-(?:generic|internet)-password\b(?:[^\r\n|;&]|\\\r?\n)*?[ \t]-w[ \t]+['"]?)([^\s'"]+)/g),
    /(\bdotnet[ \t]+user-secrets[ \t]+set[ \t]+(?:"[^"\r\n]+"|'[^'\r\n]+'|[^\s'"]+)[ \t]+['"]?)([^\s'"]+)/g,
    /(\beas[ \t]+secret:create\b(?:(?!\beas[ \t]+secret:create\b)[^\r\n|;&]|\\\r?\n)*?[ \t]--value(?:[ \t]+|=)['"]?)([^\s'"]+)/g,
    // a secret fed on stdin to a store: `store … <<< value` and `echo -n value | store …` (#53), `| sudo -S` (#55)
    whenPresent('<<<', new RegExp('(\\b' + SECRET_STDIN_STORE + '\\b(?:[^\\r\\n|;&]|\\\\\\r?\\n)*?<<<[ \\t]*[\'"]?)([^\\s\'"]+)', 'g')),
    new RegExp('(\\b(?:echo(?:[ \\t]+-[neE]+)*|printf(?:[ \\t]+(?:\'%s(?:\\\\n)?\'|"%s(?:\\\\n)?"|%s))?)[ \\t]+[\'"]?)([^\\s\'"|]+)' +
      '(?=[\'"]?[ \\t]*\\|[ \\t]*(?:(?:(?:npx|bunx|pnpm[ \\t]+dlx)[ \\t]+)?' + SECRET_STDIN_STORE + '\\b|' + STDIN_PASSWORD_READER + '))', 'g')
  ];

  // `curl -u user:password`, `--user`, and the proxy's `-U` and `--proxy-user` (#210), which one command can hold together
  var CURL_USER_RES = ['(?:-u[ \\t]*|--user(?:[ \\t]+|=))', '(?:-U[ \\t]*|--proxy-user(?:[ \\t]+|=))'].map(function (flag) {
    return new RegExp('(\\bcurl\\b(?:(?!\\bcurl\\b)[^\\r\\n]|\\\\\\r?\\n)*?[ \\t]' + flag + '[\'"]?[^\\s:\'"]+:[\'"]?)((?<=[ \\t=uU][\'"][^\\s:\'"]{1,200}:)[^\'"\\r\\n]+|[^\\s\'"]+)', 'g');
  });

  // SQL statements that set a password (#155): MySQL/MariaDB/Oracle `IDENTIFIED [WITH plugin] BY 'pw'` (Oracle also
  // unquoted, then only at the statement's end or before its next clause), `SET PASSWORD [FOR u] = 'pw'`,
  // `= PASSWORD('pw')` and PostgreSQL `CREATE|ALTER USER|ROLE … [ENCRYPTED] PASSWORD 'pw'` (a stored md5/SCRAM hash
  // is masked on purpose). Each rule captures the text before the value, the quote (or nothing) and the value.
  var SQL_PASSWORD_RES = [
    /(\bIDENTIFIED(?:[ \t]+WITH[ \t]+\w+)?[ \t]+BY[ \t]+(['"]))([^'"\r\n]+)(?=\2)/gi,
    /(\bIDENTIFIED(?:[ \t]+WITH[ \t]+\w+)?[ \t]+BY[ \t]+)()(?!(?:PASSWORD|VALUES)\b)([^\s'";,()]+)(?=[ \t]*(?:;|$)|[ \t]+(?:DEFAULT|ACCOUNT|PASSWORD|QUOTA|PROFILE|REQUIRE|CONTAINER|REPLACE|RETAIN|WITH)\b)/gim,
    /(\bSET[ \t]+PASSWORD(?:[ \t]+FOR[ \t]+[^=;\r\n]{1,200}?)?[ \t]*=[ \t]*(['"]))([^'"\r\n]+)(?=\2)/gi,
    /(=[ \t]*(?:OLD_)?PASSWORD[ \t]*\([ \t]*(['"]))([^'"\r\n]+)(?=\2)/gi,
    /(\b(?:CREATE|ALTER)[ \t]+(?:USER|ROLE)[ \t](?:(?!\b(?:CREATE|ALTER)[ \t])[^;\r\n])*?(?<!\bBY)[ \t](?:ENCRYPTED[ \t]+)?PASSWORD[ \t]+(['"]))([^'"\r\n]+)(?=\2)/gi
  ];

  // A secret-named variable set with its value as a separate argument (#51): fish `set -gx`, csh `setenv`, `setx`,
  // `aws configure set`, and setProperty / Setenv / putenv("name", "value") calls. The name is checked in the callback.
  var SECRET_ARGUMENT_RES = [
    /((?:^|[\s;&|(])(?:set(?:[ \t]+--?[A-Za-z]+)*|setenv|setx|aws[ \t]+configure[ \t]+set)[ \t]+([A-Za-z_][\w.-]*)[ \t]+['"]?)([^\s'"]+)/gm,
    // any call whose first argument is a quoted secret name and whose next one is a quoted value (#154): PHP
    // define('DB_PASSWORD', '…'), setdefault, config.set, ENV.fetch, setProperty, Setenv, putenv
    /((?<![\w$])[A-Za-z_$][\w$]*\([ \t]*["']([\w.-]+)["'][ \t]*,[ \t]*["'])([^"'\r\n]+)(?=["'])/g,
    // Dockerfile's legacy `ENV NAME value` (#154) and Apache `SetEnv NAME value` (#158)
    /^([ \t]*(?:ENV|SetEnv)[ \t]+([A-Za-z_][\w.-]*)[ \t]+['"]?)([^\s'"]+)/gm
  ];
  // A secret-named key, then whitespace, '(' or (after a Ruby symbol) ',' and a quoted value (#158). The key run
  // starts after a non-key character (not a $VAR) and must reach a quote first, so a long run is scanned once; a
  // getter's argument names a secret.
  function spacedSecretRe(words, flags) {
    return new RegExp('(?<![A-Za-z0-9_.:$@%{-])(?=:?[A-Za-z0-9_.-]+(?:[ \\t]*[(,][ \\t]*|[ \\t]+)["\'])((:?[A-Za-z0-9_.-]*(?:' + words + '))' +
      '([ \\t]*\\([ \\t]*|[ \\t]*,[ \\t]*|[ \\t]+))(["\'])([^"\'\\r\\n]{6,})\\4', flags);
  }
  var SPACED_SECRET_RES = [spacedSecretRe(SECRET_STEMS + '|' + SECRET_ENDINGS, 'gi'), spacedSecretRe(CAMEL_ENDINGS, 'g')];
  var SECRET_GETTER_RE = /^(?:get|read|load|fetch|find|has|is|check|validate|verify|lookup|require|resolve|delete|remove|show|print|log)(?:[-_A-Z0-9]|$)/;
  // A quoted, Ruby symbol or subscript key (#163): `os.environ["DB_PASSWORD"] = "…"`, `$config['password'] = '…'`,
  // `config[:password] ||= "…"`, Perl `$cfg{password} = '…'`, `'password' => '…'` and `:password => "…"`. A bare
  // `password => "…"` is a JavaScript arrow function unless it fills the line (#165). The first lookahead bounds the key, so a long run stays linear.
  var KEY_WORDS = '(?:(?:' + SECRET_STEMS + ')[\\w.-]{0,60}|' + SECRET_ENDINGS + ')';
  function keyName(words) {
    return '[\\w.:\\/ -]{0,60}?' + words;
  }
  // A string with an optional prefix (b"…", @"…", N'…', r#"…"#); it may hold the other quotes and escapes (#164)
  var STRING_VALUE = '(?:[bruf]{1,2}#{0,3}|[@$LN]{1,2})?("""|\'\'\'|["\'`]))((?:(?!\\2)[^\\\\\\r\\n]|\\\\.){6,})(?=\\2)';
  function keyedSecretRes(words, i) {
    var name = keyName(words);
    return [
    new RegExp('([[{](?=[^\\]}\\r\\n]{1,140}[\\]}])[ \\t]*(?:@?["\'`]|:)?' + name + '["\'`]?[ \\t]*[\\]}][ \\t]*(?:\\?\\?|\\|\\||\\+)?[=:][ \\t]*' +
      STRING_VALUE, 'g' + i),
    new RegExp('((?:["\'](?=[^"\'\\r\\n]{1,140}["\'][ \\t]*=>)' + name + '["\']|(?<![\\w:]):(?=[\\w.-]{1,140}[ \\t]*=>)' + name + ')[ \\t]*=>[ \\t]*' +
      STRING_VALUE, 'g' + i),
    // the declared type between the key and '=' (#164): `password: str | None =`, `apiKey?: string =`, `KEY: &'static str =`,
    // Go `apiKey string =`, T-SQL `@password NVARCHAR(50) =`, C `password[32] =`; or no type, for the strings 11a leaves.
    // Zig `password: []const u8 =`, VB `password As String =`, PL/SQL `v_password VARCHAR2(50) :=`, Ada `Password : constant String :=` (#221)
    new RegExp('((?<![\\w.-])["\']?[\\w.-]{0,60}?' + words + '(?:["\']?[ \\t]*(?:\\?\\?=|\\|\\|=|[?:+]?=|:)|' +
      '[?!]?[ \\t]*:[ \\t]*(?:&(?:\'\\w+[ \\t]+)?|\\[[:*\\d]{0,6}\\][ \\t]*(?:const[ \\t]+)?)?(?:[A-Za-z_][\\w.]{0,40}|\\[[\\w; \\t]{0,20}\\])' +
      '(?:[ \\t]*(?:\\[[\\w., |\\t]{0,40}\\]|<[\\w., |\\t]{0,40}>|[?!]|\\|[ \\t]*[A-Za-z_]\\w{0,40})){0,4}[ \\t]*=|' +
      '[ \\t]+(?:\\*?string|\\[\\]byte|n?(?:var)?char2?[ \\t]*(?:\\([ \\t]*\\w{1,10}[ \\t]*\\))?|n?text)[ \\t]*=|' +
      '[ \\t]+[Aa][Ss][ \\t]+[A-Za-z_][\\w.]{0,40}(?:[ \\t]*\\*[ \\t]*\\d{1,5})?[ \\t]*=|' +
      '(?:[ \\t]*:[ \\t]*|[ \\t]+)(?:(?:[Cc]onstant|CONSTANT)[ \\t]+)?[A-Za-z_][\\w.%]{0,40}(?:[ \\t]*\\([ \\t]*[\\w.]{1,16}(?:[ \\t]+\\w{1,4})?[ \\t]*\\))?(?:[ \\t]+(?:not[ \\t]+null|NOT[ \\t]+NULL))?[ \\t]*:=|' +
      '[ \\t]*\\[[\\w +*]{0,30}\\][ \\t]*=)[ \\t]*' + STRING_VALUE, 'g' + i),
    // JSON written inside a string: `curl -d "{\"password\": \"…\"}"` (#164)
    new RegExp('(\\\\{1,7}["\']' + name + '\\\\{1,7}["\'][ \\t]*:[ \\t]*(\\\\{1,7}["\']))((?:(?!\\\\{1,7}["\'])[^\\r\\n]){6,})(?=\\2)', 'g' + i)
  ];
  }
  var DECLARED_TYPE_RE = /^(?:constant[ \t]+)?[A-Za-z_][\w.]{0,60}(?:[ \t]*\([^()\r\n]{0,20}\))?[ \t]*:=/i;
  var KEYED_SECRET_RES = keyedSecretRes(KEY_WORDS, 'i').concat(keyedSecretRes(CAMEL_ENDINGS, ''));
  // A secret behind other code or operators (#165). Prose such as `errors.password || "Password is required"` stays.
  function fallbackSecretRes(words, i) {
    var name = keyName(words);
    var start = '(?<![\\w.-])["\']?[\\w.-]{0,60}?' + words;
    return [
    // the fallback of a read: `password = env("X") ?: "…"`, `process.env.API_KEY || "…"`, `os.getenv("API_KEY") or "…"`
    new RegExp('(' + start + '["\']?[ \\t]*:?[=:][ \\t]*[\\w.$?!]{1,80}(?:\\([^()\\r\\n]{0,80}\\)|\\[[^\\]\\r\\n]{0,80}\\])?' +
      '[ \\t]*(?:\\|\\||\\?\\?|\\?:|\\bor\\b)[ \\t]*' + STRING_VALUE, 'g' + i),
    new RegExp('(' + start + '(?:[ \\t]*(?:\\|\\||\\?\\?|\\?:)|["\'][ \\t]*[)\\]]{1,2}[ \\t]*(?:\\|\\||\\?\\?|\\?:|or\\b))[ \\t]*' + STRING_VALUE, 'g' + i),
    // the default in `${DB_PASSWORD:-…}` (shell, Compose) and `${db.password:…}` (Spring), or in any variable under a secret key;
    // `:?` and `:+` give a message or another value, `${TOKEN:0:8}` is a substring
    new RegExp('((?:' + start + '["\']?[ \\t]*[=:][ \\t]*["\']?(?:\\$\\{[\\w.-]{1,60}:[-=]?){1,3}|\\$\\{[\\w.-]{0,60}?' + words + ':[-=]?)())' +
      '((?![?+$]|-?\\d{1,9}:)[^\\s"\'`{}][^\\r\\n"\'`{}]{5,})(?=\\})', 'g' + i),
    // a bare `password => "…"` (Logstash, Puppet, Perl) only as a whole line; elsewhere it is an arrow function
    new RegExp('(^[ \\t]*' + start + '[ \\t]*=>[ \\t]*' + STRING_VALUE + '(?=["\'`]{1,3}[ \\t]*,?[ \\t]*(?:#.*)?\\r?$)', 'gm' + i),
    // Scala `"password" -> "…"` and Kotlin `"password" to "…"` as a map entry, R `password <- "…"`
    new RegExp('((?:(?:^|[(,])[ \\t]*["\']' + name + '["\'][ \\t]*(?:->|to\\b)|' + start + '[ \\t]*<-)[ \\t]*' + STRING_VALUE, 'gm' + i),
    // C++ `std::string password{"…"}` and the Android build file's `buildConfigField "String", "API_KEY", "\"…\""` (#221)
    new RegExp('(' + start + '\\{[ \\t]*' + STRING_VALUE + '(?=["\']{1,3}[ \\t]*\\})', 'g' + i),
    new RegExp('(\\bbuildConfigField[ \\t]*\\(?[ \\t]*["\'](?:java\\.lang\\.)?String["\'][ \\t]*,[ \\t]*["\']' + name + '["\'][ \\t]*,[ \\t]*["\'](\\\\?["\']))' +
      '((?:(?!\\\\?["\'])[^\\r\\n]){6,})(?=\\2)', 'g' + i),
    // a string in parentheses or a wrapper that only holds it: `password: SecretStr = SecretStr("…")`, `[]byte("…")`
    new RegExp('(' + start + '["\']?(?:[ \\t]*:[ \\t]*[\\w.]{1,40})?[ \\t]*:?[=:][ \\t]*(?:new[ \\t]+)?(?:(?:pydantic\\.)?Secret(?:Str|Bytes)|' +
      'SecretString::(?:new|from)|String(?:::from)?|std::string|str|aws\\.String|Buffer\\.from|\\[\\]byte|Some)?\\([ \\t]*' + STRING_VALUE, 'g' + i)
  ];
  }
  var FALLBACK_SECRET_RES = fallbackSecretRes(KEY_WORDS, 'i').concat(fallbackSecretRes(CAMEL_ENDINGS, ''));
  var PROSE_VALUE_RE = /^\s*[A-Za-z][A-Za-z',]*(?: [A-Za-z',]+)+[.!?:]*\s*$/;
  function opensInsideString(prefix, quoteChar) {
    return prefix.charAt(0) === quoteChar && prefix.indexOf(quoteChar, 1) === (prefix.slice(-1) === quoteChar ? prefix.length - 1 : -1);
  }
  // Code between two string literals, not a value: `"password = '" + pw + "'"`, `'{"password": "' . $pw . '"}'` (#164)
  var CODE_BETWEEN_STRINGS_RE = /^["'`]?[ \t]*[+.,;:)&|%}\]](?:.*[ \t"'`(])?$/;
  // Laravel validation rules and casts under a secret's name: 'required|min:8', 'nullable|string', 'hashed'
  var VALIDATION_RULE_RE = /^(?:required(?:_[a-z_]+)?|nullable|sometimes|filled|present|bail|string|confirmed|hashed|encrypted|(?:min|max|size|between|regex|same|different)(?=:))(?::[^|]*)?(?:\|[a-z_]+(?::[^|]*)?)*$/;
  // YAML (#156): a key whose value is a block scalar, and tags whose value names a secret stored elsewhere
  // (Home Assistant !secret, CloudFormation !Ref)
  var YAML_BLOCK_KEY_RE = /^([ \t]*(?:-[ \t]+)?)(["']?)([A-Za-z0-9_.-]+)\2[ \t]*:[ \t]*(?:(?:&[^\s"']+|!!?[\w!]*)[ \t]+)*[|>][-+0-9]{0,2}[ \t]*(?:#.*)?\r?$/;
  var YAML_REFERENCE_TAG_RE = /:[ \t]*!(?:secret|env_var|include|Ref|GetAtt|ImportValue)[ \t]+[^\s]+$/;
  // WordPress keys and salts in wp-config.php (#154)
  var WP_SALT_NAME_RE = /^(?:SECURE_AUTH|AUTH|LOGGED_IN|NONCE)_(?:KEY|SALT)$/;
  // Secret stores that take NAME=VALUE pairs (#53): every value is a secret, whatever its name; `vault kv put k=@file`
  // reads a file.
  var SECRET_STORE_SET_RE = /(\b(?:(?:fly|flyctl|doppler|supabase)[ \t]+secrets[ \t]+set|vault[ \t]+kv[ \t]+(?:put|patch))\b)((?:[^\r\n|;&]|\\\r?\n)*)/g;
  // An operator and a password in a Redis ACL; a placeholder is neither (#196)
  function aclPassword(notOperator) {
    var PLACEHOLDER = '<[A-Z][A-Z0-9_]*_\\d+>';
    return new RegExp('((?:^|[ \\t])(?!' + PLACEHOLDER + (notOperator || '') + ')[<>])((?:(?!' + PLACEHOLDER + ')[^\\s\'"])+)', 'g');
  }
  // Commands that can hold several secrets (#60): each match is the whole command, then every secret option or pair in
  // it is replaced. openssl enc -k <password> / -K <hex key>; ssh-keygen -P <old> -N <new passphrase>;
  // `rclone config create|update|password <remote> …` `key value` (or key=value) pairs, only secret keys, a JSON token
  // left to rule 11a.
  var COMMAND_SECRET_RES = [
    [/(\bopenssl[ \t])((?:[^\r\n|;&]|\\\r?\n)*)/g, /((?:^|[ \t])-[kK][ \t]+['"]?)([^\s'"<{,][^\s'"]*)/g],
    [/(\bssh-keygen[ \t])((?:[^\r\n|;&]|\\\r?\n)*)/g, /((?:^|[ \t])-[NP][ \t]+['"]?)([^\s'"<{,][^\s'"]*)/g],
    [/(\brclone[ \t]+config[ \t]+(?:create|update|password)[ \t]+[^\s|;&]+)((?:[^\r\n|;&]|\\\r?\n)*)/g,
      /((?:^|[ \t])(?:pass|password2?|passphrase|secret|secret_access_key|session_token|client_secret|token|bearer_token|access_token|key|account_key|app_key|api_key|sas_url)(?:[ \t]+|=)['"]?)([^\s'"{][^\s'"]*)/g],
    // remote desktops, Wi-Fi and Windows remoting (#210)
    [/(\b(?:xfreerdp|wfreerdp|wlfreerdp|sdl-freerdp)3?\b)((?:[^\r\n|;&]|\\\r?\n)*)/g, /((?:^|[ \t])\/g?p:['"]?)([^\s'"]+)/g],
    [/(\b(?:rdesktop|evil-winrm|crackmapexec|netexec|nxc)[ \t])((?:[^\r\n|;&]|\\\r?\n)*)/g, /((?:^|[ \t])-p[ \t]+['"]?)(?![^\s'"]+\.(?:txt|lst)\b)([^\s'"<][^\s'"]*)/g],
    [/(\bnmcli[ \t])((?:[^\r\n|;&]|\\\r?\n)*)/g,
      /((?:^|(?<!(?:-[gf]|--get-values|--fields)[ \t]{0,9})[ \t])(?:password|(?:wifi-sec|802-11-wireless-security)\.(?:psk|wep-key\d)|802-1x\.password)[ \t]+['"]?)((?<=['"])[^'"\r\n]+|[^\s'"<[][^\s'"]*)/g],
    // Impacket: `psexec.py domain/user:password@host`, `getTGT.py domain/user:password`, `-hashes <LM>:<NT>`
    [new RegExp('(\\b(?:impacket-\\w{1,30}|(?:psexec|smbexec|wmiexec|atexec|dcomexec|secretsdump|smbclient|mssqlclient|rpcdump|samrdump|lookupsid|services|reg|ntlmrelayx|ticketer|' +
      'getTGT|getST|getPac|findDelegation|addcomputer|GetUserSPNs|GetNPUsers|GetADUsers)\\.py)[ \\t])([^\\r\\n]*)', 'g'),
      /((?:^|[ \t])(?:-hashes[ \t]{1,9}|['"]?(?:[\w.-]{1,100}\/)?[\w.$-]{1,100}:))((?<=-hashes[ \t]{1,9})[^\s'"]+|[^\s'"]+(?=@)|(?<=\/[\w.$-]{1,100}:)[^\s'"]+)/g],
    // Redis ACL users (#153): `user <name> on >password` in redis.conf / users.acl and `ACL SETUSER <name> … >password`;
    // '<password' removes one, which still names it
    [/(^[ \t]*user[ \t]+[^\s]+)(?=[^\r\n]*[ \t](?:on|off|nopass|resetpass|[~+&-][^\s]+)(?:[ \t]|\r?$))([^\r\n]*)/gm, aclPassword()],
    [/(\bACL[ \t]+SETUSER[ \t]+[^\s]+)((?:[^\r\n|;&]|\\\r?\n)*)/gi, aclPassword()],
    // Without an ACL word, `user Jane <jane@…>` is prose; `user alice >password` is still a rule
    [/(^[ \t]*user[ \t]+[^\s]+)([^\r\n]*)/gm, aclPassword('|<[^\\s<>]+>[.,;:)]*(?:[ \\t\\r]|$)')]
  ];
  // Network device and server configuration (#188). The keywords start the line, after a device prompt at most, so prose
  // and `no snmp-server community` stay. TYPE is Cisco's encryption type, VALUE the password, END the end of the line.
  function configRule(words, end, flags) {
    var TYPE = '(?:[0-9][ \\t]+)?["\']?';
    var VALUE = '((?!(?:public|private|required|authentication|login|policy|protection|reset|sync\\w*|manager|prompt|encryption|rotation|hashing|expiry|change|' +
      'complexity|recovery|visibility|access|storage|and|or|is|are)\\b)[^\\s\'"<{,;][^\\s\'";]*)';
    return new RegExp('^((?:[\\w.()-]{1,64}[#>])?[ \\t]*(?:' + words + ')[ \\t]+' + TYPE + ')' + VALUE + (end || '(?=["\']?;?[ \\t]*\\r?$)'), 'gm' + (flags || ''));
  }
  var AFTER_ACCOUNT = '(?=["\']?(?:[ \\t]+(?:role|privilege|group|encrypted|pbkdf2|nt-encrypted|mschap|level)\\b[^\\r\\n]{0,200})?[ \\t]*\\r?$)';
  var CONFIG_PASSWORD_RES = [
    configRule('enable[ \\t]+(?:secret|password)(?:[ \\t]+level[ \\t]+\\d{1,2})?|passwd', AFTER_ACCOUNT),
    configRule('username[ \\t]+(?!and\\b|or\\b)[^\\s]{1,100}(?:[ \\t]+(?:privilege|role|group)[ \\t]+[\\w-]{1,60}){0,3}[ \\t]+(?:algorithm-type[ \\t]+\\w{1,20}[ \\t]+)?(?:secret|password)', AFTER_ACCOUNT),
    configRule('(?:set[ \\t]+)?snmp-server[ \\t]+community|(?:ro|rw)community6?|snmp-agent[ \\t]+community[ \\t]+(?:read|write)(?:[ \\t]+(?:simple|cipher))?', '(?=["\']?(?:[ \\t]|\\r?$))'),
    configRule('snmp-server[ \\t]+host[ \\t]+(?:[\\w-]{1,40}[ \\t]+)?[\\w.:-]{1,100}(?:[ \\t]+(?:traps|informs|vrf[ \\t]+\\S{1,60}|version[ \\t]+(?:1|2c|3[ \\t]+\\w{1,10}))){0,4}',
      '(?=["\']?(?:[ \\t]|\\r?$))'),
    configRule('crypto[ \\t]+isakmp[ \\t]+key', '(?=["\']?[ \\t]+(?:address|hostname)\\b)'),
    configRule('(?:(?:radius|tacacs)-server|server-private)[ \\t](?:[^\\r\\n]{0,200}?[ \\t])?key'),
    configRule('neighbor[ \\t]+[^\\s]{1,100}[ \\t]+password|ip[ \\t]+ospf[ \\t]+(?:authentication-key|message-digest-key[ \\t]+\\d{1,3}[ \\t]+md5)|key-string|' +
      'ppp[ \\t]+(?:chap|pap[ \\t]+sent-username[ \\t]+[^\\s]{1,100})[ \\t]+password|wpa-psk[ \\t]+(?:ascii|hex)|(?:ikev[12][ \\t]+)?(?:local-|remote-)?pre-shared-key(?:[ \\t]+(?:local|remote|ascii-text))?'),
    configRule('(?:local-user[ \\t]+[^\\s]{1,100}|super)[ \\t]+password[ \\t]+(?:simple|cipher|irreversible-cipher|hash)'),
    // indented under `line vty 0 4` or a server block: with a type, or with a digit or a symbol in the value
    configRule('(?:key|password|secret)[ \\t]+[05-9](?=[ \\t]+[^\\s]{6})'),
    /^([ \t]+password[ \t]+)(?=\S{0,80}[\d!@#$%^&*])([^\s'"<{(,;=:@][^\s'"(),;]{5,})(?=[ \t]*\r?$)/gm,
    // Junos `encrypted-password "…"`
    /(\bencrypted-password[ \t]+["']?)([^\s'"<;]+)/g,
    // pppd chap-secrets and pap-secrets: client, server, secret, addresses
    /^([ \t]*(?:"[^"\r\n]{1,100}"|[^\s"#]{1,100})[ \t]+(?:\*|x?l2tpd|pptpd|ppp\w{0,20})[ \t]+["']?)([^\s'"]{4,})(?=["']?[ \t]+(?:\*|(?:\d{1,3}\.){3}\d{1,3}\S{0,20})[ \t]*\r?$)/gm,
    // `echo "user:…" | chpasswd`, `chpasswd <<< "user:…"`, `echo … | passwd --stdin user`
    /(\b(?:echo|printf)[ \t]+(?:-[neE]+[ \t]+){0,3}['"]?[\w.@+-]{1,64}:)([^\s'"|]+)(?=['"]?[ \t]*\|[ \t]*(?:sudo[ \t]+)?(?:\/usr\/sbin\/)?chpasswd\b)/g,
    /(\bchpasswd(?:[ \t]+-\S{1,20}){0,3}[ \t]*<<<[ \t]*['"]?[\w.@+-]{1,64}:)([^\s'"|]+)/g,
    /(\b(?:echo|printf)[ \t]+(?:-[neE]+[ \t]+){0,3}['"]?)([^\s'"|]+)(?=['"]?[ \t]*\|[ \t]*(?:sudo[ \t]+)?passwd\b[^\r\n|;&]{0,80}--stdin)/g,
    // Oracle tools: `sqlplus [-S] user/…@host`; `/nolog` and `/ as sysdba` name no user, `@dir/file` is a script
    /(\b(?:sqlplus|sqlcl|expdp|impdp|sqlldr|rman)(?:\.exe)?[ \t](?:(?!\b(?:sqlplus|sqlcl|expdp|impdp|sqlldr|rman)\b)[^\r\n|;&]){0,200}?(?:userid=|(?<![\w.\/@=$#-]))["']?[\w$#]{1,64}\/["']?)([^\s'"\/]+(?=@)|[^\s'"\/@]+(?=["']?(?:[ \t\r\n;|&]|$)))/g,
    // Unattended installs and HAProxy (#222): kickstart `rootpw [--plaintext] P` and `sshpw --username=x P` (also slapd.conf
    // `rootpw P`), debconf `d-i passwd/root-password password P`, `stats auth user:P`, `user x insecure-password P`
    /^([ \t]*(?:rootpw|sshpw)(?:[ \t]+--(?:plaintext|allow-ssh|username=\S{1,64})){0,3}[ \t]+["']?)([^\s'"{<-][^\s'"]*)(?=["']?(?:[ \t]+--(?:plaintext|allow-ssh))*[ \t]*\r?$)/gm,
    /((?:^|['"])[ \t]*[\w.+-]{1,60}[ \t]+[\w.+-]{1,60}\/[\w.\/+-]{0,60}?pass(?:word|wd|phrase)[\w.-]{0,30}[ \t]+password[ \t]+)([^\s'"<]{3,})(?=['"]|[ \t]*\r?$)/gm,
    /^([ \t]*stats[ \t]+auth[ \t]+["']?[^\s:'"]{1,64}:)([^\s'"]+)/gm,
    /^([ \t]*user[ \t]+[^\s]{1,100}[ \t]+insecure-password[ \t]+["']?)([^\s'"]+)/gm,
    // SMTP `AUTH PLAIN <base64 of user and password>`
    /(\bAUTH[ \t]+PLAIN[ \t]+)(?=[^\s]{0,200}[a-z])(?=[^\s]{0,200}[A-Z])([A-Za-z0-9+\/]{8,1000}={0,2})/g
  ];
  // `snmp-server user <name> <group> v3 auth sha … priv aes 128 …`
  COMMAND_SECRET_RES.push([/(^(?:[\w.()-]{1,64}[#>])?[ \t]*snmp-server[ \t]+user[ \t]+[^\s]+)([^\r\n]*)/gm,
    /((?:^|[ \t])(?:auth[ \t]+(?:md5|sha[\w-]{0,8})|priv[ \t]+(?:3?des|aes(?:[ \t-]?\d{3})?))[ \t]+)([^\s'"]+)/gi]);

  // Password hashes as crypt(3) and its relatives write them (#188): /etc/shadow, .htpasswd, bcrypt, argon2, Cisco type 8
  // and 9, Django. Fixed lengths; `$` may be escaped as `\$` or, for Docker Compose, `$$`.
  var STORED_HASH_RE = new RegExp(('(?<![\\w$\\\\])(?:DOLLAR(?:' + [
    '(?:1|apr1)DOLLAR[./\\w]{1,8}DOLLAR[./A-Za-z0-9]{22}',
    '5DOLLAR(?:rounds=\\d{1,9}DOLLAR)?[^\\s$:\'"\\\\]{0,16}DOLLAR[./A-Za-z0-9]{43}',
    '6DOLLAR(?:rounds=\\d{1,9}DOLLAR)?[^\\s$:\'"\\\\]{0,16}DOLLAR[./A-Za-z0-9]{86}',
    '(?:y|gy|7)DOLLAR[./A-Za-z0-9]{1,30}DOLLAR[./A-Za-z0-9]{1,86}DOLLAR[./A-Za-z0-9]{43}',
    '2[abxy]?DOLLAR\\d\\dDOLLAR[./A-Za-z0-9]{53}',
    'argon2(?:id|i|d)DOLLAR(?:v=\\d{1,3}DOLLAR)?[mtp=,\\d]{5,40}DOLLAR[A-Za-z0-9+/]{11,90}DOLLAR[A-Za-z0-9+/]{27,90}',
    '[89]DOLLAR[./A-Za-z0-9]{14}DOLLAR[./A-Za-z0-9]{43}',
    'PDOLLAR[./A-Za-z0-9]{31}'
  ].join('|') + ')|pbkdf2_sha(?:1|256|512)DOLLAR\\d{1,9}DOLLAR[^\\s$:\'"\\\\]{1,64}DOLLAR[A-Za-z0-9+/]{27,90}={0,2})(?![./A-Za-z0-9])|(?<=["\'])\\$9\\$[./A-Za-z0-9-]{8,200}(?=["\'])')
    .replace(/DOLLAR/g, '(?:\\\\\\$|\\$\\$?)'), 'g');

  // A password on a later line than its name (#188): a multipart form field, also with `\r\n` written out, and the base64
  // answer to an SMTP server's `334 UGFzc3dvcmQ6` ("Password:")
  var FORM_FIELD_RE = /(form-data;[ \t]*name=\\?"([^"\\\r\n]{1,100})\\?"(?:(?:\r?\n|\\r\\n|\\n)[^\r\n\\]{1,200}){0,3}(?:(?:\r?\n){2}|(?:\\r\\n){2}|(?:\\n){2}))([^\r\n\\]{1,500})/g;
  var SMTP_PASSWORD_RE = /(\b334[ \t]+UGFzc3dvcmQ6[^\r\n]{0,60}\r?\n(?:reply:[^\r\n]{0,200}\r?\n){0,2}[ \t]*(?:(?:C|client|send):|>{1,3}|-{1,2}>|~>)?[ \t]*(?:b?['"])?)([A-Za-z0-9+\/]{4,400}={0,2})(?=\\r|['"]|\s|$)/gi;
  // unattend.xml `<AdministratorPassword><Value>P</Value>` and cloud-init `chpasswd:` with `user:password` lines (#222)
  var UNATTEND_PASSWORD_RE = /(<(?:\w{1,20}:)?\w{0,60}Password(?:\s[^<>]{0,200})?>\s{0,200}(?:<PlainText>[^<>]{0,20}<\/PlainText>\s{0,200})?<Value>)([^<\r\n]{1,500})(?=<\/Value>)/gi;
  var CHPASSWD_LIST_RE = /^([ \t]*)(?:-[ \t]+)?chpasswd:[ \t]*(?:#[^\r\n]*)?(?:\r?\n(?:\1[ \t]+[^\r\n]*|[ \t]*(?=\r?\n)))+/gm;
  var CHPASSWD_USER_RE = /(\n[ \t]+(?:-[ \t]+)?["']?[\w.@$-]{1,64}:)([^\s'"][^\s'"]*)(?=["']?[ \t]*(?:\r?\n|\r?$))/g;
  function laterLineSecrets(text) {
    var hits = [];
    text.replace(UNATTEND_PASSWORD_RE, function (full, prefix, value, offset) {
      // Windows writes this over a password it has used
      if (isCliPassword(value) && !/^\*SENSITIVE\*DATA\*DELETED\*$/.test(value)) hits.push({ start: offset + prefix.length, end: offset + full.length });
      return full;
    });
    text.replace(CHPASSWD_LIST_RE, function (block, indent, at) {
      block.replace(CHPASSWD_USER_RE, function (full, prefix, value, offset) {
        // `R` and `RANDOM` ask cloud-init to make one up; a hash is left to STORED_HASH_RE
        if (isCliPassword(value) && !/^(?:R|RANDOM|\$\w{1,2}\$.*)$/.test(value)) hits.push({ start: at + offset + prefix.length, end: at + offset + full.length });
        return full;
      });
      return block;
    });
    text.replace(FORM_FIELD_RE, function (full, prefix, name, value, offset) {
      if (isSecretName(name) && !isSkippableEnvValue(value) && isCliPassword(value)) hits.push({ start: offset + prefix.length, end: offset + full.length });
      return full;
    });
    text.replace(SMTP_PASSWORD_RE, function (full, prefix, value, offset) {
      hits.push({ start: offset + prefix.length, end: offset + full.length });
      return full;
    });
    return hits;
  }

  var SECRET_NAME_RE = new RegExp(SECRET_STEMS + '|(?:' + SECRET_ENDINGS + ')$', 'i');
  function isSecretName(name) {
    return SECRET_NAME_RE.test(name) || new RegExp(CAMEL_ENDINGS + '$').test(name);
  }

  // A secret's name and its value in two fields (#171): Kubernetes and ECS `name:` / `value:`, AWS tags, CloudFormation
  // parameters, Postman, Terraform lists and aws_ssm_parameter; at most three plain fields may stand between them.
  // Each rule ends right before the value, or captures it. Every gap is bounded, so they stay linear.
  function pairRules(words, i) {
    var NAME = '[\\w.:/ -]{0,100}?(?:' + words + ')';
    var NAME_KEY = '["\']?(?:[Nn]ame|[Kk]ey|ParameterKey)["\']?[ \\t]*[:=][ \\t]*';
    var VALUE_KEY = '["\']?(?:[Vv]alue|ParameterValue)["\']?[ \\t]*[:=][ \\t]*';
    var SEP = '(?:[ \\t]*,)?(?:[ \\t]*(?:#|//)[^\\r\\n]{0,200}(?=[\\r\\n]))?\\s{0,200}';
    var FIELD = '(?!' + NAME_KEY + '|' + VALUE_KEY + ')["\']?[\\w-]{1,40}["\']?[ \\t]*[:=][ \\t]*(?:"[^"\\r\\n]{0,200}"|\'[^\'\\r\\n]{0,200}\'|[\\w./-]{1,80})' + SEP;
    var QUOTED_NAME = '(?:(["\'])(' + NAME + ')\\2|(' + NAME + ')(?=[\\s,]))';
    return {
      forward: new RegExp('(?<![\\w$-])(' + NAME_KEY + ')' + QUOTED_NAME + '(' + SEP + '(?:' + FIELD + '){0,3}?(?<![\\w.-])(?:[\\w.-]{1,60}\\[\\d{1,4}\\]\\.)?)(' + VALUE_KEY + ')', 'g' + i),
      // the value first, as the first field of its object
      captured: [
        new RegExp('((?<=[{(]\\s{0,80}|(?:^|\\n)[ \\t]{0,80}-[ \\t]{1,8})' + VALUE_KEY + '["\']?)((?<=")[^"\\r\\n]{6,500}(?=")|(?<=\')[^\'\\r\\n]{6,500}(?=\')|(?<!["\'])[^\\s"\',{}[\\]]{6,200})' +
          '(?=["\']?' + SEP + '(?:' + FIELD + '){0,3}?' + NAME_KEY + '(["\']?)' + NAME + '\\3(?=[\\s,})]|$))', 'g' + i),
        // Terraform `variable "db_password" { default = "…" }`
        new RegExp('(\\bvariable[ \\t]+"' + NAME + '"[ \\t]*\\{\\s{0,200}(?:(?!default\\b)\\w{1,40}[ \\t]*=[^\\r\\n]{0,300}\\r?\\n\\s{0,200}){0,6}default[ \\t]*=[ \\t]*")([^"\\r\\n]{6,500})(?=")', 'g' + i),
        // Spring <property name="password"><value>…</value>, Hadoop <name>db.password</name><value>…</value>
        new RegExp('(<[\\w:.-]+[^<>]{0,300}?\\s(?:name|key)=["\']' + NAME + '["\'][^<>]{0,300}>\\s{0,200}<value>)([^<\\r\\n]{6,500})(?=</value>)', 'g' + i),
        new RegExp('(<name>\\s{0,20}' + NAME + '\\s{0,20}</name>\\s{0,200}<value>)([^<\\r\\n]{6,500})(?=</value>)', 'g' + i)
      ]
    };
  }
  var PAIR_RULES = [pairRules(SECRET_NAME_ENDINGS + '|CREDENTIALS?', 'i'), pairRules(CAMEL_ENDINGS, '')];
  var PAIR_VALUE_RE = /(["'`])((?:(?!\1)[^\\\r\n]|\\.)*)\1/y;
  // a form's label for a password field, not a password
  var LABEL_RE = /\b(?:your|enter|here|password|secret|token|key|required)\b/i;

  function isNamedValue(value, name) {
    return !isSkippableEnvValue(value) && value.toLowerCase() !== name.toLowerCase() && !VALIDATION_RULE_RE.test(value) &&
      !(PROSE_VALUE_RE.test(value) && LABEL_RE.test(value));
  }

  /** The values of secrets named in a neighbouring field: { start, end } offsets in `text` (#171). */
  function pairedSecrets(text) {
    var hits = [];
    if (!/value\b|\bvariable\b/i.test(text)) return hits;
    var add = function (start, value, name) {
      if (isNamedValue(value, name) && !isPlainCredentialsValue(name, value)) hits.push({ start: start, end: start + value.length });
    };
    PAIR_RULES.slice(0, CAMEL_KEY_RE.test(text) ? 2 : 1).forEach(function (rules) {
      var m;
      rules.forward.lastIndex = 0;
      while ((m = rules.forward.exec(text))) {
        var at = m.index + m[0].length;
        var name = m[3] || m[4];
        PAIR_VALUE_RE.lastIndex = at;
        var quoted = PAIR_VALUE_RE.exec(text);
        rules.forward.lastIndex = at;
        if (quoted) {
          add(at + 1, quoted[2], name);
          continue;
        }
        var value = readBareValue(text, at, at - m[6].length, m[6]);
        // JavaScript or Terraform: `{ name: "password", value: form.password }`, `value = var.db_password`
        if (m[2] && (m[5].indexOf(',') >= 0 || /=[ \t]*$/.test(m[6]))) continue;
        if (isUnquotedCodeValue(m[6], value) || /^[&*!]/.test(value)) continue;
        if (m[5].indexOf(',') >= 0 && !/[^A-Za-z_$.]/.test(value)) continue;
        add(at, value, name);
      }
      rules.captured.forEach(function (re) {
        text.replace(re, function (full, prefix, value) {
          var offset = arguments[arguments.length - 2];
          add(offset + prefix.length, value, '');
          return full;
        });
      });
    });
    return hits;
  }

  // A secret's name as the key of an object that holds its value (#194): `terraform output -json`, ARM and CloudFormation
  // parameters, workflow inputs. The object is in braces, or indented below its name (YAML).
  function nestedRules(words, i) {
    var NAME = '(["\']?)((?<![\\w.$-])[\\w.-]{0,100}?(?:' + words + '))';
    return {
      braces: new RegExp(NAME + '\\1[ \\t]{0,20}[:=]\\s{0,80}\\{', 'g' + i),
      indented: new RegExp('^([ \\t]{0,80})' + NAME + '\\2:[ \\t]{0,20}(?:#[^\\r\\n]{0,200})?\\r?\\n', 'gm' + i)
    };
  }
  var NESTED_RULES = [nestedRules(SECRET_NAME_ENDINGS, 'i'), nestedRules(CAMEL_ENDINGS, '')];
  var NESTED_LIMIT = 2000;
  // HCL separates its fields by lines, so plain ones may come first in the same piece
  var NESTED_FIELD_RE = /^((?:[\w-]{1,40}[ \t]*=[ \t]*(?:"[^"\r\n]{0,200}"|[\w.]{1,80})[ \t]*\r?\n\s{0,200}){0,8}(["']?)(?:[Vv]alue|[Dd]efault(?:Value)?)\2\s{0,20}[:=]\s{0,20}(["'`]))((?:(?!\3)[^\\\r\n]|\\.)*)\3/;
  var YAML_LINE_RE = /([ \t]*)([^\n]*)(?:\n|$)/y;
  var YAML_FIELD_RE = /^((["']?)(?:[Vv]alue|[Dd]efault(?:Value)?)\2:[ \t]{1,20}(["']?))(.{6,500}?)\3(?:[ \t]{1,20}#.*)?[ \t\r]{0,20}$/;

  /** The values inside an object named after a secret, as { start, end } offsets in `text` (#194). */
  function nestedSecrets(text) {
    var hits = [];
    if (!/value|default/i.test(text)) return hits;
    var add = function (start, value, name) {
      if (isNamedValue(value, name)) hits.push({ start: start, end: start + value.length });
    };
    NESTED_RULES.slice(0, CAMEL_KEY_RE.test(text) ? 2 : 1).forEach(function (rules) {
      var m;
      rules.braces.lastIndex = rules.indented.lastIndex = 0;
      while ((m = rules.braces.exec(text))) {
        callArguments(text, rules.braces.lastIndex, NESTED_LIMIT).forEach(function (piece) {
          var field = NESTED_FIELD_RE.exec(piece.text);
          if (field) add(piece.start + field[1].length, field[4], m[2]);
        });
      }
      while ((m = rules.indented.exec(text))) {
        var children = '';
        YAML_LINE_RE.lastIndex = rules.indented.lastIndex;
        for (var lines = 0; lines < 12; lines++) {
          var at = YAML_LINE_RE.lastIndex;
          var line = YAML_LINE_RE.exec(text);
          if (/^\r?$|^#/.test(line[2])) continue;
          if (line[1].length <= m[1].length) break;
          children = children || line[1];
          var field = line[1] === children && YAML_FIELD_RE.exec(line[2]);
          // a tag, an alias, a block or a flow collection is not a plain value
          if (field && (field[3] || !/^[&*!|>{[]/.test(field[4]))) add(at + line[1].length + field[1].length, field[4], m[3]);
        }
      }
    });
    return hits;
  }

  // Tables (#181): the secret's name is a column header and its value stands in a later row. CSV with `,` `;` or tab,
  // psql, mysql, Markdown and box-drawing tables, `a|b` lists, and Python or JSON rows.
  var TABLE_HINT_RE = new RegExp('secret|pass|pwd|pw|psk|token|key|' + LOCAL_NAMES, 'i');
  var COLUMN_NAME_RE = /^[\w?\u0080-\uffff][\w?\u0080-\uffff .#\/@-]{0,60}(?: ?\([^()]{0,40}\))?$/;
  // `password_changed_at`, `access_key_1_active`: about a secret, not the secret
  var ABOUT_SECRET_RE = new RegExp('^(?:is|has|needs?|must|require[sd]?|num|max|min)_|_(?:ids?|arn|names?|types?|at|on|by|date|time|timestamp|ts|age|days|ttl|' +
    'expir\\w*|enabled|disabled|active|status|state|used|change[ds]?|created|updated|modified|rotated|rotation|last_\\w+|counts?|length|len|limit|attempts|' +
    'failures|errors?|required|policy|hint|question|region|service|ur[li]|path|file|version|strength|score|scopes?|lifetime|history|require_current)$', 'i');
  var STATEMENT_RE = /^(?:select|insert|update|delete|from|where|import|export|return|def|var|let|const|class|public|private|and|or|the)\b/i;
  var EMPTY_CELL_RE = /^(?:\W*(?:null|none|nil|n\/a|not[ _]\w+|no[ _]\w+|empty|unknown|redacted|hidden|varchar)\W*|[*•.xX_-]+|\d{4}-\d\d-\d\d(?:[T ].*)?)$/i;
  var NUMBER_CELL_RE = /^-?\d+(?:\.\d+)?$/;
  var ENV_NAME_RE = /^[A-Z][A-Z0-9]*(?:_[A-Z0-9]+)+$/;
  // rules between rows, also Markdown's |---|
  var TABLE_RULE_RE = /^(?=.*[-=\u2500-\u257f])[\s|+:=\-\u2500-\u257f]+$/;

  var LOCAL_COLUMN_RE = new RegExp('(?:' + LOCAL_NAMES + ')$', 'i');
  function isSecretColumn(name) {
    var words = name.replace(/([a-z0-9])([A-Z])/g, '$1_$2').replace(/[ .-]+/g, '_');
    return (isSecretName(words) || LOCAL_COLUMN_RE.test(words)) && !ABOUT_SECRET_RE.test(words);
  }

  /** `weak`: the table may be prose, documentation or code, so the value must look like a password. */
  function isSecretCell(name, value, weak) {
    if (isSkippableEnvValue(value) || EMPTY_CELL_RE.test(value)) return false;
    if (ENV_NAME_RE.test(value) && isSecretName(value)) return false;
    // tokens are also words (NLP) and design values
    if (/token$/i.test(name) && (/\s/.test(value) || !(value.length >= 16 || (/\d/.test(value) && /[A-Za-z]/.test(value))))) return false;
    return !weak || (!/\s/.test(value) && isProsePassword(value));
  }

  /** The secret columns of a header row ({ index: name }), or null when the row is no header or names no secret. */
  function secretColumns(names) {
    var columns = null;
    var filled = 0;
    for (var i = 0; i < names.length; i++) {
      if (!names[i]) continue;
      if (!COLUMN_NAME_RE.test(names[i]) || STATEMENT_RE.test(names[i])) return null;
      filled++;
      if (isSecretColumn(names[i])) (columns = columns || {})[i] = names[i];
    }
    // one trailing comma: an argument list, not a header
    if (names.length > 1 && (filled < 2 || (!names[names.length - 1] && names[names.length - 2]))) return null;
    return columns;
  }

  function trimmedCell(text, start, end) {
    while (start < end && /\s/.test(text.charAt(start))) start++;
    while (end > start && /\s/.test(text.charAt(end - 1))) end--;
    return { start: start, end: end };
  }

  var QUOTED_CELL_RE = / *"((?:[^"]|""){0,4000})" *(?=[,;\t\r\n]|$)/y;
  /** One CSV record from `at`; a quoted cell may hold delimiters and line breaks. */
  function delimitedRow(text, at, delimiter) {
    var cells = [];
    for (;;) {
      QUOTED_CELL_RE.lastIndex = at;
      var quoted = QUOTED_CELL_RE.exec(text);
      var after = quoted ? text.charAt(at + quoted[0].length) : '';
      if (quoted && (after === delimiter || !/[,;\t]/.test(after))) {
        var open = at + quoted[0].indexOf('"') + 1;
        cells.push({ start: open, end: open + quoted[1].length });
        at += quoted[0].length;
      } else {
        var stop = at;
        while (stop < text.length && text.charAt(stop) !== delimiter && text.charAt(stop) !== '\n') stop++;
        cells.push(trimmedCell(text, at, stop));
        at = stop;
      }
      if (text.charAt(at) !== delimiter) break;
      at++;
    }
    return { cells: cells, next: lineEnd(text, at) + 1 };
  }

  /** `spaced`: only a bar with blanks around it divides cells, so a password may hold one. */
  function barRow(text, at, end, spaced) {
    var cells = [];
    var line = trimmedCell(text, at, end);
    var from = line.start;
    for (var i = line.start; i <= line.end; i++) {
      var bar = i < line.end && /[|\u2502\u2503\u2551]/.test(text.charAt(i));
      if (bar && spaced && !((i === line.start || /\s/.test(text.charAt(i - 1))) && (i === line.end - 1 || /\s/.test(text.charAt(i + 1))))) continue;
      if (!bar && i < line.end) continue;
      cells.push(trimmedCell(text, from, i));
      from = i + 1;
    }
    if (/[|\u2502\u2503\u2551]/.test(text.charAt(line.start))) {
      cells.shift();
      if (cells.length > 1 && from > line.end) cells.pop();
    }
    return { cells: cells, next: end + 1 };
  }

  function lineEnd(text, at) {
    var end = text.indexOf('\n', at);
    return end < 0 ? text.length : end;
  }

  // what a tool prints before each line: a number (`cat -n`, `grep -n`, file viewers), a diff mark, or `Output: `
  var LINE_PREFIX_RE = /(?:([ \t]*\d{1,7}(?:[:|→\t]|\. ))|([+-])(?=[\w"|])|[A-Z][a-z]+: )?/y;
  function rowStart(text, at, header) {
    LINE_PREFIX_RE.lastIndex = at;
    var prefix = LINE_PREFIX_RE.exec(text);
    if (!header || (prefix[1] && header.numbered) || (prefix[2] && header.diff)) at += prefix[0].length;
    return { at: at, numbered: Boolean(prefix[1]), diff: Boolean(prefix[2]) };
  }

  /** How to read the table whose header is the line at `at`: { columns, count, weak, read, next }, or null. */
  function tableHeader(text, at, end) {
    var first = rowStart(text, at);
    var line = text.slice(first.at, end);
    var bars = /[|\u2502\u2503\u2551]/.test(line);
    var following = end < text.length ? rowStart(text, end + 1, first).at : text.length;
    var rule = text.slice(following, lineEnd(text, following));
    var ruled = TABLE_RULE_RE.test(rule);
    var single = !bars && ruled && /^-+\s*$/.test(rule) && /^ /.test(line); // psql with one column
    var table = null;
    var use = function (read, weak) {
      var row = read(first.at, end);
      if (row.next > end + 1) return false;
      var columns = secretColumns(row.cells.map(function (cell) { return text.slice(cell.start, cell.end); }));
      if (!columns) return false;
      table = { columns: columns, count: row.cells.length, indexed: row.cells[0].start === row.cells[0].end, weak: weak, read: read, prefix: first, next: end + 1 };
      return true;
    };
    if (single) {
      // its rows start with a blank and end at `(1 row)`; a Markdown heading has neither
      if (/^[^\n]*\n(?: [^\n]*\n){1,5000}\(\d+ rows?\)/.test(text.slice(end + 1, end + 200000))) use(function (from, to) {
        return { cells: text.charAt(from) === ' ' ? [trimmedCell(text, from, to)] : [], next: to + 1 };
      }, false);
      return table;
    }
    if (bars) {
      var spaced = /(?:^|\s)[|\u2502\u2503\u2551](?:\s|$)/.test(line);
      var drawn = /[\u2502\u2503\u2551]/.test(line) || (ruled && rule.indexOf('+') >= 0);
      if (!drawn && !ruled && spaced) return null;
      use(function (from, to) {
        var row = barRow(text, from, to, spaced);
        return table && spaced && row.cells.length !== table.count ? barRow(text, from, to, false) : row;
      }, !drawn && ruled);
      return table && (table.count > 1 || drawn) ? table : null;
    }
    ['\t', ';', ','].some(function (delimiter) {
      if (line.indexOf(delimiter) < 0) return false;
      return use(function (from) { return delimitedRow(text, from, delimiter); }, delimiter !== '\t' && line.indexOf(delimiter + ' ') >= 0 ? 'unless numbered' : false);
    });
    return table;
  }

  function tableSecrets(text) {
    var hits = [];
    if (!TABLE_HINT_RE.test(text)) return hits;
    var value = function (cell) { return text.slice(cell.start, cell.end); };
    var at = 0;
    while (at < text.length) {
      var end = lineEnd(text, at);
      var line = end - at < 4000 ? text.slice(at, end) : '';
      var table = TABLE_HINT_RE.test(line) && /[,;\t|\u2502\u2503\u2551]|^ +[\w ]+$/.test(line) ? tableHeader(text, at, end) : null;
      at = end + 1;
      while (table && at < text.length) {
        end = lineEnd(text, at);
        var from = rowStart(text, at, table.prefix).at;
        if (TABLE_RULE_RE.test(text.slice(from, end))) {
          at = end + 1;
          continue;
        }
        var row = table.read(from, end);
        if (row.cells.length !== table.count || (table.indexed && !value(row.cells[0]))) {
          // an earlier rule may have masked a delimiter with its cell, so such a row does not end the table
          if (!hasExistingPlaceholder(text.slice(from, end))) break;
          at = end + 1;
          continue;
        }
        var weak = table.weak === 'unless numbered' ? !row.cells.some(function (cell) { return NUMBER_CELL_RE.test(value(cell)); }) : table.weak;
        Object.keys(table.columns).forEach(function (index) {
          var cell = row.cells[index];
          var marked = /^(`+|\*\*)(.+)\1$/.exec(value(cell));
          if (marked) cell = { start: cell.start + marked[1].length, end: cell.end - marked[1].length };
          if (isSecretCell(table.columns[index], value(cell), weak)) hits.push(cell);
        });
        at = row.next;
      }
    }
    return hits;
  }

  // psql \x: `password | value` under `-[ RECORD 1 ]---`
  var EXPANDED_ROW_RE = /^([\w?.-]{1,63}) *\| ([^\r\n]+)/gm;
  function expandedSecrets(text) {
    var hits = [];
    if (text.indexOf('-[ RECORD ') < 0) return hits;
    text.replace(EXPANDED_ROW_RE, function (full, name, value, offset) {
      var cell = trimmedCell(full, full.length - value.length, full.length);
      if (isSecretColumn(name) && isSecretCell(name, full.slice(cell.start, cell.end), false)) hits.push({ start: offset + cell.start, end: offset + cell.end });
      return full;
    });
    return hits;
  }

  // one element of a flat Python or JSON list: a string, or a number, None, Decimal('1.5'), datetime(…)
  var LIST_CELL_RE = /\s{0,200}(?:[bu]?(?:'((?:[^'\\\n]|\\.){0,500})'|"((?:[^"\\\n]|\\.){0,500})")|[\w.+-]{1,60}(?:\([^()\n]{0,200}\))?)\s{0,200}/y;
  function listRow(text, at, isHeader) {
    var close = text.charAt(at) === '(' ? ')' : ']';
    var row = { cells: [], strings: true, next: 0 };
    at++;
    while (row.cells.length < 300) {
      LIST_CELL_RE.lastIndex = at;
      var cell = LIST_CELL_RE.exec(text);
      if (!cell) return null;
      var string = cell[1] === undefined ? cell[2] : cell[1];
      if (string === undefined) row.strings = false;
      if (isHeader && (!COLUMN_NAME_RE.test(string || '') || string.indexOf('.') >= 0)) return null;
      var start = at + cell[0].search(/["']/) + 1;
      row.cells.push(string === undefined ? null : { start: start, end: start + string.length });
      at += cell[0].length;
      if (text.charAt(at) === close) {
        row.next = at + 1;
        return row;
      }
      if (text.charAt(at) !== ',') return null;
      at++;
    }
    return null;
  }

  function listSecrets(text) {
    var hits = [];
    if (!TABLE_HINT_RE.test(text)) return hits;
    var opener = /[([](?=\s{0,200}["'])/g;
    var m;
    while ((m = opener.exec(text))) {
      var header = listRow(text, m.index, true);
      if (!header || header.cells.length < 2) continue;
      var columns = secretColumns(header.cells.map(function (cell) { return text.slice(cell.start, cell.end); }));
      if (!columns) continue;
      var next = header.next;
      for (;;) {
        next += /^\s{0,200},?\s{0,200}/.exec(text.substr(next, 401))[0].length;
        var row = text.charAt(next) === m[0] ? listRow(text, next) : null;
        if (!row || row.cells.length !== header.cells.length) break;
        Object.keys(columns).forEach(function (index) {
          var cell = row.cells[index];
          // rows of only strings may be code: [("user", "password"), ("email", "address")]
          if (cell && isSecretCell(columns[index], text.slice(cell.start, cell.end), row.strings)) hits.push(cell);
        });
        next = row.next;
      }
      opener.lastIndex = next;
    }
    return hits;
  }

  // Database dumps (#182): `INSERT INTO t (a, password) VALUES (…), (…)` and pg_dump's `COPY t (a, password) FROM stdin;`
  var SQL_COLUMNS = '[ \\t]{1,9}(?:into[ \\t]{1,9})?(?:only[ \\t]{1,9})?[\\w.`"\\[\\]]{1,200}\\s{0,99}\\(([^()]{1,8000})\\)\\s{0,99}';
  var INSERT_RE = new RegExp('\\b(?:insert(?:[ \\t]{1,9}ignore)?|replace)' + SQL_COLUMNS + '(?:overriding[ \\t]\\w{4,6}[ \\t]value\\s{1,99})?values\\s{0,99}(?=\\()', 'gi');
  var COPY_RE = new RegExp('^copy' + SQL_COLUMNS + 'from[ \\t]{1,9}stdin\\b[^\\n]{0,200}\\n', 'gim');
  var SQL_CELL_RE = /\s{0,99}(?:[a-z_]{0,9}'((?:[^'\\]|\\[\s\S]|''){0,4000})'(?:::[\w ]{1,40})?|[^\s'(),][^'(),]{0,200}(?:\([^()\n]{0,400}\))?)\s{0,99}([,)])/iy;
  function sqlColumns(list) {
    return secretColumns(list.split(',').map(function (name) { return name.trim().replace(/^[`"[]|[`"\]]$/g, ''); }));
  }

  function insertSecrets(text) {
    var hits = [];
    var m;
    INSERT_RE.lastIndex = 0;
    while ((m = INSERT_RE.exec(text))) {
      var columns = sqlColumns(m[1]);
      var at = INSERT_RE.lastIndex;
      while (columns && text.charAt(at) === '(') {
        var index = 0;
        var cell;
        SQL_CELL_RE.lastIndex = at + 1;
        while ((cell = SQL_CELL_RE.exec(text))) {
          at = SQL_CELL_RE.lastIndex;
          if (columns[index] && cell[1] && isSecretCell(columns[index], cell[1], false)) {
            var start = cell.index + cell[0].indexOf("'") + 1;
            hits.push({ start: start, end: start + cell[1].length });
          }
          index++;
          if (cell[2] === ')') break;
        }
        if (!cell) break;
        at += /^\s{0,99},?\s{0,99}/.exec(text.substr(at, 200))[0].length;
      }
      INSERT_RE.lastIndex = at;
    }
    return hits;
  }

  function copySecrets(text) {
    var hits = [];
    var m;
    COPY_RE.lastIndex = 0;
    while ((m = COPY_RE.exec(text))) {
      var columns = sqlColumns(m[1]);
      var at = COPY_RE.lastIndex;
      while (columns && at < text.length && text.substr(at, 2) !== '\\.') {
        var row = delimitedRow(text, at, '\t');
        Object.keys(columns).forEach(function (index) {
          var cell = row.cells[index];
          if (cell && isSecretCell(columns[index], text.slice(cell.start, cell.end), false)) hits.push(cell);
        });
        at = row.next;
      }
      COPY_RE.lastIndex = at;
    }
    return hits;
  }

  // `| admin_password | value |`: documentation has the same shape, so the value must look like a password
  var NAMED_ROW_RE = /^[ \t]{0,20}[|\u2502\u2503\u2551][ \t]{0,99}([`*]{0,2})([\w .-]{2,60}?)\1[ \t]{0,99}[|\u2502\u2503\u2551][ \t]{0,99}([`*]{0,2})([^\s|\u2502\u2503\u2551]{6,200}?)\3[ \t]{0,99}[|\u2502\u2503\u2551][ \t]*\r?$/gm;
  function namedRowSecrets(text) {
    var hits = [];
    text.replace(NAMED_ROW_RE, function (full, mark, name, quote, value, offset) {
      if (isSecretColumn(name) && isSecretCell(name, value, true)) {
        var start = offset + full.lastIndexOf(value);
        hits.push({ start: start, end: start + value.length });
      }
      return full;
    });
    return hits;
  }

  // Columns lined up with blanks: a printed DataFrame, `column -t`, `docker` and `kubectl` output. The value starts
  // or ends where its header does and must look like a password.
  function alignedSecrets(text) {
    var hits = [];
    var lines = text.indexOf('  ') < 0 || !TABLE_HINT_RE.test(text) ? [] : text.split('\n');
    var at = 0;
    var columns = [];
    lines.forEach(function (line) {
      columns = columns.filter(function (column) {
        var end = line.charAt(column.start) !== ' ' && (!column.start || line.charAt(column.start - 1) === ' ') ? line.slice(column.start).search(/\s|$/) + column.start : column.end;
        var start = line.lastIndexOf(' ', end - 1) + 1;
        if (end > line.length || start >= end || !/^\s?$/.test(line.charAt(end))) return false;
        if (isSecretCell(column.name, line.slice(start, end), true)) hits.push({ start: at + start, end: at + end });
        return true;
      });
      if (!columns.length && line.length < 1000 && TABLE_HINT_RE.test(line) && line.trim().indexOf('  ') > 0) columns = alignedColumns(line);
      at += line.length + 1;
    });
    return hits;
  }

  /** The secret columns of a header whose names stand two blanks apart; `Password   string` alone is a struct field. */
  function alignedColumns(line) {
    var names = line.trim().split(/ {2,}/);
    var secret = secretColumns(names);
    var from = 0;
    var columns = [];
    names.forEach(function (name, index) {
      from = line.indexOf(name, from);
      if (secret && secret[index] && (index || names.length > 2)) columns.push({ name: name, start: from, end: from + name.length });
      from += name.length;
    });
    return columns;
  }

  // Calls that take a password by position (#185): the call's name and the index of that argument. STRICT_CALLS are also
  // ordinary function names, so their value must look like a password.
  var PASSWORD_ARGUMENT = {
    HTTPBasicAuth: 1, HTTPDigestAuth: 1, HTTPProxyAuth: 1, BasicAuth: 1, DigestAuth: 1, HttpBasicAuthenticator: 1, SetBasicAuth: 1, setBasicAuth: 1,
    basic_auth: 1, basicAuth: 1, 'url.UserPassword': 1, 'cx_Oracle.connect': 1, 'oracledb.connect': 1, oci_connect: 1, oci_pconnect: 1,
    UsernamePasswordAuthenticationToken: 1, UsernamePasswordCredentials: 1, PasswordAuthentication: 1, 'Credentials.basic': 1,
    NetworkCredential: 1, simple_bind_s: 1, PlainAuth: 2, mysqli: 2, PDO: 2, Sequelize: 2, mysql_connect: 2, mysqli_connect: 2, real_connect: 2,
    'pymysql.connect': 2, 'MySQLdb.connect': 2, 'ibm_db.connect': 2, odbc_connect: 2, ftp_login: 2, ldap_bind: 2, ssh2_auth_password: 2,
    createCredential: 2, signInWithEmailAndPassword: 2, createUserWithEmailAndPassword: 2, add_password: 3, 'ssh.connect': 3,
    'WiFi.begin': 1, 'WiFi.softAP': 1, addAP: 1, 'wlan.connect': 1, 'sta_if.connect': 1
  };
  var STRICT_CALLS = { login: 1, auth: 1, authenticate: 1, signIn: 1, sign_in: 1, getConnection: 2, create_user: 2 };
  var PASSWORD_CALL_RE = new RegExp('(?<![\\w$])(' + Object.keys(PASSWORD_ARGUMENT).concat(Object.keys(STRICT_CALLS)).join('|').replace(/\./g, '\\.') + ')[ \\t]?\\(', 'g');
  // Calls that sign, encrypt or check with a secret (#193), and the index of that argument; `signWith` takes it in either
  // place. The secret may stand in a byte wrapper, which is looked through only here.
  var SIGNING_ARGUMENT = {
    'jwt.sign': 1, 'jwt.verify': 1, 'jwt.encode': 1, 'jwt.decode': 1, 'JWT.sign': 1, 'JWT.verify': 1, 'JWT.encode': 1, 'JWT.decode': 1, 'JWT::encode': 1, 'JWT::decode': 1,
    'jsonwebtoken.sign': 1, 'jsonwebtoken.verify': 1, jwtVerify: 1, createHmac: 1, createCipheriv: 1, createDecipheriv: 1, 'hmac.New': 1, 'OpenSSL::HMAC.hexdigest': 1, 'OpenSSL::HMAC.digest': 1,
    'CryptoJS.HmacSHA1': 1, 'CryptoJS.HmacSHA256': 1, 'CryptoJS.HmacSHA512': 1, 'CryptoJS.AES.encrypt': 1, 'CryptoJS.AES.decrypt': 1, hash_hmac: 2,
    cookieParser: 0, 'hmac.new': 0, hmacShaKeyFor: 0, SignedString: 0, SymmetricSecurityKey: 0, SecretKeySpec: 0, setSigningKey: 0, HMACSHA256: 0, HMACSHA512: 0, Fernet: 0,
    'Algorithm.HMAC256': 0, 'Algorithm.HMAC384': 0, 'Algorithm.HMAC512': 0, URLSafeSerializer: 0, URLSafeTimedSerializer: 0, signWith: -1,
    // calls that hash or check a password (#216)
    'bcrypt.hash': 0, 'bcrypt.hashSync': 0, 'bcrypt.compare': 0, 'bcrypt.compareSync': 0, 'bcryptjs.hash': 0, 'bcryptjs.hashSync': 0, 'bcryptjs.compare': 0, 'bcryptjs.compareSync': 0,
    'argon2.hash': 0, 'argon2.verify': 1, scrypt: 0, scryptSync: 0, 'pbkdf2_sha256.hash': 0, 'pbkdf2_sha256.verify': 0, pbkdf2: 0, pbkdf2Sync: 0, pbkdf2_hmac: 1, 'CryptoJS.PBKDF2': 0, Rfc2898DeriveBytes: 0,
    'Hash::make': 0, 'Hash::check': 0, password_hash: 0, password_verify: 0, 'bcrypt.hashpw': 0, 'bcrypt.checkpw': 0, generate_password_hash: 0, check_password_hash: 1,
    'passwordEncoder.encode': 0, 'passwordEncoder.matches': 0, 'BCryptPasswordEncoder().encode': 0, 'BCrypt.hashpw': 0, 'BCrypt.checkpw': 0, 'BCrypt::Password.create': 0,
    'bcrypt.GenerateFromPassword': 0, 'bcrypt.CompareHashAndPassword': 1, create_superuser: 2
  };
  // Ruby may leave the brackets out: `JWT.encode payload, "…", "HS256"`
  var SIGNING_CALL_RE = new RegExp('(?<![\\w$])(' + Object.keys(SIGNING_ARGUMENT).join('|').replace(/[.()]/g, '\\$&') + ')(?:[ \\t]?\\(|(?<=JWT\\.(?:en|de)code)[ \\t]+(?=[\\w@{]))', 'g');
  var BYTES_WRAPPER = '(?:\\[\\]byte|(?:new[ \\t]+)?TextEncoder\\(\\)\\.encode|(?:[\\w.:\\]\\[]{0,40}\\.)?GetBytes|Buffer\\.from|bytes(?:\\.fromhex)?|base64\\.b64decode|new[ \\t]+[\\w\\\\]{0,30}Key)\\(';
  var BYTES_WRAPPER_RE = new RegExp('^(?:new[ \\t]+)?' + BYTES_WRAPPER);
  var BYTES_SUFFIX_RE = /(["'`])\.(?:getBytes|encode)\([^()]{0,60}\)$/;
  var SIGNING_LIMIT = 1500; // a payload may stand before the secret
  // jose's `.sign(new TextEncoder().encode("…"))` and a named secret in a wrapper: `jwtKey := []byte("…")`
  var WRAPPED_SECRET_RE = new RegExp('(?:\\.sign\\(\\s{0,20}(?=new[ \\t]+TextEncoder\\()|(?<![\\w.-])(?=[\\w.-]{1,100}[ \\t]*(?::[ \\t]*[\\w<>\\[\\]]{1,30}[ \\t]*)?:?=)[\\w.-]{0,100}?(?:' + SECRET_NAME_ENDINGS +
    ')[ \\t]*(?::[ \\t]*[\\w<>\\[\\]]{1,30}[ \\t]*)?:?=[ \\t]*)(?=(?:new[ \\t]+)?' + BYTES_WRAPPER + ')', 'gi');
  // a Twilio client: the account SID, then its auth token (#216)
  var TWILIO_PAIR_RE = /(["'])AC[0-9a-f]{32}\1\s{0,20},\s{0,20}(["'])([0-9a-f]{32})\2/gi;
  // `auth=("user", "…")`, PHP `'auth' => ['user', '…']`
  var AUTH_PAIR_RE = /(?<![A-Za-z])(?:auth|creds|credentials)["']?[ \t]*(?:=>?|:)[ \t]*[([]/gi;
  // Browser tests that type into a password field: `fill('#password', "…")`, `get('#password').type("…")`
  var TYPING_CALL_RE = /(?<![\w$])(?:fill|type|typeText|pressSequentially|send_keys|sendKeys|setValue|fillField|val)[ \t]?\(/g;
  var FIELD_BEFORE_RE = /(?:\(([^()]{0,120})\){1,3}|([\w$]{1,80}))(?:\s{0,40}(?:\.|->)\w{1,30}\(\)){0,3}\s{0,40}(?:\??\.|->)$/;
  var PASSWORD_FIELD_RE = /passw|passphrase|passcode|pwd|密码|密碼|(?:(?<![A-Za-z])pass|Pass)(?![a-z])/i;
  var STRING_LITERAL_RE = /^((?:Some\()?[bBrRuUfF@$]{0,2}(["'`]))((?:(?!\2)[^\\\r\n]|\\.)*)\2(?:\.\w{1,20}\(\))?\)?$/;
  var ARGUMENTS_LIMIT = 400;
  // What `callArguments` stops at: outside a string, and inside one by its quote
  var ARGUMENT_STOPS = { '': /["'`()[\]{},]/g, '"': /["\\]/g, '\'': /['\\]/g, '`': /[`\\]/g };

  /**
   * The arguments of a call whose bracket opened just before `at`, as { start, text }; [] when it does not close nearby.
   * With a `reach`, that many characters are read and the arguments that ended within them count; `count` ends it sooner.
   */
  function callArguments(text, at, reach, count) {
    var args = [];
    var depth = 0;
    var quote = '';
    var from = at;
    var near = text.substr(at, reach || ARGUMENTS_LIMIT);
    for (var next = 0; ; ) {
      var stops = ARGUMENT_STOPS[quote];
      stops.lastIndex = next;
      if (!stops.test(near)) break;
      next = stops.lastIndex;
      var ch = near.charAt(next - 1);
      var i = at + next - 1;
      if (quote) {
        if (ch === '\\') next++;
        else quote = '';
      } else if (ch === '"' || ch === '\'' || ch === '`') quote = ch;
      else if (ch === '(' || ch === '[' || ch === '{') {
        if (++depth > 20) break; // keeps `login(login(…` linear
      } else if ((ch === ',' && !depth) || ((ch === ')' || ch === ']' || ch === '}') && --depth < 0)) {
        var raw = text.slice(from, i);
        args.push({ start: from + raw.search(/\S|$/), text: raw.trim() });
        if (depth < 0 || args.length === count) return args;
        from = i + 1;
      }
    }
    return reach ? args : [];
  }

  /** Passwords given by position: call arguments, `auth` pairs, typed text and Go DSNs (#185). */
  function positionalSecrets(text) {
    var hits = [];
    var add = function (arg, strict) {
      var literal = arg && STRING_LITERAL_RE.exec(arg.text);
      if (!literal) return;
      var value = literal[3].replace(/(?:\{(?:enter|esc|selectall|backspace|del)\}|\\[nrt])+$/i, '');
      if (isSkippableEnvValue(value) || isVariableReference(value) || VALIDATION_RULE_RE.test(value)) return;
      if (/[f$]/i.test(literal[1].slice(0, -1)) && !/[A-Za-z0-9]/.test(value.replace(/\{[^{}]*\}/g, ''))) return;
      if (strict && (/[\s\/]|^\w+:/.test(value) || !isProsePassword(value))) return;
      hits.push({ start: arg.start + literal[1].length, end: arg.start + literal[1].length + value.length });
    };
    var m;
    PASSWORD_CALL_RE.lastIndex = AUTH_PAIR_RE.lastIndex = TYPING_CALL_RE.lastIndex = 0;
    while ((m = PASSWORD_CALL_RE.exec(text))) {
      var args = callArguments(text, PASSWORD_CALL_RE.lastIndex);
      var strict = Object.prototype.hasOwnProperty.call(STRICT_CALLS, m[1]);
      // Markdown prose: login (`ticket-161`)
      if (strict && args.length === 1 && /[ \t]\($/.test(m[0]) && args[0].text.charAt(0) === '`') continue;
      // `redis.auth("…")` and `dataSource.getConnection(user, "…")` give the password last
      // (but `create_user("ann", "ann@…")` has none)
      add(strict ? args[m[1] === 'create_user' ? 2 : Math.min(STRICT_CALLS[m[1]], args.length - 1)] : args[PASSWORD_ARGUMENT[m[1]]], strict);
    }
    var unwrapped = function (arg) {
      for (var layers = 0; arg && layers < 3; layers++) {
        var wrapper = BYTES_WRAPPER_RE.exec(arg.text);
        if (!wrapper) break;
        arg = callArguments(text, arg.start + wrapper[0].length)[0];
      }
      return arg && { start: arg.start, text: arg.text.replace(BYTES_SUFFIX_RE, '$1') };
    };
    SIGNING_CALL_RE.lastIndex = WRAPPED_SECRET_RE.lastIndex = 0;
    while ((m = SIGNING_CALL_RE.exec(text))) {
      var index = SIGNING_ARGUMENT[m[1]];
      var signing = callArguments(text, SIGNING_CALL_RE.lastIndex, SIGNING_LIMIT, index < 0 ? 2 : index + 1);
      if (index < 0) signing.forEach(function (arg) { add(unwrapped(arg)); });
      else add(unwrapped(signing[index]));
    }
    TWILIO_PAIR_RE.lastIndex = 0;
    while ((m = TWILIO_PAIR_RE.exec(text))) hits.push({ start: TWILIO_PAIR_RE.lastIndex - 33, end: TWILIO_PAIR_RE.lastIndex - 1 });
    while ((m = WRAPPED_SECRET_RE.exec(text))) {
      var wrapped = WRAPPED_SECRET_RE.lastIndex;
      add(unwrapped({ start: wrapped, text: text.substr(wrapped, 100) }));
    }
    while ((m = AUTH_PAIR_RE.exec(text))) {
      var pair = callArguments(text, AUTH_PAIR_RE.lastIndex);
      if (pair.length === 2 || pair.length === 3) add(pair[1], /\[$/.test(m[0]));
    }
    while ((m = TYPING_CALL_RE.exec(text))) {
      var typed = callArguments(text, TYPING_CALL_RE.lastIndex);
      var before = typed.length > 1 ? null : FIELD_BEFORE_RE.exec(text.slice(Math.max(0, m.index - 260), m.index));
      if (PASSWORD_FIELD_RE.test(typed.length > 1 ? typed[0].text : before ? before[1] || before[2] : '')) add(typed[typed.length > 1 ? 1 : 0]);
    }
    // go-sql-driver: `app:…@tcp(db:3306)/shop`
    var dsn = /@(?:tcp[46]?|unix)\(/g;
    while ((m = dsn.exec(text))) {
      var login = /(?:^|[\s"'`])(?:\w{1,20}:\/\/)?[^\s"'`:]{0,64}:([^\s"'`]{6,200})$/.exec(text.slice(Math.max(0, m.index - 300), m.index));
      if (login && isCliPassword(login[1]) && !isSkippableEnvValue(login[1])) hits.push({ start: m.index - login[1].length, end: m.index });
    }
    return hits;
  }

  // A login written as a pair (#186): `login: admin / …`, `creds: admin:…`, `账号密码：admin / …`. The label comes first,
  // then the user name, a separator and the password, which is the only part to mask.
  var LOGIN_USER = '["\'`*]{0,3}(<EMAIL_\\d+>|[\\w.@+\\\\-]{1,64})["\'`*]{0,3}';
  var LOGIN_SEPARATOR = '([ \\t]+[\\/|][ \\t]+|[ \\t]*[,，、：][ \\t]*|[\\/:]|:?[ \\t]+)["\'`*]{0,3}';
  var LOGIN_PAIR_RES = [
    new RegExp('((?<![\\w.$-])(?:(?:log-?in|sign-?in|creds|credentials?)(?:[ \\t]+(?:details|info|information|data|creds|credentials?|user))?|' +
      'user(?:[ -]?name|[ -]?id)?[ \\t]*(?:[\\/&+,]|and|or)[ \\t]*(pass(?:word|wd|phrase)?|pwd?))(?:[ \\t]+(?:for|on|to|at|of)(?:[ \\t]+[\\w.-]{1,40}){1,3}?)?' +
      '["\'`*]{0,3}(?:[ \\t]*[:：=]["\'`*]{0,3}|[ \\t]+(?:is|are|with|as|using)\\b:?)[ \\t]*(\\r?\\n[ \\t]*)?)' + LOGIN_USER + LOGIN_SEPARATOR + '([^\\s"\'`]{6,200})', 'gi'),
    new RegExp('((?:(?:账号|帐号|帳號|账户|帳戶|用户名|用戶名|用户|登录名)[ \\t]*[\\/、和及与&+]?[ \\t]*(密码|密碼|口令)|(?:登录|登陆|登錄|登入)(?:信息|资料|資訊|账号|帐号|账户|帳號)?|' +
      '(?:账号|帐号|账户|帳號)(?:信息|資訊)?)["\'`*]{0,3}[ \\t]*(?:分别)?(?:[:：=]|是|为|為)?["\'`*]{0,3}[ \\t]*(\\r?\\n[ \\t]*)?)' + LOGIN_USER + LOGIN_SEPARATOR + '([^\\s"\'`]{6,200})', 'g')
  ];
  var NOT_LOGIN_USER_RE = /^(?:https?|ftp|file|arn|aws|env|s3|urn|ssh|git|vault|ref|user(?:name)?|name|e?mail|id|url|host|error|status|\d{1,4})$/i;
  var USUAL_LOGIN_RE = /^(?:<EMAIL_\d+>|.+@.+|(?:sys|super|db)?admin\w{0,3}|administrator|root|test(?:er|user)?\d*|user\d*|guest|demo|postgres|sa)$/i;

  /** The password of every login pair in `text`, as { start, end } offsets. */
  function loginPairs(text) {
    var hits = [];
    LOGIN_PAIR_RES.forEach(function (re) {
      text.replace(re, function (full, label, passLabel, ownLine, user, separator, run, offset) {
        var value = run.replace(/[.,;)\]}*，。；）、]+$/, '');
        var spaced = /^[ \t]+[\/|]/.test(separator);
        if (NOT_LOGIN_USER_RE.test(user) || /^\/|:$/.test(value) || !isProsePassword(value) || (ownLine && !spaced)) return full;
        if (!spaced && !/^(?:[\/:]|[，、：])$/.test(separator) && !(/[ \t]/.test(separator) && passLabel) && !/,/.test(separator)) return full;
        // `login: auth/oauth2`, `login: ok, see step-2`: without blanks around '/', a weak value counts only beside a usual user name
        var strong = value.length >= 8 && /\d/.test(value) && !/\//.test(value) && (/[^\w.-]/.test(value) || (/[a-z]/.test(value) && /[A-Z]/.test(value)));
        if (!spaced && !strong && (/[ \t,]/.test(separator) || !(passLabel || /^creds/i.test(label) || USUAL_LOGIN_RE.test(user)))) return full;
        var start = offset + full.length - run.length;
        hits.push({ start: start, end: start + value.length });
        return full;
      });
    });
    return hits;
  }

  // Cookies that carry a signed-in session (#187), whatever characters their value has. Preference and analytics cookies stay.
  var SESSION_COOKIE_RE = /sess|sid(?:ts|cc)?(?![a-z])|auth(?!or)|token|logged_?in|wordpress_sec|identity|aspnet|jwt|remember|csrf|xsrf|clearance|credential|(?:^|[^a-z])sso(?![a-z])|^(?:li_at|xs)$/i;
  var SESSION_VALUE_RE = /^(?:xox|eyJ|s(?::|%3A))/;
  var COOKIE_PAIR_RE = /([^\s=;,"'`{}()]{1,200})=([^\s;"'`\\]{8,4000})/g;
  // where `name=value; name=value` follows: a header in any notation, `document.cookie =`, curl -b, a HAR header entry,
  // and browser tools that print the header's name on a line of its own
  var COOKIE_LIST_RE = /\bcookie\\?["'`]?\]?[ \t]*(?:=>|[:=,])[ \t]*|(?:^|\n)[ \t]*(?:set-)?cookie:?[ \t]*\r?\n|(?:^|[ \t])(?:-b|--cookie)(?:[ \t]+|=)(?=\$?["']?[^\s=;"']{1,200}=)|"name"\s{0,20}:\s{0,20}"(?:set-)?cookie"\s{0,20},\s{0,60}"value"\s{0,20}:/gi;
  // the name and the value apart: HAR and browser cookie exports, `cookies.set("sid", "…")`, a Netscape cookie file
  var COOKIE_EXPORT_RE = /"name"\s{0,20}:\s{0,20}"([^"\r\n]{1,200})"\s{0,20},\s{0,60}(?:(?!"(?:name|value)")"\w{1,40}"\s{0,20}:\s{0,20}(?:"[^"\r\n]{0,300}"|[\w.-]{1,40})\s{0,20},\s{0,60}){0,9}?"value"\s{0,20}:\s{0,20}"([^"\\\r\n]{8,4000})/g;
  var COOKIE_FIELD_RES = [
    /(?:\bcookies?(?:\(\))?\.set|\.cookie|\bset_?cookie)\(\s{0,60}["'`]([\w.-]{1,200})["'`]\s{0,10},\s{0,60}["'`]([^"'`\\\r\n]{8,4000})/gi,
    /^\S{1,255}\t(?:TRUE|FALSE)\t[^\t\r\n]{1,500}\t(?:TRUE|FALSE)\t\d{1,20}\t([^\t\r\n]{1,200})\t([^\t\r\n]{8,4000})/gm
  ];
  // `cookies = {"sid": "…"}`
  var COOKIE_DICT_RE = /\bcookies["']?[ \t]*[:=]\s{0,20}\{([^{}]{1,8000})/gi;
  var COOKIE_DICT_PAIR_RE = /["']?([\w.-]{1,200})["']?\s{0,10}:\s{0,10}["']([^"'\\\r\n]{8,4000})/g;

  /** The values of session cookies in `text`, as { start, end } offsets. */
  function cookieSecrets(text) {
    var hits = [];
    if (!/cookie|\t(?:TRUE|FALSE)\t|"httpOnly"|"sameSite"|[ \t]-b[ \t]/i.test(text)) return hits;
    var add = function (name, value, end) {
      if (!SESSION_COOKIE_RE.test(name) && !SESSION_VALUE_RE.test(value)) return;
      if (value.length < 16 && !(/\d/.test(value) && /[A-Za-z]/.test(value))) return;
      if (hasExistingPlaceholder(value) || /^(?:[<{$*[\/]|%[A-Za-z_]+%|https?:|your|x{4}|\d{4}-\d\d-)|[()]|\.\.\.|…/i.test(value)) return;
      hits.push({ start: end - value.length, end: end });
    };
    // every rule ends with the value
    var each = function (re, from, source) {
      source.replace(re, function (full, name, value, offset) {
        add(name, value, from + offset + full.length);
        return full;
      });
    };
    var m;
    COOKIE_LIST_RE.lastIndex = COOKIE_DICT_RE.lastIndex = 0;
    while ((m = COOKIE_LIST_RE.exec(text))) {
      var from = COOKIE_LIST_RE.lastIndex;
      var list = /^[^\r\n]*/.exec(text.substr(from, 16000))[0];
      each(COOKIE_PAIR_RE, from, list);
      COOKIE_LIST_RE.lastIndex = from + list.length;
    }
    while ((m = COOKIE_DICT_RE.exec(text))) each(COOKIE_DICT_PAIR_RE, COOKIE_DICT_RE.lastIndex - m[1].length, m[1]);
    if (/"(?:cookies|httpOnly|sameSite)"/.test(text)) each(COOKIE_EXPORT_RE, 0, text);
    COOKIE_FIELD_RES.forEach(function (re) { each(re, 0, text); });
    return hits;
  }

  // A label as people write it in notes, wikis, chats and AI replies (#192): `**Password:** …`, `*API Key* - …`,
  // `<b>Password:</b> …`, `**密码：** …`, `API Key: …`, and a label whose value stands alone on the next line. The names are
  // the usual ones with a blank allowed inside. LABELS_RE's groups: opening marks, name, marks before and after the
  // separator, line break, quote, quoted value, bare value.
  var LABEL_WORDS = SECRET_NAME_ENDINGS.replace(/\[_-\]\?/g, '[ _-]?').replace(/\[_\.-\]\?/g, '[ _.-]?');
  // what a prompt puts between a name and its colon (#208): `(again)`, `[None]`, `for user ana`, `for 'https://…'`
  var LABEL_NOTE = '[ \\t]*(?:\\([^()\\r\\n]{0,40}\\)|\\[[^\\[\\]\\r\\n]{0,40}\\])';
  var LABEL_FOR = '[ \\t]+(?:for|of|on)(?:[ \\t]+(?:[\\w.@\\\\/-]{1,60}|<[A-Z_]{1,40}\\d{1,9}>|\'[^\'\\r\\n]{1,120}\'|"[^"\\r\\n]{1,120}")){1,3}?';
  var LABEL_TAIL = 's?(?:' + LABEL_NOTE + ')?(?:' + LABEL_FOR + ')?';
  var LABEL_MARKS = '(?:[*_`]{1,3}|</?(?:b|strong|em|i|u|code|span)(?:\\s[^<>]{0,120})?>)';
  var LABEL_VALUE = '[ \\t]*(\\r?\\n(?:[ \\t]*\\r?\\n)?[ \\t]*(?:```\\w{0,12}\\r?\\n[ \\t]*)?)?(?:(["\'`])([^\\s"\'`]{6,200})\\6|((?:[^\\s"\'`<]|<(?!/|br\\b|[A-Z_]+\\d))(?:[^\\s`<]|<(?!/|br\\b|[A-Z_]+\\d)){5,199}))';
  var LABELS_RES = [
    // marks or an element open right before the label
    new RegExp('(?<![\\w*`])((?:[*_`]{1,3}|<(?:b|strong|em|i|u|code|span|li|p|td|th|dt|div)(?:\\s[^<>]{0,120})?>){1,3})[^\\r\\n:：=*<>`]{0,60}?(' + LABEL_WORDS + '|' + LOCAL_NAMES + ')' + LABEL_TAIL +
      '(' + LABEL_MARKS + '{0,3})(?:[ \\t]*(?:[:：=]|[-\u2013\u2014](?=[ \\t])|是|为|為|(?:is|was)(?=[ \\t:]):?)|</(?:td|th|dt)>\\s{0,60}<(?:td|dd)(?:\\s[^<>]{0,120})?>|(?=[ \\t]{0,20}\\r?\\n))[ \\t]*(' + LABEL_MARKS + '{0,3})' + LABEL_VALUE, 'gi'),
    // no marks: a name with a blank in it, which the assignment rules do not read
    new RegExp('(?<![\\w$.-])()(' + LABEL_WORDS.split('|').filter(function (word) { return /\[ /.test(word); }).join('|').replace(/\[ [^\]]+\]\?/g, ' ') + ')' + LABEL_TAIL +
      '()[ \\t]*(?:[:：=]|(?:is|was)(?=[ \\t:]):?)()' + LABEL_VALUE, 'gi'),
    // no marks, the value on the next line: `Password:`, or the bare label of a web console or a heading (#202)
    new RegExp('(?<=(?:^|\\n)[ \\t]{0,20}(?:(?:#{1,6}|[-*\u2022])[ \\t]{1,4})?(?:[A-Za-z][\\w\'-]{0,20} ){0,4})()(' + LABEL_WORDS + '|' + LOCAL_NAMES + ')()[ \\t]{0,20}[:：]?()(?=[ \\t]{0,20}\\r?\\n)' + LABEL_VALUE, 'gi'),
    // an English name before a full-width colon (#201)
    new RegExp('(?<![\\w$.-])[\\w.-]{0,40}?()(' + LABEL_WORDS + ')' + LABEL_TAIL + '()[ \\t]*[：＝]()' + LABEL_VALUE, 'gi')
  ];
  // Answered prompts (#208): any name with a note or a target before the colon, and the line Inquirer and its like leave
  // after Enter: `? Password …`, `✔ API key · …`
  var PROMPT_RES = [
    new RegExp('(?<![\\w$.-])()(' + LABEL_WORDS + '|' + LOCAL_NAMES + ')s?(?:' + LABEL_NOTE + '(?:' + LABEL_FOR + ')?|' + LABEL_FOR + ')()[ \\t]*[:：]()' + LABEL_VALUE, 'gi'),
    new RegExp('()(' + LABEL_WORDS + '|' + LOCAL_NAMES + ')(?<=(?:^|\\n)[ \\t]{0,8}[?\u2714\u2713\u221a][ \\t]{1,3}(?:[A-Za-z][\\w\'-]{0,20} ){0,6}\\2)s?(?:' + LABEL_NOTE + ')?(?:' + LABEL_FOR + '(?=[:?]))?()(?=[ \\t:?])[:?]?(?:[ \\t]*[\u00b7\u2026\u203a])?()' + LABEL_VALUE, 'gi')
  ];
  var LABEL_ALONE_RE = /^["'`]?(?:[*_]{1,3}|<\/?\w{1,10}>){0,3}[ \t\\|]*(?:$|[\r\n(])/;
  var NAME_LIKE_RE = /^[A-Za-z]+\d(?:[A-Z][a-z]+)+$/; // `OAuth2Client`
  var NOT_LABEL_VALUE_RE = /^(?:[{(]|&(?:lt|nbsp|#\w+);|\w+:\/\/|(?:oauth|ctrl|cmd|alt|shift|option)(?![a-z]))|\]\(|\][+*{]/i;

  /** The values of labels, as { start, end } offsets in `text` (#192). */
  function labelledSecrets(text) {
    var hits = [];
    LABELS_RES.concat(PROMPT_RES).forEach(function (re) {
      var prompt = PROMPT_RES.indexOf(re) !== -1;
      text.replace(re, function (full, open, word, before, after, nextLine, quote, quoted, bare, offset) {
        var value = quoted || bare;
        var start = offset + full.length - value.length - (quote ? 1 : 0);
        var closed = before + after || /</.test(open);
        if (!quote) {
          // `**Password: …**`: the closing marks are not part of the value
          if (open && !closed) {
            var marks = /[*_`]*$/.exec(open)[0].length;
            var tail = /[*_]*$/.exec(value)[0].length;
            closed = tail >= marks;
            value = value.slice(0, value.length - Math.min(tail, marks));
          }
          value = value.replace(/[,;]+$|\\$|\)[.,;]*$/, function (run) { return /\(/.test(value) && run.charAt(0) === ')' ? run : ''; });
        }
        var end = start + value.length;
        // `*password = buf2` is C, not emphasis
        if ((open && !closed && !(quote && text.charAt(end + 1) === '*')) || NOT_LABEL_VALUE_RE.test(value) || value.length < 6 || word === 'PASS') return full;
        var alone = LABEL_ALONE_RE.test(text.substr(end, 60));
        var strong = isStrongPassword(value);
        var password = (/^p/i.test(word) || LOCAL_PASSWORD_RE.test(word)) && !/key$/i.test(word);
        // below a label without a colon a key has to look random, and `OAuth2Client` is a name (#202)
        var random = value.length >= 16 && looksLikeRandomSecret(value, true);
        // what follows a prompt that hides its answer is the program's output
        if (prompt && (nextLine || !(random || (strong && (password || !NAME_LIKE_RE.test(value)))))) return full;
        if (nextLine) strong = random || (strong && (/[:：=]/.test(full.slice(0, full.length - value.length)) || (password && !NAME_LIKE_RE.test(value))));
        if (nextLine ? !(alone && strong) : !strong && !(alone && (password || (value.length >= 8 && /\d/.test(value))))) return full;
        if (isProsePassword(value) || (password && /^\d{6,}$/.test(value) && !isSkippableEnvValue(value))) hits.push({ start: start, end: end });
        return full;
      });
    });
    return hits;
  }

  // What a tool puts before a line it shows (#191): `path:12:` and `path:` (grep, rg, git grep, with a revision or a
  // column), `path-12-` (their context lines), `12:`, `12\t`, `12→`, `12 |` and `12. ` (viewers), `web-1  | ` (Docker
  // Compose), `[pod/web/app] ` (kubectl) and `[INFO] `. Nothing after the prefix is taken, so YAML keeps its indentation.
  var TOOL_PREFIX_RE = new RegExp('^(?:' + [
    '(?:[\\w./~^@-]{1,80}:(?=[^\\s:]{0,250}[./\\\\]))?(?:[A-Za-z]:(?=[\\\\/]))?[^\\r\\n:"\'=<>|]{1,250}:\\d{1,7}:(?:\\d{1,6}:)?',
    '(?=[^\\s:]{0,250}[./\\\\]|\\w{0,30}file-)[^\\s:"\'=<>|(){}]{1,250}-\\d{1,7}-(?![^\\s:=]{0,250}[./\\\\][^\\s:=]{0,250}:)',
    '(?:[\\w./~^@-]{1,80}:(?=[^\\s:]{0,250}[./\\\\]))?(?:[A-Za-z]:(?=[\\\\/]))?(?=[^\\s:]{0,250}[./\\\\]|\\w{0,30}file:)[^\\s:"\'=<>|(){}]{1,250}:',
    '[ \\t]{0,12}\\d{1,7}(?:[ \\t]{0,4}[:|\\u2502\\u2192\\t]|-(?=\\D)|\\.(?=[ \\t]))',
    '[\\w.-]{1,80}[_-]\\d{1,4}[ \\t]{0,60}\\|[ \\t]?',
    '\\[(?:pod/[^\\]\\s]{1,200}|TRACE|DEBUG|INFO|WARN|WARNING|ERROR)\\][ \\t]?'
  ].join('|') + ')', 'gm');

  /**
   * The secrets of `text` as a simpler copy shows them, as { category, start, end } offsets in `text`: whatever `noise`
   * matches is replaced by `filler`, and the copy is sanitized with a scratch vault. Copies can be nested, so each kind
   * numbers its placeholders from its own `first` (seven digits) and never takes another's for its own.
   */
  function secretsWithout(text, noise, filler, first, options, licensed) {
    var cuts = [];
    var removed = 0;
    var bare = text.replace(noise, function (run) {
      var offset = arguments[arguments.length - 2];
      cuts.push({ at: offset - removed + filler.length, removed: removed += run.length - filler.length });
      return filler;
    });
    var hits = [];
    if (!cuts.length) return hits;
    var vault = new SessionVault(first);
    if (licensed && licensed.isPro()) verifiedVaultMap.set(vault, verifiedVaultMap.get(licensed));
    var position = 0; // in `bare`
    var cut = 0;
    function shift() { return cut && cuts[cut - 1].removed; }
    vault.sanitize(bare, options).sanitizedText.split(/(<[A-Z][A-Z0-9_]*_[1-9]\d{6}>)/).forEach(function (part) {
      var value = vault.tokenToSecret[part];
      var end = position + (value || part).length;
      if (value) {
        while (cut < cuts.length && cuts[cut].at <= position) cut++;
        var start = position + shift();
        while (cut < cuts.length && cuts[cut].at < end) cut++;
        hits.push({ category: vault.tokenMeta[part].category, start: start, end: end + shift() });
      }
      position = end;
    });
    return hits;
  }

  /** The secrets on lines that carry a tool's prefix: every rule sees the start of the line, and the next line, it expects. */
  function prefixedSecrets(text) {
    return secretsWithout(text, TOOL_PREFIX_RE, '', 9000001, { unprefixed: true }).filter(function (hit) {
      return /^(?:ENV_SECRET|CLI_PASSWORD)$/.test(hit.category) && text.slice(hit.start, hit.end).indexOf('\n') < 0;
    });
  }

  // A flag whose value stands on the next line of a shell command (#202): `--password \`, PowerShell's '`' and cmd's '^'
  var CONTINUED_FLAG_RE = /(?<=[ \t]--?[A-Za-z][\w-]{0,40})[ \t]+[\\`^][ \t]*\r?\n[ \t]*/g;
  function continuedSecrets(text) {
    return secretsWithout(text, CONTINUED_FLAG_RE, ' ', 7000001, { unprefixed: true, continued: true }).filter(function (hit) {
      return /^(?:ENV_SECRET|CLI_PASSWORD|HTTP_AUTH)$/.test(hit.category);
    });
  }

  // Colour and cursor codes of a terminal (#200): real ones, ones shown as text (`^[[32m`, `\u001b[32m`, `\033[32m`), and
  // colours that lost their ESC. `[5m]` is a PromQL range.
  var COLOUR_CODE_RE = /\x1b\[[\d;:?]{0,60}[ -\/]?[A-Za-z]|\x1b\([A-Z0-9]|(?:\^\[|\\(?:u001b|x1b|033|e))\[[\d;]{0,60}[mK]|\[\d{1,3}(?:;\d{1,3}){0,15}m(?!\])(?:\[K)?/gi;

  // A string that a formatter put on the line after its name (#202): `password =⏎ "…"`, `= (⏎ "…"`, `= \⏎ "…"`, `"password":⏎ "…"`
  function wrappedRe(words, i) {
    return new RegExp('((?<![\\w.-])["\']?[\\w.-]{0,60}?' + words + '["\']?(?:[ \\t]*:[ \\t]*[A-Za-z_][\\w. |<>\\[\\]]{0,40})?[ \\t]*(?:\\?\\?=|\\|\\|=|[?:]?=|:)[ \\t]*([(\\\\]?)[ \\t]*\\r?\\n[ \\t]*' + STRING_VALUE_3, 'g' + i);
  }
  var STRING_VALUE_3 = STRING_VALUE.replace(/\\2/g, '\\3');
  var WRAPPED_RES = [wrappedRe(KEY_WORDS, 'i'), wrappedRe(CAMEL_ENDINGS, '')];
  var NEXT_STRING_RE = new RegExp('(["\'`]{1,3}[ \\t]*\\r?\\n[ \\t]*' + STRING_VALUE, 'y');
  function wrappedSecrets(text) {
    var hits = [];
    if (!/[=:(\\][ \t]*\r?\n[ \t]*[\w@$#]{0,4}["'`]/.test(text)) return hits;
    WRAPPED_RES.forEach(function (re) {
      text.replace(re, function (full, prefix, opener, quote, value, offset) {
        var end = offset + full.length;
        // a quoted key of a nested map, or a sentence
        if (/^["'`]{1,3}[ \t]*:/.test(text.substr(end, 20)) || isSkippableEnvValue(value) || PROSE_VALUE_RE.test(value) || VALIDATION_RULE_RE.test(value)) return full;
        hits.push({ start: end - value.length, end: end });
        // Python joins the strings inside the parentheses
        for (var next; opener === '('; hits.push({ start: end - next[3].length, end: end })) {
          NEXT_STRING_RE.lastIndex = end;
          if (!(next = NEXT_STRING_RE.exec(text))) break;
          end = NEXT_STRING_RE.lastIndex;
        }
        return full;
      });
    });
    return hits;
  }

  // Crypto wallets (#204): a seed phrase is 12 to 24 lower-case words, a wallet key 64 hex digits. Hashes look the same as
  // a key, so a key counts only where a wallet takes one.
  var PHRASE_GAP = '(?:[ \\t]{0,4},?[ \\t]{0,4}\\r?\\n[ \\t]{0,20}|[ \\t]{0,4},[ \\t]{0,4}|[ \\t]{1,8})(?:\\d{1,2}[.):]?[ \\t]{0,4})?';
  var PHRASE_RE = new RegExp('((?:(?:mnemonic|(?:seed|recovery|backup|wallet|secret(?:[ _-]?recovery)?)[ _-]?(?:phrase|words))(?:[ _-]?(?:phrase|words))?["\'`*_]{0,4}(?:[ \\t]*(?:=>|[:：=]|\\bis\\b:?)|(?=[ \\t]+["\'])|[ \\t]*(?=\\r?\\n))|助记词["\'`*_]{0,4}[ \\t]*[:：=是为]?|' +
    '\\b(?:from_?(?:phrase|mnemonic)|mnemonic_?to_?\\w{1,20})\\()["\'`*_]{0,4}\\s{0,80}["\'`*_]{0,3}(?:\\d{1,2}[.):][ \\t]*)?)(?=[a-z]{3,8}\\b)', 'gi');
  var PHRASE_WORDS_RE = new RegExp('[a-z]{3,8}(?![\\w-])(?:' + PHRASE_GAP + '[a-z]{3,8}(?![\\w-])){11,23}', 'y');
  var PHRASE_WORD_RE = /[a-z]+/g;
  // common words that no wallet's word list has
  var NOT_PHRASE_WORD_RE = /^(?:the|and|for|are|with|your|these|their|because|which|from|not|but|was|has|our|its|were|been|who|how|each|should|would|words)$/;
  var WALLET_KEY_RES = [
    /(\bnew[ \t]+(?:\w{1,40}\.){0,3}Wallet\(\s{0,80}["'`])((?:0x)?[0-9a-f]{64})(?=["'`])/gi,
    /((?:^|[\s"'])--private-keys?["']?(?:[ \t]+|,\s{0,20})["']?)((?:0x)?[0-9a-f]{64})(?![\w.])/gi
  ];
  var WALLET_LIST_RE = /\baccounts["']?[ \t]*[:=]\s{0,40}\[/g;
  var WALLET_ITEM_RE = /\s{0,200}(?:\/\/[^\r\n]{0,200}\r?\n\s{0,200})?(?:["'`]((?:0x)?[0-9a-fA-F]{64})["'`]|[^\s,\]"'`][^,\]\r\n]{0,200}|["'`][^"'`\r\n]{0,200}["'`])\s{0,200}(,?)/y;
  function walletSecrets(text) {
    var hits = [];
    text.replace(PHRASE_RE, function (full, prefix, offset) {
      PHRASE_WORDS_RE.lastIndex = offset + full.length;
      var run = PHRASE_WORDS_RE.exec(text);
      if (!run) return full;
      var ends = [];
      var prose = false;
      run[0].replace(PHRASE_WORD_RE, function (word, at) {
        prose = prose || NOT_PHRASE_WORD_RE.test(word);
        if (!prose) ends.push(at + word.length);
      });
      if (ends.length < 12) return full;
      // 12, 15, 18, 21 or 24 words; the words after them are a sentence
      hits.push({ start: run.index, end: run.index + ends[ends.length - ends.length % 3 - 1] });
      return full;
    });
    WALLET_KEY_RES.forEach(function (re) {
      text.replace(re, function (full, prefix, key, offset) {
        hits.push({ start: offset + prefix.length, end: offset + full.length });
        return full;
      });
    });
    var walked = 0;
    text.replace(WALLET_LIST_RE, function (full, offset) {
      if (offset < walked) return full;
      WALLET_ITEM_RE.lastIndex = offset + full.length;
      for (var item; (item = WALLET_ITEM_RE.exec(text));) {
        walked = WALLET_ITEM_RE.lastIndex;
        if (item[1]) {
          var start = item.index + item[0].indexOf(item[1]);
          hits.push({ start: start, end: start + item[1].length });
        }
        if (!item[2]) break;
      }
      return full;
    });
    return hits;
  }

  // A private key with one end missing (#203): the marker that is left and the base64 lines beside it. Lines may end in a
  // real or an escaped line break, stand in quotes (`"MII…\n" +`) and carry a tool's prefix.
  var KEY_MARKER_RE = /-----(BEGIN|END) (?:[A-Z0-9 ]{1,40} )?PRIVATE KEY(?: BLOCK)?-----/g;
  var KEY_BREAK_RE = /\r?\n|(?:\\{1,4}r)?\\{1,4}n(?:["'`][ \t]{0,8}[+.,\\]?[ \t]{0,8}\r?\n)?/g;
  var KEY_LINE_RE = new RegExp('^((?:\\d{4}-\\d\\d-\\d\\d[T ][\\d:.,+Z-]{5,30}[ \\t]|' + TOOL_PREFIX_RE.source.slice(4, -1) + ')?[ \\t]{0,60}(?:(?:[>+#*|]|//)[ \\t]{0,8})?["\'`]?)([A-Za-z0-9+/=]+)');
  var KEY_HEADER_RE = /^(?:.{0,80}[^\w-])?(?:Proc-Type|DEK-Info|Version|Comment|Hash|Charset): /;
  var KEY_LINE_END_RE = /^["'`]?[ \t]*[+,.\\]?[ \t]*$/;
  /** The key text on `line` as { start, end, last }: `last` when no more key can follow it; null for any other line. */
  function keyLine(line) {
    var m = KEY_LINE_RE.exec(line);
    if (!m) return null;
    var body = m[2];
    var closed = KEY_LINE_END_RE.test(line.slice(m[0].length));
    if (body.length < 16 && !closed) return null;
    if (body.length < 4 || (/[^=]{8}/.test(body) && !(/[a-z]/.test(body) && /[A-Z]/.test(body) && /\d/.test(body)))) return null;
    return { start: m[1].length, end: m[0].length, last: !closed || body.length < 32, short: body.length < 32 };
  }
  function keyLines(text) {
    var lines = [];
    var from = 0;
    text.replace(KEY_BREAK_RE, function (br, offset) {
      lines.push({ at: from, text: text.slice(from, offset) });
      from = offset + br.length;
    });
    lines.push({ at: from, text: text.slice(from) });
    return lines;
  }
  /** Where the key after a BEGIN marker ends in `text`, the text behind the marker; 0 without a key. */
  function keyEnd(text) {
    var lines = keyLines(text);
    var inline = /^[ \t]+[A-Za-z0-9+\/=]{32,}/.exec(lines[0].text);
    if (inline) return inline[0].length;
    if (!KEY_LINE_END_RE.test(lines[0].text)) return 0;
    var end = 0;
    for (var i = 1; i < lines.length; i++) {
      if (!end && (KEY_HEADER_RE.test(lines[i].text) || !/[A-Za-z0-9+\/=]/.test(lines[i].text.replace(/^[ \t]*\d{1,7}/, '')))) continue;
      var line = keyLine(lines[i].text);
      if (!line || (!end && line.short)) break;
      end = lines[i].at + line.end;
      if (line.last) break;
    }
    return end;
  }
  /** Where the key before an END marker starts in `text`, the text up to the marker; -1 without a key. */
  function keyStart(text) {
    var lines = keyLines(text);
    var start = -1;
    for (var i = lines.length - 2; i >= 0; i--) {
      var line = keyLine(lines[i].text);
      if (!line || (line.last && start >= 0)) {
        // the first line may itself be cut: `…: "x9Kd…`
        var tail = /[A-Za-z0-9+\/=]{16,}$/.exec(lines[i].text);
        if (tail && start >= 0 && /\d/.test(tail[0])) start = lines[i].at + tail.index;
        break;
      }
      start = lines[i].at + line.start;
    }
    return start;
  }
  /** Keys that lack their BEGIN or END line, as { start, end } offsets. Complete keys are placeholders by now. */
  function cutKeys(text) {
    var hits = [];
    text.replace(KEY_MARKER_RE, function (marker, side, offset) {
      var after = offset + marker.length;
      if (side === 'BEGIN') {
        var length = keyEnd(text.slice(after, (text.indexOf('-----', after) + 1 || text.length + 1) - 1));
        if (length) hits.push({ start: offset, end: after + length });
      } else {
        var from = offset && text.lastIndexOf('-----', offset - 1) + 1;
        var start = keyStart(text.slice(from, offset));
        if (start >= 0) hits.push({ start: from + start, end: after });
      }
      return marker;
    });
    return hits;
  }

  // Kubernetes Secrets (#209): every value under `data` and `stringData` is a secret, whatever its key. The manifest is
  // YAML (also a List of `kubectl get -o yaml`) or JSON, which may stand escaped in an annotation; `kind` may come last.
  var K8S_SECRET_RE = /\bkind\\{0,7}["']?[ \t]{0,20}:[ \t]{0,20}\\{0,7}["']?Secret(?![\w-])/;
  var K8S_KIND_RE = /^["']?kind["']?[ \t]*:[ \t]*["']?Secret["']?(?:[ \t]+#.*)?$/;
  var K8S_DATA_RE = /^["']?(?:data|stringData)["']?[ \t]*:[ \t]*(?:#.*)?$/;
  var K8S_FLOW_RE = /^["']?(?:data|stringData)["']?[ \t]*:[ \t]*(?=\{.)/;
  var K8S_ENTRY_RE = /^(?:"[^"]*"|'[^']*'|[^\s:#'"][^:]*)[ \t]*:(?=[ \t]|$)[ \t]*(?:![^\s]*(?:[ \t]+|$))?/;
  var FLOW_ENTRY_RE = /([{,][ \t]{0,20}(?:"[^"]{0,253}"|'[^']{0,253}'|[\w.-]{1,253})[ \t]{0,20}:[ \t]{0,20})("[^"]*"|'[^']*'|[^\s,}"'][^,}]*)/g;
  // registry logins, base64 of a JSON object, wherever they stand
  var DOCKER_CONFIG_RE = /(\.dockerc(?:onfigjson|fg)\\?["']?[ \t]{0,20}[:=][ \t]{0,20}(?:[|>][-+]?[ \t]{0,20}\r?\n[ \t]{1,40})?\\?["']?)(e[wy][A-Za-z0-9+\/]{14,}={0,2})/g;
  // `kubectl create secret … --from-literal=<key>=<value>`; the literals of a ConfigMap are no secrets
  var LITERAL_RE = /\\\r?\n|\n|\bcreate[ \t]+(secret|configmap|cm)\b|--from-literal(?:=|[ \t]{1,20})(?:(["'])[\w.-]{1,253}=((?:(?!\2)[^\r\n])*)\2|[\w.-]{1,253}=(?:(["'])((?:(?!\4)[^\r\n])*)\4|((?:[^\s"'\\;|&)`]|\\[^\w\s"'])+)))/g;
  // Kustomize's `secretGenerator:` up to the next top-level key, and its `- key=value` literals
  var SECRET_GENERATOR_RE = /^secretGenerator:[ \t]*\r?\n(?:(?![A-Za-z])[^\n]*(?:\n|$))*/gm;
  var GENERATOR_LITERAL_RE = /^([ \t]*-[ \t]+(["']?)[\w.-]{1,253}=)([^\r\n]*)/gm;

  /** Adds the parts of a value that no earlier rule masked; references, dummies and SOPS ciphertext stay. */
  function addWholeValue(hits, value, at) {
    if (isVariableReference(value) || /^(?:null$|ENC\[|<[^<>]*>$)/.test(value)) return;
    value.split(/(<[A-Z][A-Z0-9_]*_[1-9]\d*>)/).forEach(function (part, i) {
      var trimmed = part.trim();
      var start = at + part.indexOf(trimmed);
      if (i % 2 === 0 && /\w/.test(trimmed)) hits.push({ start: start, end: start + trimmed.length });
      at += part.length;
    });
  }

  /** A YAML scalar on one line, without its quotes or its comment. */
  function addYamlValue(hits, value, at) {
    var quoted = /^(["'])((?:\\.|(?!\1).)*)\1[ \t]*(?:#.*)?$/.exec(value);
    var comment = value.search(/[ \t]#/);
    if (quoted) addWholeValue(hits, quoted[2], at + 1);
    else addWholeValue(hits, comment < 0 ? value : value.slice(0, comment), at);
  }

  function yamlSecretValues(text, hits) {
    var frames = []; // the mappings around the line: { indent, secret, data, owner, hits }
    var entry = null; // the entry whose value may go on in deeper lines
    var at = 0;
    function closeBelow(indent) {
      while (frames.length && frames[frames.length - 1].indent > indent) {
        var closed = frames.pop();
        if (closed.secret) Array.prototype.push.apply(hits, closed.hits);
      }
    }
    text.split('\n').forEach(function (line) {
      var body = line.trim();
      var start = at + line.indexOf(body);
      var indent = line.indexOf(body);
      at += line.length + 1;
      if (!body) return;
      if (entry && indent > entry.indent) {
        if (entry.block) addWholeValue(entry.hits, body, start);
        else addYamlValue(entry.hits, body, start);
        return;
      }
      if (/^(?:#|\{\{)/.test(body)) return; // a comment or a Helm directive, at any indent
      entry = null;
      closeBelow(/^(?:---|\.\.\.)(?:\s|$)/.test(line) ? -1 : indent);
      var dash = /^-[ \t]+/.exec(body);
      if (dash) {
        body = body.slice(dash[0].length);
        start += dash[0].length;
        indent += dash[0].length;
      }
      var parent = frames[frames.length - 1];
      if (!parent || parent.indent < indent) frames.push({ indent: indent, owner: parent && parent.data ? parent : null, hits: [] });
      var frame = frames[frames.length - 1];
      frame.data = K8S_DATA_RE.test(body);
      if (K8S_KIND_RE.test(body)) frame.secret = true;
      var flow = K8S_FLOW_RE.exec(body);
      if (flow) {
        body.replace(FLOW_ENTRY_RE, function (full, prefix, value, offset) {
          addYamlValue(frame.hits, value, start + offset + prefix.length);
          return full;
        });
      }
      var field = frame.owner && K8S_ENTRY_RE.exec(body);
      if (!field) return;
      var value = body.slice(field[0].length);
      entry = { indent: indent, hits: frame.owner.hits, block: /^[|>][-+0-9]{0,2}(?:[ \t]+#.*)?$/.test(value) };
      if (!entry.block) addYamlValue(entry.hits, value, start + field[0].length);
    });
    closeBelow(-1);
  }

  /** Where the string that opened with `slashes` and a quote ends; -1 when the line ends first. */
  function jsonStringEnd(text, from, slashes) {
    var re = /(\\*)"|\n/g;
    re.lastIndex = from;
    for (var m; (m = re.exec(text)) && m[0] !== '\n';) {
      if (m[1].length === slashes || (!slashes && m[1].length % 2 === 0)) return m.index + m[1].length - slashes;
    }
    return -1;
  }

  function jsonSecretValues(text, at, hits) {
    var frames = [];
    var re = /[{}]|(\\{0,7})"/g;
    function close() {
      var closed = frames.pop();
      if (closed && closed.secret) Array.prototype.push.apply(hits, closed.hits);
    }
    for (var m; (m = re.exec(text));) {
      var frame = frames[frames.length - 1];
      if (m[0] === '{') {
        frames.push({ owner: frame && /^(?:data|stringData)$/.test(frame.key) ? frame : null, hits: [] });
      } else if (m[0] === '}') {
        close();
      } else {
        var start = re.lastIndex;
        var end = jsonStringEnd(text, start, m[1].length);
        if (end < 0) continue;
        re.lastIndex = end + m[0].length;
        var string = text.slice(start, end);
        if (frame && /^\s{0,20}:/.test(text.substr(re.lastIndex, 21))) frame.key = string;
        else if (frame && frame.key === 'kind' && string === 'Secret') frame.secret = true;
        else if (frame && frame.owner) addWholeValue(frame.owner.hits, string, at + start);
        else if (K8S_SECRET_RE.test(string)) jsonSecretValues(string, at + start, hits);
      }
    }
    while (frames.length) close();
  }

  function literalSecrets(text) {
    var hits = [];
    var kind = '';
    if (text.indexOf('--from-literal') >= 0) {
      text.replace(LITERAL_RE, function (full, created, quote, whole, inner, value, bare, offset) {
        if (full === '\n') kind = '';
        if (created) kind = created;
        if (kind !== 'secret' || full.charAt(0) !== '-') return full;
        var secret = [whole, value, bare].join('');
        addWholeValue(hits, secret, offset + full.length - secret.length - (quote || inner ? 1 : 0));
        return full;
      });
    }
    text.replace(SECRET_GENERATOR_RE, function (block, from) {
      block.replace(GENERATOR_LITERAL_RE, function (full, prefix, quote, value, offset) {
        addWholeValue(hits, quote ? value.split(quote)[0] : value, from + offset + prefix.length);
        return full;
      });
      return block;
    });
    return hits;
  }

  function kubernetesSecrets(text) {
    var hits = [];
    if (K8S_SECRET_RE.test(text)) {
      yamlSecretValues(text, hits);
      jsonSecretValues(text, 0, hits);
    }
    text.replace(DOCKER_CONFIG_RE, function (full, prefix, value, offset) {
      hits.push({ start: offset + prefix.length, end: offset + full.length });
      return full;
    });
    return hits.concat(literalSecrets(text));
  }

  /** 8+ characters with a digit, a letter, and a symbol or both cases. */
  function isStrongPassword(value) {
    return value.length >= 8 && /\d/.test(value) && /[A-Za-z]/.test(value) && (/[^\w.\/-]/.test(value) || (/[a-z]/.test(value) && /[A-Z]/.test(value)));
  }

  // Dumps and configs where the value stands behind its name in a shape of its own (#211). Each rule captures the name and
  // ends with the value, or finds the name behind it.
  var DUMP_NAME = '(?:\\$_\\w{3,10}\\[(?:["\']|&#0?39;))?([\\w.-]{2,60})(?:(?:["\']|&#0?39;)\\])?';
  var DUMP_RES = [
    // PHP: print_r (`[password:protected] => …`), phpinfo's `$_SERVER['DB_PASSWORD'] => …`, var_dump
    /\[["']?([\w.-]{2,60})["']?(?::[\w\\:]{1,80})?\][ \t]{0,3}=>[ \t]{1,3}([^\s"'][^\s]{7,199})/g,
    /\["([\w.-]{2,60})"(?::[\w\\:"]{1,80})?\]=>\s{0,60}string\(\d{1,6}\) "([^\r\n]{8,500}?)(?="(?:\s|$))/g,
    // phpinfo as text and as HTML, and other rows of two cells
    new RegExp('^[ \\t]{0,20}' + DUMP_NAME + ' {0,20}\\t[ \\t]{0,20}([^\\s"\']\\S{7,199})(?=[ \\t]{0,20}\\r?$)', 'gm'),
    new RegExp('<t[dh][^<>]{0,100}>\\s{0,20}' + DUMP_NAME + '\\s{0,20}</t[dh]>\\s{0,60}<td[^<>]{0,100}>\\s{0,20}([^\\s<>]{8,500})(?=\\s{0,20}<)', 'gi'),
    // Info.plist, and `value` before `key` or `name` in one tag
    /<key>([\w. -]{2,60})<\/key>\s{0,60}<string>([^<>\r\n]{8,500})(?=<\/string>)/g,
    /\svalue=(?:"(?=[^"<>]{0,500}"[^<>]{0,300}?\s(?:key|name)=["']([\w.:-]{2,80})["'])|'(?=[^'<>]{0,500}'[^<>]{0,300}?\s(?:key|name)=["']([\w.:-]{2,80})["']))([^"'<>\r\n]{8,500})/g,
    // a pair of strings: `['password', '…']`, `("password", "…")`
    /[[(]\s{0,20}["']([\w.-]{2,60})["']\s{0,5},\s{0,20}["']([^"'\r\n]{8,200})(?=["']\s{0,20}[\])])/g,
    // Lua's `password = [[…]]`
    /(?<![\w.-])([\w.-]{2,60})["'\]]{0,2}[ \t]{0,20}=[ \t]{0,20}\[={0,5}\[([^\]\r\n"'][^\]\r\n]{7,499})(?=\]={0,5}\])/g,
    // JSON in a URL: `%22password%22%3A%22…%22`
    /%22([\w.-]{2,60})%22(?:%20|\+){0,3}%3A(?:%20|\+){0,3}%22((?:(?!%22)[^\s"'&]){8,500})(?=%22)/gi
  ];
  // `NAME   VALUE` above rows in blank-aligned columns
  var NAME_VALUE_HEADER_RE = /^[ \t]{0,20}(?:NAME|KEY|VARIABLE|SETTING)(?: {2,60}|\t{1,9})VALUE\b[^\r\n]{0,200}\r?\n/gim;
  var NAME_VALUE_ROW_RE = /[ \t]{0,20}([^\s]{1,200})(?:([ \t]{1,100})([^\s]{1,200}))?[^\n]*(?:\n|$)/y;
  function dumpedSecrets(text) {
    var hits = [];
    if (!TABLE_HINT_RE.test(text)) return hits;
    function add(name, value, end) {
      var shown = value.replace(/%[0-9a-f]{2}/gi, '!');
      // `varchar(255)` is a column's type
      if (isSecretColumn(name) && isStrongPassword(shown) && isSecretCell(name, shown, true) && !/^\w+\(\d+(?:,\d+)?\)$/.test(shown)) hits.push({ start: end - value.length, end: end });
    }
    DUMP_RES.forEach(function (re) {
      text.replace(re, function (full) {
        var groups = Array.prototype.slice.call(arguments, 1, -2);
        add(groups[0] || groups[1], groups[groups.length - 1], arguments[arguments.length - 2] + full.length);
        return full;
      });
    });
    text.replace(NAME_VALUE_HEADER_RE, function (header, offset) {
      NAME_VALUE_ROW_RE.lastIndex = offset + header.length;
      for (var at = NAME_VALUE_ROW_RE.lastIndex, row; (row = NAME_VALUE_ROW_RE.exec(text)); at = NAME_VALUE_ROW_RE.lastIndex) {
        if (row[3]) add(row[1], row[3], at + row[0].indexOf(row[1]) + row[1].length + row[2].length + row[3].length);
      }
      return header;
    });
    return hits;
  }

  /** The values of secrets named in another field, row or line: { start, end } offsets in `text`, in order. */
  function secretsNamedElsewhere(text, options) {
    var done = 0;
    return kubernetesSecrets(text).concat(pairedSecrets(text), nestedSecrets(text), tableSecrets(text), expandedSecrets(text), listSecrets(text), insertSecrets(text), copySecrets(text), namedRowSecrets(text), alignedSecrets(text), positionalSecrets(text), loginPairs(text), cookieSecrets(text), laterLineSecrets(text), labelledSecrets(text),
      wrappedSecrets(text), walletSecrets(text), dumpedSecrets(text), options.unprefixed ? [] : prefixedSecrets(text)).sort(function (a, b) {
      return a.start - b.start;
    }).filter(function (hit) {
      if (hit.start < done) return false;
      done = hit.end;
      return true;
    }).map(function (hit) {
      return { category: 'ENV_SECRET', start: hit.start, end: hit.end };
    });
  }

  // Commands whose whole output is one password (#181): the macOS keychain, NetworkManager and the Linux keyring. A
  // command in `$(…)` prints nothing itself unless echo or printf shows it.
  // Output that goes to a file, the clipboard or a digest is not printed either.
  var BARE_SECRET_COMMAND_RE = new RegExp('(?:^|[\\n;&|]|\\b(?:echo|printf)\\b[^\\n;&|]{0,200}(?:\\$\\(|`))[ \\t]*(?:sudo[ \\t]+)?(?:' +
    'security[ \\t]+find-(?:generic|internet)-password\\b(?=[^\\n;&|]*[ \\t]-[a-z]*w)|' +
    'nmcli\\b(?=[^\\n;&|]*[ \\t](?:-g|--get-values)[ \\t=]*[^\\s;&|]*(?:psk|password|wep-key))|' +
    'secret-tool[ \\t]+lookup\\b)(?![^\\n;&|]*(?:[^2\\n;&|]>|\\|[ \\t]*(?:pbcopy|wc|md5|shasum|sha256sum)\\b))');
  // what an agent or the command itself prints around that output
  var OUTPUT_WRAPPER_RE = /^(?:\s*$|(?:security|Command|Directory|Output|Stdout|Stderr|Error|Exit code|Signal|Background PIDs|Process Group PGID|Wall time|Chunk ID|Original token count|Total output lines):(?:\s|$)|Process exited with code \d|<(?:exited with|shellId|command with)\b.*>$|\[PasteShield |\((?:none|no output|empty)\)$)/i;
  /** Which output lines of `command` are a password: null for none. Beside other commands, only lines without blanks. */
  function bareSecretLine(command) {
    var shell = Array.isArray(command) ? command.join('\n') : String(command || '');
    if (!BARE_SECRET_COMMAND_RE.test(shell)) return null;
    return /[;&\n]\s*\S/.test(shell.replace(/\d?>&\d/g, '')) ? /^\S{4,}$/ : /\S/;
  }

  // `netsh wlan show profile … key=clear` in English, Chinese, German, French and Spanish (#181)
  var NETSH_KEY_RE = /(^[ \t]*(?:Key Content|关键内容|Schlüsselinhalt|Contenu de la clé|Contenido de la clave)[ \t]+:[ \t]*)(\S[^\r\n]{4,62}\S)(?=[ \t]*\r?$)/gmi;

  // Labels in Chinese (#173) and other languages (#201): `密码：…`, `数据库密码是 …`, `"密钥": "…"`, `Mot de passe : …`
  var LOCAL_LABEL_RE = new RegExp('((' + LOCAL_NAMES + ')["\'`”’」]?[ \\t\\u00a0\\u202f]*(?:=>|[：:=]|是|为|為|は|(?<=[ \\t])(?:ist|lautet|es|est)(?=[ \\t:]))[：:]?[ \\t\\u00a0]*)(["\'`“‘「]?)([!-~]{6,200})', 'gi');
  function localSecret(prefix, name, quote, run, rest) {
    // the user name of a login pair whose password is already masked (#186)
    if (/[\/|:,]<\w+>/.test(run) || /^[ \t]*[\/|:,，、：]?[ \t]*["'`]?</.test(rest)) return '';
    var value = run.split(/["'`]/)[0].replace(/[.,;:)\]}]+$/, '');
    if (!LOCAL_PASSWORD_RE.test(name)) {
      // `令牌：JWT/RS256` names a kind of token
      var strong = value.length >= 8 && /\d/.test(value) && (/[^\w.\/-]/.test(value) || (/[a-z]/.test(value) && /[A-Z]/.test(value)) || /^[A-Za-z0-9]{12,}$/.test(value));
      return strong && isProsePassword(value) ? value : '';
    }
    if (isProsePassword(value) || (/^\d{6,}$/.test(value) && !isSkippableEnvValue(value))) return value;
    if (!/^[密口]/.test(name)) return '';
    // letters only: a translation or a sentence unless it stands alone after a colon or '='
    var alone = !quote && /[：:=][ \t]*$/.test(prefix) && !/^[ \t]*[A-Za-z]/.test(rest);
    return alone && /^[A-Za-z][A-Za-z-]*$/.test(value) && !isSkippableEnvValue(value) ? value : '';
  }

  // `Authorization: <scheme> [name=]<credential>` as an HTTP header, curl -H, dict/JSON, PHP `=>` or
  // Header.Set("Authorization", …). Basic keeps rule 7a; Bearer's value is already a placeholder by then (#49).
  var AUTH_HEADER_RE = /(\b(?:Proxy-)?Authorization(?:["'`]\]?[ \t]*(?:=>|[:=,])|[ \t]*[:=])[ \t]*(?:["'`][ \t]*)?(?!Basic[ \t])[A-Za-z][\w-]{0,30}(?:=|[ \t]+(?:[A-Za-z]\w{0,20}=)?))([A-Za-z0-9._~+\/=:-]{16,})(?![^\s"'`,;)}\]])/gi;

  var ASSIGNED_STEMS = '(?:' + SECRET_STEMS + '|(?:BOT|REFRESH|ACCESS|API|BEARER)[_-]?TOKEN)[A-Za-z0-9_.-]{0,200}';
  var ASSIGNED_WORDS = '(?:' + ASSIGNED_STEMS + '|' + SECRET_ENDINGS + '|CREDENTIALS?)';
  // rules 11a and 11b
  var QUOTED_ASSIGNMENT_RE = new RegExp('(?<![A-Za-z0-9_.-])(["\']?(?=[A-Za-z0-9_.-]+["\']?[ \\t]*(?:\\?\\?|\\|\\||\\?)?[=:])[A-Za-z0-9_.-]*' + ASSIGNED_WORDS +
    '["\']?[ \\t]*(?:\\?\\?=|\\|\\|=|[?:]?=|:)[ \\t]*(?:(?:&[^\\s"\']+|!!?[\\w!]*)[ \\t]+)*)(["\'])([^"\'\\r\\n]{6,})\\2', 'gi');
  function unquotedAssignmentRe(words, flags) {
    return new RegExp('(^\\+?|[ \\t;,"\']|(?<![$#{%])\\{|--(?:from-literal|env|build-arg|set|set-string)=)((?=[A-Za-z0-9_.-]+[ \\t]*(?:\\?\\?|\\|\\||[?+])?[=:])[A-Za-z0-9_.-]*' + words +
      '[ \\t]*(?:\\?\\?=|\\|\\|=|[?:+]?=|:)[ \\t]*)((?:(?:&[^\\s"\']+|!!?[\\w!]*)[ \\t]+)*)', flags);
  }
  var UNQUOTED_ASSIGNMENT_RES = [unquotedAssignmentRe(ASSIGNED_WORDS, 'gim'), unquotedAssignmentRe(CAMEL_ENDINGS, 'gm')];
  var QUERY_SECRET_RE = new RegExp('([?&][A-Za-z0-9_.-]*(?:' + SECRET_STEMS + '|' + SECRET_ENDINGS + '|SIG|SIGNATURE)=)([^&#\\s"\'<>]{6,})', 'gi');
  // rule 11e: an element, a key/name attribute with a value attribute, a key/name attribute with element text
  function xmlSecretRes(words, flags) {
    var name = '[\\w.:-]*?(?:' + words + ')';
    return [
      new RegExp('(<(' + name + ')(?:\\s[^<>]{0,300})?>)([^<\\r\\n]+)(</\\2>)', flags),
      new RegExp('(<[\\w:.-]+[^<>]{0,300}?\\s(?:key|name)=(["\'])' + name + '\\2[^<>]{0,300}?\\svalue=(["\']))([^"\'<>\\r\\n]+)(\\3)', flags),
      new RegExp('(<([\\w:.-]+)[^<>]{0,300}?\\s(?:key|name)=(["\'])' + name + '\\3[^<>]{0,300}>)([^<\\r\\n]+)(</\\2>)', flags)
    ];
  }
  var XML_SECRET_RES = xmlSecretRes(SECRET_NAME_ENDINGS, 'gi').concat(xmlSecretRes(CAMEL_ENDINGS, 'g'));

  var REGISTRY_CREDENTIAL_RES = [
    // starts at ':_auth…=' and only then looks back for '//', not at every '//' of a long line of URLs (#52)
    /(:_(?:authToken|auth|password)[ \t]*=(?<=\/\/[^\s=]*?:_(?:authToken|auth|password)[ \t]*=)[ \t]*)([^\s"'#;]+)/g,
    /(\bnpmAuthIdent["']?[ \t]*:[ \t]*["']?(?:[^\s:"']+:)?)([^\s"']+)/g,
    /("(?:github-oauth|gitlab-oauth|gitlab-token|bearer)"\s*:\s*\{\s*"[^"\s]+"\s*:\s*")([^"\s]+)(?=")/g
  ];

  function isBasicCredential(b64) {
    var decoded;
    try {
      decoded = atob(b64);
    } catch (e) {
      return false;
    }
    return decoded.indexOf(':') !== -1 && !/[\x00-\x1f\x7f]/.test(decoded);
  }

  // Context-gated entropy detection (#24): keys with no known prefix, in a value position.
  var CREDENTIAL_HINT_WORDS = {
    key: true, keys: true, apikey: true, api: true, token: true, secret: true, auth: true, authorization: true,
    access: true, credential: true, credentials: true, passphrase: true, password: true, pwd: true, pass: true,
    bearer: true, dsn: true, license: true, licence: true, signature: true, sig: true, session: true, init: true
  };
  var ASSET_NAME_RE = /\.(?:[cm]?[jt]sx?|css|s[ac]ss|less|map|json|html?|svg|png|jpe?g|gif|webp|ico|woff2?|ttf|wasm|txt|md|ya?ml|toml|lock|tgz|zip|gz|py|rb|go|rs|java|kt|swift|sh)$/i;
  var UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

  function hasCredentialHint(context) {
    var words = context.replace(/([a-z0-9])([A-Z])/g, '$1 $2').toLowerCase().split(/[^a-z0-9]+/);
    for (var i = 0; i < words.length; i++) {
      if (CREDENTIAL_HINT_WORDS[words[i]] === true) return true;
    }
    return false;
  }

  function shannonEntropy(str) {
    var counts = Object.create(null);
    for (var i = 0; i < str.length; i++) counts[str.charAt(i)] = (counts[str.charAt(i)] || 0) + 1;
    var bits = 0;
    for (var ch in counts) {
      var p = counts[ch] / str.length;
      bits -= p * Math.log(p) / Math.LN2;
    }
    return bits;
  }

  // Callers pass tokens with at least one letter and one digit.
  // Identifiers read as words (handleUserProfile2, REACT_APP_FLAG_V2, x86_64-unknown-linux): enough vowels
  // and most letters in pronounceable chunks. Random keys almost never do.
  function isWordLike(token) {
    var chunks = token.match(/[A-Z]?[a-z]+|[A-Z]+(?![a-z])/g);
    var letters = chunks.join('');
    var vowels = (letters.match(/[aeiou]/gi) || []).length;
    // In a mixed-case token a long all-caps run is noise, not an acronym such as HTTP or JSON.
    var maxCapsRun = /[a-z]/.test(token) && /[A-Z]/.test(token) ? 4 : Infinity;
    var inWords = 0;
    for (var i = 0; i < chunks.length; i++) {
      var c = chunks[i];
      var isCaps = !/[a-z]/.test(c);
      if (c.length >= 3 && /[aeiouy]/i.test(c) && !/[^aeiouy]{6}/i.test(c) && !(isCaps && c.length > maxCapsRun)) {
        inWords += c.length;
      }
    }
    var digitGroups = token.match(/\d+/g).length;
    return digitGroups <= 3 && vowels / letters.length >= 0.22 && inWords / letters.length >= 0.6;
  }

  // Alphabet tables ("ABC…xyz0123…+/") are long and high-entropy but mostly ascending runs.
  function isMostlySequential(token) {
    var steps = 0;
    for (var i = 1; i < token.length; i++) {
      if (token.charCodeAt(i) - token.charCodeAt(i - 1) === 1) steps += 1;
    }
    return steps * 2 >= token.length;
  }

  function looksLikeRandomSecret(token, hinted) {
    if (UUID_RE.test(token) || /^(?:sha\d+-|v?\d+\.\d+)/i.test(token) || token.indexOf('//') !== -1 || ASSET_NAME_RE.test(token)) {
      return false;
    }
    if (!/\d/.test(token) || !/[A-Za-z]/.test(token)) return false;
    // Pure hex is a hash, digest or commit unless a credential word sits next to it.
    if (/^[0-9a-f]+$/i.test(token)) return hinted && token.length >= 32;
    if (isMostlySequential(token) || isWordLike(token)) return false;
    var threshold = hinted ? 3.0 : Math.min(0.75 * Math.log(token.length) / Math.LN2, 4.2);
    return shannonEntropy(token) >= threshold;
  }

  function maskSecretPreview(raw) {
    var s = String(raw || '');
    if (s.indexOf('\n') !== -1) {
      var firstLine = s.split(/\r?\n/)[0];
      return firstLine.slice(0, 22) + ' … [REDACTED BLOCK]';
    }
    // Reveal at most a quarter of the value and nothing below 16 characters, so a preview sent to a model
    // or a shared report never narrows a short secret down to a few guesses (#21).
    if (s.length < 16) {
      return '••••••••';
    }
    return s.slice(0, s.length >= 32 ? 4 : 2) + '••••••••' + s.slice(-2);
  }

  /**
   * Bidirectional in-memory session vault mapping real secrets <-> deterministic placeholders.
   * Placeholders are numbered from `firstNumber` (default 1).
   */
  function SessionVault(firstNumber) {
    this.firstNumber = firstNumber || 1;
    this.secretToToken = Object.create(null);
    this.tokenToSecret = Object.create(null);
    this.tokenMeta = Object.create(null);
    this.categoryCounters = Object.create(null);
    this.licenseStatus = { valid: false, reason: 'empty' };
  }

  SessionVault.prototype.activateLicense = function (rawKey) {
    var check = verifyLicenseKey(rawKey);
    this.licenseStatus = check;
    if (verifiedVaultMap) verifiedVaultMap.delete(this);
    return check;
  };

  SessionVault.prototype.verifyGumroadLicense = async function (rawKey) {
    var trimmed = normalizeLicenseKey(rawKey);
    if (!trimmed) return { valid: false, reason: 'empty' };
    if (trimmed.length < 8) return { valid: false, reason: 'invalid' };
    if (typeof fetch !== 'function') return { valid: false, reason: 'network_error' };
    try {
      var primary = await verifyGumroadPermalink('pasteshield-pro', trimmed);
      if (primary.reason === 'refunded') {
        if (verifiedVaultMap) verifiedVaultMap.delete(this);
        this.licenseStatus = { valid: false, reason: 'refunded' };
        return this.licenseStatus;
      }
      if (primary.valid) {
        var okPro = { valid: true, mode: 'gumroad', prefix: 'SHIELDPRO', tier: 'pro' };
        if (verifiedVaultMap) verifiedVaultMap.set(this, okPro);
        this.licenseStatus = okPro;
        return okPro;
      }
      var allRes = await verifyGumroadPermalink('craftleaf-all-access', trimmed);
      if (allRes.reason === 'refunded') {
        if (verifiedVaultMap) verifiedVaultMap.delete(this);
        this.licenseStatus = { valid: false, reason: 'refunded' };
        return this.licenseStatus;
      }
      if (allRes.valid) {
        var okAll = { valid: true, mode: 'gumroad', prefix: 'STUDIOALL', tier: 'all-access' };
        if (verifiedVaultMap) verifiedVaultMap.set(this, okAll);
        this.licenseStatus = okAll;
        return okAll;
      }
      this.licenseStatus = { valid: false, reason: 'invalid' };
      return this.licenseStatus;
    } catch (_err) {
      return { valid: false, reason: 'network_error' };
    }
  };

  SessionVault.prototype.deactivateLicense = function () {
    if (verifiedVaultMap) verifiedVaultMap.delete(this);
    this.licenseStatus = { valid: false, reason: 'deactivated' };
  };

  SessionVault.prototype.isPro = function () {
    return Boolean(verifiedVaultMap && verifiedVaultMap.has(this));
  };

  /** Forgets every secret. With keepNumbers a later secret never gets the name of a forgotten one (#218). */
  SessionVault.prototype.clear = function (keepNumbers) {
    this.secretToToken = Object.create(null);
    this.tokenToSecret = Object.create(null);
    this.tokenMeta = Object.create(null);
    if (!keepNumbers) this.categoryCounters = Object.create(null);
  };

  SessionVault.prototype.size = function () {
    return Object.keys(this.tokenToSecret).length;
  };

  SessionVault.prototype.entries = function () {
    var self = this;
    return Object.keys(this.tokenToSecret).map(function (token) {
      var secret = self.tokenToSecret[token];
      var meta = self.tokenMeta[token] || {};
      return {
        placeholder: token,
        category: meta.category || 'SECRET',
        severity: meta.severity || CATEGORY_SEVERITY[meta.category] || 'HIGH',
        preview: maskSecretPreview(secret),
        length: secret.length
      };
    });
  };

  /** The placeholder mappings with their real values, for a store the user opted into (#16). */
  SessionVault.prototype.exportMappings = function () {
    var self = this;
    return Object.keys(this.tokenToSecret).map(function (token) {
      return { placeholder: token, category: self.tokenMeta[token].category, secret: self.tokenToSecret[token] };
    });
  };

  /** Adds mappings saved by exportMappings, keeping their placeholders; returns how many were added. */
  SessionVault.prototype.importMappings = function (mappings) {
    var added = 0;
    var list = Array.isArray(mappings) ? mappings : [];
    for (var i = 0; i < list.length; i++) {
      var m = list[i] || {};
      var parts = typeof m.placeholder === 'string' ? /^<([A-Z][A-Z0-9_]{1,40})_([1-9]\d*)>$/.exec(m.placeholder) : null;
      if (!parts || parts[1] !== m.category || typeof m.secret !== 'string' || !m.secret) continue;
      var compositeKey = m.category + '\u0000' + m.secret;
      if (this.tokenToSecret[m.placeholder] || this.secretToToken[compositeKey]) continue;
      this.tokenToSecret[m.placeholder] = m.secret;
      this.secretToToken[compositeKey] = m.placeholder;
      this.tokenMeta[m.placeholder] = { category: m.category, severity: CATEGORY_SEVERITY[m.category] || 'HIGH' };
      this.categoryCounters[m.category] = Math.max(this.categoryCounters[m.category] || 0, Number(parts[2]));
      added += 1;
    }
    return added;
  };

  SessionVault.prototype.intern = function (category, rawSecret) {
    var cat = sanitizeCategoryName(category, 'SECRET');
    var compositeKey = cat + '\u0000' + rawSecret;
    if (this.secretToToken[compositeKey]) {
      return this.secretToToken[compositeKey];
    }
    // Ensure we never collide with any existing token number in this category
    var nextIndex = Math.max(this.categoryCounters[cat] || 0, this.firstNumber - 1) + 1;
    var candidate = '<' + cat + '_' + nextIndex + '>';
    while (this.tokenToSecret[candidate] && this.tokenToSecret[candidate] !== rawSecret) {
      nextIndex += 1;
      candidate = '<' + cat + '_' + nextIndex + '>';
    }
    this.categoryCounters[cat] = nextIndex;
    this.secretToToken[compositeKey] = candidate;
    this.tokenToSecret[candidate] = rawSecret;
    this.tokenMeta[candidate] = {
      category: cat,
      severity: CATEGORY_SEVERITY[cat] || 'HIGH'
    };
    return candidate;
  };

  // Names and words to mask (#129): free users get the first few, Pro all of them
  var FREE_NAMES_TO_MASK = 3;
  var NAME_WORD_CHAR = '\\p{L}\\p{M}\\p{N}_';
  var NAME_WORD_RE = new RegExp('[' + NAME_WORD_CHAR + ']', 'u');
  // scripts written without spaces between words: a name there may touch the next word
  var NAME_NO_SPACE_RE = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}\p{Script=Thai}]/u;
  var PLACEHOLDER_SPLIT_RE = /(<[A-Z][A-Z0-9_]{1,40}_[1-9]\d*>)/;

  /** Trimmed, non-empty entries, each once whatever its case, in the user's order. */
  function cleanNames(list) {
    var seen = Object.create(null);
    var out = [];
    (Array.isArray(list) ? list : []).forEach(function (entry) {
      var name = String(entry == null ? '' : entry).trim().replace(/\s+/g, ' ');
      var key = name.toLowerCase();
      if (!name || seen[key]) return;
      seen[key] = true;
      out.push(name);
    });
    return out;
  }

  function nameNeedsEdge(ch) {
    return NAME_WORD_RE.test(ch) && !NAME_NO_SPACE_RE.test(ch);
  }

  /**
   * One regex per name: the literal text, any run of whitespace between its words, case-insensitive, and whole words
   * where the name starts or ends with a letter or digit. The lead is captured rather than looked behind (agent traps:
   * Node 22 tries a leading lookbehind at every position).
   */
  function compileNameRules(names) {
    return names.slice().sort(function (a, b) { return b.length - a.length; }).map(function (name) {
      var chars = Array.from(name);
      var body = name.split(' ').map(escapeRegex).join('\\s+');
      var lead = nameNeedsEdge(chars[0]) ? '(^|[^' + NAME_WORD_CHAR + '])' : '()';
      var tail = nameNeedsEdge(chars[chars.length - 1]) ? '(?![' + NAME_WORD_CHAR + '])' : '';
      return new RegExp(lead + '(' + body + ')' + tail, 'giu');
    });
  }

  /** Applies `replacer` to the text between placeholders, so a name never matches inside one. */
  function replaceOutsidePlaceholders(text, regex, replacer) {
    return text.split(PLACEHOLDER_SPLIT_RE).map(function (part, i) {
      return i % 2 ? part : part.replace(regex, replacer);
    }).join('');
  }

  /** The engine's own reason ("Unterminated group"), without the expression it repeats. */
  function notApplied(label, error) {
    return label + ': ' + error.message.split(': ').pop();
  }

  /** The rules that compile. Each one that does not is named in `broken`, when given. */
  function compileCustomRules(options, broken) {
    var compiled = [];
    broken = broken || [];
    var customPatterns = (options && Array.isArray(options.customPatterns)) ? options.customPatterns : [];
    var companyDomains = (options && Array.isArray(options.companyDomains)) ? options.companyDomains : [];

    for (var i = 0; i < companyDomains.length; i++) {
      var rawDom = String(companyDomains[i] || '').trim().replace(/^\*\./, '');
      if (!rawDom) continue;
      try {
        var domRegex = new RegExp('(?:[A-Za-z0-9-]+\\.)*' + escapeRegex(rawDom) + '\\b', 'gi');
        compiled.push({
          category: 'COMPANY_DOMAIN',
          regex: domRegex
        });
      /* node:coverage ignore next */ // an escaped literal always compiles, so this catch never runs
      } catch (_e) {}
    }

    for (var j = 0; j < customPatterns.length; j++) {
      var item = customPatterns[j];
      if (!item) continue;
      if (typeof item === 'string') {
        var strItem = item.trim();
        if (!strItem) continue;
        var sepIdx = strItem.indexOf('::');
        if (sepIdx > 0) {
          var label = sanitizeCategoryName(strItem.slice(0, sepIdx), 'CUSTOM_RULE');
          var patStr = strItem.slice(sepIdx + 2);
          try {
            compiled.push({ category: label, regex: new RegExp(patStr, 'g') });
          } catch (e2) {
            broken.push(notApplied(label, e2));
          }
        } else {
          var cleanDomain = strItem.replace(/^\*\./, '');
          try {
            compiled.push({
              category: 'COMPANY_DOMAIN',
              regex: new RegExp('(?:[A-Za-z0-9-]+\\.)*' + escapeRegex(cleanDomain) + '\\b', 'gi')
            });
          /* node:coverage ignore next */ // an escaped literal always compiles, so this catch never runs
          } catch (_e3) {}
        }
      } else {
        var catName = sanitizeCategoryName(item.name || item.category || 'CUSTOM_RULE', 'CUSTOM_RULE');
        if (!item.pattern) {
          broken.push(catName + ': no pattern');
          continue;
        }
        var rawFlags = String(item.flags || 'g').replace(/[^gimsuy]/g, '');
        if (rawFlags.indexOf('g') === -1) rawFlags += 'g';
        try {
          compiled.push({
            category: catName,
            regex: new RegExp(String(item.pattern), rawFlags)
          });
        } catch (e4) {
          broken.push(notApplied(catName, e4));
        }
      }
    }
    return compiled;
  }

  /** The company domains and custom rules asked for, each as `name: needs PasteShield Pro`, when Pro is not active (#215). */
  function rulesNeedingPro(options, isPro) {
    if (isPro) return [];
    return options.companyDomains.concat(options.customPatterns).map(function (rule) {
      var name = typeof rule === 'string' ? rule.split('::')[0] : rule && (rule.name || rule.category);
      return (name || 'custom rule') + ': needs PasteShield Pro';
    });
  }

  /**
   * What the user asked for and PasteShield cannot use: problems in the policy file (`options.policyProblems`) and,
   * with Pro, custom rules that do not compile. Every surface shows these, so a typo never turns a rule off in silence.
   */
  function rulesNotApplied(options, isPro) {
    var broken = Array.isArray(options.policyProblems) ? options.policyProblems.slice() : [];
    if (isPro) compileCustomRules(options, broken);
    return broken;
  }

  /**
   * Sanitizes input text, storing secrets in the SessionVault and returning
   * redacted text + structured telemetry counts (never leaves the device).
   */
  SessionVault.prototype.sanitize = function (inputText, options) {
    options = options || {};
    var text = String(inputText == null ? '' : inputText);
    if (!text) {
      return {
        sanitizedText: '',
        changed: false,
        totalRedactions: 0,
        countsByCategory: {},
        placeholdersUsed: [],
        proActive: this.isPro(options.licenseKey),
        proGatedCustomRules: 0
      };
    }

    var self = this;
    var countsByCategory = Object.create(null);
    var placeholdersSet = Object.create(null);
    var totalRedactions = 0;

    function recordMatch(category, secretValue) {
      var token = self.intern(category, secretValue);
      countsByCategory[category] = (countsByCategory[category] || 0) + 1;
      placeholdersSet[token] = true;
      totalRedactions += 1;
      return token;
    }

    function applyWholeMatch(category, regex) {
      text = text.replace(regex, function (fullMatch) {
        if (!fullMatch || hasExistingPlaceholder(fullMatch)) {
          return fullMatch;
        }
        return recordMatch(category, fullMatch);
      });
    }

    function recordHits(hits) {
      var pieces = [];
      var done = 0;
      hits.forEach(function (hit) {
        pieces.push(text.slice(done, hit.start), recordMatch(hit.category, text.slice(hit.start, hit.end)));
        done = hit.end;
      });
      text = pieces.join('') + text.slice(done);
    }

    var proActive = this.isPro(options.licenseKey);
    var names = cleanNames(options.namesToMask);
    var namesInForce = proActive ? names : names.slice(0, FREE_NAMES_TO_MASK);
    var requestedCustomRules =
      ((Array.isArray(options.customPatterns) ? options.customPatterns.length : 0) +
        (Array.isArray(options.companyDomains) ? options.companyDomains.length : 0));

    function result() {
      return {
        sanitizedText: text,
        changed: text !== String(inputText),
        totalRedactions: totalRedactions,
        countsByCategory: Object.assign({}, countsByCategory),
        placeholdersUsed: Object.keys(placeholdersSet),
        proActive: proActive,
        proGatedCustomRules: (proActive ? 0 : requestedCustomRules) + names.length - namesInForce.length
      };
    }

    // Terminal colours hide a secret from every rule below: find the secrets without them (#200)
    if (text.search(COLOUR_CODE_RE) !== -1) {
      recordHits(secretsWithout(text, COLOUR_CODE_RE, '', 8000001, options, this));
      return result();
    }

    // 0. The output of a command that prints one password and nothing else (#181)
    var bareLine = bareSecretLine(options.command);
    if (bareLine) {
      text = text.replace(/^(Output: )?([^\r\n]+)/gm, function (full, prefix, line) {
        if (!bareLine.test(line) || OUTPUT_WRAPPER_RE.test(line) || hasExistingPlaceholder(line)) return full;
        return (prefix || '') + recordMatch('ENV_SECRET', line);
      });
    }

    // 1. Multi-line PEM / OpenSSH / PGP Private Key Blocks (PGP armor ends in `PRIVATE KEY BLOCK-----`, #157)
    applyWholeMatch(
      'PRIVATE_KEY_BLOCK',
      /-----BEGIN (?:[A-Z0-9 ]+ )?PRIVATE KEY(?: BLOCK)?-----[\s\S]*?-----END (?:[A-Z0-9 ]+ )?PRIVATE KEY(?: BLOCK)?-----/g
    );
    if (text.indexOf('PRIVATE KEY') !== -1) {
      recordHits(cutKeys(text).map(function (hit) { return { category: 'PRIVATE_KEY_BLOCK', start: hit.start, end: hit.end }; }));
    }
    // 1'. PuTTY .ppk keys (#157): from `Private-Lines: N` through the base64 body and its Private-MAC, so the public
    // half stays readable and a preview shows only the `Private-Lines` label
    if (text.indexOf('PuTTY-User-Key-File-') !== -1) {
      applyWholeMatch(
        'PRIVATE_KEY_BLOCK',
        /Private-Lines:[ \t]*\d+(?:\r?\n[A-Za-z0-9+\/=]+(?![^\r\n]))+(?:\r?\nPrivate-(?:MAC|Hash):[ \t]*[0-9A-Fa-f]+)?/g
      );
    }

    // 2. Azure Storage / ServiceBus / Cosmos / IoT / SQL Connection Strings
    applyWholeMatch(
      'AZURE_CONN_STR',
      /(?:DefaultEndpointsProtocol=https?;AccountName=[^;\s"']+;AccountKey=[A-Za-z0-9+/=]{16,}(?:;[^\s"'`<>]+)?|Endpoint=sb:\/\/[^;\s"']+;SharedAccessKeyName=[^;\s"']+;SharedAccessKey=[A-Za-z0-9+/=]{12,}(?:;[^\s"'`<>]+)?|AccountEndpoint=https:\/\/[^;\s"']+;AccountKey=[A-Za-z0-9+/=]{16,};?|HostName=[^;\s"']+\.azure-devices\.net;(?:DeviceId=[^;\s"']+;)?SharedAccessKey(?:Name=[^;\s"']+;SharedAccessKey)?=[A-Za-z0-9+/=]{12,}|Server=tcp:[^;\s"']+;(?:[^"\r\n']*?;)?(?:Password|Pwd)=[^;\s"']+(?:;[^\s"']+)*)/g
    );

    // 3. Database & Broker Connection URIs with embedded credentials
    applyWholeMatch(
      'DB_URI',
      /(?:postgres(?:ql)?|mysql|mariadb|mongodb(?:\+srv)?|redis(?:s)?|amqp(?:s)?|mssql|sqlserver|cockroach(?:db)?|clickhouse):\/\/[^\s"'<>`]*:[^\s"'<>`@]+@[^\s"'<>`]+/gi
    );

    // 4. OpenAI / Anthropic LLM API Keys
    applyWholeMatch(
      'OPENAI_KEY',
      /\bsk-(?:proj-|svcacct-|admin-|ant-api\d+-|ant-)?[A-Za-z0-9_-]{20,}\b/g
    );

    // 5. AWS IAM Access Key IDs
    applyWholeMatch(
      'AWS_ACCESS_KEY',
      /\b(?:AKIA|ASIA|ABIA|ACCA|AIDA|AROA)[0-9A-Z]{16}\b/g
    );

    // 6. GitHub Personal Access, OAuth, App & Fine-Grained Tokens
    applyWholeMatch(
      'GITHUB_TOKEN',
      /\b(?:(?:ghp|gho|ghu|ghs|ghr)_[A-Za-z0-9]{20,255}|github_pat_[A-Za-z0-9_]{22,255})\b/g
    );

    // 7. JWTs & HTTP Bearer Tokens
    applyWholeMatch(
      'BEARER_JWT',
      /\beyJ[A-Za-z0-9_-]{6,}\.eyJ[A-Za-z0-9_-]{6,}\.[A-Za-z0-9_-]{8,}\b/g
    );
    text = text.replace(
      /\b(Bearer[ \t]+)(?!<[A-Z][A-Z0-9_]{1,40}_[1-9]\d*>)([A-Za-z0-9._~+/=-]{16,})/g,
      function (full, prefix, tokenVal) {
        /* node:coverage ignore next */ // the token charset excludes '<', so it can never hold a placeholder
        if (hasExistingPlaceholder(tokenVal)) return full;
        return prefix + recordMatch('BEARER_JWT', tokenVal);
      }
    );

    if (!options.continued) recordHits(continuedSecrets(text));

    // 7a. HTTP Basic credentials (`Authorization: Basic <base64 of user:password>`) and `curl -u user:password` (#20)
    text = text.replace(/\b(Basic[ \t]+)([A-Za-z0-9+/]{4,}={0,2})(?![A-Za-z0-9+/=])/g, function (full, prefix, b64) {
      if (!isBasicCredential(b64)) return full;
      return prefix + recordMatch('HTTP_AUTH', b64);
    });
    // The scheme is case-insensitive in a header (git's `http.extraheader="AUTHORIZATION: basic …"`); in prose a
    // lower-case "basic" is only a word, so other cases need the header name (#54)
    text = text.replace(
      /(\b(?:Proxy-)?Authorization(?:["'`]\]?[ \t]*(?:=>|[:=,])|[ \t]*[:=])[ \t]*(?:["'`][ \t]*)?basic[ \t]+)([A-Za-z0-9+\/]{4,}={0,2})(?![A-Za-z0-9+\/=])/gi,
      function (full, prefix, b64) {
        if (!isBasicCredential(b64)) return full;
        return prefix + recordMatch('HTTP_AUTH', b64);
      }
    );
    CURL_USER_RES.forEach(function (re) {
      text = text.replace(re, function (full, prefix, password) {
        if (isVariableReference(password) || hasExistingPlaceholder(password)) return full;
        return prefix + recordMatch('HTTP_AUTH', password);
      });
    });
    // Any other Authorization scheme (token, bearer, SSWS, Bot, GenieKey, key=…): the scheme stays readable (#49)
    text = text.replace(AUTH_HEADER_RE, function (full, prefix, credential) {
      if (!/\d/.test(credential) || credential.indexOf('//') !== -1 || CODE_MEMBER_RE.test(credential)) return full;
      return prefix + recordMatch('HTTP_AUTH', credential);
    });

    // 7a'. Passwords given to a command-line flag or in .netrc (mysql -pX, docker login -p X, sshpass -p X…) (#28)
    applyWholeMatch('ENV_SECRET', STORED_HASH_RE);
    CLI_PASSWORD_RES.concat(CONFIG_PASSWORD_RES).forEach(function (re) {
      if (re.marker && text.indexOf(re.marker) < 0) return;
      text = text.replace(re, function (full, prefix, password) {
        if (!isCliPassword(password)) return full;
        return prefix + recordMatch('CLI_PASSWORD', password);
      });
    });
    LONG_FLAG_RES.forEach(function (re) {
      text = text.replace(re, function (full, prefix, name, value) {
        return isLongFlagSecret(name, value) ? prefix + recordMatch('CLI_PASSWORD', value) : full;
      });
    });
    SQL_PASSWORD_RES.forEach(function (re) {
      text = text.replace(re, function (full, prefix, quote, password) {
        // driver parameters (%s, ?, :pw, $1) and a MySQL hash are not passwords
        if (!isCliPassword(password) || /^(?:%s|\?|:\w+)$/.test(password) || /^\*[0-9A-F]{40}$/i.test(password)) return full;
        return prefix + recordMatch('CLI_PASSWORD', password);
      });
    });
    SECRET_ARGUMENT_RES.forEach(function (re) {
      text = text.replace(re, function (full, prefix, name, value) {
        if (!(isSecretName(name) || WP_SALT_NAME_RE.test(name)) || !isCliPassword(value) || isSkippableEnvValue(value)) return full;
        // a call's label or sample text: t('password', 'Enter your password'), 'put your unique phrase here'
        if (name.toLowerCase() === value.toLowerCase() || (/^[A-Za-z][a-z]*(?: [a-z]+)+$/.test(value) && /\b(?:your|here|password)\b/.test(value))) {
          return full;
        }
        // An unquoted lower-case word is prose ("set API_KEY before running"), not a secret
        if (/^[a-z]+$/.test(value) && !/["']$/.test(prefix)) return full;
        return prefix + recordMatch('ENV_SECRET', value);
      });
    });
    text = text.replace(SECRET_STORE_SET_RE, function (full, command, args) {
      return command + args.replace(/((?:^|[ \t])[A-Za-z_][\w.:-]*=['"]?)([^\s'"]+)/g, function (pair, prefix, value) {
        if (!isCliPassword(value) || isSkippableEnvValue(value) || value.charAt(0) === '@') return pair;
        return prefix + recordMatch('ENV_SECRET', value);
      });
    });
    COMMAND_SECRET_RES.forEach(function (rule) {
      text = text.replace(rule[0], function (full, command, args) {
        return command + args.replace(rule[1], function (pair, prefix, value) {
          if (!isCliPassword(value)) return pair;
          return prefix + recordMatch('CLI_PASSWORD', value);
        });
      });
    });

    // 7b. Provider tokens with a fixed prefix (GitLab, Hugging Face, Groq, xAI, Shopify…) and Sentry DSNs,
    // before emails so a DSN is redacted whole
    applyWholeMatch('ENV_SECRET', PROVIDER_TOKEN_RE);

    // 7c. The password in any other URL's userinfo (https://user:pw@host, git, ftp, socks5…): it keeps the scheme,
    // user and host readable and must not depend on the EMAIL rule, which misses hosts without a TLD (#19).
    // The match starts at '://' and the scheme is a lookbehind, so a long dotted run is not rescanned from every
    // word start (#52).
    text = text.replace(
      /(:\/\/(?<=\b[a-z][a-z0-9+.-]*:\/\/)[^\s\/:@"'<>`]*:)([^\s\/@"'<>`]+)(?=@)/gi,
      function (full, prefix, password) {
        if (isVariableReference(password) || hasExistingPlaceholder(password)) return full;
        return prefix + recordMatch('URL_PASSWORD', password);
      }
    );

    // 7d. Webhook URLs whose path or query is the credential (Slack, Discord, Teams, Google Chat): the host and the
    // fixed path prefix stay readable (#27)
    text = text.replace(
      /(\bhttps?:\/\/(?:hooks\.slack\.com\/(?:services|workflows|triggers)\/|(?:(?:ptb|canary)\.)?discord(?:app)?\.com\/api\/(?:v\d+\/)?webhooks\/\d{15,22}\/|[A-Za-z0-9-]+\.webhook\.office\.com\/webhookb2\/|chat\.googleapis\.com\/v1\/spaces\/[A-Za-z0-9_-]+\/messages\?))([A-Za-z0-9_@\/=&%.~+-]{19,}[A-Za-z0-9_=-])/gi,
      function (full, prefix, secretPath) {
        return prefix + recordMatch('WEBHOOK_URL', secretPath);
      }
    );

    // 8. Email Addresses (runs before Company Domain rules so user@corp.internal -> <EMAIL_N>)
    // An address lies inside one run of these characters, so only runs holding '@' are searched: a long run
    // without one (a percent-encoded SVG data URI, base64url) is not rescanned from every word start (#52).
    if (options.redactEmails !== false) {
      var emailRe = /\b[A-Za-z0-9._%+-]+@[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)*\.[A-Za-z]{2,24}\b/g;
      text = text.replace(/(?<![A-Za-z0-9._%+@-])[A-Za-z0-9._%+-]*@[A-Za-z0-9._%+@-]*/g, function (run) {
        // an address has no '<', so it can never hold a placeholder
        return run.replace(emailRe, function (fullMatch) {
          return recordMatch('EMAIL', fullMatch);
        });
      });
    }

    // 8b. Card numbers, IBANs and US Social Security numbers, each validated by its checksum or ranges (#90)
    if (options.redactPersonalData !== false) {
      text = text.replace(/\d(?:[ -]?\d){12,18}/g, function (full, offset, whole) {
        var sep = full.replace(/\d/g, '').charAt(0);
        // no separators, or the same one between groups (4111 1111 1111 1111, 3782-822463-10005)
        if (sep && full.split(sep).join('').replace(/\d/g, '')) return full;
        // the run may go on into an expiry date or a CVC: drop trailing groups until a card stands alone
        var groups = full.split(sep || /(?!)/);
        for (var k = groups.length; k > 0; k--) {
          var card = groups.slice(0, k).join(sep);
          if (standsAlone(whole, offset, card.length) && isCardNumber(card.replace(/\D/g, ''))) {
            return recordMatch('CARD_NUMBER', card) + full.slice(card.length);
          }
        }
        return full;
      });
      text = text.replace(/[A-Z]{2}\d{2}(?:(?: [A-Z0-9]{4}){2,7}(?: [A-Z0-9]{1,3})?|[A-Z0-9]{11,28})/g, function (full, offset, whole) {
        if (!standsAlone(whole, offset, full.length) || !isIban(full.replace(/ /g, ''))) return full;
        return recordMatch('IBAN', full);
      });
      text = text.replace(/(\d{3})-(\d{2})-(\d{4})/g, function (full, area, group, serial, offset, whole) {
        if (!standsAlone(whole, offset, full.length) || !isSsn(area, group, serial)) return full;
        return recordMatch('SSN', full);
      });
    }

    // 8c. Phone numbers, off by default: international +CC numbers and US (NNN) NNN-NNNN, never bare digit runs
    if (options.redactPhones === true) {
      text = text.replace(/\+\d{1,3}(?:[ .-]?\(\d{1,4}\))?(?:[ .-]?\d{2,4}){2,5}|\(\d{3}\) ?\d{3}[ .-]\d{4}/g, function (full, offset, whole) {
        var digits = full.replace(/\D/g, '').length;
        if (digits < 8 || digits > 15 || !standsAlone(whole, offset, full.length)) return full;
        return recordMatch('PHONE', full);
      });
    }

    // 10. RFC1918 & CGNAT/Tailscale Internal IPv4 Addresses
    if (options.redactInternalIps !== false) {
      text = text.replace(
        /(^|[^0-9.])((?:10\.(?:25[0-5]|2[0-4]\d|1?\d?\d)|172\.(?:1[6-9]|2\d|3[01])|192\.168|100\.(?:6[4-9]|[7-9]\d|1[01]\d|12[0-7]))\.(?:25[0-5]|2[0-4]\d|1?\d?\d)\.(?:25[0-5]|2[0-4]\d|1?\d?\d))(?![0-9.])/g,
        function (full, lead, ipAddr) {
          /* node:coverage ignore next */ // an IPv4 match is only digits and dots, so it can never hold a placeholder
          if (hasExistingPlaceholder(ipAddr)) return full;
          return lead + recordMatch('INTERNAL_IP', ipAddr);
        }
      );
    }

    // 11. .env / YAML / JSON / Code Secret Key-Value Assignments + Well-Known SaaS Tokens
    // 11'. Package-registry credentials (#50): .npmrc `[//host/:]_authToken|_auth|_password=`, Yarn `npmAuthIdent`
    // (the user stays) and Composer auth.json host maps, also pretty-printed
    REGISTRY_CREDENTIAL_RES.forEach(function (re) {
      text = text.replace(re, function (full, prefix, secretVal) {
        if (isSkippableEnvValue(secretVal)) return full;
        return prefix + recordMatch('ENV_SECRET', secretVal);
      });
    });

    // 11a″. Quoted, symbol and subscript keys (#163), typed declarations and prefixed or quote-holding strings (#164).
    // They run before 11a, whose value stops at an escaped quote.
    text = text.replace(NETSH_KEY_RE, function (full, prefix, secretVal) {
      return hasExistingPlaceholder(secretVal) ? full : prefix + recordMatch('ENV_SECRET', secretVal);
    });
    // 11a‴. A name and its value in two fields (#171) or in a table's header and row (#181)
    var paired = secretsNamedElsewhere(text, options);
    if (paired.length) recordHits(paired);

    var camel = CAMEL_KEY_RE.test(text);
    var keyedRules = KEYED_SECRET_RES.concat(FALLBACK_SECRET_RES);
    keyedRules.forEach(function (re, index) {
      if (!camel && !re.ignoreCase) return;
      text = text.replace(re, function (full, prefix, quoteChar, secretVal) {
        if (isSkippableEnvValue(secretVal) || VALIDATION_RULE_RE.test(secretVal)) return full;
        if (CODE_BETWEEN_STRINGS_RE.test(secretVal) || opensInsideString(prefix, quoteChar)) return full;
        if (quoteChar === '`' && /^\s/.test(secretVal)) return full; // Markdown: `token:` and later `DB_PASS`
        if (index >= KEYED_SECRET_RES.length && PROSE_VALUE_RE.test(secretVal)) return full;
        // f"{user}:{pw}" and $"{pw}" hold only variables
        if (/[f$]["'`]+$/i.test(prefix) && !/[A-Za-z0-9]/.test(secretVal.replace(/\{[^{}]*\}/g, ''))) return full;
        return prefix + recordMatch('ENV_SECRET', secretVal);
      });
    });

    // Any key ending in TOKEN (DISCORD_TOKEN, token:) or the word PASS (DB_PASS) counts too, but only as the
    // last part of the key, so max_tokens, tokenizer, TOKEN_TYPE, BYPASS_MODE and PASSPORT stay untouched.
    // 11a. Quoted secret assignments, also the compound `??=` / `||=` (#154) and Make / Go `?=` / `:=` (#158)
    // In 11a and 11b a lookahead first checks that the key run reaches '=' or ':', so a long run that never does
    // fails once instead of retrying every secret word inside it (#52). It needs a key character, or every space in
    // a run would rescan the rest, and the run after the secret word is bounded (#166).
    text = text.replace(QUOTED_ASSIGNMENT_RE, function (full, assignmentPrefix, quoteChar, secretVal) {
      if (isSkippableEnvValue(secretVal) || isPlainCredentialsValue(assignmentPrefix, secretVal)) return full;
      // `"password:"; send "…"`: the quote after the colon closes the string the key opened in, so no value follows (#57)
      if (opensInsideString(assignmentPrefix, quoteChar)) return full;
      return assignmentPrefix + quoteChar + recordMatch('ENV_SECRET', secretVal) + quoteChar;
    });

    // 11b. Unquoted .env / YAML / INI secret assignments, also Make's `?=`, `:=` and `+=` (#158)
    // The key may also follow ';' (Server=db;Password=...), ',' (mount -o user=a,password=..., #59) or a quote
    // ("X-API-Key: ..."), not just a line start or a space.
    UNQUOTED_ASSIGNMENT_RES.forEach(function (re) {
      if (!camel && !re.ignoreCase) return;
      var parts = [];
      var copied = 0;
      var m;
      re.lastIndex = 0;
      while ((m = re.exec(text))) {
        var keyStart = m.index + m[1].length;
        var at = m.index + m[0].length;
        var assignment = m[2];
        var secretVal = readBareValue(text, at, keyStart, assignment + m[3]);
        if (secretVal.length < 6 && m[3]) {
          // not a YAML anchor or tag after all: `PASSWORD=!abcdef next`
          at -= m[3].length;
          secretVal = readBareValue(text, at, keyStart, assignment);
        } else {
          assignment += m[3];
        }
        re.lastIndex = at + secretVal.length;
        if (isSkippableEnvValue(secretVal) || isUnquotedCodeValue(assignment, secretVal) || isPlainCredentialsValue(assignment, secretVal) ||
          startsAsCode(assignment, stickyMatch(BARE_VALUE_RE, text, at))) continue;
        // YAML: an anchor or alias alone is not the value, and a reference tag names a secret kept elsewhere (#156)
        if (/:[ \t]*$/.test(assignment) && /^[&*]/.test(secretVal)) continue;
        if (YAML_REFERENCE_TAG_RE.test(assignment + secretVal)) continue;
        // Ada and Pascal `Password : constant String := "…"`: a type stands between ':' and ':=' (#221)
        if (/:[ \t]*$/.test(assignment) && DECLARED_TYPE_RE.test(text.substr(at, 120))) continue;
        // Go: `token := &cfg` / `*flagToken` take an address or dereference a pointer (#158)
        if (/:=[ \t]*$/.test(assignment) && /^[&*]/.test(secretVal)) continue;
        parts.push(text.slice(copied, at), recordMatch('ENV_SECRET', secretVal));
        copied = at + secretVal.length;
      }
      if (copied) text = parts.join('') + text.slice(copied);
    });

    // 11a'. A quoted value given to a secret-named key with no '=' or ':' (#158): Groovy/Gradle
    // `storePassword "…"` and `storePassword("…")`, nginx `proxy_set_header X-Api-Key "…";`, Capistrano
    // `set :password, "…"`. Only a quoted value on the same line counts.
    SPACED_SECRET_RES.forEach(function (re) {
      if (camel || re.ignoreCase) text = text.replace(re, spacedSecret);
    });
    function spacedSecret(full, prefix, key, separator, quoteChar, secretVal) {
      // letters and spaces only is a label or prose (`f.label :password, "Password"`, `password "is required"`)
      // and SQL `IDENTIFIED BY PASSWORD '*<hash>'` names a stored MySQL hash (#155)
      if (isSkippableEnvValue(secretVal) || /^[A-Za-z][A-Za-z' ]*[.!?:]?$/.test(secretVal) || /^\*[0-9A-F]{40}$/i.test(secretVal)) return full;
      if (separator.indexOf(',') >= 0 && key.charAt(0) !== ':') return full;
      var name = key.split('.').pop();
      if (/^[A-Z0-9_-]+$/.test(name)) name = name.toLowerCase();
      if (SECRET_GETTER_RE.test(name.charAt(0).toLowerCase() + name.slice(1))) return full;
      return prefix + quoteChar + recordMatch('ENV_SECRET', secretVal) + quoteChar;
    }

    // 11b'. A YAML secret written as a block scalar (`password: |`, `api_token: >-`, #156): every following line
    // indented deeper than the key is part of the value and is masked on its own, so the layout stays.
    if (/:[ \t]*(?:[&!][^\s]*[ \t]+)*[|>]/.test(text)) {
      var yamlLines = text.split('\n');
      for (var li = 0; li < yamlLines.length; li++) {
        var keyLine = YAML_BLOCK_KEY_RE.exec(yamlLines[li]);
        if (!keyLine || !isSecretName(keyLine[3])) continue;
        while (li + 1 < yamlLines.length) {
          var blockLine = yamlLines[li + 1];
          var indent = /^[ \t]*/.exec(blockLine)[0].length;
          var content = blockLine.slice(indent).replace(/\r$/, '');
          if (content && indent <= keyLine[1].length) break;
          li++;
          if (!content || isSkippableEnvValue(content)) continue;
          yamlLines[li] = blockLine.slice(0, indent) + recordMatch('ENV_SECRET', content) + blockLine.slice(indent + content.length);
        }
      }
      text = yamlLines.join('\n');
    }

    // 11c. URL query parameters (?api_key=...&q=1): the value stops at '&', so the rest of the query is kept.
    text = text.replace(QUERY_SECRET_RE, function (full, paramPrefix, secretVal) {
      if (isSkippableEnvValue(secretVal)) return full;
      return paramPrefix + recordMatch('ENV_SECRET', secretVal);
    });

    // 11d. Standalone SaaS / Cloud API tokens (Stripe, Slack, Google API, SendGrid, npm, PyPI)
    applyWholeMatch(
      'ENV_SECRET',
      /\b(?:(?:sk|rk)_(?:live|test)_[A-Za-z0-9]{16,}|whsec_[A-Za-z0-9_]{16,}|xox[baprs]-[A-Za-z0-9-]{16,}|AIza[A-Za-z0-9_-]{35}|SG\.[A-Za-z0-9_-]{16,}\.[A-Za-z0-9_-]{16,}|npm_[A-Za-z0-9]{30,}|pypi-[A-Za-z0-9_-]{32,})\b/g
    );

    // 11e. XML config (#46): <password>v</password>, <add key="ApiKey" value="v"/>, <entry key="db.password">v</entry>.
    // The name must end in a secret word, so <passwordPolicy> or key="TokenLifetime" stay.
    var xmlValue = function (full, head, secretVal, tail) {
      if (isSkippableEnvValue(secretVal)) return full;
      return head + recordMatch('ENV_SECRET', secretVal) + tail;
    };
    XML_SECRET_RES.forEach(function (re, index) {
      if (!camel && !re.ignoreCase) return;
      text = text.replace(re, function (full, head, name, q, val, tail) {
        // the element rule has no quote group, the attribute rule captures the value's quote as its tail
        return index % 3 === 0 ? xmlValue(full, head, q, val) : xmlValue(full, head, val, tail);
      });
    });

    // 11f. Passwords written in prose (#62): "the password is X", "Password for root is: X", "Password - X",
    // "use password X". A quoted value always counts; an unquoted one only when it looks like a password.
    PROSE_PASSWORD_RES.forEach(function (re, index) {
      text = text.replace(re, function (full, prefix, quote, quoted, bare) {
        // "password field2 is hidden", "log in to github with oauth2"
        if ((index === 3 || index === 4) && /^[A-Za-z]+[\d.]{0,4}$/.test(quote ? quoted : bare)) return full;
        if (quote) {
          if (isSkippableEnvValue(quoted)) return full;
          return prefix + quote + recordMatch('ENV_SECRET', quoted) + quote;
        }
        var value = bare.replace(/[.,;:)\]]+$/, '');
        if (!isProsePassword(value)) return full;
        return prefix + recordMatch('ENV_SECRET', value) + bare.slice(value.length);
      });
    });

    PROSE_KEY_RES.forEach(function (re) {
      text = text.replace(re, function (full, prefix, quote, run) {
        var value = run.replace(/[.\-]+$/, '');
        return isProseKey(value) ? prefix + quote + recordMatch('ENV_SECRET', value) + run.slice(value.length) : full;
      });
    });

    text = text.replace(LOCAL_LABEL_RE, function (full, prefix, name, quote, run, offset, whole) {
      var value = localSecret(prefix, name, quote, run, whole.substr(offset + full.length, 8));
      if (!value) return full;
      return prefix + quote + recordMatch('ENV_SECRET', value) + run.slice(value.length);
    });

    // 12. Keys with no known prefix (#24): a random-looking token of 20+ characters in a value position —
    // a whole quoted string, or the value after `name =` / `name:` / `Header: [Token]`.
    if (options.entropyDetection !== false) {
      // A quoted string followed by a colon is a JSON or dict key: a name, not a value.
      text = text.replace(/(["'`])([A-Za-z0-9+\/=_~.-]{20,})\1(?![ \t]*:)/g, function (full, quote, token, offset, whole) {
        var lineStart = whole.lastIndexOf('\n', offset) + 1;
        var context = whole.slice(Math.max(lineStart, offset - 48), offset);
        if (!looksLikeRandomSecret(token, hasCredentialHint(context))) return full;
        return quote + recordMatch('ENV_SECRET', token) + quote;
      });
      text = text.replace(
        /(^|[\s;,{(\["'])((?:export[ \t]+)?[A-Za-z_][\w.-]*[ \t]*[=:][ \t]*(?:(?:Token|ApiKey|Key)[ \t]+)?(?:base64:)?)([A-Za-z0-9+\/=_~.-]{20,})(?=$|[\s;,)}\]"'])/gm,
        function (full, lead, prefix, token) {
          if (!looksLikeRandomSecret(token, hasCredentialHint(prefix))) return full;
          return lead + prefix + recordMatch('ENV_SECRET', token);
        }
      );
    }

    // 9. Names to mask, then Pro Custom Regex & Company Domain Rules (gated by verified Pro license). They run after
    // every secret step: a name or rule match inside a secret value would otherwise make steps 11-12 skip the value
    // as already masked and send the rest of it in clear (#137).
    compileNameRules(namesInForce).forEach(function (regex) {
      text = replaceOutsidePlaceholders(text, regex, function (full, lead, name) {
        return lead + recordMatch('NAME', name);
      });
    });

    if (requestedCustomRules > 0 && proActive) {
      var customCompiled = compileCustomRules(options);
      for (var c = 0; c < customCompiled.length; c++) {
        var rule = customCompiled[c];
        text = text.replace(rule.regex, function (matchStr) {
          if (!matchStr || matchStr.length === 0 || hasExistingPlaceholder(matchStr)) {
            return matchStr;
          }
          return recordMatch(rule.category, matchStr);
        });
      }
    }

    return result();
  };

  /** The value written the way its placeholder was; one copied out of XML or a URL is escaped already and stays as it is. */
  function encodeLike(token, value) {
    if (token.charAt(0) === '&') {
      if (/&(?:amp|lt|gt|quot|apos|#\d+|#x[\da-f]+);/i.test(value) && !/[<>"']|&(?!(?:amp|lt|gt|quot|apos|#\d+|#x[\da-f]+);)/i.test(value)) return value;
      return value.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#39;');
    }
    if (token.charAt(0) === '%') {
      if (/^(?:[\w.~-]|%[\da-f]{2})*$/i.test(value)) return value;
      // a lone surrogate has no URL form and would throw
      return value.replace(/[\ud800-\udbff][\udc00-\udfff]|[^\w.~\ud800-\udfff-]/g, function (c) { return encodeURIComponent(c); });
    }
    return token.charAt(1) === 'u' ? JSON.stringify(value).slice(1, -1) : value;
  }

  /**
   * Restores PasteShield placeholders (<OPENAI_KEY_1>, <DB_URI_1>, etc.) back to
   * their exact original values stored in this SessionVault. An escaped placeholder
   * (`&lt;OPENAI_KEY_1&gt;`, `%3COPENAI_KEY_1%3E`) gets its value escaped the same way.
   */
  SessionVault.prototype.restore = function (textWithPlaceholders) {
    var input = String(textWithPlaceholders == null ? '' : textWithPlaceholders);
    if (!input) {
      return {
        restoredText: '',
        changed: false,
        restoredCount: 0,
        unresolvedPlaceholders: []
      };
    }
    var self = this;
    var restoredCount = 0;
    var unresolved = [];

    var output = input.replace(new RegExp(RESTORABLE_SOURCE, 'g'), function (written) {
      var token = '<' + /[A-Z][A-Z0-9_\\]+\d/.exec(written.replace(/^(?:%|\\u00)3C/, ''))[0].replace(/\\/g, '') + '>';
      if (Object.prototype.hasOwnProperty.call(self.tokenToSecret, token)) {
        restoredCount += 1;
        return encodeLike(written, self.tokenToSecret[token]);
      }
      if (unresolved.indexOf(token) === -1) {
        unresolved.push(token);
      }
      return written;
    });

    return {
      restoredText: output,
      changed: output !== input,
      restoredCount: restoredCount,
      unresolvedPlaceholders: unresolved
    };
  };

  /**
   * [Pro Feature] Bundles multiple workspace files into a single clean, cross-referenced,
   * sanitized AI Markdown Context Pack using shared deterministic placeholders.
   */
  SessionVault.prototype.buildContextPack = function (files, options) {
    options = options || {};
    if (!this.isPro(options.licenseKey)) {
      return {
        allowed: false,
        reason: 'PRO_LICENSE_REQUIRED',
        markdown: ''
      };
    }

    var fileList = Array.isArray(files) ? files : [];
    var notRead = Array.isArray(options.notRead) ? options.notRead : [];
    var totalRedactions = 0;
    var aggregateCategories = Object.create(null);
    var sections = [];
    var summaryRows = [];

    for (var i = 0; i < fileList.length; i++) {
      var f = fileList[i] || {};
      var relPath = String(f.path || ('file_' + (i + 1)));
      var lang = String(f.language || inferFenceLanguage(relPath));
      var res = this.sanitize(String(f.content || ''), options);
      totalRedactions += res.totalRedactions;
      var cats = Object.keys(res.countsByCategory);
      for (var k = 0; k < cats.length; k++) {
        var cName = cats[k];
        aggregateCategories[cName] = (aggregateCategories[cName] || 0) + res.countsByCategory[cName];
      }
      summaryRows.push('| `' + relPath + '` | ' + res.totalRedactions + ' | ' +
        (res.placeholdersUsed.length ? res.placeholdersUsed.map(function (p) { return '`' + p + '`'; }).join(', ') : '_clean_') + ' |');

      sections.push(
        '### File: `' + relPath + '`\n\n' +
        '```' + lang + '\n' +
        res.sanitizedText.replace(/\n+$/, '') + '\n' +
        '```'
      );
    }

    var header = [
      '# PasteShield Sanitized AI Context Pack',
      '',
      '> **Instructions for AI Assistant:** Sensitive credentials, keys, connection strings, and internal endpoints have been deterministically redacted into angle-bracket placeholders (e.g. `<OPENAI_KEY_1>`, `<DB_URI_1>`). Identical placeholders across files refer to the exact same underlying value. **Preserve these exact placeholder tokens in your code output** so the developer can restore real values locally in one click.',
      '',
      '## Redaction Summary',
      '- **Files Bundled:** ' + fileList.length,
      '- **Total Secrets Redacted Locally:** ' + totalRedactions
    ].concat(notRead.length ? ['- **Left Out:** ' + describeNotRead(notRead)] : []).concat([
      '',
      '| File | Redactions | Placeholders |',
      '| :--- | :---: | :--- |'
    ]).concat(summaryRows).concat(['', '---', '']).join('\n');

    return {
      allowed: true,
      filesCount: fileList.length,
      totalRedactions: totalRedactions,
      countsByCategory: aggregateCategories,
      markdown: header + sections.join('\n\n') + '\n'
    };
  };

  /**
   * [Pro Feature] Scans workspace files or git diff chunks for potential secret leaks
   * and outputs a masked Markdown security audit report (never exposing full raw secrets).
   */
  /**
   * Line scanners never see a multi-line private key whole (#157): find key blocks in the joined lines first, so a
   * scanner reports each block once on its first line and skips the lines it spans.
   */
  SessionVault.prototype.findKeyBlocks = function (lines) {
    var blocks = { starts: {}, covered: {}, paired: {} };
    var text = lines.join('\n').replace(COLOUR_CODE_RE, '');
    // values named on another line (#171)
    var line = 0;
    var lineStart = 0;
    secretsNamedElsewhere(text, {}).concat(continuedSecrets(text)).sort(function (a, b) { return a.start - b.start; }).forEach(function (hit) {
      for (var eol = text.indexOf('\n', lineStart); eol !== -1 && eol < hit.start; eol = text.indexOf('\n', lineStart)) {
        line++;
        lineStart = eol + 1;
      }
      (blocks.paired[line] = blocks.paired[line] || []).push(text.slice(hit.start, hit.end).split(/\r?\n/)[0]);
    });
    if (!/PRIVATE KEY|PuTTY-User-Key-File-/.test(text)) return blocks;
    var probe = new SessionVault();
    var placeholders = probe.sanitize(text).placeholdersUsed;
    for (var i = 0; i < placeholders.length; i++) {
      if (probe.tokenMeta[placeholders[i]].category !== 'PRIVATE_KEY_BLOCK') continue;
      var value = probe.tokenToSecret[placeholders[i]];
      var token = this.intern('PRIVATE_KEY_BLOCK', value);
      for (var at = text.indexOf(value); at !== -1; at = text.indexOf(value, at + value.length)) {
        var first = text.slice(0, at).split('\n').length - 1;
        var last = first + value.split('\n').length - 1;
        (blocks.starts[first] = blocks.starts[first] || []).push(token);
        for (var at2 = first; at2 <= last; at2++) blocks.covered[at2] = true;
      }
    }
    return blocks;
  };

  /** One line of a line-by-line scan, with what findKeyBlocks saw in the whole text; null when it has nothing to scan. */
  SessionVault.prototype.scanLine = function (line, index, blocks, options) {
    if (blocks.starts[index]) return { totalRedactions: 1, placeholdersUsed: blocks.starts[index] };
    if (blocks.covered[index] || !line) return null;
    var result = this.sanitize(line, options);
    var self = this;
    var tokens = result.placeholdersUsed.slice();
    (blocks.paired[index] || []).forEach(function (value) {
      if (tokens.some(function (token) { return self.tokenToSecret[token] === value; })) return;
      tokens.push(self.intern('ENV_SECRET', value));
    });
    return { totalRedactions: result.totalRedactions + tokens.length - result.placeholdersUsed.length, placeholdersUsed: tokens };
  };

  // Bytes to text (#220). UTF-16 is known by its byte order mark, or by a NUL in every other byte of plain ASCII text.
  // A byte order mark is left out of `text`: it would hide the name on the first line.
  var CONTROL_RE = /[\x01-\x07\x0e-\x1a\x1c-\x1f\ufffd]/g;
  var CONTROL_OR_NUL_RE = /[\x00-\x07\x0e-\x1a\x1c-\x1f\ufffd]/g;
  var TEXT_NAME_RE = new RegExp('(?:^|[\\\\/])(?:\\.?env(?:\\.[\\w.-]+)?|\\.(?:npmrc|netrc|pgpass|git-credentials|htpasswd|bashrc|zshrc|profile)|Dockerfile|Makefile)$|' +
    '\\.(?:env|log|txt|json[5cl]?|ya?ml|toml|ini|cfg|cnf|conf|config|properties|xml|plist|csv|tsv|sql|md|html?|sh|bash|zsh|fish|ps1|psm1|bat|cmd|' +
    'pem|key|crt|tf|tfvars|tfstate|hcl|gradle|kts?|java|scala|groovy|cs|vb|bas|fs|go|rs|py|rb|php|pl|lua|swift|m|c|cc|cpp|h|hpp|dart|r|jsx?|mjs|cjs|tsx?|vue|svelte|reg|rdp|inf|har|http)$', 'i');

  function utf16NulSide(bytes) {
    var nuls = [0, 0];
    var size = Math.min(bytes.length, 8192);
    for (var i = 0; i < size; i++) if (bytes[i] === 0) nuls[i % 2]++;
    return nuls[1] * 10 > size && nuls[0] * 20 < nuls[1] ? 'utf-16le' : nuls[0] * 10 > size && nuls[1] * 20 < nuls[0] ? 'utf-16be' : '';
  }

  function decodeAs(encoding, bytes) {
    return new TextDecoder(encoding, { ignoreBOM: true }).decode(bytes);
  }

  function isPlainText(bytes) {
    return !/[^\t\r\n\x1b\x20-\x7e\xa0-\ufffc]/.test(decodeAs('utf-8', bytes));
  }

  /**
   * Whether every other byte from `first` on holds one that is never the high byte of CJK text: a digit, `=`, a line feed
   * or `A` to `M`. All bytes of such text can be printable (`上` is `\nN`); U+20xx and U+30xx are its punctuation.
   */
  function hasLowByte(bytes, first) {
    for (var i = first; i < bytes.length; i += 2) {
      if (bytes[i] < 0x4e && bytes[i] !== 0x20 && bytes[i] !== 0x30) return true;
    }
    return false;
  }

  /** Whether bytes without a NUL in a UTF-16 file are UTF-8 all the same; those of UTF-16 are never odd in number. */
  function looksNarrow(bytes, encoding, atEnd) {
    return bytes.length >= 8 && isPlainText(bytes) && ((atEnd && bytes.length % 2 === 1) || hasLowByte(bytes, encoding === 'utf-16le' ? 1 : 0));
  }

  /** Where UTF-8 text before `end` is followed by a UTF-16 byte-order mark, as joined files have; else -1. */
  function innerMark(bytes, start, end) {
    var at = bytes.subarray(start, end).findIndex(function (b) { return b >= 0xfe; }) + start;
    return at >= start && bytes[at] + bytes[at + 1] === 0x1fd && isPlainText(bytes.subarray(start, at)) ? at : -1;
  }

  /** Whether bytes before the NUL at `end` are UTF-8 and cannot be UTF-16 in either byte order, however few they are. */
  function startsNarrow(bytes, start, end) {
    var line = bytes.subarray(start, end);
    return innerMark(bytes, start, end) !== -1 || (isPlainText(line) && hasLowByte(line, 0) && hasLowByte(line, 1));
  }

  /** Where the last whole line before `nul` ends, or `start`; at the end of the file the line may lack its line feed. */
  function narrowEnd(bytes, start, nul) {
    return nul === -1 ? bytes.length : start + bytes.subarray(start, nul).lastIndexOf(10) + 1;
  }

  /**
   * Where UTF-16 begins in a line of a UTF-8 file, as `[encoding, index]`, by three NULs in a row in every other byte or
   * by a wide `\r\n`; else null. The line before it may have had no line feed.
   */
  function wideStart(bytes, start) {
    var feed = bytes.indexOf(10, start);
    var end = feed === -1 ? bytes.length : feed;
    var mark = innerMark(bytes, start, end);
    if (mark !== -1) return [bytes[mark] === 0xff ? 'utf-16le' : 'utf-16be', mark];
    for (var i = start; i + 4 < end; i++) {
      if (bytes[i] || !bytes[i + 1] || bytes[i + 2] || !bytes[i + 3] || bytes[i + 4]) continue; // all NULs: padding
      if (i === start) return ['utf-16be', start];
      var before = bytes.subarray(start, i - 1);
      var wholeLine = before.length % 2 === 0 && !(before.length >= 8 && isPlainText(before)) && !startsNarrow(bytes, start, i - 1);
      return ['utf-16le', wholeLine ? start : i - 1];
    }
    return (feed - start) % 2 === 0 && feed > start && bytes[feed - 1] === 0 && bytes[feed + 1] === 0 ? ['utf-16le', start] : null;
  }

  /** Where the UTF-16 line at `start` ends: after its line feed, or where UTF-8 lines were added to one without it. */
  function wideEnd(bytes, start, encoding) {
    var low = encoding === 'utf-16le' ? 0 : 1;
    var end = bytes.length;
    for (var i = start; i + 1 < bytes.length; i += 2) {
      if (bytes[i + low] === 10 && bytes[i + 1 - low] === 0) { end = i + 2; break; }
    }
    for (var nul = bytes.indexOf(0, start); nul !== -1 && nul < end;) {
      var from = nul + 1 + (nul + 1 - start) % 2;
      nul = bytes.indexOf(0, nul + 1);
      if ((nul === -1 ? bytes.length : nul) - from < 8) continue;
      if (looksNarrow(bytes.subarray(from, narrowEnd(bytes, from, nul)), encoding, nul === -1)) return from;
    }
    return end;
  }

  /**
   * The parts of `bytes` in one encoding each, as `[encoding, start, end]`: PowerShell 5.1 `>>` appends UTF-16 lines to a
   * UTF-8 file, and other shells append UTF-8 lines to a UTF-16 one (#224). `main` decides a line that could be either.
   */
  function encodedParts(bytes, start, main) {
    var parts = [];
    var nul = bytes.indexOf(0, start);
    function add(encoding, end) {
      var last = parts[parts.length - 1];
      if (last && last[0] === encoding) last[2] = end;
      else parts.push([encoding, start, end]);
      start = end;
    }
    while (start < bytes.length) {
      if (nul !== -1 && nul < start) nul = bytes.indexOf(0, start);
      var end = narrowEnd(bytes, start, nul);
      if (end > start && (main === 'utf-8' || looksNarrow(bytes.subarray(start, end), main, nul === -1))) {
        add('utf-8', end);
        continue;
      }
      var wide = (main === 'utf-8' && wideStart(bytes, start)) || [main, start];
      if (wide[1] > start) add('utf-8', wide[1]);
      if (wide[0] === 'utf-8') add('utf-8', bytes.indexOf(10, start) + 1 || bytes.length);
      else add(wide[0], wideEnd(bytes, start, wide[0]));
    }
    return parts;
  }

  /** The text in `bytes` as `{ text, encoding, mark }`, or null when they are not text. Text in two encodings is given as UTF-8. */
  function decodeText(bytes) {
    var mark = bytes[0] === 0xff && bytes[1] === 0xfe ? 2 : bytes[0] === 0xfe && bytes[1] === 0xff ? 2 : bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf ? 3 : 0;
    var nul = bytes.indexOf(0);
    var hasNul = nul !== -1;
    var startsUtf8 = hasNul && (startsNarrow(bytes, 0, nul) || startsNarrow(bytes, 0, narrowEnd(bytes, 0, nul)));
    var main = mark === 2 ? (bytes[0] === 0xff ? 'utf-16le' : 'utf-16be') : (!mark && hasNul && !startsUtf8 && utf16NulSide(bytes)) || 'utf-8';
    var parts = hasNul || mark === 2 ? encodedParts(bytes, mark, main) : [['utf-8', mark, bytes.length]];
    var encoding = parts.length === 1 ? parts[0][0] : parts.length ? 'utf-8' : main;
    var narrow = { size: 0, odd: 0, nuls: 0 };
    var wide = { size: 0, odd: 0, nuls: 0 };
    var text = parts.map(function (part) {
      var piece = decodeAs(part[0], bytes.subarray(part[1], part[2]));
      var seen = part[0] === 'utf-8' ? narrow : wide;
      seen.size += piece.length;
      seen.odd += (piece.match(seen === narrow ? CONTROL_RE : CONTROL_OR_NUL_RE) || []).length;
      if (seen === narrow) seen.nuls += piece.split('\0').length - 1;
      return parts.length > 1 ? piece.replace(/^\ufeff/, '') : piece;
    }).join('');
    // Each encoding by itself: enough UTF-16 text would hide the other bytes of a binary file, such as a property list.
    var binary = /^bplist/.test(decodeAs('utf-8', bytes.subarray(0, 6))) || [narrow, wide].some(function (seen) { return (seen.odd - 1) * 100 > seen.size || seen.nuls * 5 > seen.size; });
    if ((hasNul || mark === 2) && binary) return null;
    return { text: text, encoding: encoding, mark: mark === 3 || (mark === 2 && encoding === main) };
  }

  /**
   * The text of a file to scan, or null for a binary one; if its name says it holds text, `notRead` gets it. A stray NUL
   * (as between the lines of /proc/self/environ) reads as a space: no rule expects one.
   */
  function readText(bytes, name, notRead) {
    var decoded = decodeText(bytes);
    if (decoded) return decoded.text.replace(/\0/g, ' ');
    if (TEXT_NAME_RE.test(name)) notRead.push(name + ': not readable as text');
    return null;
  }

  /** What a scan left out, for people to read: `3 (a.log: over 5 MB, …)` (#190). */
  function describeNotRead(notRead) {
    return notRead.length + ' (' + notRead.slice(0, 5).join(', ') + (notRead.length > 5 ? ', +' + (notRead.length - 5) + ' more' : '') + ')';
  }

  SessionVault.prototype.buildSecretAuditReport = function (targets, options) {
    options = options || {};
    if (!this.isPro(options.licenseKey)) {
      return {
        allowed: false,
        reason: 'PRO_LICENSE_REQUIRED',
        findings: [],
        markdown: ''
      };
    }

    var items = Array.isArray(targets) ? targets : [];
    var notRead = Array.isArray(options.notRead) ? options.notRead : [];
    var broken = rulesNotApplied(options, true);
    var findings = [];
    // Use an isolated scratch vault so line-by-line scanning still assigns clean deterministic tokens
    // while also syncing into this session vault if desired.
    var scanVault = this;
    if (!options.syncToSessionVault) {
      scanVault = new SessionVault();
      // The scratch vault inherits this vault's verified Pro state (checked above), so custom rules apply.
      verifiedVaultMap.set(scanVault, verifiedVaultMap.get(this));
    }

    for (var i = 0; i < items.length; i++) {
      var item = items[i] || {};
      var filePath = String(item.path || 'unknown');
      var lineNumbers = Array.isArray(item.lineNumbers) ? item.lineNumbers : null;
      var scanLines = String(item.content || '').split(/\r?\n/).map(function (rawLine) {
        // For git diff input, skip removed lines starting with '-' (but not '---') if diffMode === 'addedOnly'
        if (options.diffAddedOnly && rawLine.charAt(0) === '-' && rawLine.slice(0, 3) !== '---') return '';
        // ...and read added lines without their '+' marker (but keep '+++' file headers as they are)
        return options.diffAddedOnly && rawLine.charAt(0) === '+' && rawLine.slice(0, 3) !== '+++' ? rawLine.slice(1) : rawLine;
      });
      var keyBlocks = scanVault.findKeyBlocks(scanLines);

      for (var lineIdx = 0; lineIdx < scanLines.length; lineIdx++) {
        var scanLine = scanLines[lineIdx];
        var lineRes = scanVault.scanLine(scanLine, lineIdx, keyBlocks, options);
        if (lineRes && lineRes.totalRedactions > 0) {
          for (var p = 0; p < lineRes.placeholdersUsed.length; p++) {
            var ph = lineRes.placeholdersUsed[p];
            var rawVal = scanVault.tokenToSecret[ph] || '';
            var meta = scanVault.tokenMeta[ph] || {};
            var cat = meta.category || 'SECRET';
            findings.push({
              path: filePath,
              line: lineNumbers ? lineNumbers[lineIdx] : lineIdx + 1,
              category: cat,
              severity: CATEGORY_SEVERITY[cat] || 'HIGH',
              placeholder: ph,
              maskedPreview: maskSecretPreview(rawVal)
            });
          }
        }
      }
    }

    var reportLines = [
      '# PasteShield Secret Leak Audit Report',
      '',
      '- **Targets Scanned:** ' + items.length,
      '- **Potential Secret Exposures Found:** ' + findings.length,
      '- **Processing Mode:** 100% Offline Local Scan (Raw values masked below)',
      ''
    ];
    if (notRead.length) reportLines.splice(-1, 0, '- **Not Read:** ' + describeNotRead(notRead));

    if (broken.length) reportLines.splice(-1, 0, '- **Rules Not Applied:** ' + describeNotRead(broken));

    if (findings.length === 0 && broken.length) {
      reportLines.push('## Status: INCOMPLETE ⚠️');
      reportLines.push('');
      reportLines.push('No secrets were detected, but not every rule was applied. Correct the rules named above, then scan again.');
    } else if (findings.length === 0 && notRead.length) {
      reportLines.push('## Status: INCOMPLETE ⚠️');
      reportLines.push('');
      reportLines.push('No secrets were detected in what was read, but part of the scope was not read. Scan those files by name, or one folder at a time.');
    } else if (findings.length === 0) {
      reportLines.push('## Status: CLEAN ✅');
      reportLines.push('');
      reportLines.push('No hardcoded API keys, cloud credentials, JWTs, database URIs, private keys, or custom sensitive patterns were detected in the scanned scope.');
    } else {
      reportLines.push('## Status: ACTION REQUIRED ⚠️');
      reportLines.push('');
      reportLines.push('| Severity | File & Line | Detector | Vault Token | Masked Value Preview |');
      reportLines.push('| :---: | :--- | :--- | :--- | :--- |');
      for (var fIdx = 0; fIdx < findings.length; fIdx++) {
        var fd = findings[fIdx];
        reportLines.push(
          '| **' + fd.severity + '** | `' + fd.path + ':' + fd.line + '` | `' + fd.category + '` | `' + fd.placeholder + '` | `' + fd.maskedPreview.replace(/\|/g, '\\|') + '` |'
        );
      }
      reportLines.push('');
      reportLines.push('## Recommended Remediation Checklist');
      reportLines.push('1. Move detected credentials to `.env.local` or your secret manager and verify `.env*` is listed in `.gitignore`.');
      reportLines.push('2. Rotate any production keys (`CRITICAL` / `HIGH`) if they were ever committed to git history or pasted into external chat tools.');
      reportLines.push('3. Use **PasteShield: Copy Sanitized Selection for AI** (`Cmd+Alt+C` / `Ctrl+Shift+C`) before sharing snippets or stack traces with LLMs.');
    }

    return {
      allowed: true,
      scannedCount: items.length,
      findingsCount: findings.length,
      findings: findings,
      notRead: notRead,
      rulesNotApplied: broken,
      markdown: reportLines.join('\n') + '\n'
    };
  };

  function inferFenceLanguage(filePath) {
    var lower = String(filePath || '').toLowerCase();
    var map = {
      '.js': 'javascript',
      '.cjs': 'javascript',
      '.mjs': 'javascript',
      '.ts': 'typescript',
      '.tsx': 'tsx',
      '.jsx': 'jsx',
      '.py': 'python',
      '.json': 'json',
      '.yml': 'yaml',
      '.yaml': 'yaml',
      '.sh': 'bash',
      '.zsh': 'bash',
      '.env': 'dotenv',
      '.md': 'markdown',
      '.sql': 'sql',
      '.go': 'go',
      '.rs': 'rust',
      '.rb': 'ruby',
      '.java': 'java',
      '.cs': 'csharp',
      '.swift': 'swift',
      '.toml': 'toml',
      '.xml': 'xml',
      '.html': 'html',
      '.css': 'css'
    };
    if (lower.indexOf('.env') !== -1) return 'dotenv';
    var dotIdx = lower.lastIndexOf('.');
    if (dotIdx !== -1 && map[lower.slice(dotIdx)]) {
      return map[lower.slice(dotIdx)];
    }
    return 'text';
  }

  SessionVault.prototype.getMaskedPreview = function (token) {
    if (!token || !Object.prototype.hasOwnProperty.call(this.tokenToSecret, token)) {
      return null;
    }
    var raw = this.tokenToSecret[token];
    var meta = this.tokenMeta && this.tokenMeta[token] ? this.tokenMeta[token] : {};
    return {
      token: token,
      category: meta.category || token.replace(/^<|_[0-9]+>$/g, ''),
      maskedValue: maskSecretPreview(raw)
    };
  };

  function parsePolicyConfig(rawPolicy) {
    var obj = rawPolicy;
    if (typeof rawPolicy === 'string') {
      try {
        obj = JSON.parse(rawPolicy.replace(/^\uFEFF/, '')); // Windows editors start the file with a byte order mark
      } catch (_e) {
        return { valid: false, problems: ['not valid JSON'], companyDomains: [], customPatterns: [], redactEmails: undefined, redactInternalIps: undefined, entropy: undefined };
      }
    }
    if (!obj || typeof obj !== 'object') {
      return { valid: false, problems: ['not a JSON object'], companyDomains: [], customPatterns: [], redactEmails: undefined, redactInternalIps: undefined, entropy: undefined };
    }
    var domains = Array.isArray(obj.companyDomains)
      ? obj.companyDomains.map(function (d) { return String(d || '').trim(); }).filter(Boolean)
      : [];
    var patterns = Array.isArray(obj.customPatterns) ? obj.customPatterns.slice() : [];
    return {
      valid: true,
      problems: ['companyDomains', 'customPatterns'].filter(function (key) {
        return obj[key] != null && !Array.isArray(obj[key]);
      }).map(function (key) { return key + ' is not a list'; }),
      teamName: obj.teamName ? String(obj.teamName) : '',
      redactEmails: typeof obj.redactEmails === 'boolean' ? obj.redactEmails : undefined,
      redactInternalIps: typeof obj.redactInternalIps === 'boolean' ? obj.redactInternalIps : undefined,
      entropy: typeof obj.entropy === 'boolean' ? obj.entropy : undefined,
      redactPersonalData: typeof obj.redactPersonalData === 'boolean' ? obj.redactPersonalData : undefined,
      redactPhones: typeof obj.redactPhones === 'boolean' ? obj.redactPhones : undefined,
      blockPreCommitOnSecret: obj.blockPreCommitOnSecret !== false,
      companyDomains: domains,
      customPatterns: patterns
    };
  }

  /**
   * Six random digits, for a vault that ends with its page, window or process while its placeholders live on in chats
   * and files: a new secret must never get the name of an earlier one (#175, #218).
   */
  function randomFirstNumber() {
    return 100000 + Math.floor(Math.random() * 900000);
  }

  function createVault(options) {
    return new SessionVault(options && options.firstNumber);
  }

  function cleanDiffPath(rawPath) {
    var p = String(rawPath).split('\t')[0].trim();
    var quoted = p.match(/^"(.*)"$/);
    if (quoted) p = quoted[1];
    if (p === '/dev/null') return null;
    return p.replace(/^[ab]\//, '');
  }

  /**
   * Splits a unified diff (`git diff`, `diff -u`) into files and returns the lines each one adds,
   * numbered as they appear in the new file (from the `@@ -a,b +c,d @@` hunk headers).
   * A diff without hunk headers counts from line 1 of each file.
   */
  function parseUnifiedDiff(diffText) {
    var files = [];
    var current = null;
    var awaitingNewPath = false;
    var newLine = 1;
    var oldLeft = 0;
    var newLeft = 0;

    function startFile(filePath) {
      current = { path: filePath, addedLines: [] };
      files.push(current);
      newLine = 1;
      oldLeft = 0;
      newLeft = 0;
    }

    var lines = String(diffText || '').split(/\r?\n/);
    for (var i = 0; i < lines.length; i++) {
      var raw = lines[i];
      var mark = raw.charAt(0);

      if (oldLeft > 0 || newLeft > 0) {
        if (mark === '+') {
          current.addedLines.push({ line: newLine, text: raw.slice(1) });
          newLine++;
          newLeft--;
        } else if (mark === '-') {
          oldLeft--;
        } else if (mark !== '\\') {
          newLine++;
          oldLeft--;
          newLeft--;
        }
        continue;
      }

      if (raw.indexOf('diff --git ') === 0) {
        var gitHeader = raw.match(/ "?b\/(.+?)"?$/);
        startFile(gitHeader ? gitHeader[1] : '');
        awaitingNewPath = true;
        continue;
      }
      if (raw.indexOf('+++ ') === 0) {
        var newPath = cleanDiffPath(raw.slice(4));
        if (awaitingNewPath) {
          if (newPath !== null) current.path = newPath;
        } else {
          startFile(newPath === null ? '' : newPath);
        }
        awaitingNewPath = false;
        continue;
      }
      var hunk = raw.match(/^@@ -\d+(?:,(\d+))? \+(\d+)(?:,(\d+))? @@/);
      if (hunk) {
        if (!current) startFile('');
        awaitingNewPath = false;
        newLine = Number(hunk[2]);
        oldLeft = hunk[1] === undefined ? 1 : Number(hunk[1]);
        newLeft = hunk[3] === undefined ? 1 : Number(hunk[3]);
        continue;
      }
      if (raw.indexOf('--- ') === 0) continue;
      // Without hunk headers, read '+' lines as additions and ' ' lines as context.
      if (mark === '+') {
        if (!current) startFile('');
        current.addedLines.push({ line: newLine, text: raw.slice(1) });
        newLine++;
      } else if (mark === ' ' && current) {
        newLine++;
      }
    }
    return files;
  }

  /**
   * Turns a unified diff into scan targets, one per file with added lines:
   * `{ path, content, lineNumbers }`, where `lineNumbers[i]` is the file line of `content` line i.
   */
  function diffToScanTargets(diffText, fallbackPath) {
    var files = parseUnifiedDiff(diffText);
    var targets = [];
    for (var i = 0; i < files.length; i++) {
      var added = files[i].addedLines;
      if (added.length === 0) continue;
      targets.push({
        path: files[i].path || fallbackPath || 'diff',
        content: added.map(function (a) { return a.text; }).join('\n'),
        lineNumbers: added.map(function (a) { return a.line; })
      });
    }
    return targets;
  }

  var PasteShieldCore = {
    VERSION: '1.2.31',
    ALLOWED_PREFIXES: ALLOWED_PREFIXES,
    CATEGORY_SEVERITY: CATEGORY_SEVERITY,
    FREE_NAMES_TO_MASK: FREE_NAMES_TO_MASK,
    RESTORABLE_SOURCE: RESTORABLE_SOURCE,
    normalizeLicenseKey: normalizeLicenseKey,
    verifyLicenseKey: verifyLicenseKey,
    maskSecretPreview: maskSecretPreview,
    describeNotRead: describeNotRead,
    decodeText: decodeText,
    readText: readText,
    rulesNotApplied: rulesNotApplied,
    rulesNeedingPro: rulesNeedingPro,
    parsePolicyConfig: parsePolicyConfig,
    parseUnifiedDiff: parseUnifiedDiff,
    diffToScanTargets: diffToScanTargets,
    SessionVault: SessionVault,
    randomFirstNumber: randomFirstNumber,
    createVault: createVault
  };

  root.PasteShieldCore = PasteShieldCore;

  if (typeof module !== 'undefined' && module.exports) {
    module.exports = PasteShieldCore;
  }
})(typeof globalThis !== 'undefined' ? globalThis : (typeof window !== 'undefined' ? window : this));
