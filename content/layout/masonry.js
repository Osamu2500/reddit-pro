/**
 * @file masonry.js
 * @description Advanced JS-Driven Masonry Grid Engine, 2D Column Controller & Responsive Layout Manager for Reddit Pro.
 *
 * Core Capabilities:
 *  - High-performance 2D Column Geometry Engine (tracks column baselines, coordinates, and shortest-column balance)
 *  - Double-buffered RAF Scheduler with strict Read/Write phase separation (eliminates layout thrashing)
 *  - Frame-level container style caching (prevents repeated getComputedStyle reflows)
 *  - Zero-CLS Pre-Layout Aspect-Ratio Resolver (prevents layout jumping on image/video load)
 *  - Break Node Coordinator: synchronizes column baselines for full-width headers, carousels, and discovery modules
 *  - Infinite Scroll Sentinel Anchor: positions pagination sentinels reliably below the lowest column
 *  - Lifecycle-managed media listeners with WeakMap cleanup preventing memory leaks
 *  - Responsive container-driven column calculation (1-8 columns) with live sidebar tracking
 *  - Controlled layout diagnostics and telemetry (column balance ratio, height distribution, geometry metrics)
 */
// @ts-nocheck
window.RedditPro = window.RedditPro || {};

window.RedditPro.Masonry = (function () {
  const ROW_HEIGHT = 1;
  const HEIGHT_EPSILON = 0.5;

  const FEED_SELECTORS = [
    'shreddit-feed',
    'shreddit-profile-feed',
    'profile-feed',
    'shreddit-user-feed',
    'shreddit-custom-feed',
    'custom-feed',
    '[data-testid="post-list"]',
    '[data-testid="profile-feed"]',
    '[data-testid="search-results"]',
    'main > div:has(> shreddit-post)',
    'main > div:has(> article)',
  ];

  const SIDEBAR_SELECTORS = [
    '#left-sidebar-container',
    '#left-sidebar',
    'reddit-sidebar-nav',
    '#flex-left-nav-container',
    'flex-left-nav-container',
    'left-nav',
    'shreddit-sidebar',
    'shreddit-sidebar-nav',
  ].join(',');

  const POST_SELECTORS = ['shreddit-post', 'shreddit-ad-post', 'article', '.Post'].join(',');

  const GRID_CONTAINERS = [
    'shreddit-feed',
    'shreddit-profile-feed',
    'profile-feed',
    'shreddit-user-feed',
    'shreddit-custom-feed',
    'custom-feed',
    '[data-testid="post-list"]',
    '[data-testid="profile-feed"]',
    '[data-testid="search-results"]',
    'main > div:has(> shreddit-post)',
    'main > div:has(> article)',
  ].join(',');

  const SENTINEL_SELECTORS = [
    '#feed-next-page-partial',
    '[slot="load-after"]',
    'faceplate-partial[src*="after="]',
    'faceplate-partial[src*="more-posts"]',
    'faceplate-partial[src*="/feeds/"]',
    'shreddit-async-loader[bundlename*="feed" i]',
    '[slot="more-posts"]',
    '[slot="load-more"]',
    'button[aria-label*="more posts" i]',
  ].join(',');

  /**
   * ═══════════════════════════════════════════════════════════════════════════
   * 1. 2D COLUMN GEOMETRY ENGINE
   * Tracks column baselines, coordinates, and shortest-column distribution.
   * ═══════════════════════════════════════════════════════════════════════════
   */
  class MasonryGeometry {
    constructor() {
      this.columns = 1;
      this.containerWidth = 0;
      this.colWidth = 0;
      this.colGap = 12;
      this.rowGap = 12;
      this.colHeights = new Float64Array(1);
      this.colTracks = new Uint32Array(1);
      this.colTracks.fill(1);
      this.initialBaselineHeight = 0;
      this.initialBaselineTrack = 1;
      this.cardPositions = new WeakMap();
      this.cardRecords = new Map(); // id -> CardRecord
      this.columnCards = [[]]; // col -> [id0, id1, ...]
      this.cardIdMap = new WeakMap(); // Element -> id
      this.nextCardId = 1;
    }

    reset(columns, containerWidth, colGap = 12, rowGap = 12, initialHeight = 0, initialTrack = 1) {
      this.columns = Math.max(1, columns);
      this.containerWidth = Math.max(0, containerWidth);
      this.colGap = Math.max(0, colGap);
      this.rowGap = Math.max(0, rowGap);
      this.initialBaselineHeight = Math.max(0, initialHeight);
      this.initialBaselineTrack = Math.max(1, initialTrack);
      this.colHeights = new Float64Array(this.columns);
      this.colHeights.fill(this.initialBaselineHeight);
      this.colTracks = new Uint32Array(this.columns);
      this.colTracks.fill(this.initialBaselineTrack);
      this.columnCards = Array.from({ length: this.columns }, () => []);
      this.cardRecords.clear();
      this.cardPositions = new WeakMap();
      const totalGaps = (this.columns - 1) * this.colGap;
      const usableWidth = Math.max(0, this.containerWidth - totalGaps);
      this.colWidth =
        this.columns === 1
          ? usableWidth
          : this.columns > 0
            ? Math.max(160, usableWidth / this.columns)
            : usableWidth;
    }

    setInitialBaseline(height, track) {
      const newHeight = Math.max(0, height);
      const newTrack = Math.max(1, track);
      const deltaHeight = newHeight - this.initialBaselineHeight;
      const deltaTrack = newTrack - this.initialBaselineTrack;
      this.initialBaselineHeight = newHeight;
      this.initialBaselineTrack = newTrack;

      if (this.cardRecords.size === 0) {
        this.colHeights.fill(this.initialBaselineHeight);
        this.colTracks.fill(this.initialBaselineTrack);
        return;
      }

      if (Math.abs(deltaHeight) > 0 || deltaTrack !== 0) {
        // Top header size changed after cards were placed: shift all cards and tracks down smoothly
        for (const record of this.cardRecords.values()) {
          record.y = Math.max(0, record.y + deltaHeight);
          record.track = Math.max(1, record.track + deltaTrack);
          this.applyPlacementStyles(record.gridItem, record);
        }
        for (let i = 0; i < this.columns; i++) {
          this.colHeights[i] = Math.max(0, this.colHeights[i] + deltaHeight);
          this.colTracks[i] = Math.max(1, this.colTracks[i] + deltaTrack);
        }
      }
    }

    getCardId(card, gridItem) {
      if (this.cardIdMap.has(card)) return this.cardIdMap.get(card);
      if (gridItem && this.cardIdMap.has(gridItem)) return this.cardIdMap.get(gridItem);

      const resolved = getPostId(card) || (gridItem ? getPostId(gridItem) : '');
      const id = resolved ? resolved : `rg-card-${this.nextCardId++}`;
      this.cardIdMap.set(card, id);
      if (gridItem) this.cardIdMap.set(gridItem, id);
      return id;
    }

    getCardRecord(card) {
      const gridItem = card.closest ? card.closest('faceplate-tracker') || card : card;
      const id = this.getCardId(card, gridItem);
      const record = this.cardRecords.get(id) || this.cardPositions.get(card) || null;
      if (record && record.card !== card && record.gridItem !== gridItem) {
        return null;
      }
      return record;
    }

    applyPlacementStyles(gridItem, pos) {
      if (!gridItem || !gridItem.style) return;
      gridItem.setAttribute('data-rg-col', String(pos.col));
      gridItem.setAttribute('data-rg-track', String(pos.track));
      gridItem.setAttribute('data-rg-span', String(pos.span));
      gridItem.setAttribute('data-rg-stable', '1');
      gridItem.removeAttribute('data-rg-loading');

      // Coordinate telemetry (preserved for diagnostics & inspection)
      gridItem.style.setProperty('--rg-x', `${pos.x}px`);
      gridItem.style.setProperty('--rg-y', `${pos.y}px`);
      gridItem.style.setProperty('--rg-col', String(pos.col));
      gridItem.style.setProperty('--rg-w', `${pos.width}px`);

      // CSS Grid is strictly responsible for physical card placement.
      // Remove any relative transform translation to prevent double-coordinate displacement.
      gridItem.style.removeProperty('transform');
      gridItem.style.setProperty('grid-row-end', `span ${pos.span}`, 'important');

      if (this.columns > 1 && pos.col >= 0) {
        gridItem.style.setProperty('grid-column-start', String(pos.col + 1), 'important');
        gridItem.style.setProperty('grid-row-start', String(pos.track), 'important');
      } else {
        gridItem.style.removeProperty('grid-column-start');
        gridItem.style.removeProperty('grid-row-start');
      }
    }

    getShortestColumn() {
      if (this.columns <= 1) {
        return { col: 0, y: this.colHeights[0] || 0, track: this.colTracks[0] || 1 };
      }
      let minIdx = 0;
      let minY = this.colHeights[0];
      for (let i = 1; i < this.columns; i++) {
        if (this.colHeights[i] < minY) {
          minY = this.colHeights[i];
          minIdx = i;
        }
      }
      return { col: minIdx, y: minY, track: this.colTracks[minIdx] || 1 };
    }

    placeCard(card, height, customSpan, state = 'PROVISIONAL') {
      if (isCardIgnoredOrHidden(card)) {
        const gridItem = card.closest ? card.closest('faceplate-tracker') || card : card;
        clearGridItem(gridItem, card);
        applyIgnoredElementStyle(card, gridItem);
        return null;
      }

      const rowGap = this.rowGap || 12;
      const span = customSpan || Math.max(1, Math.ceil((height + rowGap) / (ROW_HEIGHT + rowGap)));
      const gridItem = card.closest ? card.closest('faceplate-tracker') || card : card;
      const id = this.getCardId(card, gridItem);

      const existing = this.cardRecords.get(id) || this.cardPositions.get(card);
      if (existing) {
        if (existing.card === card || existing.gridItem === gridItem) {
          return this.updateCardHeight(card, height, customSpan, state);
        }
        // Non-canonical duplicate DOM element with same post ID: suppress safely
        suppressDuplicateCard(card);
        return existing;
      }

      const savedColStr = gridItem.getAttribute ? gridItem.getAttribute('data-rg-col') : null;
      const savedCol = savedColStr !== null ? parseInt(savedColStr, 10) : -1;
      const isStable = gridItem.hasAttribute ? gridItem.hasAttribute('data-rg-stable') : false;

      let col, y, track;
      if (isStable && savedCol >= 0 && savedCol < this.columns) {
        // Locked: already loaded posts must NEVER shift or rearrange to another column
        col = savedCol;
        y = this.colHeights[col];
        track = this.colTracks[col] || 1;
      } else {
        // New post: place into the shortest column among already loaded posts
        const shortest = this.getShortestColumn();
        col = shortest.col;
        y = shortest.y;
        track = shortest.track || this.colTracks[col] || 1;
      }

      const x = col * (this.colWidth + this.colGap);
      const pos = {
        id,
        card,
        gridItem,
        col,
        x: Math.round(x),
        y: Math.round(y),
        track: Math.max(1, Math.round(track)),
        span,
        width: Math.round(this.colWidth),
        height: Math.round(height),
        state,
        locked: true,
      };

      this.colHeights[col] = y + height + this.rowGap;
      this.colTracks[col] = track + span;
      this.cardRecords.set(id, pos);
      this.cardPositions.set(card, pos);
      if (!this.columnCards[col]) {
        this.columnCards[col] = [];
      }
      this.columnCards[col].push(id);

      this.applyPlacementStyles(gridItem, pos);
      return pos;
    }

    updateCardHeight(card, newHeight, customSpan, state = 'MEASURED') {
      const gridItem = card.closest ? card.closest('faceplate-tracker') || card : card;
      const id = this.getCardId(card, gridItem);
      const existing = this.cardRecords.get(id) || this.cardPositions.get(card);
      if (!existing) {
        return this.placeCard(card, newHeight, customSpan, state);
      }
      if (existing.card !== card && existing.gridItem !== gridItem) {
        suppressDuplicateCard(card);
        return existing;
      }

      const rowGap = this.rowGap || 12;
      const span = customSpan || Math.max(1, Math.ceil((newHeight + rowGap) / (ROW_HEIGHT + rowGap)));
      const deltaHeight = Math.round(newHeight) - existing.height;
      const deltaSpan = span - existing.span;

      existing.height = Math.round(newHeight);
      existing.span = span;
      existing.state = state;

      this.applyPlacementStyles(gridItem, existing);

      // If deltaHeight is negligible, return without shifting downstream
      if (Math.abs(deltaHeight) < 1 && deltaSpan === 0) {
        return existing;
      }

      const col = existing.col;
      const colArray = this.columnCards[col] || [];
      const cardIndex = colArray.indexOf(id);

      // Downstream shift: ONLY mutate cards below this card in the SAME column
      if (cardIndex >= 0) {
        for (let i = cardIndex + 1; i < colArray.length; i++) {
          const downstreamId = colArray[i];
          const downstream = this.cardRecords.get(downstreamId);
          if (downstream) {
            downstream.y = Math.max(0, downstream.y + deltaHeight);
            downstream.track = Math.max(1, downstream.track + deltaSpan);
            this.applyPlacementStyles(downstream.gridItem, downstream);
          }
        }
      }

      this.colHeights[col] = Math.max(0, this.colHeights[col] + deltaHeight);
      this.colTracks[col] = Math.max(1, this.colTracks[col] + deltaSpan);

      return existing;
    }

    removeCard(card) {
      const gridItem = card.closest ? card.closest('faceplate-tracker') || card : card;
      const id = this.getCardId(card, gridItem);
      const existing = this.cardRecords.get(id) || this.cardPositions.get(card);
      if (existing) {
        if (existing.card !== card && existing.gridItem !== gridItem) {
          // This card is a duplicate copy, not the canonical element.
          // Never remove the canonical element's placement!
          return;
        }
        const col = existing.col;
        const colArray = this.columnCards[col] || [];
        const cardIndex = colArray.indexOf(id);
        const deltaHeight = -(existing.height + this.rowGap);
        const deltaSpan = -existing.span;

        if (cardIndex >= 0) {
          colArray.splice(cardIndex, 1);
          for (let i = cardIndex; i < colArray.length; i++) {
            const downstreamId = colArray[i];
            const downstream = this.cardRecords.get(downstreamId);
            if (downstream) {
              downstream.y = Math.max(0, downstream.y + deltaHeight);
              downstream.track = Math.max(1, downstream.track + deltaSpan);
              this.applyPlacementStyles(downstream.gridItem, downstream);
            }
          }
        }

        this.colHeights[col] = Math.max(0, this.colHeights[col] + deltaHeight);
        this.colTracks[col] = Math.max(1, this.colTracks[col] + deltaSpan);
        this.cardRecords.delete(id);
        this.cardPositions.delete(card);
      }
    }

    /**
     * Auto-detects empty gaps and vertical voids within each column and shifts
     * downstream posts upward to fill them.
     * Crucially, all already loaded posts remain strictly locked to their assigned
     * columns (column placement is 100% immutable and fixed).
     */
    compactAndFillGaps() {
      if (this.columns <= 1) return;
      const rowGap = this.rowGap || 12;

      for (let col = 0; col < this.columns; col++) {
        const colArray = this.columnCards[col] || [];
        let expectedTrack = this.initialBaselineTrack;
        let expectedY = this.initialBaselineHeight;
        let compactedIndex = 0;

        while (compactedIndex < colArray.length) {
          const id = colArray[compactedIndex];
          const record = this.cardRecords.get(id);

          // Live border-box read once per card: catches both CSS/adblocker-hidden cards (height === 0)
          // and media/Shadow DOM growth without calling expensive getComputedStyle on visible cards.
          const liveRect =
            record && record.card && record.card.isConnected && record.card.getBoundingClientRect
              ? record.card.getBoundingClientRect()
              : null;
          const liveHeight = liveRect && liveRect.height > 0 ? Math.round(liveRect.height) : 0;

          const isComputedHidden =
            record &&
            record.card &&
            record.card.isConnected &&
            liveHeight === 0 &&
            typeof getComputedStyle === 'function' &&
            (getComputedStyle(record.card).display === 'none' ||
              (record.gridItem &&
                record.gridItem !== record.card &&
                getComputedStyle(record.gridItem).display === 'none'));

          if (
            !record ||
            !record.card ||
            !record.card.isConnected ||
            isCardIgnoredOrHidden(record.card) ||
            isComputedHidden
          ) {
            colArray.splice(compactedIndex, 1);
            if (record) {
              this.cardRecords.delete(id);
              this.cardPositions.delete(record.card);
              clearGridItem(record.gridItem, record.card);
              if (record.gridItem?.style) {
                record.gridItem.style.setProperty('display', 'none', 'important');
              }
            }
            continue;
          }

          // Self-healing height check: prevent overlap when media/Shadow DOM expands a card
          // without triggering a matching ResizeObserver update.
          let needsApply = false;

          if (
            liveHeight > 0 &&
            (liveHeight > record.height + 3 || (liveHeight >= 100 && record.height - liveHeight >= 4))
          ) {
            record.height = liveHeight;
            needsApply = true;
          }

          const expectedSpan = Math.max(
            1,
            Math.ceil((record.height + rowGap) / (ROW_HEIGHT + rowGap))
          );
          if (record.span !== expectedSpan) {
            record.span = expectedSpan;
            needsApply = true;
          }

          // Gap/overlap detection: ensure card starts EXACTLY at the baseline below the previous card
          const trackDiff = record.track - expectedTrack;
          const yDiff = record.y - expectedY;

          if (trackDiff !== 0 || Math.abs(yDiff) > 1) {
            record.track = expectedTrack;
            record.y = expectedY;
            needsApply = true;
          }

          if (needsApply) {
            this.applyPlacementStyles(record.gridItem, record);
          }

          // Advance baseline for the next card in this column
          expectedTrack += record.span;
          expectedY += record.height + rowGap;
          compactedIndex++;
        }

        // Update column track and height to reflect the compacted baseline
        this.colTracks[col] = Math.max(this.initialBaselineTrack, expectedTrack);
        this.colHeights[col] = Math.max(this.initialBaselineHeight, expectedY);
      }
    }

    placeBreakNode(height, customSpan) {
      const rowGap = this.rowGap || 12;
      const span = customSpan || Math.max(1, Math.ceil((height + rowGap) / (ROW_HEIGHT + rowGap)));
      const maxY = this.getMaxHeight();
      const maxTrack = this.getMaxTrack();
      const pos = {
        col: -1,
        x: 0,
        y: Math.round(maxY),
        track: Math.max(1, Math.round(maxTrack)),
        span,
        width: '100%',
        height: Math.round(height),
      };
      const nextBaseline = maxY + height + this.rowGap;
      this.colHeights.fill(nextBaseline);
      this.colTracks.fill(maxTrack + span);
      return pos;
    }

    getMaxHeight() {
      let max = 0;
      for (let i = 0; i < this.colHeights.length; i++) {
        if (this.colHeights[i] > max) max = this.colHeights[i];
      }
      return max;
    }

    getMinHeight() {
      if (this.colHeights.length === 0) return 0;
      let min = this.colHeights[0];
      for (let i = 1; i < this.colHeights.length; i++) {
        if (this.colHeights[i] < min) min = this.colHeights[i];
      }
      return min;
    }

    getMaxTrack() {
      let max = 1;
      for (let i = 0; i < this.colTracks.length; i++) {
        if (this.colTracks[i] > max) max = this.colTracks[i];
      }
      return max;
    }

    getMinTrack() {
      if (this.colTracks.length === 0) return 1;
      let min = this.colTracks[0];
      for (let i = 1; i < this.colTracks.length; i++) {
        if (this.colTracks[i] < min) min = this.colTracks[i];
      }
      return min;
    }

    getColumnBalanceRatio() {
      const max = this.getMaxHeight();
      if (max <= 0) return 1;
      const min = this.getMinHeight();
      return Math.round((min / max) * 100) / 100;
    }
  }

  const geometry = new MasonryGeometry();

  /**
   * ═══════════════════════════════════════════════════════════════════════════
   * 2. STATE & CACHES
   * ═══════════════════════════════════════════════════════════════════════════
   */
  let resizePending = false;
  const resizeQueue = new Map(); // Card -> measured height
  const heightCache = new WeakMap();
  const mediaListeners = new WeakMap(); // Card -> array of cleanup functions
  const postIdCache = new WeakMap(); // Element -> postId memoization (P3)
  const knownPosts = new Set(); // Incremental post tracking: Set<Element> of known posts (P3)

  let viewportSweepTimer = 0;
  let resizeTransitionTimer = 0;
  let feedObserver = null;
  let activeObservedFeed = null;
  let lastFeedWidth = 0;
  let effectiveColumns = 0;
  let sidebarObserver = null;
  let activeObservedSidebar = null;

  // IntersectionObserver for viewport-aware ResizeObserver gating and offscreen culling (P4)
  let viewportObserver = null;
  const OFFSCREEN_THRESHOLD = 2; // Viewports away before culling media

  // FinalizationRegistry for media listener cleanup fallback (P6)
  let finalizationRegistry = null;
  if (typeof FinalizationRegistry === 'function') {
    finalizationRegistry = new FinalizationRegistry((card) => {
      const cleanups = mediaListeners.get(card);
      if (cleanups) {
        cleanups.forEach((fn) => fn());
        mediaListeners.delete(card);
      }
    });
  }

  /**
   * Resolves a canonical post ID from an element or its attributes.
   * Handles t3_ IDs, permalinks, and data attributes.
   * Memoized with WeakMap to eliminate redundant DOM queries in hot paths (P3).
   * @param {Element | null} card
   * @returns {string}
   */
  function getPostId(card) {
    if (!card || card.nodeType !== 1) return '';

    // Check cache first
    if (postIdCache.has(card)) {
      return postIdCache.get(card);
    }

    let result = '';
    if (card.tagName.toLowerCase() === 'article') {
      const innerPost = card.querySelector?.(
        'shreddit-post, shreddit-ad-post, [ad-id], [data-ad-id]'
      );
      if (innerPost) {
        result = getPostId(innerPost);
        postIdCache.set(card, result);
        return result;
      }
    }

    const rawId =
      card.id ||
      card.getAttribute?.('id') ||
      card.getAttribute?.('data-fullname') ||
      card.getAttribute?.('data-post-id') ||
      card.getAttribute?.('permalink') ||
      '';

    if (rawId) {
      const idStr = String(rawId).trim();
      const t3Match = idStr.match(/(t3_[a-z0-9_]+)/i);
      if (t3Match) {
        result = t3Match[1];
        postIdCache.set(card, result);
        return result;
      }
      const permalinkMatch = idStr.match(/\/comments\/([a-z0-9_]+)/i);
      if (permalinkMatch) {
        result = `t3_${permalinkMatch[1]}`;
        postIdCache.set(card, result);
        return result;
      }
      result = idStr;
      postIdCache.set(card, result);
      return result;
    }

    const link = card.querySelector?.('a[href*="/comments/"]');
    if (link) {
      const href = link.getAttribute('href') || '';
      const match = href.match(/\/comments\/([a-z0-9_]+)/i);
      if (match) {
        result = `t3_${match[1]}`;
        postIdCache.set(card, result);
        return result;
      }
    }

    const tracker = card.closest?.('faceplate-tracker');
    if (tracker && tracker !== card) {
      const trackerId = tracker.id || tracker.getAttribute?.('id') || '';
      const t3Match = trackerId.match(/(t3_[a-z0-9_]+)/i);
      if (t3Match) {
        result = t3Match[1];
        postIdCache.set(card, result);
        return result;
      }
    }

    postIdCache.set(card, '');
    return '';
  }

  /**
   * Safely suppresses a duplicate post element without removing it from the DOM.
   * Preserves event listeners, Lit custom element internals, and analytics.
   * @param {Element} card
   */
  function suppressDuplicateCard(card) {
    if (!card || card.nodeType !== 1) return;
    const gridItem = card.closest?.('faceplate-tracker') || card;
    const article = card.closest?.('article');

    card.setAttribute('data-rg-duplicate', 'true');
    gridItem.setAttribute('data-rg-duplicate', 'true');
    if (article) article.setAttribute('data-rg-duplicate', 'true');

    // Remove from CSS Grid flow completely
    card.style.setProperty('display', 'none', 'important');
    if (gridItem !== card) {
      gridItem.style.setProperty('display', 'none', 'important');
    }
    if (article) {
      article.style.setProperty('display', 'none', 'important');
    }

    // Clean up placement attributes and inline positioning styles
    gridItem.removeAttribute('data-rg-stable');
    gridItem.removeAttribute('data-rg-loading');
    gridItem.removeAttribute('data-rg-span');
    gridItem.removeAttribute('data-rg-col');
    gridItem.removeAttribute('data-rg-track');
    gridItem.style.removeProperty('grid-column-start');
    gridItem.style.removeProperty('grid-row-start');
    gridItem.style.removeProperty('grid-row-end');
    gridItem.style.removeProperty('transform');
    gridItem.style.removeProperty('--rg-x');
    gridItem.style.removeProperty('--rg-y');
    gridItem.style.removeProperty('--rg-w');
    gridItem.style.removeProperty('--rg-col');

    if (typeof observer !== 'undefined' && observer) {
      observer.unobserve(card);
      if (gridItem !== card) observer.unobserve(gridItem);
    }
    heightCache.delete(card);
    heightCache.delete(gridItem);
    resizeQueue.delete(card);
    resizeQueue.delete(gridItem);
  }

  /**
   * Checks if an element is a duplicate of an already registered post.
   * @param {Element} el
   * @param {string} [id]
   * @returns {boolean}
   */
  function isDuplicatePost(el, id) {
    if (!el || el.nodeType !== 1) return false;
    if (el.hasAttribute('data-rg-duplicate') || el.closest?.('[data-rg-duplicate="true"]')) {
      return true;
    }
    const postId = id || getPostId(el);
    if (!postId) return false;
    const existing = geometry.cardRecords.get(postId);
    if (!existing) return false;
    const gridItem = el.closest('faceplate-tracker') || el;
    return existing.card !== el && existing.gridItem !== gridItem;
  }

  /**
   * Checks if a card should be completely excluded from masonry placement
   * (promoted ads when hidden, filtered posts, duplicates, or wrapper articles).
   * @param {Element | null} card
   * @param {any} [s]
   * @returns {boolean}
   */
  function isCardIgnoredOrHidden(card, s) {
    if (!card || card.nodeType !== 1 || typeof card.getAttribute !== 'function') {
      return false;
    }
    if (card.hasAttribute('data-rg-duplicate') || card.closest?.('[data-rg-duplicate="true"]')) {
      return true;
    }

    const settings = s || (window.RedditPro.Settings ? window.RedditPro.Settings.get() : {});
    const hidePromoted = settings.hidePromoted !== false;

    if (card.tagName.toLowerCase() === 'article') {
      const isDuplicateArticle =
        card.hasAttribute('data-rg-duplicate') ||
        card.querySelector?.('[data-rg-duplicate="true"]');
      if (isDuplicateArticle) {
        card.style.setProperty('display', 'none', 'important');
        return true;
      }

      const innerPost = card.querySelector?.(
        'shreddit-post, shreddit-ad-post, [ad-id], [data-ad-id], [data-promoted="true"], .Post'
      );
      if (innerPost) {
        if (
          isDuplicatePost(innerPost) ||
          innerPost.hasAttribute('data-rg-duplicate') ||
          (hidePromoted && isCardIgnoredOrHidden(innerPost, settings))
        ) {
          card.style.setProperty('display', 'none', 'important');
          return true;
        }
        card.style.setProperty('display', 'contents', 'important');
        return true;
      }
      if (!card.querySelector?.('.Post, [data-testid="post-container"]')) {
        return true;
      }
    }

    const gridItem = card.closest?.('faceplate-tracker') || card;
    if (
      card.classList?.contains('rg-filtered-out') ||
      gridItem.classList?.contains('rg-filtered-out')
    ) {
      return true;
    }

    if (hidePromoted) {
      const tag = card.tagName.toLowerCase();
      if (
        tag === 'shreddit-ad-post' ||
        card.hasAttribute('ad-id') ||
        card.hasAttribute('data-ad-id') ||
        card.hasAttribute('is-promoted') ||
        card.getAttribute('data-promoted') === 'true' ||
        card.getAttribute('data-is-promoted') === 'true' ||
        card.getAttribute('data-reddit-grid-is-ad') === 'true' ||
        gridItem.getAttribute?.('data-reddit-grid-is-ad') === 'true' ||
        gridItem.hasAttribute?.('ad-id') ||
        gridItem.hasAttribute?.('data-ad-id') ||
        gridItem.hasAttribute?.('is-promoted') ||
        gridItem.getAttribute?.('data-promoted') === 'true' ||
        card.classList?.contains('promoted-tag') ||
        (tag !== 'shreddit-post' &&
          card.querySelector?.(
            'shreddit-ad-post, [ad-id], [data-ad-id], .promoted-tag, [slot="sponsored"], shreddit-dynamic-ad-link'
          ) !== null)
      ) {
        const article = card.closest?.('article') || (tag === 'article' ? card : null);
        if (article) article.style.setProperty('display', 'none', 'important');
        return true;
      }
    }

    if (
      card.hidden ||
      gridItem.hidden ||
      card.style.display === 'none' ||
      gridItem.style.display === 'none'
    ) {
      return true;
    }

    return false;
  }

  /**
   * Safely hides an ignored or suppressed element, or sets display: contents if it's
   * a legitimate article wrapper around a non-duplicate, non-ad post.
   * @param {Element} el
   * @param {Element} [gridItem]
   */
  function applyIgnoredElementStyle(el, gridItem) {
    if (!el || !el.style) return;
    const item = gridItem && gridItem.style ? gridItem : el;
    const isDuplicate =
      el.hasAttribute?.('data-rg-duplicate') ||
      el.querySelector?.('[data-rg-duplicate="true"]') ||
      item.hasAttribute?.('data-rg-duplicate');

    if (
      el.tagName?.toLowerCase() === 'article' &&
      el.querySelector?.('shreddit-post') &&
      !isDuplicate
    ) {
      el.style.setProperty('display', 'contents', 'important');
    } else {
      if (item.style) item.style.setProperty('display', 'none', 'important');
      if (el.style) el.style.setProperty('display', 'none', 'important');
    }
  }

  /**
   * Deduplicates candidate posts in the feed so that exactly one canonical
   * element per post ID participates in masonry grid placement.
   * Non-canonical duplicates are marked with data-rg-duplicate="true" and display: none.
   * Registers new posts incrementally to knownPosts Set for O(1) lookup (P3).
   * @param {Element[]} candidates
   * @returns {Element[]} Array of canonical cards
   */
  function filterCanonicalPosts(candidates) {
    if (!candidates || candidates.length === 0) return [];
    const canonicalMap = new Map();
    const duplicates = [];

    for (const card of candidates) {
      if (!card || card.nodeType !== 1) continue;
      if (isCardIgnoredOrHidden(card)) {
        const gridItem = card.closest?.('faceplate-tracker') || card;
        if (geometry.getCardRecord(card)) {
          geometry.removeCard(card);
        }
        clearGridItem(gridItem, card);
        applyIgnoredElementStyle(card, gridItem);
        continue;
      }

      const id = getPostId(card);
      if (!id) {
        canonicalMap.set(card, card);
        knownPosts.add(card); // Register for incremental tracking
        continue;
      }

      if (!canonicalMap.has(id)) {
        const existingRecord = geometry.cardRecords.get(id);
        if (existingRecord) {
          const gridItem = card.closest('faceplate-tracker') || card;
          if (existingRecord.card !== card && existingRecord.gridItem !== gridItem) {
            duplicates.push(card);
            continue;
          }
        }
        canonicalMap.set(id, card);
        knownPosts.add(card); // Register for incremental tracking
      } else {
        const existing = canonicalMap.get(id);
        const existingRecord = geometry.cardRecords.get(id);

        let canonical = existing;
        let duplicate = card;

        if (existingRecord) {
          const gridItem = card.closest('faceplate-tracker') || card;
          if (existingRecord.card === card || existingRecord.gridItem === gridItem) {
            canonical = card;
            duplicate = existing;
          } else {
            canonical = existing;
            duplicate = card;
          }
        } else {
          // Neither is placed yet. Prefer direct child of feed/batch over article-nested post
          const currentInArticle = card.closest('article') !== null;
          const existingInArticle = existing.closest('article') !== null;
          if (existingInArticle && !currentInArticle) {
            canonical = card;
            duplicate = existing;
          }
        }

        canonicalMap.set(id, canonical);
        duplicates.push(duplicate);
      }
    }

    for (const dup of duplicates) {
      suppressDuplicateCard(dup);
    }

    return Array.from(canonicalMap.values());
  }

  /**
   * Calculates the number of responsive columns that fit within the container.
   * Supports 1 to 8 columns based on actual available container width,
   * minimum card width, column gap, and maximum column constraint.
   *
   * @param {number} containerWidth
   * @param {any} [settings]
   * @returns {number}
   */
  function calculateColumns(containerWidth, settings) {
    const s = settings || (window.RedditPro.Settings ? window.RedditPro.Settings.get() : {});
    if (s.columns === '1') return 1;

    const minCardWidth =
      typeof s.minCardWidth === 'number' && s.minCardWidth >= 160 ? s.minCardWidth : 280;
    const maxColumns = s.autoFit
      ? s.maxColumns || 10
      : Math.min(s.maxColumns || 10, parseInt(s.columns, 10) || 3);
    const columnGap = typeof s.columnGap === 'number' && s.columnGap >= 0 ? s.columnGap : 12;

    if (!containerWidth || containerWidth <= 0) {
      return Math.max(1, Math.min(maxColumns, parseInt(s.columns, 10) || 3));
    }

    const fitted = Math.floor((containerWidth + columnGap) / (minCardWidth + columnGap));
    return Math.max(1, Math.min(maxColumns, fitted));
  }

  function getActiveFeedContainer() {
    for (const selector of FEED_SELECTORS) {
      const el = document.querySelector(selector);
      if (el && el.isConnected) return el;
    }
    return document.querySelector('main');
  }

  function updateColumnsForContainer(containerWidth) {
    const settings = window.RedditPro.Settings ? window.RedditPro.Settings.get() : {};
    const cols = calculateColumns(containerWidth, settings);
    const previousCols = effectiveColumns;
    effectiveColumns = cols;

    const colGap = typeof settings.columnGap === 'number' && settings.columnGap >= 0 ? settings.columnGap : 12;
    const rowGap = typeof settings.rowGap === 'number' && settings.rowGap >= 0 ? settings.rowGap : 12;

    if (previousCols !== 0 && previousCols !== cols) {
      const feedForResize = activeObservedFeed || getActiveFeedContainer();
      if (feedForResize && feedForResize.setAttribute) {
        feedForResize.setAttribute('data-rg-resizing', '1');
        clearTimeout(resizeTransitionTimer);
        resizeTransitionTimer = window.setTimeout(() => {
          feedForResize.removeAttribute?.('data-rg-resizing');
        }, 300);
      }
      geometry.reset(cols, containerWidth, colGap, rowGap);
      sweepAll();
    } else if (previousCols === 0) {
      geometry.reset(cols, containerWidth, colGap, rowGap);
    } else {
      // Width changed slightly but column count is identical; update dimensions without wiping card positions or column heights!
      geometry.containerWidth = Math.max(0, containerWidth);
      geometry.colGap = Math.max(0, colGap);
      geometry.rowGap = Math.max(0, rowGap);
      const totalGaps = (geometry.columns - 1) * geometry.colGap;
      const usableWidth = Math.max(0, geometry.containerWidth - totalGaps);
      geometry.colWidth =
        geometry.columns === 1
          ? usableWidth
          : geometry.columns > 0
            ? Math.max(160, usableWidth / geometry.columns)
            : usableWidth;
    }

    const body = document.body;
    if (body) {
      body.style.setProperty('--reddit-cols', String(cols));
      body.setAttribute('data-reddit-grid-cols', String(cols));
    }
    const container = activeObservedFeed || getActiveFeedContainer();
    if (container) {
      container.style.setProperty('--reddit-cols', String(cols));
      container.style.setProperty('--rg-cols', String(cols));
      container.style.setProperty('--rg-col-width', `${Math.round(geometry.colWidth)}px`);
    }

    if (window.RedditPro.Diagnostics) {
      window.RedditPro.Diagnostics.checkLayout(container || body);
    }

    return cols;
  }

  function observeSidebarContainer() {
    const settings = window.RedditPro.Settings ? window.RedditPro.Settings.get() : {};
    if (settings.hideSidebar) {
      if (document.body) {
        document.body.style.setProperty('--reddit-sidebar-width', '0px');
      }
      return;
    }

    const sidebar = document.querySelector(SIDEBAR_SELECTORS);
    if (!sidebar) {
      if (document.body) {
        document.body.style.setProperty('--reddit-sidebar-width', '0px');
      }
      return;
    }

    if (sidebar !== activeObservedSidebar) {
      if (sidebarObserver && activeObservedSidebar) {
        sidebarObserver.unobserve(activeObservedSidebar);
      }
      activeObservedSidebar = sidebar;

      if (!sidebarObserver) {
        sidebarObserver = new ResizeObserver((entries) => {
          for (const entry of entries) {
            const currentSettings = window.RedditPro.Settings
              ? window.RedditPro.Settings.get()
              : {};
            if (currentSettings.hideSidebar) {
              document.body?.style.setProperty('--reddit-sidebar-width', '0px');
              continue;
            }
            const width =
              entry.borderBoxSize?.[0]?.inlineSize ??
              entry.target.getBoundingClientRect().width;
            if (document.body) {
              document.body.style.setProperty(
                '--reddit-sidebar-width',
                width > 0 ? `${Math.round(width)}px` : '0px'
              );
            }
          }
        });
      }
      sidebarObserver.observe(sidebar);
    }

    // Clear any stale inline 0px before measuring so the sidebar's true rendered width is read
    if (document.body?.style.getPropertyValue('--reddit-sidebar-width') === '0px') {
      document.body.style.removeProperty('--reddit-sidebar-width');
    }
    const rect = sidebar.getBoundingClientRect();
    if (document.body) {
      document.body.style.setProperty(
        '--reddit-sidebar-width',
        rect.width > 0 && !settings.hideSidebar ? `${Math.round(rect.width)}px` : '0px'
      );
    }
  }

  function observeFeedContainer() {
    observeSidebarContainer();
    const container = getActiveFeedContainer();
    if (!container) return;

    if (container !== activeObservedFeed) {
      if (activeObservedFeed?.style) {
        activeObservedFeed.style.removeProperty('min-height');
      }
      if (container.style) {
        container.style.removeProperty('min-height');
      }
      if (feedObserver && activeObservedFeed) {
        feedObserver.unobserve(activeObservedFeed);
      }
      activeObservedFeed = container;

      if (!feedObserver) {
        feedObserver = new ResizeObserver((entries) => {
          for (const entry of entries) {
            const width = entry.contentRect
              ? entry.contentRect.width
              : entry.target.getBoundingClientRect().width;
            if (width <= 0) continue;
            if (Math.abs(width - lastFeedWidth) < 2) continue;
            lastFeedWidth = width;
            updateColumnsForContainer(width);
          }
        });
      }
      feedObserver.observe(container);
    }

    // Initialize viewport observer for offscreen media culling (P4)
    if (!viewportObserver && typeof IntersectionObserver === 'function') {
      viewportObserver = new IntersectionObserver((entries) => {
        for (const entry of entries) {
          const gridItem = entry.target;
          const card = gridItem.querySelector?.(POST_SELECTORS) || gridItem;
          if (!card) continue;

          if (entry.isIntersecting) {
            // Card is near viewport: reattach media if previously culled
            restoreMedia(card);
          } else {
            // Card is offscreen: cull media to save memory/CPU
            cullMedia(card);
          }
        }
      }, {
        root: null, // viewport
        rootMargin: `${OFFSCREEN_THRESHOLD * 100}% 0px`, // N viewports buffer
        threshold: 0
      });
    }

    // Observe all existing cards in the feed
    const cards = container.querySelectorAll(POST_SELECTORS);
    cards.forEach((card) => {
      const gridItem = card.closest('faceplate-tracker') || card;
      if (viewportObserver) viewportObserver.observe(gridItem);
    });

    const rect = container.getBoundingClientRect();
    if (rect.width > 0) {
      lastFeedWidth = rect.width;
      updateColumnsForContainer(rect.width);
    }
    neutralizeEmptyBreakNodes(container);
  }

  /**
   * Identifies the immediate feed grid container for a card element.
   * Prevents treating outer page layout wrappers (e.g. shreddit-app > .grid) as card grids.
   * @param {Element} element
   * @returns {Element | null}
   */
  function getGridContainer(element) {
    if (!element) return null;
    const feed = element.closest(
      'shreddit-feed, shreddit-profile-feed, profile-feed, shreddit-user-feed, shreddit-custom-feed, custom-feed, [data-testid="post-list"], [data-testid="profile-feed"], [data-testid="search-results"]'
    );
    if (feed && getComputedStyle(feed).display.includes('grid')) return feed;

    let ancestor = element.parentElement;
    while (ancestor && ancestor !== document.body && ancestor.tagName !== 'SHREDDIT-APP') {
      if (
        ancestor.id !== 'left-sidebar-container' &&
        !ancestor.classList.contains('grid-container')
      ) {
        const display = getComputedStyle(ancestor).display;
        if (display.includes('grid')) return ancestor;
      }
      ancestor = ancestor.parentElement;
    }
    return null;
  }

  function getGridRowGap(element) {
    if (geometry.rowGap > 0) return geometry.rowGap;
    const grid = getGridContainer(element);
    return grid ? parseFloat(getComputedStyle(grid).rowGap) || 0 : 0;
  }

  function hasMultipleGridColumns(element) {
    if (geometry.columns > 1) return true;
    const grid = getGridContainer(element);
    if (!grid) return true;
    const columns = (getComputedStyle(grid).gridTemplateColumns || '').trim();
    return columns ? columns.split(/\s+/).length > 1 : false;
  }

  function clearGridItem(gridItem, card) {
    if (!gridItem) return;
    if (gridItem.style) {
      gridItem.style.removeProperty('grid-row-end');
      gridItem.style.removeProperty('grid-column-start');
      gridItem.style.removeProperty('grid-row-start');
      gridItem.style.removeProperty('transform');
      gridItem.style.removeProperty('--rg-x');
      gridItem.style.removeProperty('--rg-y');
      gridItem.style.removeProperty('--rg-w');
      gridItem.style.removeProperty('--rg-col');
    }
    if (gridItem.removeAttribute) {
      gridItem.removeAttribute('data-rg-span');
      gridItem.removeAttribute('data-rg-col');
      gridItem.removeAttribute('data-rg-track');
      gridItem.removeAttribute('data-rg-stable');
      gridItem.removeAttribute('data-rg-loading');
    }
    if (card) {
      heightCache.delete(card);
      knownPosts.delete(card);
      geometry.removeCard(card);

      // Clean up media listeners
      const cleanups = mediaListeners.get(card);
      if (cleanups) {
        cleanups.forEach((fn) => fn());
        mediaListeners.delete(card);
      }
    }
  }

  /**
   * ═══════════════════════════════════════════════════════════════════════════
   * 3. RESIZEOBSERVER & DOUBLE-BUFFERED RAF FLUSH
   * Caches container styles once per frame to eliminate layout thrashing.
   * ═══════════════════════════════════════════════════════════════════════════
   */
  const HEADER_SELECTORS =
    'shreddit-feed-header, shreddit-profile-header, profile-header, shreddit-subreddit-header, shreddit-subreddit-banner, faceplate-tab-group, [role="tablist"], header, nav';

  function isSentinelNode(el) {
    if (!el || el.nodeType !== 1) return false;
    return Boolean(
      el.hasAttribute?.('data-rg-sentinel') ||
        el.hasAttribute?.('data-rg-spent-sentinel') ||
        el.matches?.(SENTINEL_SELECTORS)
    );
  }

  function isHeaderOrBreakNode(el) {
    if (!el || el.nodeType !== 1) return false;
    if (el.hasAttribute?.('data-rg-top-header') || el.hasAttribute?.('data-rg-break')) {
      return true;
    }
    if (el.matches?.(POST_SELECTORS) || el.closest?.('shreddit-post, article, .Post')) {
      return false;
    }
    return Boolean(el.matches?.(HEADER_SELECTORS));
  }

  const observer = new ResizeObserver((entries) => {
    let headerDirty = false;
    for (const entry of entries) {
      const el = entry.target;
      if (el.hasAttribute?.('data-rg-duplicate')) continue;
      if (isSentinelNode(el)) continue;

      const borderBoxHeight = entry.borderBoxSize?.[0]?.blockSize || 0;
      const contentHeight = entry.contentRect ? entry.contentRect.height : 0;
      const rectHeight = el.getBoundingClientRect ? el.getBoundingClientRect().height : 0;
      const height = Math.max(borderBoxHeight, rectHeight, contentHeight);

      if (height <= 0) continue;

      // Ignore sub-pixel noise while retaining small real layout changes
      const cachedHeight = heightCache.get(el) || 0;
      if (Math.abs(height - cachedHeight) < HEIGHT_EPSILON) continue;
      heightCache.set(el, height);

      // CRITICAL: Never route full-width headers/break nodes into the 1-column card queue!
      if (isHeaderOrBreakNode(el)) {
        headerDirty = true;
        continue;
      }

      resizeQueue.set(el, height);
    }

    if (headerDirty) {
      processGridHeaders(false);
    }

    if (resizeQueue.size > 0 && !resizePending) {
      resizePending = true;
      requestAnimationFrame(flush);
    }
  });

  function flush() {
    resizePending = false;
    const settings = window.RedditPro.Settings.get();
    if (settings.columns === '1' || !settings.masonry) {
      resizeQueue.clear();
      return;
    }

    // Frame-level container style cache to avoid redundant getComputedStyle calls
    const containerStyleCache = new Map();

    /** @param {Element} el */
    function getCachedContainerInfo(el) {
      const container = getGridContainer(el) || activeObservedFeed || getActiveFeedContainer();
      if (!container) {
        return { container: null, rowGap: 12, colGap: 12, isMultiCol: true };
      }
      let cached = containerStyleCache.get(container);
      if (!cached) {
        const computed = getComputedStyle(container);
        const columns = (computed.gridTemplateColumns || '').trim();
        const isMultiCol = columns ? columns.split(/\s+/).length > 1 : true;
        const parsedRowGap = parseFloat(computed.rowGap);
        const parsedColGap = parseFloat(computed.columnGap);
        const rowGap = Number.isFinite(parsedRowGap) ? parsedRowGap : 12;
        const colGap = Number.isFinite(parsedColGap) ? parsedColGap : 12;
        cached = { container, rowGap, colGap, isMultiCol };
        containerStyleCache.set(container, cached);
      }
      return cached;
    }

    // PHASE 1: BATCH PROCESSING OF DIRTY CARDS
    let headerNeedsRefresh = false;
    for (const [el, height] of resizeQueue) {
      // Defensive guard: never place headers, break nodes, or sentinels as 1-column cards
      if (isSentinelNode(el)) continue;
      if (isHeaderOrBreakNode(el)) {
        headerNeedsRefresh = true;
        continue;
      }

      if (height <= 0 || isCardIgnoredOrHidden(el)) {
        const gridItem = el.closest('faceplate-tracker') || el;
        if (geometry.getCardRecord(el)) {
          geometry.removeCard(el);
        }
        clearGridItem(gridItem, el);
        applyIgnoredElementStyle(el, gridItem);
        continue;
      }

      const gridItem = el.closest('faceplate-tracker') || el;
      const { rowGap, colGap, isMultiCol, container } = getCachedContainerInfo(el);

      if (!isMultiCol) {
        clearGridItem(gridItem, el);
        continue;
      }

      // Keep geometry gap tokens synced with actual computed grid gap to prevent over-spanning gaps
      if (Number.isFinite(rowGap) && rowGap >= 0 && geometry.rowGap !== rowGap) {
        geometry.rowGap = rowGap;
      }
      if (Number.isFinite(colGap) && colGap >= 0 && geometry.colGap !== colGap) {
        geometry.colGap = colGap;
      }

      // Compute row span with row gap consideration
      const span = Math.ceil((height + rowGap) / (ROW_HEIGHT + rowGap));

      // Place in 2D Geometry Engine & Persistent Registry (handles new placement or column-isolated downstream shift)
      geometry.placeCard(el, height, span, 'MEASURED');

      if (container) {
        const maxHeight = geometry.getMaxHeight();
        container.style.setProperty('--rg-total-height', `${Math.round(maxHeight)}px`);
        if (container.style) {
          const currentMin = parseFloat(container.style.minHeight) || 0;
          if (maxHeight > currentMin) {
            container.style.minHeight = `${Math.round(maxHeight)}px`;
          }
        }
      }
    }
    resizeQueue.clear();

    if (headerNeedsRefresh) {
      processGridHeaders(false);
    }

    // Auto-detect and compact any empty vertical voids within columns
    geometry.compactAndFillGaps();

    // Anchor the infinite scroll sentinel below the lowest column
    anchorSentinel(activeObservedFeed || getActiveFeedContainer());
    scheduleAutoAdjust(activeObservedFeed || getActiveFeedContainer());
  }

  /**
   * Anchors Reddit's infinite scroll sentinel element below the lowest column.
   * Ensures native IntersectionObserver triggers reliably without occlusion,
   * while completely neutralizing previous/spent batch sentinels to prevent full-width grid breaks.
   * @param {Element | null} container
   */
  function anchorSentinel(container) {
    if (!container) return;
    const hasPosts = container.querySelector(POST_SELECTORS) !== null;
    if (!hasPosts) return;

    const allSentinels = Array.from(container.querySelectorAll(SENTINEL_SELECTORS)).filter((el) => {
      if (el.closest('shreddit-post, article, .Post, shreddit-profile-comment')) return false;
      if (el.querySelector('shreddit-post, article, .Post')) return false;
      return true;
    });

    if (allSentinels.length === 0) return;

    // Never reactivate a sentinel that was already spent by a direct fetch
    const liveSentinels = allSentinels.filter(
      (el) => el.getAttribute('data-rg-spent-sentinel') !== '1'
    );
    if (liveSentinels.length === 0) return;

    // The genuine active sentinel is the very last live one at the bottom of the feed
    const activeSentinel = liveSentinels[liveSentinels.length - 1];

    // Deactivate and neutralize all previous/spent sentinels so they never break the grid
    for (let i = 0; i < allSentinels.length; i++) {
      const old = allSentinels[i];
      if (old === activeSentinel) continue;
      old.removeAttribute('data-rg-sentinel');
      old.setAttribute('data-rg-spent-sentinel', '1');
      old.style.setProperty('display', 'none', 'important');
      old.style.removeProperty('grid-column');
      old.style.removeProperty('grid-row-start');
      old.style.removeProperty('grid-row-end');
      old.style.removeProperty('--rg-sentinel-y');
    }

    const maxHeight = geometry.getMaxHeight();
    const maxTrack = geometry.getMaxTrack();

    activeSentinel.removeAttribute('data-rg-spent-sentinel');
    activeSentinel.setAttribute('data-rg-sentinel', '1');
    activeSentinel.style.setProperty('display', 'flex', 'important');
    activeSentinel.style.setProperty('grid-column', '1 / -1', 'important');
    activeSentinel.style.setProperty('width', '100%', 'important');
    activeSentinel.style.setProperty('min-height', '80px', 'important');
    activeSentinel.style.setProperty('align-items', 'center', 'important');
    activeSentinel.style.setProperty('justify-content', 'center', 'important');

    if (maxHeight > 0) {
      activeSentinel.style.setProperty('--rg-sentinel-y', `${Math.round(maxHeight)}px`);
    }

    const targetRow = maxTrack > 1 ? maxTrack + 1 : (geometry.initialBaselineTrack || 1) + 1;
    activeSentinel.style.setProperty('grid-row-start', String(targetRow), 'important');
  }

  /**
   * Neutralizes zero-height or empty break nodes, spent sentinels, and in-feed discovery units
   * so they never create empty rows or gaps in CSS Grid.
   * @param {Element} container
   */
  function neutralizeEmptyBreakNodes(container) {
    if (!container) return;

    // Completely collapse and hide any hr, separator or divider elements (never hiding post/feed containers)
    container
      .querySelectorAll('hr, [role="separator"], shreddit-separator, [data-testid*="separator"], [data-testid*="divider"]')
      .forEach((sep) => {
        if (sep.matches?.(POST_SELECTORS) || sep.querySelector?.(POST_SELECTORS)) return;
        const sepEl = /** @type {any} */ (sep);
        if (sepEl.style) {
          sepEl.style.setProperty('display', 'none', 'important');
          sepEl.style.setProperty('height', '0px', 'important');
          sepEl.style.setProperty('margin', '0px', 'important');
          sepEl.style.setProperty('padding', '0px', 'important');
          sepEl.style.setProperty('border', 'none', 'important');
        }
      });

    Array.from(container.children).forEach((child) => {
      // Direct child separators must never occupy grid cells
      if (
        child.matches?.(
          'hr, [role="separator"], shreddit-separator, [data-testid*="separator"], [data-testid*="divider"]'
        ) &&
        !child.querySelector?.(POST_SELECTORS)
      ) {
        child.style.setProperty('display', 'none', 'important');
        child.style.setProperty('height', '0px', 'important');
        child.style.setProperty('margin', '0px', 'important');
        child.style.setProperty('padding', '0px', 'important');
        child.style.removeProperty('grid-column');
        child.style.removeProperty('grid-row-end');
        return;
      }

      // Unloaded intermediate partials or loaders inside feed must not create empty cards or naked spinners
      if (
        child.matches?.('faceplate-partial, shreddit-async-loader') &&
        !child.hasAttribute?.('data-rg-sentinel') &&
        !child.querySelector?.('shreddit-post, article, .Post')
      ) {
        child.style.setProperty('display', 'none', 'important');
        return;
      }

      // Hidden ads, filtered cards, and duplicate wrappers must never occupy grid cells
      if (isCardIgnoredOrHidden(child)) {
        clearGridItem(child, child);
        applyIgnoredElementStyle(child, child);
        child.style.removeProperty('grid-column');
        child.style.removeProperty('grid-row-start');
        child.style.removeProperty('grid-row-end');
        return;
      }

      if (
        child.matches?.(POST_SELECTORS) ||
        child.matches?.('faceplate-tracker') ||
        child.matches?.(SENTINEL_SELECTORS) ||
        child.hasAttribute?.('data-rg-sentinel')
      ) {
        return;
      }

      // Hide spent sentinels completely
      if (
        child.hasAttribute?.('data-rg-spent-sentinel') ||
        child.matches?.('[data-rg-spent-sentinel="1"]')
      ) {
        child.style.setProperty('display', 'none', 'important');
        child.style.removeProperty('grid-column');
        return;
      }

      const rect = child.getBoundingClientRect ? child.getBoundingClientRect() : { height: 0 };
      // If height is 0, empty, or display is none, it must not occupy a grid row or span 1 / -1
      if (
        rect.height <= 0 &&
        !child.matches?.(
          'shreddit-feed-header, shreddit-profile-header, profile-header, shreddit-subreddit-header, shreddit-subreddit-banner, faceplate-tab-group, [role="tablist"], header, nav'
        )
      ) {
        child.style.removeProperty('grid-column');
        child.style.removeProperty('grid-row-end');
        child.removeAttribute('data-rg-break');
        child.removeAttribute('data-rg-span');
        return;
      }

      // In-feed widgets (discovery units, recommendation carousels) should span 1 column like cards
      if (
        child.matches?.(
          'shreddit-subreddit-discovery-unit, community-recommendations, shreddit-carousel, [data-testid*="discovery"], [data-testid*="recommendation"]'
        )
      ) {
        child.style.setProperty('grid-column', 'span 1', 'important');
        child.style.setProperty('max-width', '100%', 'important');
      }
    });
  }

  let autoAdjustPending = false;

  /**
   * Schedules RAF-debounced gap compaction and auto-adjustment.
   * @param {Element | null} [container]
   * @param {boolean} [force]
   */
  function scheduleAutoAdjust(container, force = false) {
    if (autoAdjustPending) return;
    autoAdjustPending = true;
    requestAnimationFrame(() => {
      autoAdjustPending = false;
      autoAdjustAndFillGaps(container || activeObservedFeed || getActiveFeedContainer(), force);
    });
  }

  /**
   * Auto-adjusts cards across columns to fill gaps and eliminate vertical voids.
   * Compares column heights and reassigns downstream cards to shorter columns.
   * @param {Element | null} [container]
   * @param {boolean} [forceRebalance]
   */
  function autoAdjustAndFillGaps(container, forceRebalance = false) {
    const feed = container || activeObservedFeed || getActiveFeedContainer();
    if (!feed) return;
    const settings = window.RedditPro.Settings ? window.RedditPro.Settings.get() : {};
    if (settings.columns === '1' || !settings.masonry) return;

    neutralizeEmptyBreakNodes(feed);

    const cols = geometry.columns;
    if (cols <= 1) return;

    const rowGap = getGridRowGap(feed) || geometry.rowGap || 12;

    const rawCards = Array.from(feed.querySelectorAll(POST_SELECTORS));
    const allCards = filterCanonicalPosts(rawCards);

    if (forceRebalance) {
      geometry.reset(cols, geometry.containerWidth, geometry.colGap, rowGap);
      for (const card of allCards) {
        if (isCardIgnoredOrHidden(card)) {
          const gridItem = card.closest('faceplate-tracker') || card;
          clearGridItem(gridItem, card);
          applyIgnoredElementStyle(card, gridItem);
          continue;
        }

        const gridItem = card.closest('faceplate-tracker') || card;
        if (!gridItem || !card.isConnected) continue;

        const rect = card.getBoundingClientRect ? card.getBoundingClientRect() : { height: 0, top: 0 };
        const currentHeight =
          rect.height > 0
            ? rect.height
            : heightCache.get(card) || getEstimatedHeight(card) || 180;

        geometry.placeCard(card, currentHeight, null, 'CONFIRMED');
      }
    } else {
      // Step 1: Append-only placement: newly arrived cards are directed into the shortest column
      // (filling cross-column voids without moving already-loaded cards out of their fixed columns)
      for (const card of allCards) {
        if (isCardIgnoredOrHidden(card)) {
          const gridItem = card.closest('faceplate-tracker') || card;
          if (geometry.getCardRecord(card)) {
            geometry.removeCard(card);
          }
          clearGridItem(gridItem, card);
          applyIgnoredElementStyle(card, gridItem);
          continue;
        }

        const existingRecord = geometry.getCardRecord(card);
        if (existingRecord && existingRecord.locked) {
          // Card already placed and locked: skip instantly with zero reflow!
          continue;
        }

        const gridItem = card.closest('faceplate-tracker') || card;
        if (!gridItem || !card.isConnected) continue;

        const rect = card.getBoundingClientRect ? card.getBoundingClientRect() : { height: 0, top: 0 };
        const currentHeight =
          rect.height > 0
            ? rect.height
            : heightCache.get(card) || getEstimatedHeight(card) || 180;

        geometry.placeCard(card, currentHeight, null, 'PROVISIONAL');
      }

      // Step 2: Single self-healing in-column gap & overlap compaction pass
      geometry.compactAndFillGaps();
    }

    const maxHeight = geometry.getMaxHeight();
    if (feed) {
      feed.style.setProperty('--rg-total-height', `${Math.round(maxHeight)}px`);
      if (feed.style) {
        const currentMin = parseFloat(feed.style.minHeight) || 0;
        if (maxHeight > currentMin) {
          feed.style.minHeight = `${Math.round(maxHeight)}px`;
        }
      }
    }

    anchorSentinel(feed);
  }

  function getMediaElementsDeep(root, acc = []) {
    if (!root) return acc;
    if (root.nodeType === 1) {
      const tag = root.tagName.toLowerCase();
      if (tag === 'img' || tag === 'video') acc.push(root);
      if (root.shadowRoot) getMediaElementsDeep(root.shadowRoot, acc);
    }
    for (const child of root.childNodes) {
      getMediaElementsDeep(child, acc);
    }
    return acc;
  }

  const observedMediaNodes = new WeakSet();

  /**
   * Attach load listeners to all images/videos inside a card (including Shadow DOM)
   * so masonry recalculates the moment each media finishes loading.
   * Registers cleanup functions in mediaListeners WeakMap to prevent memory leaks.
   * @param {Element} el
   */
  function attachImageListeners(el) {
    const cleanups = mediaListeners.get(el) || [];
    const media = getMediaElementsDeep(el);

    media.forEach((node) => {
      if (observedMediaNodes.has(node)) return;
      observedMediaNodes.add(node);

      const tag = node.tagName.toLowerCase();
      if (tag === 'img' && !node.complete) {
        const onLoad = () => recalculateCard(el);
        const onError = () => recalculateCard(el);
        node.addEventListener('load', onLoad, { once: true, passive: true });
        node.addEventListener('error', onError, { once: true, passive: true });
        cleanups.push(() => {
          node.removeEventListener('load', onLoad);
          node.removeEventListener('error', onError);
        });
      } else if (tag === 'video' && node.readyState < 3) {
        const onLoadedData = () => recalculateCard(el);
        node.addEventListener('loadeddata', onLoadedData, { once: true, passive: true });
        cleanups.push(() => {
          node.removeEventListener('loadeddata', onLoadedData);
        });
      }
    });

    if (cleanups.length > 0) {
      mediaListeners.set(el, cleanups);
      // Register with FinalizationRegistry for fallback cleanup (P6)
      if (finalizationRegistry) {
        finalizationRegistry.register(el, el);
      }
    }
  }

  /**
   * Culls media elements (images) from a card that is far offscreen
   * to save memory/CPU. Preserves the exact rendered box to guarantee zero CLS (P4).
   * Only images that have already finished loading are eligible, so network
   * traffic is never restarted and no reparsing occurs on restore.
   * @param {Element} card
   */
  function cullMedia(card) {
    const gridItem = card.closest('faceplate-tracker') || card;
    if (gridItem.hasAttribute('data-rg-media-culled')) return;

    // Never cull a card whose height is not yet registered (avoids placeholder thrash)
    const record = geometry.getCardRecord(card);
    if (!record || !record.height) return;

    // Only cull long feeds; short feeds keep everything warm
    const pageHeight = window.innerHeight || 800;
    if (geometry.getMaxHeight() < pageHeight * 4) return;

    const media = getMediaElementsDeep(card).filter((node) => {
      if (node.tagName.toLowerCase() !== 'img') return false;
      // Only strip already-decoded images
      if (!node.complete || !node.naturalWidth) return false;
      // Never touch images inside the visible box
      const rect = node.getBoundingClientRect();
      if (rect.width <= 0 || rect.height <= 0) return false;
      return !node.dataset.rgOriginalSrc;
    });

    if (media.length === 0) return;
    gridItem.setAttribute('data-rg-media-culled', 'true');

    media.forEach((node) => {
      const rect = node.getBoundingClientRect();
      // Freeze the exact box so removing src cannot change layout
      node.dataset.rgOriginalSrc = node.currentSrc || node.src || '';
      node.dataset.rgOriginalSrcset = node.getAttribute('srcset') || '';
      node.dataset.rgCullW = String(Math.round(rect.width));
      node.dataset.rgCullH = String(Math.round(rect.height));

      node.style.setProperty('width', `${Math.round(rect.width)}px`, 'important');
      node.style.setProperty('height', `${Math.round(rect.height)}px`, 'important');
      node.removeAttribute('srcset');
      node.removeAttribute('src');
    });
  }

  /**
   * Restores culled media on a card that has scrolled back toward the viewport (P4).
   * @param {Element} card
   */
  function restoreMedia(card) {
    const gridItem = card.closest('faceplate-tracker') || card;
    if (!gridItem.hasAttribute('data-rg-media-culled')) return;
    gridItem.removeAttribute('data-rg-media-culled');

    getMediaElementsDeep(card).forEach((node) => {
      if (node.tagName.toLowerCase() !== 'img') return;
      if (!node.dataset.rgOriginalSrc) return;

      const src = node.dataset.rgOriginalSrc;
      const srcset = node.dataset.rgOriginalSrcset;
      delete node.dataset.rgOriginalSrc;
      delete node.dataset.rgOriginalSrcset;
      delete node.dataset.rgCullW;
      delete node.dataset.rgCullH;

      node.style.removeProperty('width');
      node.style.removeProperty('height');
      if (srcset) node.setAttribute('srcset', srcset);
      if (src) node.setAttribute('src', src);
    });
  }

  /**
   * ═══════════════════════════════════════════════════════════════════════════
   * 4. ZERO-CLS MEDIA & ASPECT RATIO ESTIMATION
   * Pre-allocates column slots before media loads, eliminating CLS.
   * ═══════════════════════════════════════════════════════════════════════════
   */
  function getEstimatedHeight(el) {
    if (!el || typeof el.getBoundingClientRect !== 'function') return 0;
    const rect = el.getBoundingClientRect();
    if (rect.height > 120) return rect.height;

    // Check for aspect ratio on the card or media child
    const aspectEl = el.querySelector?.('[id$="-aspect-ratio"], shreddit-aspect-ratio');
    const ratioVal =
      el.style?.getPropertyValue?.('--card-aspect-ratio') ||
      el.getAttribute?.('style')?.match(/--card-aspect-ratio:\s*([0-9./]+)/)?.[1] ||
      aspectEl?.style?.aspectRatio ||
      aspectEl?.getAttribute?.('aspect-ratio') ||
      aspectEl?.getAttribute?.('style')?.match(/aspect-ratio:\s*([0-9./]+)/)?.[1];

    if (ratioVal) {
      let ratio = parseFloat(ratioVal);
      if (isNaN(ratio) || ratio <= 0) {
        const parts = String(ratioVal).split('/');
        if (parts.length === 2) {
          const w = parseFloat(parts[0]);
          const h = parseFloat(parts[1]);
          if (w > 0 && h > 0) ratio = w / h;
        }
      }
      if (ratio && ratio > 0.2 && ratio < 5) {
        const cardWidth =
          geometry.colWidth > 0
            ? geometry.colWidth
            : 300;
        const mediaHeight = Math.min(720, cardWidth / ratio);
        // Non-media card content: credit bar (~44px) + title (~40px) + action bar (~40px) = ~124px
        return Math.round(mediaHeight + 124);
      }
    }

    const img = el.querySelector?.('img[width][height]');
    if (img) {
      const w = parseFloat(img.getAttribute('width'));
      const h = parseFloat(img.getAttribute('height'));
      if (w > 0 && h > 0) {
        const ratio = w / h;
        const cardWidth = geometry.colWidth > 0 ? geometry.colWidth : 300;
        const mediaHeight = Math.min(720, cardWidth / ratio);
        return Math.round(mediaHeight + 124);
      }
    }

    return rect.height > 0 ? rect.height : 0;
  }

  /**
   * @param {Element} el
   * @param {boolean} [force]
   */
  function processCard(el, force = false) {
    if (!el || el.nodeType !== 1) return;
    if (isCardIgnoredOrHidden(el)) {
      const gridItem = el.closest('faceplate-tracker') || el;
      if (geometry.getCardRecord(el)) {
        geometry.removeCard(el);
      }
      clearGridItem(gridItem, el);
      applyIgnoredElementStyle(el, gridItem);
      return;
    }

    const gridItem = el.closest('faceplate-tracker') || el;
    const id = getPostId(el);
    if (id) {
      const existingRecord = geometry.cardRecords.get(id);
      if (existingRecord && existingRecord.card !== el && existingRecord.gridItem !== gridItem) {
        suppressDuplicateCard(el);
        return;
      }
    }

    const settings = window.RedditPro.Settings.get();

    if (settings.columns !== '1' && settings.masonry && hasMultipleGridColumns(el)) {
      // Guard: Never re-process already stable cards unless explicitly forced (e.g. sweepAll on resize)
      if (
        !force &&
        gridItem.hasAttribute('data-rg-stable') &&
        gridItem.hasAttribute('data-rg-span')
      ) {
        return;
      }

      if (!gridItem.hasAttribute('data-rg-span') && !gridItem.hasAttribute('data-rg-stable')) {
        gridItem.setAttribute('data-rg-loading', '1');
      }
      observer.observe(el);
      attachImageListeners(el);

      // Register with viewport observer for offscreen culling (P4)
      if (viewportObserver) {
        viewportObserver.observe(gridItem);
      }

      // Pre-allocate initial span from estimated height so new cards never collapse to 0 or 40px
      const estimated = getEstimatedHeight(el);
      const preallocHeight = estimated > 80 ? estimated : 180;
      if (!gridItem.hasAttribute('data-rg-span')) {
        const rowGap = getGridRowGap(gridItem);
        const initialSpan = Math.ceil((preallocHeight + rowGap) / (ROW_HEIGHT + rowGap));
        gridItem.style.setProperty('grid-row-end', `span ${initialSpan}`, 'important');
        gridItem.setAttribute('data-rg-span', String(initialSpan));
      }

      const currentHeight = el.getBoundingClientRect ? el.getBoundingClientRect().height : 0;
      // MEDIA STATE MACHINE:
      // If estimated height is substantial (> 120px) but the DOM measurement is tiny (< 100px)
      // because image/video media has not yet rendered or finished loading,
      // DO NOT overwrite with the tiny measurement! Retain estimated height until media loads!
      const initialHeight =
        estimated > 120 && currentHeight < 100
          ? estimated
          : currentHeight > 0
            ? currentHeight
            : preallocHeight;

      if (initialHeight > 0) {
        heightCache.set(el, initialHeight);
        resizeQueue.set(el, initialHeight);
        if (!resizePending) {
          resizePending = true;
          requestAnimationFrame(flush);
        }
      } else {
        requestAnimationFrame(() => {
          if (!el.isConnected) return;
          const height = el.getBoundingClientRect().height;
          if (height > 0) {
            heightCache.set(el, height);
            resizeQueue.set(el, height);
            if (!resizePending) {
              resizePending = true;
              requestAnimationFrame(flush);
            }
          }
        });
      }
    } else {
      observer.unobserve(el);
      clearGridItem(gridItem, el);
    }
  }

  function processBatch(batchNode) {
    if (!batchNode) return;
    const settings = window.RedditPro.Settings.get();
    if (settings.columns === '1' || !settings.masonry) return;

    processGridHeaders(false);

    const rawPosts = batchNode.matches?.(POST_SELECTORS)
      ? [batchNode]
      : Array.from(batchNode.querySelectorAll?.(POST_SELECTORS) || []);

    const posts = filterCanonicalPosts(rawPosts);

    posts.forEach((post) => {
      const gridItem = post.closest('faceplate-tracker') || post;
      if (!gridItem.hasAttribute('data-rg-stable')) {
        processCard(post, false);
      }
    });

    neutralizeEmptyBreakNodes(activeObservedFeed || getActiveFeedContainer());
    anchorSentinel(activeObservedFeed || getActiveFeedContainer());
    scheduleAutoAdjust(activeObservedFeed || getActiveFeedContainer());
  }

  /**
   * ═══════════════════════════════════════════════════════════════════════════
   * 5. BREAK NODE & HEADER COORDINATOR
   * Synchronizes column baselines across full-width elements.
   * ═══════════════════════════════════════════════════════════════════════════
   */
  function processHeader(child, force = false, topHeaderTrack = null) {
    if (!child || child.nodeType !== 1) return null;

    // Never process sentinels as headers
    if (
      child.matches?.(SENTINEL_SELECTORS) ||
      child.hasAttribute?.('data-rg-sentinel') ||
      child.hasAttribute?.('data-rg-spent-sentinel')
    ) {
      return null;
    }

    const isRecognizedHeader = Boolean(
      child.matches?.(
        'shreddit-feed-header, shreddit-profile-header, profile-header, shreddit-subreddit-header, shreddit-subreddit-banner, faceplate-tab-group, [role="tablist"], header, nav'
      )
    );

    if (isRecognizedHeader) {
      child.style.setProperty('grid-column', '1 / -1', 'important');
    }

    const rect = child.getBoundingClientRect ? child.getBoundingClientRect() : { height: 0 };
    const height = rect.height;

    // Never allocate grid row spans or full-width breaks to hidden, empty, or zero-height elements
    if (height <= 0) {
      if (!isRecognizedHeader) {
        child.style.removeProperty('grid-column');
      }
      child.style.removeProperty('grid-row-end');
      child.style.removeProperty('grid-row-start');
      child.removeAttribute('data-rg-span');
      child.removeAttribute('data-rg-stable');
      child.removeAttribute('data-rg-loading');
      child.removeAttribute('data-rg-break');
      heightCache.delete(child);
      observer.observe(child);
      return null;
    }

    child.style.setProperty('grid-column', '1 / -1', 'important');

    const rowGap = getGridRowGap(child) || geometry.rowGap || 12;
    const span = Math.ceil((height + rowGap) / (ROW_HEIGHT + rowGap));
    const expectedRowEnd = `span ${span}`;
    const currentSpan = child.getAttribute('data-rg-span');

    let track = topHeaderTrack;
    if (track === null || track === undefined) {
      const isTopHeader = child.hasAttribute('data-rg-top-header') || !child.hasAttribute('data-rg-break');
      track = isTopHeader ? 1 : geometry.getMaxTrack();
    }

    child.style.setProperty('--rg-break-y', `${(track - 1) * (ROW_HEIGHT + rowGap)}px`);
    child.style.setProperty('grid-column', '1 / -1', 'important');
    child.style.setProperty('grid-row-start', String(track), 'important');
    child.setAttribute('data-rg-break', '1');
    child.setAttribute('data-rg-track', String(track));

    if (force || currentSpan !== String(span)) {
      child.style.setProperty('grid-row-end', expectedRowEnd, 'important');
      child.setAttribute('data-rg-span', String(span));
      child.setAttribute('data-rg-stable', '1');
      child.removeAttribute('data-rg-loading');
      heightCache.set(child, height);
    }

    observer.observe(child);
    return { track, span, height };
  }

  function processGridHeaders(force = false) {
    const settings = window.RedditPro.Settings.get();
    if (settings.columns === '1' || !settings.masonry) return;

    document.querySelectorAll(GRID_CONTAINERS).forEach((container) => {
      // Skip wrapper containers (e.g. <custom-feed>) that contain an inner <shreddit-feed>
      if (
        container.tagName.toLowerCase() !== 'shreddit-feed' &&
        container.querySelector?.('shreddit-feed')
      ) {
        return;
      }
      const firstPost = container.querySelector(POST_SELECTORS);
      let currentHeaderTrack = 1;
      let totalHeaderHeight = 0;
      let foundTopHeaders = false;

      // Iterate through direct children of feed container
      Array.from(container.children).forEach((child) => {
        // If this child is or appears after the first post card, it is NOT a top header!
        const isBeforePost = !firstPost || (firstPost !== child && Boolean(child.compareDocumentPosition(firstPost) & Node.DOCUMENT_POSITION_FOLLOWING));

        if (!isBeforePost) {
          // In-feed widgets (discovery units, recommendations, carousels) participate as single-column cards
          if (
            child.matches?.(
              'shreddit-subreddit-discovery-unit, community-recommendations, shreddit-carousel, [data-testid*="discovery"], [data-testid*="recommendation"]'
            )
          ) {
            child.style.setProperty('grid-column', 'span 1', 'important');
            child.style.setProperty('max-width', '100%', 'important');
            if (!child.hasAttribute('data-rg-stable')) {
              processCard(child, false);
            }
          }
          return;
        }

        // Skip post cards, trackers, sentinels, and transparent containers
        if (
          child.matches(POST_SELECTORS) ||
          child.matches(SENTINEL_SELECTORS) ||
          child.hasAttribute('data-rg-sentinel') ||
          child.hasAttribute('data-rg-spent-sentinel') ||
          child.matches(
            'faceplate-tracker, faceplate-batch, shreddit-async-loader, faceplate-partial, hr, style, script, template, link, community-recommendations, shreddit-subreddit-discovery-unit, shreddit-carousel, [data-testid*="discovery"], [data-testid*="recommendation"]'
          )
        ) {
          return;
        }

        if (
          typeof getComputedStyle === 'function' &&
          getComputedStyle(child).display === 'contents'
        ) {
          return;
        }

        // Only actual recognized header elements should establish top baselines
        if (
          !child.matches?.(
            'shreddit-feed-header, shreddit-profile-header, profile-header, shreddit-subreddit-header, shreddit-subreddit-banner, faceplate-tab-group, [role="tablist"], header, nav'
          )
        ) {
          return;
        }

        child.setAttribute('data-rg-top-header', '1');
        const res = processHeader(child, force, currentHeaderTrack);
        if (res && res.span > 0) {
          foundTopHeaders = true;
          currentHeaderTrack += res.span;
          totalHeaderHeight += res.height + (getGridRowGap(child) || geometry.rowGap || 12);
        }
      });

      if (foundTopHeaders) {
        geometry.setInitialBaseline(totalHeaderHeight, currentHeaderTrack);
      }
    });
  }

  function sweepNew() {
    const settings = window.RedditPro.Settings.get();
    if (settings.columns === '1' || !settings.masonry) return;
    const feed = activeObservedFeed || getActiveFeedContainer();
    const root = feed || document;

    // Prune disconnected nodes from incremental tracking set
    for (const node of knownPosts) {
      if (!node || !node.isConnected) {
        knownPosts.delete(node);
      }
    }

    processGridHeaders(false);

    const rawCards = Array.from(root.querySelectorAll(POST_SELECTORS));
    const canonicalCards = filterCanonicalPosts(rawCards);

    canonicalCards.forEach((el) => {
      const gridItem = el.closest('faceplate-tracker') || el;
      if (!gridItem.hasAttribute('data-rg-stable')) processCard(el, false);
    });
    neutralizeEmptyBreakNodes(feed);
    geometry.compactAndFillGaps();
    anchorSentinel(feed);
    scheduleAutoAdjust(feed);
  }

  function sweepAll() {
    observeFeedContainer();
    const container = activeObservedFeed || getActiveFeedContainer();
    if (container?.style) {
      container.style.removeProperty('min-height');
    }
    if (container) {
      const rect = container.getBoundingClientRect();
      const settings = window.RedditPro.Settings ? window.RedditPro.Settings.get() : {};
      const colGap = typeof settings.columnGap === 'number' ? settings.columnGap : 12;
      const rowGap = typeof settings.rowGap === 'number' ? settings.rowGap : 12;
      geometry.reset(effectiveColumns || 3, rect.width || 1200, colGap, rowGap);
    }

    knownPosts.clear();
    processGridHeaders(true);

    const root = container || document;
    const rawCards = Array.from(root.querySelectorAll(POST_SELECTORS));
    const canonicalCards = filterCanonicalPosts(rawCards);

    canonicalCards.forEach((el) => {
      const gridItem = el.closest('faceplate-tracker') || el;
      gridItem.removeAttribute('data-rg-stable');
      gridItem.removeAttribute('data-rg-loading');
      heightCache.delete(el);
      processCard(el, true);
    });
    // Flush queued placements immediately so initial load renders with zero blank frames
    if (resizeQueue.size > 0) {
      flush();
    }
    neutralizeEmptyBreakNodes(container);
    geometry.compactAndFillGaps();
    anchorSentinel(container);
  }

  function disconnectAll() {
    observer.disconnect();
    if (feedObserver && activeObservedFeed) {
      feedObserver.unobserve(activeObservedFeed);
      activeObservedFeed = null;
    }
    if (sidebarObserver && activeObservedSidebar) {
      sidebarObserver.unobserve(activeObservedSidebar);
      activeObservedSidebar = null;
    }
    if (viewportObserver) {
      viewportObserver.disconnect();
      viewportObserver = null;
    }
    resizeQueue.clear();
    resizePending = false;
  }

  window.addEventListener(
    'resize',
    () => {
      clearTimeout(viewportSweepTimer);
      viewportSweepTimer = window.setTimeout(() => {
        if (window.RedditPro.Settings.get().columns !== '1') {
          const container = getActiveFeedContainer();
          if (container) {
            const rect = container.getBoundingClientRect();
            if (rect.width > 0) updateColumnsForContainer(rect.width);
          }
          sweepAll();
        }
      }, 140);
    },
    { passive: true }
  );

  /**
   * Recalculates layout for a single mutated card (e.g. media loaded or text expanded)
   * @param {Element} el
   */
  function recalculateCard(el) {
    heightCache.delete(el);
    processCard(el, true);
    scheduleAutoAdjust();
  }

  /**
   * ═══════════════════════════════════════════════════════════════════════════
   * 6. CONTROLLED DIAGNOSTICS & TELEMETRY
   * ═══════════════════════════════════════════════════════════════════════════
   */
  window.RedditPro.Diagnostics = {
    isEnabled() {
      try {
        return Boolean(
          window.__RP_DEBUG ||
          (typeof localStorage !== 'undefined' &&
            localStorage.getItem('reddit_pro_debug') === 'true')
        );
      } catch {
        return false;
      }
    },
    log(event, data) {
      if (!this.isEnabled()) return;
      console.warn(`[RedditPro:Diagnostics] ${event}`, data);
    },
    checkLayout(feedContainer) {
      if (!this.isEnabled() || !feedContainer) return null;
      try {
        const computed = getComputedStyle(feedContainer);
        const rect = feedContainer.getBoundingClientRect();
        const cards = Array.from(feedContainer.querySelectorAll(POST_SELECTORS)).slice(0, 10);
        const cardWidths = cards.map((c) => Math.round(c.getBoundingClientRect().width));
        const isOverflowing = cards.some((c) => c.getBoundingClientRect().right > rect.right + 2);

        const info = {
          containerWidth: Math.round(rect.width),
          calculatedColumnCount:
            effectiveColumns ||
            parseInt(getComputedStyle(document.body).getPropertyValue('--reddit-cols'), 10) ||
            1,
          computedGridColumns: computed.gridTemplateColumns,
          columnGap: computed.columnGap,
          rowGap: computed.rowGap,
          firstCardWidth: cardWidths[0] || 0,
          cardWidths,
          isOverflowing,
          columnHeights: Array.from(geometry.colHeights),
          columnBalanceRatio: geometry.getColumnBalanceRatio(),
          maxHeight: Math.round(geometry.getMaxHeight()),
        };
        this.log('Layout Geometry', info);
        return info;
      } catch {
        return null;
      }
    },
    getLayoutMetrics() {
      return {
        columns: geometry.columns,
        colWidth: Math.round(geometry.colWidth),
        colHeights: Array.from(geometry.colHeights),
        maxHeight: Math.round(geometry.getMaxHeight()),
        minHeight: Math.round(geometry.getMinHeight()),
        balanceRatio: geometry.getColumnBalanceRatio(),
      };
    },
    inspectFeed(container = null) {
      const feed = container || activeObservedFeed || getActiveFeedContainer();
      if (!feed) return { error: 'No active feed container found' };

      const computed = getComputedStyle(feed);
      const feedRect = feed.getBoundingClientRect();
      const rawDetected = Array.from(feed.querySelectorAll(POST_SELECTORS));
      const allDetected = filterCanonicalPosts(rawDetected);

      let registeredCount = 0;
      let unregisteredCount = 0;
      let visibleCount = 0;
      let zeroDimensionCount = 0;
      let outsideBoundsCount = 0;
      const actualCardWidths = [];
      const cardsSample = [];

      for (let i = 0; i < allDetected.length; i++) {
        const card = allDetected[i];
        const gridItem = card.closest('faceplate-tracker') || card;
        const rect = card.getBoundingClientRect();
        const record = geometry.getCardRecord(card);

        if (record) registeredCount++;
        else unregisteredCount++;

        const isZero = rect.width <= 0 || rect.height <= 0;
        if (isZero) zeroDimensionCount++;
        else {
          visibleCount++;
          actualCardWidths.push(Math.round(rect.width));
        }

        const isOutside =
          rect.right < feedRect.left - 50 ||
          rect.left > feedRect.right + 50 ||
          rect.bottom < feedRect.top - 500;
        if (isOutside && !isZero) outsideBoundsCount++;

        if (i < 10) {
          cardsSample.push({
            id: record ? record.id : (card.id || 'unregistered'),
            column: record ? record.col : parseInt(gridItem.getAttribute('data-rg-col') || '-1', 10),
            track: record ? record.track : parseInt(gridItem.getAttribute('data-rg-track') || '-1', 10),
            span: record ? record.span : parseInt(gridItem.getAttribute('data-rg-span') || '-1', 10),
            expectedX: record ? record.x : 0,
            expectedY: record ? record.y : 0,
            renderedRect: {
              left: Math.round(rect.left - feedRect.left),
              top: Math.round(rect.top - feedRect.top),
              width: Math.round(rect.width),
              height: Math.round(rect.height),
            },
            offsetParent: (gridItem.offsetParent && gridItem.offsetParent.tagName) || 'none',
          });
        }
      }

      const report = {
        activeFeed: {
          tag: feed.tagName.toLowerCase(),
          id: feed.id || 'none',
          dimensions: {
            width: Math.round(feedRect.width),
            height: Math.round(feedRect.height),
            scrollHeight: feed.scrollHeight,
          },
          computed: {
            display: computed.display,
            position: computed.position,
            gridTemplateColumns: computed.gridTemplateColumns,
            columnGap: computed.columnGap,
            rowGap: computed.rowGap,
            overflow: computed.overflow,
          },
        },
        counts: {
          detected: allDetected.length,
          registered: registeredCount,
          unregistered: unregisteredCount,
          visible: visibleCount,
          zeroDimension: zeroDimensionCount,
          outsideBounds: outsideBoundsCount,
        },
        geometry: {
          columns: geometry.columns,
          calculatedColWidth: Math.round(geometry.colWidth),
          colGap: geometry.colGap,
          rowGap: geometry.rowGap,
          columnHeights: Array.from(geometry.colHeights),
          columnTracks: Array.from(geometry.colTracks),
          columnBalanceRatio: geometry.getColumnBalanceRatio(),
          maxHeight: Math.round(geometry.getMaxHeight()),
        },
        actualCardWidths: actualCardWidths.slice(0, 10),
        firstCardsSample: cardsSample,
      };

      this.log('Inspect Feed Report', report);
      return report;
    },
    enableVisualDebug() {
      this.disableVisualDebug();
      const feed = activeObservedFeed || getActiveFeedContainer();
      if (!feed) return false;

      const overlay = document.createElement('div');
      overlay.id = 'rg-visual-debug-overlay';
      overlay.style.cssText = [
        'position: absolute',
        'top: 0',
        'left: 0',
        'width: 100%',
        'height: 100%',
        'pointer-events: none',
        'z-index: 999999',
      ].join(';');

      const cols = geometry.columns;
      const colWidth = geometry.colWidth;
      const colGap = geometry.colGap;
      const colors = [
        'rgba(255, 69, 0, 0.12)',
        'rgba(30, 144, 255, 0.12)',
        'rgba(50, 205, 50, 0.12)',
        'rgba(255, 215, 0, 0.12)',
        'rgba(186, 85, 211, 0.12)',
      ];

      for (let c = 0; c < cols; c++) {
        const colBar = document.createElement('div');
        const x = c * (colWidth + colGap);
        colBar.style.cssText = [
          'position: absolute',
          `left: ${Math.round(x)}px`,
          'top: 0',
          `width: ${Math.round(colWidth)}px`,
          `height: ${Math.round(geometry.colHeights[c] || feed.scrollHeight)}px`,
          `border: 2px dashed ${colors[c % colors.length].replace('0.12', '0.8')}`,
          `background: ${colors[c % colors.length]}`,
          'box-sizing: border-box',
        ].join(';');

        const label = document.createElement('div');
        label.style.cssText = [
          'position: sticky',
          'top: 70px',
          'background: rgba(0,0,0,0.85)',
          'color: #fff',
          'font-size: 11px',
          'font-family: monospace',
          'padding: 3px 6px',
          'border-radius: 4px',
          'display: inline-block',
          'margin: 4px',
        ].join(';');
        label.textContent = `Col ${c}: ${Math.round(geometry.colHeights[c] || 0)}px`;
        colBar.appendChild(label);
        overlay.appendChild(colBar);
      }

      feed.appendChild(overlay);
      return true;
    },
    disableVisualDebug() {
      const existing = document.getElementById('rg-visual-debug-overlay');
      if (existing) {
        existing.remove();
        return true;
      }
      return false;
    },
  };

  return {
    processCard,
    processBatch,
    sweepNew,
    sweepAll,
    disconnectAll,
    recalculateCard,
    attachImageListeners,
    calculateColumns,
    observeFeedContainer,
    observeSidebarContainer,
    updateColumnsForContainer,
    autoAdjustAndFillGaps,
    compactAndFillGaps: () => geometry.compactAndFillGaps(),
    scheduleAutoAdjust,
    inspectFeed: (container) => window.RedditPro.Diagnostics.inspectFeed(container),
    enableVisualDebug: () => window.RedditPro.Diagnostics.enableVisualDebug(),
    disableVisualDebug: () => window.RedditPro.Diagnostics.disableVisualDebug(),
    getEffectiveColumns: () => effectiveColumns,
    getGeometry: () => geometry,
    getPostId,
    suppressDuplicate: suppressDuplicateCard,
    isDuplicatePost,
    isCardIgnoredOrHidden,
    filterCanonicalPosts,
  };
})();
