import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';

const source = fs.readFileSync(path.resolve(process.cwd(), 'content/layout/masonry.js'), 'utf8');

describe('Masonry layout engine & responsive columns', () => {
  let frames;
  let resizeObserver;
  let mockResizeCallbacks;

  beforeEach(() => {
    frames = [];
    mockResizeCallbacks = [];
    window.requestAnimationFrame = (callback) => {
      frames.push(callback);
      return frames.length;
    };

    class MockResizeObserver {
      constructor(callback) {
        this.callback = callback;
        this.observe = vi.fn();
        this.unobserve = vi.fn();
        this.disconnect = vi.fn();
        resizeObserver = this;
        mockResizeCallbacks.push(this);
      }
    }

    globalThis.ResizeObserver = MockResizeObserver;
    window.RedditPro = {
      Settings: {
        get: () => ({
          columns: '3',
          autoFit: false,
          masonry: true,
          minCardWidth: 280,
          maxColumns: 8,
          columnGap: 12,
          rowGap: 12,
        }),
      },
    };
    eval(source);
  });

  afterEach(() => {
    window.RedditPro.Masonry?.disconnectAll();
    document.body.replaceChildren();
    frames = [];
    delete globalThis.ResizeObserver;
    vi.restoreAllMocks();
  });

  function runFrames() {
    let guard = 0;
    while (frames.length && guard < 20) {
      const callbacks = frames.splice(0);
      callbacks.forEach((callback) => callback());
      guard += 1;
    }
  }

  function makeGrid(columns = '160px 160px') {
    const grid = document.createElement('div');
    grid.style.display = 'grid';
    grid.style.gridTemplateColumns = columns;
    grid.style.rowGap = '10px';

    const tracker = document.createElement('faceplate-tracker');
    const card = document.createElement('shreddit-post');
    grid.append(tracker);
    tracker.append(card);
    document.body.append(grid);

    card.getBoundingClientRect = () => ({
      width: 160,
      height: 240,
      top: 0,
      right: 160,
      bottom: 240,
      left: 0,
      x: 0,
      y: 0,
      toJSON: () => ({}),
    });

    return { grid, tracker, card };
  }

  describe('Card measurement & stability', () => {
    it('measures a card, applies the correct span and marks it stable immediately', () => {
      const { tracker, card } = makeGrid();

      window.RedditPro.Masonry.processCard(card);
      runFrames();

      expect(resizeObserver.observe).toHaveBeenCalledWith(card);
      expect(tracker.getAttribute('data-rg-span')).toBe('23');
      expect(tracker.style.gridRowEnd).toBe('span 23');
      expect(tracker.getAttribute('data-rg-stable')).toBe('1');
      expect(tracker.hasAttribute('data-rg-loading')).toBe(false);
    });

    it('clears stale masonry spans when the responsive grid becomes one column', () => {
      const { grid, tracker, card } = makeGrid('320px');
      tracker.style.setProperty('grid-row-end', 'span 80', 'important');
      tracker.setAttribute('data-rg-span', '80');
      tracker.setAttribute('data-rg-stable', '1');

      window.RedditPro.Masonry.processCard(card);

      expect(resizeObserver.unobserve).toHaveBeenCalledWith(card);
      expect(tracker.style.getPropertyValue('grid-row-end')).toBe('');
      expect(tracker.hasAttribute('data-rg-span')).toBe(false);
      expect(tracker.hasAttribute('data-rg-stable')).toBe(false);
      expect(grid.style.gridTemplateColumns).toBe('320px');
    });

    it('re-measures cards during a full sweep even without a new ResizeObserver entry', () => {
      const { tracker, card } = makeGrid();
      window.RedditPro.Masonry.processCard(card);
      runFrames();
      tracker.style.setProperty('grid-row-end', 'span 4', 'important');

      window.RedditPro.Masonry.sweepAll();
      runFrames();

      expect(tracker.style.gridRowEnd).toBe('span 23');
    });
  });

  describe('Responsive column calculation (calculateColumns)', () => {
    it('calculates 5 columns when sufficient space exists', () => {
      // 1500px container width: (1500 + 12) / (280 + 12) = 1512 / 292 = 5.17 -> 5 cols
      const cols = window.RedditPro.Masonry.calculateColumns(1500, {
        columns: '6',
        autoFit: false,
        minCardWidth: 280,
        maxColumns: 8,
        columnGap: 12,
      });
      expect(cols).toBe(5);
    });

    it('calculates 6, 7, and 8 columns when space allows', () => {
      // 1800px: (1812 / 292) = 6.20 -> 6 cols
      expect(window.RedditPro.Masonry.calculateColumns(1800, { autoFit: true })).toBe(6);

      // 2100px: (2112 / 292) = 7.23 -> 7 cols
      expect(window.RedditPro.Masonry.calculateColumns(2100, { autoFit: true })).toBe(7);

      // 2400px: (2412 / 292) = 8.26 -> 8 cols (capped at maxColumns 8)
      expect(window.RedditPro.Masonry.calculateColumns(2400, { autoFit: true })).toBe(8);
    });

    it('decreases column count when container becomes narrower', () => {
      const wideCols = window.RedditPro.Masonry.calculateColumns(1500, { autoFit: true });
      const narrowCols = window.RedditPro.Masonry.calculateColumns(880, { autoFit: true });
      expect(wideCols).toBe(5);
      expect(narrowCols).toBe(3);
    });

    it('increases column count when container becomes wider', () => {
      const startCols = window.RedditPro.Masonry.calculateColumns(900, { autoFit: true });
      const expandedCols = window.RedditPro.Masonry.calculateColumns(1800, { autoFit: true });
      expect(startCols).toBe(3);
      expect(expandedCols).toBe(6);
    });

    it('strictly respects minimum card width so cards never get squished', () => {
      // 500px cannot fit two 280px cards with 12px gap (requires at least 280*2 + 12 = 572px)
      const cols = window.RedditPro.Masonry.calculateColumns(500, {
        autoFit: true,
        minCardWidth: 280,
        columnGap: 12,
      });
      expect(cols).toBe(1);
    });

    it('strictly respects manual maximum column setting when autoFit is disabled', () => {
      // 2400px could fit 8 columns, but user chose 4
      const cols = window.RedditPro.Masonry.calculateColumns(2400, {
        columns: '4',
        autoFit: false,
        maxColumns: 8,
      });
      expect(cols).toBe(4);
    });

    it('returns 1 column when settings.columns is "1"', () => {
      const cols = window.RedditPro.Masonry.calculateColumns(2400, {
        columns: '1',
        autoFit: true,
      });
      expect(cols).toBe(1);
    });
  });

  describe('Container ResizeObserver & sidebar expansion/collapse', () => {
    it('updates effective columns and body attributes when container is observed', () => {
      const feed = document.createElement('shreddit-feed');
      feed.getBoundingClientRect = () => ({
        width: 1500,
        height: 2000,
        top: 0,
        right: 1500,
        bottom: 2000,
        left: 0,
        x: 0,
        y: 0,
        toJSON: () => ({}),
      });
      document.body.append(feed);

      window.RedditPro.Settings.get = () => ({
        columns: '6',
        autoFit: true,
        masonry: true,
        minCardWidth: 280,
        maxColumns: 8,
        columnGap: 12,
      });

      window.RedditPro.Masonry.observeFeedContainer();

      expect(document.body.getAttribute('data-reddit-grid-cols')).toBe('5');
      expect(document.body.style.getPropertyValue('--reddit-cols')).toBe('5');
      expect(window.RedditPro.Masonry.getEffectiveColumns()).toBe(5);
    });

    it('recalculates columns dynamically when sidebar expands or collapses', () => {
      const feed = document.createElement('shreddit-feed');
      let currentWidth = 1600; // Sidebar collapsed: fits 5 columns (1612 / 292 = 5.5)
      feed.getBoundingClientRect = () => ({
        width: currentWidth,
        height: 2000,
        top: 0,
        right: currentWidth,
        bottom: 2000,
        left: 0,
        x: 0,
        y: 0,
        toJSON: () => ({}),
      });
      document.body.append(feed);

      window.RedditPro.Settings.get = () => ({
        columns: '8',
        autoFit: true,
        masonry: true,
        minCardWidth: 280,
        maxColumns: 8,
        columnGap: 12,
      });

      // Initial state
      window.RedditPro.Masonry.observeFeedContainer();
      expect(window.RedditPro.Masonry.getEffectiveColumns()).toBe(5);

      // Simulate sidebar expands (takes 280px from feed -> width becomes 1150px)
      currentWidth = 1150; // (1162 / 292) = 3.97 -> 3 columns
      window.RedditPro.Masonry.updateColumnsForContainer(currentWidth);
      expect(window.RedditPro.Masonry.getEffectiveColumns()).toBe(3);
      expect(document.body.getAttribute('data-reddit-grid-cols')).toBe('3');

      // Simulate sidebar collapses back (width becomes 1800px -> 6 columns)
      currentWidth = 1800; // (1812 / 292) = 6.2 -> 6 columns
      window.RedditPro.Masonry.updateColumnsForContainer(currentWidth);
      expect(window.RedditPro.Masonry.getEffectiveColumns()).toBe(6);
      expect(document.body.getAttribute('data-reddit-grid-cols')).toBe('6');
    });

    it('provides controlled layout diagnostics when enabled', () => {
      window.__RP_DEBUG = true;
      const feed = document.createElement('shreddit-feed');
      document.body.append(feed);

      const info = window.RedditPro.Diagnostics.checkLayout(feed);
      expect(info).not.toBeNull();
      expect(info).toHaveProperty('containerWidth');
      expect(info).toHaveProperty('calculatedColumnCount');
      window.__RP_DEBUG = false;
    });

    it('observes sidebar and updates --reddit-sidebar-width dynamically', () => {
      const sidebar = document.createElement('div');
      sidebar.id = 'left-sidebar-container';
      sidebar.getBoundingClientRect = () => ({
        width: 56,
        height: 800,
        top: 0,
        right: 56,
        bottom: 800,
        left: 0,
        x: 0,
        y: 0,
        toJSON: () => ({}),
      });
      document.body.append(sidebar);

      window.RedditPro.Settings.get = () => ({
        columns: '4',
        hideSidebar: false,
      });

      window.RedditPro.Masonry.observeSidebarContainer();
      expect(document.body.style.getPropertyValue('--reddit-sidebar-width')).toBe('56px');

      // Expand sidebar
      sidebar.getBoundingClientRect = () => ({
        width: 272,
        height: 800,
        top: 0,
        right: 272,
        bottom: 800,
        left: 0,
        x: 0,
        y: 0,
        toJSON: () => ({}),
      });
      window.RedditPro.Masonry.observeSidebarContainer();
      expect(document.body.style.getPropertyValue('--reddit-sidebar-width')).toBe('272px');

      // Hide sidebar setting
      window.RedditPro.Settings.get = () => ({
        columns: '4',
        hideSidebar: true,
      });
      window.RedditPro.Masonry.observeSidebarContainer();
      expect(document.body.style.getPropertyValue('--reddit-sidebar-width')).toBe('0px');
    });

    it('protects already stable cards from being re-measured or shifted', () => {
      const { tracker, card } = makeGrid();
      tracker.setAttribute('data-rg-stable', '1');
      tracker.setAttribute('data-rg-span', '45');
      tracker.style.setProperty('grid-row-end', 'span 45', 'important');

      // Calling processCard without force should respect stability
      window.RedditPro.Masonry.processCard(card, false);
      expect(tracker.getAttribute('data-rg-span')).toBe('45');
      expect(tracker.style.gridRowEnd).toBe('span 45');
    });

    it('processes only new unmeasured posts in a batch leaving stable posts untouched', () => {
      const { grid, tracker: stableTracker } = makeGrid();
      stableTracker.setAttribute('data-rg-stable', '1');
      stableTracker.setAttribute('data-rg-span', '50');
      stableTracker.style.setProperty('grid-row-end', 'span 50', 'important');

      const batch = document.createElement('faceplate-batch');
      const newTracker = document.createElement('faceplate-tracker');
      const newCard = document.createElement('shreddit-post');
      newCard.getBoundingClientRect = () => ({
        width: 160,
        height: 300,
        top: 0,
        right: 160,
        bottom: 300,
        left: 0,
        x: 0,
        y: 0,
        toJSON: () => ({}),
      });
      newTracker.append(newCard);
      batch.append(newTracker);
      grid.append(batch);

      window.RedditPro.Masonry.processBatch(batch);
      runFrames();

      // Stable post is 100% untouched
      expect(stableTracker.getAttribute('data-rg-span')).toBe('50');
      expect(stableTracker.style.gridRowEnd).toBe('span 50');

      // New post receives its span
      expect(newTracker.getAttribute('data-rg-span')).toBe('29');
      expect(newTracker.getAttribute('data-rg-stable')).toBe('1');
    });

    it('pre-allocates row spans using aspect ratio to eliminate layout shift', () => {
      const grid = document.createElement('div');
      grid.style.display = 'grid';
      grid.style.gridTemplateColumns = '300px 300px';
      grid.style.rowGap = '10px';
      document.body.append(grid);

      const tracker = document.createElement('faceplate-tracker');
      const card = document.createElement('shreddit-post');
      card.style.setProperty('--card-aspect-ratio', '1.5');
      card.getBoundingClientRect = () => ({
        width: 300,
        height: 60, // Image not yet loaded, rect is tiny
        top: 0,
        right: 300,
        bottom: 60,
        left: 0,
        x: 0,
        y: 0,
        toJSON: () => ({}),
      });
      tracker.append(card);
      grid.append(tracker);

      window.RedditPro.Masonry.processCard(card);

      // Estimated height: 300 / 1.5 + 124 = 324px. Span: ceil((324 + 10) / 11) = 31
      expect(parseInt(tracker.getAttribute('data-rg-span'), 10)).toBeGreaterThan(20);
      expect(tracker.style.gridRowEnd).toMatch(/^span \d+$/);
    });

    it('verifies CSS rules enforce header z-index clearance above cards and content', () => {
      const layoutCss = fs.readFileSync(
        path.resolve(process.cwd(), 'content/styles/layout.css'),
        'utf8'
      );
      const cardsCss = fs.readFileSync(
        path.resolve(process.cwd(), 'content/styles/cards.css'),
        'utf8'
      );

      // Topbar clearance rule
      expect(layoutCss).toMatch(/reddit-header-large[\s\S]*?z-index:\s*100\s*!important/);
      expect(layoutCss).toMatch(/shreddit-app > header[\s\S]*?z-index:\s*100\s*!important/);
      expect(layoutCss).toMatch(/reddit-header-large[\s\S]*?grid-column:\s*1\s*\/\s*-1\s*!important/);
      expect(layoutCss).toMatch(/shreddit-app\s*\{[\s\S]*?padding-top:\s*0\s*!important/);
      expect(layoutCss).toMatch(/faceplate-partial\s*\{[\s\S]*?display:\s*contents\s*!important/);

      // Card stacking isolation rule
      expect(cardsCss).toMatch(/shreddit-post[\s\S]*?isolation:\s*isolate\s*!important/);

      // Main content wrapper stacking containment
      expect(layoutCss).toMatch(/z-index:\s*1\s*!important/);
    });
  });

  describe('JS-Driven 2D Masonry Engine & Shortest-Column Placement', () => {
    it('tracks 2D coordinates and places cards into the shortest column', () => {
      const feed = document.createElement('shreddit-feed');
      feed.style.display = 'grid';
      feed.style.gridTemplateColumns = '300px 300px 300px';
      feed.style.columnGap = '12px';
      feed.style.rowGap = '12px';
      feed.getBoundingClientRect = () => ({
        width: 924,
        height: 1000,
        top: 0,
        right: 924,
        bottom: 1000,
        left: 0,
        x: 0,
        y: 0,
        toJSON: () => ({}),
      });
      document.body.append(feed);

      window.RedditPro.Settings.get = () => ({
        columns: '3',
        masonry: true,
        columnGap: 12,
        rowGap: 12,
      });

      window.RedditPro.Masonry.observeFeedContainer();

      const geom = window.RedditPro.Masonry.getGeometry();
      expect(geom.columns).toBe(3);

      // Card 1: 400px -> Col 0
      const card1 = document.createElement('shreddit-post');
      const tracker1 = document.createElement('faceplate-tracker');
      tracker1.append(card1);
      feed.append(tracker1);
      card1.getBoundingClientRect = () => ({
        width: 300,
        height: 400,
        top: 0,
        right: 300,
        bottom: 400,
        left: 0,
        x: 0,
        y: 0,
        toJSON: () => ({}),
      });
      window.RedditPro.Masonry.processCard(card1);
      runFrames();

      expect(tracker1.getAttribute('data-rg-col')).toBe('0');
      expect(tracker1.style.getPropertyValue('--rg-x')).toBe('0px');
      expect(tracker1.style.getPropertyValue('--rg-y')).toBe('0px');

      // Card 2: 200px -> Col 1
      const card2 = document.createElement('shreddit-post');
      const tracker2 = document.createElement('faceplate-tracker');
      tracker2.append(card2);
      feed.append(tracker2);
      card2.getBoundingClientRect = () => ({
        width: 300,
        height: 200,
        top: 0,
        right: 300,
        bottom: 200,
        left: 0,
        x: 0,
        y: 0,
        toJSON: () => ({}),
      });
      window.RedditPro.Masonry.processCard(card2);
      runFrames();

      expect(tracker2.getAttribute('data-rg-col')).toBe('1');
      expect(tracker2.style.getPropertyValue('--rg-x')).toBe('312px');
      expect(tracker2.style.getPropertyValue('--rg-y')).toBe('0px');

      // Card 3: 300px -> Col 2
      const card3 = document.createElement('shreddit-post');
      const tracker3 = document.createElement('faceplate-tracker');
      tracker3.append(card3);
      feed.append(tracker3);
      card3.getBoundingClientRect = () => ({
        width: 300,
        height: 300,
        top: 0,
        right: 300,
        bottom: 300,
        left: 0,
        x: 0,
        y: 0,
        toJSON: () => ({}),
      });
      window.RedditPro.Masonry.processCard(card3);
      runFrames();

      expect(tracker3.getAttribute('data-rg-col')).toBe('2');

      // Card 4: 150px -> Shortest column is Col 1 (height 200 vs Col 0: 400, Col 2: 300)
      const card4 = document.createElement('shreddit-post');
      const tracker4 = document.createElement('faceplate-tracker');
      tracker4.append(card4);
      feed.append(tracker4);
      card4.getBoundingClientRect = () => ({
        width: 300,
        height: 150,
        top: 0,
        right: 300,
        bottom: 150,
        left: 0,
        x: 0,
        y: 0,
        toJSON: () => ({}),
      });
      window.RedditPro.Masonry.processCard(card4);
      runFrames();

      // Card 4 must be placed into column 1 at Y = 200 + 12 = 212px!
      expect(tracker4.getAttribute('data-rg-col')).toBe('1');
      expect(tracker4.style.getPropertyValue('--rg-x')).toBe('312px');
      expect(tracker4.style.getPropertyValue('--rg-y')).toBe('212px');
      expect(tracker1.style.getPropertyValue('grid-column-start')).toBe('1');
      expect(tracker2.style.getPropertyValue('grid-column-start')).toBe('2');
      expect(tracker3.style.getPropertyValue('grid-column-start')).toBe('3');
      expect(tracker4.style.getPropertyValue('grid-column-start')).toBe('2');
    });

    it('synchronizes baselines across all columns when a full-width break node is placed', () => {
      const feed = document.createElement('shreddit-feed');
      feed.style.display = 'grid';
      feed.style.gridTemplateColumns = '300px 300px';
      feed.getBoundingClientRect = () => ({
        width: 612,
        height: 800,
        top: 0,
        right: 612,
        bottom: 800,
        left: 0,
        x: 0,
        y: 0,
        toJSON: () => ({}),
      });
      document.body.append(feed);

      window.RedditPro.Settings.get = () => ({
        columns: '2',
        masonry: true,
        columnGap: 12,
        rowGap: 12,
      });

      window.RedditPro.Masonry.observeFeedContainer();

      // Simulate a full-width header
      const header = document.createElement('shreddit-feed-header');
      header.getBoundingClientRect = () => ({
        width: 612,
        height: 100,
        top: 0,
        right: 612,
        bottom: 100,
        left: 0,
        x: 0,
        y: 0,
        toJSON: () => ({}),
      });
      feed.append(header);

      window.RedditPro.Masonry.sweepNew();
      runFrames();

      expect(header.getAttribute('data-rg-break')).toBe('1');
      expect(header.style.gridColumn).toBe('1 / -1');

      // Subsequent card starts below header (100 + 12 = 112px)
      const card = document.createElement('shreddit-post');
      const tracker = document.createElement('faceplate-tracker');
      tracker.append(card);
      feed.append(tracker);
      card.getBoundingClientRect = () => ({
        width: 300,
        height: 200,
        top: 0,
        right: 300,
        bottom: 200,
        left: 0,
        x: 0,
        y: 0,
        toJSON: () => ({}),
      });
      window.RedditPro.Masonry.processCard(card);
      runFrames();

      expect(tracker.style.getPropertyValue('--rg-y')).toBe('112px');
    });

    it('anchors the infinite scroll sentinel below the highest column baseline', () => {
      const feed = document.createElement('shreddit-feed');
      feed.style.display = 'grid';
      feed.style.gridTemplateColumns = '300px 300px';
      document.body.append(feed);

      const sentinel = document.createElement('faceplate-partial');
      sentinel.setAttribute('src', '/feeds/home?after=t3_xyz');
      feed.append(sentinel);

      const card = document.createElement('shreddit-post');
      const tracker = document.createElement('faceplate-tracker');
      tracker.append(card);
      feed.append(tracker);
      card.getBoundingClientRect = () => ({
        width: 300,
        height: 350,
        top: 0,
        right: 300,
        bottom: 350,
        left: 0,
        x: 0,
        y: 0,
        toJSON: () => ({}),
      });

      window.RedditPro.Masonry.processCard(card);
      runFrames();

      expect(sentinel.getAttribute('data-rg-sentinel')).toBe('1');
      expect(sentinel.style.getPropertyValue('--rg-sentinel-y')).toMatch(/^\d+px$/);
    });

    it('neutralizes spent sentinels and prevents full-width grid breaks across batches', () => {
      const feed = document.createElement('shreddit-feed');
      feed.style.display = 'grid';
      feed.style.gridTemplateColumns = '300px 300px';
      feed.getBoundingClientRect = () => ({
        width: 612,
        height: 1200,
        top: 0,
        left: 0,
        right: 612,
        bottom: 1200,
        x: 0,
        y: 0,
        toJSON: () => ({}),
      });
      document.body.append(feed);

      window.RedditPro.Settings.get = () => ({
        columns: '2',
        masonry: true,
        columnGap: 12,
        rowGap: 12,
      });
      window.RedditPro.Masonry.observeFeedContainer();

      // Batch 1: card1 + sentinel1
      const card1 = document.createElement('shreddit-post');
      const tracker1 = document.createElement('faceplate-tracker');
      tracker1.append(card1);
      feed.append(tracker1);
      card1.getBoundingClientRect = () => ({
        width: 300,
        height: 400,
        top: 0,
        right: 300,
        bottom: 400,
        left: 0,
        x: 0,
        y: 0,
        toJSON: () => ({}),
      });

      const sentinel1 = document.createElement('faceplate-partial');
      sentinel1.setAttribute('src', '/feeds/home?after=t3_batch1');
      feed.append(sentinel1);

      window.RedditPro.Masonry.processCard(card1);
      runFrames();

      expect(sentinel1.getAttribute('data-rg-sentinel')).toBe('1');

      // Batch 2 arrives: card2 + sentinel2
      const card2 = document.createElement('shreddit-post');
      const tracker2 = document.createElement('faceplate-tracker');
      tracker2.append(card2);
      feed.append(tracker2);
      card2.getBoundingClientRect = () => ({
        width: 300,
        height: 200,
        top: 0,
        right: 300,
        bottom: 200,
        left: 0,
        x: 0,
        y: 0,
        toJSON: () => ({}),
      });

      const sentinel2 = document.createElement('faceplate-partial');
      sentinel2.setAttribute('src', '/feeds/home?after=t3_batch2');
      feed.append(sentinel2);

      window.RedditPro.Masonry.processCard(card2);
      runFrames();

      // Sentinel 1 must be marked spent and hidden so it never forces a row barrier
      expect(sentinel1.hasAttribute('data-rg-sentinel')).toBe(false);
      expect(sentinel1.getAttribute('data-rg-spent-sentinel')).toBe('1');
      expect(sentinel1.style.display).toBe('none');

      // Sentinel 2 is now the active sentinel
      expect(sentinel2.getAttribute('data-rg-sentinel')).toBe('1');

      // Card 2 must be placed in column 1 (the shortest column from Batch 1)
      expect(tracker2.getAttribute('data-rg-col')).toBe('1');
      expect(tracker2.style.getPropertyValue('grid-column-start')).toBe('2');
    });

    it('does not wipe geometry or column heights when container width changes without changing column count', () => {
      const feed = document.createElement('shreddit-feed');
      feed.style.display = 'grid';
      feed.style.gridTemplateColumns = 'repeat(2, 1fr)';
      document.body.append(feed);

      feed.getBoundingClientRect = () => ({
        width: 612,
        height: 800,
        top: 0,
        right: 612,
        bottom: 800,
        left: 0,
        x: 0,
        y: 0,
        toJSON: () => ({}),
      });

      window.RedditPro.Masonry.observeFeedContainer();

      const card = document.createElement('shreddit-post');
      const tracker = document.createElement('faceplate-tracker');
      tracker.append(card);
      feed.append(tracker);
      card.getBoundingClientRect = () => ({
        width: 300,
        height: 400,
        top: 0,
        right: 300,
        bottom: 400,
        left: 0,
        x: 0,
        y: 0,
        toJSON: () => ({}),
      });

      window.RedditPro.Masonry.processCard(card);
      runFrames();

      const metricsBefore = window.RedditPro.Diagnostics.getLayoutMetrics();
      expect(metricsBefore.maxHeight).toBeGreaterThan(0);

      // Width shifts slightly by 10px (e.g. scrollbar appearing or minor reflow), columns remain 2
      window.RedditPro.Masonry.updateColumnsForContainer(602);

      const metricsAfter = window.RedditPro.Diagnostics.getLayoutMetrics();
      // Height must be preserved and not wiped to 0
      expect(metricsAfter.maxHeight).toBe(metricsBefore.maxHeight);
    });

    it('provides layout quality metrics in telemetry', () => {
      const metrics = window.RedditPro.Diagnostics.getLayoutMetrics();
      expect(metrics).toHaveProperty('columns');
      expect(metrics).toHaveProperty('colHeights');
      expect(metrics).toHaveProperty('maxHeight');
      expect(metrics).toHaveProperty('balanceRatio');
    });

    it('locks already loaded posts to their columns without shifting and fits new incoming posts into the shortest column', () => {
      const feed = document.createElement('shreddit-feed');
      feed.style.display = 'grid';
      feed.style.gridTemplateColumns = 'repeat(2, 1fr)';
      document.body.append(feed);

      feed.getBoundingClientRect = () => ({
        width: 612,
        height: 1000,
        top: 0,
        right: 612,
        bottom: 1000,
        left: 0,
        x: 0,
        y: 0,
        toJSON: () => ({}),
      });

      window.RedditPro.Masonry.observeFeedContainer();

      // Card 1 in Col 0 (height 200)
      const card1 = document.createElement('shreddit-post');
      const tracker1 = document.createElement('faceplate-tracker');
      tracker1.append(card1);
      feed.append(tracker1);
      card1.getBoundingClientRect = () => ({
        width: 300,
        height: 200,
        top: 0,
        right: 300,
        bottom: 200,
        left: 0,
        x: 0,
        y: 0,
        toJSON: () => ({}),
      });

      // Card 2 in Col 1 (height 200 initially)
      const card2 = document.createElement('shreddit-post');
      const tracker2 = document.createElement('faceplate-tracker');
      tracker2.append(card2);
      feed.append(tracker2);
      card2.getBoundingClientRect = () => ({
        width: 300,
        height: 200,
        top: 0,
        right: 300,
        bottom: 200,
        left: 0,
        x: 0,
        y: 0,
        toJSON: () => ({}),
      });

      // Card 3 downstream in Col 0 (height 200)
      const card3 = document.createElement('shreddit-post');
      const tracker3 = document.createElement('faceplate-tracker');
      tracker3.append(card3);
      feed.append(tracker3);
      card3.getBoundingClientRect = () => ({
        width: 300,
        height: 200,
        top: 1200,
        right: 300,
        bottom: 1400,
        left: 0,
        x: 0,
        y: 1200,
        toJSON: () => ({}),
      });

      window.RedditPro.Masonry.processCard(card1);
      window.RedditPro.Masonry.processCard(card2);
      window.RedditPro.Masonry.processCard(card3);
      runFrames();

      expect(tracker1.getAttribute('data-rg-col')).toBe('0');
      expect(tracker2.getAttribute('data-rg-col')).toBe('1');
      expect(tracker3.getAttribute('data-rg-col')).toBe('0');

      // Card 1 expands massively (e.g. high-resolution image loaded) to 800px!
      card1.getBoundingClientRect = () => ({
        width: 300,
        height: 800,
        top: 0,
        right: 300,
        bottom: 800,
        left: 0,
        x: 0,
        y: 0,
        toJSON: () => ({}),
      });

      // Recalculate card 1 and flush frames
      window.RedditPro.Masonry.recalculateCard(card1);
      runFrames();

      // Trigger autoAdjustAndFillGaps
      window.RedditPro.Masonry.autoAdjustAndFillGaps(feed);

      // Already loaded cards MUST NEVER shift or rearrange to another column
      expect(tracker1.getAttribute('data-rg-col')).toBe('0');
      expect(tracker2.getAttribute('data-rg-col')).toBe('1');
      expect(tracker3.getAttribute('data-rg-col')).toBe('0');
      expect(tracker3.style.getPropertyValue('grid-column-start')).toBe('1');

      // Now new incoming post arrives as user scrolls (card 4)
      const card4 = document.createElement('shreddit-post');
      const tracker4 = document.createElement('faceplate-tracker');
      tracker4.append(card4);
      feed.append(tracker4);
      card4.getBoundingClientRect = () => ({
        width: 300,
        height: 200,
        top: 1400,
        right: 300,
        bottom: 1600,
        left: 0,
        x: 0,
        y: 1400,
        toJSON: () => ({}),
      });

      window.RedditPro.Masonry.processCard(card4);
      runFrames();

      // Card 4 must fit into the shortest column (Col 1, since Col 0 is ~1000px and Col 1 is ~200px)
      expect(tracker4.getAttribute('data-rg-col')).toBe('1');
      expect(tracker4.style.getPropertyValue('grid-column-start')).toBe('2');

      // Old loaded posts still never shifted
      expect(tracker1.getAttribute('data-rg-col')).toBe('0');
      expect(tracker2.getAttribute('data-rg-col')).toBe('1');
      expect(tracker3.getAttribute('data-rg-col')).toBe('0');
    });

    it('neutralizes zero-height elements and styles in-feed recommendation widgets as single-column cards', () => {
      const feed = document.createElement('shreddit-feed');
      feed.style.display = 'grid';
      feed.style.gridTemplateColumns = 'repeat(3, 1fr)';
      document.body.append(feed);

      feed.getBoundingClientRect = () => ({
        width: 900,
        height: 800,
        top: 0,
        right: 900,
        bottom: 800,
        left: 0,
        x: 0,
        y: 0,
        toJSON: () => ({}),
      });

      window.RedditPro.Masonry.observeFeedContainer();

      // In-feed recommendations widget
      const recWidget = document.createElement('community-recommendations');
      recWidget.getBoundingClientRect = () => ({
        width: 300,
        height: 250,
        top: 400,
        right: 300,
        bottom: 650,
        left: 0,
        x: 0,
        y: 400,
        toJSON: () => ({}),
      });
      feed.append(recWidget);

      // Empty hidden separator
      const emptyDiv = document.createElement('div');
      emptyDiv.getBoundingClientRect = () => ({
        width: 0,
        height: 0,
        top: 0,
        right: 0,
        bottom: 0,
        left: 0,
        x: 0,
        y: 0,
        toJSON: () => ({}),
      });
      feed.append(emptyDiv);

      window.RedditPro.Masonry.autoAdjustAndFillGaps(feed);

      // Recommendation widget must span 1 column, NOT break full grid width
      expect(recWidget.style.getPropertyValue('grid-column')).toBe('span 1');

      // Empty div must NOT hold 1 / -1 grid column
      expect(emptyDiv.style.getPropertyValue('grid-column')).not.toBe('1 / -1');
    });

    it('assigns explicit grid-row-start to prevent auto-placement gaps and packs cards tightly in columns', () => {
      const feed = document.createElement('shreddit-feed');
      feed.style.display = 'grid';
      feed.style.gridTemplateColumns = 'repeat(2, 1fr)';
      document.body.append(feed);

      feed.getBoundingClientRect = () => ({
        width: 612,
        height: 1000,
        top: 0,
        right: 612,
        bottom: 1000,
        left: 0,
        x: 0,
        y: 0,
        toJSON: () => ({}),
      });

      window.RedditPro.Masonry.observeFeedContainer();

      // Card 1 in Col 0: 200px tall (span 17)
      const card1 = document.createElement('shreddit-post');
      const tracker1 = document.createElement('faceplate-tracker');
      tracker1.append(card1);
      feed.append(tracker1);
      card1.getBoundingClientRect = () => ({
        width: 300,
        height: 200,
        top: 0,
        right: 300,
        bottom: 200,
        left: 0,
        x: 0,
        y: 0,
        toJSON: () => ({}),
      });

      // Card 2 in Col 1: 600px tall (span 48)
      const card2 = document.createElement('shreddit-post');
      const tracker2 = document.createElement('faceplate-tracker');
      tracker2.append(card2);
      feed.append(tracker2);
      card2.getBoundingClientRect = () => ({
        width: 300,
        height: 600,
        top: 0,
        right: 300,
        bottom: 600,
        left: 0,
        x: 0,
        y: 0,
        toJSON: () => ({}),
      });

      // Card 3 in Col 0: 150px tall
      const card3 = document.createElement('shreddit-post');
      const tracker3 = document.createElement('faceplate-tracker');
      tracker3.append(card3);
      feed.append(tracker3);
      card3.getBoundingClientRect = () => ({
        width: 300,
        height: 150,
        top: 0,
        right: 300,
        bottom: 150,
        left: 0,
        x: 0,
        y: 0,
        toJSON: () => ({}),
      });

      window.RedditPro.Masonry.processCard(card1);
      window.RedditPro.Masonry.processCard(card2);
      window.RedditPro.Masonry.processCard(card3);
      runFrames();

      // Card 1 in Col 0 starts at track 1
      expect(tracker1.getAttribute('data-rg-col')).toBe('0');
      expect(tracker1.style.getPropertyValue('grid-column-start')).toBe('1');
      expect(tracker1.style.getPropertyValue('grid-row-start')).toBe('1');
      const span1 = parseInt(tracker1.getAttribute('data-rg-span'), 10);

      // Card 2 in Col 1 starts at track 1
      expect(tracker2.getAttribute('data-rg-col')).toBe('1');
      expect(tracker2.style.getPropertyValue('grid-column-start')).toBe('2');
      expect(tracker2.style.getPropertyValue('grid-row-start')).toBe('1');

      // Card 3 in Col 0 MUST start at exactly (1 + span1) — NOT jumping down to match Card 2!
      expect(tracker3.getAttribute('data-rg-col')).toBe('0');
      expect(tracker3.style.getPropertyValue('grid-column-start')).toBe('1');
      expect(tracker3.style.getPropertyValue('grid-row-start')).toBe(String(1 + span1));
      expect(parseInt(tracker3.style.getPropertyValue('grid-row-start'), 10)).toBeLessThan(
        parseInt(tracker2.getAttribute('data-rg-span'), 10)
      );
    });

    it('enforces monotonic non-decreasing min-height on feed container during dynamic mutations', () => {
      const feed = document.createElement('shreddit-feed');
      feed.style.display = 'grid';
      feed.style.gridTemplateColumns = 'repeat(2, 1fr)';
      document.body.append(feed);

      feed.getBoundingClientRect = () => ({
        width: 612,
        height: 800,
        top: 0,
        right: 612,
        bottom: 800,
        left: 0,
        x: 0,
        y: 0,
        toJSON: () => ({}),
      });

      window.RedditPro.Masonry.observeFeedContainer();

      const card1 = document.createElement('shreddit-post');
      const tracker1 = document.createElement('faceplate-tracker');
      tracker1.append(card1);
      feed.append(tracker1);
      card1.getBoundingClientRect = () => ({
        width: 300,
        height: 500,
        top: 0,
        right: 300,
        bottom: 500,
        left: 0,
        x: 0,
        y: 0,
        toJSON: () => ({}),
      });

      window.RedditPro.Masonry.processCard(card1);
      runFrames();

      const initialMinHeight = parseInt(feed.style.minHeight, 10);
      expect(initialMinHeight).toBeGreaterThan(450);

      // Trigger auto adjust; min-height must never shrink below initial
      window.RedditPro.Masonry.autoAdjustAndFillGaps(feed);
      const afterMinHeight = parseInt(feed.style.minHeight, 10);
      expect(afterMinHeight).toBeGreaterThanOrEqual(initialMinHeight);
    });
  });

  describe('Persistent Placement Registry, Append-Only Allocation & Column-Isolated Downstream Shift', () => {
    it('guarantees 100% frozen coordinates for 100 posts placed across 20 infinite-scroll batches', () => {
      const feed = document.createElement('shreddit-feed');
      feed.style.display = 'grid';
      feed.style.gridTemplateColumns = 'repeat(4, 1fr)';
      document.body.append(feed);

      feed.getBoundingClientRect = () => ({
        width: 1200,
        height: 2000,
        top: 0,
        right: 1200,
        bottom: 2000,
        left: 0,
        x: 0,
        y: 0,
        toJSON: () => ({}),
      });

      window.RedditPro.Settings.get = () => ({
        columns: '4',
        masonry: true,
        columnGap: 12,
        rowGap: 12,
      });

      window.RedditPro.Masonry.observeFeedContainer();

      const placedCards = [];
      const coordinateHistory = new Map();

      // Simulate 20 successive batches of 5 posts each (100 posts total)
      for (let batchIdx = 0; batchIdx < 20; batchIdx++) {
        const batch = document.createElement('faceplate-batch');
        feed.append(batch);

        for (let postIdx = 0; postIdx < 5; postIdx++) {
          const globalIdx = batchIdx * 5 + postIdx;
          const card = document.createElement('shreddit-post');
          card.id = `post-${globalIdx}`;
          const tracker = document.createElement('faceplate-tracker');
          tracker.id = `tracker-${globalIdx}`;
          tracker.append(card);
          batch.append(tracker);

          // Variable heights (150px to 450px)
          const cardHeight = 150 + ((globalIdx * 37) % 300);
          card.getBoundingClientRect = () => ({
            width: 291,
            height: cardHeight,
            top: 0,
            right: 291,
            bottom: cardHeight,
            left: 0,
            x: 0,
            y: 0,
            toJSON: () => ({}),
          });

          placedCards.push({ card, tracker, id: card.id, height: cardHeight });
        }

        window.RedditPro.Masonry.processBatch(batch);
        runFrames();

        // Snapshot coordinates of newly placed cards in this batch
        for (let postIdx = 0; postIdx < 5; postIdx++) {
          const globalIdx = batchIdx * 5 + postIdx;
          const { tracker, id } = placedCards[globalIdx];
          const x = tracker.style.getPropertyValue('--rg-x');
          const y = tracker.style.getPropertyValue('--rg-y');
          const col = tracker.getAttribute('data-rg-col');
          const track = tracker.getAttribute('data-rg-track');
          expect(x).toBeTruthy();
          expect(y).toBeTruthy();
          expect(col).toBeTruthy();
          coordinateHistory.set(id, { x, y, col, track });
        }

        // VERIFY IMMUTABILITY:
        // Every card placed in any previous batch MUST maintain identical coordinates!
        for (let prevIdx = 0; prevIdx < batchIdx * 5; prevIdx++) {
          const { tracker, id } = placedCards[prevIdx];
          const recorded = coordinateHistory.get(id);
          expect(tracker.style.getPropertyValue('--rg-x')).toBe(recorded.x);
          expect(tracker.style.getPropertyValue('--rg-y')).toBe(recorded.y);
          expect(tracker.getAttribute('data-rg-col')).toBe(recorded.col);
          expect(tracker.getAttribute('data-rg-track')).toBe(recorded.track);
        }
      }

      expect(coordinateHistory.size).toBe(100);
      const metrics = window.RedditPro.Diagnostics.getLayoutMetrics();
      expect(metrics.columns).toBe(4);
      expect(metrics.colHeights.length).toBe(4);
      expect(metrics.balanceRatio).toBeGreaterThan(0.85); // Well-balanced masonry!
    });

    it('isolates downstream shifts strictly to the mutated column without affecting other columns or upstream cards', () => {
      const feed = document.createElement('shreddit-feed');
      feed.style.display = 'grid';
      feed.style.gridTemplateColumns = 'repeat(3, 1fr)';
      document.body.append(feed);

      feed.getBoundingClientRect = () => ({
        width: 924,
        height: 1000,
        top: 0,
        right: 924,
        bottom: 1000,
        left: 0,
        x: 0,
        y: 0,
        toJSON: () => ({}),
      });

      window.RedditPro.Settings.get = () => ({
        columns: '3',
        masonry: true,
        columnGap: 12,
        rowGap: 12,
      });

      window.RedditPro.Masonry.observeFeedContainer();

      // Create 3 cards in each of the 3 columns (9 cards total)
      // Col 0: card-0 (200px), card-3 (200px), card-6 (200px)
      // Col 1: card-1 (200px), card-4 (200px), card-7 (200px)
      // Col 2: card-2 (200px), card-5 (200px), card-8 (200px)
      const allTrackers = [];
      const allCards = [];

      for (let i = 0; i < 9; i++) {
        const card = document.createElement('shreddit-post');
        card.id = `col-card-${i}`;
        const tracker = document.createElement('faceplate-tracker');
        tracker.id = `col-tracker-${i}`;
        tracker.append(card);
        feed.append(tracker);

        card.getBoundingClientRect = () => ({
          width: 300,
          height: 200,
          top: 0,
          right: 300,
          bottom: 200,
          left: 0,
          x: 0,
          y: 0,
          toJSON: () => ({}),
        });

        allCards.push(card);
        allTrackers.push(tracker);
        window.RedditPro.Masonry.processCard(card);
      }
      runFrames();

      // Verify initial column assignments
      expect(allTrackers[0].getAttribute('data-rg-col')).toBe('0');
      expect(allTrackers[1].getAttribute('data-rg-col')).toBe('1');
      expect(allTrackers[2].getAttribute('data-rg-col')).toBe('2');
      expect(allTrackers[3].getAttribute('data-rg-col')).toBe('0');
      expect(allTrackers[4].getAttribute('data-rg-col')).toBe('1');
      expect(allTrackers[5].getAttribute('data-rg-col')).toBe('2');
      expect(allTrackers[6].getAttribute('data-rg-col')).toBe('0');
      expect(allTrackers[7].getAttribute('data-rg-col')).toBe('1');
      expect(allTrackers[8].getAttribute('data-rg-col')).toBe('2');

      const col1YBefore = [
        allTrackers[1].style.getPropertyValue('--rg-y'),
        allTrackers[4].style.getPropertyValue('--rg-y'),
        allTrackers[7].style.getPropertyValue('--rg-y'),
      ];
      const col2YBefore = [
        allTrackers[2].style.getPropertyValue('--rg-y'),
        allTrackers[5].style.getPropertyValue('--rg-y'),
        allTrackers[8].style.getPropertyValue('--rg-y'),
      ];

      const card3YBefore = parseInt(allTrackers[3].style.getPropertyValue('--rg-y'), 10);
      const card6YBefore = parseInt(allTrackers[6].style.getPropertyValue('--rg-y'), 10);

      // Mutate Card 3 in Column 0: grows by 300px (from 200px to 500px)
      allCards[3].getBoundingClientRect = () => ({
        width: 300,
        height: 500,
        top: 0,
        right: 300,
        bottom: 500,
        left: 0,
        x: 0,
        y: 0,
        toJSON: () => ({}),
      });

      window.RedditPro.Masonry.recalculateCard(allCards[3]);
      runFrames();

      // 1. Upstream Card 0 in Column 0 must remain 100% frozen
      expect(allTrackers[0].style.getPropertyValue('--rg-y')).toBe('0px');

      // 2. Mutated Card 3 retains its original Y position
      expect(parseInt(allTrackers[3].style.getPropertyValue('--rg-y'), 10)).toBe(card3YBefore);

      // 3. Downstream Card 6 in Column 0 must shift down by exactly 300px!
      const card6YAfter = parseInt(allTrackers[6].style.getPropertyValue('--rg-y'), 10);
      expect(card6YAfter).toBe(card6YBefore + 300);

      // 4. Cards in Column 1 and Column 2 MUST BE 100% UNTOUCHED!
      expect(allTrackers[1].style.getPropertyValue('--rg-y')).toBe(col1YBefore[0]);
      expect(allTrackers[4].style.getPropertyValue('--rg-y')).toBe(col1YBefore[1]);
      expect(allTrackers[7].style.getPropertyValue('--rg-y')).toBe(col1YBefore[2]);

      expect(allTrackers[2].style.getPropertyValue('--rg-y')).toBe(col2YBefore[0]);
      expect(allTrackers[5].style.getPropertyValue('--rg-y')).toBe(col2YBefore[1]);
      expect(allTrackers[8].style.getPropertyValue('--rg-y')).toBe(col2YBefore[2]);
    });

    it('benchmarks pure geometry calculation of 1,000 cards in under 20ms', () => {
      const geom = window.RedditPro.Masonry.getGeometry();
      geom.reset(5, 1500, 12, 12);

      const startTime = performance.now();
      // Benchmark mathematical coordinate calculation, shortest-column selection & baseline tracking
      for (let i = 0; i < 1000; i++) {
        const fakeCard = { id: `calc-${i}`, closest: () => null };
        const height = 150 + ((i * 17) % 350);
        geom.placeCard(fakeCard, height, null, 'CONFIRMED');
      }
      const elapsed = performance.now() - startTime;

      // Pure algorithmic geometry executes in under 20ms (typically ~1-3ms)
      expect(elapsed).toBeLessThan(20);
      expect(geom.cardRecords.size).toBe(1000);
      expect(geom.getMaxHeight()).toBeGreaterThan(30000);
      expect(geom.getColumnBalanceRatio()).toBeGreaterThan(0.95);
    });

    it('benchmarks full DOM placement pipeline of 1,000 cards with documented JSDOM overhead', () => {
      const feed = document.createElement('shreddit-feed');
      feed.style.display = 'grid';
      feed.style.gridTemplateColumns = 'repeat(5, 1fr)';
      document.body.append(feed);

      feed.getBoundingClientRect = () => ({
        width: 1500,
        height: 2000,
        top: 0,
        right: 1500,
        bottom: 2000,
        left: 0,
        x: 0,
        y: 0,
        toJSON: () => ({}),
      });

      window.RedditPro.Settings.get = () => ({
        columns: '5',
        masonry: true,
        columnGap: 12,
        rowGap: 12,
      });

      window.RedditPro.Masonry.observeFeedContainer();

      const geom = window.RedditPro.Masonry.getGeometry();
      geom.reset(5, 1500, 12, 12);

      const cards = [];
      for (let i = 0; i < 1000; i++) {
        const card = document.createElement('shreddit-post');
        card.id = `bench-dom-post-${i}`;
        cards.push(card);
      }

      const startTime = performance.now();
      for (let i = 0; i < 1000; i++) {
        const height = 150 + ((i * 17) % 350);
        geom.placeCard(cards[i], height, null, 'CONFIRMED');
      }
      const elapsed = performance.now() - startTime;

      // In JSDOM, 11,000 synthetic style/attribute DOM mutations take ~250-300ms in pure Node.js
      // (in native Chromium Blink C++, this executes in < 15ms).
      // Allow up to 800ms for JSDOM variance across CI runners.
      expect(elapsed).toBeLessThan(800);
      expect(geom.cardRecords.size).toBe(1000);
      expect(geom.getMaxHeight()).toBeGreaterThan(30000);
    });

    it('provides comprehensive feed inspection and visual debug overlay with clean teardown', () => {
      const feed = document.createElement('shreddit-feed');
      feed.id = 'test-debug-feed';
      feed.style.display = 'grid';
      feed.style.gridTemplateColumns = 'repeat(3, 1fr)';
      document.body.append(feed);

      feed.getBoundingClientRect = () => ({
        width: 900,
        height: 1200,
        top: 0,
        right: 900,
        bottom: 1200,
        left: 0,
        x: 0,
        y: 0,
        toJSON: () => ({}),
      });

      window.RedditPro.Settings.get = () => ({
        columns: '3',
        masonry: true,
        columnGap: 12,
        rowGap: 12,
      });

      window.RedditPro.Masonry.observeFeedContainer();

      const card = document.createElement('shreddit-post');
      card.id = 'debug-post-1';
      const tracker = document.createElement('faceplate-tracker');
      tracker.id = 'debug-tracker-1';
      tracker.append(card);
      feed.append(tracker);
      card.getBoundingClientRect = () => ({
        width: 290,
        height: 250,
        top: 0,
        right: 290,
        bottom: 250,
        left: 0,
        x: 0,
        y: 0,
        toJSON: () => ({}),
      });

      window.RedditPro.Masonry.processCard(card);
      runFrames();

      // Test inspectFeed()
      const inspection = window.RedditPro.Masonry.inspectFeed(feed);
      expect(inspection).toHaveProperty('activeFeed');
      expect(inspection.counts.detected).toBe(1);
      expect(inspection.counts.registered).toBe(1);
      expect(inspection.counts.zeroDimension).toBe(0);
      expect(inspection.geometry.columns).toBe(3);
      expect(inspection.firstCardsSample.length).toBe(1);

      // Test enableVisualDebug()
      const enabled = window.RedditPro.Masonry.enableVisualDebug();
      expect(enabled).toBe(true);
      const overlay = document.getElementById('rg-visual-debug-overlay');
      expect(overlay).not.toBeNull();
      expect(overlay.children.length).toBe(3); // 3 columns

      // Test disableVisualDebug()
      const disabled = window.RedditPro.Masonry.disableVisualDebug();
      expect(disabled).toBe(true);
      expect(document.getElementById('rg-visual-debug-overlay')).toBeNull();
    });

    it('guarantees top headers establish uniform baseline and row 1 cards across all columns start at the exact same track without staircasing', () => {
      const feed = document.createElement('shreddit-feed');
      feed.style.display = 'grid';
      feed.style.gridTemplateColumns = 'repeat(3, 1fr)';
      feed.getBoundingClientRect = () => ({
        width: 900,
        height: 1000,
        top: 0,
        right: 900,
        bottom: 1000,
        left: 0,
        x: 0,
        y: 0,
        toJSON: () => ({}),
      });
      document.body.append(feed);

      window.RedditPro.Settings.get = () => ({
        columns: '3',
        masonry: true,
        columnGap: 12,
        rowGap: 12,
      });

      window.RedditPro.Masonry.observeFeedContainer();

      // 1. Top Header (e.g. For You / Following tabs or subreddit banner)
      const tabGroup = document.createElement('faceplate-tab-group');
      tabGroup.getBoundingClientRect = () => ({
        width: 900,
        height: 40,
        top: 0,
        right: 900,
        bottom: 40,
        left: 0,
        x: 0,
        y: 0,
        toJSON: () => ({}),
      });
      feed.append(tabGroup);

      // Process top headers to establish baseline
      window.RedditPro.Masonry.sweepNew();
      runFrames();

      const headerSpan = parseInt(tabGroup.getAttribute('data-rg-span'), 10);
      expect(tabGroup.style.gridColumn).toBe('1 / -1');
      expect(tabGroup.style.gridRowStart).toBe('1');
      expect(headerSpan).toBeGreaterThanOrEqual(1);

      // 2. Add Row 1 Cards across all 3 columns
      const cards = [];
      const trackers = [];
      for (let i = 0; i < 3; i++) {
        const card = document.createElement('shreddit-post');
        card.id = `top-row-card-${i}`;
        const tracker = document.createElement('faceplate-tracker');
        tracker.id = `top-row-tracker-${i}`;
        tracker.append(card);
        feed.append(tracker);

        card.getBoundingClientRect = () => ({
          width: 290,
          height: 250 + i * 50, // Different heights
          top: 0,
          right: 290,
          bottom: 250 + i * 50,
          left: 0,
          x: 0,
          y: 0,
          toJSON: () => ({}),
        });

        cards.push(card);
        trackers.push(tracker);
        window.RedditPro.Masonry.processCard(card);
      }
      runFrames();

      // ALL 3 cards MUST start at the exact same track (1 + headerSpan) right below the header!
      const expectedStartTrack = String(1 + headerSpan);
      expect(trackers[0].style.gridColumnStart).toBe('1');
      expect(trackers[0].style.gridRowStart).toBe(expectedStartTrack);

      expect(trackers[1].style.gridColumnStart).toBe('2');
      expect(trackers[1].style.gridRowStart).toBe(expectedStartTrack);

      expect(trackers[2].style.gridColumnStart).toBe('3');
      expect(trackers[2].style.gridRowStart).toBe(expectedStartTrack);

      // 3. Add an in-feed discovery unit and ensure it participates as single-column without breaking the grid
      const discoveryUnit = document.createElement('shreddit-subreddit-discovery-unit');
      discoveryUnit.getBoundingClientRect = () => ({
        width: 290,
        height: 180,
        top: 0,
        right: 290,
        bottom: 180,
        left: 0,
        x: 0,
        y: 0,
        toJSON: () => ({}),
      });
      feed.append(discoveryUnit);

      window.RedditPro.Masonry.sweepNew();
      runFrames();

      expect(discoveryUnit.style.gridColumn).toBe('span 1');
      expect(discoveryUnit.hasAttribute('data-rg-break')).toBe(false);
    });

    it('suppresses duplicate post elements when Reddit renders copies inside article and direct feed', () => {
      const feed = document.createElement('shreddit-feed');
      feed.style.display = 'grid';
      feed.style.gridTemplateColumns = '300px 300px 300px';
      feed.getBoundingClientRect = () => ({
        width: 900,
        height: 1000,
        top: 0,
        right: 900,
        bottom: 1000,
        left: 0,
        x: 0,
        y: 0,
        toJSON: () => ({}),
      });
      document.body.append(feed);

      window.RedditPro.Settings.get = () => ({
        columns: '3',
        masonry: true,
        columnGap: 12,
        rowGap: 12,
      });

      window.RedditPro.Masonry.observeFeedContainer();

      // Post 1: Rendered inside an SSR article wrapper
      const articleWrapper = document.createElement('article');
      const postInArticle = document.createElement('shreddit-post');
      postInArticle.id = 't3_frieren_duplicate';
      postInArticle.getBoundingClientRect = () => ({
        width: 290,
        height: 300,
        top: 0,
        right: 290,
        bottom: 300,
        left: 0,
        x: 0,
        y: 0,
        toJSON: () => ({}),
      });
      articleWrapper.append(postInArticle);
      feed.append(articleWrapper);

      // Post 1 (Duplicate copy): Rendered directly into shreddit-feed by hydration/Faceplate
      const directPost = document.createElement('shreddit-post');
      directPost.id = 't3_frieren_duplicate';
      directPost.getBoundingClientRect = () => ({
        width: 290,
        height: 300,
        top: 0,
        right: 290,
        bottom: 300,
        left: 0,
        x: 0,
        y: 0,
        toJSON: () => ({}),
      });
      feed.append(directPost);

      // Post 2: Unique post
      const uniquePost = document.createElement('shreddit-post');
      uniquePost.id = 't3_unique_post_2';
      uniquePost.getBoundingClientRect = () => ({
        width: 290,
        height: 250,
        top: 0,
        right: 290,
        bottom: 250,
        left: 0,
        x: 0,
        y: 0,
        toJSON: () => ({}),
      });
      feed.append(uniquePost);

      // Run initial sweep
      window.RedditPro.Masonry.sweepNew();
      runFrames();

      // Exactly ONE copy of t3_frieren_duplicate must be placed as canonical (the direct post)
      expect(directPost.getAttribute('data-rg-stable')).toBe('1');
      expect(directPost.style.display).not.toBe('none');

      // The duplicate nested inside article must be suppressed with display: none without being deleted
      expect(postInArticle.getAttribute('data-rg-duplicate')).toBe('true');
      expect(postInArticle.style.display).toBe('none');
      expect(articleWrapper.style.display).toBe('none');
      expect(postInArticle.isConnected).toBe(true);

      // Unique post must be placed
      expect(uniquePost.getAttribute('data-rg-stable')).toBe('1');

      // Registry must only have 2 unique records (not 3)
      const geom = window.RedditPro.Masonry.getGeometry();
      expect(geom.cardRecords.size).toBe(2);
      expect(geom.cardRecords.has('t3_frieren_duplicate')).toBe(true);
      expect(geom.cardRecords.has('t3_unique_post_2')).toBe(true);
    });

    it('suppresses duplicate posts when a duplicate arrives in a subsequent infinite scroll batch', () => {
      const feed = document.createElement('shreddit-feed');
      feed.style.display = 'grid';
      feed.style.gridTemplateColumns = '300px 300px';
      feed.getBoundingClientRect = () => ({
        width: 600,
        height: 1000,
        top: 0,
        right: 600,
        bottom: 1000,
        left: 0,
        x: 0,
        y: 0,
        toJSON: () => ({}),
      });
      document.body.append(feed);

      window.RedditPro.Settings.get = () => ({
        columns: '2',
        masonry: true,
        columnGap: 12,
        rowGap: 12,
      });

      window.RedditPro.Masonry.observeFeedContainer();

      // Batch 1: Places initial post
      const initialPost = document.createElement('shreddit-post');
      initialPost.id = 't3_batch_post_1';
      initialPost.getBoundingClientRect = () => ({
        width: 290,
        height: 200,
        top: 0,
        right: 290,
        bottom: 200,
        left: 0,
        x: 0,
        y: 0,
        toJSON: () => ({}),
      });
      feed.append(initialPost);
      window.RedditPro.Masonry.processCard(initialPost);
      runFrames();

      const initialCol = initialPost.getAttribute('data-rg-col');
      const initialTrack = initialPost.getAttribute('data-rg-track');
      expect(initialPost.getAttribute('data-rg-stable')).toBe('1');

      // Batch 2: Ingests a batch containing a duplicate of t3_batch_post_1
      const batchContainer = document.createElement('faceplate-batch');
      const duplicatePost = document.createElement('shreddit-post');
      duplicatePost.id = 't3_batch_post_1';
      duplicatePost.getBoundingClientRect = () => ({
        width: 290,
        height: 200,
        top: 0,
        right: 290,
        bottom: 200,
        left: 0,
        x: 0,
        y: 0,
        toJSON: () => ({}),
      });
      batchContainer.append(duplicatePost);
      feed.append(batchContainer);

      window.RedditPro.Masonry.processBatch(batchContainer);
      runFrames();

      // Duplicate post must be immediately suppressed
      expect(duplicatePost.getAttribute('data-rg-duplicate')).toBe('true');
      expect(duplicatePost.style.display).toBe('none');

      // Original post placement must remain completely frozen and unaffected
      expect(initialPost.getAttribute('data-rg-col')).toBe(initialCol);
      expect(initialPost.getAttribute('data-rg-track')).toBe(initialTrack);
    });

    it('correctly resolves canonical IDs from permalinks and data attributes', () => {
      const cardWithPermalink = document.createElement('shreddit-post');
      cardWithPermalink.setAttribute('permalink', '/r/Frieren/comments/1y2jv8o/shock_by_dodobo/');

      const cardWithFullname = document.createElement('shreddit-post');
      cardWithFullname.setAttribute('data-fullname', 't3_1y2jv8o');

      const cardWithIdSuffix = document.createElement('shreddit-post');
      cardWithIdSuffix.id = 't3_1y2jv8o-post-rtjson-content';

      expect(window.RedditPro.Masonry.getPostId(cardWithPermalink)).toBe('t3_1y2jv8o');
      expect(window.RedditPro.Masonry.getPostId(cardWithFullname)).toBe('t3_1y2jv8o');
      expect(window.RedditPro.Masonry.getPostId(cardWithIdSuffix)).toBe('t3_1y2jv8o');
    });

    it('skips promoted ads and prevents blank gaps in row 1 columns', () => {
      const feed = document.createElement('shreddit-feed');
      feed.style.display = 'grid';
      feed.style.gridTemplateColumns = 'repeat(5, 300px)';
      feed.getBoundingClientRect = () => ({
        width: 1548,
        height: 1200,
        top: 0,
        right: 1548,
        bottom: 1200,
        left: 0,
        x: 0,
        y: 0,
        toJSON: () => ({}),
      });
      document.body.append(feed);

      window.RedditPro.Settings.get = () => ({
        columns: '5',
        autoFit: false,
        masonry: true,
        columnGap: 12,
        rowGap: 12,
        hidePromoted: true,
      });

      window.RedditPro.Masonry.observeFeedContainer();

      const makeCard = (id, height = 300) => {
        const el = document.createElement('shreddit-post');
        el.id = id;
        el.getBoundingClientRect = () => ({
          width: 290,
          height,
          top: 0,
          right: 290,
          bottom: height,
          left: 0,
          x: 0,
          y: 0,
          toJSON: () => ({}),
        });
        return el;
      };

      // Create sequence with ads interleaved at position 2 and 4 (Reddit standard ad placement)
      const post1 = makeCard('t3_post_1');
      const ad1 = document.createElement('shreddit-ad-post');
      ad1.setAttribute('ad-id', 'ad_123');
      const post2 = makeCard('t3_post_2');
      const ad2 = makeCard('t3_post_ad_2');
      ad2.setAttribute('data-reddit-grid-is-ad', 'true');
      const post3 = makeCard('t3_post_3');
      const post4 = makeCard('t3_post_4');
      const post5 = makeCard('t3_post_5');

      feed.append(post1, ad1, post2, ad2, post3, post4, post5);

      window.RedditPro.Masonry.sweepNew();
      runFrames();

      // Both ads must be suppressed with display: none
      expect(ad1.style.display).toBe('none');
      expect(ad2.style.display).toBe('none');

      const geom = window.RedditPro.Masonry.getGeometry();
      expect(geom.cardRecords.has('ad_123')).toBe(false);
      expect(geom.cardRecords.has('t3_post_ad_2')).toBe(false);

      // The 5 real posts must occupy columns 0, 1, 2, 3, 4 without gaps
      const placedPosts = [post1, post2, post3, post4, post5];
      const assignedColumns = new Set();
      for (const post of placedPosts) {
        expect(post.getAttribute('data-rg-stable')).toBe('1');
        const col = parseInt(post.getAttribute('data-rg-col'), 10);
        const track = parseInt(post.getAttribute('data-rg-track'), 10);
        assignedColumns.add(col);
        // Every column must start at Row 1 (track 1)
        expect(track).toBe(1);
      }

      // All 5 columns must be filled at Row 1
      expect(assignedColumns.size).toBe(5);
      for (let c = 0; c < 5; c++) {
        expect(assignedColumns.has(c)).toBe(true);
      }
    });

    it('auto-detects vertical voids and compacts columns without moving already loaded posts out of their fixed columns', () => {
      const feed = document.createElement('shreddit-feed');
      feed.style.display = 'grid';
      feed.style.gridTemplateColumns = 'repeat(3, 300px)';
      feed.getBoundingClientRect = () => ({
        width: 924,
        height: 1000,
        top: 0,
        right: 924,
        bottom: 1000,
        left: 0,
        x: 0,
        y: 0,
        toJSON: () => ({}),
      });
      document.body.append(feed);

      window.RedditPro.Settings.get = () => ({
        columns: '3',
        autoFit: false,
        masonry: true,
        columnGap: 12,
        rowGap: 12,
      });

      window.RedditPro.Masonry.observeFeedContainer();

      const makeCard = (id, height = 200) => {
        const el = document.createElement('shreddit-post');
        el.id = id;
        el.getBoundingClientRect = () => ({
          width: 290,
          height,
          top: 0,
          right: 290,
          bottom: height,
          left: 0,
          x: 0,
          y: 0,
          toJSON: () => ({}),
        });
        return el;
      };

      // Place 2 cards in each of the 3 columns (6 cards total)
      const post0A = makeCard('t3_post_0A', 200);
      const post1A = makeCard('t3_post_1A', 200);
      const post2A = makeCard('t3_post_2A', 200);
      const post0B = makeCard('t3_post_0B', 200);
      const post1B = makeCard('t3_post_1B', 200);
      const post2B = makeCard('t3_post_2B', 200);

      feed.append(post0A, post1A, post2A, post0B, post1B, post2B);
      window.RedditPro.Masonry.sweepNew();
      runFrames();

      // Verify initial balanced state
      expect(post0A.getAttribute('data-rg-col')).toBe('0');
      expect(post0A.getAttribute('data-rg-track')).toBe('1');

      expect(post1A.getAttribute('data-rg-col')).toBe('1');
      expect(post1A.getAttribute('data-rg-track')).toBe('1');

      expect(post2A.getAttribute('data-rg-col')).toBe('2');
      expect(post2A.getAttribute('data-rg-track')).toBe('1');

      expect(post0B.getAttribute('data-rg-col')).toBe('0');
      expect(post1B.getAttribute('data-rg-col')).toBe('1');
      expect(post2B.getAttribute('data-rg-col')).toBe('2');

      const initialTrack1B = parseInt(post1B.getAttribute('data-rg-track'), 10);
      expect(initialTrack1B).toBeGreaterThan(1);

      // Now introduce a gap in Column 1: post1A is filtered out
      post1A.classList.add('rg-filtered-out');

      // Trigger auto-adjust and gap compaction
      window.RedditPro.Masonry.autoAdjustAndFillGaps();

      // Post 0A and Post 0B in Column 0 must NOT have moved at all (fixed positions)
      expect(post0A.getAttribute('data-rg-col')).toBe('0');
      expect(post0A.getAttribute('data-rg-track')).toBe('1');
      expect(post0B.getAttribute('data-rg-col')).toBe('0');

      // Post 2A and Post 2B in Column 2 must NOT have moved at all (fixed positions)
      expect(post2A.getAttribute('data-rg-col')).toBe('2');
      expect(post2A.getAttribute('data-rg-track')).toBe('1');
      expect(post2B.getAttribute('data-rg-col')).toBe('2');

      // Post 1B MUST remain strictly in Column 1 (fixed column, does not jump across columns)
      expect(post1B.getAttribute('data-rg-col')).toBe('1');

      // BUT Post 1B must have auto-detected the gap and shifted up to Track 1 to fill the void!
      expect(post1B.getAttribute('data-rg-track')).toBe('1');

      // Now a new post arrives: it should be directed into the shortest column (Col 1) to fill the remaining gap
      const newPost = makeCard('t3_post_new', 200);
      feed.append(newPost);
      window.RedditPro.Masonry.sweepNew();
      runFrames();

      // New post fills the void in Column 1 below post1B
      expect(newPost.getAttribute('data-rg-col')).toBe('1');
      expect(parseInt(newPost.getAttribute('data-rg-track'), 10)).toBeGreaterThan(1);
    });

    it('suppresses articles wrapping ads and prevents top-row voids in outer columns', () => {
      const feed = document.createElement('shreddit-feed');
      feed.style.display = 'grid';
      feed.style.gridTemplateColumns = 'repeat(4, 300px)';
      feed.getBoundingClientRect = () => ({
        width: 1236,
        height: 1000,
        top: 0,
        right: 1236,
        bottom: 1000,
        left: 0,
        x: 0,
        y: 0,
        toJSON: () => ({}),
      });
      document.body.append(feed);

      window.RedditPro.Settings.get = () => ({
        columns: '4',
        autoFit: false,
        masonry: true,
        columnGap: 12,
        rowGap: 12,
        hidePromoted: true,
      });

      window.RedditPro.Masonry.observeFeedContainer();

      const makeCard = (id, height = 300) => {
        const el = document.createElement('shreddit-post');
        el.id = id;
        el.getBoundingClientRect = () => ({
          width: 290,
          height,
          top: 0,
          right: 290,
          bottom: height,
          left: 0,
          x: 0,
          y: 0,
          toJSON: () => ({}),
        });
        return el;
      };

      // Item 0: article wrapping an ad (Reddit SSR ad markup in Col 0)
      const articleAd1 = document.createElement('article');
      const innerAd1 = document.createElement('shreddit-ad-post');
      innerAd1.setAttribute('ad-id', 'ad_ssr_1');
      articleAd1.append(innerAd1);

      // Item 1: Post 1 (r/browsers)
      const post1 = makeCard('t3_browsers', 300);

      // Item 2: Post 2 (r/LumineFanClub)
      const post2 = makeCard('t3_lumine', 300);

      // Item 3: article wrapping an ad (Reddit SSR ad markup in Col 3)
      const articleAd2 = document.createElement('article');
      const innerAd2 = document.createElement('shreddit-ad-post');
      innerAd2.setAttribute('ad-id', 'ad_ssr_2');
      articleAd2.append(innerAd2);

      // Subsequent posts:
      const post3 = makeCard('t3_animeindian', 300);
      const post4 = makeCard('t3_antimeme', 300);
      const post5 = makeCard('t3_techindia', 300);

      feed.append(articleAd1, post1, post2, articleAd2, post3, post4, post5);

      window.RedditPro.Masonry.sweepNew();
      runFrames();

      // Both wrapper articles and inner ads must be suppressed with display: none
      expect(articleAd1.style.display).toBe('none');
      expect(articleAd2.style.display).toBe('none');
      expect(innerAd1.style.display).toBe('none');
      expect(innerAd2.style.display).toBe('none');

      // The 4 columns must each have a post at Row 1 (Track 1) with zero top voids
      // Column 0 and Column 3 must NOT have empty gaps above post3 and post5!
      const col0Post = [post1, post2, post3, post4, post5].find(
        (p) => p.getAttribute('data-rg-col') === '0' && p.getAttribute('data-rg-track') === '1'
      );
      const col1Post = [post1, post2, post3, post4, post5].find(
        (p) => p.getAttribute('data-rg-col') === '1' && p.getAttribute('data-rg-track') === '1'
      );
      const col2Post = [post1, post2, post3, post4, post5].find(
        (p) => p.getAttribute('data-rg-col') === '2' && p.getAttribute('data-rg-track') === '1'
      );
      const col3Post = [post1, post2, post3, post4, post5].find(
        (p) => p.getAttribute('data-rg-col') === '3' && p.getAttribute('data-rg-track') === '1'
      );

      expect(col0Post).toBeDefined();
      expect(col1Post).toBeDefined();
      expect(col2Post).toBeDefined();
      expect(col3Post).toBeDefined();

      // All 4 columns must cleanly start at Track 1 (Row 1) with zero top voids
      expect(col0Post.getAttribute('data-rg-track')).toBe('1');
      expect(col1Post.getAttribute('data-rg-track')).toBe('1');
      expect(col2Post.getAttribute('data-rg-track')).toBe('1');
      expect(col3Post.getAttribute('data-rg-track')).toBe('1');
    });

    it('preserves article wrappers around genuine posts with display: contents and renders posts visible at Track 1 without blank screen', () => {
      const feed = document.createElement('shreddit-feed');
      feed.style.display = 'grid';
      feed.style.gridTemplateColumns = 'repeat(4, 300px)';
      feed.getBoundingClientRect = () => ({
        width: 1236,
        height: 1000,
        top: 0,
        right: 1236,
        bottom: 1000,
        left: 0,
        x: 0,
        y: 0,
        toJSON: () => ({}),
      });
      document.body.append(feed);

      window.RedditPro.Settings.get = () => ({
        columns: '4',
        autoFit: false,
        masonry: true,
        columnGap: 12,
        rowGap: 12,
        hidePromoted: true,
      });

      window.RedditPro.Masonry.observeFeedContainer();

      const articles = [];
      const posts = [];

      for (let i = 0; i < 4; i++) {
        const article = document.createElement('article');
        const post = document.createElement('shreddit-post');
        post.id = `t3_ssr_post_${i}`;
        post.getBoundingClientRect = () => ({
          width: 290,
          height: 350,
          top: 0,
          right: 290,
          bottom: 350,
          left: 0,
          x: 0,
          y: 0,
          toJSON: () => ({}),
        });
        article.append(post);
        articles.push(article);
        posts.push(post);
        feed.append(article);
      }

      window.RedditPro.Masonry.sweepNew();
      runFrames();

      // All 4 article wrappers MUST have display: contents (never display: none)
      articles.forEach((art) => {
        expect(art.style.display).toBe('contents');
      });

      // All 4 posts must be stable, placed at Track 1, and NOT hidden
      posts.forEach((post, i) => {
        expect(post.getAttribute('data-rg-stable')).toBe('1');
        expect(post.getAttribute('data-rg-track')).toBe('1');
        expect(post.getAttribute('data-rg-col')).toBe(String(i));
        expect(post.style.display).not.toBe('none');
      });

      // Run subsequent layout adjustments (auto-adjust, neutralize break nodes, sweep)
      window.RedditPro.Masonry.autoAdjustAndFillGaps(feed);
      window.RedditPro.Masonry.sweepNew();
      runFrames();

      // Crucial: none of the articles or posts must have been collapsed or hidden
      articles.forEach((art) => {
        expect(art.style.display).toBe('contents');
      });
      posts.forEach((post) => {
        expect(post.style.display).not.toBe('none');
        expect(post.getAttribute('data-rg-stable')).toBe('1');
      });
    });

    it('never routes full-width headers from ResizeObserver into 1-column card placement', () => {
      const feed = document.createElement('shreddit-feed');
      feed.style.display = 'grid';
      feed.style.gridTemplateColumns = 'repeat(3, 300px)';
      feed.style.rowGap = '12px';
      feed.getBoundingClientRect = () => ({
        width: 924,
        height: 1000,
        top: 0,
        right: 924,
        bottom: 1000,
        left: 0,
        x: 0,
        y: 0,
        toJSON: () => ({}),
      });
      document.body.append(feed);

      window.RedditPro.Settings.get = () => ({
        columns: '3',
        autoFit: false,
        masonry: true,
        columnGap: 12,
        rowGap: 12,
      });

      const header = document.createElement('faceplate-tab-group');
      let headerHeight = 48;
      header.getBoundingClientRect = () => ({
        width: 924,
        height: headerHeight,
        top: 0,
        right: 924,
        bottom: headerHeight,
        left: 0,
        x: 0,
        y: 0,
        toJSON: () => ({}),
      });
      feed.append(header);

      const posts = [];
      for (let i = 0; i < 3; i++) {
        const post = document.createElement('shreddit-post');
        post.id = `t3_hdr_test_${i}`;
        post.getBoundingClientRect = () => ({
          width: 290,
          height: 250,
          top: 0,
          right: 290,
          bottom: 250,
          left: 0,
          x: 0,
          y: 0,
          toJSON: () => ({}),
        });
        posts.push(post);
        feed.append(post);
      }

      window.RedditPro.Masonry.observeFeedContainer();
      window.RedditPro.Masonry.sweepAll();
      runFrames();

      // Simulate ResizeObserver firing because the header expanded after hydration
      headerHeight = 96;
      const cardObserver = mockResizeCallbacks[0];
      expect(cardObserver).toBeDefined();
      cardObserver.callback([
        {
          target: header,
          contentRect: { width: 924, height: headerHeight },
        },
      ]);
      runFrames();

      // Header must stay full-width (NOT assigned a 1-column slot in cardRecords)
      expect(header.style.gridColumn).toBe('1 / -1');
      const geom = window.RedditPro.Masonry.getGeometry();
      expect(geom.cardRecords.size).toBe(3);

      // All 3 top-row posts must remain aligned at the exact same starting track
      const track0 = posts[0].getAttribute('data-rg-track');
      expect(posts[1].getAttribute('data-rg-track')).toBe(track0);
      expect(posts[2].getAttribute('data-rg-track')).toBe(track0);
    });

    it('places cards synchronously during sweepAll to eliminate blank initial frames', () => {
      const feed = document.createElement('shreddit-feed');
      feed.style.display = 'grid';
      feed.style.gridTemplateColumns = 'repeat(2, 300px)';
      feed.style.rowGap = '12px';
      feed.getBoundingClientRect = () => ({
        width: 612,
        height: 1000,
        top: 0,
        right: 612,
        bottom: 1000,
        left: 0,
        x: 0,
        y: 0,
        toJSON: () => ({}),
      });
      document.body.append(feed);

      window.RedditPro.Settings.get = () => ({
        columns: '2',
        autoFit: false,
        masonry: true,
        columnGap: 12,
        rowGap: 12,
      });

      const post1 = document.createElement('shreddit-post');
      post1.id = 't3_sync_1';
      post1.getBoundingClientRect = () => ({
        width: 290,
        height: 220,
        top: 0,
        right: 290,
        bottom: 220,
        left: 0,
        x: 0,
        y: 0,
        toJSON: () => ({}),
      });
      const post2 = document.createElement('shreddit-post');
      post2.id = 't3_sync_2';
      post2.getBoundingClientRect = () => ({
        width: 290,
        height: 260,
        top: 0,
        right: 290,
        bottom: 260,
        left: 0,
        x: 0,
        y: 0,
        toJSON: () => ({}),
      });
      feed.append(post1, post2);

      // Call sweepAll WITHOUT calling runFrames() afterwards
      window.RedditPro.Masonry.sweepAll();

      expect(post1.getAttribute('data-rg-stable')).toBe('1');
      expect(post1.getAttribute('data-rg-col')).toBe('0');
      expect(post1.getAttribute('data-rg-track')).toBe('1');
      expect(post2.getAttribute('data-rg-stable')).toBe('1');
      expect(post2.getAttribute('data-rg-col')).toBe('1');
      expect(post2.getAttribute('data-rg-track')).toBe('1');
    });

    it('syncs geometry rowGap with container computed rowGap during flush', () => {
      const feed = document.createElement('shreddit-feed');
      feed.style.display = 'grid';
      feed.style.gridTemplateColumns = 'repeat(2, 300px)';
      feed.style.rowGap = '16px';
      feed.style.columnGap = '16px';
      feed.getBoundingClientRect = () => ({
        width: 616,
        height: 1000,
        top: 0,
        right: 616,
        bottom: 1000,
        left: 0,
        x: 0,
        y: 0,
        toJSON: () => ({}),
      });
      document.body.append(feed);

      window.RedditPro.Settings.get = () => ({
        columns: '2',
        autoFit: false,
        masonry: true,
        columnGap: 12,
        rowGap: 12,
      });

      const post = document.createElement('shreddit-post');
      post.id = 't3_gap_sync';
      post.getBoundingClientRect = () => ({
        width: 290,
        height: 300,
        top: 0,
        right: 290,
        bottom: 300,
        left: 0,
        x: 0,
        y: 0,
        toJSON: () => ({}),
      });
      feed.append(post);

      window.RedditPro.Masonry.sweepAll();

      const geom = window.RedditPro.Masonry.getGeometry();
      expect(geom.rowGap).toBe(16);
      expect(geom.colGap).toBe(16);
      // With 16px rowGap and 300px height: ceil((300 + 16) / 17) = 19 (not 24 with 12px!)
      expect(post.getAttribute('data-rg-span')).toBe('19');
    });

    it('prevents card overlap when a placed card grows in height without a ResizeObserver event', () => {
      const feed = document.createElement('shreddit-feed');
      feed.style.display = 'grid';
      feed.style.gridTemplateColumns = 'repeat(2, 300px)';
      feed.style.rowGap = '16px';
      feed.style.columnGap = '16px';
      feed.getBoundingClientRect = () => ({
        width: 616,
        height: 1200,
        top: 0,
        right: 616,
        bottom: 1200,
        left: 0,
        x: 0,
        y: 0,
        toJSON: () => ({}),
      });
      document.body.append(feed);

      window.RedditPro.Settings.get = () => ({
        columns: '2',
        autoFit: false,
        masonry: true,
        columnGap: 16,
        rowGap: 16,
      });

      let card1Height = 180;
      const card1 = document.createElement('shreddit-post');
      card1.id = 't3_overlap_top';
      card1.getBoundingClientRect = () => ({
        width: 290,
        height: card1Height,
        top: 0,
        right: 290,
        bottom: card1Height,
        left: 0,
        x: 0,
        y: 0,
        toJSON: () => ({}),
      });

      const card2 = document.createElement('shreddit-post');
      card2.id = 't3_overlap_col1';
      card2.getBoundingClientRect = () => ({
        width: 290,
        height: 500,
        top: 0,
        right: 290,
        bottom: 500,
        left: 0,
        x: 0,
        y: 0,
        toJSON: () => ({}),
      });

      const card3 = document.createElement('shreddit-post');
      card3.id = 't3_overlap_below';
      card3.getBoundingClientRect = () => ({
        width: 290,
        height: 250,
        top: 0,
        right: 290,
        bottom: 250,
        left: 0,
        x: 0,
        y: 0,
        toJSON: () => ({}),
      });

      feed.append(card1, card2, card3);
      window.RedditPro.Masonry.sweepAll();

      // card1 is in col 0 at track 1 (180px -> span 12)
      // card3 is in col 0 directly below card1
      expect(card1.getAttribute('data-rg-col')).toBe('0');
      expect(card3.getAttribute('data-rg-col')).toBe('0');
      const initialTrack3 = parseInt(card3.getAttribute('data-rg-track'), 10);
      expect(initialTrack3).toBe(1 + parseInt(card1.getAttribute('data-rg-span'), 10));

      // Now card1's image finishes loading inside Shadow DOM and grows to 450px
      // WITHOUT firing ResizeObserver
      card1Height = 450;
      window.RedditPro.Masonry.compactAndFillGaps();

      const updatedSpan1 = parseInt(card1.getAttribute('data-rg-span'), 10);
      const updatedTrack3 = parseInt(card3.getAttribute('data-rg-track'), 10);
      // card1 must expand to cover 450px (ceil((450 + 16) / 17) = 28)
      expect(updatedSpan1).toBe(28);
      // card3 must shift down so it starts strictly below card1 with ZERO overlap
      expect(updatedTrack3).toBe(1 + updatedSpan1);
      // card2 in column 1 must stay untouched
      expect(card2.getAttribute('data-rg-col')).toBe('1');
      expect(card2.getAttribute('data-rg-track')).toBe('1');
    });

    it('supports every column size from 2 through 10 without clamping below 10', () => {
      for (let target = 2; target <= 10; target++) {
        const minCardWidth = target >= 10 ? 160 : target >= 8 ? 180 : target >= 6 ? 220 : 280;
        const containerWidth = target * (minCardWidth + 12) + 40;
        const cols = window.RedditPro.Masonry.calculateColumns(containerWidth, {
          columns: String(target),
          autoFit: false,
          minCardWidth,
          maxColumns: 10,
          columnGap: 12,
        });
        expect(cols).toBe(target);
      }

      // Auto-fit on ultrawide also reaches 9 and 10 columns
      expect(window.RedditPro.Masonry.calculateColumns(2700, { autoFit: true })).toBe(9);
      expect(window.RedditPro.Masonry.calculateColumns(3000, { autoFit: true })).toBe(10);
    });
  });
});
