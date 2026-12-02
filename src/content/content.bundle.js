(() => {
  // src/lib/compare.js
  function pickUserPk(raw) {
    if (raw == null || typeof raw !== "object") return "";
    for (const value of [raw.pk_id, raw.id, raw.strong_id__]) {
      if (value == null || value === "") continue;
      if (typeof value === "object") {
        const nested = pickUserPk(value);
        if (nested) return nested;
        continue;
      }
      const asString = String(value);
      if (asString && asString !== "undefined" && asString !== "null") return asString;
    }
    let pk = raw.pk;
    if (pk && typeof pk === "object") return pickUserPk(pk);
    if (pk == null || pk === "") return "";
    return String(pk);
  }
  function toUserRecord(raw) {
    const pk = pickUserPk(raw);
    const profilePicUrl = raw?.profile_pic_url || raw?.profile_pic_url_hd || raw?.hd_profile_pic_url_info?.url || raw?.profile_pic?.url || "";
    return {
      pk: pk === null || pk === void 0 ? "" : String(pk),
      username: raw?.username ?? "",
      fullName: raw?.full_name ?? "",
      profilePicUrl: typeof profilePicUrl === "string" ? profilePicUrl : "",
      isPrivate: Boolean(raw?.is_private),
      isVerified: Boolean(raw?.is_verified)
    };
  }
  function compareFollowLists(following, followers) {
    const followerPks = new Set(followers.map((u) => u.pk));
    const followingPks = new Set(following.map((u) => u.pk));
    const byUsername = (a, b) => a.username.localeCompare(b.username);
    const unfollowers = following.filter((u) => !followerPks.has(u.pk)).sort(byUsername);
    const fans = followers.filter((u) => !followingPks.has(u.pk)).sort(byUsername);
    return { unfollowers, fans, mutualCount: following.length - unfollowers.length };
  }
  function diffScans(previous, current) {
    if (!previous) return null;
    const prevUnfollowerPks = new Set((previous.unfollowers ?? []).map((u) => u.pk));
    const currentUnfollowers = current.unfollowers ?? [];
    const currentPks = new Set(currentUnfollowers.map((u) => u.pk));
    return {
      sinceTimestamp: previous.timestamp ?? null,
      newUnfollowers: currentUnfollowers.filter((u) => !prevUnfollowerPks.has(u.pk)),
      resolvedUnfollowerCount: [...prevUnfollowerPks].filter((pk) => !currentPks.has(pk)).length,
      followerDelta: (current.followerCount ?? 0) - (previous.followerCount ?? 0),
      followingDelta: (current.followingCount ?? 0) - (previous.followingCount ?? 0),
      unfollowerDelta: currentUnfollowers.length - (previous.unfollowers?.length ?? 0),
      fanDelta: (current.fans?.length ?? 0) - (previous.fans?.length ?? 0)
    };
  }
  function formatSyncSummary(scan, diff = scan?.diff ?? null) {
    const delta = (d) => {
      if (d === null || d === void 0 || !diff) return "";
      if (d === 0) return " (\xB10)";
      return d > 0 ? ` (+${d.toLocaleString()})` : ` (\u2212${Math.abs(d).toLocaleString()})`;
    };
    const lines = [
      `Followers: ${Number(scan.followerCount ?? 0).toLocaleString()}${delta(diff?.followerDelta)} \xB7 Following: ${Number(scan.followingCount ?? 0).toLocaleString()}${delta(diff?.followingDelta)}`,
      `Don't follow back: ${(scan.unfollowers?.length ?? 0).toLocaleString()}${delta(diff?.unfollowerDelta)} \xB7 Fans: ${(scan.fans?.length ?? 0).toLocaleString()}${delta(diff?.fanDelta)}`
    ];
    if (diff) {
      const fresh = diff.newUnfollowers ?? [];
      if (fresh.length > 0) {
        const names = fresh.slice(0, 5).map((u) => `@${u.username}`).join(", ");
        const extra = fresh.length > 5 ? ` and ${fresh.length - 5} more` : "";
        lines.push(`${fresh.length} new unfollower${fresh.length === 1 ? "" : "s"}: ${names}${extra}`);
      } else {
        lines.push("No new unfollowers since the last sync. \u{1F389}");
      }
    }
    return lines;
  }

  // src/lib/ig-api.js
  var IG_APP_ID = "936619743392459";
  var IG_ASBD_ID = "359341";
  var PAGE_SIZE = 100;
  var GRAPHQL_PAGE_SIZE = 50;
  var API_BASE = "https://www.instagram.com/api/v1";
  var IG_ORIGIN = "https://www.instagram.com";
  var POLARIS = Object.freeze({
    followList: { name: "usePolarisGetFollowListQuery", docId: "40819242737691319" },
    profile: { name: "PolarisProfilePageContentQuery", docId: "28036671149327607" },
    follow: { name: "usePolarisFollowMutation", docId: "26508036048874888" },
    unfollow: { name: "usePolarisUnfollowMutation", docId: "27789106940691111" }
  });
  var IgApiError = class extends Error {
    constructor(message, { status = null, code = "ig_api", retriable = false } = {}) {
      super(message);
      this.name = "IgApiError";
      this.status = status;
      this.code = code;
      this.retriable = retriable;
    }
  };
  function getCookie(name, cookieString) {
    const source = cookieString ?? (typeof document === "undefined" ? "" : document.cookie);
    for (const part of source.split(";")) {
      const trimmed = part.trim();
      const eq = trimmed.indexOf("=");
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
  function sleep(ms) {
    return new Promise((resolve) => setTimeout(resolve, ms));
  }
  function buildHeaders(csrfToken, { wwwClaim = null, ajaxHash = null } = {}) {
    const headers = {
      "x-ig-app-id": IG_APP_ID,
      "x-asbd-id": IG_ASBD_ID,
      "x-requested-with": "XMLHttpRequest",
      accept: "application/json"
    };
    if (csrfToken) headers["x-csrftoken"] = csrfToken;
    if (wwwClaim) headers["x-ig-www-claim"] = wwwClaim;
    if (ajaxHash) headers["x-instagram-ajax"] = ajaxHash;
    return headers;
  }
  function readInlineToken(label) {
    if (typeof document === "undefined") return "";
    try {
      const re = new RegExp(
        `"${label.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}"[^\\]]{0,240}"token"\\s*:\\s*"([^"]+)"`
      );
      for (const node of document.querySelectorAll("script")) {
        const text = node.textContent;
        if (!text || !text.includes(label)) continue;
        const match = text.match(re);
        if (match) return match[1];
      }
    } catch {
    }
    return "";
  }
  function pageSessionTokens() {
    const lsd = getCookie("lsd") || readInlineToken("LSD");
    const fbDtsg = readInlineToken("DTSGInitialData") || readInlineToken("DTSGInitData");
    return { lsd: lsd || "", fbDtsg: fbDtsg || "" };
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
    fetchFn = globalThis.fetch
  }) {
    const { lsd, fbDtsg } = pageSessionTokens();
    const body = new URLSearchParams({
      fb_api_caller_class: "RelayModern",
      fb_api_req_friendly_name: friendlyName,
      variables: JSON.stringify(variables),
      server_timestamps: "true",
      doc_id: docId
    });
    if (lsd) body.set("lsd", lsd);
    if (fbDtsg) {
      body.set("fb_dtsg", fbDtsg);
      body.set("jazoest", jazoest(fbDtsg));
    }
    const headers = {
      ...buildHeaders(csrfToken),
      "content-type": "application/x-www-form-urlencoded",
      "x-fb-friendly-name": friendlyName
    };
    if (lsd) headers["x-fb-lsd"] = lsd;
    const urls = [`${IG_ORIGIN}/api/graphql`, `${IG_ORIGIN}/graphql/query`];
    let lastErr = null;
    for (const url of urls) {
      try {
        const res = await fetchFn(url, {
          method: "POST",
          headers,
          body: body.toString(),
          credentials: "include"
        });
        throwForStatus(res);
        return await parseJson(res);
      } catch (err) {
        lastErr = err;
        if (err instanceof IgApiError && err.code === "rate_limit") throw err;
      }
    }
    throw lastErr ?? new IgApiError("Polaris GraphQL request failed.", { code: "http" });
  }
  function throwForStatus(res) {
    if (res.status === 401 || res.status === 403) {
      throw new IgApiError("Instagram rejected the request \u2014 make sure you are logged in.", {
        status: res.status,
        code: "auth"
      });
    }
    if (res.status === 429) {
      throw new IgApiError("Instagram is rate-limiting requests.", {
        status: 429,
        code: "rate_limit",
        retriable: true
      });
    }
    if (!res.ok) {
      throw new IgApiError(`Instagram returned HTTP ${res.status}.`, {
        status: res.status,
        code: "http",
        retriable: res.status >= 500
      });
    }
  }
  async function parseJson(res) {
    const clone = typeof res.clone === "function" ? res.clone() : null;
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
      const looksHtml = typeof raw === "string" && /^\s*<(?:!doctype|html)/i.test(raw.trim());
      const redirectedToLogin = Boolean(res.redirected) || typeof res.url === "string" && /\/accounts\/login/i.test(res.url);
      if (looksHtml || redirectedToLogin) {
        throw new IgApiError(
          "Instagram redirected to a login or security-check page. Open your instagram.com tab, make sure you are fully logged in (and clear any verification prompt), then try again.",
          { code: "auth" }
        );
      }
      throw new IgApiError("Instagram returned a non-JSON response.", { code: "bad_body" });
    }
  }
  function parseFollowListGraphql(body, kind) {
    if (!body || typeof body !== "object") return null;
    if (Array.isArray(body.errors) && body.errors.length) return null;
    const followingConn = body?.data?.xdt_api__v1__friendships__following__connection;
    const followersConn = body?.data?.xdt_api__v1__friendships__followers__connection;
    const conn = kind === "following" ? followingConn || followersConn : followersConn || followingConn;
    if (!conn || !Array.isArray(conn.edges)) return null;
    const users = conn.edges.map((edge) => edge?.node).filter(Boolean);
    const nextMaxId = conn.page_info?.has_next_page && conn.page_info?.end_cursor ? String(conn.page_info.end_cursor) : null;
    return { users, nextMaxId };
  }
  async function fetchFollowListPageGraphql({
    userId,
    kind,
    maxId = null,
    pageSize = GRAPHQL_PAGE_SIZE,
    csrfToken = null,
    fetchFn = globalThis.fetch
  }) {
    const body = await postPolarisGraphql({
      friendlyName: POLARIS.followList.name,
      docId: POLARIS.followList.docId,
      variables: {
        after: maxId || null,
        before: null,
        first: pageSize,
        isFollowerList: kind === "followers",
        last: null,
        query: "",
        userID: String(userId)
      },
      csrfToken,
      fetchFn
    });
    const parsed = parseFollowListGraphql(body, kind);
    if (!parsed) {
      throw new IgApiError("Unexpected GraphQL follow-list shape from Instagram.", {
        code: "bad_body"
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
    fetchFn = globalThis.fetch
  }) {
    const params = new URLSearchParams({ count: String(pageSize) });
    if (maxId) params.set("max_id", maxId);
    if (kind === "followers") params.set("search_surface", "follow_list_page");
    const res = await fetchFn(`${API_BASE}/friendships/${userId}/${kind}/?${params}`, {
      headers: buildHeaders(csrfToken),
      credentials: "include"
    });
    throwForStatus(res);
    const body = await parseJson(res);
    if (body?.status !== "ok" || !Array.isArray(body.users)) {
      throw new IgApiError("Unexpected response shape from Instagram.", { code: "bad_body" });
    }
    return { users: body.users, nextMaxId: body.next_max_id ?? null };
  }
  async function fetchFollowListPage({
    userId,
    kind,
    maxId = null,
    pageSize = PAGE_SIZE,
    csrfToken = null,
    fetchFn = globalThis.fetch,
    preferGraphql = true
  }) {
    if (kind !== "followers" && kind !== "following") {
      throw new IgApiError(`Unknown follow list kind: ${kind}`, { code: "bad_kind" });
    }
    const restArgs = { userId, kind, maxId, pageSize, csrfToken, fetchFn };
    if (!preferGraphql) return fetchFollowListPageRest(restArgs);
    try {
      return await fetchFollowListPageGraphql({
        userId,
        kind,
        maxId,
        // Cap GraphQL pages; Polaris typically serves ~20–50 users per page.
        pageSize: Math.min(pageSize, GRAPHQL_PAGE_SIZE),
        csrfToken,
        fetchFn
      });
    } catch (err) {
      if (err instanceof IgApiError && err.code === "rate_limit") throw err;
      if (err instanceof IgApiError && err.code === "bad_kind") throw err;
    }
    return fetchFollowListPageRest(restArgs);
  }
  function parseUserInfoGraphql(body) {
    const u = body?.data?.user;
    if (!u || typeof u !== "object") return null;
    const followerCount = typeof u.follower_count === "number" ? u.follower_count : typeof u.edge_followed_by?.count === "number" ? u.edge_followed_by.count : null;
    const followingCount = typeof u.following_count === "number" ? u.following_count : typeof u.edge_follow?.count === "number" ? u.edge_follow.count : null;
    return {
      username: u.username ?? null,
      followerCount,
      followingCount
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
        __relay_internal__pv__PolarisShortDramaEnabledrelayprovider: false
      },
      csrfToken,
      fetchFn
    });
    const parsed = parseUserInfoGraphql(body);
    if (!parsed) {
      throw new IgApiError("Unexpected GraphQL profile shape from Instagram.", { code: "bad_body" });
    }
    return parsed;
  }
  async function fetchUserInfoRest({ userId, csrfToken = null, fetchFn = globalThis.fetch }) {
    const res = await fetchFn(`${API_BASE}/users/${userId}/info/`, {
      headers: buildHeaders(csrfToken),
      credentials: "include"
    });
    throwForStatus(res);
    const body = await parseJson(res);
    const u = body?.user ?? {};
    return {
      username: u.username ?? null,
      followerCount: u.follower_count ?? null,
      followingCount: u.following_count ?? null
    };
  }
  async function fetchUserInfo({
    userId,
    csrfToken = null,
    fetchFn = globalThis.fetch,
    preferGraphql = true
  }) {
    if (preferGraphql) {
      try {
        return await fetchUserInfoGraphql({ userId, csrfToken, fetchFn });
      } catch (err) {
        if (err instanceof IgApiError && err.code === "rate_limit") throw err;
      }
    }
    return fetchUserInfoRest({ userId, csrfToken, fetchFn });
  }
  async function fetchAllFollows({
    userId,
    kind,
    csrfToken = null,
    fetchFn = globalThis.fetch,
    delayFn = sleep,
    randomFn = Math.random,
    onProgress = () => {
    },
    isCancelled = () => false,
    pageSize = PAGE_SIZE,
    minDelayMs = 900,
    maxDelayMs = 2200,
    maxRetries = 4,
    retryBaseMs = 5e3,
    maxPages = 800,
    preferGraphql = true
  }) {
    const users = /* @__PURE__ */ new Map();
    const seenCursors = /* @__PURE__ */ new Set();
    let maxId = null;
    let page = 0;
    for (; ; ) {
      if (isCancelled()) throw new IgApiError("Scan cancelled.", { code: "cancelled" });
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
            preferGraphql
          });
          break;
        } catch (err) {
          const retriable = err instanceof IgApiError && err.retriable;
          if (!retriable || attempt >= maxRetries) throw err;
          const backoffMs = retryBaseMs * 2 ** attempt;
          onProgress({ kind, fetched: users.size, page, retryingInMs: backoffMs });
          await delayFn(backoffMs);
          if (isCancelled()) throw new IgApiError("Scan cancelled.", { code: "cancelled" });
        }
      }
      for (const raw of result.users) {
        const record = toUserRecord(raw);
        if (record.pk) users.set(record.pk, record);
      }
      page += 1;
      onProgress({ kind, fetched: users.size, page });
      if (!result.nextMaxId || page >= maxPages) break;
      if (seenCursors.has(result.nextMaxId)) break;
      seenCursors.add(result.nextMaxId);
      maxId = result.nextMaxId;
      await delayFn(minDelayMs + Math.floor(randomFn() * (maxDelayMs - minDelayMs)));
    }
    return [...users.values()];
  }

  // src/lib/bridge-security.js
  var FRIENDSHIP_ACTIONS = Object.freeze(["follow", "unfollow", "remove"]);
  function isExtensionSender(sender, extensionId) {
    return Boolean(sender && extensionId && sender.id === extensionId);
  }

  // src/content/content.js
  var CONTENT_VERSION = 6;
  if (!(window.__iuContentVersion >= CONTENT_VERSION)) {
    let setState = function(patch) {
      state = { ...state, ...patch };
      chrome.runtime.sendMessage({ type: "IU_STATE_CHANGED", state })?.catch?.(() => {
      });
    }, setProgress = function(kind, { fetched, retryingInMs = null }) {
      setState({
        phase: kind,
        retryingInMs,
        progress: { ...state.progress, [kind]: { ...state.progress[kind], fetched } }
      });
    }, postToPage = function(payload) {
      window.postMessage({ ...payload, auth: bridgeAuth }, window.location.origin);
    }, pingPageBridge = function(timeoutMs) {
      return new Promise((resolve) => {
        const id = crypto.randomUUID();
        const timer = setTimeout(() => {
          window.removeEventListener("message", onMessage);
          resolve(false);
        }, timeoutMs);
        function onMessage(event) {
          if (event.source !== window) return;
          if (event.data?.type !== "IU_PAGE_PONG_V6" || event.data?.id !== id) return;
          clearTimeout(timer);
          window.removeEventListener("message", onMessage);
          resolve(Number(event.data.version) >= 6);
        }
        window.addEventListener("message", onMessage);
        postToPage({ type: "IU_PAGE_PING_V6", id });
      });
    };
    window.__iuContentVersion = CONTENT_VERSION;
    window.__instaUnfollowersLoaded = true;
    const bridgeAuth = crypto.randomUUID();
    let pageBridgeReady = false;
    const idleState = () => ({
      status: "idle",
      // idle | scanning | done | error
      phase: null,
      // profile | following | followers | comparing
      progress: {
        following: { fetched: 0, total: null },
        followers: { fetched: 0, total: null }
      },
      retryingInMs: null,
      error: null,
      summary: null
    });
    let state = idleState();
    let cancelRequested = false;
    const HISTORY_LIMIT = 120;
    async function saveScan(scan) {
      const { scans = {}, histories = {}, unfollowed = {}, removedFans = {}, followedBack = {} } = await chrome.storage.local.get(["scans", "histories", "unfollowed", "removedFans", "followedBack"]);
      scan.diff = diffScans(scans[scan.userId] ?? null, scan);
      scans[scan.userId] = scan;
      const history = histories[scan.userId] ?? [];
      history.push({
        timestamp: scan.timestamp,
        followerCount: scan.followerCount,
        followingCount: scan.followingCount,
        unfollowerCount: scan.unfollowers.length,
        fanCount: scan.fans.length,
        newUnfollowerCount: scan.diff?.newUnfollowers.length ?? 0
      });
      histories[scan.userId] = history.slice(-HISTORY_LIMIT);
      unfollowed[scan.userId] = [];
      removedFans[scan.userId] = [];
      followedBack[scan.userId] = [];
      await chrome.storage.local.set({
        scans,
        histories,
        unfollowed,
        removedFans,
        followedBack,
        lastScanUserId: scan.userId
      });
    }
    async function setFollow(pk, follow, username) {
      if (!getCookie("ds_user_id")) {
        return { ok: false, error: "You are not logged in to Instagram in this tab." };
      }
      if (!pk && !username) {
        return { ok: false, error: "Missing account id \u2014 rescan and try again." };
      }
      try {
        const result = await pageWorldFriendship(follow ? "follow" : "unfollow", pk, username);
        if (!result?.ok) return { ok: false, error: result?.error ?? "Instagram rejected the request." };
        return { ok: true, following: result.following };
      } catch (err) {
        return { ok: false, error: err?.message ?? String(err) };
      }
    }
    async function removeFan(pk) {
      if (!getCookie("ds_user_id")) {
        return { ok: false, error: "You are not logged in to Instagram in this tab." };
      }
      if (!pk) {
        return { ok: false, error: "Missing account id \u2014 rescan and try again." };
      }
      try {
        const result = await pageWorldFriendship("remove", pk);
        if (!result?.ok) return { ok: false, error: result?.error ?? "Instagram rejected the request." };
        return { ok: true };
      } catch (err) {
        return { ok: false, error: err?.message ?? String(err) };
      }
    }
    async function installPageBridge() {
      try {
        await chrome.runtime.sendMessage({ type: "IU_INSTALL_PAGE_BRIDGE", auth: bridgeAuth });
      } catch {
      }
    }
    async function ensurePageBridge() {
      if (pageBridgeReady) return;
      await installPageBridge();
      if (await pingPageBridge(250)) {
        pageBridgeReady = true;
        return;
      }
      await installPageBridge();
      if (await pingPageBridge(1500)) {
        pageBridgeReady = true;
        return;
      }
      throw new Error("Could not reach Instagram in this tab. Reload the instagram.com tab and try again.");
    }
    async function pageWorldFriendship(action, targetId, username) {
      await ensurePageBridge();
      return new Promise((resolve, reject) => {
        const id = crypto.randomUUID();
        const timer = setTimeout(() => {
          window.removeEventListener("message", onMessage);
          reject(new Error("Instagram did not respond. Reload the instagram.com tab and try again."));
        }, 4e4);
        function onMessage(event) {
          if (event.source !== window) return;
          const data = event.data;
          if (!data || data.type !== "IU_PAGE_FRIENDSHIP_RESULT_V6" || data.id !== id) return;
          clearTimeout(timer);
          window.removeEventListener("message", onMessage);
          resolve(data);
        }
        window.addEventListener("message", onMessage);
        postToPage({
          type: "IU_PAGE_FRIENDSHIP_V6",
          id,
          action,
          targetId: String(targetId || ""),
          username: String(username || "")
        });
      });
    }
    async function runScan() {
      cancelRequested = false;
      const userId = getCookie("ds_user_id");
      if (!userId) {
        setState({ ...idleState(), status: "error", error: "You are not logged in to Instagram in this tab." });
        return;
      }
      const csrfToken = getCookie("csrftoken");
      setState({ ...idleState(), status: "scanning", phase: "profile" });
      let profile = { username: null, followerCount: null, followingCount: null };
      try {
        profile = await fetchUserInfo({ userId, csrfToken });
      } catch {
      }
      setState({
        progress: {
          following: { fetched: 0, total: profile.followingCount },
          followers: { fetched: 0, total: profile.followerCount }
        }
      });
      const isCancelled = () => cancelRequested;
      try {
        const following = await fetchAllFollows({
          userId,
          kind: "following",
          csrfToken,
          isCancelled,
          onProgress: (p) => setProgress("following", p)
        });
        const followers = await fetchAllFollows({
          userId,
          kind: "followers",
          csrfToken,
          isCancelled,
          onProgress: (p) => setProgress("followers", p)
        });
        setState({ phase: "comparing", retryingInMs: null });
        const { unfollowers, fans, mutualCount } = compareFollowLists(following, followers);
        const scan = {
          userId,
          username: profile.username,
          timestamp: Date.now(),
          followingCount: following.length,
          followerCount: followers.length,
          mutualCount,
          unfollowers,
          fans
        };
        await saveScan(scan);
        setState({
          status: "done",
          phase: null,
          summary: {
            userId,
            username: profile.username,
            timestamp: scan.timestamp,
            followingCount: following.length,
            followerCount: followers.length,
            mutualCount,
            unfollowerCount: unfollowers.length,
            fanCount: fans.length
          }
        });
        chrome.runtime.sendMessage({
          type: "IU_SCAN_COMPLETE",
          source: "manual",
          userId,
          unfollowerCount: unfollowers.length,
          newUnfollowerCount: scan.diff?.newUnfollowers.length ?? 0,
          summaryLines: formatSyncSummary(scan)
        })?.catch?.(() => {
        });
      } catch (err) {
        if (err?.code === "cancelled") {
          setState(idleState());
        } else {
          setState({ status: "error", phase: null, retryingInMs: null, error: err?.message ?? String(err) });
        }
      }
    }
    chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
      if (!isExtensionSender(sender, chrome.runtime.id)) return;
      switch (message?.type) {
        case "IU_GET_STATE_V5":
          sendResponse({
            ok: true,
            state,
            userId: getCookie("ds_user_id"),
            version: CONTENT_VERSION
          });
          return false;
        case "IU_START_SCAN_V5":
          if (state.status === "scanning") {
            sendResponse({ ok: false, error: "A scan is already running." });
          } else {
            runScan();
            sendResponse({ ok: true });
          }
          return false;
        case "IU_CANCEL_SCAN_V5":
          cancelRequested = true;
          sendResponse({ ok: true });
          return false;
        case "IU_SET_FOLLOW_V5":
          setFollow(String(message.pk ?? ""), Boolean(message.follow), String(message.username ?? "")).then(
            sendResponse
          );
          return true;
        case "IU_REMOVE_FOLLOWER_V5":
          removeFan(String(message.pk ?? "")).then(sendResponse);
          return true;
        default:
          return false;
      }
    });
    chrome.runtime.sendMessage({ type: "IU_CONTENT_READY" })?.catch?.(() => {
    });
  }
})();
