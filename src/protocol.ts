// Messages exchanged between the extension host and the editor webview.
// Document sync follows the @codemirror/collab model: the host is the
// authority, the webview is a client that pushes and receives updates.

export interface MarkhovConfig {
  fontSize: number;
  lineHeight: number;
  maxWidth: number;
  fontFamily: string;
  colors: 'bear' | 'vscode';
  appearance: 'auto' | 'light' | 'dark';
}

export interface WireUpdate {
  clientID: string;
  /** ChangeSet.toJSON() */
  changes: unknown;
}

export interface Resources {
  /** Webview URI of the document's folder, with a trailing slash. */
  baseUri: string | null;
  /** Webview URI of the workspace folder that contains the document, with a trailing slash. */
  workspaceUri: string | null;
}

/** A place in the document as VS Code counts it: zero-based line and UTF-16 column. */
export interface LinePosition {
  line: number;
  character: number;
}

/** Where the cursor is and which line is at the top of the view, carried between Markhov and the text editor. */
export interface ViewPosition {
  anchor: LinePosition;
  head: LinePosition;
  /** Zero-based line shown at the top of the view. */
  top: number;
}

export type HostMessage =
  | {
      type: 'init';
      text: string;
      version: number;
      config: MarkhovConfig;
      resources: Resources;
      position: ViewPosition | null;
      readOnly: boolean;
    }
  | { type: 'updates'; fromVersion: number; updates: WireUpdate[] }
  | { type: 'pushResult'; ok: boolean }
  | { type: 'reset'; text: string; version: number }
  | { type: 'config'; config: MarkhovConfig }
  | { type: 'readOnly' }
  | { type: 'revealAnchor'; anchor: string }
  | { type: 'revealLine'; line: number };

export type WebviewMessage =
  | { type: 'ready' }
  | { type: 'push'; version: number; updates: WireUpdate[] }
  | { type: 'pull'; version: number }
  | { type: 'focus'; focused: boolean }
  | { type: 'position'; position: ViewPosition }
  | { type: 'openLink'; href: string }
  | { type: 'error'; message: string };
