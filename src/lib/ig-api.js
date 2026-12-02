/**
 * Instagram private web API client.
 *
 * This module runs inside the instagram.com origin (imported by the content
 * script), so every request automatically carries the user's own session
 * cookies — no credentials are ever read, stored, or sent anywhere else.
 *
 * fetch/delay/random are injectable so the pagination and retry logic can be
 * unit-tested in Node (see tests/ig-api.test.mjs).
 */

import { toUserRecord } from './compare.js';

// App id Instagram's own web client sends; required by the api/v1 endpoints.
export const IG_APP_ID = '936619743392459';
// A near-constant the web client sends on every XHR; harmless if slightly stale.
// Rotated late 2026; stale values make friendship writes return HTML instead of JSON.
export const IG_ASBD_ID = '359341';
export const PAGE_SIZE = 100;
// Polaris follow-list pages are smaller than the classic REST count=100 pages.
export const GRAPHQL_PAGE_SIZE = 50;
const API_BASE = 'https://www.instagram.com/api/v1';
const IG_ORIGIN = 'https://www.instagram.com';
const NAV_CHAIN = 'PolarisProfilePostsTabRoot:profilePage:1:via_cold_start';

/** Known Polaris Relay doc_ids (rotated by Instagram; discovery / REST still fallback). */
export const POLARIS = Object.freeze({
  followList: { name: 'usePolarisGetFollowListQuery', docId: '40819242737691319' },
  profile: { name: 'PolarisProfilePageContentQuery', docId: '28036671149327607' },
  follow: { name: 'usePolarisFollowMutation', docId: '26508036048874888' },
  unfollow: { name: 'usePolarisUnfollowMutation', docId: '27789106940691111' },
});

export class IgApiError extends Error {
  constructor(message, { status = null, code = 'ig_api', retriable = false } = {}) {
    super(message);
    this.name = 'IgApiError';
    this.status = status;
    this.code = code;
    this.retriable = retriable;
  }
}

/** Read a cookie by name. cookieString is injectable for tests. */
export function getCookie(name, cookieString) {
  const source = cookieString ?? (typeof document === 'undefined' ? '' : document.cookie);
  for (const part of source.split(';')) {
    const trimmed = part.trim();
    const eq = trimmed.indexOf('=');
    if (eq === -1) continue;
    if (trimmed.slice(0, eq) === name) {
      const value = trimmed.slice(eq + 1);
      try {
        return decodeURIComponent(value);
      } catch {
        return value;
      }
    }
  }
  return null;
}

export function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function buildHeaders(csrfToken, { wwwClaim = null, ajaxHash = null } = {}) {
  // Mirror the headers Instagram's own web client sends. In particular
  // x-requested-with: XMLHttpRequest makes Instagram answer POST actions with
  // JSON instead of redirecting to an HTML page.
  const headers = {
    'x-ig-app-id': IG_APP_ID,
    'x-asbd-id': IG_ASBD_ID,
    'x-requested-with': 'XMLHttpRequest',
    accept: 'application/json',
  };
  if (csrfToken) headers['x-csrftoken'] = csrfToken;
  if (wwwClaim) headers['x-ig-www-claim'] = wwwClaim;
  if (ajaxHash) headers['x-instagram-ajax'] = ajaxHash;
  return headers;
}

function readInlineToken(label) {
  if (typeof document === 'undefined') return '';
  try {
    const re = new RegExp(
      `"${label.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}"[^\\]]{0,240}"token"\\s*:\\s*"([^"]+)"`
    );
    for (const node of document.querySelectorAll('script')) {
      const text = node.textContent;
      if (!text || !text.includes(label)) continue;
      const match = text.match(re);
      if (match) return match[1];
    }
  } catch {
    // DOM may be unavailable in tests / workers.
  }
  return '';
}

function pageSessionTokens() {
  const lsd = getCookie('lsd') || readInlineToken('LSD');
  const fbDtsg = readInlineToken('DTSGInitialData') || readInlineToken('DTSGInitData');
  return { lsd: lsd || '', fbDtsg: fbDtsg || '' };
}

