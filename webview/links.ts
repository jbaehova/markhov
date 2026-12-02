import { ensureSyntaxTree, syntaxTree } from '@codemirror/language';
import type { EditorState } from '@codemirror/state';
import { EditorView } from '@codemirror/view';
import type { SyntaxNode } from '@lezer/common';
import { post } from './host';
import { headingIds, slugify } from './slug';

export { slugify };

/** Markup left out of a heading's text, as GitHub and the PDF export leave it out of anchors. */
const SKIPPED = new Set(['HeaderMark', 'EmphasisMark', 'CodeMark', 'StrikethroughMark', 'Image', 'HTMLTag', 'Comment']);
const ENTITIES: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: '\u00a0' };

function decodeEntity(entity: string): string {
  const body = entity.slice(1, -1);
  const code = body[0] === '#' ? (body[1] === 'x' || body[1] === 'X' ? parseInt(body.slice(2), 16) : parseInt(body.slice(1), 10)) : NaN;
  if (Number.isFinite(code)) {
    try {
      return String.fromCodePoint(code);
    } catch {
      return entity;
    }
  }
  return ENTITIES[body] ?? entity;
}

/** A heading's text without its markup: `## [Docs](url) *now*` reads `Docs now`. */
export function headingText(state: EditorState, heading: SyntaxNode): string {
  const offset = heading.from;
  const cuts: { from: number; to: number; insert: string }[] = [];
  const cut = (from: number, to: number, insert = '') => cuts.push({ from: from + offset, to: to + offset, insert });
  heading.toTree().iterate({
    enter(ref) {
      const node = ref.node;
      if (SKIPPED.has(node.name)) {
        cut(node.from, node.to);
        return false;
      }
      switch (node.name) {
        case 'Link': {
          // Only the label counts; the brackets, URL and title do not.
          const marks = node.getChildren('LinkMark');
          if (marks.length < 2) return;
          cut(node.from, marks[0].to);
          cut(marks[1].from, node.to);
          return;
        }
        case 'Autolink':
          for (const mark of node.getChildren('LinkMark')) cut(mark.from, mark.to);
          return false;
        case 'Escape':
          cut(node.from, node.to, state.sliceDoc(node.from + offset + 1, node.to + offset));
          return false;
        case 'Entity':
          cut(node.from, node.to, decodeEntity(state.sliceDoc(node.from + offset, node.to + offset)));
          return false;
      }
    },
  });
  cuts.sort((a, b) => a.from - b.from);
  let text = '';
  let at = heading.from;
  for (const { from, to, insert } of cuts) {
    // A cut inside one already made (the URL inside a link's tail) is covered by it.
    if (from < at) {
      at = Math.max(at, to);
      continue;
    }
    text += state.sliceDoc(at, from) + insert;
    at = to;
  }
  return (text + state.sliceDoc(at, heading.to)).replace(/\s*\n\s*/g, ' ');
}

/** Headings in document order with their anchors, numbered for repeats as in the PDF. */
export function headingAnchors(state: EditorState): { from: number; id: string }[] {
  const headings: { from: number; text: string }[] = [];
  // A heading far down may not be parsed yet.
  (ensureSyntaxTree(state, state.doc.length, 500) ?? syntaxTree(state)).iterate({
    enter(node) {
      if (/^(?:ATX|Setext)Heading/.test(node.name)) {
        headings.push({ from: node.from, text: headingText(state, node.node) });
        return false;
      }
      if (node.name === 'FencedCode' || node.name === 'CodeBlock' || node.name === 'HTMLBlock') return false;
    },
  });
  const ids = headingIds(headings.map((h) => h.text));
  return headings.map((h, i) => ({ from: h.from, id: ids[i] }));
}

export function scrollToAnchor(view: EditorView, anchor: string): void {
  let target = anchor;
  try {
    target = decodeURIComponent(anchor);
  } catch {
    // Use the anchor as written.
  }
  const anchors = headingAnchors(view.state);
  const found = anchors.find((a) => a.id === target) ?? anchors.find((a) => a.id === slugify(target));
  if (!found) return;
  view.dispatch({
    selection: { anchor: found.from },
    effects: EditorView.scrollIntoView(found.from, { y: 'start', yMargin: 48 }),
  });
  view.focus();
}

/** Moves the cursor to a zero-based line and scrolls it into view. */
export function revealLine(view: EditorView, line: number): void {
  const doc = view.state.doc;
  const from = doc.line(Math.min(Math.max(line + 1, 1), doc.lines)).from;
  view.dispatch({ selection: { anchor: from }, effects: EditorView.scrollIntoView(from, { y: 'center' }) });
  view.focus();
}

/** Destination of a reference definition such as `[label]: https://...`; labels match case-insensitively. */
export function resolveReference(text: string, label: string): string | null {
  const escaped = label.trim().replace(/[.*+?^${}()|[\]\\]/g, '\\$&').replace(/\s+/g, '\\s+');
  const match = new RegExp(`^ {0,3}\\[${escaped}\\]:[ \\t]*(?:<([^>\\n]*)>|(\\S+))`, 'im').exec(text);
  return match ? (match[1] ?? match[2]) : null;
}

export function openHref(view: EditorView, href: string): void {
  if (href.startsWith('#')) scrollToAnchor(view, href.slice(1));
  else post({ type: 'openLink', href });
}

/** Cmd/Ctrl+click opens links, like in the VS Code text editor. */
export const linkHandling = EditorView.domEventHandlers({
  mousedown(event, view) {
    if (event.button !== 0 || !(event.metaKey || event.ctrlKey)) return false;
    const target = (event.target as HTMLElement).closest('[data-href], [data-ref]');
    const ref = target?.getAttribute('data-ref');
    const href = ref ? resolveReference(view.state.doc.toString(), ref) : target?.getAttribute('data-href');
    if (!href) return false;
    event.preventDefault();
    openHref(view, href);
    return true;
  },
});

/** Adds `mh-mod` to the body while Cmd/Ctrl is held so links can show a pointer. */
export function trackModifier(): void {
  const update = (event: KeyboardEvent | MouseEvent) =>
    document.body.classList.toggle('mh-mod', event.metaKey || event.ctrlKey);
  window.addEventListener('keydown', update);
  window.addEventListener('keyup', update);
  window.addEventListener('mousemove', update);
  window.addEventListener('blur', () => document.body.classList.remove('mh-mod'));
}
