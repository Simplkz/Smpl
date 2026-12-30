// Headless Chrome or Edge over the DevTools protocol for the browser suites, without an extra driver.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';

// In CI the reason of a failed browser suite is also written as an annotation: it is read without opening the log. The data of the suites is synthetic.
if (process.env.GITHUB_ACTIONS) process.on('uncaughtExceptionMonitor', (error) => console.log('::error::' + String(error?.stack ?? error).slice(0, 3000).replaceAll('%', '%25').replaceAll('\r', '').replaceAll('\n', '%0A')));

// axe-core for a page. A pressed button changes its colour in up to 0.2 s: halfway the contrast is neither the old nor the new one,
// so a check waits until the transitions are over.
export const axeSource = readFileSync(createRequire(import.meta.url).resolve('axe-core/axe.min.js'), 'utf8') + `;
(() => {
  const run = axe.run;
  axe.run = async (...what) => {
    await Promise.allSettled(document.getAnimations().filter((x) => Number.isFinite(x.effect?.getComputedTiming().endTime)).map((x) => x.finished));
    return run(...what);
  };
})()`;

function chromePath() {
  const candidates = [process.env.CHROME_PATH, '/usr/bin/google-chrome', '/usr/bin/google-chrome-stable', '/usr/bin/chromium',
    '/usr/bin/chromium-browser', 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
    'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe',
    '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'].filter(Boolean);
  const found = candidates.find((path) => existsSync(path));
  assert.ok(found, 'Chrome or Edge is required (set CHROME_PATH)');
  return found;
}
export async function launchChrome() {
  const profile = await mkdtemp(join(tmpdir(), 'klick-chrome-'));
  const child = spawn(chromePath(), ['--headless=new', '--remote-debugging-port=0', `--user-data-dir=${profile}`, '--no-first-run', '--host-resolver-rules=MAP localhost 127.0.0.1',
    // The same browser language on every machine, so the chosen language of the page always comes from the test.
    '--lang=en-US', '--no-default-browser-check', '--disable-gpu', '--disable-extensions', '--window-size=1280,900',
    ...(process.platform === 'linux' ? ['--no-sandbox'] : []), 'about:blank'], { stdio: 'ignore' });
  const portFile = join(profile, 'DevToolsActivePort');
  const deadline = Date.now() + 20000;
  while (!existsSync(portFile) || !(await readFile(portFile, 'utf8')).includes('\n')) {
    if (child.exitCode !== null || Date.now() > deadline) assert.fail('Chrome did not start');
    await delay(100);
  }
  const debugPort = (await readFile(portFile, 'utf8')).split('\n')[0].trim();
  let target;
  while (!target) {
    target = (await (await fetch(`http://127.0.0.1:${debugPort}/json/list`)).json()).find((x) => x.type === 'page');
    if (!target) await delay(100);
  }
  const main = await connect(target.webSocketDebuggerUrl);
  const newTab = async () => {
    const response = await fetch(`http://127.0.0.1:${debugPort}/json/new?about:blank`, { method: 'PUT' });
    assert.ok(response.ok, 'open another browser tab');
    const tab = await response.json();
    const connection = await connect(tab.webSocketDebuggerUrl);
    return { send: connection.send, close: async () => {
      connection.disconnect();
      await fetch(`http://127.0.0.1:${debugPort}/json/close/${tab.id}`);
    } };
  };
  const close = async () => {
    main.disconnect();
    const exited = new Promise((resolve) => child.once('exit', resolve));
    child.kill();
    await Promise.race([exited, delay(5000)]);
    await rm(profile, { recursive: true, force: true }).catch(() => {});
  };
  return { send: main.send, newTab, close };
}

async function connect(url) {
  const socket = new WebSocket(url);
  await new Promise((resolve, reject) => { socket.onopen = resolve; socket.onerror = reject; });
  let next = 0;
  const waiting = new Map();
  socket.onmessage = (event) => {
    const message = JSON.parse(event.data);
    if (message.id && waiting.has(message.id)) {
      const { resolve, reject } = waiting.get(message.id);
      waiting.delete(message.id);
      if (message.error) reject(new Error(message.error.message)); else resolve(message.result);
    }
  };
  const send = (method, params = {}) => new Promise((resolve, reject) => {
    next += 1;
    waiting.set(next, { resolve, reject });
    socket.send(JSON.stringify({ id: next, method, params }));
  });
  return { send, disconnect: () => socket.close() };
}
