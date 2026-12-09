import test from 'node:test';
import assert from 'node:assert/strict';
import { MOBILE_NAV_ORDER, resolveHorizontalSwipeDestination } from './swipe-nav.js';

test('LTR swipe left advances to next tab on the visual right', () => {
  assert.equal(
    resolveHorizontalSwipeDestination({
      current: 'reels',
      dx: -90,
      dy: 6,
      durationMs: 220,
      locale: 'en',
    }),
    'activity',
  );
  assert.equal(
    resolveHorizontalSwipeDestination({
      current: 'explore',
      dx: -85,
      dy: -10,
      durationMs: 240,
      locale: 'en',
    }),
    'profile',
  );
});

test('LTR swipe right returns to previous tab on the visual left', () => {
  assert.equal(
    resolveHorizontalSwipeDestination({
      current: 'reels',
      dx: 95,
      dy: 8,
      durationMs: 240,
      locale: 'en',
    }),
    'home',
  );
  assert.equal(
    resolveHorizontalSwipeDestination({
      current: 'profile',
      dx: 70,
      dy: -4,
      durationMs: 300,
      locale: 'en',
    }),
    'explore',
  );
});

test('RTL mirrors horizontal direction to match RTL visual navbar order', () => {
  // In RTL: visual order left-to-right is [profile, explore, activity, reels, home].
  // Swiping finger right-to-left (dx < 0) moves visually right: reels -> home.
  assert.equal(
    resolveHorizontalSwipeDestination({
      current: 'reels',
      dx: -90,
      dy: 5,
      durationMs: 200,
      locale: 'ar',
    }),
    'home',
  );
  // Swiping finger left-to-right (dx > 0) moves visually left: reels -> activity.
  assert.equal(
    resolveHorizontalSwipeDestination({
      current: 'reels',
      dx: 90,
      dy: 5,
      durationMs: 200,
      locale: 'ar',
    }),
    'activity',
  );
  // From home (far right in RTL), swiping left-to-right pulls reels from the left.
  assert.equal(
    resolveHorizontalSwipeDestination({
      current: 'home',
      dx: 80,
      dy: 0,
      durationMs: 220,
      locale: 'ar',
    }),
    'reels',
  );
});

test('clamps cleanly at edges without wrapping around', () => {
  assert.equal(
    resolveHorizontalSwipeDestination({
      current: 'home',
      dx: 120,
      dy: 0,
      durationMs: 200,
      locale: 'en',
    }),
    null,
  );
  assert.equal(
    resolveHorizontalSwipeDestination({
      current: 'profile',
      dx: -120,
      dy: 0,
      durationMs: 200,
      locale: 'en',
    }),
    null,
  );
  assert.equal(
    resolveHorizontalSwipeDestination({
      current: 'home',
      dx: -120,
      dy: 0,
      durationMs: 200,
      locale: 'ar',
    }),
    null,
  );
  assert.equal(
    resolveHorizontalSwipeDestination({
      current: 'profile',
      dx: 120,
      dy: 0,
      durationMs: 200,
      locale: 'ar',
    }),
    null,
  );
});

test('rejects vertical and diagonal Reels scrolls so vertical snap is never interrupted', () => {
  assert.equal(
    resolveHorizontalSwipeDestination({
      current: 'reels',
      dx: 35,
      dy: -180,
      durationMs: 180,
      locale: 'en',
    }),
    null,
  );
  assert.equal(
    resolveHorizontalSwipeDestination({
      current: 'reels',
      dx: -70,
      dy: -60,
      durationMs: 210,
      locale: 'en',
    }),
    null,
  );
});

test('rejects short taps, slow drags, and non-mobile destinations', () => {
  assert.equal(
    resolveHorizontalSwipeDestination({
      current: 'reels',
      dx: -24,
      dy: 2,
      durationMs: 150,
      locale: 'en',
    }),
    null,
  );
  assert.equal(
    resolveHorizontalSwipeDestination({
      current: 'reels',
      dx: -100,
      dy: 0,
      durationMs: 900,
      locale: 'en',
    }),
    null,
  );
  assert.equal(
    resolveHorizontalSwipeDestination({
      current: 'add',
      dx: -100,
      dy: 0,
      durationMs: 200,
      locale: 'en',
    }),
    null,
  );
  assert.deepEqual(MOBILE_NAV_ORDER, ['home', 'reels', 'activity', 'explore', 'profile']);
});
