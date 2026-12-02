import { describe, expect, it } from 'vitest';
import { renderDocument, splitFrontmatter } from '../src/export/render';

const options = {
  baseUrl: 'file:///notes/',
  selfUrl: 'file:///tmp/markhov-1.html',
  pageSize: 'A4' as const,
  fallbackTitle: 'untitled',
};

const body = (html: string) => html.slice(html.indexOf('<article'), html.indexOf('</article>'));

describe('splitFrontmatter', () => {
  it('extracts the title and strips the block', () => {
    expect(splitFrontmatter('---\ntitle: "My Note"\ntags: [a]\n---\n# Hi\n')).toEqual({ body: '# Hi\n', title: 'My Note', lang: null });
  });
});

describe('renderDocument', () => {
  it('uses the front matter title, then the first heading, then the file name', async () => {
    expect(await renderDocument('---\ntitle: Plan\n---\n# Other\n', options)).toContain('<title>Plan</title>');
    expect(await renderDocument('# 오늘의 노트\n', options)).toContain('<title>오늘의 노트</title>');
    expect(await renderDocument('text\n', options)).toContain('<title>untitled</title>');
  });

  it('renders task items as drawn checkboxes', async () => {
    const html = body(await renderDocument('- [x] done\n- [ ] todo\n- plain\n', options));
    expect(html).toContain('<li class="task done"><span class="checkbox checked"></span>done</li>');
    expect(html).toContain('<li class="task"><span class="checkbox"></span>todo</li>');
    expect(html).toContain('<li>plain</li>');
  });

  it('highlights fenced code with the editor token classes', async () => {
    const html = body(await renderDocument('```ts\nconst a = 1;\n```\n', options));
    expect(html).toContain('<pre class="code" data-lang="ts">');
    expect(html).toContain('<span class="mh-tok-keyword">const</span>');
    expect(html).toContain('<span class="mh-tok-number">1</span>');
  });

  it('keeps anchor links inside the document and adds heading ids', async () => {
    const html = body(await renderDocument('# 설치 방법\n\n[top](#설치-방법)\n', options));
    expect(html).toContain('<h1 id="설치-방법">');
    expect(html).toContain('href="file:///tmp/markhov-1.html#%EC%84%A4%EC%B9%98-%EB%B0%A9%EB%B2%95"');
  });

  it('replaces missing local images with a placeholder and loads the rest from where they are', async () => {
    const resolveImage = (src: string) => (src === 'ok.png' ? 'file:///notes/ok.png' : null);
    const html = body(await renderDocument('![gone](nope.png) ![ok](ok.png)\n', { ...options, resolveImage }));
    expect(html).toContain('<span class="missing-image">gone</span>');
    expect(html).toContain('<img src="file:///notes/ok.png" alt="ok">');
  });

  it('allows only images, styles and fonts in the generated page', async () => {
    const html = await renderDocument('<script>alert(1)</script>\n', options);
    expect(html).toContain(`content="default-src 'none'; img-src file: data: https: http:;`);
  });

  it('drops <meta> tags, which could move the page before it is printed', async () => {
    const html = body(
      await renderDocument('<meta http-equiv="refresh" content="0;url=https://example.com">\n\ntext <meta charset="x"> here\n', options),
    );
    expect(html).not.toContain('<meta');
    expect(html).toContain('text  here');
  });
});

describe('page title', () => {
  it('ignores # lines inside code blocks', async () => {
    expect(await renderDocument('intro\n\n```sh\n# install deps\nnpm i\n```\n', options)).toContain('<title>untitled</title>');
  });

  it('reads setext headings and leaves out link markup', async () => {
    expect(await renderDocument('Big Title\n=========\n', options)).toContain('<title>Big Title</title>');
    expect(await renderDocument('# [Docs](https://x.com) *today*\n', options)).toContain('<title>Docs today</title>');
  });
});

