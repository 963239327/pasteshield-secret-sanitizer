# PasteShield browser extension

Masks API keys, tokens, passwords and other secrets when you paste into an AI chat page, using the same `sanitizer-core.js` as the VS Code extension, CLI and MCP server ([#65](https://github.com/963239327/pasteshield-secret-sanitizer/issues/65)).

- **On paste** into a chat input, the page receives `<OPENAI_KEY_482130>`-style placeholders instead of the secret. The number starts at a random six digits on each page load, so a new secret never takes the name of one from before a reload or from another chat ([#175](https://github.com/963239327/pasteshield-secret-sanitizer/issues/175)). A notice says what was masked and offers **Paste original** for when you really mean to send it. It stays open while focused or under the pointer; Escape closes it and returns focus to the input.
- **On send**: text typed, dictated or autocompleted into the chat box is checked when you press Enter or click Send. If it holds a secret, that send is stopped once and the box gets the masked text: press Enter again to send it, or choose **Keep original** to send it as typed. Shift+Enter and IME composition are left alone. Settings: "Check typed text when I send it".
- **In replies**, placeholders this tab created show their real value on your screen only: the value is drawn over the placeholder by an overlay the extension owns (a closed shadow root), while the page's own text and elements stay untouched, so the value is never sent back to the site and chat apps keep rendering normally. Placeholders split by syntax highlighting are shown too.
- **Copy with real values**: copying a reply (or a code block with the chat's own Copy button) puts the real values of this tab's placeholders on your clipboard as plain text, so the code works when you paste it into your editor. The chat page never receives the values: a small script in the page's own world hands the text to PasteShield, which writes the clipboard itself; the page only learns that the copy happened. Placeholders this tab did not create are copied unchanged. Switch it off in the settings.
- **Drop, attach and paste files**: dropped text is masked like a paste, and a dropped, attached or pasted text file (`.env`, logs, configs, JSON, YAML, source code, and files with no extension such as `credentials`, `id_rsa`, `.npmrc` or a kubeconfig, up to 5 MB) reaches the chat as a copy with placeholders; "Attach original" sends the file as it is. Images, PDFs, archives and other binary files go as they are; a text file over 5 MB is too large to check, so PasteShield holds it back until you choose "Attach unchecked". Files picked from a folder keep their folder path. Where the browser cannot paste a changed file, PasteShield stops the paste and asks you to drop or attach the file instead.
- **Names and words to mask** ([#129](https://github.com/963239327/pasteshield-secret-sanitizer/issues/129)): client, colleague and project names listed in the settings, one per line, become `<NAME_482130>`-style placeholders, matched as whole words in any case (names in Chinese, Japanese, Korean or Thai also inside a sentence). The first 3 are free; Pro masks all of them.
- **Pro rules** (unlimited names, company domains, custom `LABEL::regex` patterns) and **your own AI sites** unlock with the same Gumroad licence key as the VS Code extension (PasteShield Pro or CraftLeaf All-Access). If Gumroad can't be reached, the next paste waits a few seconds for a new check, and a notice says when your custom rules are off.
- **Your own AI sites (Pro)**: add a company AI portal or self-hosted chat (`ai.example.com`) in the settings. The browser asks for access to that one site; PasteShield then registers the same two scripts there (`scripting.registerContentScripts`) ([#89](https://github.com/963239327/pasteshield-secret-sanitizer/issues/89)). Removing a site, refusing access or removing the licence key unregisters them; without a valid licence a paste on an added site is not masked and a notice says so.
- **Toolbar popup** ([#120](https://github.com/963239327/pasteshield-secret-sanitizer/issues/120)): the PasteShield button shows whether the current tab is protected and how many secrets it masked (the tab answers with a count only), the main masking switch and a link to the settings. On any other site a Pro user can click **Protect this site**: the browser asks for that one origin and the background worker adds it to your own AI sites and protects the open tab, even though Chromium closes the popup when it asks.
- **Try it with fake secrets** ([#132](https://github.com/963239327/pasteshield-secret-sanitizer/issues/132)): the welcome page that opens on install has **Copy a sample .env**, the same four fake keys as the VS Code sample (OpenAI, AWS, GitHub, a Postgres URL), and links to the chats PasteShield protects, so your first masked paste needs no real key. If the browser refuses the copy, the sample is selected for ⌘C or Ctrl+C.
- The vault lives in each tab's memory and is gone when the tab closes. No analytics, no remote code.

## Roll out to your team (managed policy)

An administrator can install PasteShield on every machine and set its settings through the browser's enterprise policy ([#109](https://github.com/963239327/pasteshield-secret-sanitizer/issues/109)). Settings the policy sets win over the user's own, are shown as **Set by your organization** on the options page and cannot be changed there; removing the policy hands them back. The keys are listed in [`src/managed_schema.json`](src/managed_schema.json):

| Key | Type | Effect |
| --- | --- | --- |
| `enabled`, `revealReplies`, `restoreCopies`, `maskFiles`, `checkTyped`, `redactEmails`, `redactPersonalData`, `redactPhones`, `redactInternalIps`, `entropyDetection` | boolean | The switches on the options page. |
| `allowPasteOriginal` | boolean | `false` hides **Paste original**, **Drop original**, **Attach original** and **Keep original**, so secrets always go masked. |
| `licenseKey` | string | A Team, Pro or CraftLeaf All-Access key for every user: company domains and custom patterns apply everywhere. |
| `companyDomains`, `customPatterns` | array of strings | Pro rules, `customPatterns` as `LABEL::regular expression`. |
| `namesToMask` | array of strings | Client, colleague or project names masked as `<NAME_n>`: the first 3 for every user, all of them with a licence key. |

Your own AI sites cannot come from a policy: each needs the user's own grant of access in the browser.

**Chrome** (`ExtensionSettings` and the extension's `3rdparty` policy; Linux `/etc/opt/chrome/policies/managed/pasteshield.json`, Windows Group Policy or the registry, macOS a configuration profile for `com.google.Chrome.extensions.ijnbemfmajeojenchanlfcjkgoaidnde`):

```json
{
  "ExtensionSettings": {
    "ijnbemfmajeojenchanlfcjkgoaidnde": {
      "installation_mode": "force_installed",
      "update_url": "https://clients2.google.com/service/update2/crx"
    }
  },
  "3rdparty": {
    "extensions": {
      "ijnbemfmajeojenchanlfcjkgoaidnde": {
        "licenseKey": "YOUR-TEAM-KEY",
        "companyDomains": ["corp.example.com"],
        "allowPasteOriginal": false
      }
    }
  }
}
```

**Microsoft Edge**: the same policies with the Edge id `ffeejigoapcghpmgmenjmkgomhljignc` and `"update_url": "https://edge.microsoft.com/extensionwebstorebase/v1/crx"`.

**Firefox** (`policies.json`; Pro rules there need each user's one-time consent to the licence check, Firefox's data-collection prompt):

```json
{
  "policies": {
    "ExtensionSettings": {
      "pasteshield@craftleaf-studio": {
        "installation_mode": "force_installed",
        "install_url": "https://addons.mozilla.org/firefox/downloads/latest/pasteshield/latest.xpi"
      }
    },
    "3rdparty": {
      "Extensions": {
        "pasteshield@craftleaf-studio": { "licenseKey": "YOUR-TEAM-KEY", "allowPasteOriginal": false }
      }
    }
  }
}
```

## Permissions

| Permission | Why |
| --- | --- |
| Content script on the supported AI chat sites only | Watch pastes into the chat input and show real values in replies. No `<all_urls>`, no `tabs`, no history. |
| Page-world script on the same sites (`page-clipboard.js`) | Pass the text of the chat's own Copy buttons to PasteShield, so it can copy real values. It holds no engine, no vault and no real value. |
| `storage` | Your switches, Pro rules, your own AI sites and licence key, plus a count of masked pastes (a number only: after the 5th, one notice links the store review page, #108), on this device (`storage.local`). |
| `activeTab` | The toolbar popup reads the address of the tab you opened it on, to say whether that tab is protected. Granted only for that tab, only when you click the button; it adds no install warning. |
| `scripting` | Pro: register the same two scripts on the AI sites you add yourself. On install, add them once to AI chat tabs that were already open (#119). |
| The supported AI chat sites as host permissions | The same sites as the content script, so the install can reach chat tabs that were already open. Chrome's install warning is unchanged. |
| Optional `https://*/*`, `http://*/*` | Pro: never granted at install; the browser asks for one site's origin when you add it, and you can revoke it at any time. |
| `https://api.gumroad.com/*` | The optional licence check, made by the background worker only when a key is saved. Firefox asks for consent first (`authenticationInfo`). |

## Build and test

```bash
npm run pack:browser   # dist/browser/{chromium,firefox}/ and dist/pasteshield-browser-<version>-<target>.zip, audited
npm run e2e:browser    # muted headless Chromium, the real extension on local fixtures of each chat page
npm run check          # unit tests (happy-dom) and the 100 % coverage gate
npm run e2e:firefox    # the packed Firefox build in muted headless Firefox (Selenium), same chat page fixtures
```

`manifest.json` is the Chromium (Chrome, Edge) manifest; the pack script derives the Firefox one (background scripts, `browser_specific_settings.gecko`, `data_collection_permissions`). Its version follows `package.json` through `node scripts/release.mjs bump`. The audit fails the build on HTML sinks, `eval`, remote scripts, broad host access, brand names in the store summary and Firefox manifest rules.

Privacy policy: <https://963239327.github.io/craftleaf-studio/extensions/pasteshield/privacy.html>

Store text, reviewer notes and screenshots: [STORE_LISTING.md](STORE_LISTING.md) and `store/`. New versions go to the stores with `npm run release:stores` (see the main README's Releasing section); [stores.json](stores.json) holds the store IDs and what each store last received. Edge Add-ons: live since 2026-12-15. Firefox Add-ons: submitted 2026-12-14, in review. Chrome Web Store: live since 2026-12-21. Every GitHub release also carries the Chromium package as `pasteshield-browser-extension-chromium.zip` for Load unpacked (`node scripts/release.mjs build`, #98).
