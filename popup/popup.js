/**
 * @file popup.js
 * @description Loads, validates, and applies Reddit Pro popup settings and quick filters.
 */
document.addEventListener('DOMContentLoaded', () => {
  const FILTERS_STORAGE_KEY = 'redditProFilters';

  const elements = {
    columns: /** @type {HTMLInputElement | null} */ (document.getElementById('columnsSlider')),
    columnsDisplay: document.getElementById('columnsValueDisplay'),
    gridModeHint: document.getElementById('gridModeHint'),
    presetBtns: Array.from(document.querySelectorAll('.preset-btn')),
    gapSlider: /** @type {HTMLInputElement | null} */ (document.getElementById('gapSlider')),
    gapDisplay: document.getElementById('gapValueDisplay'),
    minWidthSlider: /** @type {HTMLInputElement | null} */ (document.getElementById('minWidthSlider')),
    minWidthDisplay: document.getElementById('minWidthValueDisplay'),
    themeBtns: Array.from(document.querySelectorAll('.seg-btn')),
    autoFit: /** @type {HTMLInputElement | null} */ (document.getElementById('autoFit')),
    autoPlayAudio: /** @type {HTMLInputElement | null} */ (document.getElementById('autoPlayAudio')),
    compactCards: /** @type {HTMLInputElement | null} */ (document.getElementById('compactCards')),
    hidePromoted: /** @type {HTMLInputElement | null} */ (document.getElementById('hidePromoted')),
    hideSidebar: /** @type {HTMLInputElement | null} */ (document.getElementById('hideSidebar')),
    hideScrollbar: /** @type {HTMLInputElement | null} */ (document.getElementById('hideScrollbar')),
    enableFilters: /** @type {HTMLInputElement | null} */ (document.getElementById('enableFilters')),
    filterCard: document.getElementById('filterCard'),
    mediaBtns: Array.from(document.querySelectorAll('.pill-btn')),
    keywordInput: /** @type {HTMLInputElement | null} */ (document.getElementById('keywordInput')),
    statusPill: document.getElementById('tabStatusPill'),
    statusText: document.getElementById('tabStatusText'),
    saveToast: document.getElementById('saveToast'),
    resetBtn: document.getElementById('resetBtn'),
  };

  const DEFAULT_SETTINGS = {
    columns: '3',
    autoFit: false,
    autoPlayAudio: true,
    masonry: true,
    compactCards: false,
    hidePromoted: true,
    hideSidebar: false,
    hideScrollbar: true,
    enableFilters: true,
    theme: 'system',
    minCardWidth: 280,
    maxColumns: 10,
    columnGap: 12,
    rowGap: 12,
  };

  const DEFAULT_FILTERS = {
    keywords: /** @type {string[]} */ ([]),
    flairs: /** @type {string[]} */ ([]),
    mediaType: 'all',
  };

  let currentTheme = 'system';
  let currentMediaType = 'all';
  let currentFlairs = /** @type {string[]} */ ([]);
  /** @type {number | undefined} */
  let saveTimer;
  /** @type {number | undefined} */
  let toastTimer;

  function showSavedToast() {
    if (!elements.saveToast) return;
    elements.saveToast.classList.add('is-visible');
    clearTimeout(toastTimer);
    toastTimer = window.setTimeout(() => {
      elements.saveToast?.classList.remove('is-visible');
    }, 1100);
  }

  /** @param {string} cols */
  function updateColumnsUI(cols) {
    if (elements.columnsDisplay) {
      elements.columnsDisplay.textContent = cols === '1' ? '1 Column' : `${cols} Columns`;
    }
    elements.presetBtns.forEach((btn) => {
      btn.classList.toggle('is-active', btn.getAttribute('data-cols') === String(cols));
    });
  }

  /** @param {boolean} isAutoFit */
  function updateModeHint(isAutoFit) {
    if (elements.gridModeHint) {
      elements.gridModeHint.textContent = isAutoFit ? 'Auto Fit' : 'Fixed';
    }
  }

  /** @param {string} theme */
  function updateThemeUI(theme) {
    currentTheme = theme;
    elements.themeBtns.forEach((btn) => {
      btn.classList.toggle('is-active', btn.getAttribute('data-theme') === theme);
    });
  }

  /** @param {string} mediaType */
  function updateMediaUI(mediaType) {
    currentMediaType = mediaType;
    elements.mediaBtns.forEach((btn) => {
      btn.classList.toggle('is-active', btn.getAttribute('data-media') === mediaType);
    });
  }

  /** @param {boolean} enabled */
  function updateFilterEnabledUI(enabled) {
    elements.filterCard?.classList.toggle('is-disabled', !enabled);
  }

  function checkActiveTabStatus() {
    if (!chrome.tabs?.query) return;
    chrome.tabs.query({ active: true, currentWindow: true }, (tabs) => {
      const url = tabs[0]?.url || '';
      let isReddit = false;
      try {
        isReddit = /(^|\.)reddit\.com$/i.test(new URL(url).hostname);
      } catch {
        isReddit = false;
      }
      elements.statusPill?.classList.toggle('is-active', isReddit);
      if (elements.statusText) {
        elements.statusText.textContent = isReddit ? 'Active' : 'Open Reddit';
      }
    });
  }

  /** @param {typeof DEFAULT_SETTINGS} settings */
  function applySettingsToUI(settings) {
    const cols = String(settings.columns || '3');
    if (elements.columns) elements.columns.value = cols;
    updateColumnsUI(cols);
    updateModeHint(Boolean(settings.autoFit));

    const gap = typeof settings.columnGap === 'number' ? settings.columnGap : 12;
    if (elements.gapSlider) elements.gapSlider.value = String(gap);
    if (elements.gapDisplay) elements.gapDisplay.textContent = `${gap}px`;

    const minW = typeof settings.minCardWidth === 'number' ? settings.minCardWidth : 280;
    if (elements.minWidthSlider) elements.minWidthSlider.value = String(minW);
    if (elements.minWidthDisplay) elements.minWidthDisplay.textContent = `${minW}px`;

    updateThemeUI(settings.theme || 'system');

    if (elements.autoFit) elements.autoFit.checked = Boolean(settings.autoFit);
    if (elements.autoPlayAudio) elements.autoPlayAudio.checked = Boolean(settings.autoPlayAudio);
    if (elements.compactCards) elements.compactCards.checked = Boolean(settings.compactCards);
    if (elements.hidePromoted) elements.hidePromoted.checked = Boolean(settings.hidePromoted);
    if (elements.hideSidebar) elements.hideSidebar.checked = Boolean(settings.hideSidebar);
    if (elements.hideScrollbar) elements.hideScrollbar.checked = Boolean(settings.hideScrollbar);
    if (elements.enableFilters) elements.enableFilters.checked = settings.enableFilters !== false;
    updateFilterEnabledUI(settings.enableFilters !== false);
  }

  function getSettings() {
    const gap = parseInt(elements.gapSlider?.value || '12', 10) || 12;
    const minCardWidth = parseInt(elements.minWidthSlider?.value || '280', 10) || 280;
    return {
      columns: elements.columns?.value || '3',
      autoFit: elements.autoFit?.checked ?? false,
      autoPlayAudio: elements.autoPlayAudio?.checked ?? true,
      masonry: true,
      compactCards: elements.compactCards?.checked ?? false,
      hidePromoted: elements.hidePromoted?.checked ?? true,
      hideSidebar: elements.hideSidebar?.checked ?? false,
      hideScrollbar: elements.hideScrollbar?.checked ?? true,
      enableFilters: elements.enableFilters?.checked ?? true,
      theme: currentTheme,
      minCardWidth,
      maxColumns: 10,
      columnGap: gap,
      rowGap: gap,
    };
  }

  /** @param {typeof DEFAULT_SETTINGS} settings */
  function applySettingsFallback(settings) {
    const body = document.body;
    if (!body) return;
    body.setAttribute('data-reddit-grid-cols', settings.columns);
    body.setAttribute('data-reddit-grid-autofit', String(settings.autoFit));
    body.setAttribute('data-reddit-grid-masonry', String(settings.masonry));
    body.setAttribute('data-reddit-grid-compact', String(settings.compactCards));
    body.setAttribute('data-reddit-grid-hide-promoted', String(settings.hidePromoted));
    body.setAttribute('data-reddit-grid-hide-sidebar', String(settings.hideSidebar));
    body.style.setProperty('--reddit-col-gap', `${settings.columnGap}px`);
    body.style.setProperty('--reddit-row-gap', `${settings.rowGap}px`);
    if (window.RedditPro?.Settings) window.RedditPro.Settings.save(settings);
  }

  function saveAndNotify() {
    const settings = getSettings();
    chrome.storage.sync.set(settings, () => {
      if (chrome.runtime.lastError) {
        console.warn('RedditPro: Could not save settings', chrome.runtime.lastError);
        return;
      }
      showSavedToast();

      chrome.tabs.query({ active: true, currentWindow: true }, (tabs) => {
        const tab = tabs[0];
        if (!tab || typeof tab.id !== 'number' || !tab.url) return;
        const tabId = tab.id;
        let hostname;
        try {
          hostname = new URL(tab.url).hostname;
        } catch {
          return;
        }
        if (!/(^|\.)reddit\.com$/i.test(hostname)) return;

        chrome.tabs.sendMessage(tabId, { type: 'UPDATE_SETTINGS', settings }, () => {
          if (!chrome.runtime.lastError) return;
          chrome.scripting.executeScript({
            target: { tabId },
            func: applySettingsFallback,
            args: [settings],
          });
        });
      });
    });
  }

  function scheduleSaveAndNotify() {
    clearTimeout(saveTimer);
    saveTimer = window.setTimeout(saveAndNotify, 60);
  }

  function saveFilters() {
    const raw = elements.keywordInput?.value || '';
    const keywords = [...new Set(raw.split(',').map((s) => s.trim()).filter(Boolean))];
    const nextFilters = {
      keywords,
      flairs: currentFlairs,
      mediaType: currentMediaType,
    };
    chrome.storage.local.set({ [FILTERS_STORAGE_KEY]: nextFilters }, () => {
      if (chrome.runtime.lastError) {
        console.warn('RedditPro: Could not save filters', chrome.runtime.lastError);
        return;
      }
      showSavedToast();
      // Trigger Settings listener refresh on active tab so Filters re-applies cleanly
      saveAndNotify();
    });
  }

  /**
   * Recommends a minCardWidth that allows high column counts (6-10) to fit on typical monitors
   * without squishing smaller column presets.
   * @param {number} cols
   */
  function recommendedMinWidthForCols(cols) {
    if (cols >= 10) return 160;
    if (cols >= 8) return 180;
    if (cols >= 6) return 220;
    return 280;
  }

  // Load initial state
  checkActiveTabStatus();
  chrome.storage.sync.get(DEFAULT_SETTINGS, (settings) => {
    applySettingsToUI(/** @type {typeof DEFAULT_SETTINGS} */ (settings));
  });
  chrome.storage.local.get({ [FILTERS_STORAGE_KEY]: DEFAULT_FILTERS }, (result) => {
    const f = result[FILTERS_STORAGE_KEY] || DEFAULT_FILTERS;
    currentFlairs = Array.isArray(f.flairs) ? f.flairs : [];
    updateMediaUI(f.mediaType || 'all');
    if (elements.keywordInput) {
      elements.keywordInput.value = Array.isArray(f.keywords) ? f.keywords.join(', ') : '';
    }
  });

  // Wire listeners
  elements.columns?.addEventListener('input', (event) => {
    const value = /** @type {HTMLInputElement} */ (event.currentTarget).value;
    updateColumnsUI(value);
    scheduleSaveAndNotify();
  });

  elements.presetBtns.forEach((btn) => {
    btn.addEventListener('click', () => {
      const colsStr = btn.getAttribute('data-cols') || '3';
      const colsNum = parseInt(colsStr, 10) || 3;
      if (elements.columns) elements.columns.value = colsStr;
      // Lock Auto Fit off when picking an explicit column preset so it stays at that exact count
      if (elements.autoFit) elements.autoFit.checked = false;
      updateModeHint(false);
      // Adjust minCardWidth down automatically if needed so 6-10 columns fit on standard screens
      const rec = recommendedMinWidthForCols(colsNum);
      const currMin = parseInt(elements.minWidthSlider?.value || '280', 10) || 280;
      if (currMin > rec && elements.minWidthSlider) {
        elements.minWidthSlider.value = String(rec);
        if (elements.minWidthDisplay) elements.minWidthDisplay.textContent = `${rec}px`;
      }
      updateColumnsUI(colsStr);
      saveAndNotify();
    });
  });

  elements.gapSlider?.addEventListener('input', (event) => {
    const value = /** @type {HTMLInputElement} */ (event.currentTarget).value;
    if (elements.gapDisplay) elements.gapDisplay.textContent = `${value}px`;
    scheduleSaveAndNotify();
  });

  elements.minWidthSlider?.addEventListener('input', (event) => {
    const value = /** @type {HTMLInputElement} */ (event.currentTarget).value;
    if (elements.minWidthDisplay) elements.minWidthDisplay.textContent = `${value}px`;
    scheduleSaveAndNotify();
  });

  elements.themeBtns.forEach((btn) => {
    btn.addEventListener('click', () => {
      updateThemeUI(btn.getAttribute('data-theme') || 'system');
      saveAndNotify();
    });
  });

  elements.autoFit?.addEventListener('change', () => {
    updateModeHint(Boolean(elements.autoFit?.checked));
    saveAndNotify();
  });
  elements.autoPlayAudio?.addEventListener('change', saveAndNotify);
  elements.compactCards?.addEventListener('change', saveAndNotify);
  elements.hidePromoted?.addEventListener('change', saveAndNotify);
  elements.hideSidebar?.addEventListener('change', saveAndNotify);
  elements.hideScrollbar?.addEventListener('change', saveAndNotify);
  elements.enableFilters?.addEventListener('change', () => {
    updateFilterEnabledUI(Boolean(elements.enableFilters?.checked));
    saveAndNotify();
  });

  elements.mediaBtns.forEach((btn) => {
    btn.addEventListener('click', () => {
      updateMediaUI(btn.getAttribute('data-media') || 'all');
      saveFilters();
    });
  });

  elements.keywordInput?.addEventListener('change', saveFilters);

  elements.resetBtn?.addEventListener('click', () => {
    applySettingsToUI(DEFAULT_SETTINGS);
    currentFlairs = [];
    updateMediaUI('all');
    if (elements.keywordInput) elements.keywordInput.value = '';
    chrome.storage.local.set({ [FILTERS_STORAGE_KEY]: DEFAULT_FILTERS });
    saveAndNotify();
  });
});
