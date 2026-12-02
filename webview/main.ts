import './theme.css';
import { defaultKeymap, history, historyKeymap, indentWithTab } from '@codemirror/commands';
import { markdown, markdownLanguage } from '@codemirror/lang-markdown';
import { syntaxHighlighting } from '@codemirror/language';
import { languages } from '@codemirror/language-data';
import { search, searchKeymap } from '@codemirror/search';
import { Compartment, EditorSelection, EditorState, type Extension, Prec } from '@codemirror/state';
import { drawSelection, dropCursor, EditorView, keymap } from '@codemirror/view';
import type { LinePosition, MarkhovConfig, Resources, ViewPosition } from '../src/protocol';
import { formattingKeymap } from './commands';
import { Frontmatter } from './frontmatter';
import { codeHighlight } from './highlight';
import { onHostMessage, post } from './host';
import { linkHandling, revealLine, scrollToAnchor, trackModifier } from './links';
import {
  breakListItem,
  continueListItem,
  deleteEmptyListItem,
  EmptyListItems,
  exitEmptyListItem,
  listMarkerInput,
} from './lists';
import { livePreview } from './livePreview';
import { focusTracking, refresh, resourcesFacet } from './state';
import { SyncClient } from './sync';
import { tableField } from './tables';

const root = document.getElementById('root')!;
const sync = new SyncClient();
let view: EditorView | null = null;
let resources: Resources = { baseUri: null, workspaceUri: null };

/**
 * Editing pauses while the host does not answer, so nothing is typed that
 * would never reach the file, and stays off for a file that cannot be written.
 */
const editing = new Compartment();
const paused = [EditorState.readOnly.of(true), EditorView.editable.of(false)];
let connected = true;
let readOnly = false;

const notice = document.createElement('div');
notice.className = 'mh-notice';
notice.hidden = true;
document.body.append(notice);

const editable = () => connected && !readOnly;

function updateEditing(): void {
  const text = !connected
    ? `Markhov lost its connection to VS Code, so editing is paused. Press ${
        /Mac/.test(navigator.platform) ? 'Cmd' : 'Ctrl'
      }+Shift+M twice to reconnect.`
    : readOnly
      ? 'This file is read-only, so Markhov shows it without editing.'
      : '';
  notice.textContent = text;
  notice.hidden = !text;
  view?.dispatch({ effects: editing.reconfigure(editable() ? [] : paused) });
}

sync.onConnection = (value) => {
  connected = value;
  updateEditing();
};

/** Where the cursor is and which line is at the top, for the host to carry over to the text editor. */
function currentPosition(view: EditorView): ViewPosition {
  const doc = view.state.doc;
  const at = (pos: number): LinePosition => {
    const line = doc.lineAt(pos);
    return { line: line.number - 1, character: pos - line.from };
  };
  const { anchor, head } = view.state.selection.main;
  const block = view.lineBlockAtHeight(view.scrollDOM.getBoundingClientRect().top - view.documentTop);
  return { anchor: at(anchor), head: at(head), top: doc.lineAt(Math.min(block.from, doc.length)).number - 1 };
}

let positionTimer: ReturnType<typeof setTimeout> | undefined;
function reportPosition(): void {
  clearTimeout(positionTimer);
  positionTimer = setTimeout(() => {
    if (view) post({ type: 'position', position: currentPosition(view) });
  }, 150);
}

const positionTracking = EditorView.updateListener.of((update) => {
  if (update.selectionSet) reportPosition();
});

/** Puts the cursor and scroll position back where Markhov or the text editor left them. */
function restorePosition(view: EditorView, position: ViewPosition): void {
  const doc = view.state.doc;
  const line = (n: number) => doc.line(Math.min(Math.max(n + 1, 1), doc.lines));
  const offset = ({ line: n, character }: LinePosition) => {
    const target = line(n);
    return target.from + Math.min(Math.max(character, 0), target.length);
  };
  view.dispatch({
    selection: EditorSelection.single(offset(position.anchor), offset(position.head)),
    effects: position.top > 0 ? EditorView.scrollIntoView(line(position.top).from, { y: 'start', yMargin: 0 }) : [],
  });
}

const compositionRefresh = EditorView.domEventHandlers({
  compositionend(_event, view) {
    setTimeout(() => view.dispatch({ effects: refresh.of(null) }));
    return false;
  },
});

