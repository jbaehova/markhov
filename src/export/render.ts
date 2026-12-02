import { LanguageDescription } from '@codemirror/language';
import { languages } from '@codemirror/language-data';
import type { Parser } from '@lezer/common';
import { highlightCode } from '@lezer/highlight';
import MarkdownIt, { type Token } from 'markdown-it';
import { codeHighlight } from '../../webview/highlight';
import { escapeHtml } from '../../webview/inline';
import { headingIds } from '../../webview/slug';
import printCss from './print.css';

const FRONTMATTER = /^---[ \t]*\r?\n([\s\S]*?)\r?\n(?:---|\.\.\.)[ \t]*(?:\r?\n|$)/;
const META = /<meta\b[^>]*>/gi;
/**
 * The page may show local and remote images, styles and fonts, and nothing
 * else: no scripts, frames, objects or forms from raw HTML in the document.
 */
const CSP = "default-src 'none'; img-src file: data: https: http:; style-src file: 'unsafe-inline'; font-src file: data: https:";
const FENCE_INFO = /^[ \t]*(?:`{3,}|~{3,})[ \t]*([^\s`{]+)/gm;

export interface RenderOptions {
  /** URL that relative image paths resolve against, with a trailing slash. */
  baseUrl: string;
  /** URL of the HTML file itself, so `#anchor` links stay inside the PDF. */
  selfUrl: string;
  pageSize: 'A4' | 'Letter';
  /** Title when the document has neither front matter nor an H1. */
  fallbackTitle: string;
  /** Turns an image source into the URL to load, or null for a missing local image, which renders as a placeholder. */
  resolveImage?: (src: string) => string | null;
  /** The editor's text settings, so the PDF reads like the editor. */
  text?: { fontSize: number; lineHeight: number; fontFamily: string };
}

/** Blocks whose lines are all their own; the next block can only start after their last line. */
const LEAF_BLOCKS = new Set(['paragraph_open', 'heading_open', 'fence', 'code_block', 'hr', 'html_block', 'table_open']);
const BLANK_LINE = /^[\s>]*$/;

