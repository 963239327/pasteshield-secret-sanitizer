'use strict';

var vscode = require('vscode');
var fs = require('fs');
var path = require('path');
var cp = require('child_process');
var crypto = require('crypto');
var os = require('os');
var PasteShieldCore = require('./sanitizer-core');
var McpConfig = require('./mcp-config');
var AgentHooks = require('./agent-hooks');
var EditorRecommendation = require('./editor-recommendation');
var ScreenMask = require('./screen-mask');

var GLOBAL_LICENSE_KEY = 'pasteshield.proLicenseKey';
var GLOBAL_PROTECTED_COUNT_KEY = 'pasteshield.totalProtectedCount';
var GLOBAL_MILESTONE_SHOWN_KEY = 'pasteshield.lastMilestoneShown';
var PRODUCT_PORTAL_URL = 'https://stardustdemo.gumroad.com/l/pasteshield-pro?utm_source=vscode_ext&utm_medium=ide&utm_campaign=pasteshield_v120';
var TEAM_PORTAL_URL = 'https://stardustdemo.gumroad.com/l/pasteshield-pro?utm_source=vscode_ext&utm_medium=ide&utm_campaign=pasteshield_team_v120';
var ALL_ACCESS_PORTAL_URL = 'https://stardustdemo.gumroad.com/l/craftleaf-all-access?utm_source=vscode_ext&utm_medium=ide&utm_campaign=pasteshield_v120';
var GLOBAL_VAULT_STORED_KEY = 'pasteshield.vaultStoredInKeychain';
var GLOBAL_PERSIST_OFFER_KEY = 'pasteshield.persistVaultOffer';
var PLACEHOLDER_DETECT_RE = new RegExp(PasteShieldCore.RESTORABLE_SOURCE);
var GLOBAL_RESTORE_COUNT_KEY = 'pasteshield.successfulRestores';
var GLOBAL_RATING_ASK_AT_KEY = 'pasteshield.ratingAskAt';
var RATING_FIRST_ASK = 3;
var RATING_LATER_GAP = 20;
// Masking users who never restore are asked too, at 5 protected secrets but not on the install day (#121).
var GLOBAL_RATING_MASK_AT_KEY = 'pasteshield.ratingMaskAskAt';
var GLOBAL_FIRST_SEEN_KEY = 'pasteshield.firstSeenDay';
var RATING_MASK_FIRST_ASK = 5;
// Fake values in real key shapes; split so secret scanners don't flag this file.
var SAMPLE_ENV = [
  '# PasteShield sample: every value below is fake. Select all, copy, then press Cmd+Shift+Alt+V (Ctrl+Shift+Alt+V).',
  'OPENAI_API_KEY=sk-' + 'proj-' + 'Fake1234567890abcdefFAKE1234567890abcdef',
  'AWS_ACCESS_KEY_ID=AKIA' + 'FAKE1234567890AB',
  'GITHUB_TOKEN=ghp_' + 'Fake' + '0123456789abcdefghijklmnopqrstuv',
  'DATABASE_URL=postgres://app:' + 'FakePassw0rd' + '@10.0.0.12:5432/shop'
].join('\n') + '\n';
var MARKETPLACE_RATING_URL = 'https://marketplace.visualstudio.com/items?itemName=craftleaf-studio.pasteshield-ai-secret-sanitizer&ssr=false#review-details';
var OPEN_VSX_RATING_URL = 'https://open-vsx.org/extension/craftleaf-studio/pasteshield-ai-secret-sanitizer/reviews';
// Browser extension listings that are public; the READMEs link the same ones (test). Add a store once it is live (#88).
var BROWSER_STORES = [
  { name: 'Chrome', url: 'https://chromewebstore.google.com/detail/ijnbemfmajeojenchanlfcjkgoaidnde' },
  { name: 'Edge', url: 'https://microsoftedge.microsoft.com/addons/detail/ffeejigoapcghpmgmenjmkgomhljignc' }
];
var GLOBAL_BROWSER_OFFER_KEY = 'pasteshield.browserOffer';
var GLOBAL_AGENT_OFFER_KEY = 'pasteshield.agentOffer';
var AGENT_HOOKS_README_URL = 'https://github.com/963239327/pasteshield-secret-sanitizer#protect-ai-coding-agents-claude-code--cursor--codex--opencode';
var BROWSER_OFFER_LATER_GAP = 10;

function browserStoreUrl(store, utmContent) {
  return store.url + '?utm_source=pasteshield&utm_medium=vscode&utm_campaign=browser-xsell&utm_content=' + utmContent;
}

function loadWorkspacePolicy() {
  try {
    var wsFolder = vscode.workspace.workspaceFolders && vscode.workspace.workspaceFolders[0];
    if (!wsFolder || !wsFolder.uri || !wsFolder.uri.fsPath) {
      return null;
    }
    var policyPath = path.join(wsFolder.uri.fsPath, '.pasteshield.json');
    if (!fs.existsSync(policyPath)) return null;
    var parsed = PasteShieldCore.parsePolicyConfig(fs.readFileSync(policyPath, 'utf8'));
    return parsed;
  } catch (_e) {
    return { valid: false, problems: ['cannot be read'], companyDomains: [], customPatterns: [] };
  }
}

var lastRulesWarning = '';

/** Warns once per set of broken rules; a corrected and broken again rule warns again. */
function warnRulesNotApplied(options, isPro) {
  var broken = PasteShieldCore.rulesNotApplied(options, isPro);
  var text = broken.length
    ? 'PasteShield: Rules not applied: ' + PasteShieldCore.describeNotRead(broken) + '. What they should mask is not masked.'
    : '';
  if (text && text !== lastRulesWarning) vscode.window.showWarningMessage(text);
  lastRulesWarning = text;
}

function getSanitizerOptions(vault) {
  var cfg = vscode.workspace.getConfiguration('pasteshield');
  var policy = loadWorkspacePolicy();
  var customPatterns = (cfg.get('customPatterns', []) || []).slice();
  var companyDomains = (cfg.get('companyDomains', []) || []).slice();
  if (policy) {
    for (var i = 0; i < policy.customPatterns.length; i++) {
      customPatterns.push(policy.customPatterns[i]);
    }
    for (var j = 0; j < policy.companyDomains.length; j++) {
      if (companyDomains.indexOf(policy.companyDomains[j]) === -1) {
        companyDomains.push(policy.companyDomains[j]);
      }
    }
  }
  var options = {
    redactEmails: policy && typeof policy.redactEmails === 'boolean' ? policy.redactEmails : cfg.get('redactEmails', true),
    redactInternalIps: policy && typeof policy.redactInternalIps === 'boolean' ? policy.redactInternalIps : cfg.get('redactInternalIps', true),
    entropyDetection: policy && typeof policy.entropy === 'boolean' ? policy.entropy : cfg.get('entropyDetection', true),
    redactPersonalData: policy && typeof policy.redactPersonalData === 'boolean' ? policy.redactPersonalData : cfg.get('redactPersonalData', true),
    redactPhones: policy && typeof policy.redactPhones === 'boolean' ? policy.redactPhones : cfg.get('redactPhones', false),
    customPatterns: customPatterns,
    companyDomains: companyDomains,
    policyProblems: policy ? policy.problems.map(function (problem) { return '.pasteshield.json: ' + problem; }) : [],
    licenseKey: vault.licenseStatus && vault.licenseStatus.valid ? vault.licenseStatus.key : ''
  };
  warnRulesNotApplied(options, vault.isPro(options.licenseKey));
  return options;
}

/** Reads text files for a scan or a pack. Files it leaves out are named in `notRead`; binary files are not. */
async function readTextFiles(uris, limit, toPath, notRead) {
  var files = [];
  for (var i = 0; i < uris.length; i++) {
    var shown = toPath(uris[i].fsPath);
    try {
      var data = await vscode.workspace.fs.readFile(uris[i]);
      if (data.byteLength > limit.bytes) {
        if (data.indexOf(0) === -1) notRead.push(shown + ': over ' + limit.label);
        continue;
      }
      var text = Buffer.from(data).toString('utf8');
      if (!isLikelyBinary(text)) files.push({ path: shown, content: text });
    } catch (_e) {
      notRead.push(shown + ': cannot be read');
    }
  }
  return files;
}

var PACK_FILE_LIMIT = { bytes: 256 * 1024, label: '256 KB' };
var PACK_FOLDER_MAX_FILES = 60;
var PACK_PICKER_MAX_FILES = 200;
var SCAN_FILE_LIMIT = { bytes: 1024 * 1024, label: '1 MB' };

/** ` <label>: 2 (a.log: over 1 MB, …).`, or nothing when no file was left out. */
function leftOut(label, notRead) {
  return notRead.length ? ' ' + label + ': ' + PasteShieldCore.describeNotRead(notRead) + '.' : '';
}

function persistSettings() {
  var cfg = vscode.workspace.getConfiguration('pasteshield');
  return {
    on: cfg.get('persistVault', false) === true,
    hours: Math.max(1, Number(cfg.get('persistVaultHours', 24)) || 24)
  };
}

/** The SecretStorage key of this workspace's saved vault (#16). */
function persistedVaultKey() {
  var wsFolder = vscode.workspace.workspaceFolders && vscode.workspace.workspaceFolders[0];
  var id = wsFolder ? wsFolder.uri.fsPath : '(no folder)';
  return 'pasteshield.vault.' + crypto.createHash('sha256').update(id).digest('hex').slice(0, 16);
}

