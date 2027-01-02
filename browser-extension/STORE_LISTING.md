# PasteShield browser extension: store listings

The text each store shows, character for character (#65). Name and summary come from `browser-extension/manifest.json`
(`name`, `description`); the store screenshots are the PNG files in this folder (1280×800, no alpha), in file order.
`{version}` in the reviewer and certification notes becomes the version that `npm run release:stores` sends.

## Firefox Add-ons (AMO)

- Listing: https://addons.mozilla.org/en-US/firefox/addon/pasteshield/ (slug `pasteshield`, gecko id `pasteshield@craftleaf-studio`)
- Created by API v5 on 2026-12-14 with 1.2.13: **live** with 1.2.31 by 2027-01-02 (anonymous API v5 says `public`). Desktop Firefox 140 or newer.
- Categories: Privacy & Security, Web Development. Licence: MIT. Requires payment: no (Pro is optional).
- Homepage: https://963239327.github.io/craftleaf-studio/extensions/pasteshield/?ref=amo
- Support: https://github.com/963239327/pasteshield-secret-sanitizer/issues
- Privacy policy page: https://963239327.github.io/craftleaf-studio/extensions/pasteshield/privacy.html

AMO takes no icon, tags or captions from the package (#217). `npm run release:stores -- --store=firefox --listing` sets
the ones the listing lacks (`src/icons/icon-128.png`, the tags and one caption per screenshot, in file order) and reads
them back; it needs no new version. Tags come from AMO's own list (`GET /api/v5/addons/tags/`).

<!-- amo-tags -->
chat
privacy
security
<!-- /amo-tags -->

<!-- amo-captions -->
An API key and a database URL pasted into an AI chat become placeholders; the reply shows the real key on your screen only
The settings: choose what to mask, from email addresses to private IP addresses, and add Pro rules for your company
<!-- /amo-captions -->

<!-- amo-description -->
Paste code, logs or a .env file into an AI chat and PasteShield replaces API keys, access tokens, passwords, database URLs, private keys and PII such as email addresses and card numbers with placeholders such as <OPENAI_KEY_1> before the site sees them.

How it works
• Works on eight popular AI chat sites, and on no other page.
• A small notice says what was masked and offers Paste original in one click, for the times you really mean to share a value.
• Typed a key by hand? PasteShield masks it when you press Enter or click Send, before the message goes out.
• When a reply mentions a placeholder, the real value is shown in green on your screen only. The page itself keeps the placeholder.
• Copy a reply or a code block and your clipboard gets the real values, ready for your editor.
• Drop or attach a .env, a log or a config file and the chat gets a copy with placeholders.
• The placeholder list lives in the tab's memory and is gone when you close it.
• PII is masked too: email addresses, card numbers, IBANs and US Social Security numbers.
• Names you choose: clients, colleagues, projects. List them in the settings (3 free) and each becomes a placeholder such as <NAME_1>.
• Options: also mask private IP addresses, phone numbers and random-looking tokens.

Privacy
No analytics, no telemetry, no remote code. Your text never leaves your device through PasteShield. The only network call is the optional licence check below.

Paid features (optional)
Masking of the built-in secret types and of up to 3 names is free. PasteShield Pro ($9 one-time) or the CraftLeaf All-Access pass ($19 one-time, sold on Gumroad) adds as many names as you like, your company domains, your own custom patterns (for example ticket IDs or customer keys) and your own AI chat sites (a company AI portal or a self-hosted chat): you add a site in the settings and the browser asks for access to that site only. Enter the licence key in the extension's settings; Firefox asks your consent before the key is sent to Gumroad (api.gumroad.com) to check it. The domain and pattern rules are the same as in the PasteShield VS Code extension.

Open source (MIT): https://github.com/963239327/pasteshield-secret-sanitizer
<!-- /amo-description -->

<!-- amo-reviewer-notes -->
No build step, no minified or remote code: every file in the package is the source as written (browser-extension/src and sanitizer-core.js in the public repository https://github.com/963239327/pasteshield-secret-sanitizer, tag v{version}).

To test: open https://chatgpt.com/ (or claude.ai, gemini.google.com, copilot.com, www.perplexity.ai, chat.deepseek.com, grok.com, chat.mistral.ai), copy a fake key such as OPENAI_API_KEY=sk-proj-Ab3dE5fG7hJ9kL1mN3pQ5rS7tU9vW1xY3zA5bC7dE9fG1hJ3 and paste it into the chat input. The input receives OPENAI_API_KEY=<OPENAI_KEY_482130> and a notice offers Paste original. No account is needed for the free features.

Network: only the optional Pro licence check, a POST to https://api.gumroad.com/v2/licenses/verify made by the background script after the user enters a key and grants the optional authenticationInfo data-collection consent. Permissions: storage (settings on this device), activeTab (the toolbar popup reads the current tab's address after the user clicks the button, to show its status), the ten AI chat addresses as content-script matches and host permissions (the same set, so no extra install warning: once, at install, the background script lists the chat tabs on those addresses that were already open (tabs.query) and injects the packaged content.js and page-clipboard.js into them (scripting.executeScript), so the user's first paste there is masked too; no remote or generated code), api.gumroad.com for the licence check, and scripting for that one-time injection and for Pro users' own AI sites. Optional host access is never requested at install; the options page, or Protect this site in the toolbar popup, requests one origin (permissions.request) when a Pro user adds a site, then registers the same content scripts for it (scripting.registerContentScripts). After Protect this site the background also injects them into that site's tabs already open (scripting.executeScript), so the tab the user is on is protected without a reload.
<!-- /amo-reviewer-notes -->

<!-- amo-privacy-policy -->
PasteShield privacy policy (CraftLeaf Studio, last updated 2026-12-26). Full text: https://963239327.github.io/craftleaf-studio/extensions/pasteshield/privacy.html

Your secrets stay on your device. Masking runs entirely on your computer. The text you paste, the secrets found in it and their placeholders are never sent to us or to anyone else by PasteShield. The list that maps placeholders to real values lives in the memory of the open tab and is gone when you close it. Real values shown in replies are drawn on your screen only. When you copy a reply, PasteShield writes the real values to your clipboard itself; the chat page never receives them. The chat site receives what is in its input when you send it: the masked text, or the original if you choose Paste original or Keep original.

What is stored: your switches, the names you list to mask, your Pro rules (company domains and custom patterns), the AI sites you add yourself, if you enter one your licence key, and a count of masked pastes (a number only, used once to ask whether you would rate PasteShield), in the browser's extension storage on this device. Removing the extension deletes them.

The one network call: if you enter a PasteShield Pro or CraftLeaf All-Access licence key, PasteShield sends that key to Gumroad (api.gumroad.com), the store that sold it, to check that it is valid. Nothing else is sent with it. Firefox asks for your consent before the first check.

No tracking: no analytics, no telemetry, no advertising and no remote code. We do not collect, sell or share personal data, and we have no server that receives your data.

Permissions: the supported AI chat sites, to mask secrets you paste into the chat input and show real values in replies on your screen. Storage, to keep your settings on this device. activeTab, to read the current tab's address when you click the toolbar button, to show whether that page is protected. scripting, to run PasteShield's own packaged scripts in chat tabs already open when you install it, and on sites you add yourself. Access to sites you add yourself (Pro): never asked for at install; the browser asks you for each site when you add it, you can remove it at any time, and PasteShield uses it only to mask what you paste there. api.gumroad.com, for the optional licence check above. Nothing PasteShield reads on any site leaves your device.

Contact: open an issue at https://github.com/963239327/pasteshield-secret-sanitizer/issues
<!-- /amo-privacy-policy -->

## Chrome Web Store and Edge Add-ons

- Chrome Web Store: item `ijnbemfmajeojenchanlfcjkgoaidnde` (publisher CraftLeaf Studio); 1.2.18 submitted on 2026-12-20
  after CleanPrint's item was unpublished to free the second publish slot (#99), **live** by 2026-12-21 09:20 PT:
  https://chromewebstore.google.com/detail/ijnbemfmajeojenchanlfcjkgoaidnde. Updates go through the API
  (`npm run release:stores -- --store=chrome`). Category: **Privacy & Security** (#107; set in the dashboard 2026-12-23, #110:
  the API cannot change it), English (US), paid in-app features, public in
  all regions (verified trader). Homepage `…/extensions/pasteshield/?ref=cws`; small tile `store/promo-small-440x280.jpg`.
- Edge Add-ons: product `0c6160c1-28b2-4875-bcbf-1e82cf383850`, Store ID `0RDCKBP9V3DZ`, CRX ID
  `ffeejigoapcghpmgmenjmkgomhljignc`; 1.2.13 submitted on 2026-12-14, **live** by 2026-12-15 03:50 PT (public product
  API and CRX download): https://microsoftedge.microsoft.com/addons/detail/ffeejigoapcghpmgmenjmkgomhljignc. Updates go
  through the Update API (`npm run release:stores`). Developer Tools (Edge has no privacy category; checked 2026-12-22, #107), public in all
  markets, homepage `…/extensions/pasteshield/?ref=edge`, logo `store/edge-logo-300x300.png`, small tile as PNG.
  Search terms: secret, mask, redact, chatgpt, ai chat, privacy. Edge offers listing languages only from the package,
  so the manifest keeps `default_locale` (the pack audit enforces it).
- Both: support https://github.com/963239327/pasteshield-secret-sanitizer/issues, the same privacy policy page as AMO, data
  disclosure "authentication information" (the licence key) only, no remote code.

Chrome rejects lists of site or brand names as keyword spam (Yellow Argon), so this description names no chat site; keep it that way.
The Chrome and Edge name carries exactly one brand, ChatGPT, as the search phrase (#107); the pack audit fails on a second
brand in the name or summary. Firefox keeps `PasteShield: Mask API Keys & PII in AI Chats` (AMO caps names at 45 characters). Both names and the
summary say "PII": PII searches are where rivals get their users (#130); the summary names only types masked by default.
The Chrome and Edge name and the first sentence below also say "redact", the word rivals rank for (#197); in the Firefox name it
would not fit. Use it as a normal verb, never in a keyword list.

<!-- chrome-description -->
Paste code, logs or a .env file into an AI chat and PasteShield redacts API keys, access tokens, passwords, database URLs, private keys and PII such as email addresses and card numbers: the site gets placeholders such as <OPENAI_KEY_1> instead.

How it works
• Works in the most popular AI chat sites.
• A small notice says what was masked and offers Paste original in one click, for the times you really mean to share a value.
• Typed a key by hand? PasteShield masks it when you press Enter or click Send, before the message goes out.
• When a reply mentions a placeholder, the real value is shown in green on your screen only. The page itself keeps the placeholder.
• Copy a reply or a code block and your clipboard gets the real values, ready for your editor.
• Drop or attach a .env, a log or a config file and the chat gets a copy with placeholders.
• The placeholder list lives in the tab's memory and is gone when you close it.
• PII is masked too: email addresses, card numbers, IBANs and US Social Security numbers.
• Names you choose: clients, colleagues, projects. List them in the settings (3 free) and each becomes a placeholder such as <NAME_1>.
• Options: also mask private IP addresses, phone numbers and random-looking tokens.

Privacy
No analytics, no telemetry, no remote code. Your text never leaves your device through PasteShield. The only network call is the optional licence check below.

Paid features (optional)
Masking of the built-in secret types and of up to 3 names is free. PasteShield Pro ($9 one-time) or the CraftLeaf All-Access pass ($19 one-time, sold on Gumroad) adds as many names as you like, your company domains, your own custom patterns (for example ticket IDs or customer keys) and your own AI chat sites (a company AI portal or a self-hosted chat): you add a site in the settings and the browser asks for access to that site only. Enter the licence key in the extension's settings; it is sent to Gumroad (api.gumroad.com) only to check it. The domain and pattern rules are the same as in the PasteShield VS Code extension.

Open source (MIT): https://github.com/963239327/pasteshield-secret-sanitizer
<!-- /chrome-description -->

<!-- cws-edge-single-purpose -->
Masks secrets (API keys, access tokens, passwords, database URLs, private keys) and personal data (email addresses, card numbers, names the user lists) in text the user pastes into an AI chat page, and shows the real values in that page's replies on the user's screen only.
<!-- /cws-edge-single-purpose -->

<!-- cws-edge-storage-justification -->
Keeps the user's settings (which extra types to mask and the names the user lists to mask), the optional Pro rules (company domains, custom patterns, the user's own AI sites), the Pro licence key if the user enters one, and a count of masked pastes (a number only, for a one-time rating link), in extension storage on this device. Nothing is synced or sent anywhere.
<!-- /cws-edge-storage-justification -->

<!-- cws-edge-activetab-justification -->
The toolbar popup reads the address of the tab the user opened it on, only after that click, to show whether PasteShield protects that tab, how many secrets it masked there (a count the tab sends; no text) and, on another site, to offer a Pro user to protect that one site. Nothing is stored or sent.
<!-- /cws-edge-activetab-justification -->

<!-- cws-edge-scripting-justification -->
Runs only the extension's own packaged content scripts (content.js, page-clipboard.js; no remote or generated code). 1) Every user, once at install: browsers load content scripts only into pages opened after the install, so the background worker injects these two files (scripting.executeScript) into AI chat tabs on the ten built-in addresses that were already open, so the user's first paste there is masked too. Nothing runs on sites the user has not added. 2) Pro only: when the user adds an AI chat site in the settings or with Protect this site in the toolbar popup and grants access to that one origin, registers the same two scripts there (scripting.registerContentScripts). After Protect this site it also injects them into that site's tabs already open (scripting.executeScript), so the tab the user is on is masked without a reload.
<!-- /cws-edge-scripting-justification -->

<!-- cws-edge-host-justification -->
The ten AI chat addresses in the manifest are the content-script matches and, the same set, host permissions, used once at install to inject the packaged content scripts into chat tabs already open there (see scripting). The content script runs only there: it masks secrets the user pastes, drops, attaches or sends, shows real values over placeholders in replies locally and copies them when the user copies a reply. A page-world script (page-clipboard.js) passes it the text of the page's Copy buttons and holds no real value. api.gumroad.com: checks an optional Pro licence key (POST /v2/licenses/verify); no page text is sent. Optional host permissions (https://*/*, http://*/*): never granted at install; when a Pro user adds an own AI chat site in the settings or with Protect this site in the toolbar popup, the browser asks for that one origin and the same content scripts run there (after the popup click also injected into its open tabs). The user can remove it at any time.
<!-- /cws-edge-host-justification -->

<!-- cws-test-instructions (500 characters max) -->
No login needed. Open an AI chat site from the manifest (e.g. chatgpt.com) and paste a fake key such as OPENAI_API_KEY=sk-proj-Ab3dE5fG7hJ9kL1mN3pQ5rS7tU9vW1xY3zA5bC7dE9fG1hJ3: the input gets OPENAI_API_KEY=<OPENAI_KEY_482130> and a notice offers Paste original. Only network call: the optional Pro licence check to api.gumroad.com after a key is entered in settings. Unminified source: github.com/963239327/pasteshield-secret-sanitizer
<!-- /cws-test-instructions -->

<!-- edge-certification-notes -->
No build step, no minified or remote code: every file in the package is the source as written (browser-extension/src and sanitizer-core.js in https://github.com/963239327/pasteshield-secret-sanitizer, tag v{version}).

To test: open https://chatgpt.com/ (or claude.ai, gemini.google.com, copilot.com, www.perplexity.ai, chat.deepseek.com, grok.com, chat.mistral.ai), copy a fake key such as OPENAI_API_KEY=sk-proj-Ab3dE5fG7hJ9kL1mN3pQ5rS7tU9vW1xY3zA5bC7dE9fG1hJ3 and paste it into the chat input. The input receives OPENAI_API_KEY=<OPENAI_KEY_482130> and a notice offers Paste original. No account is needed for the free features.

Network: only the optional Pro licence check, a POST to https://api.gumroad.com/v2/licenses/verify made by the background service worker after the user enters a key in the settings page. Permissions: storage (settings on this device), activeTab (the toolbar popup reads the current tab's address after the user clicks the button, to show its status), the ten AI chat addresses as content-script matches and host permissions (the same set, so no extra install warning: once, at install, the background service worker lists the chat tabs on those addresses that were already open (tabs.query) and injects the packaged content.js and page-clipboard.js into them (scripting.executeScript), so the user's first paste there is masked too; no remote or generated code), api.gumroad.com for the licence check, and scripting for that one-time injection and for Pro users' own AI sites. Optional host access is never requested at install; the settings page, or Protect this site in the toolbar popup, requests one origin (permissions.request) when a Pro user adds a site, then registers the same content scripts for it (scripting.registerContentScripts). After Protect this site the background also injects them into that site's tabs already open (scripting.executeScript), so the tab the user is on is protected without a reload.
<!-- /edge-certification-notes -->