function extensions(version: number): Extension[] {
  return [
    editing.of(editable() ? [] : paused),
    positionTracking,
    sync.extension(version),
    resourcesFacet.of(resources),
    focusTracking,
    history(),
    drawSelection(),
    dropCursor(),
    EditorState.allowMultipleSelections.of(true),
    EditorView.lineWrapping,
    EditorView.contentAttributes.of({ spellcheck: 'false', autocorrect: 'off', autocapitalize: 'off' }),
    markdown({ base: markdownLanguage, codeLanguages: languages, extensions: [Frontmatter, EmptyListItems] }),
    syntaxHighlighting(codeHighlight),
    livePreview,
    tableField,
    linkHandling,
    compositionRefresh,
    listMarkerInput,
    search({ top: true }),
    // Ahead of the markdown keymap, whose Enter only loosens the list and
    // whose Backspace leaves a stray item's indentation behind.
    Prec.highest(
      keymap.of([
        { key: 'Enter', run: exitEmptyListItem },
        { key: 'Enter', run: continueListItem },
        { key: 'Shift-Enter', run: breakListItem },
        { key: 'Backspace', run: deleteEmptyListItem },
      ]),
    ),
    keymap.of([...formattingKeymap, ...defaultKeymap, ...historyKeymap, ...searchKeymap, indentWithTab]),
  ];
}

function createState(text: string, version: number, selection?: EditorSelection): EditorState {
  const clamped = selection?.ranges.every((r) => r.to <= text.length) ? selection : undefined;
  return EditorState.create({ doc: text, selection: clamped, extensions: extensions(version) });
}

function applyConfig(config: MarkhovConfig): void {
  const style = document.documentElement.style;
  style.setProperty('--mh-size', `${config.fontSize}px`);
  style.setProperty('--mh-line', String(config.lineHeight));
  style.setProperty('--mh-width', `${config.maxWidth}px`);
  if (config.fontFamily.trim()) style.setProperty('--mh-font', config.fontFamily);
  else style.removeProperty('--mh-font');
  document.body.dataset.colors = config.colors;
  document.body.dataset.appearance = config.appearance;
  view?.requestMeasure();
}

onHostMessage((message) => {
  sync.heard();
  switch (message.type) {
    case 'init':
      applyConfig(message.config);
      resources = message.resources;
      readOnly = message.readOnly;
      view?.destroy();
      view = new EditorView({ state: createState(message.text, message.version), parent: root });
      sync.view = view;
      updateEditing();
      if (message.position) restorePosition(view, message.position);
      view.scrollDOM.addEventListener('scroll', reportPosition, { passive: true });
      // Exposed for the browser test harness.
      (window as { markhovView?: EditorView }).markhovView = view;
      if (document.hasFocus()) view.focus();
      break;
    case 'updates':
      sync.receive(message.fromVersion, message.updates);
      break;
    case 'pushResult':
      sync.pushResult(message.ok);
      break;
    case 'reset':
      if (view) {
        sync.reset();
        view.setState(createState(message.text, message.version, view.state.selection));
      }
      break;
    case 'config':
      applyConfig(message.config);
      break;
    case 'readOnly':
      readOnly = true;
      updateEditing();
      break;
    case 'revealAnchor':
      if (view) scrollToAnchor(view, message.anchor);
      break;
    case 'revealLine':
      if (view) revealLine(view, message.line);
      break;
  }
});

// Keys the editor handled must not also reach VS Code (Cmd+B would toggle
// the sidebar, Cmd+Z would run a second undo). VS Code listens on window,
// so stopping the event at the document is enough. Unhandled keys such as
// Cmd+S or Cmd+Shift+M still reach VS Code keybindings.
document.addEventListener('keydown', (event) => {
  if (event.defaultPrevented) event.stopPropagation();
});

// The webview gets focus when its tab is activated; hand it to the editor.
// The host is told, since it only reverts the document when Markhov has focus.
window.addEventListener('focus', () => {
  if (view && !view.hasFocus) view.focus();
  post({ type: 'focus', focused: true });
});
window.addEventListener('blur', () => post({ type: 'focus', focused: false }));

// Surface webview failures (CSP violations, chunk loading) in the Markhov output channel.
window.addEventListener('error', (event) => post({ type: 'error', message: event.message }));
window.addEventListener('unhandledrejection', (event) => post({ type: 'error', message: String(event.reason) }));
document.addEventListener('securitypolicyviolation', (event) =>
  post({ type: 'error', message: `CSP blocked ${event.blockedURI} (${event.violatedDirective})` }),
);

trackModifier();
post({ type: 'ready' });
if (document.hasFocus()) post({ type: 'focus', focused: true });
