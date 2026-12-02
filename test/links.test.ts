import { markdown, markdownLanguage } from '@codemirror/lang-markdown';
import { EditorState } from '@codemirror/state';
import { describe, expect, it } from 'vitest';
import { renderDocument } from '../src/export/render';
import { headingAnchors, resolveReference } from '../webview/links';

const doc = [
  '# Intro',
  '',
  '## Setup',
  '',
  '## Setup',
  '',
  '## [Docs](http://x "title") *now*',
  '',
  '```sh',
  '# not a heading',
  '```',
  '',
  '### a\\*b &amp; `c`',
  '',
  'Setext',
  '------',
  '',
].join('\n');

describe('heading anchors', () => {
  it('match the ids in the PDF', async () => {
    const state = EditorState.create({ doc, extensions: markdown({ base: markdownLanguage }) });
    const editor = headingAnchors(state).map((a) => a.id);
    const html = await renderDocument(doc, { baseUrl: 'file:///', selfUrl: 'file:///x.html', pageSize: 'A4', fallbackTitle: 'x' });
    const pdf = [...html.matchAll(/<h\d id="([^"]*)"/g)].map((m) => m[1]);
    expect(editor).toEqual(['intro', 'setup', 'setup-1', 'docs-now', 'ab--c', 'setext']);
    expect(editor).toEqual(pdf);
  });
});

describe('resolveReference', () => {
  it('reads plain and bracketed destinations', () => {
    expect(resolveReference('[a]: https://x.com\n', 'A')).toBe('https://x.com');
    expect(resolveReference('[guide]: <docs/my guide.md> "Title"\n', 'guide')).toBe('docs/my guide.md');
  });
});