function jazoest(fbDtsg) {
  let sum = 0;
  for (let i = 0; i < fbDtsg.length; i++) sum += fbDtsg.charCodeAt(i);
  return `2${sum}`;
}

async function postPolarisGraphql({
  friendlyName,
  docId,
  variables,
  csrfToken = null,
  fetchFn = globalThis.fetch,
}) {
  const { lsd, fbDtsg } = pageSessionTokens();
  const body = new URLSearchParams({
    fb_api_caller_class: 'RelayModern',
    fb_api_req_friendly_name: friendlyName,
    variables: JSON.stringify(variables),
    server_timestamps: 'true',
    doc_id: docId,
  });
  if (lsd) body.set('lsd', lsd);
  if (fbDtsg) {
    body.set('fb_dtsg', fbDtsg);
    body.set('jazoest', jazoest(fbDtsg));
  }
  const headers = {
    ...buildHeaders(csrfToken),
    'content-type': 'application/x-www-form-urlencoded',
    'x-fb-friendly-name': friendlyName,
  };
  if (lsd) headers['x-fb-lsd'] = lsd;

  const urls = [`${IG_ORIGIN}/api/graphql`, `${IG_ORIGIN}/graphql/query`];
  let lastErr = null;
  for (const url of urls) {
    try {
      const res = await fetchFn(url, {
        method: 'POST',
        headers,
        body: body.toString(),
        credentials: 'include',
      });
      throwForStatus(res);
      return await parseJson(res);
    } catch (err) {
      lastErr = err;
      if (err instanceof IgApiError && err.code === 'rate_limit') throw err;
    }
  }
  throw lastErr ?? new IgApiError('Polaris GraphQL request failed.', { code: 'http' });
}

function throwForStatus(res) {
  if (res.status === 401 || res.status === 403) {
    throw new IgApiError('Instagram rejected the request — make sure you are logged in.', {
      status: res.status,
      code: 'auth',
    });
  }
  if (res.status === 429) {
    throw new IgApiError('Instagram is rate-limiting requests.', {
      status: 429,
      code: 'rate_limit',
      retriable: true,
    });
  }
  if (!res.ok) {
    throw new IgApiError(`Instagram returned HTTP ${res.status}.`, {
      status: res.status,
      code: 'http',
      retriable: res.status >= 500,
    });
  }
}

async function parseJson(res) {
  // Clone up front so we can inspect the raw body if json() fails (a response
  // body can only be read once). Only the failure path actually reads it.
  const clone = typeof res.clone === 'function' ? res.clone() : null;
  try {
    return await res.json();
  } catch {
    let raw = null;
    if (clone) {
      try {
        raw = await clone.text();
      } catch {
        raw = null;
      }
    }
    const looksHtml = typeof raw === 'string' && /^\s*<(?:!doctype|html)/i.test(raw.trim());
    const redirectedToLogin =
      Boolean(res.redirected) || (typeof res.url === 'string' && /\/accounts\/login/i.test(res.url));
    if (looksHtml || redirectedToLogin) {
      throw new IgApiError(
        'Instagram redirected to a login or security-check page. Open your instagram.com tab, make sure you are fully logged in (and clear any verification prompt), then try again.',
        { code: 'auth' }
      );
    }
    throw new IgApiError('Instagram returned a non-JSON response.', { code: 'bad_body' });
  }
}

function parseFollowListGraphql(body, kind) {
  if (!body || typeof body !== 'object') return null;
  if (Array.isArray(body.errors) && body.errors.length) return null;
  const followingConn = body?.data?.xdt_api__v1__friendships__following__connection;
  const followersConn = body?.data?.xdt_api__v1__friendships__followers__connection;
  const conn =
    kind === 'following'
      ? followingConn || followersConn
      : followersConn || followingConn;
  if (!conn || !Array.isArray(conn.edges)) return null;
  const users = conn.edges.map((edge) => edge?.node).filter(Boolean);
  const nextMaxId =
    conn.page_info?.has_next_page && conn.page_info?.end_cursor
      ? String(conn.page_info.end_cursor)
      : null;
  return { users, nextMaxId };
}

