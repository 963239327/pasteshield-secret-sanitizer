'use strict';

// A small in-memory stand-in for the `vscode` module, enough to drive vscode-extension/extension.js in
// unit tests. Dialog answers come from queues (`answers.info`, `answers.pick`…); an answer may be a
// function that receives the dialog's arguments. Everything shown is recorded in `shown`.

var fs = require('node:fs');
var Module = require('node:module');
var path = require('node:path');

var EXTENSION_PATH = path.join(__dirname, '..', '..', 'vscode-extension', 'extension.js');

function Range(start, end) {
  this.start = start;
  this.end = end;
  this.isEmpty = start === end;
}

/** A text editor over a string; positions are plain offsets. */
function createEditor(text, selection, opts) {
  var doc = {
    fileName: (opts && opts.fileName) || 'Untitled-1',
    text: text,
    getText: function (range) {
      return range ? doc.text.slice(range.start, range.end) : doc.text;
    },
    positionAt: function (offset) {
      return offset;
    }
  };
  var editor = {
    document: doc,
    decorations: null,
    visibleRanges: (opts && opts.visibleRanges) || [],
    setDecorations: function (type, ranges) { editor.decorations = ranges; },
    selection: selection ? new Range(selection[0], selection[1]) : new Range(0, 0),
    edit: async function (callback) {
      callback({
        replace: function (range, value) {
          doc.text = doc.text.slice(0, range.start) + value + doc.text.slice(range.end);
          if (!(opts && opts.keepSelection)) editor.selection = new Range(range.start, range.start + value.length);
        }
      });
      return true;
    }
  };
  return editor;
}

