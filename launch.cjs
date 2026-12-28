'use strict';
const { spawn } = require('node:child_process');
const fs = require('node:fs'),
  path = require('node:path');
const address = 'http://127.0.0.1:17959';
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
async function up() {
  try {
    const r = await fetch(address + '/health', { signal: AbortSignal.timeout(800) });
    return r.ok && (await r.json()).house === 1;
  } catch {
    return false;
  }
}
async function run() {
  if (!(await up())) {
    const log = fs.openSync(path.join(__dirname, 'startup.log'), 'a');
    const service = spawn(process.execPath, ['server.cjs'], {
      detached: true,
      windowsHide: true,
      cwd: __dirname,
      stdio: ['ignore', log, log],
    });
    service.unref();
    fs.closeSync(log);
    for (let i = 0; i < 32 && !(await up()); i++) await wait(200);
    if (!(await up())) throw Error('Cannot start the local server. Check startup.log.');
  }
  if (process.argv.includes('--check')) return;
  const browser = [
    process.env['ProgramFiles(x86)'],
    process.env.ProgramFiles,
    process.env.LOCALAPPDATA,
  ]
    .filter(Boolean)
    .flatMap((dir) =>
      ['Microsoft/Edge/Application/msedge.exe', 'Google/Chrome/Application/chrome.exe'].map(
        (file) => path.join(dir, file),
      ),
    )
    .find((p) => fs.existsSync(p));
  if (!browser) throw Error('Open ' + address + ' in Chrome or Edge.');
  const win = spawn(browser, ['--new-window', address], { detached: true, stdio: 'ignore' });
  win.unref();
}
run().catch((err) => {
  console.error(err.message);
  process.exitCode = 1;
});
