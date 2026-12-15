# PasteShield browser extension

Masks API keys, tokens, passwords and other secrets when you paste into an AI chat page, using the same `sanitizer-core.js` as the VS Code extension, CLI and MCP server ([#65](https://github.com/963239327/pasteshield-secret-sanitizer/issues/65)).

- **On paste** into a chat input, the page receives `<OPENAI_KEY_1>`-style placeholders instead of the secret. A notice says what was masked and offers **Paste original** for when you really mean to send it. It stays open while focused or under the pointer; Escape closes it and returns focus to the input.
- **In replies**, placeholders this tab created show their real value on your screen only: the value is drawn over the placeholder by an overlay the extension owns (a closed shadow root), while the page's own text and elements stay untouched, so the value is never sent back to the site and chat apps keep rendering normally. Placeholders split by syntax highlighting are shown too.
- **Pro rules** (company domains, custom `LABEL::regex` patterns) unlock with the same Gumroad licence key as the VS Code extension (PasteShield Pro or CraftLeaf All-Access). If Gumroad can't be reached, the next paste waits a few seconds for a new check, and a notice says when your custom rules are off.
- The vault lives in each tab's memory and is gone when the tab closes. No analytics, no remote code.

## Permissions

| Permission | Why |
| --- | --- |
| Content script on the supported AI chat sites only | Watch pastes into the chat input and show real values in replies. No `<all_urls>`, no `tabs`, no history. |
| `storage` | Your switches, Pro rules and licence key, on this device (`storage.local`). |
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

Store text, reviewer notes and screenshots: [STORE_LISTING.md](STORE_LISTING.md) and `store/`. New versions go to the stores with `npm run release:stores` (see the main README's Releasing section); [stores.json](stores.json) holds the store IDs and what each store last received. Firefox Add-ons: submitted 2026-12-14, in review. Edge Add-ons: submitted 2026-12-14, in review. Chrome Web Store: complete draft, waiting for a higher publish limit.