function createVscode(setup) {
  setup = setup || {};
  var answers = Object.assign({ info: [], warning: [], error: [], input: [], pick: [] }, setup.answers);
  var shown = { info: [], warning: [], error: [], external: [], documents: [], picks: [], inputs: [], terminals: [] };
  var commands = {};
  var contexts = {};
  var hoverProviders = [];
  var clipboard = { text: setup.clipboard || '' };
  var config = setup.config || {};
  var workspaceConfig = setup.workspaceConfig || {};
  var configListeners = [];
  var docListeners = { open: [], save: [] };
  var editorListeners = { visible: [], ranges: [], change: [] };

  function answer(queue, args) {
    var next = answers[queue].shift();
    return typeof next === 'function' ? next.apply(null, args) : next;
  }
  function dialog(kind) {
    return async function () {
      var args = Array.prototype.slice.call(arguments);
      shown[kind].push(args[0]);
      return answer(kind, args);
    };
  }

  var vscode = {
    contexts: contexts,
    shown: shown,
    answers: answers,
    commands: {
      registerCommand: function (id, fn) {
        commands[id] = fn;
        return { id: id };
      },
      executeCommand: function (id) {
        if (id === 'setContext') { contexts[arguments[1]] = arguments[2]; return Promise.resolve(); }
        return commands[id].apply(null, Array.prototype.slice.call(arguments, 1));
      }
    },
    run: function (id) {
      return commands[id].apply(null, Array.prototype.slice.call(arguments, 1));
    },
    hoverProviders: hoverProviders,
    clipboard: clipboard,
    env: {
      uriScheme: setup.uriScheme,
      clipboard: {
        readText: async function () { return clipboard.text; },
        writeText: async function (value) { clipboard.text = value; }
      },
      openExternal: async function (uri) {
        shown.external.push(uri.value);
        return true;
      }
    },
    Uri: {
      parse: function (value) { return { value: value }; },
      file: function (p) { return { fsPath: p, scheme: 'file' }; }
    },
    Range: Range,
    RelativePattern: function (base, pattern) {
      this.base = base;
      this.pattern = pattern;
    },
    MarkdownString: function (value) { this.value = value; },
    Hover: function (contents, range) {
      this.contents = contents;
      this.range = range;
    },
    StatusBarAlignment: { Left: 1, Right: 2 },
    ThemeColor: function (id) { this.id = id; },
    languages: {
      registerHoverProvider: function (selector, provider) {
        hoverProviders.push(provider);
        return { hover: true };
      }
    },
    pasteProviders: [],
    window: {
      activeTextEditor: setup.editor,
      visibleTextEditors: setup.visibleEditors || [],
      decorationTypes: [],
      createTextEditorDecorationType: function (options) {
        var type = { options: options, dispose: function () {} };
        vscode.window.decorationTypes.push(type);
        return type;
      },
      onDidChangeVisibleTextEditors: function (listener) {
        editorListeners.visible.push(listener);
        return { visible: true };
      },
      onDidChangeTextEditorVisibleRanges: function (listener) {
        editorListeners.ranges.push(listener);
        return { ranges: true };
      },
      statusBar: null,
      createStatusBarItem: function () {
        var item = { visible: false, show: function () { item.visible = true; } };
        vscode.window.statusBar = item;
        return item;
      },
      showInformationMessage: dialog('info'),
      showWarningMessage: dialog('warning'),
      showErrorMessage: dialog('error'),
      showInputBox: async function (options) {
        shown.inputs.push(options);
        return answer('input', [options]);
      },
      showQuickPick: async function (items, options) {
        shown.picks.push({ items: items, options: options });
        return answer('pick', [items, options]);
      },
      createTerminal: function (options) {
        var terminal = { options: options, shown: false, sent: [] };
        terminal.show = function () { terminal.shown = true; };
        terminal.sendText = function (text) { terminal.sent.push(text); };
        shown.terminals.push(terminal);
        return terminal;
      },
      showTextDocument: async function (doc) {
        shown.documents.push(doc);
      }
    },
    workspace: {
      workspaceFolders: setup.workspaceFolders,
      textDocuments: setup.textDocuments || [],
      getConfiguration: function (section) {
        return {
          get: function (key, fallback) {
            if (Object.prototype.hasOwnProperty.call(workspaceConfig, key)) return workspaceConfig[key];
            return Object.prototype.hasOwnProperty.call(config, key) ? config[key] : fallback;
          },
          inspect: function (key) {
            return { key: section + '.' + key, globalValue: config[key], workspaceValue: workspaceConfig[key] };
          },
          update: async function (key, value, target) {
            (target === vscode.ConfigurationTarget.Workspace ? workspaceConfig : config)[key] = value;
            vscode.configUpdates.push({ key: key, value: value, target: target });
            vscode.changeConfig(section + '.' + key);
          }
        };
      },
      onDidChangeConfiguration: function (listener) {
        configListeners.push(listener);
        return { config: true };
      },
      onDidChangeTextDocument: function (listener) {
        editorListeners.change.push(listener);
        return { change: true };
      },
      onDidOpenTextDocument: function (listener) {
        docListeners.open.push(listener);
        return { open: true };
      },
      onDidSaveTextDocument: function (listener) {
        docListeners.save.push(listener);
        return { save: true };
      },
      findFiles: async function (pattern, exclude, max) {
        return setup.findFiles ? setup.findFiles(pattern, exclude, max) : [];
      },
      fs: {
        readFile: async function (uri) {
          return new Uint8Array(fs.readFileSync(uri.fsPath));
        }
      },
      openTextDocument: async function (arg) {
        if (typeof arg === 'string') return { path: arg, content: fs.readFileSync(arg, 'utf8') };
        return arg.fsPath ? createEditor(fs.readFileSync(arg.fsPath, 'utf8')).document : arg;
      }
    }
  };
  vscode.ConfigurationTarget = { Global: 1, Workspace: 2 };
  /** Tells the extension a document was opened ('open') or saved ('save'). */
  vscode.fireDocument = function (kind, doc) {
    return Promise.all(docListeners[kind].map(function (listener) { return listener(doc); }));
  };
  /** Tells the extension the visible editors changed ('visible'), an editor scrolled ('ranges') or a document was edited ('change'). */
  vscode.fireEditor = function (kind, arg) {
    editorListeners[kind].forEach(function (listener) { listener(arg); });
  };
  vscode.configUpdates = [];
  /** Sets a setting the way the Settings editor does and tells the listeners. */
  vscode.changeConfig = function (fullKey, value) {
    if (arguments.length > 1) config[fullKey.replace(/^pasteshield\./, '')] = value;
    configListeners.forEach(function (listener) {
      listener({ affectsConfiguration: function (name) { return name === fullKey || fullKey.indexOf(name + '.') === 0; } });
    });
  };
  // The paste API of VS Code 1.97+, only when a test asks for it (Cursor and older hosts lack it).
  if (setup.pasteApi) {
    var Kind = function (value) { this.value = value; };
    Kind.prototype.append = function () { return new Kind([this.value].concat(Array.prototype.slice.call(arguments)).join('.')); };
    Kind.Text = new Kind('text');
    vscode.DocumentDropOrPasteEditKind = Kind;
    vscode.DocumentPasteEdit = function (insertText, title, kind) {
      this.insertText = insertText;
      this.title = title;
      this.kind = kind;
    };
    vscode.languages.registerDocumentPasteEditProvider = function (selector, provider, metadata) {
      vscode.pasteProviders.push({ selector: selector, provider: provider, metadata: metadata });
      return { paste: true };
    };
  }
  // The chat API of VS Code 1.90+, only when a test asks for it.
  if (setup.chatApi) {
    vscode.chatParticipants = {};
    vscode.chat = {
      createChatParticipant: function (id, handler) {
        vscode.chatParticipants[id] = handler;
        return { participant: id };
      }
    };
    vscode.lm = {
      selectChatModels: async function (selector) {
        vscode.modelSelectors = (vscode.modelSelectors || []).concat([selector]);
        return setup.chatModels || [];
      }
    };
    vscode.LanguageModelChatMessage = {
      User: function (content) { return { role: 'user', content: content }; },
      Assistant: function (content) { return { role: 'assistant', content: content }; }
    };
  }
  return vscode;
}

