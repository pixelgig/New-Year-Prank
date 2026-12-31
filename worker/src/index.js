/**
 * New Year 2027 Prank — Cloudflare Pages Control Dashboard
 *
 * Endpoints:
 *   GET  /               -> Login page (signed out) or Control Dashboard (signed in)
 *   POST /login          -> Verifies username/password and sets HttpOnly signed session cookie
 *   POST /logout         -> Clears the session cookie
 *   GET  /status         -> Public global status JSON (with schedule / auto-stop applied)
 *   POST /status         -> Device heartbeat + effective command JSON for a specific device
 *   GET  /devices        -> Authenticated list of registered devices + global state
 *   POST /set            -> Authenticated global START ALL / STOP ALL, message, volume mode, timer & schedule
 *   POST /schedule       -> Authenticated set/clear scheduled trigger timestamp
 *   POST /device-action  -> Authenticated per-device START / STOP command
 *   POST /device-update  -> Authenticated per-device nickname, customTitle, customMessage update
 *   POST /device-delete  -> Authenticated remove a device from the list
 *   POST /devices-clear-offline -> Authenticated remove all offline devices
 *   POST /tts            -> Authenticated global or per-device Text-to-Speech announcement
 *   POST /device-ping    -> Authenticated 1-second ping check for a specific device
 *   GET  /siren.mp3      -> Authenticated browser audio preview of the bundled siren
 */

const SIREN_MP3_BASE64 = "__SIREN_MP3_BASE64__";

const SESSION_COOKIE = "ny_session";
const SESSION_TTL_SECONDS = 60 * 60 * 24 * 7; // 7 days
const STATE_KEY = "state";
const DEVICES_KEY = "devices";
const DEVICE_WRITE_THROTTLE_MS = 60 * 1000; // Write heartbeat to KV at most once/min per device
const DEVICE_ONLINE_WINDOW_MS = 90 * 1000;  // Online if seen within 90s

const DEFAULT_STATE = {
  action: "STOP",
  title: "⚠️ SYSTEM ALERT",
  message: "Happy New Year 2027! Never install random APKs!",
  volumeMode: "keep_max", // "keep_max" | "once"
  useAlarmStream: true,
  autoStopSeconds: 0,     // 0 = manual
  autoStopAt: 0,          // epoch ms or 0
  scheduledAt: 0,         // epoch ms or 0
  ttsId: 0,               // epoch ms nonce for global voice announcement
  ttsText: "",            // text to speak once
  updatedAt: 0,
};

function getCredentials(env) {
  return {
    username: env.ADMIN_USERNAME || "gaurav",
    password: env.ADMIN_PASSWORD || "Anonymous@2626",
    secret: env.SESSION_SECRET || "ny-2027-session-secret-key",
  };
}

function constantTimeEqual(a, b) {
  const enc = new TextEncoder();
  const ab = enc.encode(String(a));
  const bb = enc.encode(String(b));
  if (ab.length !== bb.length) return false;
  let diff = 0;
  for (let i = 0; i < ab.length; i++) {
    diff |= ab[i] ^ bb[i];
  }
  return diff === 0;
}

async function signValue(value, secret) {
  const enc = new TextEncoder();
  const key = await crypto.subtle.importKey(
    "raw",
    enc.encode(secret),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"]
  );
  const sig = await crypto.subtle.sign("HMAC", key, enc.encode(value));
  return [...new Uint8Array(sig)]
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");
}

async function createSessionToken(username, secret) {
  const exp = Math.floor(Date.now() / 1000) + SESSION_TTL_SECONDS;
  const payload = `${username}.${exp}`;
  const sig = await signValue(payload, secret);
  return `${payload}.${sig}`;
}

async function verifySessionToken(token, env) {
  if (!token) return false;
  const parts = token.split(".");
  if (parts.length !== 3) return false;
  const [username, expStr, sig] = parts;
  const exp = Number(expStr);
  if (!Number.isFinite(exp) || exp < Math.floor(Date.now() / 1000)) return false;
  const creds = getCredentials(env);
  if (!constantTimeEqual(username, creds.username)) return false;
  const expected = await signValue(`${username}.${expStr}`, creds.secret);
  return constantTimeEqual(sig, expected);
}

function getCookie(request, name) {
  const header = request.headers.get("Cookie") || "";
  for (const part of header.split(";")) {
    const idx = part.indexOf("=");
    if (idx === -1) continue;
    const k = part.slice(0, idx).trim();
    const v = part.slice(idx + 1).trim();
    if (k === name) return decodeURIComponent(v);
  }
  return null;
}

function jsonResponse(data, status = 200, extraHeaders = {}) {
  return new Response(JSON.stringify(data), {
    status,
    headers: {
      "Content-Type": "application/json; charset=utf-8",
      "Cache-Control": "no-store",
      ...extraHeaders,
    },
  });
}

function htmlResponse(html, status = 200, extraHeaders = {}) {
  return new Response(html, {
    status,
    headers: {
      "Content-Type": "text/html; charset=utf-8",
      "Cache-Control": "no-store",
      ...extraHeaders,
    },
  });
}

function cleanText(val, fallback, maxLen = 80) {
  if (typeof val !== "string") return fallback;
  const trimmed = val.trim();
  return trimmed ? trimmed.slice(0, maxLen) : fallback;
}

function normalizeState(raw) {
  const parsed = raw && typeof raw === "object" ? raw : {};
  return {
    action: parsed.action === "START" ? "START" : "STOP",
    title: cleanText(parsed.title, DEFAULT_STATE.title, 120),
    message: cleanText(parsed.message, DEFAULT_STATE.message, 500),
    volumeMode: parsed.volumeMode === "once" ? "once" : "keep_max",
    useAlarmStream: parsed.useAlarmStream !== false,
    autoStopSeconds: Math.max(0, Math.min(3600, Number(parsed.autoStopSeconds) || 0)),
    autoStopAt: Number(parsed.autoStopAt) || 0,
    scheduledAt: Number(parsed.scheduledAt) || 0,
    ttsId: Number(parsed.ttsId) || 0,
    ttsText: cleanText(parsed.ttsText, "", 280),
    updatedAt: Number(parsed.updatedAt) || 0,
  };
}

async function getState(env) {
  let state = { ...DEFAULT_STATE };
  try {
    if (env.PRANK_KV) {
      const raw = await env.PRANK_KV.get(STATE_KEY);
      if (raw) {
        state = normalizeState(JSON.parse(raw));
      }
    }
  } catch (err) {
    console.error("Failed to read KV state", err);
  }

  // Evaluate server-side schedule and auto-stop timers
  const now = Date.now();
  let changed = false;

  if (state.scheduledAt > 0 && now >= state.scheduledAt) {
    state.action = "START";
    state.scheduledAt = 0;
    state.autoStopAt = state.autoStopSeconds > 0 ? now + state.autoStopSeconds * 1000 : 0;
    state.updatedAt = now;
    changed = true;
  }

  if (state.action === "START" && state.autoStopAt > 0 && now >= state.autoStopAt) {
    state.action = "STOP";
    state.autoStopAt = 0;
    state.updatedAt = now;
    changed = true;
  }

  if (changed && env.PRANK_KV) {
    await env.PRANK_KV.put(STATE_KEY, JSON.stringify(state));
  }

  return state;
}

async function getDevices(env) {
  try {
    if (env.PRANK_KV) {
      const raw = await env.PRANK_KV.get(DEVICES_KEY);
      if (raw) {
        const parsed = JSON.parse(raw);
        if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
          return parsed;
        }
      }
    }
  } catch (err) {
    console.error("Failed to read KV devices", err);
  }
  return {};
}

