import { Text } from '@codemirror/state';
import * as vscode from 'vscode';
import { type Authority, normalizeEol } from './authority';
import { classify, closestBase, diffToChanges, mergeWithConflicts } from './diff';
import type { HostMessage } from './protocol';

/** How many of our own saves are recognized when their watcher events come in late. */
const SAVES = 3;
/** How many texts known to have been in the file are kept as possible bases of an outside write. */
const DISK_TEXTS = 10;
/** Lets a burst of watcher events (atomic writes, several edits in a row) settle before the file is read. */
const SETTLE_MS = 100;
/** VS Code reloads a clean document by itself; this is how long it gets before the file is looked at again. */
const RECHECK_MS = 500;

interface Client {
  panel: vscode.WebviewPanel;
  authority: Authority;
  post: (message: HostMessage) => void;
  focused: boolean;
}

/** Keeps the last `size` distinct texts, newest last. */
function keep(list: string[], text: string, size: number): void {
  const index = list.indexOf(text);
  if (index >= 0) list.splice(index, 1);
  list.push(text);
  if (list.length > size) list.shift();
}

/**
 * Keeps a document that has unsaved edits in step with its file. VS Code
 * does not load a file that changes on disk while the document is dirty,
 * and the next save then fails because the file is newer, so an agent's
 * edit made between typing and auto save never shows up. This merges such a
 * change into the document, keeping the unsaved edits.
 */
export class DiskSync implements vscode.Disposable {
  private readonly clients = new Set<Client>();
  /** Texts our own saves wrote, so their watcher events are not taken for outside writes. */
  private readonly saved: string[] = [];
  /** Texts known to have been in the file, the candidates for what an outside write started from. */
  private readonly onDisk: string[] = [];
  private readonly subscriptions: vscode.Disposable[] = [];
  /** The file's text as last seen on disk; undefined while the sync is off. */
  private lastDisk: string | undefined;
  /** Set when a merged change is in the document but VS Code still expects the old file, so saving would ask. */
  private stale = false;
  private timer: ReturnType<typeof setTimeout> | undefined;
  private checking = false;
  private rechecked = false;

  constructor(
    private readonly document: vscode.TextDocument,
    private readonly viewType: string,
  ) {
    if (document.uri.scheme !== 'file') return;
    const folder = vscode.Uri.joinPath(document.uri, '..');
    const watcher = vscode.workspace.createFileSystemWatcher(new vscode.RelativePattern(folder, '*'), false, false, true);
    const changed = (uri: vscode.Uri) => {
      if (uri.toString() !== document.uri.toString()) return;
      this.rechecked = false;
      this.schedule(SETTLE_MS);
    };
    this.subscriptions.push(
      watcher,
      watcher.onDidChange(changed),
      watcher.onDidCreate(changed),
      // The text about to be written, in case its watcher event beats the end of the save.
      vscode.workspace.onWillSaveTextDocument((event) => {
        if (event.document === document) keep(this.saved, this.text(), SAVES);
      }),
      vscode.workspace.onDidSaveTextDocument((saved) => {
        if (saved !== document) return;
        this.stale = false;
        const text = this.text();
        keep(this.saved, text, SAVES);
        keep(this.onDisk, text, DISK_TEXTS);
      }),
    );
    void this.start();
  }

  attach(panel: vscode.WebviewPanel, authority: Authority, post: (message: HostMessage) => void): vscode.Disposable {
    const client: Client = { panel, authority, post, focused: false };
    this.clients.add(client);
    return { dispose: () => this.clients.delete(client) };
  }

  get attached(): number {
    return this.clients.size;
  }

  /** The webview reports where keyboard focus is; a focused Markhov editor is what revert acts on. */
  setFocused(panel: vscode.WebviewPanel, focused: boolean): void {
    for (const client of this.clients) if (client.panel === panel) client.focused = focused;
    if (focused && this.stale) void this.settle((current) => ({ text: current, conflicts: [] }));
  }

  dispose(): void {
    clearTimeout(this.timer);
    this.subscriptions.forEach((s) => s.dispose());
  }

  private text(): string {
    return normalizeEol(this.document.getText());
  }

  private async start(): Promise<void> {
    const disk = await this.read();
    // Only a file that decodes to the document's own text can be compared; other encodings are left to VS Code.
    if (disk === undefined || (!this.document.isDirty && disk !== this.text())) return;
    this.lastDisk = disk;
    keep(this.onDisk, disk, DISK_TEXTS);
  }

  private async read(): Promise<string | undefined> {
    try {
      const bytes = await vscode.workspace.fs.readFile(this.document.uri);
      return normalizeEol(new TextDecoder('utf-8', { fatal: true }).decode(bytes));
    } catch {
      return undefined;
    }
  }

  private schedule(ms: number): void {
    clearTimeout(this.timer);
    this.timer = setTimeout(() => void this.check(), ms);
  }