async function fetchFollowListPageGraphql({
  userId,
  kind,
  maxId = null,
  pageSize = GRAPHQL_PAGE_SIZE,
  csrfToken = null,
  fetchFn = globalThis.fetch,
}) {
  const body = await postPolarisGraphql({
    friendlyName: POLARIS.followList.name,
    docId: POLARIS.followList.docId,
    variables: {
      after: maxId || null,
      before: null,
      first: pageSize,
      isFollowerList: kind === 'followers',
      last: null,
      query: '',
      userID: String(userId),
    },
    csrfToken,
    fetchFn,
  });
  const parsed = parseFollowListGraphql(body, kind);
  if (!parsed) {
    throw new IgApiError('Unexpected GraphQL follow-list shape from Instagram.', {
      code: 'bad_body',
    });
  }
  return parsed;
}

async function fetchFollowListPageRest({
  userId,
  kind,
  maxId = null,
  pageSize = PAGE_SIZE,
  csrfToken = null,
  fetchFn = globalThis.fetch,
}) {
  const params = new URLSearchParams({ count: String(pageSize) });
  if (maxId) params.set('max_id', maxId);
  if (kind === 'followers') params.set('search_surface', 'follow_list_page');
  const res = await fetchFn(`${API_BASE}/friendships/${userId}/${kind}/?${params}`, {
    headers: buildHeaders(csrfToken),
    credentials: 'include',
  });
  throwForStatus(res);
  const body = await parseJson(res);
  if (body?.status !== 'ok' || !Array.isArray(body.users)) {
    throw new IgApiError('Unexpected response shape from Instagram.', { code: 'bad_body' });
  }
  return { users: body.users, nextMaxId: body.next_max_id ?? null };
}

/** Fetch one page of a follow list ('followers' or 'following'). */
export async function fetchFollowListPage({
  userId,
  kind,
  maxId = null,
  pageSize = PAGE_SIZE,
  csrfToken = null,
  fetchFn = globalThis.fetch,
  preferGraphql = true,
}) {
  if (kind !== 'followers' && kind !== 'following') {
    throw new IgApiError(`Unknown follow list kind: ${kind}`, { code: 'bad_kind' });
  }

  const restArgs = { userId, kind, maxId, pageSize, csrfToken, fetchFn };
  if (!preferGraphql) return fetchFollowListPageRest(restArgs);

  // Polaris GraphQL first (same query the web follow-list modal uses), then REST.
  try {
    return await fetchFollowListPageGraphql({
      userId,
      kind,
      maxId,
      // Cap GraphQL pages; Polaris typically serves ~20–50 users per page.
      pageSize: Math.min(pageSize, GRAPHQL_PAGE_SIZE),
      csrfToken,
      fetchFn,
    });
  } catch (err) {
    if (err instanceof IgApiError && err.code === 'rate_limit') throw err;
    if (err instanceof IgApiError && err.code === 'bad_kind') throw err;
  }
  return fetchFollowListPageRest(restArgs);
}

function parseUserInfoGraphql(body) {
  const u = body?.data?.user;
  if (!u || typeof u !== 'object') return null;
  const followerCount =
    typeof u.follower_count === 'number'
      ? u.follower_count
      : typeof u.edge_followed_by?.count === 'number'
        ? u.edge_followed_by.count
        : null;
  const followingCount =
    typeof u.following_count === 'number'
      ? u.following_count
      : typeof u.edge_follow?.count === 'number'
        ? u.edge_follow.count
        : null;
  return {
    username: u.username ?? null,
    followerCount,
    followingCount,
  };
}

async function fetchUserInfoGraphql({ userId, csrfToken = null, fetchFn = globalThis.fetch }) {
  const body = await postPolarisGraphql({
    friendlyName: POLARIS.profile.name,
    docId: POLARIS.profile.docId,
    variables: {
      enable_integrity_filters: true,
      id: String(userId),
      __relay_internal__pv__PolarisCannesGuardianExperienceEnabledrelayprovider: true,
      __relay_internal__pv__PolarisCASB976ProfileEnabledrelayprovider: false,
      __relay_internal__pv__PolarisWebSchoolsEnabledrelayprovider: false,
      __relay_internal__pv__PolarisRepostsConsumptionEnabledrelayprovider: true,
      __relay_internal__pv__PolarisShortDramaEnabledrelayprovider: false,
    },
    csrfToken,
    fetchFn,
  });
  const parsed = parseUserInfoGraphql(body);
  if (!parsed) {
    throw new IgApiError('Unexpected GraphQL profile shape from Instagram.', { code: 'bad_body' });
  }
  return parsed;
}

