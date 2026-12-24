import { mkdirSync, writeFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { join, resolve } from 'node:path';
import { chromium } from 'playwright';
import { startDesktopServer } from './desktop-server.mjs';
import { focusDocumentStart, focusInfo } from './harness/a11y.mjs';
import { VoiceOver } from './harness/voiceover.mjs';

const output = resolve(process.argv[2]);
mkdirSync(output, { recursive: true });
const shot = name => { try { execFileSync('/usr/sbin/screencapture', ['-x', join(output, `${name}.png`)]); } catch (e) { console.log('shot failed', e.message); } };
const vo = new VoiceOver();
const desktop = await startDesktopServer();
const log = [];
const flags = process.argv.slice(3);
const browser = await chromium.launch({ channel: 'chrome', headless: false, args: flags });
const context = await browser.newContext({ viewport: null, locale: 'en-US' });
const page = await context.newPage();
await page.goto(`${desktop.origin}/?boot=0`, { waitUntil: 'load' });
await page.locator('.win[data-app="finder"]').waitFor();
await page.bringToFront();
execFileSync('/usr/bin/osascript', ['-e', 'tell application "Google Chrome" to activate']);
await page.waitForTimeout(1500);
shot('before');
await vo.start();
await page.waitForTimeout(4000);
console.log('started, last phrase:', JSON.stringify(await vo.lastPhrase()));
shot('started');
let current = '';
async function press(key) {
  const spoken = await vo.press(key);
  const f = await focusInfo(page);
  const entry = { step: current, key, spoken, focus: f && { region: f.region, role: f.role ?? f.tag, name: f.name.slice(0, 80), app: f.app } };
  log.push(entry); console.log(JSON.stringify(entry)); return entry;
}
async function type(text) { const spoken = await vo.type(text); const f = await focusInfo(page); const e = { step: current, type: text, spoken, focus: f && { region: f.region, role: f.role ?? f.tag, name: f.name.slice(0, 80) } }; log.push(e); console.log(JSON.stringify(e)); return e; }
async function tabTo(test, key = 'Tab', max = 90) { for (let i = 0; i < max; i++) { const e = await press(key); if (e.focus && test(e.focus)) return e; } throw new Error('not reached'); }
const dock = name => f => f.region === 'dock' && f.name === name;
async function step(id, run) { current = id; console.log('==', id); try { await run(); } catch (e) { console.log('!!', id, e.message.split('\n')[0]); log.push({ step: id, error: e.message }); } shot(id); writeFileSync(join(output, 'log.json'), JSON.stringify(log, null, 1)); }
await step('V01', async () => { await focusDocumentStart(page); await press('Tab'); await press('Tab'); });
await step('V02', async () => { await press('ArrowRight'); await press('ArrowDown'); await press('ArrowDown'); await press('ArrowRight'); await press('Escape'); });
await step('V03', async () => { await focusDocumentStart(page); await tabTo(dock('Launchpad')); });
await step('V04', async () => { await press('Enter'); for (let i = 0; i < 4; i++) await press('Tab'); for (let i = 0; i < 4; i++) await press('Shift+Tab'); });
await step('V05', async () => { await type('Notes'); await press('Enter'); await page.waitForTimeout(1500); console.log('last', await vo.lastPhrase(), '|', await vo.itemText().catch(e => e.message)); });
await step('V06', async () => { await focusDocumentStart(page); await tabTo(f => f.region === 'menubar' && f.name === 'Spotlight'); await press('Enter'); await type('Finder'); await press('ArrowDown'); await press('Escape'); await press('Escape'); });
await step('V07', async () => { await tabTo(dock('Finder')); await press('Enter'); });
await step('V08', async () => { await focusDocumentStart(page); await tabTo(f => f.role === 'option'); for (const k of ['ArrowRight', 'ArrowRight', 'ArrowLeft', 'Enter', 'Escape', 'Meta+ArrowDown', 'ArrowRight']) await press(k); });
await step('V09', async () => { await focusDocumentStart(page); await tabTo(f => f.region === 'menubar' && f.name === 'Go'); await press('ArrowDown'); for (let i = 0; i < 12; i++) { const e = await press('ArrowDown'); if (e.focus?.name.startsWith('Desktop')) break; } await press('Enter'); });
await step('V11', async () => { await press('Meta+Backquote'); await press('Meta+Backquote'); });
await step('V12', async () => { await focusDocumentStart(page); await tabTo(f => f.region === 'menubar' && f.name === 'Window'); for (let i = 0; i < 8; i++) { const e = await press('ArrowDown'); if (/^Minimi/.test(e.focus?.name ?? '')) break; } await press('Enter'); });
await step('V10', async () => { await focusDocumentStart(page); await tabTo(f => f.region === 'menubar' && f.name === 'File'); for (let i = 0; i < 16; i++) { const e = await press('ArrowDown'); if (/^Close/.test(e.focus?.name ?? '')) break; } await press('Enter'); });
await step('V14', async () => { for (let i = 0; i < 25; i++) await press('Shift+Tab'); });
await vo.stop();
await browser.close(); await desktop.close();
