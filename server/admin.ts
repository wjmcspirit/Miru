import { promises as fs } from "node:fs"
import type { IncomingMessage, ServerResponse } from "node:http"
import os from "node:os"
import path from "node:path"
import { randomBytes } from "node:crypto"
import { spawn } from "node:child_process"
import { hasPassword, networkAddresses, passwordMatches, type MiruConfig } from "./config"

/**
 * The server's own web pages: the first-run setup and the dashboard that replaces it afterwards.
 * They are what makes this a server rather than a script - folders, account and address are set
 * here, and the television app is pointed at whatever this page calls its address.
 */

export interface AdminStats {
  items: number
  movies: number
  shows: number
  scanning: boolean
  lastScan: string | null
  folders: { path: string; videos: number; exists: boolean }[]
}

export interface AdminBridge {
  config: () => MiruConfig
  persist: (config: MiruConfig) => Promise<void>
  apply: (next: { serverName?: string; userName?: string; password?: string; folders?: string[] }) => Promise<void>
  rescan: () => Promise<void>
  stats: () => AdminStats
  port: () => number
  host: () => string
  launcher: () => string
  /** A web file's URL, marked so a replaced image is not served from a stale cache. */
  asset: (name: string) => string
  version: string
  log: (message: string) => void
}

const SESSION_COOKIE = "miru_admin"
const sessions = new Map<string, number>()
const SESSION_MS = 12 * 60 * 60 * 1000

function cookies(req: IncomingMessage) {
  const header = req.headers.cookie || ""
  const found: Record<string, string> = {}
  for (const part of header.split(";")) {
    const index = part.indexOf("=")
    if (index === -1) continue
    found[part.slice(0, index).trim()] = decodeURIComponent(part.slice(index + 1).trim())
  }
  return found
}

function isLoopback(req: IncomingMessage) {
  const address = req.socket.remoteAddress || ""
  return address === "127.0.0.1" || address === "::1" || address === "::ffff:127.0.0.1"
}

function signedIn(req: IncomingMessage) {
  const token = cookies(req)[SESSION_COOKIE]
  if (!token) return false
  const expires = sessions.get(token)
  if (!expires) return false
  if (expires < Date.now()) {
    sessions.delete(token)
    return false
  }
  return true
}

function json(res: ServerResponse, status: number, body: unknown) {
  const text = JSON.stringify(body)
  res.writeHead(status, {
    "content-type": "application/json; charset=utf-8",
    "content-length": Buffer.byteLength(text),
    "cache-control": "no-store",
  })
  res.end(text)
}

async function body(req: IncomingMessage) {
  const chunks: Buffer[] = []
  let size = 0
  for await (const chunk of req) {
    size += chunk.length
    if (size > 1024 * 1024) throw new Error("That request is too large.")
    chunks.push(Buffer.from(chunk))
  }
  if (chunks.length === 0) return {} as Record<string, unknown>
  try {
    return JSON.parse(Buffer.concat(chunks).toString("utf8")) as Record<string, unknown>
  } catch {
    return {} as Record<string, unknown>
  }
}

function listOf(value: unknown): string[] {
  if (!Array.isArray(value)) return []
  return value.map((entry) => String(entry).trim()).filter(Boolean)
}

async function directoryExists(target: string) {
  try {
    return (await fs.stat(target)).isDirectory()
  } catch {
    return false
  }
}

let driveCache: { at: number; drives: { name: string; path: string }[] } | null = null

/**
 * The drives of this machine. Asking Windows once is quick; asking about every letter of the
 * alphabet is not, because a missing or disconnected drive can hold the answer for seconds.
 */
function listDrives(): Promise<{ name: string; path: string }[]> {
  if (driveCache && Date.now() - driveCache.at < 60_000) return Promise.resolve(driveCache.drives)
  if (process.platform !== "win32") {
    driveCache = { at: Date.now(), drives: [{ name: "/", path: "/" }] }
    return Promise.resolve(driveCache.drives)
  }
  return new Promise((resolve) => {
    const child = spawn(
      "powershell.exe",
      ["-NoProfile", "-NonInteractive", "-Command", "Get-PSDrive -PSProvider FileSystem | ForEach-Object { $_.Name }"],
      { windowsHide: true },
    )
    let output = ""
    const finish = () => {
      const drives = output
        .split(/\r?\n/)
        .map((line) => line.trim())
        .filter((line) => /^[A-Za-z]$/.test(line))
        .map((letter) => ({ name: `${letter.toUpperCase()}:\\`, path: `${letter.toUpperCase()}:\\` }))
      driveCache = { at: Date.now(), drives }
      resolve(drives)
    }
    child.stdout?.on("data", (chunk: Buffer) => {
      output += chunk.toString()
    })
    child.on("error", () => resolve([]))
    child.on("exit", finish)
    setTimeout(() => {
      try {
        child.kill()
      } catch {
        // It has already exited.
      }
      finish()
    }, 4000)
  })
}

