import { type ChangeSpec, EditorSelection } from '@codemirror/state';
import type { Command, EditorView, KeyBinding } from '@codemirror/view';
import { indentListItem, outdentListItem } from './lists';

/** How many `char` come right before `pos` (direction -1) or from `pos` on (direction 1). */
function runLength(text: string, pos: number, char: string, direction: 1 | -1): number {
  let count = 0;
  for (let i = direction > 0 ? pos : pos - 1; i >= 0 && i < text.length && text[i] === char; i += direction) count++;
  return count;
}

/**
 * Whether a run of `size`-long marks of this length holds the mark. For
 * `*`, a run of 2 is bold alone and 3 is bold plus italic, so italic is on
 * for 1 or 3 and more; other marks need just their own length.
 */
function holdsMark(mark: string, run: number): boolean {
  if (mark === '*') return run === 1 || run >= 3;
  return mark.length === 1 ? run === 1 : run >= mark.length;
}

/** Wraps each selection in `mark`, or unwraps it when it is already wrapped. */
export function toggleInline(mark: string): Command {
  const size = mark.length;
  const char = mark[0];
  return (view) => {
    const { state } = view;
    const doc = state.doc;
    const wrappedOutside = (from: number, to: number) => {
      const line = doc.lineAt(from);
      if (doc.lineAt(to).number !== line.number) {
        return state.sliceDoc(from - size, from) === mark && state.sliceDoc(to, to + size) === mark;
      }
      const before = runLength(line.text, from - line.from, char, -1);
      const after = runLength(line.text, to - line.from, char, 1);
      return holdsMark(mark, before) && holdsMark(mark, after);
    };
    const wrappedInside = (text: string) =>
      text.length >= size * 2 &&
      text.startsWith(mark) &&
      text.endsWith(mark) &&
      holdsMark(mark, runLength(text, 0, char, 1)) &&
      holdsMark(mark, runLength(text, text.length, char, -1));
    const transaction = state.changeByRange((range) => {
      if (wrappedOutside(range.from, range.to)) {
        return {
          changes: [
            { from: range.from - size, to: range.from },
            { from: range.to, to: range.to + size },
          ],
          range: EditorSelection.range(range.from - size, range.to - size),
        };
      }
      const text = state.sliceDoc(range.from, range.to);
      if (wrappedInside(text)) {
        return {
          changes: { from: range.from, to: range.to, insert: text.slice(size, -size) },
          range: EditorSelection.range(range.from, range.to - size * 2),
        };
      }
      return {
        changes: [
          { from: range.from, insert: mark },
          { from: range.to, insert: mark },
        ],
        range: EditorSelection.range(range.from + size, range.to + size),
      };
    });
    view.dispatch(state.update(transaction, { scrollIntoView: true, userEvent: 'input.format' }));
    return true;
  };
}

function eachLine(view: EditorView, fn: (line: { from: number; text: string }) => ChangeSpec | null): boolean {
  const { state } = view;
  const changes: ChangeSpec[] = [];
  const seen = new Set<number>();
  for (const range of state.selection.ranges) {
    for (let pos = range.from; pos <= range.to; ) {
      const line = state.doc.lineAt(pos);
      if (!seen.has(line.number)) {
        seen.add(line.number);
        const change = fn(line);
        if (change) changes.push(change);
      }
      pos = line.to + 1;
    }
  }
  view.dispatch({ changes, scrollIntoView: true, userEvent: 'input.format' });
  return true;
}

/** Sets the heading level of the selected lines; the same level again turns it back into a paragraph. */
export function setHeading(level: number): Command {
  return (view) =>
    eachLine(view, (line) => {
      const match = /^(#{1,6})(?:[ \t]+|$)/.exec(line.text);
      const current = match ? match[1].length : 0;
      const insert = level === 0 || current === level ? '' : `${'#'.repeat(level)} `;
      return { from: line.from, to: line.from + (match ? match[0].length : 0), insert };
    });
}

const TASK = /^(\s*(?:[-*+]|\d+[.)])[ \t]+)\[([ xX])\]/;
const LIST_ITEM = /^(\s*(?:[-*+]|\d+[.)])[ \t]+)/;

/** Checks or unchecks a task; turns other lines into tasks. */
export const toggleTask: Command = (view) =>
  eachLine(view, (line) => {
    const task = TASK.exec(line.text);
    if (task) {
      const at = line.from + task[1].length + 1;
      return { from: at, to: at + 1, insert: task[2] === ' ' ? 'x' : ' ' };
    }
    const item = LIST_ITEM.exec(line.text);
    if (item) return { from: line.from + item[1].length, insert: '[ ] ' };
    const indent = /^\s*/.exec(line.text)![0].length;
    return { from: line.from + indent, insert: '- [ ] ' };
  });

export const formattingKeymap: KeyBinding[] = [
  { key: 'Tab', run: indentListItem, shift: outdentListItem },
  { key: 'Mod-]', run: indentListItem },
  { key: 'Mod-[', run: outdentListItem },
  { key: 'Mod-b', run: toggleInline('**') },
  { key: 'Mod-i', run: toggleInline('*') },
  { key: 'Mod-e', run: toggleInline('`') },
  { key: 'Mod-Shift-x', run: toggleInline('~~') },
  { key: 'Mod-Enter', run: toggleTask },
  { key: 'Mod-Alt-0', run: setHeading(0) },
  ...[1, 2, 3, 4, 5, 6].map((level) => ({ key: `Mod-Alt-${level}`, run: setHeading(level) })),
];
