import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { afterAll, describe, expect, it } from 'vitest';
import { appBundleOf, executableOf, findChrome } from '../src/export/chrome';
import { localImage } from '../src/export/images';

describe('localImage', () => {
  const root = mkdtempSync(join(tmpdir(), 'markhov-test-'));
  const notes = join(root, 'notes');
  mkdirSync(join(notes, 'img'), { recursive: true });
  mkdirSync(join(root, 'assets'));
  writeFileSync(join(notes, 'img', 'a b.png'), '');
  writeFileSync(join(root, 'assets', 'logo.png'), '');
  afterAll(() => rmSync(root, { recursive: true, force: true }));
  const resolve = localImage(notes, root);

  it('resolves paths next to the document', () => {
    expect(resolve('img/a%20b.png')).toBe(pathToFileURL(join(notes, 'img', 'a b.png')).href);
  });

  it('reads a leading slash as the workspace root, as the editor does', () => {
    expect(resolve('/assets/logo.png?v=2')).toBe(`${pathToFileURL(join(root, 'assets', 'logo.png')).href}?v=2`);
  });

  it('reports missing files and leaves URLs alone', () => {
    expect(resolve('img/missing.png')).toBeNull();
    expect(resolve('https://example.com/a.png')).toBe('https://example.com/a.png');
  });
});

describe('browser path', () => {
  it('takes a macOS .app bundle for the program inside it', () => {
    expect(executableOf('/Applications/Google Chrome.app/', 'darwin')).toBe('/Applications/Google Chrome.app/Contents/MacOS/Google Chrome');
    expect(executableOf('/usr/bin/chromium', 'darwin')).toBe('/usr/bin/chromium');
  });

  it('finds the bundle to open, and none outside one', () => {
    expect(appBundleOf('/Applications/Brave Browser.app/Contents/MacOS/Brave Browser')).toBe('/Applications/Brave Browser.app');
    expect(appBundleOf('/opt/homebrew/bin/chromium')).toBeNull();
  });

  it('does not fall back when the configured path is wrong', () => {
    expect(findChrome('/no/such/browser')).toBeNull();
  });
});