export function splitFrontmatter(text: string): { body: string; title: string | null; lang: string | null } {
  const match = FRONTMATTER.exec(text);
  if (!match) return { body: text, title: null, lang: null };
  const field = (name: string) =>
    new RegExp(`^${name}:[ \\t]*(.+?)[ \\t]*$`, 'm').exec(match[1])?.[1].replace(/^(['"])(.*)\1$/, '$2') ?? null;
  return { body: text.slice(match[0].length), title: field('title'), lang: field('lang') };
}

/** Loads the parsers for every fenced code language used in the document. */
async function loadParsers(markdown: string): Promise<Map<string, Parser>> {
  const names = new Set([...markdown.matchAll(FENCE_INFO)].map((m) => m[1].toLowerCase()));
  const parsers = new Map<string, Parser>();
  await Promise.all(
    [...names].map(async (name) => {
      const description = LanguageDescription.matchLanguageName(languages, name, true);
      if (!description) return;
      try {
        parsers.set(name, (await description.load()).language.parser);
      } catch {
        // Unhighlighted code is still fine.
      }
    }),
  );
  return parsers;
}

function highlight(code: string, parser: Parser): string {
  let html = '';
  highlightCode(
    code,
    parser.parse(code),
    codeHighlight,
    (text, classes) => {
      html += classes ? `<span class="${classes}">${escapeHtml(text)}</span>` : escapeHtml(text);
    },
    () => {
      html += '\n';
    },
  );
  return html;
}

function createRenderer(parsers: Map<string, Parser>, options: RenderOptions) {
  // `breaks`: a single newline is a line break, exactly as the editor shows it.
  const md = new MarkdownIt({ html: true, linkify: true, breaks: true });

  md.renderer.rules.fence = (tokens, index) => {
    const token = tokens[index];
    const lang = token.info.trim().split(/\s+/)[0] ?? '';
    const code = token.content.replace(/\n$/, '');
    const parser = parsers.get(lang.toLowerCase());
    const body = parser ? highlight(code, parser) : escapeHtml(code);
    const label = lang ? ` data-lang="${escapeHtml(lang)}"` : '';
    return `<pre class="code"${label}><code>${body}</code></pre>\n`;
  };

  // `- [ ] item` becomes a drawn checkbox, like in the editor.
  md.core.ruler.after('inline', 'markhov-tasks', (state) => {
    const tokens = state.tokens;
    for (let i = 2; i < tokens.length; i++) {
      const inline = tokens[i];
      const item = tokens[i - 2];
      if (inline.type !== 'inline' || tokens[i - 1].type !== 'paragraph_open' || item.type !== 'list_item_open') continue;
      const first = inline.children?.[0];
      const match = first?.type === 'text' ? /^\[([ xX])\](?:[ \t]+|$)/.exec(first.content) : null;
      if (!first || !match) continue;
      const checked = match[1] !== ' ';
      first.content = first.content.slice(match[0].length);
      const box = new state.Token('html_inline', '', 0);
      box.content = `<span class="checkbox${checked ? ' checked' : ''}"></span>`;
      inline.children!.unshift(box);
      item.attrJoin('class', checked ? 'task done' : 'task');
    }
  });

  // Ordered items keep the number written in the source, as the editor shows it,
  // instead of being renumbered from the first item.
  md.core.ruler.after('inline', 'markhov-numbers', (state) => {
    for (const token of state.tokens) {
      if (token.type !== 'list_item_open' || !token.info) continue;
      token.attrSet('value', String(Number(token.info)));
      if (token.markup === ')') token.attrJoin('class', 'paren');
    }
  });

  // Heading ids for `#anchor` links.
  md.core.ruler.after('inline', 'markhov-anchors', (state) => {
    const headings = state.tokens.flatMap((token, i) => (token.type === 'heading_open' ? [[token, state.tokens[i + 1]] as const] : []));
    const ids = headingIds(headings.map(([, inline]) => inlineText(inline)));
    headings.forEach(([token], i) => token.attrSet('id', ids[i]));
  });

  // Raw HTML stays, but <meta> could reload the page or send it elsewhere before it is printed.
  md.core.ruler.push('markhov-meta', (state) => {
    const strip = (token: Token) => {
      if (token.type === 'html_block' || token.type === 'html_inline') token.content = token.content.replace(META, '');
    };
    for (const token of state.tokens) {
      strip(token);
      token.children?.forEach(strip);
    }
  });

  // Blank lines take a line of space each, as in the editor, instead of
  // collapsing into one paragraph gap. Blocks have no margins of their own.
  // Blank lines before the first block are left to the page margin.
  md.core.ruler.push('markhov-blank-lines', (state) => {
    const lines = state.src.split('\n');
    const tokens: typeof state.tokens = [];
    let cursor = 0;
    for (const token of state.tokens) {
      if (token.map && token.nesting >= 0 && token.map[0] > cursor && tokens.length) {
        let blank = 0;
        for (let n = cursor; n < token.map[0]; n++) if (BLANK_LINE.test(lines[n] ?? '')) blank++;
        if (blank) {
          const spacer = new state.Token('html_block', '', 0);
          spacer.content = `<div class="blank" style="--lines: ${blank}"></div>\n`;
          tokens.push(spacer);
        }
      }
      if (token.map && token.nesting >= 0) cursor = Math.max(cursor, LEAF_BLOCKS.has(token.type) ? token.map[1] : token.map[0]);
      tokens.push(token);
    }
    state.tokens = tokens;
  });

  const renderImage = md.renderer.rules.image!;
  md.renderer.rules.image = (tokens, i, opts, env, self) => {
    const src = tokens[i].attrGet('src');
    if (typeof src === 'string' && options.resolveImage) {
      const url = options.resolveImage(src);
      if (url === null) return `<span class="missing-image">${escapeHtml(tokens[i].content || src)}</span>`;
      tokens[i].attrSet('src', url);
    }
    return renderImage(tokens, i, opts, env, self);
  };

  const renderLink = md.renderer.rules.link_open ?? ((tokens, i, opts, _env, self) => self.renderToken(tokens, i, opts));
  md.renderer.rules.link_open = (tokens, i, opts, env, self) => {
    const href = tokens[i].attrGet('href');
    if (typeof href === 'string' && href.startsWith('#')) tokens[i].attrSet('href', options.selfUrl + href);
    return renderLink(tokens, i, opts, env, self);
  };

  return md;
}

/** The text of a heading or paragraph without its markup, as GitHub reads it for anchors and titles. */
function inlineText(inline: Token | undefined): string {
  return (inline?.children ?? [])
    .map((c) => (c.type === 'text' || c.type === 'text_special' || c.type === 'code_inline' ? c.content : ''))
    .join('');
}

/** Text of the first level 1 heading, ATX or setext; `#` lines in code blocks are not headings. */
function firstHeading(tokens: Token[]): string | null {
  const index = tokens.findIndex((token) => token.type === 'heading_open' && token.tag === 'h1');
  const text = index >= 0 ? inlineText(tokens[index + 1]).trim() : '';
  return text || null;
}

/** Fonts for Japanese and Chinese text, whose characters look wrong in a Korean font. */
const CJK_FONTS: Record<string, string> = {
  ja: '-apple-system, BlinkMacSystemFont, "Hiragino Sans", "Hiragino Kaku Gothic ProN", "Yu Gothic", "Meiryo", "Noto Sans JP", sans-serif',
  zh: '-apple-system, BlinkMacSystemFont, "PingFang SC", "Microsoft YaHei", "Noto Sans SC", "Noto Sans CJK SC", sans-serif',
};

/** The document's language for the page: front matter `lang`, else guessed from its script. */
export function documentLang(body: string, frontmatterLang: string | null): string {
  if (frontmatterLang && /^[a-z]{2,3}(?:-[a-z0-9]{2,8})*$/i.test(frontmatterLang)) return frontmatterLang;
  if (/[\p{Script=Hiragana}\p{Script=Katakana}]/u.test(body)) return 'ja';
  if (/\p{Script=Hangul}/u.test(body)) return 'ko';
  if (/\p{Script=Han}/u.test(body)) return 'zh';
  return 'en';
}

/** Renders a Markdown document into a standalone, print-ready HTML page. */
export async function renderDocument(text: string, options: RenderOptions): Promise<string> {
  const { body, title, lang: frontmatterLang } = splitFrontmatter(text.replace(/\r\n?/g, '\n'));
  const parsers = await loadParsers(body);
  const md = createRenderer(parsers, options);
  const env = {};
  const tokens = md.parse(body, env);
  const content = md.renderer.render(tokens, md.options, env);
  const pageTitle = title ?? firstHeading(tokens) ?? options.fallbackTitle;
  const lang = documentLang(body, frontmatterLang);
  const settings = options.text;
  const userFont = settings?.fontFamily.trim() ? settings.fontFamily.replace(/[<>{};]/g, '') : '';
  const font = userFont || CJK_FONTS[lang.slice(0, 2).toLowerCase()];
  // 16px in the editor prints as 10.5pt.
  const size = settings ? ` --size: ${((10.5 * settings.fontSize) / 16).toFixed(2)}pt; --line: ${settings.lineHeight};` : '';
  const typography = size || font ? `:root {${size}${font ? ` --font: ${font};` : ''} }` : '';
  return `<!DOCTYPE html>
<html lang="${escapeHtml(lang)}">
<head>
<meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="${CSP}">
<base href="${escapeHtml(options.baseUrl)}">
<title>${escapeHtml(pageTitle)}</title>
<style>
${printCss}
@page { size: ${options.pageSize}; }
${typography}
</style>
</head>
<body>
<article class="markhov">
${content}</article>
</body>
</html>
`;
}
