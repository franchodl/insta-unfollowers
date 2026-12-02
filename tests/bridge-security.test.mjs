import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  authMatches,
  isExtensionSender,
  isFriendshipAction,
  isInstagramTabUrl,
  isTargetUserId,
} from '../src/lib/bridge-security.js';

describe('isFriendshipAction', () => {
  it('allows follow / unfollow / remove only', () => {
    assert.equal(isFriendshipAction('follow'), true);
    assert.equal(isFriendshipAction('unfollow'), true);
    assert.equal(isFriendshipAction('remove'), true);
    assert.equal(isFriendshipAction('create'), false);
    assert.equal(isFriendshipAction(''), false);
  });
});

describe('isTargetUserId', () => {
  it('requires a 1–32 digit id', () => {
    assert.equal(isTargetUserId('123'), true);
    assert.equal(isTargetUserId('0'.repeat(32)), true);
    assert.equal(isTargetUserId('0'.repeat(33)), false);
    assert.equal(isTargetUserId('abc'), false);
    assert.equal(isTargetUserId(''), false);
    assert.equal(isTargetUserId(null), false);
  });
});

describe('authMatches', () => {
  it('requires identical non-empty strings', () => {
    assert.equal(authMatches('secret', 'secret'), true);
    assert.equal(authMatches('a', 'b'), false);
    assert.equal(authMatches('', ''), false);
    assert.equal(authMatches('x', null), false);
    assert.equal(authMatches(undefined, 'x'), false);
  });
});

describe('isExtensionSender', () => {
  it('matches sender.id to the extension id', () => {
    assert.equal(isExtensionSender({ id: 'ext' }, 'ext'), true);
    assert.equal(isExtensionSender({ id: 'other' }, 'ext'), false);
    assert.equal(isExtensionSender({}, 'ext'), false);
    assert.equal(isExtensionSender(null, 'ext'), false);
  });
});

describe('isInstagramTabUrl', () => {
  it('allows only https www.instagram.com', () => {
    assert.equal(isInstagramTabUrl('https://www.instagram.com/'), true);
    assert.equal(isInstagramTabUrl('https://www.instagram.com/user/'), true);
    assert.equal(isInstagramTabUrl('http://www.instagram.com/'), false);
    assert.equal(isInstagramTabUrl('https://instagram.com/'), false);
    assert.equal(isInstagramTabUrl('https://evil.com/'), false);
    assert.equal(isInstagramTabUrl('not-a-url'), false);
  });
});

describe('legacy FETCH surface removed', () => {
  it('page-bridge source no longer defines IU_PAGE_FETCH_V2', async () => {
    const { readFile } = await import('node:fs/promises');
    const src = await readFile(new URL('../src/content/page-bridge.js', import.meta.url), 'utf8');
    assert.equal(src.includes('IU_PAGE_FETCH_V2'), false);
    assert.equal(src.includes('IU_PAGE_FRIENDSHIP_V6'), true);
    assert.match(src, /__iuBridgeAuth/);
  });
});

describe('Polaris GraphQL friendship writes', () => {
  it('page-bridge covers follow, unfollow, and remove via GraphQL', async () => {
    const { readFile } = await import('node:fs/promises');
    const src = await readFile(new URL('../src/content/page-bridge.js', import.meta.url), 'utf8');
    assert.match(src, /usePolarisUnfollowMutation/);
    assert.match(src, /usePolarisFollowMutation/);
    assert.match(src, /usePolarisRemoveFollowerMutation|usePolarisFollowListRemoveFollowerMutation/);
    assert.match(src, /27789106940691111/);
    assert.match(src, /26508036048874888/);
    assert.match(src, /x-asbd-id/);
    assert.match(src, /359341/);
    assert.match(src, /nav_chain/);
    // Retired /web/friendships routes (no /api/v1 prefix) must stay gone.
    assert.equal(src.includes('${IG_ORIGIN}/web/friendships/${id}/unfollow/'), false);
    assert.equal(src.includes('${IG_ORIGIN}/web/friendships/${id}/follow/'), false);
    assert.equal(src.includes('${IG_ORIGIN}/web/friendships/${id}/remove_follower/'), false);
  });
});