/** A fake chat model that records what it was sent and streams `chunks` back. */
function createChatModel(chunks) {
  var model = {
    sent: [],
    sendRequest: async function (messages) {
      model.sent.push(messages);
      return {
        text: (async function* () {
          for (var i = 0; i < chunks.length; i++) yield chunks[i];
        })()
      };
    }
  };
  return model;
}

/** Collects what a chat handler streams. */
function createChatStream() {
  var stream = { text: '', buttons: [], markdown: function (value) { stream.text += value; }, button: function (b) { stream.buttons.push(b); } };
  return stream;
}

/** A fresh copy of extension.js that sees `vscode` as its `vscode` module. */
function loadExtension(vscode) {
  var realLoad = Module._load;
  var previous = require.cache[EXTENSION_PATH];
  delete require.cache[EXTENSION_PATH];
  Module._load = function (request) {
    if (request === 'vscode') return vscode;
    return realLoad.apply(this, arguments);
  };
  try {
    return require(EXTENSION_PATH);
  } finally {
    Module._load = realLoad;
    if (previous) require.cache[EXTENSION_PATH] = previous;
    else delete require.cache[EXTENSION_PATH];
  }
}

/** `secrets` seeds SecretStorage; `failSecrets` makes every keychain call reject. */
function createContext(globalState, secrets, failSecrets) {
  var store = new Map(Object.entries(globalState || {}));
  var secretStore = new Map(Object.entries(secrets || {}));
  function keychain(fn) {
    return async function () {
      if (failSecrets) throw new Error('keychain locked');
      return fn.apply(null, arguments);
    };
  }
  return {
    store: store,
    secretStore: secretStore,
    subscriptions: [],
    secrets: {
      get: keychain(function (key) { return secretStore.get(key); }),
      store: keychain(function (key, value) { secretStore.set(key, value); }),
      delete: keychain(function (key) { secretStore.delete(key); })
    },
    globalState: {
      get: function (key, fallback) { return store.has(key) ? store.get(key) : fallback; },
      update: async function (key, value) { store.set(key, value); }
    }
  };
}

/** Lets pending promise callbacks (license checks started by activate) run. */
function settle() {
  return new Promise(function (resolve) { setImmediate(resolve); });
}

module.exports = {
  EXTENSION_PATH: EXTENSION_PATH,
  Range: Range,
  createEditor: createEditor,
  createVscode: createVscode,
  createContext: createContext,
  createChatModel: createChatModel,
  createChatStream: createChatStream,
  loadExtension: loadExtension,
  settle: settle
};
