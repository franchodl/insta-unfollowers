import test from 'node:test';
import assert from 'node:assert/strict';
import {
  IG_APP_ID,
  POLARIS,
  IgApiError,
  getCookie,
  fetchFollowListPage,
  fetchUserInfo,
  fetchAllFollows,
} from '../src/lib/ig-api.js';

/* ---------- helpers ---------- */

function jsonResponse(body, { status = 200 } = {}) {
  return { ok: status >= 200 && status < 300, status, json: async () => body };
}

const rawUser = (pk, username = `user${pk}`) => ({
  pk,
  username,
  full_name: '',
  profile_pic_url: '',
  is_private: false,
  is_verified: false,
});

function pageBody(users, nextMaxId) {
  const body = { status: 'ok', users };
  if (nextMaxId !== undefined) body.next_max_id = nextMaxId;
  return body;
}

/** fetch mock that records calls and pops queued responses. */
function fetchQueue(responses) {
  const calls = [];
  const fn = async (url, options) => {
    calls.push({ url, options });
    if (responses.length === 0) throw new Error('fetchQueue exhausted');
    const next = responses.shift();
    return typeof next === 'function' ? next() : next;
  };
  fn.calls = calls;
  return fn;
}

const noDelay = () => {
  const calls = [];
  const fn = async (ms) => calls.push(ms);
  fn.calls = calls;
  return fn;
};

/* ---------- getCookie ---------- */

test('getCookie finds a cookie among others', () => {
  assert.equal(getCookie('ds_user_id', 'mid=xyz; ds_user_id=12345; csrftoken=abc'), '12345');
});

test('getCookie returns null when missing and handles empty string', () => {
  assert.equal(getCookie('nope', 'a=1; b=2'), null);
  assert.equal(getCookie('a', ''), null);
});

test('getCookie decodes percent-encoding and keeps = inside values', () => {
  assert.equal(getCookie('n', 'n=a%3Db'), 'a=b');
  assert.equal(getCookie('tok', 'tok=abc=def'), 'abc=def');
});

/* ---------- fetchFollowListPage ---------- */

test('fetchFollowListPage builds the right URL and headers', async () => {
  const fetchFn = fetchQueue([jsonResponse(pageBody([rawUser(1)], 'CURSOR'))]);
  const page = await fetchFollowListPage({
    userId: '42',
    kind: 'followers',
    csrfToken: 'CSRF',
    fetchFn,
    preferGraphql: false,
  });
  const { url, options } = fetchFn.calls[0];
  assert.ok(url.startsWith('https://www.instagram.com/api/v1/friendships/42/followers/?'));
  assert.ok(url.includes('count=100'));
  assert.ok(url.includes('search_surface=follow_list_page'));
  assert.ok(!url.includes('max_id='));
  assert.equal(options.headers['x-ig-app-id'], IG_APP_ID);
  assert.equal(options.headers['x-csrftoken'], 'CSRF');
  assert.equal(options.credentials, 'include');
  assert.equal(page.users.length, 1);
  assert.equal(page.nextMaxId, 'CURSOR');
});

test('fetchFollowListPage passes max_id and omits search_surface for following', async () => {
  const fetchFn = fetchQueue([jsonResponse(pageBody([], undefined))]);
  const page = await fetchFollowListPage({
    userId: '42',
    kind: 'following',
    maxId: 'M1',
    fetchFn,
    preferGraphql: false,
  });
  const { url } = fetchFn.calls[0];
  assert.ok(url.includes('/following/'));
  assert.ok(url.includes('max_id=M1'));
  assert.ok(!url.includes('search_surface'));
  assert.equal(page.nextMaxId, null);
});

test('fetchFollowListPage rejects unknown kinds', async () => {
  await assert.rejects(
    fetchFollowListPage({ userId: '1', kind: 'friends', fetchFn: fetchQueue([]), preferGraphql: false }),
    { code: 'bad_kind' }
  );
});

test('fetchFollowListPage maps HTTP statuses to typed errors', async () => {
  for (const [status, code, retriable] of [
    [401, 'auth', false],
    [403, 'auth', false],
    [429, 'rate_limit', true],
    [500, 'http', true],
    [404, 'http', false],
  ]) {
    const fetchFn = fetchQueue([jsonResponse({}, { status })]);
    try {
      await fetchFollowListPage({ userId: '1', kind: 'followers', fetchFn, preferGraphql: false });
      assert.fail(`expected HTTP ${status} to throw`);
    } catch (err) {
      assert.ok(err instanceof IgApiError, `HTTP ${status} should be IgApiError`);
      assert.equal(err.code, code, `HTTP ${status} code`);
      assert.equal(err.retriable, retriable, `HTTP ${status} retriable`);
    }
  }
});

