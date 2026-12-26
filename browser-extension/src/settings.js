/**
 * PasteShield browser extension: settings shared by the content script, the options page and the tests (#65).
 * Plain script (no modules) so it loads as a content script next to sanitizer-core.js.
 */
(function (root) {
  'use strict';

  var DEFAULTS = {
    enabled: true,
    revealReplies: true,
    restoreCopies: true,
    maskFiles: true,
    checkTyped: true,
    redactEmails: true,
    redactInternalIps: true,
    entropyDetection: true,
    redactPersonalData: true,
    redactPhones: false,
    allowPasteOriginal: true,
    licenseKey: '',
    customPatterns: [],
    companyDomains: [],
    namesToMask: [],
    customSites: []
  };
  // the match pattern of one of the user's own AI sites (#89), as custom-sites.js stores it
  var SITE_PATTERN_RE = /^https?:\/\/[a-z0-9.-]+\/\*$/;
  // the stores' review pages, by the extension id each store gives the package; other ids (unpacked builds) get no ask (#108)
  var RATING_URLS = {
    ijnbemfmajeojenchanlfcjkgoaidnde: 'https://chromewebstore.google.com/detail/ijnbemfmajeojenchanlfcjkgoaidnde/reviews',
    ffeejigoapcghpmgmenjmkgomhljignc: 'https://microsoftedge.microsoft.com/addons/detail/ffeejigoapcghpmgmenjmkgomhljignc',
    'pasteshield@craftleaf-studio': 'https://addons.mozilla.org/firefox/addon/pasteshield/reviews/'
  };
  var RATING_AFTER = 5;
  var FLAGS = ['enabled', 'revealReplies', 'restoreCopies', 'maskFiles', 'checkTyped', 'redactEmails', 'redactInternalIps', 'entropyDetection',
    'redactPersonalData', 'redactPhones', 'allowPasteOriginal'];
  // what an administrator can set for every user through managed storage (#109; managed_schema.json)
  var MANAGED_KEYS = FLAGS.concat(['licenseKey', 'companyDomains', 'customPatterns', 'namesToMask']);

  function cleanList(value) {
    if (!Array.isArray(value)) return [];
    return value.map(function (v) { return String(v == null ? '' : v).trim(); }).filter(Boolean);
  }

  function ratingUrl(id) {
    return Object.prototype.hasOwnProperty.call(RATING_URLS, id) ? RATING_URLS[id] : '';
  }

  /** Stored settings with every field present and typed; unknown fields are dropped. */
  function normalize(raw) {
    var src = raw && typeof raw === 'object' ? raw : {};
    var out = {};
    for (var i = 0; i < FLAGS.length; i++) {
      out[FLAGS[i]] = typeof src[FLAGS[i]] === 'boolean' ? src[FLAGS[i]] : DEFAULTS[FLAGS[i]];
    }
    out.licenseKey = typeof src.licenseKey === 'string' ? src.licenseKey.trim() : '';
    out.customPatterns = cleanList(src.customPatterns);
    out.companyDomains = cleanList(src.companyDomains);
    out.namesToMask = cleanList(src.namesToMask);
    out.customSites = cleanList(src.customSites).filter(function (p) { return SITE_PATTERN_RE.test(p); });
    return out;
  }

  /** The administrator's settings (#109): only the managed keys, only when typed right. */
  function managedPolicy(raw) {
    var out = {};
    MANAGED_KEYS.forEach(function (key) {
      var v = raw[key];
      if (FLAGS.indexOf(key) !== -1 ? typeof v === 'boolean' : key === 'licenseKey' ? typeof v === 'string' : Array.isArray(v)) out[key] = v;
    });
    return out;
  }

  /** Managed storage, or nothing where the browser has no policy or no managed storage (Firefox without policies.json). */
  function readManaged(ext) {
    if (!ext.storage.managed) return Promise.resolve({});
    return ext.storage.managed.get(null).then(managedPolicy, function () { return {}; });
  }

  /** The settings in force: the user's own, with the administrator's on top. */
  function merge(local, managed) {
    return normalize(Object.assign({}, local, managedPolicy(managed)));
  }

  /** True on a page of one of the user's own AI sites (#89), where PasteShield works only with Pro. */
  function isCustomSite(settings, href) {
    var url = new URL(href);
    return settings.customSites.indexOf(url.protocol + '//' + url.hostname + '/*') !== -1;
  }

  /** Options for SessionVault.sanitize; the core applies custom rules only when its vault holds a verified licence. */
  function toSanitizerOptions(settings) {
    var s = normalize(settings);
    return {
      redactEmails: s.redactEmails,
      redactInternalIps: s.redactInternalIps,
      entropyDetection: s.entropyDetection,
      redactPersonalData: s.redactPersonalData,
      redactPhones: s.redactPhones,
      customPatterns: s.customPatterns,
      companyDomains: s.companyDomains,
      namesToMask: s.namesToMask
    };
  }

  /** One entry per non-empty line of a textarea. */
  function parseLines(text) {
    return cleanList(String(text == null ? '' : text).split(/\r?\n/));
  }

  /** The paste notice: what was masked and where the real values show. */
  /** `opts.licenceUnchecked`: Gumroad could not be reached, so Pro rules are off for now (#68). */
  function describeMasking(result, opts) {
    var unchecked = Boolean(opts && opts.licenceUnchecked);
    var gated = unchecked
      ? ' Your custom rules are off: PasteShield could not check your licence and tries again on your next paste.'
      : ' Your custom rules apply with Pro.';
    var total = result.totalRedactions;
    if (!total) return 'PasteShield pasted this as is.' + gated;
    var cats = Object.keys(result.countsByCategory || {});
    var text = 'PasteShield masked ' + total + (total === 1 ? ' secret' : ' secrets') + ' (' + cats.join(', ') + ').';
    if (result.proGatedCustomRules > 0) text += gated;
    return text + ' The AI sees placeholders; replies show the real values only on this screen.';
  }

  /** Typed text stopped at send (#95): `how` is how the user sends again ('enter' or 'click'). */
  function describeSendMasking(result, how) {
    var total = result.totalRedactions;
    return 'PasteShield masked ' + total + (total === 1 ? ' secret' : ' secrets') + ' (' +
      Object.keys(result.countsByCategory).join(', ') + ') before sending. ' +
      (how === 'enter' ? 'Press Enter' : 'Click Send') + ' again to send the masked text.';
  }

  /** "Keep original" after a stopped send (#95): the next send goes out exactly as typed. */
  function describeSendOriginal(how) {
    return 'Your original text is back. ' + (how === 'enter' ? 'Press Enter' : 'Click Send') +
      ' to send it as it is, secrets included.';
  }

  /** A paste on one of the user's own AI sites without a valid Pro licence (#89): it went through unchecked. */
  function describeSiteNeedsPro() {
    return 'PasteShield is off on this site: your own AI sites need PasteShield Pro. Check your licence key in the PasteShield settings.';
  }

  /** The copy notice (#79): the clipboard got real values, which never left this device. */
  function describeCopy(count) {
    return 'Copied with ' + count + (count === 1 ? ' real value' : ' real values') + ' (PasteShield, this device only).';
  }

  /** The attach notice (#80): `names` are the text files whose copies the page got with placeholders. */
  function describeFiles(total, names) {
    return 'PasteShield masked ' + total + (total === 1 ? ' secret' : ' secrets') + ' in ' + names.join(', ') +
      '. The AI gets a copy with placeholders; replies show the real values only on this screen.';
  }

  /** A pasted file this browser cannot hand on as a checked copy (#85): the paste was stopped, never sent unmasked. */
  function describeBlockedPaste(names) {
    return 'PasteShield stopped the paste of ' + names.join(', ') + ': this browser cannot paste a checked copy of a file. ' +
      'Drop or attach it instead, and the AI gets a copy with placeholders.';
  }

  /** Text files too large to check (#148): held back, never sent unread; `total` secrets were masked in the others. */
  function describeTooLarge(names, total) {
    var one = names.length === 1;
    return 'PasteShield held back ' + names.join(', ') + ': text files over 5 MB are too large to check for secrets. ' +
      'Attach unchecked sends ' + (one ? 'it as it is' : 'them as they are') + ', or attach a smaller part' +
      (total ? '; the other files go with ' + total + (total === 1 ? ' secret' : ' secrets') + ' masked.' : '.');
  }

  var api = {
    DEFAULTS: DEFAULTS,
    RATING_AFTER: RATING_AFTER,
    MANAGED_KEYS: MANAGED_KEYS,
    managedPolicy: managedPolicy,
    readManaged: readManaged,
    merge: merge,
    ratingUrl: ratingUrl,
    normalize: normalize,
    toSanitizerOptions: toSanitizerOptions,
    parseLines: parseLines,
    isCustomSite: isCustomSite,
    describeSiteNeedsPro: describeSiteNeedsPro,
    describeMasking: describeMasking,
    describeCopy: describeCopy,
    describeSendMasking: describeSendMasking,
    describeSendOriginal: describeSendOriginal,
    describeFiles: describeFiles,
    describeBlockedPaste: describeBlockedPaste,
    describeTooLarge: describeTooLarge
  };
  root.PasteShieldSettings = api;
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
})(globalThis);
