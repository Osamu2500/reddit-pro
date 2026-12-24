/**
 * @file disable-virtualization.js
 * @description MAIN-world guard that disables Reddit's native <shreddit-feed> top-element
 * virtualization while Reddit Pro's multi-column masonry layout is active.
 *
 * Why this is required:
 * Reddit's shreddit-feed virtualization controller removes scrolled-past posts from the
 * DOM into `feed.virtualization.topStack` and replaces them with 0px
 * `<div class="virtualized-placeholder">` elements. Because multi-column masonry assigns
 * explicit CSS Grid tracks and heights, removing posts in linear DOM order breaks column
 * tracking, collapses `--rg-total-height` to 0px, and leaves the feed permanently blank.
 */
(function () {
  const FEED_SELECTOR =
    'shreddit-feed, shreddit-profile-feed, profile-feed, shreddit-user-feed, shreddit-custom-feed';

  function isMultiColumnActive() {
    const body = document.body;
    if (!body) return true;
    const cols = body.getAttribute('data-reddit-grid-cols');
    return cols !== '1';
  }

  /** @param {any} feed */
  function neutralizeFeed(feed) {
    if (!feed || feed.nodeType !== 1) return false;
    if (!isMultiColumnActive()) return false;

    let patched = false;
    const noop = function () {};

    // 1. Patch the virtualization controller instance on shreddit-feed
    const virt = feed.virtualization;
    if (virt && typeof virt === 'object' && !virt.__rgDisabled) {
      // Restore any elements Reddit already moved into topStack before we caught it
      try {
        if (
          Array.isArray(virt.topStack) &&
          virt.topStack.length > 0 &&
          typeof virt.devirtualizeTopElements === 'function'
        ) {
          virt.devirtualizeTopElements(Number.MAX_SAFE_INTEGER);
        }
      } catch {
        // Ignore if controller is mid-disconnect
      }

      try {
        if (typeof virt.update === 'function') virt.update = noop;
        if (typeof virt.virtualizeTopElements === 'function') virt.virtualizeTopElements = noop;
        if (typeof virt._virtualizeTop === 'function') virt._virtualizeTop = noop;
        if (typeof virt.takeState === 'function') virt.takeState = () => null;
        if (typeof virt.hostConnected === 'function') virt.hostConnected = noop;
        virt.__rgDisabled = true;
        patched = true;
      } catch {
        // Some properties may be non-writable in strict builds
      }
    }

    // 2. Patch the throttled scroll handler on the feed element itself
    if (typeof feed.handleVirtualization === 'function' && !feed.__rgVirtPatched) {
      try {
        feed.handleVirtualization = noop;
        feed.__rgVirtPatched = true;
        patched = true;
      } catch {
        // Ignore non-writable property
      }
    }

    return patched;
  }

  function scanFeeds() {
    if (!isMultiColumnActive()) return;
    const feeds = document.querySelectorAll(FEED_SELECTOR);
    for (let i = 0; i < feeds.length; i++) {
      neutralizeFeed(feeds[i]);
    }
  }

  // Expose helper for diagnostics / tests
  /** @type {any} */ (window).__rpDisableFeedVirtualization = neutralizeFeed;

  // Immediate + staged startup scans (Lit upgrades shreddit-feed asynchronously)
  scanFeeds();
  const retryDelays = [50, 200, 600, 1500, 3000];
  for (const delay of retryDelays) {
    setTimeout(scanFeeds, delay);
  }

  // Watch for SPA feed replacements and newly mounted feeds
  if (typeof MutationObserver !== 'undefined') {
    const startObserver = () => {
      if (!document.documentElement) return;
      const mo = new MutationObserver((mutations) => {
        let sawFeed = false;
        for (let i = 0; i < mutations.length; i++) {
          const added = mutations[i].addedNodes;
          for (let j = 0; j < added.length; j++) {
            const node = /** @type {any} */ (added[j]);
            if (!node || node.nodeType !== 1) continue;
            if (node.matches?.(FEED_SELECTOR)) {
              neutralizeFeed(node);
              sawFeed = true;
            } else if (node.querySelector?.(FEED_SELECTOR)) {
              sawFeed = true;
            }
          }
        }
        if (sawFeed) {
          scanFeeds();
          setTimeout(scanFeeds, 100);
          setTimeout(scanFeeds, 400);
        }
      });
      mo.observe(document.documentElement, { childList: true, subtree: true });
    };

    if (document.documentElement) {
      startObserver();
    } else {
      document.addEventListener('DOMContentLoaded', startObserver, { once: true });
    }
  }

  // Safety check on scroll in case Reddit lazily attaches feed.virtualization after first paint
  let scrollQueued = false;
  window.addEventListener(
    'scroll',
    () => {
      if (scrollQueued) return;
      scrollQueued = true;
      requestAnimationFrame(() => {
        scrollQueued = false;
        scanFeeds();
      });
    },
    { passive: true, capture: true }
  );
})();
