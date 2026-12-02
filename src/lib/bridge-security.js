/**
 * Pure helpers for MAIN-world bridge auth and chrome.runtime sender checks.
 * Shared by content/service-worker logic and unit tests.
 */

export const FRIENDSHIP_ACTIONS = Object.freeze(['follow', 'unfollow', 'remove']);

export function isFriendshipAction(action) {
  return FRIENDSHIP_ACTIONS.includes(action);
}

export function isTargetUserId(value) {
  return /^\d{1,32}$/.test(String(value ?? ''));
}

export function authMatches(provided, expected) {
  return (
    typeof provided === 'string' &&
    typeof expected === 'string' &&
    provided.length > 0 &&
    provided === expected
  );
}

export function isExtensionSender(sender, extensionId) {
  return Boolean(sender && extensionId && sender.id === extensionId);
}

export function isInstagramTabUrl(url) {
  if (typeof url !== 'string' || !url) return false;
  try {
    const parsed = new URL(url);
    return parsed.protocol === 'https:' && parsed.hostname === 'www.instagram.com';
  } catch {
    return false;
  }
}
