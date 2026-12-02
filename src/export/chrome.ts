import { execFile, spawn } from 'node:child_process';
import { existsSync, rmSync, statSync } from 'node:fs';
import { homedir } from 'node:os';
import { basename, delimiter, join } from 'node:path';
import { pathToFileURL } from 'node:url';

/** macOS app bundles, in order of preference. Arc comes last: it is Chromium, but rarely used headless. */
const MAC_APPS = [
  'Google Chrome.app/Contents/MacOS/Google Chrome',
  'Chromium.app/Contents/MacOS/Chromium',
  'Microsoft Edge.app/Contents/MacOS/Microsoft Edge',
  'Brave Browser.app/Contents/MacOS/Brave Browser',
  'Vivaldi.app/Contents/MacOS/Vivaldi',
  'Google Chrome Canary.app/Contents/MacOS/Google Chrome Canary',
  'Arc.app/Contents/MacOS/Arc',
];

/** Executable names looked up on PATH. */
const COMMANDS = {
  win32: ['chrome.exe', 'msedge.exe', 'brave.exe', 'vivaldi.exe'],
  other: [
    'google-chrome',
    'google-chrome-stable',
    'chromium',
    'chromium-browser',
    'microsoft-edge',
    'microsoft-edge-stable',
    'brave-browser',
    'vivaldi',
  ],
};

function windowsCandidates(): string[] {
  const roots = [process.env['PROGRAMFILES'], process.env['PROGRAMFILES(X86)'], process.env['LOCALAPPDATA']].filter(
    (r): r is string => !!r,
  );
  const apps = [
    'Google\\Chrome\\Application\\chrome.exe',
    'Chromium\\Application\\chrome.exe',
    'Microsoft\\Edge\\Application\\msedge.exe',
    'BraveSoftware\\Brave-Browser\\Application\\brave.exe',
    'Vivaldi\\Application\\vivaldi.exe',
  ];
  return roots.flatMap((root) => apps.map((app) => join(root, app)));
}

const CANDIDATES: Record<string, () => string[]> = {
  darwin: () => ['/Applications', join(homedir(), 'Applications')].flatMap((root) => MAC_APPS.map((app) => join(root, app))),
  win32: windowsCandidates,
  linux: () => [
    '/usr/bin/google-chrome',
    '/usr/bin/google-chrome-stable',
    '/opt/google/chrome/chrome',
    '/usr/bin/chromium',
    '/usr/bin/chromium-browser',
    '/snap/bin/chromium',
    '/usr/bin/microsoft-edge',
    '/opt/microsoft/msedge/msedge',
    '/usr/bin/brave-browser',
    '/opt/brave.com/brave/brave',
    '/usr/bin/vivaldi',
  ],
};

function isFile(path: string): boolean {
  try {
    return statSync(path).isFile();
  } catch {
    return false;
  }
}

/** The first of `names` found in a folder on PATH. */
function onPath(names: string[], path = process.env['PATH'] ?? ''): string | null {
  const folders = path.split(delimiter).filter(Boolean);
  for (const name of names) {
    for (const folder of folders) {
      const candidate = join(folder, name);
      if (isFile(candidate)) return candidate;
    }
  }
  return null;
}

/** A macOS `.app` bundle stands for the program inside it. */
export function executableOf(path: string, platform = process.platform): string {
  const trimmed = path.trim().replace(/[/\\]+$/, '');
  if (platform === 'darwin' && trimmed.endsWith('.app')) {
    return join(trimmed, 'Contents', 'MacOS', basename(trimmed, '.app'));
  }
  return trimmed;
}

/**
 * The configured browser, or the first Chromium-based browser found on
 * this machine. A configured path that does not exist gives null rather
 * than falling back, so the setting is not silently ignored.
 */
export function findChrome(configured?: string): string | null {
  if (configured?.trim()) {
    const executable = executableOf(configured);
    return isFile(executable) ? executable : null;
  }
  const known = (CANDIDATES[process.platform]?.() ?? []).find((path) => existsSync(path));
  return known ?? onPath(process.platform === 'win32' ? COMMANDS.win32 : COMMANDS.other);
}

/**
 * Prints an HTML file to PDF with headless Chrome. `profile` is a throwaway
 * folder that keeps it separate from the user's running browser, and
 * nothing is shown on screen.
 */
export function printToPdf(
  chrome: string,
  htmlFile: string,
  pdfFile: string,
  profile: string,
  timeout = 60_000,
): Promise<void> {
  rmSync(pdfFile, { force: true });
  const args = [
    '--headless=new',
    '--disable-gpu',
    '--no-first-run',
    '--no-default-browser-check',
    '--disable-extensions',
    `--user-data-dir=${profile}`,
    '--no-pdf-header-footer',
    '--run-all-compositor-stages-before-draw',
    '--virtual-time-budget=10000',
    `--print-to-pdf=${pdfFile}`,
  ];
  // Chrome refuses to start as root (Docker, dev containers) unless its sandbox is off.
  if (process.platform === 'linux' && process.getuid?.() === 0) args.push('--no-sandbox');
  args.push(pathToFileURL(htmlFile).href);
  return new Promise((resolve, reject) => {
    execFile(chrome, args, { timeout }, (error, _stdout, stderr) => {
      if (existsSync(pdfFile)) resolve();
      else reject(error ?? new Error(stderr.trim() || 'Chrome did not produce a PDF.'));
    });
  });
}

/** The `.app` bundle an executable inside one belongs to, for `open -a`. */
export function appBundleOf(executable: string): string | null {
  const index = executable.indexOf('.app/');
  return index >= 0 ? executable.slice(0, index + 4) : null;
}

/** Opens a file in the given Chrome-family browser. */
export function openInBrowser(chrome: string, file: string): void {
  const app = process.platform === 'darwin' ? appBundleOf(chrome) : null;
  const child = app
    ? spawn('open', ['-a', app, file], { detached: true, stdio: 'ignore' })
    : spawn(chrome, [file], { detached: true, stdio: 'ignore' });
  child.on('error', () => {});
  child.unref();
}