describe('heading ids', () => {
  it('number repeated headings and skip link targets, like GitHub', async () => {
    const html = body(await renderDocument('## Setup\n\n## Setup\n\n## [Docs](http://x) \\*now\\*\n', options));
    expect([...html.matchAll(/<h2 id="([^"]*)"/g)].map((m) => m[1])).toEqual(['setup', 'setup-1', 'docs-now']);
  });
});

describe('page language', () => {
  const lang = async (text: string) => /<html lang="([^"]+)"/.exec(await renderDocument(text, options))?.[1];

  it('follows the script of the text, or the front matter', async () => {
    expect(await lang('Hello\n')).toBe('en');
    expect(await lang('안녕하세요\n')).toBe('ko');
    expect(await lang('こんにちは、世界\n')).toBe('ja');
    expect(await lang('你好，世界\n')).toBe('zh');
    expect(await lang('---\nlang: fr\n---\nBonjour\n')).toBe('fr');
  });

  it('picks a Japanese font for Japanese, unless a font is set', async () => {
    expect(await renderDocument('こんにちは\n', options)).toContain('"Hiragino Sans"');
    const set = await renderDocument('こんにちは\n', { ...options, text: { fontSize: 16, lineHeight: 1.65, fontFamily: 'Georgia' } });
    expect(set).toContain('--font: Georgia;');
    expect(set).not.toContain('"Hiragino Sans"');
  });
});

describe('line breaks', () => {
  it('keeps single newlines as line breaks, like the editor shows them', async () => {
    expect(body(await renderDocument('first line\nsecond line\n', options))).toContain('<p>first line<br>\nsecond line</p>');
  });
});

describe('ordered lists', () => {
  it('keep the numbers written in the source', async () => {
    const html = body(await renderDocument('1. a\n2. b\n10. c\n', options));
    expect(html).toContain('<li value="1">a</li>');
    expect(html).toContain('<li value="10">c</li>');
  });

  it('keep repeated numbers instead of counting up', async () => {
    const html = body(await renderDocument('1. a\n1. b\n', options));
    expect(html.match(/<li value="1">/g)).toHaveLength(2);
  });

  it('keep the parenthesis delimiter', async () => {
    expect(body(await renderDocument('3) a\n', options))).toContain('<li value="3" class="paren">a</li>');
  });
});

describe('blank lines', () => {
  const blanks = (html: string) => [...html.matchAll(/--lines: (\d+)/g)].map((m) => Number(m[1]));

  it('keep a line of space for each blank line, as the editor shows them', async () => {
    const html = body(await renderDocument('# Title\n\none\n\n\n\ntwo\nthree\n', options));
    expect(blanks(html)).toEqual([1, 3]);
    expect(html.indexOf('--lines: 3')).toBeGreaterThan(html.indexOf('one'));
    expect(html.indexOf('--lines: 3')).toBeLessThan(html.indexOf('two'));
  });

  it('leave blank lines before the first block to the page margin', async () => {
    expect(blanks(body(await renderDocument('---\ntitle: x\n---\n\n\n# Title\n', options)))).toEqual([]);
  });

  it('add no space where the source has none', async () => {
    expect(blanks(body(await renderDocument('### Head\n- a\n- b\n> quote\n', options)))).toEqual([]);
  });

  it('count blank lines inside quotes and between list items, but not inside code', async () => {
    expect(blanks(body(await renderDocument('> a\n>\n> b\n', options)))).toEqual([1]);
    expect(blanks(body(await renderDocument('- a\n\n- b\n', options)))).toEqual([1]);
    expect(blanks(body(await renderDocument('```\na\n\n\nb\n```\n', options)))).toEqual([]);
  });
});

describe('typography', () => {
  it('follows the editor font size, line height and font', async () => {
    const html = await renderDocument('x\n', { ...options, text: { fontSize: 20, lineHeight: 1.8, fontFamily: 'Georgia' } });
    expect(html).toContain(':root { --size: 13.13pt; --line: 1.8; --font: Georgia; }');
  });
});