function shouldNotify() {
  var cfg = vscode.workspace.getConfiguration('pasteshield');
  return cfg.get('showNotificationSummary', true);
}

async function promptProUpgrade(featureTitle, utmContent) {
  var choice = await vscode.window.showInformationMessage(
    featureTitle + ' unlocks with PasteShield Pro ($9 Solo / $29 5-Seat Team Policy Pack, one-time Gumroad license) or CraftLeaf All-Access ($19).',
    'Activate License Key',
    'Get Pro ($9) / Team ($29)',
    'All-Access Pass ($19)'
  );
  if (choice === 'Activate License Key') {
    await vscode.commands.executeCommand('pasteshield.activateProLicense');
  } else if (choice === 'Get Pro ($9) / Team ($29)') {
    await vscode.env.openExternal(vscode.Uri.parse(PRODUCT_PORTAL_URL + '&utm_content=' + utmContent));
  } else if (choice === 'All-Access Pass ($19)') {
    await vscode.env.openExternal(vscode.Uri.parse(ALL_ACCESS_PORTAL_URL + '&utm_content=' + utmContent));
  }
}

function execGitDiff(cwd) {
  return new Promise(function (resolve) {
    cp.exec(
      'git --no-pager diff HEAD',
      { cwd: cwd, maxBuffer: 256 * 1024 * 1024 },
      function (err, stdout) {
        if (!err && typeof stdout === 'string') {
          resolve(stdout);
          return;
        }
        cp.exec(
          'git --no-pager diff',
          { cwd: cwd, maxBuffer: 256 * 1024 * 1024 },
          function (_err2, stdout2) {
            resolve(typeof stdout2 === 'string' ? stdout2 : '');
          }
        );
      }
    );
  });
}

function isLikelyBinary(text) {
  var sample = text.slice(0, 2048);
  return sample.indexOf('\u0000') !== -1;
}

/** The start of the footer under each @pasteshield reply; earlier replies are cut there before they are re-sent. */
var CHAT_FOOTER_MARK = '---\nPasteShield: ';

/**
 * Restores placeholders in a streamed reply. A tail that may be the start of a placeholder split across
 * chunks (`<OPENAI_K` … `EY_1>`, also `%3COPENAI_K` or `&lt;OPENAI_K`) is held back until the next chunk or the end.
 */
function createStreamRestorer(vault) {
  var pending = '';
  return {
    push: function (chunk) {
      pending += chunk;
      var hold = /[<&%\\][\w\\;&%<]{0,70}$/.exec(pending);
      var cut = hold ? hold.index : pending.length;
      var ready = pending.slice(0, cut);
      pending = pending.slice(cut);
      return vault.restore(ready).restoredText;
    },
    end: function () {
      var rest = pending;
      pending = '';
      return vault.restore(rest).restoredText;
    }
  };
}

/** The text of a chat attachment: a file (Uri), a selection (Location) or a string; undefined for anything else (images). */
async function chatReferenceText(value) {
  if (typeof value === 'string') return { label: 'Attached text', text: value };
  var uri = value && (value.fsPath ? value : value.uri);
  if (!uri || !uri.fsPath) return undefined;
  var doc = await vscode.workspace.openTextDocument(uri);
  return { label: 'File ' + path.basename(uri.fsPath), text: doc.getText(value.range) };
}