async function browse(target: string) {
  const requested = target && target.trim() ? path.resolve(target.trim()) : ""
  const dirs: { name: string; path: string }[] = []
  const drives = await listDrives()

  let current = requested
  if (!current || !(await directoryExists(current))) {
    current = os.homedir()
    if (!(await directoryExists(current))) current = drives[0]?.path || ""
  }

  try {
    const entries = await fs.readdir(current, { withFileTypes: true })
    for (const entry of entries) {
      if (!entry.isDirectory() || entry.name.startsWith(".")) continue
      if (entry.name === "System Volume Information" || entry.name === "$RECYCLE.BIN") continue
      dirs.push({ name: entry.name, path: path.join(current, entry.name) })
    }
  } catch {
    // An unreadable folder is shown empty rather than as an error.
  }

  const parent = path.dirname(current)
  return {
    path: current,
    parent: parent && parent !== current && current !== path.parse(current).root ? parent : "",
    dirs: dirs.sort((a, b) => a.name.localeCompare(b.name)),
    drives,
    home: os.homedir(),
    videos: await countVideos(current),
  }
}

async function countVideos(target: string) {
  let count = 0
  const walk = async (dir: string, depth: number) => {
    if (count > 5000) return
    const entries = await fs.readdir(dir, { withFileTypes: true }).catch(() => null)
    if (!entries) return
    for (const entry of entries) {
      if (entry.name.startsWith(".") || entry.name.startsWith("$")) continue
      const full = path.join(dir, entry.name)
      if (entry.isDirectory()) {
        if (depth < 3) await walk(full, depth + 1)
        continue
      }
      if (/\.(mp4|m4v|mkv|webm|mov|avi|ts|m2ts|mpg|mpeg|wmv|ogv|3gp|flv)$/i.test(entry.name)) count += 1
    }
  }
  await walk(target, 0)
  return count
}