test('fetchFollowListPage rejects unexpected body shapes', async () => {
  await assert.rejects(
    fetchFollowListPage({
      userId: '1',
      kind: 'followers',
      fetchFn: fetchQueue([jsonResponse({ status: 'fail' })]),
      preferGraphql: false,
    }),
    { code: 'bad_body' }
  );
  const nonJson = { ok: true, status: 200, json: async () => { throw new Error('nope'); } };
  await assert.rejects(
    fetchFollowListPage({
      userId: '1',
      kind: 'followers',
      fetchFn: fetchQueue([nonJson]),
      preferGraphql: false,
    }),
    { code: 'bad_body' }
  );
});

/* ---------- fetchUserInfo ---------- */

test('fetchUserInfo maps profile fields', async () => {
  const fetchFn = fetchQueue([
    jsonResponse({ user: { username: 'alice', follower_count: 10, following_count: 20 } }),
  ]);
  const info = await fetchUserInfo({ userId: '42', fetchFn, preferGraphql: false });
  assert.deepEqual(info, { username: 'alice', followerCount: 10, followingCount: 20 });
  assert.ok(fetchFn.calls[0].url.includes('/users/42/info/'));
});

test('fetchUserInfo throws on auth failures', async () => {
  await assert.rejects(
    fetchUserInfo({
      userId: '42',
      fetchFn: fetchQueue([jsonResponse({}, { status: 403 })]),
      preferGraphql: false,
    }),
    { code: 'auth' }
  );
});

/* ---------- fetchAllFollows ---------- */

test('fetchAllFollows paginates through cursors and delays between pages', async () => {
  const fetchFn = fetchQueue([
    jsonResponse(pageBody([rawUser(1), rawUser(2)], 'A')),
    jsonResponse(pageBody([rawUser(3)], 'B')),
    jsonResponse(pageBody([rawUser(4)], undefined)),
  ]);
  const delayFn = noDelay();
  const progress = [];
  const users = await fetchAllFollows({
    userId: '42',
    kind: 'following',
    fetchFn,
    delayFn,
    randomFn: () => 0,
    minDelayMs: 900,
    maxDelayMs: 2200,
    onProgress: (p) => progress.push(p),
    preferGraphql: false,
  });
  assert.deepEqual(users.map((u) => u.pk), ['1', '2', '3', '4']);
  assert.equal(fetchFn.calls.length, 3);
  assert.ok(fetchFn.calls[1].url.includes('max_id=A'));
  assert.ok(fetchFn.calls[2].url.includes('max_id=B'));
  // one delay between each pair of pages, none after the last
  assert.deepEqual(delayFn.calls, [900, 900]);
  assert.deepEqual(progress.map((p) => p.fetched), [2, 3, 4]);
});

test('fetchAllFollows dedupes users repeated across pages', async () => {
  const fetchFn = fetchQueue([
    jsonResponse(pageBody([rawUser(1), rawUser(2)], 'A')),
    jsonResponse(pageBody([rawUser(2), rawUser(3)], undefined)),
  ]);
  const users = await fetchAllFollows({ userId: '42', kind: 'followers', fetchFn, delayFn: noDelay(),
    preferGraphql: false,
  });
  assert.deepEqual(users.map((u) => u.pk), ['1', '2', '3']);
});

test('fetchAllFollows retries rate limits with exponential backoff', async () => {
  const fetchFn = fetchQueue([
    jsonResponse({}, { status: 429 }),
    jsonResponse({}, { status: 429 }),
    jsonResponse(pageBody([rawUser(1)], undefined)),
  ]);
  const delayFn = noDelay();
  const progress = [];
  const users = await fetchAllFollows({
    userId: '42',
    kind: 'followers',
    fetchFn,
    delayFn,
    retryBaseMs: 1000,
    onProgress: (p) => progress.push(p),
    preferGraphql: false,
  });
  assert.equal(users.length, 1);
  assert.equal(fetchFn.calls.length, 3);
  assert.deepEqual(delayFn.calls, [1000, 2000]); // 1000 * 2^0, 1000 * 2^1
  assert.ok(progress.some((p) => p.retryingInMs === 1000));
});

test('fetchAllFollows gives up after maxRetries', async () => {
  const fetchFn = fetchQueue([
    jsonResponse({}, { status: 429 }),
    jsonResponse({}, { status: 429 }),
  ]);
  await assert.rejects(
    fetchAllFollows({ userId: '42', kind: 'followers', fetchFn, delayFn: noDelay(), maxRetries: 1, retryBaseMs: 1,
    preferGraphql: false,
  }),
    { code: 'rate_limit' }
  );
  assert.equal(fetchFn.calls.length, 2); // initial + 1 retry
});

