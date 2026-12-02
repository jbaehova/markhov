import { randomBytes } from 'node:crypto';
import * as vscode from 'vscode';
import { Authority } from './authority';
import { DiskSync } from './diskSync';
import { type Width, WIDTHS } from './menu';
import type { HostMessage, MarkhovConfig, Resources, ViewPosition, WebviewMessage } from './protocol';

export const VIEW_TYPE = 'markhov.editor';

/** The longest a save waits for keystrokes that are still on their way into the document. */
const FLUSH_MS = 1000;
/** Most errors kept for the integration tests; the Output panel has them all. */
const MAX_ERRORS = 100;
/** Documents whose cursor and scroll position are remembered across window reloads. */
const MAX_POSITIONS = 200;
const POSITIONS_KEY = 'markhov.positions';

/** What the webviews reported, for the Output panel and the integration tests. */
export const diagnostics = { ready: 0, errors: [] as string[] };
let output: vscode.OutputChannel | undefined;

function reportError(message: string): void {
  diagnostics.errors.push(message);
  if (diagnostics.errors.length > MAX_ERRORS) diagnostics.errors.shift();
  output ??= vscode.window.createOutputChannel('Markhov');
  output.appendLine(`[webview] ${message}`);
}

export function readConfig(): MarkhovConfig {
  const config = vscode.workspace.getConfiguration('markhov');
  return {
    fontSize: config.get('fontSize', 16),
    lineHeight: config.get('lineHeight', 1.65),
    maxWidth: WIDTHS[config.get<Width>('width', 'medium')] ?? WIDTHS.medium,
    fontFamily: config.get('fontFamily', ''),
    colors: config.get('colors', 'bear'),
    appearance: config.get('appearance', 'auto'),
  };
}

function dirname(uri: vscode.Uri): vscode.Uri {
  const index = uri.path.lastIndexOf('/');
  return uri.with({ path: index > 0 ? uri.path.slice(0, index) : '/' });
}

/** A URL scheme such as `https:`. A single letter is a Windows drive (`C:\`), not a scheme. */
export function hasScheme(href: string): boolean {
  return /^[a-z][a-z0-9+.-]+:/i.test(href);
}

/** Schemes opened without asking. `file:` links open inside VS Code. */
const SAFE_SCHEMES = new Set(['http', 'https', 'mailto']);
/** Schemes never opened from a document: they run commands rather than show something. */
const BLOCKED_SCHEMES = new Set(['command', 'javascript', 'data', 'vbscript']);

/** Whether a file can be written, so Markhov does not let you type into one that cannot be saved. */
async function isReadOnly(uri: vscode.Uri): Promise<boolean> {
  if (vscode.workspace.fs.isWritableFileSystem(uri.scheme) === false) return true;
  if (uri.scheme === 'untitled') return false;
  try {
    const stat = await vscode.workspace.fs.stat(uri);
    return ((stat.permissions ?? 0) & vscode.FilePermission.Readonly) !== 0;
  } catch {
    return false;
  }
}

interface PanelState {
  /** The document the panel shows. */
  key: string;
  post: (message: HostMessage) => void;
  /** Whether the webview has asked for the document and can take messages. */
  ready: boolean;
}

export class MarkhovEditorProvider implements vscode.CustomTextEditorProvider {
  /** The panels this extension host serves. */
  private readonly panels = new Map<vscode.WebviewPanel, PanelState>();
  /** One per document open in Markhov, shared by its panels. */
  private readonly disks = new Map<string, DiskSync>();
  /** Last cursor and scroll position per document, from Markhov or the text editor. */
  private readonly positions: Map<string, ViewPosition>;
  /** Heading anchors to scroll to once a document's Markhov editor is ready, from links like `other.md#setup`. */
  private readonly pendingAnchors = new Map<string, string>();
  private saveTimer: ReturnType<typeof setTimeout> | undefined;

  constructor(private readonly context: vscode.ExtensionContext) {
    const stored = context.workspaceState.get<Record<string, ViewPosition>>(POSITIONS_KEY, {});
    this.positions = new Map(Object.entries(stored));
  }

