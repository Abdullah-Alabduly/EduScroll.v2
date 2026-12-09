import type { NavDestination } from '../components/AppShell.js';
import type { Locale } from '../shared/contracts.js';

export const MOBILE_NAV_ORDER: readonly NavDestination[] = [
  'home',
  'reels',
  'activity',
  'explore',
  'profile',
];

export interface HorizontalSwipeInput {
  current: NavDestination;
  dx: number;
  dy: number;
  durationMs: number;
  locale: Locale;
  order?: readonly NavDestination[];
}

/**
 * Pure horizontal swipe resolver for mobile bottom-bar navigation.
 *
 * Visual direction matches native carousel/pager physics in both LTR and RTL:
 * - LTR (`[home, explore, add, reels, profile]` left-to-right):
 *   - Swipe right-to-left (`dx < 0`) moves visually right -> `index + 1`
 *   - Swipe left-to-right (`dx > 0`) moves visually left  -> `index - 1`
 * - RTL (`[profile, reels, add, explore, home]` left-to-right):
 *   - Swipe right-to-left (`dx < 0`) moves visually right -> `index - 1`
 *   - Swipe left-to-right (`dx > 0`) moves visually left  -> `index + 1`
 */
export function resolveHorizontalSwipeDestination(
  input: HorizontalSwipeInput,
): NavDestination | null {
  const { current, dx, dy, durationMs, locale, order = MOBILE_NAV_ORDER } = input;

  if (!Number.isFinite(dx) || !Number.isFinite(dy) || !Number.isFinite(durationMs)) {
    return null;
  }
  if (durationMs <= 0 || durationMs > 750) {
    return null;
  }

  const absX = Math.abs(dx);
  const absY = Math.abs(dy);
  const minDistancePx = durationMs <= 260 ? 42 : 56;
  if (absX < minDistancePx) {
    return null;
  }

  // Strictly lock out vertical & diagonal scrolls (critical for vertical Reels snapping)
  if (absX <= absY * 1.45) {
    return null;
  }

  const currentIdx = order.indexOf(current);
  if (currentIdx === -1) {
    return null;
  }

  const visualStep = dx < 0 ? 1 : -1;
  const indexDelta = locale === 'ar' ? -visualStep : visualStep;
  const nextIdx = currentIdx + indexDelta;

  if (nextIdx < 0 || nextIdx >= order.length) {
    return null;
  }

  return order[nextIdx] ?? null;
}

/**
 * Guards against hijacking gestures inside modals, text inputs, sliders,
 * or horizontally scrollable strips (e.g. story circles, filter chip rails).
 */
export function shouldIgnoreSwipeTarget(
  target: EventTarget | null,
  stopAt: HTMLElement | null,
): boolean {
  if (typeof document !== 'undefined' && document.querySelector('[aria-modal="true"]')) {
    return true;
  }

  if (!target || typeof HTMLElement === 'undefined') {
    return false;
  }

  let node: HTMLElement | null =
    target instanceof HTMLElement
      ? target
      : target instanceof Node
        ? target.parentElement
        : null;

  while (node && node !== stopAt) {
    const tag = node.tagName;
    if (
      tag === 'INPUT' ||
      tag === 'TEXTAREA' ||
      tag === 'SELECT' ||
      tag === 'OPTION' ||
      node.isContentEditable ||
      node.dataset.swipeIgnore === 'true' ||
      node.getAttribute('role') === 'slider'
    ) {
      return true;
    }

    if (typeof window !== 'undefined') {
      const style = window.getComputedStyle(node);
      const overflowX = style.overflowX;
      if (
        (overflowX === 'auto' || overflowX === 'scroll') &&
        node.scrollWidth > node.clientWidth + 4
      ) {
        return true;
      }
    }

    node = node.parentElement;
  }

  return false;
}