async function saveDevices(env, devices) {
  if (env.PRANK_KV) {
    await env.PRANK_KV.put(DEVICES_KEY, JSON.stringify(devices));
  }
}

function getEffectiveAction(globalState, device) {
  if (device && (device.action === "START" || device.action === "STOP")) {
    return device.action;
  }
  return globalState.action === "START" ? "START" : "STOP";
}

function getEffectiveTitle(globalState, device) {
  return cleanText(device?.customTitle, globalState.title, 120);
}

function getEffectiveMessage(globalState, device) {
  return cleanText(device?.customMessage, globalState.message, 500);
}

function escapeHtml(str) {
  return String(str)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

function renderLoginPage(errorMessage = "") {
  return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <title>Control Login</title>
  <style>
    :root {
      color-scheme: dark;
      --bg: #070b14;
      --card: #111827;
      --border: #1f2937;
      --text: #f8fafc;
      --muted: #94a3b8;
      --accent: #38bdf8;
    }
    * { box-sizing: border-box; }
    body {
      margin: 0;
      min-height: 100vh;
      font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif;
      background: radial-gradient(circle at top, #13203d 0%, var(--bg) 55%);
      color: var(--text);
      display: flex;
      align-items: center;
      justify-content: center;
      padding: 20px;
    }
    .card {
      width: 100%;
      max-width: 390px;
      background: var(--card);
      border: 1px solid var(--border);
      border-radius: 20px;
      padding: 32px 28px;
      box-shadow: 0 24px 48px rgba(0, 0, 0, 0.45);
    }
    .badge {
      display: inline-block;
      font-size: 12px;
      font-weight: 600;
      color: var(--accent);
      background: rgba(56, 189, 248, 0.12);
      border: 1px solid rgba(56, 189, 248, 0.28);
      padding: 4px 10px;
      border-radius: 999px;
      margin-bottom: 14px;
    }
    h1 { margin: 0 0 6px; font-size: 24px; font-weight: 700; }
    p.sub { margin: 0 0 24px; font-size: 14px; color: var(--muted); }
    label { display: block; font-size: 13px; color: #cbd5e1; margin-bottom: 6px; font-weight: 500; }
    input {
      width: 100%;
      padding: 12px 14px;
      border-radius: 12px;
      border: 1px solid #334155;
      background: #0b1220;
      color: var(--text);
      font-size: 15px;
      margin-bottom: 16px;
      outline: none;
    }
    input:focus { border-color: var(--accent); }
    button {
      width: 100%;
      padding: 13px;
      border: none;
      border-radius: 12px;
      background: var(--accent);
      color: #04101d;
      font-size: 15px;
      font-weight: 700;
      cursor: pointer;
    }
    button:hover { opacity: 0.92; }
    .err {
      margin-bottom: 16px;
      padding: 10px 12px;
      border-radius: 10px;
      background: rgba(239, 68, 68, 0.12);
      border: 1px solid rgba(239, 68, 68, 0.35);
      color: #fca5a5;
      font-size: 13px;
    }
  </style>
</head>
<body>
  <main class="card">
    <span class="badge">New Year 2027</span>
    <h1>Sign in</h1>
    <p class="sub">Enter your credentials to open the control panel.</p>
    ${errorMessage ? `<div class="err">${escapeHtml(errorMessage)}</div>` : ""}
    <form method="POST" action="/login" autocomplete="off">
      <label for="username">Username</label>
      <input id="username" name="username" type="text" required autofocus placeholder="Username" />
      <label for="password">Password</label>
      <input id="password" name="password" type="password" required placeholder="Password" />
      <button type="submit">Log in</button>
    </form>
  </main>
</body>
</html>`;
}

function renderDashboardPage(state, devicesList) {
  const isPlaying = state.action === "START";
  const initialJson = JSON.stringify({ state, devices: devicesList }).replace(/</g, "\\u003c");

  return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <title>New Year 2027 Control</title>
  <style>
    :root {
      color-scheme: dark;
      --bg: #070b14;
      --card: #111827;
      --card-inner: #0b1220;
      --border: #1f2937;
      --text: #f8fafc;
      --muted: #94a3b8;
      --danger: #ef4444;
      --danger-bg: rgba(239, 68, 68, 0.14);
      --ok: #22c55e;
      --ok-bg: rgba(34, 197, 94, 0.14);
      --accent: #38bdf8;
      --gold: #facc15;
    }
    * { box-sizing: border-box; }
    body {
      margin: 0;
      min-height: 100vh;
      font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif;
      background: radial-gradient(circle at top, #13203d 0%, var(--bg) 60%);
      color: var(--text);
      padding: 20px;
    }
    .wrap { max-width: 920px; margin: 0 auto; }
    header {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 12px;
      margin-bottom: 18px;
      flex-wrap: wrap;
    }
    .brand h1 { margin: 0; font-size: 22px; font-weight: 700; }
    .brand span { font-size: 13px; color: var(--muted); }
    .header-actions { display: flex; align-items: center; gap: 10px; flex-wrap: wrap; }
    .pill {
      display: inline-flex;
      align-items: center;
      gap: 8px;
      padding: 7px 13px;
      border-radius: 999px;
      font-size: 13px;
      font-weight: 700;
      letter-spacing: 0.02em;
    }
    .dot { width: 8px; height: 8px; border-radius: 50%; }
    .logout-btn {
      background: transparent;
      border: 1px solid #334155;
      color: #cbd5e1;
      padding: 7px 14px;
      border-radius: 10px;
      font-size: 13px;
      font-weight: 600;
      cursor: pointer;
    }
    .logout-btn:hover { border-color: #64748b; color: #fff; }
    .banner {
      display: none;
      margin-bottom: 16px;
      padding: 12px 16px;
      border-radius: 14px;
      background: rgba(250, 204, 21, 0.12);
      border: 1px solid rgba(250, 204, 21, 0.35);
      color: #fde047;
      font-size: 14px;
      font-weight: 600;
      align-items: center;
      justify-content: space-between;
      gap: 10px;
      flex-wrap: wrap;
    }
    .banner.show { display: flex; }
    .grid {
      display: grid;
      grid-template-columns: 1.25fr 0.75fr;
      gap: 16px;
      margin-bottom: 16px;
    }
    @media (max-width: 760px) { .grid { grid-template-columns: 1fr; } }
    .card {
      background: var(--card);
      border: 1px solid var(--border);
      border-radius: 20px;
      padding: 22px;
      box-shadow: 0 20px 40px rgba(0, 0, 0, 0.35);
      margin-bottom: 16px;
    }
    .grid .card { margin-bottom: 0; }
    .card-head {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 10px;
      margin-bottom: 14px;
      flex-wrap: wrap;
    }
    .card h2 { margin: 0; font-size: 15px; font-weight: 600; color: #cbd5e1; }
    label {
      display: block;
      font-size: 12px;
      color: var(--muted);
      margin-bottom: 6px;
      font-weight: 600;
      text-transform: uppercase;
      letter-spacing: 0.04em;
    }
    input[type="text"], input[type="datetime-local"], textarea, select {
      width: 100%;
      padding: 10px 12px;
      border-radius: 12px;
      border: 1px solid #334155;
      background: var(--card-inner);
      color: var(--text);
      font-size: 14px;
      margin-bottom: 12px;
      outline: none;
      font-family: inherit;
    }
    textarea { resize: vertical; min-height: 70px; }
    input:focus, textarea:focus, select:focus { border-color: var(--accent); }
    .row-2 { display: grid; grid-template-columns: 1fr 1fr; gap: 12px; }
    @media (max-width: 520px) { .row-2 { grid-template-columns: 1fr; } }
    .check-row {
      display: flex;
      align-items: center;
      gap: 8px;
      font-size: 13px;
      color: #cbd5e1;
      margin-bottom: 14px;
      cursor: pointer;
    }
    .check-row input { width: auto; margin: 0; }
    .btns { display: grid; grid-template-columns: 1fr 1fr; gap: 12px; margin-top: 4px; }
    .btn {
      padding: 13px;
      border: none;
      border-radius: 14px;
      font-size: 14px;
      font-weight: 700;
      cursor: pointer;
      transition: transform 0.1s, opacity 0.15s;
    }
    .btn:active { transform: scale(0.98); }
    .btn:disabled { opacity: 0.55; cursor: wait; }
    .btn-start {
      background: linear-gradient(135deg, #ef4444, #dc2626);
      color: #fff;
      box-shadow: 0 10px 24px rgba(239, 68, 68, 0.25);
    }
    .btn-stop {
      background: linear-gradient(135deg, #22c55e, #16a34a);
      color: #04200e;
      box-shadow: 0 10px 24px rgba(34, 197, 94, 0.2);
    }
    .btn-sm {
      padding: 7px 12px;
      border-radius: 9px;
      font-size: 12px;
      font-weight: 700;
      border: none;
      cursor: pointer;
    }
    .btn-sm:disabled { opacity: 0.5; cursor: wait; }
    .btn-play-sm { background: #ef4444; color: #fff; }
    .btn-stop-sm { background: #22c55e; color: #04200e; }
    .btn-ghost-sm {
      background: transparent;
      border: 1px solid #334155;
      color: #cbd5e1;
    }
    .btn-ghost-sm:hover { border-color: #64748b; color: #fff; }
    .btn-danger-ghost {
      background: transparent;
      border: 1px solid rgba(239, 68, 68, 0.35);
      color: #fca5a5;
    }
    .btn-gold-sm { background: #facc15; color: #1a1500; }
    .sched-row {
      display: flex;
      gap: 10px;
      align-items: center;
      flex-wrap: wrap;
    }
    .sched-row input[type="datetime-local"] { margin-bottom: 0; flex: 1; min-width: 210px; }
    .meta {
      margin-top: 12px;
      font-size: 12px;
      color: var(--muted);
      display: flex;
      justify-content: space-between;
      gap: 10px;
      flex-wrap: wrap;
    }
    .toast { margin-top: 10px; min-height: 18px; font-size: 13px; color: var(--accent); }
    .phone {
      border-radius: 22px;
      padding: 28px 18px;
      text-align: center;
      border: 1px solid #334155;
      min-height: 290px;
      display: flex;
      flex-direction: column;
      align-items: center;
      justify-content: center;
    }
    .phone-emoji { font-size: 40px; margin-bottom: 10px; }
    .phone-title { font-size: 20px; font-weight: 700; margin-bottom: 10px; }
    .phone-msg { font-size: 14px; line-height: 1.45; color: #fff; margin-bottom: 14px; }
    .phone-foot { font-size: 11px; color: #cbd5e1; letter-spacing: 0.03em; }
    .count-badge {
      font-size: 12px;
      font-weight: 600;
      color: var(--accent);
      background: rgba(56, 189, 248, 0.12);
      border: 1px solid rgba(56, 189, 248, 0.28);
      padding: 4px 10px;
      border-radius: 999px;
    }
    .device-list { display: flex; flex-direction: column; gap: 12px; }
    .device-card {
      padding: 14px 16px;
      border-radius: 14px;
      background: var(--card-inner);
      border: 1px solid #1e293b;
    }
    .device-card.active {
      border-color: rgba(239, 68, 68, 0.5);
      background: rgba(239, 68, 68, 0.06);
    }
    .device-top {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 12px;
      flex-wrap: wrap;
    }
    .device-info { min-width: 200px; flex: 1; }
    .device-name {
      display: flex;
      align-items: center;
      gap: 8px;
      font-size: 15px;
      font-weight: 700;
      margin-bottom: 6px;
    }
    .device-sub { font-size: 12px; color: var(--muted); font-weight: 400; }
    .status-dot { width: 9px; height: 9px; border-radius: 50%; flex-shrink: 0; }
    .status-dot.online { background: #22c55e; box-shadow: 0 0 8px #22c55e; }
    .status-dot.offline { background: #64748b; }
    .chips { display: flex; flex-wrap: wrap; gap: 6px; }
    .chip {
      font-size: 11px;
      color: #cbd5e1;
      background: #172033;
      border: 1px solid #263248;
      padding: 3px 8px;
      border-radius: 6px;
    }
    .chip.playing {
      color: #fca5a5;
      background: rgba(239, 68, 68, 0.16);
      border-color: rgba(239, 68, 68, 0.4);
      font-weight: 700;
    }
    .device-actions { display: flex; gap: 6px; align-items: center; flex-wrap: wrap; }
    .device-edit {
      display: none;
      margin-top: 12px;
      padding-top: 12px;
      border-top: 1px solid #1e293b;
    }
    .device-edit.open { display: block; }
    .empty {
      text-align: center;
      padding: 28px 16px;
      color: var(--muted);
      font-size: 14px;
      background: var(--card-inner);
      border: 1px dashed #334155;
      border-radius: 14px;
    }
  </style>
</head>
<body>
  <div class="wrap">
    <header>
      <div class="brand">
        <h1>New Year 2027 Control</h1>
        <span>Signed in as gaurav</span>
      </div>
      <div class="header-actions">
        <button class="logout-btn" id="previewSoundBtn" type="button">🔊 Test Sound</button>
        <div class="pill" id="statusPill">
          <span class="dot" id="statusDot"></span>
          <span id="statusText">${isPlaying ? "ALL SIRENS ACTIVE" : "GLOBAL IDLE"}</span>
        </div>
        <form method="POST" action="/logout" style="margin:0;">
          <button class="logout-btn" type="submit">Log out</button>
        </form>
      </div>
    </header>

    <div class="banner" id="countdownBanner">
      <span id="countdownText"></span>
      <button class="btn-sm btn-ghost-sm" id="clearTimerBtn" type="button">Cancel Timer</button>
    </div>

    <div class="grid">
      <section class="card">
        <div class="card-head">
          <h2>Global Broadcast</h2>
        </div>

        <label for="titleInput">Alert Title</label>
        <input id="titleInput" type="text" value="${escapeHtml(state.title)}" />

        <label for="messageInput">Alert Message</label>
        <textarea id="messageInput">${escapeHtml(state.message)}</textarea>

        <div class="row-2">
          <div>
            <label for="volumeModeSelect">Volume Mode</label>
            <select id="volumeModeSelect">
              <option value="keep_max" ${state.volumeMode === "keep_max" ? "selected" : ""}>Force max volume while active</option>
              <option value="once" ${state.volumeMode === "once" ? "selected" : ""}>Max volume once on start</option>
            </select>
          </div>
          <div>
            <label for="autoStopSelect">Auto-Stop Timer</label>
            <select id="autoStopSelect">
              <option value="0" ${state.autoStopSeconds === 0 ? "selected" : ""}>Manual (never auto-stop)</option>
              <option value="10" ${state.autoStopSeconds === 10 ? "selected" : ""}>10 seconds</option>
              <option value="20" ${state.autoStopSeconds === 20 ? "selected" : ""}>20 seconds</option>
              <option value="30" ${state.autoStopSeconds === 30 ? "selected" : ""}>30 seconds</option>
              <option value="60" ${state.autoStopSeconds === 60 ? "selected" : ""}>60 seconds</option>
            </select>
          </div>
        </div>

        <label class="check-row">
          <input id="alarmStreamCheck" type="checkbox" ${state.useAlarmStream ? "checked" : ""} />
          <span>Use Alarm audio stream (plays even if media volume is muted)</span>
        </label>

        <div class="btns">
          <button class="btn btn-start" id="startBtn" type="button">START ALL</button>
          <button class="btn btn-stop" id="stopBtn" type="button">STOP ALL</button>
        </div>

        <div class="toast" id="toast"></div>
        <div class="meta">
          <span>Endpoint: <code>/status</code></span>
          <span id="updatedAt">Updated: ${state.updatedAt ? new Date(state.updatedAt).toLocaleString() : "Never"}</span>
        </div>
      </section>

      <section class="card">
        <div class="card-head">
          <h2>Phone Preview</h2>
        </div>
        <div class="phone" id="phonePreview">
          <div class="phone-emoji" id="phoneEmoji">${isPlaying ? "🚨" : "🎆"}</div>
          <div class="phone-title" id="phoneTitle">${isPlaying ? escapeHtml(state.title) : "Happy New Year 2027"}</div>
          <div class="phone-msg" id="phoneMsg">${isPlaying ? escapeHtml(state.message) : "Wishing you joy, health, and a wonderful year ahead!"}</div>
          <div class="phone-foot" id="phoneFoot">${isPlaying ? "REMOTE ALERT ACTIVE" : "May 2027 bring you happiness, peace, and success."}</div>
        </div>
      </section>
    </div>

    <section class="card">
      <div class="card-head">
        <h2>Voice Announcement (Text-to-Speech)</h2>
      </div>
      <div class="sched-row">
        <input id="ttsInput" type="text" placeholder="Type message to speak out loud on phones..." style="margin-bottom:0;flex:1;min-width:220px;" />
        <button class="btn-sm btn-gold-sm" id="speakAllBtn" type="button">🗣️ Speak on All</button>
      </div>
    </section>

    <section class="card">
      <div class="card-head">
        <h2>Schedule Trigger (Countdown)</h2>
      </div>
      <div class="sched-row">
        <input id="scheduleInput" type="datetime-local" />
        <button class="btn-sm btn-ghost-sm" id="midnightBtn" type="button">Jan 1, 2027 00:00</button>
        <button class="btn-sm btn-gold-sm" id="setScheduleBtn" type="button">Schedule START ALL</button>
      </div>
    </section>

    <section class="card">
      <div class="card-head">
        <h2>Installed Devices</h2>
        <div style="display:flex;gap:8px;align-items:center;flex-wrap:wrap;">
          <button class="btn-sm btn-ghost-sm" type="button" data-filter="all">All</button>
          <button class="btn-sm btn-ghost-sm" type="button" data-filter="online">Online</button>
          <button class="btn-sm btn-ghost-sm" type="button" data-filter="playing">Playing</button>
          <button class="btn-sm btn-danger-ghost" id="clearOfflineBtn" type="button">Clear Offline</button>
          <span class="count-badge" id="deviceCount">0 devices</span>
        </div>
      </div>
      <div class="device-list" id="deviceList">
        <div class="empty">No devices have checked in yet. Once the APK is opened on a phone, it will appear here.</div>
      </div>
    </section>
  </div>

  <script>
    const INITIAL = ${initialJson};
    let currentState = INITIAL.state;
    let currentDevices = INITIAL.devices || [];
    let currentFilter = "all";
    const openEditors = new Set();
    let previewAudio = null;

    const previewSoundBtn = document.getElementById("previewSoundBtn");
    const clearOfflineBtn = document.getElementById("clearOfflineBtn");

    const statusPill = document.getElementById("statusPill");
    const statusDot = document.getElementById("statusDot");
    const statusText = document.getElementById("statusText");
    const titleInput = document.getElementById("titleInput");
    const messageInput = document.getElementById("messageInput");
    const volumeModeSelect = document.getElementById("volumeModeSelect");
    const autoStopSelect = document.getElementById("autoStopSelect");
    const alarmStreamCheck = document.getElementById("alarmStreamCheck");
    const startBtn = document.getElementById("startBtn");
    const stopBtn = document.getElementById("stopBtn");
    const toast = document.getElementById("toast");
    const updatedAt = document.getElementById("updatedAt");
    const phonePreview = document.getElementById("phonePreview");
    const phoneEmoji = document.getElementById("phoneEmoji");
    const phoneTitle = document.getElementById("phoneTitle");
    const phoneMsg = document.getElementById("phoneMsg");
    const phoneFoot = document.getElementById("phoneFoot");
    const deviceCount = document.getElementById("deviceCount");
    const deviceList = document.getElementById("deviceList");
    const countdownBanner = document.getElementById("countdownBanner");
    const countdownText = document.getElementById("countdownText");
    const clearTimerBtn = document.getElementById("clearTimerBtn");
    const scheduleInput = document.getElementById("scheduleInput");
    const midnightBtn = document.getElementById("midnightBtn");
    const setScheduleBtn = document.getElementById("setScheduleBtn");
    const ttsInput = document.getElementById("ttsInput");
    const speakAllBtn = document.getElementById("speakAllBtn");

    function escapeHtml(s) {
      return String(s ?? "")
        .replace(/&/g, "&amp;")
        .replace(/</g, "&lt;")
        .replace(/>/g, "&gt;")
        .replace(/"/g, "&quot;")
        .replace(/'/g, "&#39;");
    }

    function timeAgo(ts) {
      if (!ts) return "never";
      const diff = Math.max(0, Math.floor((Date.now() - ts) / 1000));
      if (diff < 60) return diff + "s ago";
      if (diff < 3600) return Math.floor(diff / 60) + "m ago";
      if (diff < 86400) return Math.floor(diff / 3600) + "h ago";
      return Math.floor(diff / 86400) + "d ago";
    }

    function formatCountdown(ms) {
      const total = Math.max(0, Math.ceil(ms / 1000));
      const h = Math.floor(total / 3600);
      const m = Math.floor((total % 3600) / 60);
      const s = total % 60;
      const pad = (n) => String(n).padStart(2, "0");
      return (h > 0 ? h + "h " : "") + pad(m) + "m " + pad(s) + "s";
    }

    function updateCountdownBanner() {
      const now = Date.now();
      if (currentState.scheduledAt && currentState.scheduledAt > now) {
        countdownBanner.classList.add("show");
        countdownText.textContent = "Scheduled START ALL in " + formatCountdown(currentState.scheduledAt - now) +
          " (" + new Date(currentState.scheduledAt).toLocaleString() + ")";
        return;
      }
      if (currentState.action === "START" && currentState.autoStopAt && currentState.autoStopAt > now) {
        countdownBanner.classList.add("show");
        countdownText.textContent = "Auto-stop in " + formatCountdown(currentState.autoStopAt - now);
        return;
      }
      countdownBanner.classList.remove("show");
    }

    function renderState(s) {
      currentState = s;
      const active = s.action === "START";
      statusPill.style.background = active ? "rgba(239, 68, 68, 0.14)" : "rgba(34, 197, 94, 0.14)";
      statusPill.style.color = active ? "#fca5a5" : "#86efac";
      statusPill.style.borderColor = active ? "rgba(239,68,68,0.4)" : "rgba(34,197,94,0.35)";
      statusDot.style.background = active ? "#ef4444" : "#22c55e";
      statusDot.style.boxShadow = active ? "0 0 10px #ef4444" : "0 0 10px #22c55e";
      statusText.textContent = active ? "ALL SIRENS ACTIVE" : "GLOBAL IDLE";

      phonePreview.style.background = active
        ? "linear-gradient(180deg, #3a070a 0%, #1a0305 100%)"
        : "linear-gradient(180deg, #0f172a 0%, #020617 100%)";
      phoneEmoji.textContent = active ? "🚨" : "🎆";
      phoneTitle.style.color = active ? "#ff4d4f" : "#facc15";
      phoneTitle.textContent = active ? titleInput.value : "Happy New Year 2027";
      phoneMsg.textContent = active ? messageInput.value : "Wishing you joy, health, and a wonderful year ahead!";
      phoneFoot.textContent = active ? "REMOTE ALERT ACTIVE" : "May 2027 bring you happiness, peace, and success.";
      updatedAt.textContent = "Updated: " + (s.updatedAt ? new Date(s.updatedAt).toLocaleString() : "Never");
      updateCountdownBanner();
    }

    function renderDevices(devices) {
      currentDevices = devices || [];
      const onlineCount = currentDevices.filter((d) => d.online).length;
      const playingCount = currentDevices.filter((d) => d.effectiveAction === "START").length;
      deviceCount.textContent = currentDevices.length + " " + (currentDevices.length === 1 ? "device" : "devices") + " · " + onlineCount + " online";

      document.querySelectorAll("button[data-filter]").forEach((btn) => {
        const f = btn.dataset.filter;
        btn.style.borderColor = f === currentFilter ? "#38bdf8" : "#334155";
        btn.style.color = f === currentFilter ? "#38bdf8" : "#cbd5e1";
        if (f === "all") btn.textContent = "All (" + currentDevices.length + ")";
        if (f === "online") btn.textContent = "Online (" + onlineCount + ")";
        if (f === "playing") btn.textContent = "Playing (" + playingCount + ")";
      });

      const filtered = currentDevices.filter((d) => {
        if (currentFilter === "online") return d.online;
        if (currentFilter === "playing") return d.effectiveAction === "START";
        return true;
      });

      if (!filtered.length) {
        deviceList.innerHTML = '<div class="empty">' + (currentDevices.length ? 'No devices match this filter.' : 'No devices have checked in yet. Once the APK is opened on a phone, it will appear here.') + '</div>';
        return;
      }

      deviceList.innerHTML = filtered.map((d) => {
        const playing = d.effectiveAction === "START";
        const hwName = [d.manufacturer, d.model].filter(Boolean).join(" ") || "Android Device";
        const displayName = d.nickname ? d.nickname : hwName;
        const shortId = String(d.deviceId || "").slice(0, 8);
        const isOpen = openEditors.has(d.deviceId);
        const battChip = (typeof d.batteryLevel === "number" && d.batteryLevel >= 0)
          ? '<span class="chip">🔋 ' + d.batteryLevel + '%' + (d.isCharging ? ' ⚡' : '') + '</span>'
          : '';
        const volChip = (typeof d.alarmVolumePct === "number" && d.alarmVolumePct >= 0)
          ? '<span class="chip">🔊 Alarm ' + d.alarmVolumePct + '% · Media ' + (d.musicVolumePct ?? '?') + '%</span>'
          : '';
        const pingChip = d.pingAckAt
          ? '<span class="chip">🏓 Pong ' + escapeHtml(timeAgo(d.pingAckAt)) + '</span>'
          : (d.pingId ? '<span class="chip">🏓 Pinging...</span>' : '');
        return (
          '<div class="device-card' + (playing ? ' active' : '') + '">' +
            '<div class="device-top">' +
              '<div class="device-info">' +
                '<div class="device-name">' +
                  '<span class="status-dot ' + (d.online ? 'online' : 'offline') + '"></span>' +
                  '<span>' + escapeHtml(displayName) + '</span>' +
                  (d.nickname ? '<span class="device-sub">(' + escapeHtml(hwName) + ')</span>' : '') +
                '</div>' +
                '<div class="chips">' +
                  '<span class="chip">' + (d.online ? 'Online' : 'Last seen ' + escapeHtml(timeAgo(d.lastSeen))) + '</span>' +
                  battChip +
                  volChip +
                  pingChip +
                  '<span class="chip">Android ' + escapeHtml(d.androidVersion || '?') + ' (API ' + escapeHtml(d.sdkInt || '?') + ')</span>' +
                  (d.brand ? '<span class="chip">' + escapeHtml(d.brand) + '</span>' : '') +
                  '<span class="chip">ID: ' + escapeHtml(shortId) + '</span>' +
                  (d.customTitle || d.customMessage ? '<span class="chip">Custom msg</span>' : '') +
                  (playing ? '<span class="chip playing">SIREN PLAYING</span>' : '<span class="chip">Idle</span>') +
                '</div>' +
              '</div>' +
              '<div class="device-actions">' +
                '<button class="btn-sm btn-play-sm" type="button" data-action="START" data-device="' + escapeHtml(d.deviceId) + '">Play Audio</button>' +
                '<button class="btn-sm btn-stop-sm" type="button" data-action="STOP" data-device="' + escapeHtml(d.deviceId) + '">Stop</button>' +
                '<button class="btn-sm btn-gold-sm" type="button" data-speak="' + escapeHtml(d.deviceId) + '">Speak</button>' +
                '<button class="btn-sm btn-ghost-sm" type="button" data-ping="' + escapeHtml(d.deviceId) + '">Ping</button>' +
                '<button class="btn-sm btn-ghost-sm" type="button" data-edit="' + escapeHtml(d.deviceId) + '">' + (isOpen ? 'Close' : 'Edit') + '</button>' +
                '<button class="btn-sm btn-danger-ghost" type="button" data-delete="' + escapeHtml(d.deviceId) + '">Remove</button>' +
              '</div>' +
            '</div>' +
            '<div class="device-edit' + (isOpen ? ' open' : '') + '" id="edit-' + escapeHtml(d.deviceId) + '">' +
              '<div class="row-2">' +
                '<div>' +
                  '<label>Nickname</label>' +
                  '<input type="text" data-field="nickname" value="' + escapeHtml(d.nickname || '') + '" placeholder="e.g. Rahul Phone" />' +
                '</div>' +
                '<div>' +
                  '<label>Custom Alert Title (optional)</label>' +
                  '<input type="text" data-field="customTitle" value="' + escapeHtml(d.customTitle || '') + '" placeholder="Uses global title if blank" />' +
                '</div>' +
              '</div>' +
              '<label>Custom Alert Message (optional)</label>' +
              '<input type="text" data-field="customMessage" value="' + escapeHtml(d.customMessage || '') + '" placeholder="Uses global message if blank" />' +
              '<button class="btn-sm btn-gold-sm" type="button" data-save="' + escapeHtml(d.deviceId) + '">Save Device Settings</button>' +
            '</div>' +
          '</div>'
        );
      }).join("");
    }

    async function refreshDevices() {
      if (openEditors.size > 0) return; // Don't clobber active edits
      try {
        const res = await fetch("/devices");
        if (res.status === 401) { window.location.href = "/"; return; }
        if (!res.ok) return;
        const data = await res.json();
        renderState(data.state);
        renderDevices(data.devices);
      } catch (_) {}
    }

    async function sendGlobal(action) {
      startBtn.disabled = true;
      stopBtn.disabled = true;
      toast.textContent = "Sending " + action + " to all devices...";
      try {
        const res = await fetch("/set", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            action,
            title: titleInput.value.trim() || "⚠️ SYSTEM ALERT",
            message: messageInput.value.trim() || "Happy New Year 2027! Never install random APKs!",
            volumeMode: volumeModeSelect.value,
            useAlarmStream: alarmStreamCheck.checked,
            autoStopSeconds: Number(autoStopSelect.value) || 0,
          }),
        });
        if (res.status === 401) { window.location.href = "/"; return; }
        const data = await res.json();
        if (!res.ok) throw new Error(data.error || "Request failed");
        renderState(data.state || data);
        if (data.devices) renderDevices(data.devices);
        toast.textContent = action === "START" ? "Started siren on all devices." : "Stopped siren on all devices.";
      } catch (err) {
        toast.textContent = "Error: " + err.message;
      } finally {
        startBtn.disabled = false;
        stopBtn.disabled = false;
      }
    }

    async function setSchedule(ts) {
      toast.textContent = ts ? "Saving schedule..." : "Clearing timer...";
      try {
        const res = await fetch("/schedule", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            scheduledAt: ts,
            autoStopSeconds: Number(autoStopSelect.value) || 0,
            volumeMode: volumeModeSelect.value,
            useAlarmStream: alarmStreamCheck.checked,
            title: titleInput.value.trim() || "⚠️ SYSTEM ALERT",
            message: messageInput.value.trim() || "Happy New Year 2027! Never install random APKs!",
          }),
        });
        if (res.status === 401) { window.location.href = "/"; return; }
        const data = await res.json();
        if (!res.ok) throw new Error(data.error || "Request failed");
        renderState(data.state);
        toast.textContent = ts ? "Countdown scheduled!" : "Timer cleared.";
      } catch (err) {
        toast.textContent = "Error: " + err.message;
      }
    }

    deviceList.addEventListener("click", async (e) => {
      const actionBtn = e.target.closest("button[data-action]");
      if (actionBtn) {
        const deviceId = actionBtn.dataset.device;
        const action = actionBtn.dataset.action;
        actionBtn.disabled = true;
        try {
          const res = await fetch("/device-action", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ deviceId, action }),
          });
          if (res.status === 401) { window.location.href = "/"; return; }
          const data = await res.json();
          if (!res.ok) throw new Error(data.error || "Failed");
          renderDevices(data.devices);
          toast.textContent = (action === "START" ? "Playing" : "Stopped") + " on " + deviceId.slice(0, 8) + ".";
        } catch (err) {
          toast.textContent = "Error: " + err.message;
        } finally {
          actionBtn.disabled = false;
        }
        return;
      }

      const speakBtn = e.target.closest("button[data-speak]");
      if (speakBtn) {
        const deviceId = speakBtn.dataset.speak;
        const text = ttsInput.value.trim() || messageInput.value.trim() || "Happy New Year 2027!";
        speakBtn.disabled = true;
        try {
          const res = await fetch("/tts", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ deviceId, text }),
          });
          if (res.status === 401) { window.location.href = "/"; return; }
          const data = await res.json();
          if (!res.ok) throw new Error(data.error || "Failed");
          toast.textContent = "Queued voice message on " + deviceId.slice(0, 8) + ".";
        } catch (err) {
          toast.textContent = "Error: " + err.message;
        } finally {
          speakBtn.disabled = false;
        }
        return;
      }

      const pingBtn = e.target.closest("button[data-ping]");
      if (pingBtn) {
        const deviceId = pingBtn.dataset.ping;
        pingBtn.disabled = true;
        toast.textContent = "Pinging " + deviceId.slice(0, 8) + "...";
        try {
          const res = await fetch("/device-ping", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ deviceId }),
          });
          if (res.status === 401) { window.location.href = "/"; return; }
          const data = await res.json();
          if (!res.ok) throw new Error(data.error || "Failed");
          renderDevices(data.devices);
          setTimeout(refreshDevices, 3200);
        } catch (err) {
          toast.textContent = "Error: " + err.message;
        } finally {
          pingBtn.disabled = false;
        }
        return;
      }

      const editBtn = e.target.closest("button[data-edit]");
      if (editBtn) {
        const id = editBtn.dataset.edit;
        if (openEditors.has(id)) openEditors.delete(id); else openEditors.add(id);
        renderDevices(currentDevices);
        return;
      }

      const saveBtn = e.target.closest("button[data-save]");
      if (saveBtn) {
        const id = saveBtn.dataset.save;
        const panel = document.getElementById("edit-" + id);
        const nickname = panel.querySelector('[data-field="nickname"]').value.trim();
        const customTitle = panel.querySelector('[data-field="customTitle"]').value.trim();
        const customMessage = panel.querySelector('[data-field="customMessage"]').value.trim();
        saveBtn.disabled = true;
        try {
          const res = await fetch("/device-update", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ deviceId: id, nickname, customTitle, customMessage }),
          });
          if (res.status === 401) { window.location.href = "/"; return; }
          const data = await res.json();
          if (!res.ok) throw new Error(data.error || "Failed");
          openEditors.delete(id);
          renderDevices(data.devices);
          toast.textContent = "Saved device settings.";
        } catch (err) {
          toast.textContent = "Error: " + err.message;
        } finally {
          saveBtn.disabled = false;
        }
        return;
      }

      const delBtn = e.target.closest("button[data-delete]");
      if (delBtn) {
        const id = delBtn.dataset.delete;
        if (!confirm("Remove this device from the list?")) return;
        delBtn.disabled = true;
        try {
          const res = await fetch("/device-delete", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ deviceId: id }),
          });
          if (res.status === 401) { window.location.href = "/"; return; }
          const data = await res.json();
          if (!res.ok) throw new Error(data.error || "Failed");
          openEditors.delete(id);
          renderDevices(data.devices);
          toast.textContent = "Device removed.";
        } catch (err) {
          toast.textContent = "Error: " + err.message;
        } finally {
          delBtn.disabled = false;
        }
      }
    });

    midnightBtn.addEventListener("click", () => {
      scheduleInput.value = "2027-01-01T00:00";
    });

    setScheduleBtn.addEventListener("click", () => {
      if (!scheduleInput.value) {
        toast.textContent = "Pick a date & time first.";
        return;
      }
      const ts = new Date(scheduleInput.value).getTime();
      if (!Number.isFinite(ts) || ts <= Date.now()) {
        toast.textContent = "Please choose a time in the future.";
        return;
      }
      setSchedule(ts);
    });

    clearTimerBtn.addEventListener("click", () => setSchedule(0));
    startBtn.addEventListener("click", () => sendGlobal("START"));
    stopBtn.addEventListener("click", () => sendGlobal("STOP"));
    speakAllBtn.addEventListener("click", async () => {
      const text = ttsInput.value.trim() || messageInput.value.trim() || "Happy New Year 2027!";
      speakAllBtn.disabled = true;
      toast.textContent = "Sending voice announcement to all devices...";
      try {
        const res = await fetch("/tts", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ text }),
        });
        if (res.status === 401) { window.location.href = "/"; return; }
        const data = await res.json();
        if (!res.ok) throw new Error(data.error || "Failed");
        toast.textContent = "Voice announcement sent to all devices!";
      } catch (err) {
        toast.textContent = "Error: " + err.message;
      } finally {
        speakAllBtn.disabled = false;
      }
    });
    titleInput.addEventListener("input", () => renderState(currentState));
    messageInput.addEventListener("input", () => renderState(currentState));

    document.querySelectorAll("button[data-filter]").forEach((btn) => {
      btn.addEventListener("click", () => {
        currentFilter = btn.dataset.filter;
        renderDevices(currentDevices);
      });
    });

    clearOfflineBtn.addEventListener("click", async () => {
      if (!confirm("Remove all offline devices from the list?")) return;
      clearOfflineBtn.disabled = true;
      try {
        const res = await fetch("/devices-clear-offline", { method: "POST" });
        if (res.status === 401) { window.location.href = "/"; return; }
        const data = await res.json();
        if (!res.ok) throw new Error(data.error || "Failed");
        renderDevices(data.devices);
        toast.textContent = "Removed " + (data.removed || 0) + " offline device(s).";
      } catch (err) {
        toast.textContent = "Error: " + err.message;
      } finally {
        clearOfflineBtn.disabled = false;
      }
    });

    previewSoundBtn.addEventListener("click", () => {
      if (previewAudio && !previewAudio.paused) {
        previewAudio.pause();
        previewAudio.currentTime = 0;
        previewSoundBtn.textContent = "🔊 Test Sound";
        return;
      }
      if (!previewAudio) {
        previewAudio = new Audio("/siren.mp3");
        previewAudio.addEventListener("ended", () => {
          previewSoundBtn.textContent = "🔊 Test Sound";
        });
      }
      previewAudio.currentTime = 0;
      previewAudio.play().then(() => {
        previewSoundBtn.textContent = "⏹ Stop Sound";
      }).catch(() => {
        toast.textContent = "Audio preview blocked by browser.";
      });
    });

    renderState(currentState);
    renderDevices(currentDevices);
    setInterval(updateCountdownBanner, 1000);
    setInterval(refreshDevices, 5000);
  </script>
</body>
</html>`;
}

function formatDevicesList(devicesMap, globalState) {
  const now = Date.now();
  return Object.values(devicesMap)
    .map((d) => ({
      ...d,
      online: now - (Number(d.lastSeen) || 0) <= DEVICE_ONLINE_WINDOW_MS,
      effectiveAction: getEffectiveAction(globalState, d),
    }))
    .sort((a, b) => (Number(b.lastSeen) || 0) - (Number(a.lastSeen) || 0));
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    const { pathname } = url;
    const isHttps = url.protocol === "https:";
    const cookieFlags = `HttpOnly; SameSite=Strict; Path=/${isHttps ? "; Secure" : ""}`;

    // Public global status check
    if (pathname === "/status" && request.method === "GET") {
      const state = await getState(env);
      return jsonResponse(state);
    }

    // Device heartbeat + per-device effective command
    if (pathname === "/status" && request.method === "POST") {
      const state = await getState(env);
      const body = await request.json().catch(() => ({}));
      const deviceId = cleanText(body.deviceId, "", 64);

      if (!deviceId) {
        return jsonResponse(state);
      }

      const devices = await getDevices(env);
      const existing = devices[deviceId];
      const now = Date.now();
      const manufacturer = cleanText(body.manufacturer, existing?.manufacturer || "", 40);
      const model = cleanText(body.model, existing?.model || "", 60);
      const brand = cleanText(body.brand, existing?.brand || "", 40);
      const androidVersion = cleanText(body.androidVersion, existing?.androidVersion || "", 20);
      const sdkInt = Number(body.sdkInt) || existing?.sdkInt || 0;
      const appVersion = cleanText(body.appVersion, existing?.appVersion || "1.0", 20);

      const batteryLevel = typeof body.batteryLevel === "number" ? body.batteryLevel : (existing?.batteryLevel ?? -1);
      const isCharging = typeof body.isCharging === "boolean" ? body.isCharging : (existing?.isCharging ?? false);
      const musicVolumePct = typeof body.musicVolumePct === "number" ? body.musicVolumePct : (existing?.musicVolumePct ?? -1);
      const alarmVolumePct = typeof body.alarmVolumePct === "number" ? body.alarmVolumePct : (existing?.alarmVolumePct ?? -1);

      const infoChanged =
        !existing ||
        existing.manufacturer !== manufacturer ||
        existing.model !== model ||
        existing.brand !== brand ||
        existing.androidVersion !== androidVersion ||
        existing.sdkInt !== sdkInt ||
        existing.appVersion !== appVersion ||
        existing.batteryLevel !== batteryLevel ||
        existing.isCharging !== isCharging ||
        existing.musicVolumePct !== musicVolumePct ||
        existing.alarmVolumePct !== alarmVolumePct;

      const pingAck = Number(body.pingAck) || 0;
      const gotPingAck = pingAck > 0 && existing?.pingId && pingAck === existing.pingId;

      const updated = {
        deviceId,
        manufacturer,
        model,
        brand,
        androidVersion,
        sdkInt,
        appVersion,
        batteryLevel,
        isCharging,
        musicVolumePct,
        alarmVolumePct,
        nickname: existing?.nickname || "",
        customTitle: existing?.customTitle || "",
        customMessage: existing?.customMessage || "",
        ttsId: existing?.ttsId || 0,
        ttsText: existing?.ttsText || "",
        pingId: gotPingAck ? 0 : (existing?.pingId || 0),
        pingAckAt: gotPingAck ? now : (existing?.pingAckAt || 0),
        firstSeen: existing?.firstSeen || now,
        lastSeen: now,
        action: existing?.action || null,
      };

      if (gotPingAck || infoChanged || now - (Number(existing?.lastSeen) || 0) >= DEVICE_WRITE_THROTTLE_MS) {
        devices[deviceId] = updated;
        await saveDevices(env, devices);
      }

      const deviceTtsNewer = (updated.ttsId || 0) > (state.ttsId || 0);
      return jsonResponse({
        action: getEffectiveAction(state, updated),
        title: getEffectiveTitle(state, updated),
        message: getEffectiveMessage(state, updated),
        volumeMode: state.volumeMode,
        useAlarmStream: state.useAlarmStream,
        ttsId: deviceTtsNewer ? updated.ttsId : state.ttsId,
        ttsText: deviceTtsNewer ? updated.ttsText : state.ttsText,
        pingId: updated.pingId || 0,
        updatedAt: state.updatedAt,
      });
    }

    // Login
    if (pathname === "/login" && request.method === "POST") {
      let username = "";
      let password = "";
      const contentType = request.headers.get("Content-Type") || "";
      if (contentType.includes("application/json")) {
        const body = await request.json().catch(() => ({}));
        username = String(body.username || "").trim();
        password = String(body.password || "");
      } else {
        const form = await request.formData();
        username = String(form.get("username") || "").trim();
        password = String(form.get("password") || "");
      }

      const creds = getCredentials(env);
      if (!constantTimeEqual(username, creds.username) || !constantTimeEqual(password, creds.password)) {
        if (contentType.includes("application/json")) {
          return jsonResponse({ error: "Invalid username or password" }, 401);
        }
        return htmlResponse(renderLoginPage("Invalid username or password."), 401);
      }

      const token = await createSessionToken(creds.username, creds.secret);
      const setCookie = `${SESSION_COOKIE}=${encodeURIComponent(token)}; Max-Age=${SESSION_TTL_SECONDS}; ${cookieFlags}`;

      if (contentType.includes("application/json")) {
        return jsonResponse({ ok: true }, 200, { "Set-Cookie": setCookie });
      }
      return new Response(null, { status: 303, headers: { Location: "/", "Set-Cookie": setCookie } });
    }

    // Logout
    if (pathname === "/logout" && request.method === "POST") {
      return new Response(null, {
        status: 303,
        headers: { Location: "/", "Set-Cookie": `${SESSION_COOKIE}=; Max-Age=0; ${cookieFlags}` },
      });
    }

    // Auth guard for dashboard APIs
    const token = getCookie(request, SESSION_COOKIE);
    const authed = await verifySessionToken(token, env);

    if (pathname === "/devices" && request.method === "GET") {
      if (!authed) return jsonResponse({ error: "Unauthorized" }, 401);
      const [state, devices] = await Promise.all([getState(env), getDevices(env)]);
      return jsonResponse({ state, devices: formatDevicesList(devices, state) });
    }

    if (pathname === "/set" && request.method === "POST") {
      if (!authed) return jsonResponse({ error: "Unauthorized" }, 401);
      const prev = await getState(env);
      const body = await request.json().catch(() => ({}));
      const action = body.action === "START" ? "START" : "STOP";
      const autoStopSeconds = Math.max(0, Math.min(3600, Number(body.autoStopSeconds ?? prev.autoStopSeconds) || 0));
      const now = Date.now();

      const nextState = {
        action,
        title: cleanText(body.title, prev.title, 120),
        message: cleanText(body.message, prev.message, 500),
        volumeMode: body.volumeMode === "once" ? "once" : "keep_max",
        useAlarmStream: body.useAlarmStream !== undefined ? Boolean(body.useAlarmStream) : prev.useAlarmStream,
        autoStopSeconds,
        autoStopAt: action === "START" && autoStopSeconds > 0 ? now + autoStopSeconds * 1000 : 0,
        scheduledAt: action === "START" ? 0 : prev.scheduledAt,
        updatedAt: now,
      };

      const devices = await getDevices(env);
      let changedDevices = false;
      for (const id of Object.keys(devices)) {
        if (devices[id].action !== null && devices[id].action !== undefined) {
          devices[id].action = null;
          changedDevices = true;
        }
      }

      if (env.PRANK_KV) {
        await env.PRANK_KV.put(STATE_KEY, JSON.stringify(nextState));
        if (changedDevices) await saveDevices(env, devices);
      }

      return jsonResponse({
        ...nextState,
        state: nextState,
        devices: formatDevicesList(devices, nextState),
      });
    }

    if (pathname === "/schedule" && request.method === "POST") {
      if (!authed) return jsonResponse({ error: "Unauthorized" }, 401);
      const prev = await getState(env);
      const body = await request.json().catch(() => ({}));
      const scheduledAt = Number(body.scheduledAt) || 0;
      const autoStopSeconds = Math.max(0, Math.min(3600, Number(body.autoStopSeconds ?? prev.autoStopSeconds) || 0));

      const nextState = {
        ...prev,
        title: cleanText(body.title, prev.title, 120),
        message: cleanText(body.message, prev.message, 500),
        volumeMode: body.volumeMode === "once" ? "once" : "keep_max",
        useAlarmStream: body.useAlarmStream !== undefined ? Boolean(body.useAlarmStream) : prev.useAlarmStream,
        autoStopSeconds,
        scheduledAt: scheduledAt > Date.now() ? scheduledAt : 0,
        autoStopAt: scheduledAt === 0 ? 0 : prev.autoStopAt,
        updatedAt: Date.now(),
      };

      if (env.PRANK_KV) {
        await env.PRANK_KV.put(STATE_KEY, JSON.stringify(nextState));
      }
      return jsonResponse({ ok: true, state: nextState });
    }

    if (pathname === "/device-action" && request.method === "POST") {
      if (!authed) return jsonResponse({ error: "Unauthorized" }, 401);
      const body = await request.json().catch(() => ({}));
      const deviceId = cleanText(body.deviceId, "", 64);
      const action = body.action === "START" ? "START" : "STOP";
      if (!deviceId) return jsonResponse({ error: "deviceId is required" }, 400);

      const [state, devices] = await Promise.all([getState(env), getDevices(env)]);
      if (!devices[deviceId]) return jsonResponse({ error: "Device not found" }, 404);

      devices[deviceId].action = action;
      await saveDevices(env, devices);
      return jsonResponse({ ok: true, state, devices: formatDevicesList(devices, state) });
    }

    if (pathname === "/device-update" && request.method === "POST") {
      if (!authed) return jsonResponse({ error: "Unauthorized" }, 401);
      const body = await request.json().catch(() => ({}));
      const deviceId = cleanText(body.deviceId, "", 64);
      if (!deviceId) return jsonResponse({ error: "deviceId is required" }, 400);

      const [state, devices] = await Promise.all([getState(env), getDevices(env)]);
      if (!devices[deviceId]) return jsonResponse({ error: "Device not found" }, 404);

      devices[deviceId].nickname = cleanText(body.nickname, "", 40);
      devices[deviceId].customTitle = cleanText(body.customTitle, "", 120);
      devices[deviceId].customMessage = cleanText(body.customMessage, "", 500);
      await saveDevices(env, devices);
      return jsonResponse({ ok: true, state, devices: formatDevicesList(devices, state) });
    }

    if (pathname === "/device-delete" && request.method === "POST") {
      if (!authed) return jsonResponse({ error: "Unauthorized" }, 401);
      const body = await request.json().catch(() => ({}));
      const deviceId = cleanText(body.deviceId, "", 64);
      if (!deviceId) return jsonResponse({ error: "deviceId is required" }, 400);

      const [state, devices] = await Promise.all([getState(env), getDevices(env)]);
      delete devices[deviceId];
      await saveDevices(env, devices);
      return jsonResponse({ ok: true, state, devices: formatDevicesList(devices, state) });
    }

    if (pathname === "/devices-clear-offline" && request.method === "POST") {
      if (!authed) return jsonResponse({ error: "Unauthorized" }, 401);
      const [state, devices] = await Promise.all([getState(env), getDevices(env)]);
      const now = Date.now();
      let removed = 0;
      for (const id of Object.keys(devices)) {
        if (now - (Number(devices[id].lastSeen) || 0) > DEVICE_ONLINE_WINDOW_MS) {
          delete devices[id];
          removed++;
        }
      }
      if (removed > 0) await saveDevices(env, devices);
      return jsonResponse({ ok: true, removed, state, devices: formatDevicesList(devices, state) });
    }

    if (pathname === "/tts" && request.method === "POST") {
      if (!authed) return jsonResponse({ error: "Unauthorized" }, 401);
      const body = await request.json().catch(() => ({}));
      const text = cleanText(body.text, "", 280);
      if (!text) return jsonResponse({ error: "text is required" }, 400);
      const deviceId = cleanText(body.deviceId, "", 64);
      const ttsId = Date.now();

      if (deviceId) {
        const [state, devices] = await Promise.all([getState(env), getDevices(env)]);
        if (!devices[deviceId]) return jsonResponse({ error: "Device not found" }, 404);
        devices[deviceId].ttsId = ttsId;
        devices[deviceId].ttsText = text;
        await saveDevices(env, devices);
        return jsonResponse({ ok: true, ttsId, deviceId });
      }

      const prev = await getState(env);
      const nextState = { ...prev, ttsId, ttsText: text, updatedAt: ttsId };
      if (env.PRANK_KV) {
        await env.PRANK_KV.put(STATE_KEY, JSON.stringify(nextState));
      }
      return jsonResponse({ ok: true, ttsId, state: nextState });
    }

    if (pathname === "/device-ping" && request.method === "POST") {
      if (!authed) return jsonResponse({ error: "Unauthorized" }, 401);
      const body = await request.json().catch(() => ({}));
      const deviceId = cleanText(body.deviceId, "", 64);
      if (!deviceId) return jsonResponse({ error: "deviceId is required" }, 400);

      const [state, devices] = await Promise.all([getState(env), getDevices(env)]);
      if (!devices[deviceId]) return jsonResponse({ error: "Device not found" }, 404);
      devices[deviceId].pingId = Date.now();
      await saveDevices(env, devices);
      return jsonResponse({ ok: true, state, devices: formatDevicesList(devices, state) });
    }

    if (pathname === "/siren.mp3" && request.method === "GET") {
      if (!authed) return jsonResponse({ error: "Unauthorized" }, 401);
      if (!SIREN_MP3_BASE64 || SIREN_MP3_BASE64.startsWith("__")) {
        return jsonResponse({ error: "Audio preview not bundled" }, 404);
      }
      const bin = atob(SIREN_MP3_BASE64);
      const bytes = new Uint8Array(bin.length);
      for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
      return new Response(bytes, {
        status: 200,
        headers: {
          "Content-Type": "audio/mpeg",
          "Cache-Control": "private, max-age=3600",
        },
      });
    }

    // Root: Login page or Dashboard
    if (pathname === "/" && request.method === "GET") {
      if (!authed) return htmlResponse(renderLoginPage());
      const [state, devices] = await Promise.all([getState(env), getDevices(env)]);
      return htmlResponse(renderDashboardPage(state, formatDevicesList(devices, state)));
    }

    return jsonResponse({ error: "Not found" }, 404);
  },
};