  /** Whether a panel of this extension host shows `uri` in the given editor column. */
  serves(uri: vscode.Uri, viewColumn: vscode.ViewColumn): boolean {
    const key = uri.toString();
    for (const [panel, state] of this.panels) {
      if (state.key === key && (panel.viewColumn === undefined || panel.viewColumn === viewColumn)) return true;
    }
    return false;
  }

  position(uri: vscode.Uri): ViewPosition | undefined {
    return this.positions.get(uri.toString());
  }

  rememberPosition(uri: vscode.Uri, position: ViewPosition): void {
    const key = uri.toString();
    // Most recently used last, so the oldest go first once there are too many.
    this.positions.delete(key);
    this.positions.set(key, position);
    while (this.positions.size > MAX_POSITIONS) this.positions.delete(this.positions.keys().next().value!);
    clearTimeout(this.saveTimer);
    this.saveTimer = setTimeout(
      () => void this.context.workspaceState.update(POSITIONS_KEY, Object.fromEntries(this.positions)),
      1000,
    );
  }

  async resolveCustomTextEditor(document: vscode.TextDocument, panel: vscode.WebviewPanel): Promise<void> {
    const key = document.uri.toString();
    const webview = panel.webview;
    const post = (message: HostMessage) => void webview.postMessage(message);
    const state: PanelState = { key, post, ready: false };
    this.panels.set(panel, state);
    const folder = document.uri.scheme === 'untitled' ? undefined : dirname(document.uri);
    const workspaceFolder = vscode.workspace.getWorkspaceFolder(document.uri);
    const distUri = vscode.Uri.joinPath(this.context.extensionUri, 'dist', 'webview');

    webview.options = {
      enableScripts: true,
      localResourceRoots: [
        distUri,
        ...(folder ? [folder] : []),
        ...(vscode.workspace.workspaceFolders ?? []).map((f) => f.uri),
      ],
    };
    webview.html = this.html(webview, distUri);

    let readOnly = false;
    const checkedReadOnly = isReadOnly(document.uri).then((value) => {
      readOnly ||= value;
    });
    const authority = new Authority(
      {
        getText: () => document.getText(),
        apply: async (edits) => {
          const edit = new vscode.WorkspaceEdit();
          for (const { from, to, text } of edits) {
            edit.replace(
              document.uri,
              new vscode.Range(from.line, from.character, to.line, to.character),
              text,
            );
          }
          const ok = await vscode.workspace.applyEdit(edit);
          // VS Code turns down edits to a read-only file; stop editing instead of undoing every keystroke.
          if (!ok && !readOnly) {
            readOnly = true;
            post({ type: 'readOnly' });
          }
          return ok;
        },
      },
      post,
    );

    let disk = this.disks.get(key);
    if (!disk) this.disks.set(key, (disk = new DiskSync(document, VIEW_TYPE)));
    const detach = disk.attach(panel, authority, post);

    const resources: Resources = {
      baseUri: folder ? `${webview.asWebviewUri(folder).toString()}/` : null,
      workspaceUri: workspaceFolder ? `${webview.asWebviewUri(workspaceFolder.uri).toString()}/` : null,
    };

    const subscriptions = [
      vscode.workspace.onDidChangeTextDocument((event) => {
        if (event.document.uri.toString() === key) authority.documentChanged();
      }),
      // Cmd+S right after a keystroke: the save waits until the keystroke is in the document.
      vscode.workspace.onWillSaveTextDocument((event) => {
        if (event.document.uri.toString() !== key) return;
        // Capped, so a stuck edit cannot hold the save up.
        event.waitUntil(Promise.race([authority.flushed(), new Promise((resolve) => setTimeout(resolve, FLUSH_MS))]));
      }),
      vscode.workspace.onDidChangeConfiguration((event) => {
        if (event.affectsConfiguration('markhov')) post({ type: 'config', config: readConfig() });
      }),
      webview.onDidReceiveMessage(async (message: WebviewMessage) => {
        switch (message.type) {
          case 'ready': {
            diagnostics.ready++;
            await checkedReadOnly;
            post({
              type: 'init',
              text: authority.text,
              version: authority.version,
              config: readConfig(),
              resources,
              position: this.position(document.uri) ?? null,
              readOnly,
            });
            state.ready = true;
            const anchor = this.pendingAnchors.get(key);
            if (anchor !== undefined) {
              this.pendingAnchors.delete(key);
              post({ type: 'revealAnchor', anchor });
            }
            break;
          }
          case 'push':
            authority.push(message.version, message.updates);
            break;
          case 'pull':
            authority.pull(message.version);
            break;
          case 'focus':
            disk.setFocused(panel, message.focused);
            break;
          case 'position':
            this.rememberPosition(document.uri, message.position);
            break;
          case 'openLink':
            void this.openLink(message.href, folder);
            break;
          case 'error':
            reportError(message.message);
            break;
        }
      }),
    ];
    panel.onDidDispose(() => {
      this.panels.delete(panel);
      subscriptions.forEach((s) => s.dispose());
      detach.dispose();
      if (!disk.attached) {
        disk.dispose();
        this.disks.delete(key);
      }
    });
  }

