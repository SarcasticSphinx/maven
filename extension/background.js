// MAVEN Reader Bridge — service worker.
// Dials the MAVEN app on localhost and answers its requests. Page text is only
// read when the app asks (i.e. when you press MAVEN's hotkey), never in the background.

const APP_URL = "ws://127.0.0.1:47823";
let ws = null;
let pingTimer = null;

function connect() {
  if (ws && (ws.readyState === WebSocket.CONNECTING || ws.readyState === WebSocket.OPEN)) return;
  try {
    ws = new WebSocket(APP_URL);
  } catch {
    return;
  }
  ws.onopen = () => {
    clearInterval(pingTimer);
    // Traffic every 20 s keeps the MV3 service worker alive while MAVEN runs.
    pingTimer = setInterval(() => ws && ws.readyState === WebSocket.OPEN && ws.send('{"type":"ping"}'), 20000);
  };
  ws.onmessage = async (ev) => {
    let msg;
    try {
      msg = JSON.parse(ev.data);
    } catch {
      return;
    }
    let result;
    try {
      result = await handle(msg);
    } catch (e) {
      result = { error: String(e) };
    }
    if (ws && ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify({ id: msg.id, result }));
  };
  ws.onclose = () => {
    clearInterval(pingTimer);
    ws = null;
  };
  ws.onerror = () => {};
}

async function activeTab() {
  const [tab] = await chrome.tabs.query({ active: true, lastFocusedWindow: true });
  return tab;
}

async function sendToTab(tabId, msg) {
  try {
    return await chrome.tabs.sendMessage(tabId, msg);
  } catch {
    // Tab was open before the extension loaded: inject the content script, then retry.
    await chrome.scripting.executeScript({ target: { tabId }, files: ["Readability.js", "content.js"] });
    return await chrome.tabs.sendMessage(tabId, msg);
  }
}

async function handle(msg) {
  const tab = await activeTab();
  if (!tab || tab.id == null) return null;
  return sendToTab(tab.id, { cmd: msg.cmd, selection: msg.selection, actions: msg.actions });
}

chrome.alarms.create("maven-reconnect", { periodInMinutes: 0.5 });
chrome.alarms.onAlarm.addListener(connect);
chrome.runtime.onStartup.addListener(connect);
chrome.runtime.onInstalled.addListener(connect);
connect();
