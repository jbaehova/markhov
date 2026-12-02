import { EditorSelection, EditorState, type Transaction } from '@codemirror/state';
import type { EditorView } from '@codemirror/view';
import { describe, expect, it } from 'vitest';
import { toggleInline } from '../webview/commands';

/** Runs a command on `doc` with `[` and `]` marking the selection. */
function run(command: ReturnType<typeof toggleInline>, marked: string): string {
  const from = marked.indexOf('[');
  const to = marked.indexOf(']') - 1;
  const doc = marked.replace('[', '').replace(']', '');
  const view = {
    state: EditorState.create({ doc, selection: EditorSelection.single(from, to) }),
    dispatch(tr: Transaction) {
      this.state = tr.state;
    },
  };
  command(view as unknown as EditorView);
  const { from: a, to: b } = view.state.selection.main;
  const text = view.state.doc.toString();
  return `${text.slice(0, a)}[${text.slice(a, b)}]${text.slice(b)}`;
}

const bold = toggleInline('**');
const italic = toggleInline('*');

describe('toggleInline', () => {
  it('adds and removes italic', () => {
    expect(run(italic, 'a [x] b')).toBe('a *[x]* b');
    expect(run(italic, 'a *[x]* b')).toBe('a [x] b');
  });

  it('takes italic off bold italic text and leaves the bold', () => {
    expect(run(italic, '***[x]***')).toBe('**[x]**');
    expect(run(italic, '[***x***]')).toBe('[**x**]');
  });

  it('adds italic to bold text instead of taking half the bold away', () => {
    expect(run(italic, '**[x]**')).toBe('***[x]***');
    expect(run(italic, '[**x**]')).toBe('*[**x**]*');
  });

  it('takes bold off bold italic text and leaves the italic', () => {
    expect(run(bold, '***[x]***')).toBe('*[x]*');
    expect(run(bold, '**[x]**')).toBe('[x]');
  });
});