  private async openLink(href: string, folder: vscode.Uri | undefined): Promise<void> {
    if (hasScheme(href)) {
      const uri = vscode.Uri.parse(href);
      const scheme = uri.scheme.toLowerCase();
      if (scheme === 'file') {
        await vscode.commands.executeCommand('vscode.open', uri);
      } else if (SAFE_SCHEMES.has(scheme)) {
        await vscode.env.openExternal(uri);
      } else if (BLOCKED_SCHEMES.has(scheme)) {
        void vscode.window.showWarningMessage(`Markhov does not open ${scheme}: links.`);
      } else {
        const open = 'Open';
        const choice = await vscode.window.showWarningMessage(
          `Open this ${scheme}: link?`,
          { modal: true, detail: href },
          open,
        );
        if (choice === open) await vscode.env.openExternal(uri);
      }
      return;
    }
    const hash = href.indexOf('#');
    const path = hash >= 0 ? href.slice(0, hash) : href;
    const anchor = hash >= 0 ? href.slice(hash + 1) : '';
    let decoded = path;
    try {
      decoded = decodeURIComponent(path);
    } catch {
      // Keep the raw path when it is not valid percent-encoding.
    }
    let target: vscode.Uri;
    if (/^[a-z]:[\\/]/i.test(decoded) || decoded.startsWith('\\\\')) {
      target = vscode.Uri.file(decoded);
    } else if (!folder) {
      return;
    } else if (decoded.startsWith('/')) {
      target = vscode.Uri.joinPath(vscode.workspace.getWorkspaceFolder(folder)?.uri ?? folder.with({ path: '/' }), decoded);
    } else {
      target = vscode.Uri.joinPath(folder, decoded);
    }
    if (/\.(md|markdown)$/i.test(target.path)) {
      const key = target.toString();
      if (anchor) this.pendingAnchors.set(key, anchor);
      await vscode.commands.executeCommand('vscode.openWith', target, VIEW_TYPE);
      // An editor that was already open is just brought forward, so it is told here.
      if (!anchor) return;
      for (const state of this.panels.values()) {
        if (state.key !== key || !state.ready) continue;
        state.post({ type: 'revealAnchor', anchor });
        this.pendingAnchors.delete(key);
      }
    } else {
      await vscode.commands.executeCommand('vscode.open', target);
    }
  }

  private html(webview: vscode.Webview, distUri: vscode.Uri): string {
    const nonce = randomBytes(16).toString('hex');
    const script = webview.asWebviewUri(vscode.Uri.joinPath(distUri, 'main.js'));
    const style = webview.asWebviewUri(vscode.Uri.joinPath(distUri, 'main.css'));
    const csp = [
      "default-src 'none'",
      `img-src ${webview.cspSource} https: http: data: blob:`,
      `style-src ${webview.cspSource} 'unsafe-inline'`,
      `font-src ${webview.cspSource}`,
      `script-src 'nonce-${nonce}' ${webview.cspSource}`,
    ].join('; ');
    return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="UTF-8">
<meta http-equiv="Content-Security-Policy" content="${csp}">
<meta name="viewport" content="width=device-width, initial-scale=1.0">
<link rel="stylesheet" href="${style}">
</head>
<body>
<div id="root"></div>
<script type="module" nonce="${nonce}" src="${script}"></script>
</body>
</html>`;
  }
}