async function fetchUserInfoRest({ userId, csrfToken = null, fetchFn = globalThis.fetch }) {
  const res = await fetchFn(`${API_BASE}/users/${userId}/info/`, {
    headers: buildHeaders(csrfToken),
    credentials: 'include',
  });
  throwForStatus(res);
  const body = await parseJson(res);
  const u = body?.user ?? {};
  return {
    username: u.username ?? null,
    followerCount: u.follower_count ?? null,
    followingCount: u.following_count ?? null,
  };
}

/** Fetch the logged-in user's profile counts (for progress bars) and username. */
export async function fetchUserInfo({
  userId,
  csrfToken = null,
  fetchFn = globalThis.fetch,
  preferGraphql = true,
}) {
  if (preferGraphql) {
    try {
      return await fetchUserInfoGraphql({ userId, csrfToken, fetchFn });
    } catch (err) {
      if (err instanceof IgApiError && err.code === 'rate_limit') throw err;
    }
  }
  return fetchUserInfoRest({ userId, csrfToken, fetchFn });
}

function shouldFallbackFollowEndpoint(err) {
  if (err && /Blocked unexpected Instagram URL/i.test(err.message)) return true;
  if (!(err instanceof IgApiError)) return false;
  if (err.code === 'rate_limit') return false;
  // Instagram has retired some friendship paths; try the next known URL.
  return err.code === 'auth' || err.code === 'bad_body' || err.code === 'http';
}

function requireCsrf(csrfToken) {
  if (!csrfToken) {
    throw new IgApiError(
      'Missing Instagram security token. Reload your instagram.com tab and try again.',
      { code: 'auth' }
    );
  }
}

async function postFriendshipWrite({ url, body, csrfToken, wwwClaim, ajaxHash, fetchFn }) {
  const headers = buildHeaders(csrfToken, { wwwClaim, ajaxHash: ajaxHash ?? '1' });
  if (body) headers['content-type'] = 'application/x-www-form-urlencoded';
  const res = await fetchFn(url, {
    method: 'POST',
    headers,
    body: body || undefined,
    credentials: 'include',
  });
  throwForStatus(res);
  const parsed = await parseJson(res);
  if (parsed?.status !== 'ok') {
    throw new IgApiError('Instagram rejected the request.', { code: 'bad_body' });
  }
  return parsed;
}

/**
 * Follow or unfollow a single account (user-initiated, one at a time — this
 * client deliberately has no bulk mode). Returns { following: boolean }.
 *
 * Write requests must run as same-origin fetches inside the instagram.com
 * tab (see page-bridge.js). Isolated-world fetch() sends a chrome-extension
 * Origin, and Instagram answers those POSTs with an HTML login page.
 */
function friendshipWriteUrls(targetId, follow) {
  const id = String(targetId);
  if (follow) {
    return [
      `${API_BASE}/friendships/create/${id}/`,
      `${API_BASE}/web/friendships/${id}/follow/`,
      `${API_BASE}/friendships/follow/${id}/`,
      `${API_BASE}/friendships/create/`,
    ];
  }
  return [
    `${API_BASE}/friendships/destroy/${id}/`,
    `${API_BASE}/web/friendships/${id}/unfollow/`,
  ];
}

/**
 * REST fallback for follow/unfollow. Production writes go through page-bridge
 * Polaris GraphQL; this remains for unit tests and any isolated-world caller.
 */
