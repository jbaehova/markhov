import { existsSync } from 'node:fs';
import { isAbsolute, join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

/**
 * Where a local image is on disk, as a file URL, or null when it is missing.
 * A path starting with `/` means the workspace root first, then the root of
 * the disk, as in the editor. Remote and data URLs are left to the browser.
 */
export function localImage(folder: string, workspace: string | undefined): (src: string) => string | null {
  return (src) => {
    if (/^[a-z][a-z0-9+.-]+:/i.test(src) || src.startsWith('//')) return src;
    const cut = src.search(/[?#]/);
    let path = cut >= 0 ? src.slice(0, cut) : src;
    const suffix = cut >= 0 ? src.slice(cut) : '';
    try {
      path = decodeURIComponent(path);
    } catch {
      // Keep the path as written.
    }
    const candidates = !isAbsolute(path)
      ? [resolve(folder, path)]
      : path.startsWith('/') || path.startsWith('\\')
        ? [...(workspace ? [join(workspace, path)] : []), path]
        : [path];
    const found = candidates.find((candidate) => existsSync(candidate));
    return found ? pathToFileURL(found).href + suffix : null;
  };
}