  private async check(): Promise<void> {
    if (this.lastDisk === undefined) return;
    if (this.checking) return this.schedule(SETTLE_MS);
    this.checking = true;
    try {
      const disk = await this.read();
      if (disk === undefined) return;
      const current = this.text();
      switch (classify(disk, current, this.document.isDirty, this.saved)) {
        case 'same':
          this.stale = false;
          this.lastDisk = disk;
          keep(this.onDisk, disk, DISK_TEXTS);
          break;
        case 'ours':
          this.lastDisk = disk;
          keep(this.onDisk, disk, DISK_TEXTS);
          break;
        case 'reloading':
          // If typing made the document dirty before VS Code got to it, the reload was skipped; look once more.
          if (!this.rechecked) {
            this.rechecked = true;
            this.schedule(RECHECK_MS);
          }
          return;
        case 'outside': {
          const base = closestBase(disk, [this.lastDisk, ...this.onDisk]) ?? this.lastDisk;
          this.lastDisk = disk;
          keep(this.onDisk, disk, DISK_TEXTS);
          const conflicts = await this.settle((now) => mergeWithConflicts(base, now, disk), disk);
          if (conflicts.length) this.reportConflicts(conflicts);
          break;
        }
      }
      this.rechecked = false;
    } finally {
      this.checking = false;
    }
  }

  /**
   * Puts the text `build` makes from the document into it, with the pushes
   * of every Markhov editor of the document held so no keystroke lands in
   * between. When a Markhov editor for the document has focus, the document
   * is first reverted to the file, so VS Code knows the new file and saves
   * without a conflict. Otherwise the text waits in the document and VS Code
   * asks on save, where Overwrite keeps both sides. Resolves with the lines
   * where both sides changed the same text.
   */
  private async settle(
    build: (current: string) => { text: string; conflicts: number[] },
    disk = this.lastDisk,
  ): Promise<number[]> {
    const clients = [...this.clients];
    if (!clients.length) return [];
    const releases = await Promise.all(clients.map((client) => client.authority.pause()));
    try {
      const before = this.text();
      let { text: target, conflicts } = build(before);
      let reverted = false;
      if (this.canRevert()) {
        await this.revert();
        reverted = !this.document.isDirty;
        // The file may have changed again since it was read; take that change in too.
        const loaded = this.text();
        if (loaded !== before) ({ text: target, conflicts } = mergeWithConflicts(disk ?? before, target, loaded));
      }
      await this.replace(target);
      this.stale = !reverted && this.document.isDirty;
      return conflicts;
    } finally {
      releases.forEach((release) => release());
    }
  }

  /** Revert acts on the active editor, so it is only used when that is certainly this document in Markhov. */
  private canRevert(): boolean {
    const input = vscode.window.tabGroups.activeTabGroup.activeTab?.input;
    const active =
      input instanceof vscode.TabInputCustom &&
      input.viewType === this.viewType &&
      input.uri.toString() === this.document.uri.toString();
    return active && [...this.clients].some((c) => c.focused && c.panel.active);
  }

  /**
   * Runs File: Revert File, which acts on whatever editor is active when VS
   * Code gets to it. Should the user switch tabs in those milliseconds, the
   * unsaved text of any other document it reverted is put back.
   */
  private async revert(): Promise<void> {
    const others = vscode.workspace.textDocuments
      .filter((doc) => doc !== this.document && doc.isDirty)
      .map((doc) => ({ doc, text: doc.getText() }));
    await vscode.commands.executeCommand('workbench.action.files.revert');
    for (const { doc, text } of others) {
      if (doc.isDirty || doc.isClosed || doc.getText() === text) continue;
      const edit = new vscode.WorkspaceEdit();
      edit.replace(doc.uri, new vscode.Range(doc.positionAt(0), doc.positionAt(doc.getText().length)), text);
      await vscode.workspace.applyEdit(edit);
    }
  }

  private reportConflicts(lines: number[]): void {
    const name = this.document.uri.path.split('/').pop() ?? '';
    const where = lines.length === 1 ? `line ${lines[0]}` : `lines ${lines.slice(0, 5).join(', ')}${lines.length > 5 ? ' and more' : ''}`;
    const show = 'Show';
    void vscode.window
      .showWarningMessage(
        `Your unsaved edits and a change made to ${name} outside the editor both changed ${where}. Markhov kept both versions there.`,
        show,
      )
      .then((choice) => {
        if (choice !== show) return;
        const clients = [...this.clients];
        const client = clients.find((c) => c.panel.active) ?? clients[0];
        if (!client) return;
        client.panel.reveal(client.panel.viewColumn);
        client.post({ type: 'revealLine', line: lines[0] - 1 });
      });
  }

  private async replace(target: string): Promise<void> {
    for (let attempt = 0; attempt < 3; attempt++) {
      const current = this.text();
      if (current === target) return;
      const doc = Text.of(current.split('\n'));
      const position = (offset: number) => {
        const line = doc.lineAt(offset);
        return new vscode.Position(line.number - 1, offset - line.from);
      };
      const edit = new vscode.WorkspaceEdit();
      diffToChanges(current, target).iterChanges((fromA, toA, _fromB, _toB, inserted) => {
        edit.replace(this.document.uri, new vscode.Range(position(fromA), position(toA)), inserted.toString());
      });
      // Fails when the document changed in the meantime; the edit is then worked out again.
      if (await vscode.workspace.applyEdit(edit)) return;
    }
  }
}