export async function setFollowState({
  targetId,
  follow,
  csrfToken = null,
  wwwClaim = null,
  ajaxHash = null,
  fetchFn = globalThis.fetch,
}) {
  requireCsrf(csrfToken);
  const body = new URLSearchParams({
    user_id: String(targetId),
    container_module: 'profile',
    nav_chain: NAV_CHAIN,
    radio_type: 'wifi-none',
  }).toString();
  const args = { csrfToken, wwwClaim, ajaxHash, fetchFn };
  const urls = friendshipWriteUrls(targetId, follow);
  let lastErr;
  for (let i = 0; i < urls.length; i++) {
    const url = urls[i];
    const useBody = url.includes('/api/v1/friendships/') || url.includes('/api/v1/web/');
    try {
      const parsed = await postFriendshipWrite({
        url,
        body: useBody ? body : null,
        ...args,
      });
      return { following: Boolean(parsed.friendship_status?.following ?? follow) };
    } catch (err) {
      lastErr = err;
      if (!shouldFallbackFollowEndpoint(err) || i === urls.length - 1) throw err;
    }
  }
  throw lastErr;
}

/**
 * Remove a follower (they follow you; you are not following them back).
 * One click, one request — no bulk mode. Returns { removed: true }.
 * Production path uses page-bridge Polaris GraphQL first; this is the REST fallback.
 */
export async function removeFollower({
  targetId,
  csrfToken = null,
  wwwClaim = null,
  ajaxHash = null,
  fetchFn = globalThis.fetch,
}) {
  requireCsrf(csrfToken);
  const body = new URLSearchParams({
    user_id: String(targetId),
    container_module: 'profile',
    nav_chain: NAV_CHAIN,
    radio_type: 'wifi-none',
  }).toString();
  const args = { body, csrfToken, wwwClaim, ajaxHash, fetchFn };
  try {
    await postFriendshipWrite({
      url: `${API_BASE}/friendships/remove_follower/${targetId}/`,
      ...args,
    });
  } catch (err) {
    if (!shouldFallbackFollowEndpoint(err)) throw err;
    await postFriendshipWrite({
      url: `${API_BASE}/web/friendships/${targetId}/remove_follower/`,
      ...args,
    });
  }
  return { removed: true };
}

/**
 * Fetch an entire follow list, paging through max_id cursors with a random
 * human-ish delay between pages and exponential backoff on rate limits.
 * Returns deduplicated, normalized user records.
 */
export async function fetchAllFollows({
  userId,
  kind,
  csrfToken = null,
  fetchFn = globalThis.fetch,
  delayFn = sleep,
  randomFn = Math.random,
  onProgress = () => {},
  isCancelled = () => false,
  pageSize = PAGE_SIZE,
  minDelayMs = 900,
  maxDelayMs = 2200,
  maxRetries = 4,
  retryBaseMs = 5000,
  maxPages = 800,
  preferGraphql = true,
}) {
  const users = new Map();
  const seenCursors = new Set();
  let maxId = null;
  let page = 0;

  for (;;) {
    if (isCancelled()) throw new IgApiError('Scan cancelled.', { code: 'cancelled' });

    let result;
    for (let attempt = 0; ; attempt++) {
      try {
        result = await fetchFollowListPage({
          userId,
          kind,
          maxId,
          pageSize,
          csrfToken,
          fetchFn,
          preferGraphql,
        });
        break;
      } catch (err) {
        const retriable = err instanceof IgApiError && err.retriable;
        if (!retriable || attempt >= maxRetries) throw err;
        const backoffMs = retryBaseMs * 2 ** attempt;
        onProgress({ kind, fetched: users.size, page, retryingInMs: backoffMs });
        await delayFn(backoffMs);
        if (isCancelled()) throw new IgApiError('Scan cancelled.', { code: 'cancelled' });
      }
    }

    for (const raw of result.users) {
      const record = toUserRecord(raw);
      if (record.pk) users.set(record.pk, record);
    }
    page += 1;
    onProgress({ kind, fetched: users.size, page });

    if (!result.nextMaxId || page >= maxPages) break;
    // Defensive: never loop forever if Instagram repeats a cursor.
    if (seenCursors.has(result.nextMaxId)) break;
    seenCursors.add(result.nextMaxId);
    maxId = result.nextMaxId;

    await delayFn(minDelayMs + Math.floor(randomFn() * (maxDelayMs - minDelayMs)));
  }

  return [...users.values()];
}
