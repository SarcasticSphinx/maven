// Maven Reader Bridge for Firefox: background page.
// Same job as the Chrome build: keeps one socket open to the Maven app on
// localhost and answers its requests. Page text is only read when the app asks
// (you pressed Maven's hotkey or circled something), never in the background.
//
// Differences from Chrome: a persistent MV2 background page (Firefox has no MV3
// service workers, and a persistent page keeps the socket open on its own), and
// tabs.executeScript instead of chrome.scripting.

const APP_URL = "ws://127.0.0.1:47823";
let ws = null;

function connect() {
  if (ws && (ws.readyState === WebSocket.CONNECTING || ws.readyState === WebSocket.OPEN)) return;
  try {
    ws = new WebSocket(APP_URL);
  } catch {
    return;
  }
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
    ws = null;
  };
  ws.onerror = () => {};
}

async function activeTab() {
  const [tab] = await browser.tabs.query({ active: true, lastFocusedWindow: true });
  return tab;
}

async function sendToTab(tabId, msg) {
  try {
    return await browser.tabs.sendMessage(tabId, msg);
  } catch {
    // Tab was open before the add-on loaded: inject the content script, then retry.
    await browser.tabs.executeScript(tabId, { file: "Readability.js" });
    await browser.tabs.executeScript(tabId, { file: "content.js" });
    return await browser.tabs.sendMessage(tabId, msg);
  }
}

async function handle(msg) {
  const tab = await activeTab();
  if (!tab || tab.id == null) return null;
  return sendToTab(tab.id, { cmd: msg.cmd, selection: msg.selection, actions: msg.actions });
}

// Maven may start after Firefox: keep trying every few seconds (cheap when it's up).
setInterval(connect, 4000);
connect();
