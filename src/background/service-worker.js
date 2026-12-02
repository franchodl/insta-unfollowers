/**
 * Background service worker:
 *  - toolbar badge lifecycle (scanning indicator / unfollower count)
 *  - MAIN-world page-bridge install + auth token injection
 *
 * All scanning happens in the content script inside an instagram.com tab and
 * only starts from an explicit popup button click. Transient state lives in
 * chrome.storage.session so it survives MV3 worker suspensions.
 */
import { isExtensionSender, isInstagramTabUrl } from '../lib/bridge-security.js';

const BADGE_COLOR = '#E1306C';
const LEGACY_DAILY_ALARM = 'iu-daily-sync';

function setBadge(text) {
  chrome.action.setBadgeText({ text });
  chrome.action.setBadgeBackgroundColor({ color: BADGE_COLOR });
}

chrome.runtime.onInstalled.addListener(() => {
  chrome.action.setBadgeBackgroundColor({ color: BADGE_COLOR });
  // Clear leftover daily-sync alarms from older builds that scheduled them.
  try {
    chrome.alarms?.clear?.(LEGACY_DAILY_ALARM);
  } catch {
    // alarms permission may already be gone after this update.
  }
});

function setBridgeAuthInPage(auth) {
  window.__iuBridgeAuth = auth;
}

/* ---------- messages ---------- */

chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  if (!isExtensionSender(sender, chrome.runtime.id)) return false;

  if (message?.type === 'IU_SCAN_COMPLETE') {
    const count = Number(message.unfollowerCount) || 0;
    setBadge(count === 0 ? '' : count > 999 ? '999+' : String(count));
  } else if (message?.type === 'IU_STATE_CHANGED') {
    const status = message.state?.status;
    if (status === 'scanning') {
      setBadge('…');
      chrome.storage.session.set({ scanningTabId: sender?.tab?.id ?? null });
    } else if (status === 'error' || status === 'idle') {
      setBadge('');
      chrome.storage.session.remove('scanningTabId');
    } else if (status === 'done') {
      chrome.storage.session.remove('scanningTabId');
    }
  } else if (message?.type === 'IU_CONTENT_READY') {
    // A fresh content script in a tab that was mid-scan means the scan died
    // with the old page — clear the stale scanning badge.
    clearIfScanningTab(sender?.tab?.id);
  } else if (message?.type === 'IU_INSTALL_PAGE_BRIDGE' || message?.type === 'IU_INJECT_PAGE_BRIDGE') {
    const tabId = sender?.tab?.id;
    const auth = typeof message.auth === 'string' ? message.auth : '';
    if (tabId == null || !auth) {
      sendResponse({ ok: false, error: 'Bridge install requires an Instagram tab and auth token.' });
      return false;
    }
    // Prefer an explicit URL check when Chrome provides it; content scripts
    // are already limited to instagram.com via the manifest match pattern.
    if (sender?.tab?.url && !isInstagramTabUrl(sender.tab.url)) {
      sendResponse({ ok: false, error: 'Bridge install is limited to instagram.com tabs.' });
      return false;
    }
    chrome.scripting
      .executeScript({
        target: { tabId },
        files: ['src/content/page-bridge.js'],
        world: 'MAIN',
      })
      .then(() =>
        chrome.scripting.executeScript({
          target: { tabId },
          world: 'MAIN',
          func: setBridgeAuthInPage,
          args: [auth],
        })
      )
      .then(() => sendResponse({ ok: true }))
      .catch((err) => sendResponse({ ok: false, error: String(err?.message ?? err) }));
    return true;
  }
  return false;
});

async function clearIfScanningTab(tabId) {
  if (tabId === undefined || tabId === null) return;
  const { scanningTabId = null } = await chrome.storage.session.get('scanningTabId');
  if (scanningTabId === tabId) {
    setBadge('');
    chrome.storage.session.remove('scanningTabId');
  }
}

chrome.tabs.onRemoved.addListener((tabId) => {
  clearIfScanningTab(tabId);
});