function activate(context) {
  var vault = PasteShieldCore.createVault();
  var savedKeyCheck = null;

  // A saved key that could not be verified (offline at startup, #14) is checked again whenever Pro is
  // needed; callers share one request in flight.
  function checkSavedKey() {
    var savedKey = context.globalState.get(GLOBAL_LICENSE_KEY, '');
    if (!savedKey) return Promise.resolve(false);
    if (!savedKeyCheck) {
      savedKeyCheck = vault.verifyGumroadLicense(savedKey).then(function (res) {
        savedKeyCheck = null;
        if (!res.valid && res.reason !== 'network_error') {
          context.globalState.update(GLOBAL_LICENSE_KEY, '');
        }
        updateStatusBar();
        return res.valid;
      });
    }
    return savedKeyCheck;
  }

  async function ensurePro() {
    return vault.isPro() || checkSavedKey();
  }

  checkSavedKey();

  var statusBarItem = vscode.window.createStatusBarItem(vscode.StatusBarAlignment.Right, 100);
  statusBarItem.command = 'pasteshield.showMenu';
  var screenMask = null;

  function updateStatusBar() {
    var count = vault.size();
    var isPro = vault.isPro();
    var totalProtected = Number(context.globalState.get(GLOBAL_PROTECTED_COUNT_KEY, 0)) || 0;
    statusBarItem.text = (isPro ? '$(verified-filled) PasteShield Pro' : '$(shield) PasteShield') +
      (count > 0 ? ' (' + count + ')' : '');
    statusBarItem.tooltip = 'PasteShield Local Session Vault: ' + count + ' secret(s) mapped in ' +
      (persistSettings().on ? 'memory and your OS keychain' : 'RAM') + '\n' +
      'Cumulative Secrets Protected Locally: ' + totalProtected + '\n' +
      'Tier: ' + (isPro ? 'Pro Unlocked (Gumroad Verified · 100% Local Vault)' : 'Free Tier ($9 Lifetime Pro Upgrade Available)') + '\n' +
      'Hide secrets on screen: ' + (screenMask && !screenMask.enabled() ? 'off' : 'on') + '\n' +
      'Click for PasteShield Quick Actions';
    statusBarItem.show();
    syncPersistedVault().catch(warnVaultNotSaved);
  }

  // Opt-in keychain copy of the vault (#16): written whenever the vault grows, removed when it is cleared or
  // the setting is turned off. SecretStorage is only touched once the user has turned the setting on.
  var savedVaultSize = 0;
  var persistOfferShown = false;
  // Kinds of prompt (milestone, rating, browser) shown this session: a session shows one kind at most.
  var promptsShown = {};
  function otherPromptShown(kind) {
    return Object.keys(promptsShown).some(function (k) { return k !== kind; });
  }
  var persistedVaultLoaded = false;

  function warnVaultNotSaved() {
    savedVaultSize = 0;
    vscode.window.showWarningMessage('PasteShield: Could not reach your OS keychain, so the session vault is kept in memory only.');
  }

  function syncPersistedVault() {
    if (!persistedVaultLoaded) return Promise.resolve();
    var on = persistSettings().on;
    if (on && vault.size() > 0) {
      if (vault.size() === savedVaultSize) return Promise.resolve();
      savedVaultSize = vault.size();
      context.globalState.update(GLOBAL_VAULT_STORED_KEY, true);
      return Promise.resolve(context.secrets.store(persistedVaultKey(), JSON.stringify({
        savedAt: Date.now(),
        mappings: vault.exportMappings()
      })));
    }
    savedVaultSize = 0;
    if (!context.globalState.get(GLOBAL_VAULT_STORED_KEY, false)) return Promise.resolve();
    return Promise.resolve(context.secrets.delete(persistedVaultKey()));
  }

  async function loadPersistedVault() {
    var settings = persistSettings();
    if (!settings.on) {
      persistedVaultLoaded = true;
      return syncPersistedVault();
    }
    // If the keychain cannot be read, nothing is written either, so an unread copy is never overwritten.
    var raw = await context.secrets.get(persistedVaultKey());
    var saved = null;
    try {
      saved = JSON.parse(raw || 'null');
    } catch (_e) {
      saved = {};
    }
    persistedVaultLoaded = true;
    if (saved && Date.now() - Number(saved.savedAt) <= settings.hours * 3600 * 1000) {
      vault.importMappings(saved.mappings);
      savedVaultSize = vault.size();
      updateStatusBar();
    } else if (saved !== null) {
      await context.secrets.delete(persistedVaultKey());
    }
    return syncPersistedVault();
  }

  // The first time a restore meets placeholders this window does not know, offer the keychain once.
  async function offerPersistence() {
    if (persistOfferShown || persistSettings().on || context.globalState.get(GLOBAL_PERSIST_OFFER_KEY) === 'never') return false;
    var editor = vscode.window.activeTextEditor;
    var seen = (await vscode.env.clipboard.readText()) + '\n' + (editor ? editor.document.getText() : '');
    if (!PLACEHOLDER_DETECT_RE.test(seen)) return false;
    persistOfferShown = true;
    var pick = await vscode.window.showInformationMessage(
      'PasteShield: These placeholders came from an earlier session, so their real values are gone. Keep future mappings in your OS keychain so restore survives reloads?',
      'Yes',
      'Not now',
      'Never'
    );
    if (pick === 'Yes') {
      await vscode.workspace.getConfiguration('pasteshield').update('persistVault', true, vscode.ConfigurationTarget.Global);
      await syncPersistedVault();
    } else if (pick === 'Never') {
      await context.globalState.update(GLOBAL_PERSIST_OFFER_KEY, 'never');
    }
    return true;
  }

  async function recordValueMilestone(redactedNow) {
    if (!redactedNow || redactedNow <= 0) return false;
    var prevTotal = Number(context.globalState.get(GLOBAL_PROTECTED_COUNT_KEY, 0)) || 0;
    var nextTotal = prevTotal + redactedNow;
    await context.globalState.update(GLOBAL_PROTECTED_COUNT_KEY, nextTotal);
    updateStatusBar();
    if (await maybeAskForRatingAfterMasking(nextTotal)) return true;
    if (otherPromptShown('milestone') || vault.isPro() || context.globalState.get(GLOBAL_LICENSE_KEY, '')) return false;
    // The Pro offer never comes before the rating ask (#121).
    if (ratingPromptOn() && context.globalState.get(GLOBAL_RATING_ASK_AT_KEY) === undefined) return false;

    var lastMilestone = Number(context.globalState.get(GLOBAL_MILESTONE_SHOWN_KEY, 0)) || 0;
    var targetMilestone = 0;
    if (nextTotal >= 50 && lastMilestone < 50) {
      targetMilestone = 50;
    } else if (nextTotal >= 10 && lastMilestone < 10) {
      targetMilestone = 10;
    }
    if (!targetMilestone) return false;

    await context.globalState.update(GLOBAL_MILESTONE_SHOWN_KEY, targetMilestone);
    promptsShown.milestone = true;
    var pick = await vscode.window.showInformationMessage(
      'PasteShield has protected ' + nextTotal + ' secrets locally! Need Multi-File AI Context Packs, Git Diff Leak Scans, or Custom Company Regex Rules? Unlock PasteShield Pro ($9 one-time, zero subscription).',
      'Get Pro Key ($9)',
      'Activate License Key',
      "Don't Remind Me"
    );
    if (pick === 'Get Pro Key ($9)') {
      await vscode.env.openExternal(vscode.Uri.parse(PRODUCT_PORTAL_URL + '&utm_content=milestone_' + targetMilestone));
    } else if (pick === 'Activate License Key') {
      await vscode.commands.executeCommand('pasteshield.activateProLicense');
    } else if (pick === "Don't Remind Me") {
      await context.globalState.update(GLOBAL_MILESTONE_SHOWN_KEY, 999999);
    }
    return true;
  }

  function ratingPromptOn() {
    return vscode.workspace.getConfiguration('pasteshield').get('ratingPrompt', true);
  }

  function today() {
    var d = new Date();
    return d.getFullYear() + '-' + (d.getMonth() + 1) + '-' + d.getDate();
  }

  // Ask once for a store rating (#38, #121); Later re-arms both triggers once. State stays in globalState: no telemetry.
  async function askForRating() {
    var firstAsk = context.globalState.get(GLOBAL_RATING_ASK_AT_KEY) === undefined;
    var restores = Number(context.globalState.get(GLOBAL_RESTORE_COUNT_KEY, 0));
    var total = Number(context.globalState.get(GLOBAL_PROTECTED_COUNT_KEY, 0));
    promptsShown.rating = true;
    var pick = await vscode.window.showInformationMessage(
      'PasteShield has protected ' + total + ' secrets for you. A rating helps other developers find it.',
      'Rate',
      'Later',
      'Never'
    );
    // Later (or closing the note) asks once more after 20 more restores or protected secrets; a second Later ends it.
    var later = pick !== 'Rate' && pick !== 'Never' && firstAsk;
    await context.globalState.update(GLOBAL_RATING_ASK_AT_KEY, later ? restores + RATING_LATER_GAP : 0);
    await context.globalState.update(GLOBAL_RATING_MASK_AT_KEY, later ? total + RATING_LATER_GAP : 0);
    if (pick === 'Rate') {
      var fromMarketplace = /^vscode(-insiders)?$/.test(vscode.env.uriScheme || '');
      await vscode.env.openExternal(vscode.Uri.parse(fromMarketplace ? MARKETPLACE_RATING_URL : OPEN_VSX_RATING_URL));
    }
    return true;
  }

  // After the user has seen Restore work (the 3rd successful restore).
  async function maybeAskForRating() {
    var restores = (Number(context.globalState.get(GLOBAL_RESTORE_COUNT_KEY, 0)) || 0) + 1;
    await context.globalState.update(GLOBAL_RESTORE_COUNT_KEY, restores);
    var askAt = Number(context.globalState.get(GLOBAL_RATING_ASK_AT_KEY, RATING_FIRST_ASK));
    if (!askAt || restores < askAt || otherPromptShown('rating') || !ratingPromptOn()) return;
    await askForRating();
  }

  // After masking: first at 5 protected secrets on a day after the install day. Users who chose Later before
  // this trigger existed keep only their restore re-ask.
  async function maybeAskForRatingAfterMasking(total) {
    var neverAsked = context.globalState.get(GLOBAL_RATING_ASK_AT_KEY) === undefined;
    var askAt = Number(context.globalState.get(GLOBAL_RATING_MASK_AT_KEY, neverAsked ? RATING_MASK_FIRST_ASK : 0));
    if (!askAt || total < askAt || otherPromptShown('rating') || !ratingPromptOn()) return false;
    if (context.globalState.get(GLOBAL_FIRST_SEEN_KEY, today()) === today()) return false;
    return askForRating();
  }

  // After Sanitize Clipboard masks something, tell the user once that the browser extension does it on paste (#88).
  // Not now (or closing the note) asks once more after 10 more clipboard sanitizes. State stays in globalState.
  async function maybeOfferBrowserExtension() {
    var state = context.globalState.get(GLOBAL_BROWSER_OFFER_KEY);
    var uses = (Number(context.globalState.get(GLOBAL_BROWSER_OFFER_KEY + 'Uses', 0)) || 0) + 1;
    await context.globalState.update(GLOBAL_BROWSER_OFFER_KEY + 'Uses', uses);
    var askAt = state === undefined ? 1 : Number(state);
    if (!askAt || uses < askAt || otherPromptShown('browser')) return;
    promptsShown.browser = true;
    var buttons = BROWSER_STORES.map(function (store) { return 'Get it for ' + store.name; });
    var pick = await vscode.window.showInformationMessage.apply(vscode.window, [
      'PasteShield can do this automatically when you paste into ChatGPT, Claude, Gemini and other AI chats in your browser.'
    ].concat(buttons, ['Not now', "Don't show again"]));
    var later = buttons.indexOf(pick) === -1 && pick !== "Don't show again" && state === undefined;
    await context.globalState.update(GLOBAL_BROWSER_OFFER_KEY, later ? uses + BROWSER_OFFER_LATER_GAP : 0);
    var store = BROWSER_STORES[buttons.indexOf(pick)];
    if (store) await vscode.env.openExternal(vscode.Uri.parse(browserStoreUrl(store, 'notice')));
  }

  var getBrowserExtensionCmd = vscode.commands.registerCommand('pasteshield.getBrowserExtension', async function (utmContent) {
    var source = typeof utmContent === 'string' ? utmContent : 'command';
    var picked = await vscode.window.showQuickPick(BROWSER_STORES.map(function (store) {
      return { label: store.name, description: 'Masks secrets as you paste into AI chats', store: store };
    }), { placeHolder: 'Get PasteShield for your browser' });
    if (picked) await vscode.env.openExternal(vscode.Uri.parse(browserStoreUrl(picked.store, source)));
  });

  if (!context.globalState.get(GLOBAL_FIRST_SEEN_KEY)) context.globalState.update(GLOBAL_FIRST_SEEN_KEY, today());
  updateStatusBar();
  context.subscriptions.push(statusBarItem);
  loadPersistedVault().catch(warnVaultNotSaved);
  context.subscriptions.push(vscode.workspace.onDidChangeConfiguration(function (event) {
    if (event.affectsConfiguration('pasteshield.persistVault')) {
      savedVaultSize = 0;
      updateStatusBar();
    }
    if (event.affectsConfiguration('pasteshield.hideOnScreen')) updateStatusBar();
  }));
  // Secret values drawn as dots in .env and credential files (#161); free, local, never changes the file.
  screenMask = ScreenMask.register(vscode, context);
  updateStatusBar();
  var toggleHideOnScreenCmd = vscode.commands.registerCommand('pasteshield.toggleHideOnScreen', async function () {
    var on = await screenMask.toggle();
    vscode.window.showInformationMessage('PasteShield: secrets in .env and credential files are ' +
      (on ? 'now hidden on screen.' : 'shown on screen again.'));
  });

  // 1. Copy Sanitized Selection (or Full Document) for AI
  var copySanitizedCmd = vscode.commands.registerCommand('pasteshield.copySanitizedSelection', async function () {
    var editor = vscode.window.activeTextEditor;
    if (!editor) {
      vscode.window.showWarningMessage('PasteShield: Open a text editor first to copy sanitized code.');
      return;
    }

    var hasSelection = !editor.selection.isEmpty;
    var rawText = hasSelection ? editor.document.getText(editor.selection) : editor.document.getText();
    var scopeLabel = hasSelection ? 'selection' : 'document';
    await copySanitized(rawText, 'Copied sanitized ' + scopeLabel, 'Copied ' + scopeLabel);
  });

  // Shared by the copy commands: sanitizes into the session vault, puts the result on the clipboard and
  // reports what was redacted.
  async function copySanitized(rawText, redactedLabel, cleanLabel) {
    var res = vault.sanitize(rawText, getSanitizerOptions(vault));

    await vscode.env.clipboard.writeText(res.sanitizedText);
    updateStatusBar();

    if (res.proGatedCustomRules > 0) {
      await recordValueMilestone(res.totalRedactions);
      var act = await vscode.window.showInformationMessage(
        'PasteShield copied with ' + res.totalRedactions + ' built-in redaction(s). (' +
          res.proGatedCustomRules + ' custom rule(s) in settings require PasteShield Pro.)',
        'Activate Pro ($9)'
      );
      if (act === 'Activate Pro ($9)') {
        await promptProUpgrade('Custom Regex & Company Domain Rules', 'pro_gate_rules');
      }
      return res;
    }

    var milestoneShown = await recordValueMilestone(res.totalRedactions);

    if (!milestoneShown && shouldNotify()) {
      if (res.totalRedactions > 0) {
        vscode.window.showInformationMessage(
          'PasteShield: ' + redactedLabel + ' (' + res.totalRedactions +
            ' secret(s) -> ' + res.placeholdersUsed.slice(0, 4).join(', ') +
            (res.placeholdersUsed.length > 4 ? '…' : '') + '). Safe to paste into AI!'
        );
      } else {
        vscode.window.showInformationMessage('PasteShield: ' + cleanLabel + ' (no secrets detected).');
      }
    }
    return res;
  }

  // 1b. Sanitize Clipboard for AI: text copied from a terminal, browser or log, no editor needed (#17)
  var sanitizeClipboardCmd = vscode.commands.registerCommand('pasteshield.sanitizeClipboard', async function () {
    var clipText = await vscode.env.clipboard.readText();
    if (!clipText) {
      vscode.window.showWarningMessage('PasteShield: The clipboard has no text to sanitize. Copy the text first, then run this command.');
      return;
    }
    var res = await copySanitized(clipText, 'Sanitized the clipboard', 'Checked the clipboard');
    if (res.totalRedactions > 0) {
      await maybeOfferBrowserExtension();
      await maybeOfferAgentHooks();
    }
  });

  // 1c. "Paste sanitized" among the editor's paste options, where the paste API exists (VS Code 1.97+).
  // The option holds placeholders from the session vault, so restore works after it is picked.
  if (typeof vscode.languages.registerDocumentPasteEditProvider === 'function' && vscode.DocumentDropOrPasteEditKind) {
    var pasteKind = vscode.DocumentDropOrPasteEditKind.Text.append('pasteshield', 'sanitized');
    context.subscriptions.push(vscode.languages.registerDocumentPasteEditProvider({ scheme: '*' }, {
      provideDocumentPasteEdits: async function (_document, _ranges, dataTransfer) {
        var item = dataTransfer.get('text/plain');
        var text = item ? await item.asString() : '';
        var res = vault.sanitize(text, getSanitizerOptions(vault));
        if (!res.totalRedactions) return undefined;
        updateStatusBar();
        return [new vscode.DocumentPasteEdit(res.sanitizedText, 'Paste sanitized (PasteShield: ' + res.totalRedactions + ' secret(s) redacted)', pasteKind)];
      }
    }, { providedPasteEditKinds: [pasteKind], pasteMimeTypes: ['text/plain'] }));
  }

  // 1d. @pasteshield in Copilot Chat (#25): the question, attached files and earlier turns go to the model
  // sanitized, and the reply streams back with real values. Hosts without the chat API (Cursor, Windsurf,
  // VS Code before 1.90) skip it.
  if (vscode.chat && typeof vscode.chat.createChatParticipant === 'function' && vscode.LanguageModelChatMessage) {
    var Message = vscode.LanguageModelChatMessage;
    // Shows the walkthrough's @pasteshield step only where the participant exists.
    vscode.commands.executeCommand('setContext', 'pasteshield.chatParticipant', true);
    context.subscriptions.push(vscode.chat.createChatParticipant('pasteshield.chat', async function (request, chatContext, stream, token) {
      var opts = getSanitizerOptions(vault);
      var redacted = 0;
      // Restored values from earlier replies go back as their placeholders even where no rule would find them.
      function mask(text) {
        var res = vault.sanitize(text, opts);
        redacted += res.totalRedactions;
        return vault.exportMappings().sort(function (a, b) { return b.secret.length - a.secret.length; })
          .reduce(function (out, m) { return out.split(m.secret).join(m.placeholder); }, res.sanitizedText);
      }
      var messages = chatContext.history.map(function (turn) {
        if (typeof turn.prompt === 'string') return Message.User(mask(turn.prompt));
        return Message.Assistant(mask(turn.response.map(function (part) {
          return part.value && typeof part.value.value === 'string' ? part.value.value : '';
        }).join('').split(CHAT_FOOTER_MARK)[0].trimEnd()));
      });
      redacted = 0;
      var sources = [{ label: 'Your question', text: request.prompt }];
      for (var i = 0; i < request.references.length; i++) {
        var attached = await chatReferenceText(request.references[i].value);
        if (attached) sources.push(attached);
      }
      // /scan lists what the question and attachments hold, masked, without calling a model.
      if (request.command === 'scan') {
        var found = sources.map(function (src) {
          var hits = vault.sanitize(src.text, opts).placeholdersUsed.map(function (ph) {
            return '`' + ph + '` (`' + vault.getMaskedPreview(ph).maskedValue + '`)';
          });
          return '- **' + src.label + '**: ' + (hits.length ? hits.join(', ') : 'nothing found');
        });
        updateStatusBar();
        stream.markdown('PasteShield checked these locally; nothing was sent to a model.\n\n' + found.join('\n'));
        return {};
      }
      var parts = sources.map(function (src, n) {
        return n === 0 ? mask(src.text) : src.label + ':\n```\n' + mask(src.text) + '\n```';
      });
      if (request.command === 'fix') parts.unshift('Answer with the corrected code as complete fenced code blocks, ready to apply.');
      messages.push(Message.User(parts.join('\n\n')));
      // request.model arrived in VS Code 1.95; earlier chat hosts pick a Copilot model themselves.
      var model = request.model || (await vscode.lm.selectChatModels({ vendor: 'copilot' }))[0];
      if (!model) {
        stream.markdown('PasteShield: no chat model is available. Sign in to GitHub Copilot and try again.');
        return {};
      }
      var response = await model.sendRequest(messages, {}, token);
      var restore = vscode.workspace.getConfiguration('pasteshield').get('chat.restoreReplies', true);
      var restorer = restore ? createStreamRestorer(vault) : { push: function (c) { return c; }, end: function () { return ''; } };
      var raw = '';
      var shown = '';
      for await (var chunk of response.text) {
        raw += chunk;
        var out = restorer.push(chunk);
        shown += out;
        stream.markdown(out);
      }
      var tail = restorer.end();
      shown += tail;
      stream.markdown(tail);
      updateStatusBar();
      stream.markdown('\n\n' + CHAT_FOOTER_MARK + redacted + ' secret(s) kept out of this request.');
      // The reply as the model wrote it, for sharing without the real values.
      if (shown !== raw) stream.button({ command: 'pasteshield.copyChatReplyWithPlaceholders', title: 'Copy reply with placeholders', arguments: [raw] });
      return {};
    }));
    context.subscriptions.push(vscode.commands.registerCommand('pasteshield.copyChatReplyWithPlaceholders', async function (text) {
      await vscode.env.clipboard.writeText(text);
      vscode.window.showInformationMessage('PasteShield: Copied the reply with placeholders, safe to share.');
    }));
  }

  // 2. Sanitize Current Editor In-Place
  var sanitizeEditorCmd = vscode.commands.registerCommand('pasteshield.sanitizeCurrentEditor', async function () {
    var editor = vscode.window.activeTextEditor;
    if (!editor) {
      vscode.window.showWarningMessage('PasteShield: No active editor to sanitize.');
      return;
    }

    var doc = editor.document;
    var hasSelection = !editor.selection.isEmpty;
    var targetRange = hasSelection
      ? editor.selection
      : new vscode.Range(
          doc.positionAt(0),
          doc.positionAt(doc.getText().length)
        );
    var rawText = doc.getText(targetRange);
    var opts = getSanitizerOptions(vault);
    var res = vault.sanitize(rawText, opts);

    if (!res.changed) {
      vscode.window.showInformationMessage('PasteShield: No secrets detected in current ' + (hasSelection ? 'selection.' : 'editor.'));
      return;
    }

    if (!hasSelection) {
      var confirmed = await vscode.window.showWarningMessage(
        'PasteShield: Replace ' + res.totalRedactions + ' secret(s) in the whole file with placeholders? The real values are kept only in this window\'s memory.',
        { modal: true },
        'Replace'
      );
      if (confirmed !== 'Replace') return;
    }

    await editor.edit(function (editBuilder) {
      editBuilder.replace(targetRange, res.sanitizedText);
    });
    var editorMilestoneShown = await recordValueMilestone(res.totalRedactions);

    if (!editorMilestoneShown && shouldNotify()) {
      vscode.window.showInformationMessage(
        'PasteShield: Redacted ' + res.totalRedactions + ' secret(s) in-place. Use "PasteShield: Restore Placeholders" anytime to revert.'
      );
    }
  });

  // Shared implementation for Restore Placeholders (Selection -> Editor -> Clipboard); true when a real value came back
  async function restoreOnce(preferClipboard) {
    if (vault.size() === 0) {
      if (!(await offerPersistence())) {
        vscode.window.showWarningMessage('PasteShield: Session vault is currently empty. Sanitize text first during this session.');
      }
      return;
    }

    var editor = vscode.window.activeTextEditor;

    // A. If user highlighted text containing placeholders, always restore selection in-place
    if (editor && !editor.selection.isEmpty) {
      var selText = editor.document.getText(editor.selection);
      if (PLACEHOLDER_DETECT_RE.test(selText)) {
        var selRestored = vault.restore(selText);
        if (selRestored.changed) {
          await editor.edit(function (eb) {
            eb.replace(editor.selection, selRestored.restoredText);
          });
          vscode.window.showInformationMessage(
            'PasteShield: Restored ' + selRestored.restoredCount + ' placeholder(s) in selection.'
          );
          return true;
        }
      }
    }

    // B. Check clipboard if preferClipboard is true or active editor has no placeholders
    var clipText = await vscode.env.clipboard.readText();
    var clipHasPlaceholders = clipText && PLACEHOLDER_DETECT_RE.test(clipText);

    if (preferClipboard && clipHasPlaceholders) {
      var clipRes = vault.restore(clipText);
      if (clipRes.changed) {
        await vscode.env.clipboard.writeText(clipRes.restoredText);
        var btn = editor
          ? await vscode.window.showInformationMessage(
              'PasteShield: Restored ' + clipRes.restoredCount + ' original value(s) in clipboard!',
              'Paste at Cursor'
            )
          : null;
        if (btn === 'Paste at Cursor' && vscode.window.activeTextEditor) {
          var activeEd = vscode.window.activeTextEditor;
          await activeEd.edit(function (eb) {
            eb.replace(activeEd.selection, clipRes.restoredText);
          });
        }
        return true;
      }
    }

    // C. Restore across current active document if it contains placeholders
    if (editor) {
      var fullText = editor.document.getText();
      if (PLACEHOLDER_DETECT_RE.test(fullText)) {
        var docRes = vault.restore(fullText);
        if (docRes.changed) {
          var fullRange = new vscode.Range(
            editor.document.positionAt(0),
            editor.document.positionAt(fullText.length)
          );
          await editor.edit(function (eb) {
            eb.replace(fullRange, docRes.restoredText);
          });
          vscode.window.showInformationMessage(
            'PasteShield: Restored ' + docRes.restoredCount + ' placeholder(s) in active editor.'
          );
          return true;
        }
      }
    }

    // D. Fallback to clipboard restore
    if (clipHasPlaceholders) {
      var fallbackClip = vault.restore(clipText);
      if (fallbackClip.changed) {
        await vscode.env.clipboard.writeText(fallbackClip.restoredText);
        vscode.window.showInformationMessage(
          'PasteShield: Restored ' + fallbackClip.restoredCount + ' original value(s) inside your clipboard.'
        );
        return true;
      }
    }

    if (await offerPersistence()) return;
    vscode.window.showInformationMessage('PasteShield: No matching session vault placeholders (<..._1>) found in selection, editor, or clipboard.');
  }

  async function handleRestore(preferClipboard) {
    if (await restoreOnce(preferClipboard)) await maybeAskForRating();
  }

  // 3. Restore Placeholders from Session Vault
  var restoreCmd = vscode.commands.registerCommand('pasteshield.restorePlaceholders', function () {
    return handleRestore(false);
  });

  // 3b. Restore Original Values from Clipboard / Selection
  var restoreClipCmd = vscode.commands.registerCommand('pasteshield.restoreFromClipboard', function () {
    return handleRestore(true);
  });

  // 3c. 1-Hotkey Paste & Auto-Unmask AI Reply at Cursor (Cmd+Alt+V / Ctrl+Alt+V)
  var pasteAndRestoreCmd = vscode.commands.registerCommand('pasteshield.pasteAndRestoreClipboard', async function () {
    var editor = vscode.window.activeTextEditor;
    if (!editor) {
      vscode.window.showWarningMessage('PasteShield: Focus a text editor first to paste & auto-unmask AI reply.');
      return;
    }
    var clipText = await vscode.env.clipboard.readText();
    if (!clipText) return;
    var restored = vault.size() > 0 ? vault.restore(clipText) : { restoredText: clipText, restoredCount: 0 };
    await editor.edit(function (eb) {
      eb.replace(editor.selection, restored.restoredText);
    });
    if (shouldNotify() && restored.restoredCount > 0) {
      vscode.window.showInformationMessage(
        'PasteShield: Pasted AI reply & auto-unmasked ' + restored.restoredCount + ' vaulted secret(s) locally!'
      );
    }
    if (restored.restoredCount > 0) await maybeAskForRating();
  });

  // 3d. Initialize Team .pasteshield.json Policy & Git Pre-Commit Hook
  var initTeamPolicyCmd = vscode.commands.registerCommand('pasteshield.initTeamPolicy', async function () {
    if (!(await ensurePro())) {
      await promptProUpgrade('Team .pasteshield.json Policy & Git Pre-Commit Gate ($29 5-Seat Team Pack / $9 Solo Pro)', 'pro_gate_team');
      return;
    }
    var starterPolicy = JSON.stringify({
      "$comment": "PasteShield Team Redaction & Pre-Commit Policy — safe to commit to Git",
      "teamName": "Engineering",
      "redactEmails": true,
      "redactInternalIps": true,
      "blockPreCommitOnSecret": true,
      "companyDomains": ["internal.company.example"],
      "customPatterns": [
        { "name": "INTERNAL_TICKET_TOKEN", "pattern": "SEC-[A-Z0-9]{12,}", "flags": "g" }
      ]
    }, null, 2) + '\n';
    var wsFolder = vscode.workspace.workspaceFolders && vscode.workspace.workspaceFolders[0];
    var recommended = '';
    if (wsFolder && wsFolder.uri && wsFolder.uri.fsPath) {
      var policyTarget = path.join(wsFolder.uri.fsPath, '.pasteshield.json');
      if (!fs.existsSync(policyTarget)) {
        fs.writeFileSync(policyTarget, starterPolicy, 'utf8');
      }
      recommended = EditorRecommendation.describe(EditorRecommendation.recommend(wsFolder.uri.fsPath));
      var doc = await vscode.workspace.openTextDocument(policyTarget);
      await vscode.window.showTextDocument(doc, { preview: false });
    } else {
      var previewDoc = await vscode.workspace.openTextDocument({ language: 'json', content: starterPolicy });
      await vscode.window.showTextDocument(previewDoc, { preview: false });
    }
    vscode.window.showInformationMessage(
      'PasteShield Team Policy initialized! Run `npx -y pasteshield init-policy --install-hook` in a terminal to add the Git pre-commit gate (husky and core.hooksPath included).' +
        (recommended ? ' ' + recommended : '')
    );
  });

  // Live Hover Preview over <CATEGORY_N> Placeholders (shows safe masked preview from RAM vault)
  var hoverDisposable = vscode.languages.registerHoverProvider({ scheme: '*' }, {
    provideHover: function (document, position) {
      if (vault.size() === 0) return null;
      var range = document.getWordRangeAtPosition(position, /<[A-Z][A-Z0-9_]{1,40}_[1-9]\d*>/);
      if (!range) return null;
      var token = document.getText(range);
      var info = vault.getMaskedPreview(token);
      if (!info) return null;
      var md = new vscode.MarkdownString(
        '**🛡️ PasteShield Session Vault**  \n' +
        'Token: `' + info.token + '` → Masked Preview: `' + info.maskedValue + '`  \n' +
        '_Category: `' + info.category + '` · Stored only on this machine · Press `Cmd+Alt+R` (`Ctrl+Alt+R`) to restore_'
      );
      return new vscode.Hover(md, range);
    }
  });
  context.subscriptions.push(hoverDisposable);

  // 4. Activate Pro License Key ($9 One-Time Gumroad License Key)
  var activateProCmd = vscode.commands.registerCommand('pasteshield.activateProLicense', async function () {
    var existing = vault.isPro() ? ' (Pro already active)' : '';
    var rawInput = await vscode.window.showInputBox({
      title: 'PasteShield Pro — Lifetime License Activation' + existing,
      prompt: 'Enter the Gumroad License Key from your PasteShield Pro or CraftLeaf All-Access receipt',
      placeHolder: 'XXXXXXXX-XXXX-XXXX-XXXX-XXXXXXXXXXXX',
      ignoreFocusOut: true
    });

    if (rawInput === undefined) return;
    if (!rawInput.trim()) {
      await promptProUpgrade('PasteShield Pro', 'pro_gate_activate');
      return;
    }

    var check = await vault.verifyGumroadLicense(rawInput);
    if (check.valid) {
      await context.globalState.update(GLOBAL_LICENSE_KEY, rawInput.trim());
      updateStatusBar();
      vscode.window.showInformationMessage(
        'PasteShield Pro unlocked (' + check.prefix + ')! Custom Company Domain Rules, Multi-File AI Context Packs, and Secret Leak Audits are now active.'
      );
    } else {
      var errText = check.reason === 'network_error'
        ? 'Network unreachable while verifying Gumroad license key. Please check your connection and try again.'
        : 'Invalid or refunded Gumroad license key (' + check.reason + '). Paste the License Key from your Gumroad receipt.';
      var retry = await vscode.window.showErrorMessage(
        errText,
        'Try Again',
        'Get Pro Key ($9)'
      );
      if (retry === 'Try Again') {
        await vscode.commands.executeCommand('pasteshield.activateProLicense');
      } else if (retry === 'Get Pro Key ($9)') {
        await vscode.env.openExternal(vscode.Uri.parse(PRODUCT_PORTAL_URL));
      }
    }
  });

  // 5. [Pro] Export Multi-File Sanitized AI Markdown Context Pack
  var exportContextPackCmd = vscode.commands.registerCommand('pasteshield.exportContextPack', async function (clickedUri) {
    if (!(await ensurePro())) {
      await promptProUpgrade('Multi-File Sanitized AI Context Pack', 'pro_gate_pack');
      return;
    }

    var filesToBundle = [];
    var notRead = [];
    var workspaceRoot = (vscode.workspace.workspaceFolders && vscode.workspace.workspaceFolders[0])
      ? vscode.workspace.workspaceFolders[0].uri.fsPath
      : '';

    function toDisplayPath(fsPath) {
      if (workspaceRoot && fsPath.indexOf(workspaceRoot) === 0) {
        var rel = path.relative(workspaceRoot, fsPath);
        return rel || path.basename(fsPath);
      }
      return path.basename(fsPath);
    }

    if (clickedUri && clickedUri.fsPath) {
      var pattern = new vscode.RelativePattern(clickedUri, '**/*');
      var foundUris = await vscode.workspace.findFiles(
        pattern,
        '{**/node_modules/**,**/.git/**,**/dist/**,**/build/**,**/*.png,**/*.jpg,**/*.pdf,**/*.zip,**/*.vsix}',
        PACK_FOLDER_MAX_FILES + 1
      );
      if (foundUris.length > PACK_FOLDER_MAX_FILES) {
        foundUris = foundUris.slice(0, PACK_FOLDER_MAX_FILES);
        notRead.push('everything after the first ' + PACK_FOLDER_MAX_FILES + ' files');
      }
      if (foundUris.length === 0) {
        foundUris = [clickedUri];
      }
      filesToBundle = await readTextFiles(foundUris, PACK_FILE_LIMIT, toDisplayPath, notRead);
    } else {
      var mode = await vscode.window.showQuickPick(
        [
          {
            label: '$(files) Bundle All Open Text Documents',
            description: 'Sanitize and combine open workspace tabs into one AI Markdown prompt',
            id: 'openDocs'
          },
          {
            label: '$(folder-opened) Pick Files from Workspace…',
            description: 'Choose specific source/config files to include in the sanitized pack',
            id: 'pickFiles'
          }
        ],
        { placeHolder: 'PasteShield Pro: Select files for Multi-File Sanitized AI Context Pack' }
      );
      if (!mode) return;

      if (mode.id === 'openDocs') {
        var docs = vscode.workspace.textDocuments.filter(function (d) {
          return !d.isClosed && (d.uri.scheme === 'file' || d.uri.scheme === 'untitled') &&
            d.getText().trim().length > 0;
        });
        for (var dIdx = 0; dIdx < docs.length; dIdx++) {
          filesToBundle.push({
            path: docs[dIdx].uri.scheme === 'file' ? toDisplayPath(docs[dIdx].uri.fsPath) : docs[dIdx].fileName,
            language: docs[dIdx].languageId,
            content: docs[dIdx].getText()
          });
        }
      } else {
        var allUris = await vscode.workspace.findFiles(
          '**/*',
          '{**/node_modules/**,**/.git/**,**/dist/**,**/build/**,**/*.png,**/*.jpg,**/*.pdf,**/*.zip,**/*.vsix}',
          PACK_PICKER_MAX_FILES + 1
        );
        var listed = allUris.length > PACK_PICKER_MAX_FILES
          ? ' (only the first ' + PACK_PICKER_MAX_FILES + ' files are listed; for others, right-click their folder in the Explorer)'
          : '';
        var items = allUris.slice(0, PACK_PICKER_MAX_FILES).map(function (uri) {
          return {
            label: toDisplayPath(uri.fsPath),
            uri: uri
          };
        });
        var picked = await vscode.window.showQuickPick(items, {
          canPickMany: true,
          placeHolder: 'Select one or more workspace files to sanitize & bundle' + listed
        });
        if (!picked || picked.length === 0) return;
        filesToBundle = await readTextFiles(picked.map(function (item) { return item.uri; }), PACK_FILE_LIMIT, toDisplayPath, notRead);
      }
    }

    if (filesToBundle.length === 0) {
      vscode.window.showWarningMessage('PasteShield: No eligible text files found to bundle.' + leftOut('Left out', notRead));
      return;
    }

    var pack = vault.buildContextPack(filesToBundle, Object.assign(getSanitizerOptions(vault), { notRead: notRead }));
    updateStatusBar();

    await vscode.env.clipboard.writeText(pack.markdown);
    var previewDoc = await vscode.workspace.openTextDocument({
      language: 'markdown',
      content: pack.markdown
    });
    await vscode.window.showTextDocument(previewDoc, { preview: false });
    vscode.window.showInformationMessage(
      'PasteShield Pro: Bundled ' + pack.filesCount + ' file(s) with ' + pack.totalRedactions +
        ' cross-referenced secret redaction(s) and copied Markdown Context Pack to clipboard!' + leftOut('Left out', notRead)
    );
  });

  // 6. [Pro] Scan Workspace / Git Diff for Secret Leaks
  // Free users get a preview (how many secrets, in which files); the line-by-line report is Pro (experiment #1).
  async function showScanPreview(targets, notRead) {
    var left = leftOut('Not read', notRead);
    var previewVault = PasteShieldCore.createVault();
    var options = getSanitizerOptions(vault);
    left += leftOut('Rules not applied', options.policyProblems);
    var total = 0;
    var hits = [];
    for (var t = 0; t < targets.length; t++) {
      var res = previewVault.sanitize(targets[t].content, options);
      if (res.totalRedactions > 0) {
        total += res.totalRedactions;
        hits.push(targets[t].path + ' (' + Object.keys(res.countsByCategory).join(', ') + ')');
      }
    }
    if (total === 0) {
      vscode.window.showInformationMessage(
        'PasteShield: No secrets found by the built-in detectors in ' + targets.length +
          ' target(s). PasteShield Pro also checks your company domains and custom regex rules.' + left
      );
      return;
    }
    var pick = await vscode.window.showWarningMessage(
      'PasteShield found ' + total + ' potential secret(s) in ' + hits.length + ' of ' + targets.length + ' target(s): ' +
        hits.slice(0, 3).join('; ') + (hits.length > 3 ? '; +' + (hits.length - 3) + ' more' : '') +
        '. PasteShield Pro opens the full masked report with every file, line and severity.' + left,
      'Full Report — Pro ($9)',
      'Activate License Key'
    );
    if (pick === 'Full Report — Pro ($9)') {
      await vscode.env.openExternal(vscode.Uri.parse(PRODUCT_PORTAL_URL + '&utm_content=scan_preview'));
    } else if (pick === 'Activate License Key') {
      await vscode.commands.executeCommand('pasteshield.activateProLicense');
    }
  }

  var scanSecretLeaksCmd = vscode.commands.registerCommand('pasteshield.scanSecretLeaks', async function () {
    var wsFolder = vscode.workspace.workspaceFolders && vscode.workspace.workspaceFolders[0];
    if (!wsFolder) {
      vscode.window.showWarningMessage('PasteShield: Open a workspace folder first to run a Secret Leak Audit.');
      return;
    }

    var scanChoice = await vscode.window.showQuickPick(
      [
        {
          label: '$(git-commit) Scan Uncommitted Git Diff (Staged + Unstaged)',
          description: 'Fast pre-commit check on added/modified lines via local git diff',
          id: 'gitDiff'
        },
        {
          label: '$(search) Scan Workspace Source & Config Files',
          description: 'Audit workspace files (.env, .json, .yml, source code) with masked preview report',
          id: 'workspace'
        }
      ],
      { placeHolder: 'PasteShield: Choose Secret Leak Scan Scope' }
    );
    if (!scanChoice) return;

    var targets = [];
    var notRead = [];
    var rootFs = wsFolder.uri.fsPath;

    if (scanChoice.id === 'gitDiff') {
      var diffText = await execGitDiff(rootFs);
      targets = PasteShieldCore.diffToScanTargets(diffText, 'git diff');
      if (targets.length === 0) {
        vscode.window.showInformationMessage('PasteShield: No uncommitted added lines found in git diff.');
        return;
      }
    } else {
      var maxFiles = vscode.workspace.getConfiguration('pasteshield').get('auditMaxFiles', 250);
      var uris = await vscode.workspace.findFiles(
        '**/*',
        '{**/node_modules/**,**/.git/**,**/dist/**,**/build/**,**/out/**,**/*.png,**/*.jpg,**/*.jpeg,**/*.gif,**/*.pdf,**/*.zip,**/*.vsix,**/*.woff*}',
        maxFiles + 1
      );
      if (uris.length > maxFiles) {
        uris = uris.slice(0, maxFiles);
        notRead.push('everything after the first ' + maxFiles + ' files (pasteshield.auditMaxFiles)');
      }
      targets = await readTextFiles(uris, SCAN_FILE_LIMIT, function (fsPath) { return path.relative(rootFs, fsPath); }, notRead);
    }

    if (!(await ensurePro())) {
      await showScanPreview(targets, notRead);
      return;
    }

    var report = vault.buildSecretAuditReport(targets, Object.assign(getSanitizerOptions(vault), { notRead: notRead }));
    var reportDoc = await vscode.workspace.openTextDocument({
      language: 'markdown',
      content: report.markdown
    });
    await vscode.window.showTextDocument(reportDoc, { preview: false });
    vscode.window.showInformationMessage(
      'PasteShield Pro Audit Complete: Scanned ' + report.scannedCount + ' target(s), found ' +
        report.findingsCount + ' potential secret exposure(s).' + leftOut('Not read', notRead)
    );
  });

  // 7. Clear Session Vault
  var clearVaultCmd = vscode.commands.registerCommand('pasteshield.clearSessionVault', function () {
    var prev = vault.size();
    vault.clear();
    updateStatusBar();
    vscode.window.showInformationMessage('PasteShield: Cleared ' + prev + ' vaulted placeholder mapping(s) from memory' +
      (persistSettings().on ? ' and your OS keychain.' : '.'));
  });

  // 8. Status Bar Quick Menu
  var showMenuCmd = vscode.commands.registerCommand('pasteshield.showMenu', async function () {
    var entries = vault.entries();
    var isPro = vault.isPro();
    var items = [
      {
        label: '$(shield) Sanitize Clipboard for AI (Cmd+Shift+Alt+V)',
        description: 'Text copied from a terminal, browser or log -> placeholders',
        cmd: 'pasteshield.sanitizeClipboard'
      },
      {
        label: '$(clippy) Copy Sanitized Selection / File for AI (Cmd+Alt+C)',
        description: 'Redact secrets -> clipboard',
        cmd: 'pasteshield.copySanitizedSelection'
      },
      {
        label: '$(sparkle) Paste & Auto-Unmask AI Reply at Cursor (Cmd+Alt+V)',
        description: '1-hotkey paste + restore ' + entries.length + ' vaulted token(s)',
        cmd: 'pasteshield.pasteAndRestoreClipboard'
      },
      {
        label: '$(Discard) Restore Original Values from Clipboard / Selection',
        description: entries.length + ' reversible token(s) in RAM vault',
        cmd: 'pasteshield.restoreFromClipboard'
      },
      {
        label: '$(edit) Sanitize Current Editor In-Place',
        description: 'Replace secrets in editor with <PLACEHOLDER_N>',
        cmd: 'pasteshield.sanitizeCurrentEditor'
      },
      {
        label: '$(package) Export Multi-File Sanitized AI Context Pack',
        description: isPro ? 'Pro Active' : 'Pro ($9 Solo / $29 Team)',
        cmd: 'pasteshield.exportContextPack'
      },
      {
        label: '$(shield) Scan Workspace / Git Diff for Secret Leaks',
        description: isPro ? 'Pro Active' : 'Free preview · full report with Pro',
        cmd: 'pasteshield.scanSecretLeaks'
      },
      {
        label: '$(plug) Check MCP Configs for Exposed Keys',
        description: 'Free · VS Code, Cursor, Claude, Gemini CLI, Codex, Windsurf',
        cmd: 'pasteshield.checkMcpConfigs'
      },
      {
        label: '$(hubot) Protect AI Coding Agents (Hooks)',
        description: 'Free · Claude Code, Codex, Cursor, Copilot CLI, Gemini CLI, OpenCode',
        cmd: 'pasteshield.protectAgents'
      },
      {
        label: '$(organization) Initialize Team .pasteshield.json & Pre-Commit Gate',
        description: isPro ? 'Team Policy Active' : 'Team Pack ($29 / 5 seats) or Pro ($9)',
        cmd: 'pasteshield.initTeamPolicy'
      },
      {
        label: '$(key) ' + (isPro ? 'Manage / Change Pro License Key' : 'Activate Pro / Team License Key'),
        description: isPro ? 'Gumroad Pro License Active' : 'Already bought? Paste Gumroad License Key',
        cmd: 'pasteshield.activateProLicense'
      },
      {
        label: (screenMask.enabled() ? '$(eye-closed) Hide Secrets on Screen: On' : '$(eye) Hide Secrets on Screen: Off'),
        description: 'Free · dots over values in .env and credential files · click to turn ' + (screenMask.enabled() ? 'off' : 'on'),
        cmd: 'pasteshield.toggleHideOnScreen'
      },
      {
        label: '$(trash) Clear In-Memory Session Vault',
        description: entries.length + ' item(s)',
        cmd: 'pasteshield.clearSessionVault'
      }
    ];
    if (!isPro) {
      items.splice(10, 0, {
        label: '$(rocket) Get PasteShield Pro ($9 Solo) / 5-Seat Team Pack ($29)',
        description: 'Zero subscription · Team .pasteshield.json, Context Packs & Git leak gate',
        url: TEAM_PORTAL_URL + '&utm_content=status_menu'
      });
    }

    var chosen = await vscode.window.showQuickPick(items, {
      placeHolder: 'PasteShield (' + (isPro ? 'Pro' : 'Free') + ') — ' + entries.length + ' secret(s) currently vaulted in local RAM'
    });
    if (chosen && chosen.url) {
      await vscode.env.openExternal(vscode.Uri.parse(chosen.url));
    } else if (chosen && chosen.cmd) {
      await vscode.commands.executeCommand(chosen.cmd);
    }
  });

  // 9. Get Started walkthrough (#41): a fake .env to try the clipboard step with no real secret at hand.
  var openSampleCmd = vscode.commands.registerCommand('pasteshield.openSample', async function () {
    var doc = await vscode.workspace.openTextDocument({ language: 'properties', content: SAMPLE_ENV });
    await vscode.window.showTextDocument(doc);
  });

  // 10. MCP config check (#133): free and local; files are only written when the user applies a fix.
  function mcpCandidates() {
    var storage = context.globalStorageUri && context.globalStorageUri.fsPath;
    return McpConfig.candidateFiles({
      home: os.homedir(),
      platform: process.platform,
      appData: process.env.APPDATA,
      codexHome: process.env.CODEX_HOME,
      userDataDir: storage ? path.dirname(path.dirname(storage)) : undefined,
      workspaceRoots: (vscode.workspace.workspaceFolders || []).map(function (f) { return f.uri.fsPath; })
    });
  }

  // Keys only: an internal URL or an e-mail in a server config is not something to move out.
  function mcpScanOptions() {
    return Object.assign(getSanitizerOptions(vault), { redactEmails: false, redactInternalIps: false, redactPersonalData: false, redactPhones: false });
  }

  function readMcpConfig(candidate) {
    var text;
    try {
      if (fs.statSync(candidate.file).size > 1024 * 1024) return null;
      text = fs.readFileSync(candidate.file, 'utf8');
    } catch (_e) {
      return null;
    }
    return Object.assign(McpConfig.scanConfig(text, candidate, mcpScanOptions()), { text: text, candidate: candidate });
  }

  function tildePath(file) {
    var home = os.homedir();
    return file.indexOf(home + path.sep) === 0 ? '~' + file.slice(home.length) : file;
  }

  // A .bak next to a project config is not covered by the project's .gitignore line for that config, so
  // project backups go to the extension's own storage (#150). User-profile configs keep theirs alongside.
  function mcpBackupFile(c) {
    if (c.scope !== 'workspace') return c.file + '.bak';
    var storage = context.globalStorageUri ? context.globalStorageUri.fsPath : path.join(os.homedir(), '.pasteshield');
    var id = crypto.createHash('sha256').update(c.file).digest('hex').slice(0, 12);
    var root = path.dirname(path.dirname(c.file));
    return path.join(storage, 'mcp-backups', path.basename(root) + '-' + id + '-' + path.basename(path.dirname(c.file)).replace(/^\./, '') + '-' + path.basename(c.file) + '.bak');
  }

  async function applyMcpFix(result) {
    var c = result.candidate;
    var backup = mcpBackupFile(c);
    var plan = McpConfig.planFix(result.text, c, result.findings);
    if (!plan) {
      vscode.window.showWarningMessage('PasteShield: No fix keeps ' + tildePath(c.file) + ' valid, so it was not changed. Move the keys by hand.');
      return;
    }
    var proposed = await vscode.workspace.openTextDocument({ language: 'jsonc', content: plan.text });
    await vscode.commands.executeCommand('vscode.diff', vscode.Uri.file(c.file), proposed.uri, 'PasteShield: ' + path.basename(c.file) + ' (current ↔ fixed)');
    var where = c.fix === 'input' ? 'VS Code inputs kept in secure storage' : 'environment variables';
    var pick = await vscode.window.showWarningMessage(
      'PasteShield: Move ' + result.findings.length + ' key(s) in ' + tildePath(c.file) + ' to ' + where + '? The current file is backed up to ' + tildePath(backup) + (c.scope === 'workspace' ? ', outside the project.' : '.'),
      { modal: true },
      'Apply Fix'
    );
    if (pick !== 'Apply Fix') return;
    if (fs.readFileSync(c.file, 'utf8') !== result.text) {
      vscode.window.showWarningMessage('PasteShield: ' + tildePath(c.file) + ' changed since the check, so it was not touched. Run the check again.');
      return;
    }
    fs.mkdirSync(path.dirname(backup), { recursive: true, mode: 0o700 });
    fs.copyFileSync(c.file, backup);
    fs.chmodSync(backup, 0o600);
    fs.writeFileSync(c.file, plan.text);
    var after = McpConfig.scanConfig(fs.readFileSync(c.file, 'utf8'), c, mcpScanOptions());
    if (!after.findings || after.findings.length) {
      vscode.window.showErrorMessage('PasteShield: ' + tildePath(c.file) + ' does not read back as fixed. Compare it with ' + tildePath(backup) + '.');
      return;
    }
    var next = await vscode.window.showInformationMessage('PasteShield: Moved ' + result.findings.length + ' key(s) out of ' + tildePath(c.file) + '. ' +
      (c.fix === 'input'
        ? 'VS Code asks for each value the next time the server starts and keeps it in secure storage: ' + plan.names.join(', ') + '.'
        : 'Set these variables in your environment, then restart Cursor: ' + plan.names.join(', ') + '.') +
      ' The old file is backed up at ' + tildePath(backup) + ': delete it once the server works, it still holds the old keys.',
      'Show Backup',
      'Delete Backup'
    );
    if (next === 'Show Backup') {
      await vscode.commands.executeCommand('revealFileInOS', vscode.Uri.file(backup));
    } else if (next === 'Delete Backup') {
      fs.rmSync(backup, { force: true });
      vscode.window.showInformationMessage('PasteShield: Deleted ' + tildePath(backup) + '.');
    }
  }

  var checkMcpConfigsCmd = vscode.commands.registerCommand('pasteshield.checkMcpConfigs', async function () {
    var results = mcpCandidates().map(readMcpConfig).filter(Boolean);
    if (!results.length) {
      vscode.window.showInformationMessage('PasteShield: No MCP config files found for VS Code, Cursor, Windsurf, Claude Desktop, Claude Code, Gemini CLI or Codex.');
      return;
    }
    var broken = results.filter(function (r) { return r.error; });
    var skipped = broken.length ? ' Not checked (could not parse): ' + broken.map(function (r) { return tildePath(r.candidate.file); }).join(', ') + '.' : '';
    var hits = results.filter(function (r) { return r.findings && r.findings.length; });
    if (!hits.length) {
      vscode.window.showInformationMessage('PasteShield: Checked ' + (results.length - broken.length) + ' MCP config file(s): no keys written as plain text.' + skipped);
      return;
    }
    var items = [];
    var total = 0;
    hits.forEach(function (r) {
      var c = r.candidate;
      total += r.findings.length;
      if (c.fix) {
        items.push({
          label: '$(wrench) Fix ' + r.findings.length + ' key(s) in ' + tildePath(c.file),
          description: c.fix === 'input' ? 'Move to ${input:…} (VS Code secure storage)' : 'Move to ${env:NAME}',
          detail: 'Shows the change first and keeps a backup' + (c.scope === 'workspace' ? ' outside the project' : ''),
          result: r
        });
      }
      r.findings.forEach(function (f) {
        items.push({
          label: '$(key) ' + f.server + ' · ' + f.field,
          description: f.masked + ' · ' + f.categories.join(', '),
          detail: c.client + ' · ' + tildePath(c.file) + ':' + (f.line + 1) + ' · ' + c.note,
          finding: f
        });
      });
    });
    var picked = await vscode.window.showQuickPick(items, {
      placeHolder: 'PasteShield: ' + total + ' MCP server key(s) written as plain text in ' + hits.length + ' file(s). Pick one to open it.' + skipped,
      matchOnDescription: true,
      matchOnDetail: true
    });
    if (!picked) return;
    if (picked.result) {
      await applyMcpFix(picked.result);
      return;
    }
    var doc = await vscode.workspace.openTextDocument(vscode.Uri.file(picked.finding.file));
    var at = new vscode.Range(picked.finding.line, 0, picked.finding.line, 0);
    await vscode.window.showTextDocument(doc, { selection: at, preview: false });
  });

  // Opening or saving an MCP config with a literal key warns once per file (one prompt kind per session).
  var mcpNoticeShown = {};
  async function noticeMcpConfig(doc) {
    var file = doc.uri && doc.uri.scheme === 'file' ? doc.uri.fsPath : '';
    if (!file || mcpNoticeShown[file] || otherPromptShown('mcp')) return;
    var candidate = McpConfig.candidateFor(file, mcpCandidates());
    if (!candidate) return;
    var res = McpConfig.scanConfig(doc.getText(), candidate, mcpScanOptions());
    if (!res.findings || !res.findings.length) return;
    mcpNoticeShown[file] = true;
    promptsShown.mcp = true;
    var servers = res.findings.map(function (f) { return f.server; }).filter(function (s, i, all) { return all.indexOf(s) === i; });
    var pick = await vscode.window.showWarningMessage(
      'PasteShield: ' + path.basename(file) + ' holds ' + res.findings.length + ' MCP server key(s) as plain text (' + servers.join(', ') +
        '). Any tool or AI agent that reads this file gets them.',
      candidate.fix ? 'Fix…' : 'Show Keys'
    );
    if (pick) await vscode.commands.executeCommand('pasteshield.checkMcpConfigs');
  }
  var mcpOpenListener = vscode.workspace.onDidOpenTextDocument(noticeMcpConfig);
  var mcpSaveListener = vscode.workspace.onDidSaveTextDocument(noticeMcpConfig);

  // 11. Agent hooks from the editor (#134): the CLI's own installer in a visible terminal, one copy of the hook logic.
  function agentEnv() {
    var folders = vscode.workspace.workspaceFolders || [];
    return {
      home: os.homedir(),
      cwd: folders.length ? folders[0].uri.fsPath : '',
      codexHome: process.env.CODEX_HOME,
      copilotHome: process.env.COPILOT_HOME,
      xdgConfigHome: process.env.XDG_CONFIG_HOME
    };
  }
  function readTextFile(file) {
    try {
      return fs.readFileSync(file, 'utf8');
    } catch (e) {
      return null;
    }
  }
  function agentStatus(project) {
    return AgentHooks.status(agentEnv(), project, fs.existsSync, readTextFile);
  }
  function npxOnPath() {
    var names = process.platform === 'win32' ? ['npx.cmd', 'npx.exe', 'npx'] : ['npx'];
    return String(process.env.PATH || '').split(path.delimiter).some(function (dir) {
      return dir && names.some(function (name) { return fs.existsSync(path.join(dir, name)); });
    });
  }

  var protectAgentsCmd = vscode.commands.registerCommand('pasteshield.protectAgents', async function () {
    if (!npxOnPath()) {
      var help = await vscode.window.showErrorMessage(
        'PasteShield: The agent hooks run with Node.js, and npx is not on your PATH. Install Node.js 16 or later, restart the editor and run this again.',
        'Open Instructions'
      );
      if (help) await vscode.env.openExternal(vscode.Uri.parse(AGENT_HOOKS_README_URL));
      return;
    }
    var root = agentEnv().cwd;
    var modes = [{ label: '$(shield) Install for me', description: 'Every project on this machine', action: 'install', project: false }];
    if (root) modes.push({ label: '$(repo) Install in this project', description: 'Shared with your team through ' + path.basename(root), action: 'install', project: true });
    modes.push({ label: '$(trash) Remove for me', description: 'Removes only PasteShield\'s entries', action: 'uninstall', project: false });
    if (root) modes.push({ label: '$(trash) Remove from this project', description: 'Removes only PasteShield\'s entries', action: 'uninstall', project: true });
    var mode = await vscode.window.showQuickPick(modes, {
      placeHolder: 'PasteShield agent hooks mask secrets in what AI coding agents read and restore them in what they write'
    });
    if (!mode) return;
    var install = mode.action === 'install';
    var items = agentStatus(mode.project).map(function (agent) {
      return {
        label: agent.name,
        description: agent.installed ? 'installed' : agent.found ? 'not installed' : 'not found',
        detail: tildePath(agent.file),
        picked: install ? agent.found && !agent.installed : agent.installed,
        agent: agent
      };
    });
    var chosen = await vscode.window.showQuickPick(items, {
      canPickMany: true,
      placeHolder: install ? 'Agents to protect (found ones are ticked)' : 'Agents to remove the PasteShield hooks from'
    });
    if (!chosen || !chosen.length) return;
    var terminal = vscode.window.createTerminal({ name: 'PasteShield agent hooks', cwd: mode.project ? root : undefined });
    terminal.show();
    chosen.forEach(function (item) {
      terminal.sendText(AgentHooks.cliCommand(PasteShieldCore.VERSION, mode.action, item.agent.id, mode.project));
    });
    var ids = chosen.map(function (item) { return item.agent.id; });
    var notes = [];
    if (install && ids.indexOf('codex') !== -1) notes.push('Codex runs them only after you trust them: open /hooks in Codex.');
    if (ids.indexOf('opencode') !== -1) notes.push('Restart OpenCode to ' + (install ? 'load' : 'unload') + ' the plugin.');
    if (install && mode.project) {
      var recommended = EditorRecommendation.describe(EditorRecommendation.recommend(root));
      if (recommended) notes.push(recommended);
    }
    vscode.window.showInformationMessage(['PasteShield: ' + (install ? 'Installing' : 'Removing') +
      ' the agent hooks in the terminal; your other hooks are kept. Files: ' +
      chosen.map(function (item) { return tildePath(item.agent.file); }).join(', ') + '.'].concat(notes).join(' '));
  });

  // After a sanitize masked something, offer the agent hooks once when an agent is here without them (one prompt per session).
  async function maybeOfferAgentHooks() {
    if (context.globalState.get(GLOBAL_AGENT_OFFER_KEY) !== undefined || otherPromptShown('agents')) return;
    var unprotected = agentStatus(false).filter(function (agent) { return agent.found && !agent.installed; });
    if (!unprotected.length) return;
    promptsShown.agents = true;
    await context.globalState.update(GLOBAL_AGENT_OFFER_KEY, 0);
    var pick = await vscode.window.showInformationMessage(
      'PasteShield can also mask the secrets ' + unprotected.map(function (agent) { return agent.name; }).join(', ') +
        ' read from your files and commands, with free agent hooks.',
      'Protect Agents…',
      'Not now'
    );
    if (pick === 'Protect Agents…') await vscode.commands.executeCommand('pasteshield.protectAgents');
  }

  context.subscriptions.push(
    protectAgentsCmd,
    checkMcpConfigsCmd,
    mcpOpenListener,
    mcpSaveListener,
    openSampleCmd,
    copySanitizedCmd,
    sanitizeClipboardCmd,
    sanitizeEditorCmd,
    restoreCmd,
    restoreClipCmd,
    pasteAndRestoreCmd,
    initTeamPolicyCmd,
    activateProCmd,
    exportContextPackCmd,
    scanSecretLeaksCmd,
    clearVaultCmd,
    showMenuCmd,
    getBrowserExtensionCmd,
    toggleHideOnScreenCmd
  );
}

function deactivate() {}

module.exports = {
  activate: activate,
  deactivate: deactivate
};
