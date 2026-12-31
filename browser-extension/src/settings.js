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

  // Interface text (#205): _locales/<language>/messages.json, `{1}` marks where a value goes. Chrome's own $1 is not
  // used: one undefined $name$ in a message stops the whole extension from loading.
  var i18n = null;
  var texts = {};
  // read when the content script starts: once the extension updates, an old tab's i18n calls throw, and a notice that
  // cannot be written must never cost the user their paste
  var NOTICE_KEYS = ['htmlLang', 'pastedAsIs', 'rulesUnchecked', 'rulesNeedPro', 'maskedOne', 'masked', 'aiSeesPlaceholders', 'maskedSendOne',
    'maskedSend', 'sendAgainEnter', 'sendAgainClick', 'originalBackEnter', 'originalBackClick', 'siteNeedsPro', 'copiedOne', 'copied',
    'maskedFilesOne', 'maskedFiles', 'aiGetsCopy', 'pasteStopped', 'dropInstead', 'heldBack', 'heldChoiceOne', 'heldChoice', 'heldEnd',
    'heldOthersOne', 'heldOthers', 'rate', 'pasteOriginal', 'dismiss', 'keepOriginal', 'dropOriginal', 'attachOriginal', 'attachUnchecked',
    'shownHere'];

  function template(key) {
    if (!(key in texts)) texts[key] = i18n.getMessage(key);
    return texts[key];
  }

  /** Takes the interface language from the browser. */
  function useLanguage(ext) {
    i18n = ext.i18n;
    texts = {};
    NOTICE_KEYS.forEach(template);
  }

  /** The text for `key`, its `{1}`, `{2}` replaced by the further arguments. */
  function t(key) {
    var values = arguments;
    return template(key).replace(/\{(\d)\}/g, function (_all, n) { return String(values[n]); });
  }

  /** The text for a count, given as `{1}`: `key` + "One" for exactly one. */
  function counted(key, n, more) {
    return t(n === 1 ? key + 'One' : key, n, more);
  }

  /** Joins sentences; Chinese and Japanese put no space after their full stop. */
  function sentences(list) {
    return list.reduce(function (text, next) { return text + (text.slice(-1) === '。' ? '' : ' ') + next; });
  }

  /**
   * Puts the page in the interface language. In a [data-i18n] element's text, `{n}` stands for its nth child element,
   * which moves there whole; [data-i18n-label] names an aria-label.
   */
  function localize(doc) {
    doc.documentElement.lang = t('htmlLang');
    doc.querySelectorAll('[data-i18n]').forEach(function (el) {
      var children = Array.from(el.children);
      var parts = template(el.getAttribute('data-i18n')).split(/\{(\d)\}/);
      el.textContent = '';
      parts.forEach(function (part, i) { el.appendChild(i % 2 ? children[part - 1] : doc.createTextNode(part)); });
    });
    doc.querySelectorAll('[data-i18n-label]').forEach(function (el) {
      el.setAttribute('aria-label', t(el.getAttribute('data-i18n-label')));
    });
  }

  /** The paste notice: what was masked and where the real values show. */
  /** `opts.licenceUnchecked`: Gumroad could not be reached, so Pro rules are off for now (#68). */
  function describeMasking(result, opts) {
    var gated = t(opts && opts.licenceUnchecked ? 'rulesUnchecked' : 'rulesNeedPro');
    var total = result.totalRedactions;
    if (!total) return sentences([t('pastedAsIs'), gated]);
    var said = [counted('masked', total, Object.keys(result.countsByCategory || {}).join(', '))];
    if (result.proGatedCustomRules > 0) said.push(gated);
    return sentences(said.concat(t('aiSeesPlaceholders')));
  }

  /** Typed text stopped at send (#95): `how` is how the user sends again ('enter' or 'click'). */
  function describeSendMasking(result, how) {
    return sentences([counted('maskedSend', result.totalRedactions, Object.keys(result.countsByCategory).join(', ')),
      t(how === 'enter' ? 'sendAgainEnter' : 'sendAgainClick')]);
  }

  /** "Keep original" after a stopped send (#95): the next send goes out exactly as typed. */
  function describeSendOriginal(how) {
    return t(how === 'enter' ? 'originalBackEnter' : 'originalBackClick');
  }

  /** A paste on one of the user's own AI sites without a valid Pro licence (#89): it went through unchecked. */
  function describeSiteNeedsPro() {
    return t('siteNeedsPro');
  }

  /** The copy notice (#79): the clipboard got real values, which never left this device. */
  function describeCopy(count) {
    return counted('copied', count);
  }

  /** The attach notice (#80): `names` are the text files whose copies the page got with placeholders. */
  function describeFiles(total, names) {
    return sentences([counted('maskedFiles', total, names.join(', ')), t('aiGetsCopy')]);
  }

  /** A pasted file this browser cannot hand on as a checked copy (#85): the paste was stopped, never sent unmasked. */
  function describeBlockedPaste(names) {
    return sentences([t('pasteStopped', names.join(', ')), t('dropInstead')]);
  }

  /** Text files too large to check (#148): held back, never sent unread; `total` secrets were masked in the others. */
  function describeTooLarge(names, total) {
    return sentences([t('heldBack', names.join(', ')),
      t(names.length === 1 ? 'heldChoiceOne' : 'heldChoice', t('attachUnchecked'), total ? counted('heldOthers', total) : t('heldEnd'))]);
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
    NOTICE_KEYS: NOTICE_KEYS,
    useLanguage: useLanguage,
    t: t,
    counted: counted,
    localize: localize,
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
