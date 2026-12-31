# PasteShield browser extension: store listings

The text each store shows, character for character (#65). Name and summary come from `browser-extension/manifest.json`
(`name`, `description`); the store screenshots are the PNG files in this folder (1280×800, no alpha), in file order.
`{version}` in the reviewer and certification notes becomes the version that `npm run release:stores` sends.

## Firefox Add-ons (AMO)

- Listing: https://addons.mozilla.org/en-US/firefox/addon/pasteshield/ (slug `pasteshield`, gecko id `pasteshield@craftleaf-studio`)
- Created by API v5 on 2026-12-14 with 1.2.13: status `nominated`, file `unreviewed`. Not live until the public API says `public`.
- Categories: Privacy & Security, Web Development. Licence: MIT. Requires payment: no (Pro is optional).
- Homepage: https://963239327.github.io/craftleaf-studio/extensions/pasteshield/?ref=amo
- Support: https://github.com/963239327/pasteshield-secret-sanitizer/issues
- Privacy policy page: https://963239327.github.io/craftleaf-studio/extensions/pasteshield/privacy.html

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
  so each language is a folder in `src/_locales` (en, zh_CN, ja, de since #205; the pack audit enforces them).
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

The same text for the zh_CN, ja and de listings on Chrome and Edge (#205): same claims and prices, written around the words people
search for (脱敏 / 打码, マスキング, schwärzen / maskieren). Names and summaries come from `src/_locales`; the pack audit checks their
limits. Change every language when the English text changes. Edge refuses a package until each language it declares has a
description and a logo; Chrome shows the English text in a language until its own description is saved.

<!-- chrome-description-zh_CN -->
把代码、日志或 .env 文件粘贴到 AI 聊天时，PasteShield 会自动脱敏：API 密钥、访问令牌、密码、数据库连接地址、私钥，以及邮箱地址、银行卡号等个人信息都会先打码，网站收到的只是 <OPENAI_KEY_1> 这样的占位符。

工作方式
• 支持最常用的 AI 聊天网站。
• 小提示会说明打码了什么；确实需要分享原值时，点一下“粘贴原文”即可。
• 手动键入了密钥？按 Enter 键或点发送按钮时，PasteShield 会在消息发出之前打码。
• 回复中出现占位符时，真实值以绿色显示，仅限你的屏幕。页面本身保留的仍是占位符。
• 复制回复或代码块，剪贴板里得到的是真实值，可直接用在编辑器中。
• 拖放或附加 .env、日志或配置文件，聊天收到的是带占位符的副本。
• 占位符列表只保存在标签页的内存中，关闭标签页后即清除。
• 个人信息同样打码：邮箱地址、银行卡号、IBAN 和美国社会安全号码。
• 你指定的名称：客户、同事、项目。在设置中列出（免费 3 个），每个都会变成 <NAME_1> 这样的占位符。
• 可选项：同时打码内网 IP 地址、电话号码和看似随机的令牌。

隐私
没有分析统计，没有遥测，没有远程代码。PasteShield 不会把你的文字传出你的设备。唯一的网络请求是下面所说的可选许可证验证。

付费功能（可选）
内置敏感信息类型的打码以及最多 3 个名称的打码免费。PasteShield Pro（9 美元，一次性付费）或 CraftLeaf All-Access 通行证（19 美元，一次性付费，在 Gumroad 上销售）可添加任意数量的名称、你的公司域名、你自己的自定义规则（例如工单编号或客户密钥），以及你自己的 AI 聊天网站（公司 AI 门户或自行托管的聊天）：在设置中添加网站后，浏览器只会询问是否授权访问该网站。在扩展的设置中输入许可证密钥；密钥只会为了验证而发送给 Gumroad（api.gumroad.com）。域名和自定义规则与 PasteShield VS Code 扩展中的相同。

开源（MIT）：https://github.com/963239327/pasteshield-secret-sanitizer
<!-- /chrome-description-zh_CN -->

<!-- chrome-description-ja -->
コード、ログ、.env ファイルを AI チャットに貼り付けると、PasteShield が API キー、アクセストークン、パスワード、データベース URL、秘密鍵、さらにメールアドレスやカード番号などの個人情報を自動でマスキングします。サイトに渡るのは <OPENAI_KEY_1> のようなプレースホルダーだけです。

仕組み
• 主要な AI チャットサイトで動作します。
• 小さな通知でマスキングした内容を知らせます。本当に値を共有したいときは「元のまま貼り付け」をワンクリックするだけです。
• キーを手で入力した場合も、Enter キーを押すか送信ボタンをクリックしたときに、メッセージが送信される前にマスキングします。
• 返信にプレースホルダーが含まれると、実際の値を緑色で表示します。見えるのはあなたの画面だけで、ページ自体にはプレースホルダーが残ります。
• 返信やコードブロックをコピーすると、クリップボードには実際の値が入り、そのままエディターで使えます。
• .env、ログ、設定ファイルをドロップまたは添付すると、チャットにはプレースホルダー入りのコピーが渡ります。
• プレースホルダーの一覧はタブのメモリにだけ保存され、タブを閉じると消えます。
• 個人情報もマスキングします：メールアドレス、カード番号、IBAN、米国の社会保障番号。
• 指定した名前：顧客、同僚、プロジェクト。設定に登録すると（無料で 3 件まで）、それぞれ <NAME_1> のようなプレースホルダーになります。
• オプション：プライベート IP アドレス、電話番号、ランダムに見えるトークンもマスキングできます。

プライバシー
アクセス解析、テレメトリー、リモートコードはありません。PasteShield があなたのテキストをデバイスの外に送ることはありません。ネットワーク通信は、下記の任意のライセンス確認だけです。

有料機能（任意）
標準で対応する種類の機密情報と、3 件までの名前のマスキングは無料です。PasteShield Pro（9 米ドル、買い切り）または CraftLeaf All-Access パス（19 米ドル、買い切り、Gumroad で販売）では、件数無制限の名前、会社のドメイン、独自のカスタムパターン（チケット番号や顧客キーなど）、自分の AI チャットサイト（社内の AI ポータルや自分でホストするチャット）を追加できます。設定でサイトを追加すると、ブラウザがそのサイトだけへのアクセス許可を求めます。ライセンスキーは拡張機能の設定に入力します。キーは確認のためだけに Gumroad（api.gumroad.com）へ送信されます。ドメインとパターンのルールは PasteShield の VS Code 拡張機能と同じです。

オープンソース（MIT）：https://github.com/963239327/pasteshield-secret-sanitizer
<!-- /chrome-description-ja -->

<!-- chrome-description-de -->
Fügen Sie Code, Logs oder eine .env-Datei in einen KI-Chat ein, und PasteShield schwärzt API-Keys, Zugriffstokens, Passwörter, Datenbank-URLs, private Schlüssel und personenbezogene Daten wie E-Mail-Adressen und Kartennummern: Die Website erhält stattdessen Platzhalter wie <OPENAI_KEY_1>.

So funktioniert es
• Funktioniert auf den beliebtesten KI-Chat-Websites.
• Ein kleiner Hinweis nennt, was maskiert wurde, und bietet „Original einfügen“ mit einem Klick an, wenn Sie einen Wert wirklich teilen möchten.
• Einen Schlüssel von Hand getippt? PasteShield maskiert ihn, wenn Sie die Eingabetaste drücken oder auf Senden klicken, bevor die Nachricht hinausgeht.
• Nennt eine Antwort einen Platzhalter, erscheint der echte Wert in Grün, nur auf Ihrem Bildschirm. Die Seite selbst behält den Platzhalter.
• Kopieren Sie eine Antwort oder einen Codeblock, enthält Ihre Zwischenablage die echten Werte, bereit für Ihren Editor.
• Ziehen Sie eine .env, ein Log oder eine Konfigurationsdatei hinein oder hängen Sie sie an, und der Chat erhält eine Kopie mit Platzhaltern.
• Die Liste der Platzhalter liegt im Speicher des Tabs und ist weg, wenn Sie ihn schließen.
• Auch personenbezogene Daten werden maskiert: E-Mail-Adressen, Kartennummern, IBANs und US-Sozialversicherungsnummern.
• Namen Ihrer Wahl: Kunden, Kollegen, Projekte. Tragen Sie sie in den Einstellungen ein (3 kostenlos), und jeder wird zu einem Platzhalter wie <NAME_1>.
• Optionen: auch private IP-Adressen, Telefonnummern und zufällig aussehende Tokens maskieren.

Datenschutz
Keine Analyse, keine Telemetrie, kein nachgeladener Code. PasteShield überträgt Ihren Text nie von Ihrem Gerät. Der einzige Netzwerkaufruf ist die optionale Lizenzprüfung, siehe unten.

Kostenpflichtige Funktionen (optional)
Das Maskieren der eingebauten Arten vertraulicher Werte und von bis zu 3 Namen ist kostenlos. PasteShield Pro (9 US-Dollar, einmalig) oder der CraftLeaf All-Access-Pass (19 US-Dollar, einmalig, verkauft über Gumroad) ergänzt beliebig viele Namen, Ihre Firmendomains, eigene Muster (zum Beispiel Ticketnummern oder Kundenschlüssel) und eigene KI-Chat-Websites (ein KI-Portal der Firma oder ein selbst gehosteter Chat): Sie fügen eine Website in den Einstellungen hinzu, und der Browser fragt nur nach dem Zugriff auf diese eine. Geben Sie den Lizenzschlüssel in den Einstellungen der Erweiterung ein; er wird nur zur Prüfung an Gumroad (api.gumroad.com) gesendet. Die Regeln für Domains und Muster sind dieselben wie in der PasteShield-Erweiterung für VS Code.

Open Source (MIT): https://github.com/963239327/pasteshield-secret-sanitizer
<!-- /chrome-description-de -->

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