test('fetchAllFollows does not retry non-retriable errors', async () => {
  const fetchFn = fetchQueue([jsonResponse({}, { status: 401 })]);
  await assert.rejects(
    fetchAllFollows({ userId: '42', kind: 'followers', fetchFn, delayFn: noDelay(),
    preferGraphql: false,
  }),
    { code: 'auth' }
  );
  assert.equal(fetchFn.calls.length, 1);
});

test('fetchAllFollows honours cancellation before any request', async () => {
  const fetchFn = fetchQueue([]);
  await assert.rejects(
    fetchAllFollows({ userId: '42', kind: 'followers', fetchFn, delayFn: noDelay(), isCancelled: () => true,
    preferGraphql: false,
  }),
    { code: 'cancelled' }
  );
  assert.equal(fetchFn.calls.length, 0);
});

test('fetchAllFollows stops when Instagram repeats a cursor', async () => {
  const fetchFn = fetchQueue([
    jsonResponse(pageBody([rawUser(1)], 'X')),
    jsonResponse(pageBody([rawUser(2)], 'X')),
    jsonResponse(pageBody([rawUser(3)], 'X')), // must never be requested
  ]);
  const users = await fetchAllFollows({ userId: '42', kind: 'followers', fetchFn, delayFn: noDelay(),
    preferGraphql: false,
  });
  assert.equal(fetchFn.calls.length, 2);
  assert.deepEqual(users.map((u) => u.pk), ['1', '2']);
});

test('fetchAllFollows respects the maxPages safety cap', async () => {
  const fetchFn = fetchQueue([
    jsonResponse(pageBody([rawUser(1)], 'A')),
    jsonResponse(pageBody([rawUser(2)], 'B')),
    jsonResponse(pageBody([rawUser(3)], 'C')),
  ]);
  const users = await fetchAllFollows({
    userId: '42',
    kind: 'followers',
    fetchFn,
    delayFn: noDelay(),
    maxPages: 2,
    preferGraphql: false,
  });
  assert.equal(fetchFn.calls.length, 2);
  assert.equal(users.length, 2);
});

test('fetchAllFollows skips records without a pk', async () => {
  const fetchFn = fetchQueue([jsonResponse(pageBody([rawUser(1), { username: 'ghost' }], undefined))]);
  const users = await fetchAllFollows({
    userId: '42',
    kind: 'followers',
    fetchFn,
    delayFn: noDelay(),
    preferGraphql: false,
  });
  assert.deepEqual(users.map((u) => u.username), ['user1']);
});

/* ---------- Polaris GraphQL ---------- */

test('fetchFollowListPage prefers Polaris GraphQL and parses connection edges', async () => {
  const fetchFn = fetchQueue([
    jsonResponse({
      data: {
        xdt_api__v1__friendships__followers__connection: {
          edges: [{ node: rawUser(9, 'zoe') }],
          page_info: { has_next_page: true, end_cursor: 'GQL1' },
        },
      },
    }),
  ]);
  const page = await fetchFollowListPage({
    userId: '42',
    kind: 'followers',
    csrfToken: 'CSRF',
    fetchFn,
  });
  assert.equal(page.users[0].username, 'zoe');
  assert.equal(page.nextMaxId, 'GQL1');
  assert.ok(fetchFn.calls[0].url.includes('/api/graphql'));
  assert.match(fetchFn.calls[0].options.body, new RegExp(POLARIS.followList.docId));
  assert.match(fetchFn.calls[0].options.body, /usePolarisGetFollowListQuery/);
  assert.equal(fetchFn.calls[0].options.headers['x-fb-friendly-name'], POLARIS.followList.name);
});

test('fetchFollowListPage falls back to REST when GraphQL returns a bad shape', async () => {
  const fetchFn = fetchQueue([
    // First Polaris URL returns JSON without a follow-list connection.
    jsonResponse({ data: {} }),
    jsonResponse(pageBody([rawUser(3, 'mia')], undefined)),
  ]);
  const page = await fetchFollowListPage({
    userId: '42',
    kind: 'following',
    fetchFn,
  });
  assert.equal(page.users[0].username, 'mia');
  assert.ok(fetchFn.calls[0].url.includes('/api/graphql'));
  assert.ok(fetchFn.calls[1].url.includes('/api/v1/friendships/42/following/'));
});

test('fetchUserInfo prefers Polaris GraphQL profile query', async () => {
  const fetchFn = fetchQueue([
    jsonResponse({
      data: {
        user: { username: 'alice', follower_count: 11, following_count: 22 },
      },
    }),
  ]);
  const info = await fetchUserInfo({ userId: '42', csrfToken: 'CSRF', fetchFn });
  assert.deepEqual(info, { username: 'alice', followerCount: 11, followingCount: 22 });
  assert.ok(fetchFn.calls[0].url.includes('/api/graphql'));
  assert.match(fetchFn.calls[0].options.body, new RegExp(POLARIS.profile.docId));
});
