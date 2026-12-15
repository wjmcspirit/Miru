/**
 * The server's own web pages: the first-run setup and the settings dashboard that replaces it.
 *
 * The dashboard is laid out like the app's Settings screen rather than as one long column of
 * forms: a short landing page of categories, each with the one line that says what is set now,
 * and a page of its own behind it. The work is the same - folders, account, addresses, metadata
 * and Live TV - but a viewer looks for one of those at a time, not all of them at once.
 */

export function adminPage(version: string, mark: string) {
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width, initial-scale=1" />
<title>TUVO SERVER</title>
<link rel="preconnect" href="https://fonts.googleapis.com" />
<link rel="preconnect" href="https://fonts.gstatic.com" crossorigin />
<link href="https://fonts.googleapis.com/css2?family=Outfit:wght@400;500;600&display=swap" rel="stylesheet" />
<style>
:root {
  --bg: #0A0D14; --surface: #0B0F19; --surface-2: #121A26; --line: #243048; --line-soft: #1A2232;
  --text: #F5F7FA; --muted: #9AA6B8; --quiet: #6B7788;
  --accent: #FF6B00; --accent-ink: #FFFFFF; --accent-soft: rgba(255, 107, 0, .12);
  --focus: #00E5FF; --focus-soft: rgba(0, 229, 255, .18); --blue: #0077FF;
  --ok: #4ecb8f; --bad: #ef6b6b;
}
* { box-sizing: border-box; }
html { color-scheme: dark; }
body {
  margin: 0; min-height: 100vh; color: var(--text);
  font: 15px/1.55 "Outfit", "Segoe UI Variable Text", "Segoe UI", system-ui, sans-serif;
  background:
    radial-gradient(1100px 520px at 12% -12%, rgba(0, 229, 255, .13) 0%, transparent 65%),
    radial-gradient(900px 460px at 100% 0%, rgba(255, 107, 0, .06) 0%, transparent 60%),
    var(--bg);
  -webkit-font-smoothing: antialiased;
}
a { color: var(--focus); text-decoration: none; }
a:hover { color: var(--blue); text-decoration: underline; }

.top {
  display: flex; align-items: center; gap: 14px; padding: 16px 28px;
  border-bottom: 1px solid var(--line-soft); background: rgba(11, 15, 25, .82);
  backdrop-filter: blur(10px); position: sticky; top: 0; z-index: 5;
}
.mark { width: 34px; height: 34px; border-radius: 10px; display: block; object-fit: cover; }
.brand { display: flex; flex-direction: column; line-height: 1.15; min-width: 0; }
.brand b { font-size: 15px; font-weight: 600; letter-spacing: .1px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.brand span { font-size: 11px; color: var(--quiet); letter-spacing: .12em; text-transform: uppercase; }
.top .spacer { flex: 1; }

.wrap { max-width: 880px; margin: 0 auto; padding: 44px 28px 72px; }

.settings-head { display: grid; gap: 6px; margin-bottom: 26px; }
.settings-head h1 { font-size: 34px; line-height: 1.1; letter-spacing: -.6px; margin: 0; font-weight: 600; }
.settings-head .hint { margin: 0; font-size: 14px; }
.settings-back {
  display: inline-flex; align-items: center; gap: 7px; width: fit-content;
  background: none; border: 0; padding: 0 0 4px; color: var(--muted);
  font: inherit; font-size: 13.5px; cursor: pointer;
}
.settings-back:hover { color: var(--text); }
.settings-back svg { flex: none; }

.settings-menu { display: grid; gap: 26px; }
.settings-group { display: grid; gap: 10px; }
.settings-group-name {
  font-size: 11.5px; font-weight: 500; letter-spacing: .14em; text-transform: uppercase;
  color: var(--quiet); margin: 0 2px;
}
.settings-cards { display: grid; gap: 8px; }
.settings-card {
  display: flex; align-items: center; gap: 18px; padding: 17px 20px;
  border: 1px solid var(--line); border-radius: 16px; color: var(--text);
  background: linear-gradient(180deg, var(--surface-2), var(--surface));
  transition: border-color .15s ease, background .15s ease;
}
.settings-card:hover { text-decoration: none; border-color: #2E3B52; background: #121A26; }
.settings-card-copy { display: grid; gap: 2px; flex: 1; min-width: 0; }
.settings-card-name { font-size: 17px; font-weight: 550; letter-spacing: -.1px; }
.settings-card .hint { margin: 0; font-size: 13px; }
.settings-card-value { font-size: 13px; color: var(--muted); text-align: right; white-space: nowrap; }
.chev { color: var(--quiet); flex: none; }
.settings-card:hover .chev { color: var(--muted); }

.settings-section { display: grid; gap: 14px; }
/* Grid layout: the home menu is a wall of tiles, and a section with several blocks lays them side by side. */
.wrap { max-width: 1180px; }
.settings-menu { grid-template-columns: repeat(auto-fill, minmax(320px, 1fr)); gap: 14px 18px; align-items: stretch; }
.settings-group, .settings-cards { display: contents; }
.settings-group-name { grid-column: 1 / -1; margin: 14px 2px 0; }
.settings-group:first-child .settings-group-name { margin-top: 0; }
.settings-card { min-height: 92px; }
.settings-card-value { align-self: flex-end; }
.settings-section { grid-template-columns: repeat(auto-fit, minmax(380px, 1fr)); align-items: start; }
.settings-section > .block:only-child, .settings-section > .full { grid-column: 1 / -1; }
.settings-section > .block { height: 100%; }
@media (max-width: 760px) { .settings-menu, .settings-section { grid-template-columns: 1fr; } }
.block {
  border: 1px solid var(--line); border-radius: 16px; background: var(--surface);
  padding: 18px 20px 20px;
}
.block > h3 {
  font-size: 11.5px; font-weight: 500; letter-spacing: .14em; text-transform: uppercase;
  color: var(--quiet); margin: 0 0 12px;
}
.block > h3:not(:first-child) { margin-top: 24px; }

.setting { display: flex; align-items: center; gap: 18px; padding: 15px 0; border-top: 1px solid var(--line-soft); }
.setting:first-of-type { border-top: 0; padding-top: 2px; }
.setting-copy { display: grid; gap: 2px; flex: 1; min-width: 0; }
.setting-name { font-size: 15.5px; }
.setting .hint { margin: 0; font-size: 13px; }
.setting .mono { overflow-wrap: anywhere; }

h2 { font-size: 17px; margin: 0; font-weight: 550; }
p.lead { color: var(--muted); margin: 0; max-width: 60ch; font-size: 14px; }
.hint { color: var(--muted); font-size: 13px; margin: 6px 0 0; }
.mono { font-family: "Cascadia Mono", Consolas, ui-monospace, monospace; font-size: 13px; }

.btn {
  appearance: none; border: 1px solid var(--line); background: var(--surface-2); color: var(--text);
  padding: 9px 15px; border-radius: 10px; font: inherit; font-size: 14px; line-height: 1.2;
  cursor: pointer; white-space: nowrap; transition: background .15s ease, border-color .15s ease;
}
.btn:hover { border-color: #333a4d; background: #1b1f2c; }
.btn.primary { background: var(--accent); border-color: var(--accent); color: var(--accent-ink); font-weight: 600; }
.btn.primary:hover { background: #FF8533; }
.btn:focus-visible { outline: 2px solid var(--focus); outline-offset: 3px; }
.btn.ghost { background: transparent; }
.btn.small { padding: 6px 11px; font-size: 12.5px; border-radius: 8px; }
.btn:disabled { opacity: .5; cursor: default; }
.actions { display: flex; gap: 10px; align-items: center; margin-top: 14px; }
.actions .spacer { flex: 1; }

.field { display: grid; gap: 6px; margin: 16px 0 0; }
label { font-size: 12px; color: var(--muted); letter-spacing: .06em; text-transform: uppercase; }
input[type=text], input[type=password], input[type=url], input[type=number], select {
  width: 100%; padding: 11px 13px; border-radius: 11px; border: 1px solid var(--line);
  background: #0A0D14; color: var(--text); font: inherit; font-size: 14px;
}
input:focus, select:focus { outline: none; border-color: var(--focus); box-shadow: 0 0 0 3px var(--focus-soft); }
input[type=checkbox] { width: 20px; height: 20px; accent-color: var(--accent); }
.key-row { display: flex; gap: 8px; align-items: center; }
.key-row input { flex: 1; min-width: 0; }
.row { display: grid; gap: 16px; grid-template-columns: 1fr 1fr; }

.card { border: 1px solid var(--line); border-radius: 16px; background: var(--surface); padding: 20px; }
.card + .card { margin-top: 14px; }
.card > header { display: flex; align-items: center; gap: 12px; margin-bottom: 12px; }
.card > header .spacer { flex: 1; }

.pill { display: inline-flex; align-items: center; gap: 7px; font-size: 12.5px; color: var(--muted); white-space: nowrap; }
.dot { width: 8px; height: 8px; border-radius: 50%; background: var(--ok); box-shadow: 0 0 10px rgba(78, 203, 143, .7); }
.dot.busy { background: var(--focus); box-shadow: 0 0 10px rgba(0, 229, 255, .7); animation: pulse 1.1s infinite ease-in-out; }
@keyframes pulse { 50% { opacity: .35; } }

.scan-panel { border: 0; padding: 0; margin: 0; }
.scan-panel:empty { display: none; }
.scan-head { display: flex; align-items: baseline; gap: 10px; flex-wrap: wrap; }
.scan-title { font-size: 13.5px; font-weight: 600; }
.scan-count { color: var(--muted); font-size: 12.5px; margin-left: auto; text-align: right; }
.bar { height: 6px; border-radius: 999px; background: #1a1e2b; overflow: hidden; margin: 10px 0 2px; }
.bar span { display: block; height: 100%; background: linear-gradient(90deg, var(--accent), var(--focus)); border-radius: 999px; transition: width .4s ease; }
.bar.unknown span { width: 35%; animation: scan-slide 1.4s infinite ease-in-out; }
@keyframes scan-slide { 0% { transform: translateX(-100%); } 100% { transform: translateX(300%); } }
.scan-file { white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.scan-line { margin: 8px 0 0; }
.scan-actions { display: flex; align-items: center; gap: 10px; margin-top: 10px; }
.scan-actions .spacer { flex: 1; }

.folder { display: flex; align-items: center; gap: 12px; padding: 12px 0; border-top: 1px solid var(--line-soft); }
.folder:first-of-type { border-top: 0; }
.folder .path { flex: 1; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.folder .count { color: var(--muted); font-size: 12.5px; white-space: nowrap; }
.folder .count.missing { color: #ffb4b4; }

.address { display: flex; align-items: center; gap: 10px; padding: 12px 0; border-top: 1px solid var(--line-soft); }
.address:first-of-type { border-top: 0; }
.address .mono { flex: 1; }

.steps { display: flex; gap: 8px; margin: 0 0 22px; padding: 0; list-style: none; flex-wrap: wrap; }
.steps li { font-size: 12.5px; color: var(--muted); padding: 6px 12px; border-radius: 999px; border: 1px solid var(--line); }
.steps li.now { color: var(--accent-ink); background: var(--accent); border-color: var(--accent); font-weight: 600; }
.steps li.done { color: var(--text); border-color: #3a4257; }

.note { border-left: 3px solid var(--focus); padding: 10px 14px; background: rgba(0, 229, 255, .10); border-radius: 0 10px 10px 0; color: #D8F7FF; font-size: 13.5px; }
.error { color: #ffb4b4; font-size: 13.5px; margin-top: 10px; }
footer { color: var(--quiet); font-size: 12px; margin-top: 34px; text-align: center; }

.modal { position: fixed; inset: 0; background: rgba(3, 6, 12, .78); display: none; align-items: center; justify-content: center; padding: 24px; z-index: 20; }
.modal.open { display: flex; }
.sheet { width: min(680px, 100%); background: var(--surface); border: 1px solid var(--line); border-radius: 18px; padding: 20px; }
.crumbs { display: flex; gap: 8px; align-items: center; margin-bottom: 12px; flex-wrap: wrap; }
.list { max-height: 320px; overflow: auto; border: 1px solid var(--line); border-radius: 12px; background: #0A0D14; }
.list button {
  display: flex; width: 100%; text-align: left; gap: 10px; align-items: center; padding: 10px 13px;
  background: none; border: 0; border-bottom: 1px solid #1A2232; color: var(--text); font: inherit; cursor: pointer;
}
.list button:hover { background: #121A26; }
.list .empty { padding: 16px; color: var(--muted); font-size: 13.5px; }

@media (max-width: 720px) {
  .wrap { padding: 30px 18px 56px; }
  .settings-card { flex-wrap: wrap; }
  .settings-card-value { width: 100%; text-align: left; padding-left: 2px; }
  .row { grid-template-columns: 1fr; }
}
</style>
</head>
<body>
<div class="top">
  <img class="mark" src="${mark}" alt="TUVO" />
  <div class="brand"><b id="brand-name">TUVO SERVER</b><span>SERVER ${version}</span></div>
  <div class="spacer"></div>
  <a class="btn ghost" id="open-app" href="/" target="_blank" rel="noreferrer">Open TUVO</a>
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
  // The page polls the server every few seconds. A poll that finds a signed-out browser must not
  // rebuild the sign-in form: replacing it threw away whatever had been typed, one character in.
  if (response.status === 401) {
    state = null;
    if (!document.getElementById('pw')) renderLogin();
    throw new Error('Sign in first.');
  }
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
  const scan = state.status.scan || {};
  if (state.status.scanning) return scan.status === 'cancelling' ? 'Stopping the scan…' : 'Scanning your folders…';
  if (scan.status === 'failed') return 'Last scan failed';
  if (scan.status === 'cancelled') return 'Last scan cancelled';
  const when = state.status.lastScan ? new Date(state.status.lastScan).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' }) : '';
  return state.status.items.toLocaleString() + ' titles' + (when ? ' · scanned ' + when : '');
}

function tmdbLine() {
  const tmdb = (state && state.tmdb) || {};
  if (tmdb.fromEnvironment) return 'A key is set by the environment. It is used instead of a key saved here.';
  if (tmdb.saved) return 'A key is saved. It is never shown again; type a new one to replace it.';
  return 'No key is saved yet. TUVO works without one, using only what your files say.';
}

function fanartLine() {
  const fanart = (state && state.fanart) || {};
  if (fanart.fromEnvironment) return 'A key is set by the environment. It is used instead of a key saved here.';
  if (fanart.saved) return 'A key is saved. It is never shown again; type a new one to replace it.';
  return 'No key is saved yet. Collections show their name in type until one is added.';
}

function openSubtitlesLine() {
  const os = (state && state.openSubtitles) || {};
  if (os.saved) return 'A key is saved' + (os.hasLogin ? ' with the login for ' + os.user + '.' : '.') + ' Nothing saved is shown again; type new values to replace them.';
  return 'No key is saved yet. Subtitle search stays off until one is added.';
}

function tmdbValue() {
  const tmdb = (state && state.tmdb) || {};
  if (tmdb.fromEnvironment) return 'Key from the environment';
  if (tmdb.saved) return 'Key saved';
  return 'No key';
}

function timeOf(value) {
  return value ? new Date(value).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' }) : '';
}

function shortName(file) {
  const parts = String(file || '').split(/[\\\\/]/);
  return parts[parts.length - 1] || '';
}

function countText(count, one, many) {
  const value = Number(count) || 0;
  return value.toLocaleString() + ' ' + (value === 1 ? one : many);
}

function phaseName(progress) {
  if (!progress) return 'Starting the scan';
  if (progress.phase === 'discovering') return 'Looking through your folders';
  if (progress.phase === 'probing') return 'Reading video files';
  if (progress.phase === 'indexing') return 'Building the library';
  return 'Scanning the library';
}

// The scan's own card area. Everything it says comes from the server's scan state; when the total
// is not known yet it shows an unknown-length bar rather than a made-up percentage.
function scanPanel() {
  const status = state && state.status;
  const scan = (status && status.scan) || {};
  const progress = scan.progress || null;
  if (status && status.scanning) {
    const stopping = scan.status === 'cancelling';
    const total = progress && progress.filesTotal ? progress.filesTotal : 0;
    const done = progress ? progress.filesProcessed : 0;
    const parts = [];
    if (total) parts.push(done.toLocaleString() + ' of ' + total.toLocaleString() + ' files');
    else if (progress && progress.filesFound) parts.push(countText(progress.filesFound, 'file found', 'files found'));
    if (progress && progress.movies) parts.push(countText(progress.movies, 'film', 'films'));
    if (progress && progress.shows) parts.push(countText(progress.shows, 'show', 'shows'));
    if (progress && progress.skipped) parts.push(countText(progress.skipped, 'file skipped', 'files skipped'));
    if (progress && progress.errors) parts.push(countText(progress.errors, 'error', 'errors'));
    const percent = total ? Math.min(100, Math.round((done / total) * 100)) : 0;
    return '<div class="scan-head"><span class="scan-title">' + esc(stopping ? 'Stopping the scan…' : phaseName(progress)) + '</span><span class="scan-count">' + esc(parts.join(' · ') || 'Starting…') + '</span></div>' +
      (total
        ? '<div class="bar"><span style="width:' + percent + '%"></span></div>'
        : '<div class="bar unknown"><span></span></div>') +
      (progress && progress.currentFile && !stopping ? '<p class="hint mono scan-file" title="' + esc(progress.currentFile) + '">' + esc(shortName(progress.currentFile)) + '</p>' : '') +
      '<div class="scan-actions"><span class="spacer"></span><button class="btn small ghost" id="scan-cancel"' + (stopping ? ' disabled' : '') + '>' + (stopping ? 'Stopping…' : 'Cancel scan') + '</button></div>';
  }
  if (scan.status === 'failed') {
    return '<p class="error scan-line">The last scan failed: ' + esc(scan.error || 'something went wrong.') + '</p>' +
      '<p class="hint">Your library was left as it was. Scan again when you are ready.</p>';
  }
  if (scan.status === 'cancelled') {
    const read = progress ? progress.filesProcessed : 0;
    return '<p class="hint scan-line">The scan was cancelled' + (scan.finishedAt ? ' at ' + esc(timeOf(scan.finishedAt)) : '') + (read ? ' after ' + countText(read, 'file', 'files') : '') + '. Your library was left as it was.</p>';
  }
  if (scan.status === 'completed' && scan.summary) {
    const summary = scan.summary;
    // The line above the panel already says how many titles there are and when the scan ran, so
    // this one only carries what changed.
    const changes = [
      countText(summary.added, 'item added', 'items added'),
      countText(summary.updated, 'item updated', 'items updated'),
      countText(summary.skipped, 'file skipped', 'files skipped'),
      countText(summary.errors, 'error', 'errors'),
    ].join(' · ');
    return '<p class="hint scan-line">' + esc(changes) + '</p>';
  }
  return '<p class="hint scan-line">No scan has run yet.</p>';
}

function renderLogin() {
  root.innerHTML =
    '<header class="settings-head"><h1>Sign in</h1><p class="hint">This server is managed over the network, so the dashboard asks for the password set up on it.</p></header>' +
    '<div class="card" style="max-width:420px"><div class="field" style="margin:0"><label for="pw">Password</label><input id="pw" type="password" autofocus /></div>' +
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
      '<div class="row"><div class="field" style="margin:0"><label for="server-name">Server name</label><input id="server-name" type="text" value="' + esc(state.serverName) + '" /></div>' +
      '<div class="field" style="margin:0"><label for="user-name">Account name</label><input id="user-name" type="text" value="' + esc(state.userName) + '" /></div></div>' +
      '<div class="field"><label for="password">Password (optional)</label><input id="password" type="password" placeholder="Leave empty to let anyone on your network watch" /></div>' +
      '<p class="hint">This is the account every television and phone signs in with. A password is recommended if other people share your network.</p>' +
      '<div class="actions"><span class="spacer"></span><button class="btn primary" id="next">Continue</button></div><div class="error" id="err"></div></div>';
  } else if (step === 2) {
    body =
      '<div class="card"><header><h2>Add your folders</h2><span class="spacer"></span><button class="btn small" id="add-folder">+ Add folder</button></header>' +
      (folders.length === 0
        ? '<p class="hint">Point TUVO at the folders that hold your films and shows. Each one is scanned once and kept up to date.</p>'
        : folders.map((folder) => '<div class="folder"><span class="path mono">' + esc(folder.path) + '</span><span class="count">' + esc(countLine(folder)) + '</span><button class="btn small ghost" data-remove="' + esc(folder.path) + '">Remove</button></div>').join('')) +
      '<div class="actions"><button class="btn ghost" id="back">Back</button><span class="spacer"></span><button class="btn primary" id="finish"' + (folders.length === 0 ? ' disabled' : '') + '>Finish setup</button></div><div class="error" id="err"></div></div>';
  } else {
    body =
      '<div class="card"><header><h2>Scanning your library</h2></header>' +
      '<p class="hint" id="scan-line">Reading your folders. A large library takes a minute the first time.</p>' +
      '<div class="actions"><button class="btn primary" id="to-dash" disabled>Open settings</button></div></div>' +
      '<div class="card"><header><h2>What to do next</h2></header>' +
      '<p class="hint"><strong>1. Open TUVO on your TV or phone.</strong> It finds this computer by itself on your home Wi-Fi. Sign in with the account name you just chose.</p>' +
      '<p class="hint" style="margin-top:10px"><strong>2. Add the free keys (optional, 5 minutes).</strong> They are what give TUVO its posters, cast, logos and subtitles. Without them your library still plays, it just looks plainer. Open Settings, then Metadata:</p>' +
      '<ul class="hint" style="margin:8px 0 0 18px"><li><strong>The Movie Database (TMDb)</strong>: synopses, cast and posters. Free account at themoviedb.org, under Settings, API.</li><li><strong>fanart.tv</strong>: title logos and collection art. Free account at fanart.tv.</li><li><strong>OpenSubtitles</strong>: subtitle search from the player. Free account at opensubtitles.com, under API consumers.</li></ul>' +
      '<p class="hint" style="margin-top:10px">Each key is yours alone and stays on this computer. Nothing is sent anywhere else.</p></div>';
  }

  root.innerHTML =
    '<header class="settings-head"><h1>Set up TUVO SERVER</h1><p class="hint">A server of your own, on your own machine. It reads the video files you already have and serves them to the TUVO app on your TV, Firestick, phone or this computer.</p></header>' +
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
      const failed = state && state.status && state.status.scan && state.status.scan.status === 'failed';
      if (failed) {
        const line = document.getElementById('scan-line');
        if (line) line.textContent = 'The scan failed: ' + (state.status.scan.error || 'something went wrong.');
        return;
      }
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

function skippedFiles() {
  return (state && state.status && state.status.skipped) || [];
}

/** Which page of the dashboard is open: the landing page, or one category behind a hash. */
const SECTIONS = {
  library: { name: 'Library', hint: 'The folders TUVO reads, the scan that keeps them in step, and any file it could not place.' },
  skipping: { name: 'Skipping', hint: 'Fix a Skip Intro or Skip Credits button that is missing or in the wrong place.' },
  groups: { name: 'Collections', hint: 'Put a film in a collection yourself, when the movie database does not.' },
  addresses: { name: 'Addresses', hint: 'Where a TV, phone or Firestick finds this server on your network.' },
  startup: { name: 'Startup', hint: 'Whether the server is already running when you sign in to Windows.' },
  updates: { name: 'Updates', hint: 'Check for a newer TUVO SERVER version and install it safely.' },
  account: { name: 'Account', hint: 'The name and password every device signs in with.' },
  metadata: { name: 'Metadata', hint: 'The Movie Database key that adds synopses, cast and extra artwork.' },
  live: { name: 'Live TV', hint: 'A Tunarr channel playlist and guide, shown as Live TV in TUVO.' },
};

function currentView() {
  const hash = String(location.hash || '').replace(/^#\\/?/, '');
  return SECTIONS[hash] ? hash : '';
}

function chevron() {
  return '<svg class="chev" width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m9 18 6-6-6-6"/></svg>';
}

function backChip(label) {
  return '<button class="settings-back" type="button" data-back="1"><svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m15 18-6-6 6-6"/></svg>' + esc(label) + '</button>';
}

function cardRow(id, name, hint, value) {
  return '<a class="settings-card" href="#' + esc(id) + '">' +
    '<span class="settings-card-copy"><span class="settings-card-name">' + esc(name) + '</span><span class="hint">' + esc(hint) + '</span></span>' +
    '<span class="settings-card-value">' + esc(value) + '</span>' + chevron() + '</a>';
}

function renderLanding() {
  const folders = state.folders || [];
  const skipped = skippedFiles();
  const urls = state.urls || [];
  const updatesValue = updateInfo
    ? 'Version ' + updateInfo.version + ' ready'
    : updateChecked
      ? (updateNote ? 'Check status' : 'Up to date')
      : 'Checking…';
  const libraryValue = state.status.scanning
    ? 'Scanning…'
    : state.status.items.toLocaleString() + ' titles · ' + countText(folders.length, 'folder', 'folders');
  root.innerHTML =
    '<header class="settings-head"><h1>Server settings</h1><p class="hint">TUVO on this computer. Choose a category; nothing changes until you save it there.</p></header>' +
    '<nav class="settings-menu" aria-label="Server settings">' +
      '<section class="settings-group"><h2 class="settings-group-name">Your library</h2><div class="settings-cards">' +
        cardRow(
          'library',
          'Library',
          skipped.length > 0
            ? 'Folders, scanning, and ' + countText(skipped.length, 'file', 'files') + ' the scan could not place.'
            : 'Folders and the scan that keeps them in step.',
          libraryValue,
        ) +
        cardRow('groups', 'Collections', 'Add a film to a collection by hand.', state.collectionOverrides ? countText(state.collectionOverrides, 'film placed', 'films placed') : 'Automatic') +
        cardRow('skipping', 'Skipping', 'Fix a missing or mistimed Skip Intro or Skip Credits button.', state.skips ? countText(state.skips, 'show set', 'shows set') : 'Not set') +
      '</div></section>' +
      '<section class="settings-group"><h2 class="settings-group-name">This server</h2><div class="settings-cards">' +
        cardRow('addresses', 'Addresses', 'Where your TV, phone or Firestick finds TUVO.', countText(urls.length, 'address', 'addresses')) +
        cardRow('startup', 'Startup', 'Keep the server running in the background.', state.startAtLogin ? 'Starts with Windows' : 'Started by hand') +
        cardRow('updates', 'Updates', 'Check for a newer TUVO SERVER version.', updatesValue) +
      '</div></section>' +
      '<section class="settings-group"><h2 class="settings-group-name">Account</h2><div class="settings-cards">' +
        cardRow('account', 'Account', 'The name and password every device signs in with.', esc(state.userName) + (state.hasPassword ? ' · password set' : ' · no password')) +
      '</div></section>' +
      '<section class="settings-group"><h2 class="settings-group-name">Add-ons</h2><div class="settings-cards">' +
        cardRow('metadata', 'Metadata', 'Synopses, cast and extra artwork from TMDb.', tmdbValue()) +
        cardRow('live', 'Live TV', 'Channels and guide from your Tunarr server.', state.tunarrPlaylistUrl ? 'Connected' : 'Not set') +
      '</div></section>' +
    '</nav>' +
      '<footer>TUVO SERVER · ' + state.status.items.toLocaleString() + ' titles</footer>';
  if (!updateChecked && !updateBusy) void checkServerUpdate();
}

let updateInfo = undefined;
let updateChecked = false;
let updateBusy = false;
let updateNote = '';

async function checkServerUpdate() {
  if (updateBusy) return;
  updateBusy = true;
  updateInfo = undefined;
  updateNote = 'Checking for updates…';
  if (currentView() === 'updates') render();
  try {
    const result = await api('/update');
    updateInfo = result.update || null;
    updateNote = '';
  } catch (error) {
    updateInfo = null;
    updateNote = error.message || 'Could not check for updates.';
  } finally {
    updateBusy = false;
    updateChecked = true;
    if (!currentView() || currentView() === 'updates') render();
  }
}

function renderUpdateSection() {
  const content = updateInfo === undefined
    ? '<p class="hint">' + esc(updateNote || 'Checking for updates…') + '</p>'
    : updateInfo
      ? '<h3>Version ' + esc(updateInfo.version) + ' is ready</h3>' +
        '<p class="hint">Released ' + esc(new Date(updateInfo.releaseDate).toLocaleDateString()) +
        ' · ' + (updateInfo.size / (1024 * 1024)).toFixed(1) + ' MB · SHA-256 verified before installation.</p>' +
        (updateInfo.releaseNotes ? '<p class="hint">' + esc(updateInfo.releaseNotes) + '</p>' : '')
      : '<p class="hint">' + esc(updateNote || 'TUVO SERVER is up to date.') + '</p>';
  return '<section class="settings-section"><div class="block"><h3>TUVO SERVER updates</h3>' +
    '<p class="hint">The server downloads the signed release over HTTPS, verifies its size and SHA-256, then closes gracefully while Windows Installer updates the program. Your library, settings and watch history stay in your user data folder.</p>' +
    content +
    '<div class="actions"><button class="btn" id="update-check"' + (updateBusy ? ' disabled' : '') + '>Check again</button>' +
    (updateInfo ? '<span class="spacer"></span><button class="btn primary" id="update-install"' + (updateBusy ? ' disabled' : '') + '>' + (updateBusy ? 'Preparing update…' : 'Download and install') + '</button>' : '') +
    '</div><div class="error" id="update-error"></div></div></section>';
}

function renderLibrarySection() {
  const folders = state.folders || [];
  const skipped = skippedFiles();
  const scanning = Boolean(state.status.scanning);
  return '<section class="settings-section">' +
    '<div class="block"><h3>Scan</h3>' +
      '<div class="setting"><div class="setting-copy"><span class="setting-name" id="scan-state">' + esc(statusLine() || 'No scan has run yet.') + '</span>' +
        '<span class="hint">A scan reads every folder below and is safe to run whenever you like.</span></div>' +
        '<button class="btn primary" id="scan"' + (scanning ? ' disabled' : '') + '>' + (scanning ? 'Scanning…' : 'Scan now') + '</button></div>' +
      '<div class="scan-panel" id="scan-panel">' + scanPanel() + '</div>' +
      '<div class="error" id="err"></div>' +
    '</div>' +
    '<div class="block"><h3>Folders</h3>' +
      (folders.length === 0
        ? '<p class="hint">No folders yet. Add the folder that holds your films and shows.</p>'
        : folders.map((folder) => '<div class="folder"><span class="path mono">' + esc(folder.path) + '</span><span class="count' + (folder.exists ? '' : ' missing') + '">' + esc(countLine(folder)) + '</span><button class="btn small ghost" data-remove="' + esc(folder.path) + '">Remove</button></div>').join('')) +
      '<div class="actions"><button class="btn" id="add-folder">Add folder</button></div>' +
    '</div>' +
    (skipped.length > 0
      ? '<div class="block"><h3>Not in the library</h3>' +
          '<p class="hint">The scan found these but did not add them. Rename one like <span class="mono">Show S01E02.mkv</span>, then scan again.</p>' +
          skipped.slice(0, 12).map((entry) => '<div class="folder"><span class="path mono">' + esc(entry.file) + '</span></div><p class="hint" style="margin:2px 2px 12px">' + esc(entry.reason) + '</p>').join('') +
          (skipped.length > 12 ? '<p class="hint">and ' + (skipped.length - 12) + ' more.</p>' : '') +
        '</div>'
      : '') +
    '</section>';
}

function renderAddressesSection() {
  const urls = state.urls || [];
  const local = urls.find((url) => /127\\.0\\.0\\.1|localhost/.test(url)) || urls[0] || '';
  // Everything that is not the address opened here is offered as a network address, so a server
  // pinned to one interface shows that address once rather than twice.
  // A Tailscale address is in the 100.64.0.0/10 range: it is the one that works away from home.
  const isAway = (url) => /^http:\\/\\/100\\.(6[4-9]|[7-9][0-9]|1[01][0-9]|12[0-7])\\./.test(url);
  const away = urls.filter(isAway);
  const lan = urls.filter((url) => url !== local && !isAway(url));
  return '<section class="settings-section"><div class="block"><h3>On this computer</h3>' +
    (local
      ? '<div class="address"><span class="mono">' + esc(local) + '</span><a class="btn small" href="' + esc(local) + '" target="_blank" rel="noreferrer">Open</a></div>'
      : '<p class="hint">No address is available yet.</p>') +
    '</div>' +
    '<div class="block"><h3>On your network</h3>' +
      (lan.length > 0
        ? lan.map((url) => '<div class="address"><span class="mono">' + esc(url) + '</span><button class="btn small ghost" data-copy="' + esc(url) + '">Copy</button></div>').join('')
        : '<p class="hint">TUVO is listening only on this computer, so a TV or phone cannot reach it. This address works in a browser here.</p>') +
      '<p class="hint">Use a 192.168 address on your TV, Firestick or phone. The app finds this server on its own when it is on the same network.</p>' +
      (lan.length > 0 ? '<div class="actions"><button class="btn ghost" id="copy-all">Copy all addresses</button></div>' : '') +
    '</div>' +
    '<div class="block"><h3>Watching away from home</h3>' +
      (away.length > 0
        ? '<p class="hint">Tailscale is running on this computer. Away from home, enter this address in the TUVO app on a phone that also has Tailscale:</p>' +
          away.map((url) => '<div class="address"><span class="mono">' + esc(url) + '</span><button class="btn small ghost" data-copy="' + esc(url) + '">Copy</button></div>').join('')
        : '<p class="hint">Watch from anywhere, for example at work or on a trip. TUVO uses a free app called Tailscale to make a private, secure link between your phone and this computer. Nothing is opened to the internet, and you set it up once. It is free for personal use.</p>' +
          '<ol class="steps-list" style="margin:12px 0 0 20px;display:grid;gap:12px;font-size:14px;line-height:1.5">' +
          '<li><strong>On this computer: install Tailscale.</strong> Open <a href="https://tailscale.com/download/windows" target="_blank" rel="noreferrer">tailscale.com/download/windows</a>, download it and run the installer. When it asks you to sign in, use a Google, Microsoft or Apple account. Remember which one: you need the same account on your phone. When it works, a small Tailscale icon appears next to the clock and says Connected.</li>' +
          '<li><strong>On your phone: install Tailscale too.</strong> Android: <a href="https://play.google.com/store/apps/details?id=com.tailscale.ipn" target="_blank" rel="noreferrer">Tailscale on Google Play</a>. Open it and sign in with the <em>same</em> account. Turn the switch on at the top.</li>' +
          '<li><strong>On this computer: come back to this page and reload it.</strong> A box appears here that says Tailscale is running, with an address that looks like 100.80.12.34 followed by :8097. Press Copy next to it.</li>' +
          '<li><strong>On your phone, away from home: open TUVO.</strong> Keep Tailscale switched on. On the connect screen choose Enter a server address, paste the address you copied, and press Connect. Sign in as usual.</li>' +
          '</ol>' +
          '<p class="hint" style="margin-top:12px">At home, keep using TUVO as normal. The 100. address is only for when you are away. If something does not work, check that Tailscale shows Connected on both devices. More help: <a href="https://tailscale.com/kb/1017/install" target="_blank" rel="noreferrer">Tailscale install guide</a>.</p>') +
      '<p class="hint" style="margin-top:10px">Only your own devices can reach it. Nothing is opened to the internet.</p>' +
    '</div></section>';
}

function renderStartupSection() {
  return '<section class="settings-section"><div class="block">' +
    '<div class="setting"><div class="setting-copy"><span class="setting-name">Start TUVO when I sign in to Windows</span>' +
      '<span class="hint">The tray app keeps the server running in the background. Use the tray menu to open it, restart it or quit.</span></div>' +
      '<input type="checkbox" id="startup"' + (state.startAtLogin ? ' checked' : '') + ' aria-label="Start TUVO when I sign in to Windows" /></div>' +
    '</div></section>';
}

function renderAccountSection() {
  return '<section class="settings-section">' +
    '<div class="block"><h3>Sign-in</h3>' +
      '<form id="name-form"><div class="field" style="margin:0"><label for="account-name">Account name</label><input id="account-name" type="text" maxlength="40" value="' + esc(state.userName) + '" /></div>' +
      '<p class="hint">Every television and phone signs in with this name. Changing it keeps your watch history, favorites and signed-in devices.</p>' +
      '<div class="actions"><span class="spacer"></span><button class="btn primary" id="save-name" type="submit">Save name</button></div><div class="error" id="name-err"></div><div class="hint" id="name-note"></div></form>' +
    '</div>' +
    '<div class="block"><h3>Password</h3>' +
      // A real form, so Enter in either box saves. Plain divs left Enter doing nothing at all,
      // which read as a password that saved and then went back to the old one.
      '<form id="password-form">' +
        '<div class="row"><div class="field" style="margin:0"><label for="new-password">' + (state.hasPassword ? 'Change password' : 'Set a password') + '</label><input id="new-password" type="password" autocomplete="new-password" placeholder="' + (state.hasPassword ? 'New password' : 'No password is set') + '" /></div>' +
        '<div class="field" style="margin:0"><label for="confirm-password">Confirm</label><input id="confirm-password" type="password" autocomplete="new-password" /></div></div>' +
        '<div class="actions"><span class="spacer"></span><button class="btn primary" id="save-password" type="submit">Save password</button></div><div class="error" id="pw-err"></div><div class="hint" id="pw-note"></div>' +
      '</form>' +
    '</div></section>';
}

let groupData = null;
let groupLoading = false;
let groupNote = '';

function renderGroupsSection() {
  if (!groupData) {
    if (!groupLoading) {
      groupLoading = true;
      api('/groups')
        .then((data) => { groupData = data; groupLoading = false; if (currentView() === 'groups') render(); })
        .catch((error) => { groupLoading = false; groupNote = error.message; if (currentView() === 'groups') render(); });
    }
    return '<section class="settings-section"><div class="block"><p class="hint">' + esc(groupNote || 'Loading your films…') + '</p></div></section>';
  }
  const placed = Object.keys(groupData.overrides || {});
  const nameOf = (id) => { const film = groupData.films.find((entry) => entry.Id === id); return film ? film.Name + (film.Year ? ' (' + film.Year + ')' : '') : id; };
  return '<section class="settings-section">' +
    '<div class="block"><h3>Add a film to a collection</h3>' +
      '<p class="hint">Collections normally come from The Movie Database. Use this when it leaves a film out, such as a reboot. Type the name of a collection that already exists to join it, or a new name to make one. A collection needs two films to appear.</p>' +
      '<div class="field"><label for="group-film">Film</label><select id="group-film">' +
        groupData.films.map((film) => '<option value="' + esc(film.Id) + '">' + esc(film.Name) + (film.Year ? ' (' + film.Year + ')' : '') + (groupData.overrides[film.Id] ? ' · placed' : '') + '</option>').join('') +
      '</select></div>' +
      '<div class="field"><label for="group-name">Collection</label><input id="group-name" list="group-names" type="text" placeholder="e.g. Charlie’s Angels Collection" />' +
        '<datalist id="group-names">' + (groupData.names || []).map((name) => '<option value="' + esc(name) + '"></option>').join('') + '</datalist></div>' +
      '<div class="actions"><span class="spacer"></span><button class="btn primary" id="group-save" type="button">Place film</button></div>' +
      '<div class="hint">' + esc(groupNote) + '</div><div class="error" id="group-err"></div>' +
    '</div>' +
    (placed.length ? '<div class="block"><h3>Placed by hand</h3>' + placed.map((id) =>
      '<div class="row" style="justify-content:space-between;align-items:center;gap:12px"><span>' + esc(nameOf(id)) + ' → ' + esc(groupData.overrides[id]) + '</span><button class="btn small ghost" data-group-remove="' + esc(id) + '" type="button">Remove</button></div>').join('') + '</div>' : '') +
  '</section>';
}

let skipSeries = null;
let skipLoading = false;
let skipSelected = '';
let skipNote = '';

function renderSkippingSection() {
  if (!skipSeries) {
    if (!skipLoading) {
      skipLoading = true;
      api('/skip')
        .then((data) => {
          skipSeries = data.series || [];
          skipLoading = false;
          if (currentView() === 'skipping') render();
        })
        .catch((error) => {
          skipLoading = false;
          skipNote = error.message;
          if (currentView() === 'skipping') render();
        });
    }
    return '<section class="settings-section"><div class="block"><p class="hint">' + esc(skipNote || 'Loading your shows…') + '</p></div></section>';
  }
  if (skipSeries.length === 0) {
    return '<section class="settings-section"><div class="block"><p class="hint">No shows are in the library yet. Scan a folder that holds one and come back.</p></div></section>';
  }
  const chosen = skipSeries.find((show) => show.Id === skipSelected) || skipSeries[0];
  const range = chosen.Skip || {};
  return '<section class="settings-section">' +
    '<div class="block"><h3>Fix a Skip button by hand</h3>' +
      '<p class="hint">While you watch a show, TUVO can offer a Skip Intro or Skip Credits button. It usually finds the right moment by itself, so most people never need this page. Use it only when a show has no button, or the button shows at the wrong time.</p>' +
      '<ol class="hint" style="margin:10px 0 14px 20px;display:grid;gap:6px;line-height:1.5"><li>Pick the show below.</li><li>Play an episode and note when the intro starts and ends. For example, an intro from 0:15 to 1:35.</li><li>Type those times in seconds. 0:15 is 15 and 1:35 is 95 (1 minute is 60 seconds, plus 35).</li><li>For credits, type how many seconds before the end of the episode they start. If the credits start 90 seconds before it ends, type 90.</li><li>Press Save. It applies to every episode of that show. Leave a box empty to skip that part.</li></ol>' +
      '<div class="field"><label for="skip-series">Show</label><select id="skip-series">' +
        skipSeries.map((show) => '<option value="' + esc(show.Id) + '"' + (show.Id === chosen.Id ? ' selected' : '') + '>' + esc(show.Name) + (show.Skip ? ' · set' : '') + '</option>').join('') +
      '</select></div>' +
      '<div class="row">' +
        '<div class="field"><label for="skip-intro-start">Intro starts at (seconds from the beginning)</label><input id="skip-intro-start" type="number" min="0" step="1" value="' + (range.introStart == null ? '' : range.introStart) + '" placeholder="e.g. 15" /></div>' +
        '<div class="field"><label for="skip-intro-end">Intro ends at (seconds from the beginning)</label><input id="skip-intro-end" type="number" min="0" step="1" value="' + (range.introEnd == null ? '' : range.introEnd) + '" placeholder="e.g. 95" /></div>' +
      '</div>' +
      '<div class="field"><label for="skip-credits">Credits start this many seconds before the end</label><input id="skip-credits" type="number" min="0" step="1" value="' + (range.creditsOffset == null ? '' : range.creditsOffset) + '" placeholder="e.g. 90" /></div>' +
      '<div class="actions"><button class="btn" id="skip-clear" type="button">Clear this show</button><span class="spacer"></span><button class="btn primary" id="skip-save" type="button">Save</button></div>' +
      '<div class="hint" id="skip-note">' + esc(skipNote) + '</div><div class="error" id="skip-err"></div>' +
    '</div>' +
    '<div class="block"><h3>How TUVO finds them on its own</h3>' +
      '<p class="hint">For each episode, TUVO looks in this order, and stops at the first one that works:</p>' +
      '<ol class="hint" style="margin:8px 0 0 20px;display:grid;gap:6px;line-height:1.5"><li>What you typed on this page.</li><li>Chapter marks inside the video file itself, if they are named Intro, Opening, End Credits or Outro.</li><li>TheIntroDB, a free community list of intro and credits times. TUVO asks once per episode and remembers the answer.</li></ol>' +
      '<p class="hint" style="margin-top:10px">If none of these has the answer, the episode simply plays without a Skip button.</p>' +
    '</div>' +
  '</section>';
}

function renderMetadataSection() {
  return '<section class="settings-section"><div class="block"><h3>The Movie Database</h3>' +
    '<p class="hint">Synopses, cast and extra artwork come from The Movie Database. TUVO works without a key; a free key from your TMDb account turns the extra details on.</p>' +
    '<div class="field"><label for="tmdb-key">TMDb API key</label>' +
      '<div class="key-row"><input id="tmdb-key" type="password" autocomplete="off" spellcheck="false" placeholder="Paste your API key" /><button class="btn small ghost" id="tmdb-reveal" type="button">Show</button></div></div>' +
    '<p class="hint" id="tmdb-state">' + esc(tmdbLine()) + '</p>' +
    '<div class="actions"><span class="spacer"></span>' + (state.tmdb && state.tmdb.saved ? '<button class="btn small ghost" id="tmdb-remove" type="button">Remove saved key</button>' : '') + '<button class="btn primary" id="tmdb-save" type="button">Save key</button></div>' +
    '<div class="hint" id="tmdb-note"></div><div class="error" id="tmdb-err"></div>' +
  '</div><div class="block"><h3>fanart.tv</h3>' +
    '<p class="hint">Collection logos (the artwork name of a film series) come from fanart.tv. Paste your personal API key and each collection page shows its logo where fanart.tv has one.</p>' +
    '<div class="field"><label for="fanart-key">fanart.tv API key</label>' +
      '<div class="key-row"><input id="fanart-key" type="password" autocomplete="off" spellcheck="false" placeholder="Paste your personal API key" /><button class="btn small ghost" id="fanart-reveal" type="button">Show</button></div></div>' +
    '<p class="hint" id="fanart-state">' + esc(fanartLine()) + '</p>' +
    '<div class="actions"><span class="spacer"></span>' + (state.fanart && state.fanart.saved ? '<button class="btn small ghost" id="fanart-remove" type="button">Remove saved key</button>' : '') + '<button class="btn primary" id="fanart-save" type="button">Save key</button></div>' +
    '<div class="hint" id="fanart-note"></div><div class="error" id="fanart-err"></div>' +
  '</div><div class="block"><h3>Subtitles (OpenSubtitles)</h3>' +
    '<p class="hint">Lets a viewer search for a subtitle and save it beside the video. Create a free API consumer at opensubtitles.com and paste its key. Adding your own OpenSubtitles login is optional and gives you a larger daily download allowance.</p>' +
    '<div class="field"><label for="os-key">OpenSubtitles API key</label>' +
      '<div class="key-row"><input id="os-key" type="password" autocomplete="off" spellcheck="false" placeholder="Paste the API key" /><button class="btn small ghost" id="os-reveal" type="button">Show</button></div></div>' +
    '<div class="field"><label for="os-user">OpenSubtitles username (optional)</label><input id="os-user" type="text" autocomplete="off" spellcheck="false" /></div>' +
    '<div class="field"><label for="os-pass">OpenSubtitles password (optional)</label><input id="os-pass" type="password" autocomplete="off" spellcheck="false" /></div>' +
    '<p class="hint" id="os-state">' + esc(openSubtitlesLine()) + '</p>' +
    '<div class="actions"><span class="spacer"></span>' + (state.openSubtitles && state.openSubtitles.saved ? '<button class="btn small ghost" id="os-remove" type="button">Remove saved key and login</button>' : '') + '<button class="btn primary" id="os-save" type="button">Save</button></div>' +
    '<div class="hint" id="os-note"></div><div class="error" id="os-err"></div>' +
  '</div></section>';
}

function renderLiveSection() {
  return '<section class="settings-section"><div class="block"><h3>Tunarr</h3>' +
    '<p class="hint">Connect TUVO directly to Tunarr. Enter the channel playlist and XMLTV guide URLs. This connection does not use Jellyfin or Plex.</p>' +
    '<div class="field"><label for="tunarr-playlist">M3U playlist URL</label><input id="tunarr-playlist" type="url" value="' + esc(state.tunarrPlaylistUrl || '') + '" placeholder="http://192.168.1.x:8000/api/channels.m3u" /></div>' +
    '<div class="field"><label for="tunarr-xmltv">XMLTV guide URL</label><input id="tunarr-xmltv" type="url" value="' + esc(state.tunarrXmltvUrl || '') + '" placeholder="http://192.168.1.x:8000/api/xmltv.xml" /></div>' +
    '<div class="actions"><span class="spacer"></span><button class="btn primary" id="tunarr-save" type="button">Save Tunarr settings</button></div>' +
    '<div class="hint" id="tunarr-note"></div><div class="error" id="tunarr-err"></div>' +
  '</div>' +
  '<div class="block"><h3>HDHomeRun, IPTV and other sources</h3>' +
    '<p class="hint">Tunarr is only one way to get live channels. TUVO also reads an HDHomeRun tuner on your network (it finds the tuner for you), any IPTV, Threadfin or other M3U playlist, and an XMLTV guide file. Add them in the TUVO app on your TV or phone: Settings, then Live TV and DVR.</p>' +
  '</div></section>';
}

function renderSection(view) {
  const section = SECTIONS[view];
  root.innerHTML =
    '<header class="settings-head">' + backChip('Settings') + '<h1>' + esc(section.name) + '</h1><p class="hint">' + esc(section.hint) + '</p></header>' +
    (view === 'library' ? renderLibrarySection()
      : view === 'skipping' ? renderSkippingSection()
      : view === 'groups' ? renderGroupsSection()
      : view === 'addresses' ? renderAddressesSection()
      : view === 'startup' ? renderStartupSection()
      : view === 'updates' ? renderUpdateSection()
      : view === 'account' ? renderAccountSection()
      : view === 'metadata' ? renderMetadataSection()
      : renderLiveSection());
  wire(view);
}

function wire(view) {
  const back = root.querySelector('[data-back]');
  if (back) back.onclick = () => { location.hash = ''; };

  if (view === 'library') {
    const scan = document.getElementById('scan');
    if (scan) scan.onclick = async () => {
      try {
        await api('/scan', { method: 'POST', body: '{}' });
        await load();
      } catch (error) {
        document.getElementById('err').textContent = error.message;
        await load().catch(() => {});
      }
    };
    const cancelScan = document.getElementById('scan-cancel');
    if (cancelScan) cancelScan.onclick = async () => {
      cancelScan.disabled = true;
      try {
        await api('/scan/cancel', { method: 'POST', body: '{}' });
        await load();
      } catch (error) {
        document.getElementById('err').textContent = error.message;
      }
    };
    document.getElementById('add-folder').onclick = () => openPicker();
    root.querySelectorAll('[data-remove]').forEach((button) => {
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
    return;
  }

  if (view === 'groups') {
    const refresh = async (message) => {
      groupData = await api('/groups');
      state.collectionOverrides = Object.keys(groupData.overrides || {}).length;
      groupNote = message;
      render();
    };
    const save = document.getElementById('group-save');
    if (save) save.onclick = async () => {
      const target = document.getElementById('group-err');
      target.textContent = '';
      try {
        await api('/groups', { method: 'POST', body: JSON.stringify({ filmId: document.getElementById('group-film').value, name: document.getElementById('group-name').value }) });
        await refresh('Saved. The collection shows up in the app the next time it loads.');
      } catch (error) { target.textContent = error.message; }
    };
    root.querySelectorAll('[data-group-remove]').forEach((button) => {
      button.onclick = async () => {
        try {
          await api('/groups', { method: 'POST', body: JSON.stringify({ filmId: button.getAttribute('data-group-remove'), remove: true }) });
          await refresh('Removed. The movie database decides for that film again.');
        } catch (error) { groupNote = error.message; render(); }
      };
    });
    return;
  }

  if (view === 'skipping') {
    const select = document.getElementById('skip-series');
    if (!skipSeries || skipSeries.length === 0) return;
    if (select) {
      select.value = skipSeries.some((show) => show.Id === skipSelected) ? skipSelected : skipSeries[0].Id;
      select.onchange = () => { skipSelected = select.value; skipNote = ''; render(); };
    }
    const save = async (range, message = 'Saved. The app offers these the next time an episode starts.') => {
      const target = document.getElementById('skip-err');
      target.textContent = '';
      try {
        await api('/skip', { method: 'POST', body: JSON.stringify(Object.assign({ seriesId: select.value }, range)) });
        const data = await api('/skip');
        skipSeries = data.series || [];
        skipNote = message;
        render();
      } catch (error) {
        target.textContent = error.message;
      }
    };
    const saveButton = document.getElementById('skip-save');
    if (saveButton) saveButton.onclick = () => void save({
      introStart: document.getElementById('skip-intro-start').value,
      introEnd: document.getElementById('skip-intro-end').value,
      creditsOffset: document.getElementById('skip-credits').value,
    });
    const clear = document.getElementById('skip-clear');
    if (clear) clear.onclick = () => void save({ introStart: null, introEnd: null, creditsOffset: null }, "Cleared. The file's own chapters apply again.");
    return;
  }

  if (view === 'addresses') {
    root.querySelectorAll('[data-copy]').forEach((button) => {
      button.onclick = () => navigator.clipboard.writeText(button.dataset.copy).then(() => { button.textContent = 'Copied'; });
    });
    const all = document.getElementById('copy-all');
    if (all) all.onclick = () => navigator.clipboard.writeText((state.urls || []).join('\\n'));
    return;
  }

  if (view === 'updates') {
    const show = () => {
      if (currentView() === 'updates') render();
    };
    const checkButton = document.getElementById('update-check');
    if (checkButton) checkButton.onclick = () => void checkServerUpdate();
    const installButton = document.getElementById('update-install');
    if (installButton) installButton.onclick = async () => {
      if (updateBusy || !confirm('Download and install TUVO SERVER ' + updateInfo.version + '? The server will pause briefly. Your library and settings will be kept.')) return;
      updateBusy = true;
      updateNote = 'Preparing the verified installer…';
      show();
      try {
        const result = await api('/update', { method: 'POST', body: '{}' });
        updateNote = 'Version ' + result.version + ' is downloading. TUVO SERVER will restart after Windows finishes the update.';
        updateInfo = null;
      } catch (error) {
        updateNote = error.message || 'The update could not be started.';
      } finally {
        updateBusy = false;
        show();
      }
    };
    if (updateInfo === undefined && !updateBusy && !updateChecked) void checkServerUpdate();
    return;
  }

  if (view === 'startup') {
    const startup = document.getElementById('startup');
    if (startup) startup.onchange = async (event) => {
      try {
        await api('/startup', { method: 'POST', body: JSON.stringify({ startAtLogin: event.target.checked }) });
      } catch (error) {
        event.target.checked = !event.target.checked;
      }
    };
    return;
  }

  if (view === 'account') {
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
    const saveName = async () => {
      const name = document.getElementById('account-name').value.trim();
      const target = document.getElementById('name-err');
      target.textContent = '';
      if (!name) { target.textContent = 'Type a name first.'; return; }
      if (name === state.userName) { target.textContent = 'That is already the name.'; return; }
      try {
        await api('/config', { method: 'POST', body: JSON.stringify({ userName: name }) });
        await load();
        const note = document.getElementById('name-note');
        if (note) note.textContent = 'Name saved. Sign in with it from now on.';
      } catch (error) {
        target.textContent = error.message;
      }
    };
    const nameForm = document.getElementById('name-form');
    if (nameForm) nameForm.onsubmit = (event) => { event.preventDefault(); void saveName(); };
    const passwordForm = document.getElementById('password-form');
    if (passwordForm) passwordForm.onsubmit = (event) => { event.preventDefault(); void savePassword(); };
    return;
  }

  if (view === 'metadata') {
    const tmdbKey = document.getElementById('tmdb-key');
    const tmdbReveal = document.getElementById('tmdb-reveal');
    tmdbReveal.onclick = () => {
      const showing = tmdbKey.type === 'text';
      tmdbKey.type = showing ? 'password' : 'text';
      tmdbReveal.textContent = showing ? 'Show' : 'Hide';
    };
    document.getElementById('tmdb-save').onclick = async () => {
      const note = document.getElementById('tmdb-note');
      const target = document.getElementById('tmdb-err');
      note.textContent = '';
      target.textContent = '';
      if (!tmdbKey.value.trim()) {
        target.textContent = 'Enter the key from your TMDb account first.';
        return;
      }
      const button = document.getElementById('tmdb-save');
      button.disabled = true;
      try {
        const result = await api('/tmdb', { method: 'POST', body: JSON.stringify({ key: tmdbKey.value }) });
        // The box is cleared before the redraw, so the key is not left sitting in the page either.
        tmdbKey.value = '';
        tmdbKey.type = 'password';
        await load();
        const saved = document.getElementById('tmdb-note');
        if (saved) saved.textContent = result.fromEnvironment
          ? 'Key saved. The environment key is still the one in use.'
          : 'Key saved. Metadata lookups use it from now on.';
      } catch (error) {
        target.textContent = error.message;
        button.disabled = false;
      }
    };
    const fanartKey = document.getElementById('fanart-key');
    const fanartReveal = document.getElementById('fanart-reveal');
    fanartReveal.onclick = () => {
      const showing = fanartKey.type === 'text';
      fanartKey.type = showing ? 'password' : 'text';
      fanartReveal.textContent = showing ? 'Show' : 'Hide';
    };
    document.getElementById('fanart-save').onclick = async () => {
      const target = document.getElementById('fanart-err');
      target.textContent = '';
      if (!fanartKey.value.trim()) {
        target.textContent = 'Enter your fanart.tv key first.';
        return;
      }
      const button = document.getElementById('fanart-save');
      button.disabled = true;
      try {
        await api('/fanart', { method: 'POST', body: JSON.stringify({ key: fanartKey.value }) });
        fanartKey.value = '';
        fanartKey.type = 'password';
        await load();
        const note = document.getElementById('fanart-note');
        if (note) note.textContent = 'Key saved. Collection logos are fetched the next time a collection is opened.';
      } catch (error) {
        target.textContent = error.message;
        button.disabled = false;
      }
    };
    const osKey = document.getElementById('os-key');
    const osReveal = document.getElementById('os-reveal');
    osReveal.onclick = () => {
      const showing = osKey.type === 'text';
      osKey.type = showing ? 'password' : 'text';
      osReveal.textContent = showing ? 'Show' : 'Hide';
    };
    document.getElementById('os-save').onclick = async () => {
      const target = document.getElementById('os-err');
      target.textContent = '';
      const userBox = document.getElementById('os-user');
      const passBox = document.getElementById('os-pass');
      if (!osKey.value.trim() && !userBox.value.trim()) {
        target.textContent = 'Enter the OpenSubtitles key first.';
        return;
      }
      const button = document.getElementById('os-save');
      button.disabled = true;
      try {
        await api('/opensubtitles', { method: 'POST', body: JSON.stringify({ key: osKey.value, user: userBox.value, password: passBox.value }) });
        osKey.value = '';
        osKey.type = 'password';
        userBox.value = '';
        passBox.value = '';
        await load();
        const note = document.getElementById('os-note');
        if (note) note.textContent = 'Saved. Subtitle search is now on.';
      } catch (error) {
        target.textContent = error.message;
        button.disabled = false;
      }
    };
    const osRemove = document.getElementById('os-remove');
    if (osRemove) osRemove.onclick = async () => {
      const target = document.getElementById('os-err');
      target.textContent = '';
      osRemove.disabled = true;
      try {
        await api('/opensubtitles', { method: 'POST', body: JSON.stringify({ remove: true }) });
        await load();
        const note = document.getElementById('os-note');
        if (note) note.textContent = 'Saved key and login removed.';
      } catch (error) {
        target.textContent = error.message;
        osRemove.disabled = false;
      }
    };
    const fanartRemove = document.getElementById('fanart-remove');
    if (fanartRemove) fanartRemove.onclick = async () => {
      const target = document.getElementById('fanart-err');
      target.textContent = '';
      fanartRemove.disabled = true;
      try {
        await api('/fanart', { method: 'POST', body: JSON.stringify({ remove: true }) });
        await load();
        const note = document.getElementById('fanart-note');
        if (note) note.textContent = 'Saved key removed.';
      } catch (error) {
        target.textContent = error.message;
        fanartRemove.disabled = false;
      }
    };
    const tmdbRemove = document.getElementById('tmdb-remove');
    if (tmdbRemove) tmdbRemove.onclick = async () => {
      const target = document.getElementById('tmdb-err');
      target.textContent = '';
      tmdbRemove.disabled = true;
      try {
        await api('/tmdb', { method: 'POST', body: JSON.stringify({ remove: true }) });
        await load();
        const note = document.getElementById('tmdb-note');
        if (note) note.textContent = 'Saved key removed.';
      } catch (error) {
        target.textContent = error.message;
        tmdbRemove.disabled = false;
      }
    };
    return;
  }

  const tunarrSave = document.getElementById('tunarr-save');
  if (tunarrSave) tunarrSave.onclick = async () => {
    const note = document.getElementById('tunarr-note');
    const target = document.getElementById('tunarr-err');
    note.textContent = '';
    target.textContent = '';
    tunarrSave.disabled = true;
    try {
      await api('/tunarr', { method: 'POST', body: JSON.stringify({
        playlistUrl: document.getElementById('tunarr-playlist').value,
        xmltvUrl: document.getElementById('tunarr-xmltv').value,
      }) });
      await load();
      const saved = document.getElementById('tunarr-note');
      if (saved) saved.textContent = 'Tunarr settings saved. The Live TV library is now available in TUVO.';
    } catch (error) {
      target.textContent = error.message;
      tunarrSave.disabled = false;
    }
  };
}

function renderDashboard() {
  const view = currentView();
  if (view) {
    renderSection(view);
    return;
  }
  renderLanding();
}

let shownSignature = '';

function stateSignature(data) {
  return JSON.stringify({
    setup: data.setupComplete,
    name: data.serverName,
    user: data.userName,
    hasPassword: data.hasPassword,
    startup: data.startAtLogin,
    items: data.items,
    folders: data.folders,
    lastScan: data.status && data.status.lastScan,
    scan: data.status && data.status.scan,
    skipped: data.status && data.status.skipped,
    skips: data.skips,
    urls: data.urls,
    port: data.port,
    tunarrPlaylistUrl: data.tunarrPlaylistUrl,
    tunarrXmltvUrl: data.tunarrXmltvUrl,
  });
}

async function load(quiet) {
  const data = await api('/state');
  const signature = stateSignature(data);
  // A quiet poll that found nothing new does not redraw the page, so a box being typed in keeps
  // its text and focus; a scan started elsewhere still shows up, and its end is drawn once.
  if (quiet && signature === shownSignature) return;
  shownSignature = signature;
  state = data;
  document.getElementById('brand-name').textContent = 'TUVO SERVER';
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

window.addEventListener('hashchange', () => {
  if (!state || !state.setupComplete) return;
  render();
  window.scrollTo({ top: 0 });
});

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

load().catch(() => { if (!state) renderLogin(); });
// Follow the server, including a scan started from the app or another browser. The signature check
// in load() means an unchanged page is not redrawn, and the last read always lands after the scan
// stops, so the page cannot be left saying "Scanning…" forever.
setInterval(() => { load(true).catch(() => {}); }, 2500);
</script>
</body>
</html>`
}