function page(version: string, mark: string) {
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width, initial-scale=1" />
<title>Miru Server</title>
<style>
:root {
  --bg: #08090c; --panel: #101219; --panel-2: #151824; --line: #222635; --text: #e9ecf3;
  --muted: #8b93a7; --accent: #f2c14e; --accent-ink: #1a1407; --ok: #4ecb8f; --bad: #ef6b6b;
}
* { box-sizing: border-box; }
body {
  margin: 0; background: radial-gradient(1200px 600px at 20% -10%, #17203a 0%, var(--bg) 60%);
  color: var(--text); font: 15px/1.5 "Segoe UI Variable Text", "Segoe UI", system-ui, sans-serif;
  min-height: 100vh;
}
a { color: var(--accent); text-decoration: none; }
a:hover { text-decoration: underline; }
.top {
  display: flex; align-items: center; gap: 14px; padding: 18px 28px;
  border-bottom: 1px solid var(--line); background: rgba(8,9,12,.7); backdrop-filter: blur(8px);
  position: sticky; top: 0; z-index: 5;
}
.mark {
  width: 34px; height: 34px; border-radius: 10px; display: block; object-fit: cover;
}
.brand { display: flex; flex-direction: column; line-height: 1.15; }
.brand b { font-size: 15px; letter-spacing: .2px; }
.brand span { font-size: 11.5px; color: var(--muted); letter-spacing: .8px; text-transform: uppercase; }
.top .spacer { flex: 1; }
.wrap { max-width: 1060px; margin: 0 auto; padding: 34px 28px 64px; }
h1 { font-size: 27px; margin: 0 0 6px; letter-spacing: -.4px; }
h2 { font-size: 15px; margin: 0; letter-spacing: .2px; }
p.lead { color: var(--muted); margin: 0 0 26px; max-width: 62ch; }
.btn {
  appearance: none; border: 1px solid var(--line); background: var(--panel-2); color: var(--text);
  padding: 9px 15px; border-radius: 9px; font: inherit; font-size: 14px; cursor: pointer;
}
.btn:hover { border-color: #333a4d; background: #1b1f2c; }
.btn.primary { background: var(--accent); border-color: var(--accent); color: var(--accent-ink); font-weight: 650; }
.btn.primary:hover { background: #ffce5c; }
.btn.ghost { background: transparent; }
.btn.small { padding: 5px 10px; font-size: 12.5px; border-radius: 7px; }
.btn:disabled { opacity: .5; cursor: default; }
.card { background: linear-gradient(180deg, var(--panel-2), var(--panel)); border: 1px solid var(--line); border-radius: 16px; padding: 22px; }
.card + .card { margin-top: 18px; }
.card > header { display: flex; align-items: center; gap: 12px; margin-bottom: 14px; }
.card > header .spacer { flex: 1; }
.hint { color: var(--muted); font-size: 13px; margin: 6px 0 0; }
.mono { font-family: "Cascadia Mono", Consolas, monospace; font-size: 13px; }
label { display: block; font-size: 12.5px; color: var(--muted); letter-spacing: .3px; text-transform: uppercase; margin-bottom: 6px; }
input[type=text], input[type=password] {
  width: 100%; padding: 10px 12px; border-radius: 10px; border: 1px solid var(--line);
  background: #0b0d13; color: var(--text); font: inherit;
}
input:focus { outline: 2px solid rgba(242,193,78,.45); outline-offset: 1px; border-color: var(--accent); }
.row { display: grid; gap: 16px; grid-template-columns: 1fr 1fr; }
.field { margin-bottom: 16px; }
.folder { display: flex; align-items: center; gap: 12px; padding: 12px 14px; border: 1px solid var(--line); border-radius: 12px; background: #0c0e14; }
.folder + .folder { margin-top: 8px; }
.folder .path { flex: 1; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.folder .count { color: var(--muted); font-size: 12.5px; white-space: nowrap; }
.pill { display: inline-flex; align-items: center; gap: 7px; font-size: 12.5px; color: var(--muted); }
.dot { width: 8px; height: 8px; border-radius: 50%; background: var(--ok); box-shadow: 0 0 10px rgba(78,203,143,.7); }
.dot.busy { background: var(--accent); box-shadow: 0 0 10px rgba(242,193,78,.7); animation: pulse 1.1s infinite ease-in-out; }
@keyframes pulse { 50% { opacity: .35; } }
.steps { display: flex; gap: 10px; margin: 0 0 26px; padding: 0; list-style: none; }
.steps li { font-size: 12.5px; color: var(--muted); padding: 6px 12px; border-radius: 999px; border: 1px solid var(--line); }
.steps li.now { color: var(--accent-ink); background: var(--accent); border-color: var(--accent); font-weight: 650; }
.steps li.done { color: var(--text); border-color: #3a4257; }
.actions { display: flex; gap: 10px; align-items: center; margin-top: 20px; }
.actions .spacer { flex: 1; }
.address { display: flex; align-items: center; gap: 10px; padding: 7px 0; border-bottom: 1px dashed var(--line); }
.address:last-child { border-bottom: 0; }
.address .mono { flex: 1; }
.note { border-left: 3px solid var(--accent); padding: 10px 14px; background: rgba(242,193,78,.07); border-radius: 0 10px 10px 0; color: #e8dcbf; font-size: 13.5px; }
.error { color: #ffb4b4; font-size: 13.5px; margin-top: 10px; }
.grid2 { display: grid; grid-template-columns: 1.35fr 1fr; gap: 18px; align-items: start; }
.modal { position: fixed; inset: 0; background: rgba(3,4,7,.72); display: none; align-items: center; justify-content: center; padding: 24px; z-index: 20; }
.modal.open { display: flex; }
.sheet { width: min(680px, 100%); background: var(--panel); border: 1px solid var(--line); border-radius: 18px; padding: 20px; }
.crumbs { display: flex; gap: 8px; align-items: center; margin-bottom: 12px; flex-wrap: wrap; }
.list { max-height: 320px; overflow: auto; border: 1px solid var(--line); border-radius: 12px; background: #0b0d13; }
.list button {
  display: flex; width: 100%; text-align: left; gap: 10px; align-items: center; padding: 10px 13px;
  background: none; border: 0; border-bottom: 1px solid #171a24; color: var(--text); font: inherit; cursor: pointer;
}
.list button:hover { background: #141826; }
.list .empty { padding: 16px; color: var(--muted); font-size: 13.5px; }
.toggle { display: flex; align-items: center; gap: 12px; }
.toggle input { width: 18px; height: 18px; accent-color: var(--accent); }
footer { color: #596074; font-size: 12px; margin-top: 34px; text-align: center; }
@media (max-width: 880px) { .grid2, .row { grid-template-columns: 1fr; } }
</style>
</head>
<body>
<div class="top">
  <img class="mark" src="${mark}" alt="Miru" />
  <div class="brand"><b id="brand-name">Miru Server</b><span>Server ${version}</span></div>
  <div class="spacer"></div>
  <a class="btn ghost" id="open-app" href="/" target="_blank" rel="noreferrer">Open Miru</a>
  <button class="btn ghost" id="sign-out" hidden>Sign out</button>
</div>
<main class="wrap" id="root">
  <p class="hint">Loading…</p>
</main>
<div class="modal" id="picker">
  <div class="sheet">
    <div style="display:flex;align-items:center;gap:12px;margin-bottom:6px">
      <h2 style="flex:1">Choose a folder</h2>
      <button class="btn small ghost" id="pick-close">Close</button>
    </div>
    <div class="crumbs" id="crumbs"></div>
    <div class="list" id="listing"></div>
    <div style="display:flex;gap:10px;margin-top:14px;align-items:center">
      <span class="hint" id="pick-count" style="margin:0;flex:1"></span>
      <button class="btn" id="pick-up">Up</button>
      <button class="btn primary" id="pick-use">Use this folder</button>
    </div>
  </div>
</div>
<script>
const root = document.getElementById('root');
let state = null;
let setupStep = 1;

function esc(value) {
  return String(value == null ? '' : value).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}

async function api(pathname, options) {
  const response = await fetch('/admin/api' + pathname, Object.assign({ headers: { 'content-type': 'application/json' } }, options || {}));
  if (response.status === 401) { state = null; renderLogin(); throw new Error('Sign in first.'); }
  const data = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(data.error || 'That did not work.');
  return data;
}

function countLine(folder) {
  if (!folder.exists) return 'folder is missing';
  if (folder.videos === 0 && state && state.status && state.status.scanning) return 'scanning…';
  return folder.videos + (folder.videos === 1 ? ' video' : ' videos');
}

function statusLine() {
  if (!state.status) return '';
  if (state.status.scanning) return 'Scanning your folders…';
  const when = state.status.lastScan ? new Date(state.status.lastScan).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' }) : '';
  return state.status.items.toLocaleString() + ' titles' + (when ? ' · scanned ' + when : '');
}

function renderLogin() {
  root.innerHTML =
    '<h1>Sign in</h1><p class="lead">This server is managed over the network, so the dashboard asks for the password set up on it.</p>' +
    '<div class="card" style="max-width:420px"><div class="field"><label for="pw">Password</label><input id="pw" type="password" autofocus /></div>' +
    '<div class="actions"><button class="btn primary" id="pw-go">Sign in</button></div><div class="error" id="err"></div></div>';
  const go = async () => {
    try {
      await api('/login', { method: 'POST', body: JSON.stringify({ password: document.getElementById('pw').value }) });
      await load();
    } catch (error) {
      document.getElementById('err').textContent = error.message;
    }
  };
  document.getElementById('pw-go').onclick = go;
  document.getElementById('pw').onkeydown = (event) => { if (event.key === 'Enter') go(); };
}

function renderSetup() {
  const folders = state.folders || [];
  const step = setupStep;
  let body = '';
  if (step === 1) {
    body =
      '<div class="card"><header><h2>Name your server</h2></header>' +
      '<div class="row"><div class="field"><label for="server-name">Server name</label><input id="server-name" type="text" value="' + esc(state.serverName) + '" /></div>' +
      '<div class="field"><label for="user-name">Account name</label><input id="user-name" type="text" value="' + esc(state.userName) + '" /></div></div>' +
      '<div class="field"><label for="password">Password (optional)</label><input id="password" type="password" placeholder="Leave empty to let anyone on your network watch" /></div>' +
      '<p class="hint">This is the account every television and phone signs in with. A password is recommended if other people share your network.</p>' +
      '<div class="actions"><span class="spacer"></span><button class="btn primary" id="next">Continue</button></div><div class="error" id="err"></div></div>';
  } else if (step === 2) {
    body =
      '<div class="card"><header><h2>Add your folders</h2><span class="spacer"></span><button class="btn small" id="add-folder">+ Add folder</button></header>' +
      (folders.length === 0
        ? '<p class="hint">Point Miru at the folders that hold your films and shows. Each one is scanned once and kept up to date.</p>'
        : folders.map((folder) => '<div class="folder"><span class="path mono">' + esc(folder.path) + '</span><span class="count">' + esc(countLine(folder)) + '</span><button class="btn small ghost" data-remove="' + esc(folder.path) + '">Remove</button></div>').join('')) +
      '<div class="actions"><button class="btn ghost" id="back">Back</button><span class="spacer"></span><button class="btn primary" id="finish"' + (folders.length === 0 ? ' disabled' : '') + '>Finish setup</button></div><div class="error" id="err"></div></div>';
  } else {
    body =
      '<div class="card"><header><h2>Scanning your library</h2></header>' +
      '<p class="hint" id="scan-line">Reading your folders. A large library takes a minute the first time.</p>' +
      '<div class="actions"><button class="btn primary" id="to-dash" disabled>Open dashboard</button></div></div>';
  }

  root.innerHTML =
    '<h1>Set up Miru Server</h1><p class="lead">A server of your own, on your own machine. It reads the video files you already have and serves them to the Miru app on your TV, Firestick, phone or this computer.</p>' +
    '<ul class="steps"><li class="' + (step === 1 ? 'now' : 'done') + '">1 · Server</li><li class="' + (step === 2 ? 'now' : step > 2 ? 'done' : '') + '">2 · Folders</li><li class="' + (step === 3 ? 'now' : '') + '">3 · Scan</li></ul>' +
    body;

  if (step === 1) {
    document.getElementById('next').onclick = async () => {
      try {
        await api('/setup', {
          method: 'POST',
          body: JSON.stringify({
            serverName: document.getElementById('server-name').value,
            userName: document.getElementById('user-name').value,
            password: document.getElementById('password').value,
            folders: (state.folders || []).map((folder) => folder.path),
            step: 'identity',
          }),
        });
        setupStep = 2;
        await load();
      } catch (error) {
        document.getElementById('err').textContent = error.message;
      }
    };
  } else if (step === 2) {
    document.getElementById('add-folder').onclick = () => openPicker();
    document.getElementById('back').onclick = () => { setupStep = 1; render(); };
    document.querySelectorAll('[data-remove]').forEach((button) => {
      button.onclick = async () => {
        const remaining = (state.folders || []).map((folder) => folder.path).filter((value) => value !== button.dataset.remove);
        await api('/setup', { method: 'POST', body: JSON.stringify({ folders: remaining, step: 'folders' }) });
        await load();
      };
    });
    document.getElementById('finish').onclick = async () => {
      setupStep = 3;
      renderSetup();
      try {
        await api('/setup', { method: 'POST', body: JSON.stringify({ folders: (state.folders || []).map((folder) => folder.path), step: 'complete' }) });
      } catch (error) {
        document.getElementById('scan-line').textContent = error.message;
      }
      await load();
    };
  } else {
    const tick = async () => {
      await load();
      const done = state && state.setupComplete && state.status && !state.status.scanning;
      if (done) {
        const button = document.getElementById('to-dash');
        if (button) {
          button.disabled = false;
          button.onclick = () => { setupStep = 1; render(); };
        }
        const line = document.getElementById('scan-line');
        if (line) line.textContent = state.status.items.toLocaleString() + ' titles ready.';
        return;
      }
      if (state && !state.setupComplete && setupStep === 3) { renderSetup(); setTimeout(tick, 1500); }
      else if (state && state.status && state.status.scanning) setTimeout(tick, 1500);
    };
    if (state && state.status && state.status.scanning) setTimeout(tick, 1500);
    else {
      const button = document.getElementById('to-dash');
      if (button) { button.disabled = false; button.onclick = () => { setupStep = 1; render(); }; }
    }
  }
}

function renderDashboard() {
  const urls = state.urls || [];
  const lan = urls.filter((url) => !/127\.0\.0\.1|localhost/.test(url));
  const local = urls.find((url) => /127\.0\.0\.1|localhost/.test(url)) || urls[0] || '';
  root.innerHTML =
    '<h1>' + esc(state.serverName) + '</h1><p class="lead">Your server is running on this computer. Point the Miru app at one of the addresses below, or open it here.</p>' +
    '<div class="grid2">' +
      '<div>' +
        '<div class="card"><header><h2>Library</h2><span class="spacer"></span><span class="pill"><span class="dot' + (state.status.scanning ? ' busy' : '') + '"></span><span id="scan-state">' + esc(statusLine()) + '</span></span></header>' +
          ((state.folders || []).map((folder) => '<div class="folder"><span class="path mono">' + esc(folder.path) + '</span><span class="count">' + esc(countLine(folder)) + '</span><button class="btn small ghost" data-remove="' + esc(folder.path) + '">Remove</button></div>').join('') || '<p class="hint">No folders yet.</p>') +
          '<div class="actions"><button class="btn" id="add-folder">+ Add folder</button><span class="spacer"></span><button class="btn primary" id="scan">Scan now</button></div>' +
          '<div class="error" id="err"></div>' +
        '</div>' +
        '<div class="card"><header><h2>Account</h2></header>' +
          '<div class="field"><label>Account name</label><div class="mono">' + esc(state.userName) + '</div></div>' +
          // A real form, so Enter in either box saves. Plain divs left Enter doing nothing at all,
          // which read as a password that saved and then went back to the old one.
          '<form id="password-form">' +
            '<div class="row"><div class="field"><label for="new-password">' + (state.hasPassword ? 'Change password' : 'Set a password') + '</label><input id="new-password" type="password" autocomplete="new-password" placeholder="' + (state.hasPassword ? 'New password' : 'No password is set') + '" /></div>' +
            '<div class="field"><label for="confirm-password">Confirm</label><input id="confirm-password" type="password" autocomplete="new-password" /></div></div>' +
            '<div class="actions"><span class="spacer"></span><button class="btn" id="save-password" type="submit">Save password</button></div><div class="error" id="pw-err"></div><div class="hint" id="pw-note"></div>' +
          '</form>' +
        '</div>' +
      '</div>' +
      '<div>' +
        '<div class="card"><header><h2>Addresses</h2></header>' +
          (local ? '<div class="address"><span class="mono">' + esc(local) + '</span><a class="btn small" href="' + esc(local) + '" target="_blank" rel="noreferrer">Open</a></div>' : '') +
          lan.map((url) => '<div class="address"><span class="mono">' + esc(url) + '</span><button class="btn small ghost" data-copy="' + esc(url) + '">Copy</button></div>').join('') +
          '<p class="hint">Use a 192.168 address on your TV, Firestick or phone. The app finds this server on its own when it is on the same network.</p>' +
          '<div class="actions"><button class="btn ghost" id="copy-all">Copy all addresses</button></div>' +
        '</div>' +
        '<div class="card"><header><h2>Startup</h2></header>' +
          '<div class="toggle"><input type="checkbox" id="startup"' + (state.startAtLogin ? ' checked' : '') + ' /><label for="startup" style="margin:0;text-transform:none;letter-spacing:0;font-size:14px;color:var(--text)">Start Miru when I sign in to Windows</label></div>' +
          '<p class="hint">The tray app keeps the server running in the background. Use the tray menu to open it, restart it or quit.</p>' +
        '</div>' +
      '</div>' +
    '</div>' +
    '<footer>Miru Server · ' + state.items + '</footer>';

  document.getElementById('scan').onclick = async () => {
    try {
      await api('/scan', { method: 'POST', body: '{}' });
      await load();
    } catch (error) {
      document.getElementById('err').textContent = error.message;
    }
  };
  document.getElementById('add-folder').onclick = () => openPicker();
  document.querySelectorAll('[data-remove]').forEach((button) => {
    button.onclick = async () => {
      const remaining = (state.folders || []).map((folder) => folder.path).filter((value) => value !== button.dataset.remove);
      try {
        await api('/config', { method: 'POST', body: JSON.stringify({ folders: remaining }) });
        await load();
      } catch (error) {
        document.getElementById('err').textContent = error.message;
      }
    };
  });
  const savePassword = async () => {
    const first = document.getElementById('new-password').value;
    const second = document.getElementById('confirm-password').value;
    const target = document.getElementById('pw-err');
    target.textContent = '';
    if (!first && !second) { target.textContent = 'Type the new password in both boxes, then save.'; return; }
    if (first !== second) { target.textContent = 'The two passwords are not the same.'; return; }
    try {
      await api('/password', { method: 'POST', body: JSON.stringify({ password: first }) });
      document.getElementById('new-password').value = '';
      document.getElementById('confirm-password').value = '';
      // Saving redraws the page, so the confirmation is written into the card that replaces it.
      await load();
      const note = document.getElementById('pw-note');
      if (note) note.textContent = 'Password saved. It is used from now on, after a restart too.';
    } catch (error) {
      target.textContent = error.message;
    }
  };
  const passwordForm = document.getElementById('password-form');
  if (passwordForm) passwordForm.onsubmit = (event) => { event.preventDefault(); void savePassword(); };
  document.getElementById('startup').onchange = async (event) => {
    try {
      await api('/startup', { method: 'POST', body: JSON.stringify({ startAtLogin: event.target.checked }) });
    } catch (error) {
      event.target.checked = !event.target.checked;
    }
  };
  document.querySelectorAll('[data-copy]').forEach((button) => {
    button.onclick = () => navigator.clipboard.writeText(button.dataset.copy).then(() => { button.textContent = 'Copied'; });
  });
  document.getElementById('copy-all').onclick = () => navigator.clipboard.writeText(urls.join('\\n'));
}

async function load() {
  const data = await api('/state');
  state = data;
  document.getElementById('brand-name').textContent = data.serverName;
  document.getElementById('sign-out').hidden = !data.hasPassword;
  document.getElementById('open-app').href = data.localUrl || '/';
  if (!data.setupComplete && location.pathname.indexOf('setup') === -1) {
    history.replaceState(null, '', '/setup');
  }
  if (data.setupComplete && location.pathname.indexOf('setup') !== -1) {
    history.replaceState(null, '', '/admin');
  }
  render();
}

function render() {
  if (!state) return;
  if (!state.setupComplete) renderSetup();
  else renderDashboard();
}

// Folder picker
let pickerPath = '';
async function showFolder(target) {
  const data = await api('/browse' + (target ? '?path=' + encodeURIComponent(target) : ''));
  pickerPath = data.path;
  document.getElementById('pick-count').textContent = data.videos + (data.videos === 1 ? ' video here' : ' videos here');
  document.getElementById('crumbs').innerHTML =
    '<span class="mono" style="flex:1">' + esc(data.path) + '</span>' +
    data.drives.map((drive) => '<button class="btn small ghost" data-drive="' + esc(drive.path) + '">' + esc(drive.name) + '</button>').join('') +
    '<button class="btn small ghost" data-drive="' + esc(data.home) + '">Home</button>';
  document.getElementById('crumbs').querySelectorAll('[data-drive]').forEach((button) => {
    button.onclick = () => showFolder(button.dataset.drive);
  });
  document.getElementById('pick-up').disabled = !data.parent;
  document.getElementById('pick-up').onclick = () => { if (data.parent) showFolder(data.parent); };
  document.getElementById('listing').innerHTML = data.dirs.length
    ? data.dirs.map((dir) => '<button data-dir="' + esc(dir.path) + '">📁 <span>' + esc(dir.name) + '</span></button>').join('')
    : '<div class="empty">No folders you can read here.</div>';
  document.getElementById('listing').querySelectorAll('[data-dir]').forEach((button) => {
    button.onclick = () => showFolder(button.dataset.dir);
  });
}

function openPicker() {
  document.getElementById('picker').classList.add('open');
  showFolder(pickerPath || '').catch(() => {});
}

document.getElementById('pick-close').onclick = () => document.getElementById('picker').classList.remove('open');
document.getElementById('pick-use').onclick = async () => {
  const current = (state.folders || []).map((folder) => folder.path);
  if (current.some((value) => value.toLowerCase() === pickerPath.toLowerCase())) {
    document.getElementById('picker').classList.remove('open');
    return;
  }
  const next = current.concat(pickerPath);
  try {
    if (state.setupComplete) await api('/config', { method: 'POST', body: JSON.stringify({ folders: next }) });
    else await api('/setup', { method: 'POST', body: JSON.stringify({ folders: next, step: 'folders' }) });
    document.getElementById('picker').classList.remove('open');
    await load();
  } catch (error) {
    document.getElementById('pick-count').textContent = error.message;
  }
};

document.getElementById('sign-out').onclick = async () => {
  await api('/logout', { method: 'POST', body: '{}' }).catch(() => {});
  state = null;
  renderLogin();
};

load().catch((error) => { if (!state) renderLogin(); });
setInterval(() => { if (state && state.status && state.status.scanning) load().catch(() => {}); }, 2500);
</script>
</body>
</html>`
}

/**
 * Handles every request under /admin and /setup. Returns false when the address is not the
 * dashboard's, so the media routes can answer it.
 */
export async function handleAdmin(
  req: IncomingMessage,
  res: ServerResponse,
  url: URL,
  method: string,
  bridge: AdminBridge,
): Promise<boolean> {
  const pathname = url.pathname
  const isPage = pathname === "/admin" || pathname === "/admin/" || pathname === "/setup" || pathname === "/setup/"
  const isApi = pathname.startsWith("/admin/api/")
  if (!isPage && !isApi) return false

  if (isPage && method === "GET") {
    const html = page(bridge.version, bridge.asset("miru-server.png"))
    res.writeHead(200, {
      "content-type": "text/html; charset=utf-8",
      "content-length": Buffer.byteLength(html),
      "cache-control": "no-store",
    })
    res.end(html)
    return true
  }

  if (!isApi) return false

  const route = pathname.slice("/admin/api".length)
  const config = bridge.config()
  const authorized = hasPassword(config) ? signedIn(req) : isLoopback(req)

  if (route === "/login" && method === "POST") {
    const given = String((await body(req)).password ?? "")
    if (!passwordMatches(config, given)) {
      json(res, 401, { error: "That password is not correct." })
      return true
    }
    const token = randomBytes(24).toString("hex")
    sessions.set(token, Date.now() + SESSION_MS)
    res.setHeader("set-cookie", `${SESSION_COOKIE}=${token}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${SESSION_MS / 1000}`)
    json(res, 200, { ok: true })
    return true
  }

  if (route === "/logout" && method === "POST") {
    const token = cookies(req)[SESSION_COOKIE]
    if (token) sessions.delete(token)
    res.setHeader("set-cookie", `${SESSION_COOKIE}=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0`)
    json(res, 200, { ok: true })
    return true
  }

  if (!authorized) {
    json(res, 401, { error: "Sign in to manage this server." })
    return true
  }

  const urls = () => {
    const port = bridge.port()
    const addresses = networkAddresses().map((address) => `http://${address}:${port}`)
    const local = `http://127.0.0.1:${port}`
    return { localUrl: local, urls: [local, ...addresses] }
  }

  const stateOf = () => {
    const stats = bridge.stats()
    const current = bridge.config()
    return {
      setupComplete: current.setupComplete,
      setupAllowed: !current.setupComplete || isLoopback(req) || signedIn(req),
      serverName: current.serverName,
      userName: current.userName,
      hasPassword: hasPassword(current),
      folders: stats.folders,
      startAtLogin: current.startAtLogin,
      port: bridge.port(),
      host: bridge.host(),
      version: bridge.version,
      items: stats.items,
      status: stats,
      hostname: os.hostname(),
      ...urls(),
    }
  }

  if (route === "/state" && method === "GET") {
    json(res, 200, stateOf())
    return true
  }

  if (route === "/browse" && method === "GET") {
    json(res, 200, await browse(url.searchParams.get("path") || ""))
    return true
  }

  if (route === "/setup" && method === "POST") {
    const payload = await body(req)
    const step = String(payload.step || "")
    if (bridge.config().setupComplete && step !== "folders") {
      json(res, 403, { error: "This server is already set up." })
      return true
    }
    if (!isLoopback(req) && !signedIn(req)) {
      json(res, 403, { error: "Finish setting up the server on the computer it runs on." })
      return true
    }
    if (step === "identity") {
      const serverName = String(payload.serverName ?? "").trim()
      const userName = String(payload.userName ?? "").trim()
      if (!serverName) { json(res, 400, { error: "Give the server a name." }); return true }
      if (!userName) { json(res, 400, { error: "Give the account a name." }); return true }
      await bridge.apply({
        serverName,
        userName,
        password: String(payload.password ?? ""),
        folders: listOf(payload.folders),
      })
      json(res, 200, { ok: true })
      return true
    }
    if (step === "folders") {
      const folders = listOf(payload.folders)
      for (const folder of folders) {
        if (!(await directoryExists(folder))) {
          json(res, 400, { error: `That folder cannot be read: ${folder}` })
          return true
        }
      }
      await bridge.apply({ folders })
      json(res, 200, { ok: true })
      return true
    }
    if (step === "complete") {
      const folders = listOf(payload.folders)
      for (const folder of folders) {
        if (!(await directoryExists(folder))) {
          json(res, 400, { error: `That folder cannot be read: ${folder}` })
          return true
        }
      }
      const next = { ...bridge.config(), setupComplete: true, folders }
      await bridge.persist(next)
      await bridge.apply({ folders })
      json(res, 200, { ok: true })
      return true
    }
    json(res, 400, { error: "Unknown setup step." })
    return true
  }

  if (route === "/config" && method === "POST") {
    const payload = await body(req)
    const patch: { folders?: string[]; serverName?: string; userName?: string } = {}
    if (payload.folders !== undefined) {
      const folders = listOf(payload.folders)
      for (const folder of folders) {
        if (!(await directoryExists(folder))) {
          json(res, 400, { error: `That folder cannot be read: ${folder}` })
          return true
        }
      }
      patch.folders = folders
    }
    if (payload.serverName !== undefined) {
      const name = String(payload.serverName).trim()
      if (!name) { json(res, 400, { error: "Give the server a name." }); return true }
      patch.serverName = name
    }
    if (payload.userName !== undefined) {
      const name = String(payload.userName).trim()
      if (!name) { json(res, 400, { error: "Give the account a name." }); return true }
      patch.userName = name
    }
    const restartRequired = payload.port !== undefined && Number(payload.port) !== bridge.config().port
    await bridge.apply(patch)
    json(res, 200, { ok: true, restartRequired })
    return true
  }

  if (route === "/password" && method === "POST") {
    const password = String((await body(req)).password ?? "")
    await bridge.apply({ password })
    json(res, 200, { ok: true, hasPassword: Boolean(password) })
    return true
  }

  if (route === "/scan" && method === "POST") {
    void bridge.rescan().catch((error: unknown) => bridge.log(error instanceof Error ? error.message : "Scan failed."))
    json(res, 200, { ok: true })
    return true
  }

  if (route === "/startup" && method === "POST") {
    const wanted = Boolean((await body(req)).startAtLogin)
    const next = { ...bridge.config(), startAtLogin: wanted }
    await bridge.persist(next)
    await setStartup(wanted, bridge.launcher())
    json(res, 200, { ok: true, startup: wanted })
    return true
  }

  json(res, 404, { error: "Not found." })
  return true
}

/**
 * Windows starts the tray app itself at sign-in; the same registry value the tray menu writes, so
 * either switch works and neither fights the other.
 */
const STARTUP_KEY = "HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Run"

export function setStartup(enabled: boolean, launcher: string) {
  if (process.platform !== "win32") return Promise.resolve()
  const args = enabled
    ? ["add", STARTUP_KEY, "/v", "Miru Server", "/t", "REG_SZ", "/d", `wscript.exe "${launcher}"`, "/f"]
    : ["delete", STARTUP_KEY, "/v", "Miru Server", "/f"]
  return new Promise<void>((resolve) => {
    const child = spawn("reg", args, { windowsHide: true, stdio: "ignore" })
    child.on("error", () => resolve())
    child.on("exit", () => resolve())
  })
}

export function startupEnabled() {
  if (process.platform !== "win32") return Promise.resolve(false)
  return new Promise<boolean>((resolve) => {
    const child = spawn("reg", ["query", STARTUP_KEY, "/v", "Miru Server"], { windowsHide: true })
    let output = ""
    child.stdout?.on("data", (chunk: Buffer) => {
      output += chunk.toString()
    })
    child.on("error", () => resolve(false))
    child.on("exit", (code) => resolve(code === 0 && output.includes("Miru Server")))
  })
}
