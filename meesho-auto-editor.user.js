// ==UserScript==
// @name         Meesho Supplier Auto-Editor
// @namespace    https://github.com/YOUR_USERNAME/YOUR_REPO
// @version      0.2.1
// @description  Automates Meesho Supplier catalog editing with per-account progress isolation, 5% GST HSN alignment, 4-image Gemini vision SEO generation, and fixed attribute selections.
// @author       YOUR_USERNAME
// @match        https://supplier.meesho.com/*
// @grant        GM_setValue
// @grant        GM_getValue
// @grant        GM_registerMenuCommand
// @grant        GM_xmlhttpRequest
// @grant        unsafeWindow
// @connect      generativelanguage.googleapis.com
// @connect      *
// @run-at       document-idle
// @updateURL    https://raw.githubusercontent.com/YOUR_USERNAME/YOUR_REPO/main/meesho-auto-editor.user.js
// @downloadURL  https://raw.githubusercontent.com/YOUR_USERNAME/YOUR_REPO/main/meesho-auto-editor.user.js
// ==/UserScript==

/*
 * ============================================================================
 * GITHUB AUTO-UPDATE & GEMINI VISION SETUP
 * ============================================================================
 * 1. Create a GitHub repository and upload this file as "meesho-auto-editor.user.js".
 * 2. Replace "YOUR_USERNAME" and "YOUR_REPO" in @namespace, @updateURL, and
 *    @downloadURL above with your GitHub username and repository name.
 * 3. Whenever you push edits to GitHub, increment @version (e.g., 0.2.0 -> 0.2.1)
 *    so Tampermonkey automatically checks and installs updates.
 * 4. To enable Gemini 4-image vision analysis (Front Image + Image 2-4 for meter,
 *    color, Included Components, and SEO title/description), click
 *    "Set Gemini API Key" from the Tampermonkey extension menu.
 *    If no API key is set, a safe keyword/metadata fallback runs automatically.
 * ============================================================================
 */

(function () {
  'use strict';

  // ==========================================================================
  // 1. CONFIGURATION
  // ==========================================================================
  const CONFIG = {
    logPrefix: '[MeeshoAuto]',
    minDelayMs: 2000,
    maxDelayMs: 4000,
    fieldMicroDelayMinMs: 450,
    fieldMicroDelayMaxMs: 950,
    elementTimeoutMs: 15000,
    pollIntervalMs: 300,
    watchdogIntervalMs: 1800,
    confirmModalWaitMs: 2500,
    storageKeyPrefix: 'meesho_auto_state_',
    defaultAccountKey: 'default',
    accountSelectorOverride: '', // Optional CSS selector for store/supplier name
    dryRun: false, // When true, fills fields but skips clicking "Submit Request"

    // Rule 1: HSN Code (5% GST via Dropdown Scroll + Gemini AI)
    enforceHsn5PercentGst: true,
    hsnMaxScrollSteps: 35,
    preferredHsn5PercentCodes: ['5804', '5808', '5806', '5810'],

    // Rule 2: 4-Image Inspection & Gemini Vision SEO Settings
    enableImageSeoAnalysis: true,
    geminiModel: 'gemini-4-hydrogen',
    geminiTimeoutMs: 30000,
    overwriteSeoFields: true,
    fallbackMeterLength: '9',
    fallbackColor: 'Gold',
    seoKeywords: 'lace, border, saree, dupatta, blouse, lehenga, meter, reel, trim, zari',

    // Rule 3: Fixed / Standard Dropdown & Input Selections on /catalogs/single/edit
    fixedFields: [
      { label: 'Generic Name', aliases: ['Generic Name', 'Generic name'], value: 'Sewing & Embroidery', typeHint: 'dropdown', overwriteExisting: false },
      { label: 'Material', aliases: ['Material'], value: 'Cloth', typeHint: 'dropdown', overwriteExisting: false },
      { label: 'Net Quantity (N)', aliases: ['Net Quantity (N)', 'Net Quantity'], value: '1', typeHint: 'dropdown', overwriteExisting: false },
      { label: 'Brand', aliases: ['Brand', 'Brand Name'], value: 'LAVITRA LACE', typeHint: 'dropdown', overwriteExisting: false }
    ],
  };

  // Global (cross-account) storage keys for shared user settings
  const GLOBAL_STORAGE_KEYS = {
    geminiApiKey: 'meesho_auto_gemini_api_key',
  };

  // ==========================================================================
  // 2. PER-ACCOUNT DETECTION, ISOLATED STATE & MENU COMMANDS
  // ==========================================================================
  const DEFAULT_ACCOUNT_STATE = {
    isRunning: false,
    catalogIndex: 0,
    productIndex: 0,
  };

  const IGNORED_ACCOUNT_LABELS = new Set([
    'meesho',
    'meesho supplier',
    'supplier panel',
    'supplier hub',
    'login',
    'sign in',
    'log in',
    'register',
    'home',
    'dashboard',
    'inventory',
    'my inventory',
    'out of stock',
    'low stock',
    'orders',
    'returns',
    'payments',
    'catalog uploads',
    'catalog upload',
    'image bulk upload',
    'advertisements',
    'promotions',
    'price recommendation',
    'product recommendations',
    'quality dashboard',
    'claims',
    'warehouse',
    'barcoded packaging',
    'gst',
    'support',
    'notices',
    'settings',
    'logout',
    'log out',
    'profile',
    'account',
    'menu',
    'help',
    'need help',
    'search',
    'new',
    'beta',
  ]);

  let currentAccountKey = CONFIG.defaultAccountKey;
  let currentAccountLabel = 'Default (detecting...)';

  // Internal runtime guards so overlapping ticks or account switches never collide
  let stepInFlight = false;
  let activeRunToken = 0;
  let lastStatusMessage = 'Idle. Use Tampermonkey menu or Start below.';

  class AutomationStoppedError extends Error {
    constructor(message) {
      super(message || 'Automation stopped by user.');
      this.name = 'AutomationStoppedError';
    }
  }

  function logInfo(...args) {
    console.log(CONFIG.logPrefix, ...args);
  }

  function logWarn(...args) {
    console.warn(CONFIG.logPrefix, ...args);
  }

  function logError(...args) {
    console.error(CONFIG.logPrefix, ...args);
  }

  function getSavedGeminiApiKey() {
    return String(GM_getValue(GLOBAL_STORAGE_KEYS.geminiApiKey, '') || '').trim();
  }

  function setGeminiApiKeyFromMenu() {
    const existing = getSavedGeminiApiKey();
    const maskedHint = existing
      ? 'A key is already saved (ends with ...' + existing.slice(-4) + '). Enter a new key to replace it, or leave blank and press OK to clear it.'
      : 'Enter your Google Gemini API key to enable 4-image vision analysis (Front Image + Image 2-4):';

    const input = window.prompt('Meesho Auto-Editor — Set Gemini API Key\n\n' + maskedHint, '');
    if (input === null) {
      logInfo('Gemini API key update cancelled.');
      return;
    }

    const trimmed = input.trim();
    GM_setValue(GLOBAL_STORAGE_KEYS.geminiApiKey, trimmed);
    if (trimmed) {
      logInfo('Gemini API key saved (ends with ...' + trimmed.slice(-4) + ').');
      setStatusMessage('Gemini API key saved. Vision analysis enabled.');
    } else {
      logInfo('Gemini API key cleared. Fallback SEO mode active.');
      setStatusMessage('Gemini API key cleared. Using safe fallback mode.');
    }
  }

  function sanitizeAccountKey(rawValue) {
    const sanitized = String(rawValue || '')
      .trim()
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '_')
      .replace(/^_+|_+$/g, '')
      .slice(0, 48);
    return sanitized || CONFIG.defaultAccountKey;
  }

  function isValidAccountCandidate(text) {
    const cleaned = String(text || '')
      .replace(/\s+/g, ' ')
      .trim();
    if (cleaned.length < 2 || cleaned.length > 80) return false;
    const lower = cleaned.toLowerCase();
    if (IGNORED_ACCOUNT_LABELS.has(lower)) return false;
    if (/^(step|catalog|product|sku|http|www\.)/i.test(cleaned)) return false;
    return /[a-z0-9]/i.test(cleaned);
  }

  function extractCandidateFromElement(el) {
    if (!el || !isElementVisible(el)) return '';
    if (el.closest('#' + HUD_ID)) return '';
    const raw = (el.getAttribute('title') || el.textContent || '')
      .replace(/\s+/g, ' ')
      .trim();
    return isValidAccountCandidate(raw) ? raw : '';
  }

  function detectAccountFromDom() {
    if (CONFIG.accountSelectorOverride) {
      try {
        const customEl = document.querySelector(CONFIG.accountSelectorOverride);
        const customText = extractCandidateFromElement(customEl);
        if (customText) return customText;
      } catch (err) {
        logWarn('Invalid accountSelectorOverride CSS selector:', err);
      }
    }

    const explicitSelectors = [
      '[data-testid*="supplier-name" i]',
      '[data-testid*="store-name" i]',
      '[data-testid*="business-name" i]',
      '[data-testid*="shop-name" i]',
      '[data-testid*="seller-name" i]',
      '[aria-label*="supplier name" i]',
      '[aria-label*="store name" i]',
      '[class*="supplierName" i]',
      '[class*="supplier-name" i]',
      '[class*="storeName" i]',
      '[class*="store-name" i]',
      '[class*="businessName" i]',
      '[class*="business-name" i]',
      '[class*="shopName" i]',
      '[class*="companyName" i]',
    ];

    for (const sel of explicitSelectors) {
      const nodes = document.querySelectorAll(sel);
      for (const node of nodes) {
        const candidate = extractCandidateFromElement(node);
        if (candidate) return candidate;
      }
    }

    const chromeRegions = document.querySelectorAll(
      'aside, nav, header, [class*="sidebar" i], [class*="drawer" i], [class*="header" i]'
    );
    for (const region of chromeRegions) {
      if (!isElementVisible(region) || region.closest('#' + HUD_ID)) continue;
      const profileBlocks = region.querySelectorAll(
        '[class*="profile" i] span, [class*="profile" i] p, [class*="profile" i] div, [class*="avatar" i] + div, [class*="avatar" i] + span, [class*="user" i] [class*="name" i], [class*="account" i] [class*="name" i]'
      );
      for (const node of profileBlocks) {
        if (node.children.length > 1) continue;
        const candidate = extractCandidateFromElement(node);
        if (candidate) return candidate;
      }
    }

    // 3. Top-left sidebar/header spatial scan (handles hashed MUI/Emotion classes like "SHREE ART(lace)")
    const maxLeft = Math.max(360, window.innerWidth * 0.34);
    const topLeftCandidates = [];
    const textEls = document.querySelectorAll('div, span, p, h1, h2, h3, h4, h5, h6, a, button');

    for (const el of textEls) {
      if (!isElementVisible(el) || el.closest('#' + HUD_ID)) continue;
      if (el.children.length > 2) continue;

      const rect = el.getBoundingClientRect();
      if (
        rect.top < 0 ||
        rect.top > 150 ||
        rect.left < 0 ||
        rect.left > maxLeft ||
        rect.width < 24 ||
        rect.width > maxLeft ||
        rect.height < 12 ||
        rect.height > 64
      ) {
        continue;
      }

      // Prefer direct text or single-line trimmed innerText
      const rawText = String(el.innerText || el.textContent || '')
        .split(/\r?\n/)[0]
        .replace(/\s+/g, ' ')
        .trim();

      if (rawText.length < 3 || rawText.length > 64) continue;
      if (/^[\d\s.,₹%+-]+$/.test(rawText)) continue;
      if (!isValidAccountCandidate(rawText)) continue;

      const lower = rawText.toLowerCase();
      if (
        lower.includes('inventory') ||
        lower.includes('out of stock') ||
        lower.includes('orders') ||
        lower.includes('returns') ||
        lower.includes('catalog') ||
        lower.includes('payment') ||
        lower.includes('support') ||
        lower.includes('notice') ||
        lower.includes('upload') ||
        lower.includes('download')
      ) {
        continue;
      }

      // Score candidates: higher preference for top-most header/sidebar brand/store text
      let score = 0;
      if (rect.top <= 96) score += 4;
      if (rect.top <= 64) score += 2;
      if (el.closest('aside, nav, header, [class*="sidebar" i], [class*="header" i]')) score += 3;
      const fontWeight = parseInt(window.getComputedStyle(el).fontWeight || '400', 10);
      if (fontWeight >= 500) score += 2;
      if (/[A-Z]{2,}/.test(rawText) || /[()]/.test(rawText)) score += 2;
      if (el.children.length === 0) score += 2;

      topLeftCandidates.push({ text: rawText, score, top: rect.top });
    }

    if (topLeftCandidates.length > 0) {
      topLeftCandidates.sort((a, b) => b.score - a.score || a.top - b.top);
      return topLeftCandidates[0].text;
    }

    return '';
  }

  function detectAccountFromUrl() {
    try {
      const url = new URL(window.location.href);
      const paramKeys = ['supplier_id', 'supplierId', 'seller_id', 'sellerId', 'store_id', 'storeId'];
      for (const key of paramKeys) {
        const val = url.searchParams.get(key);
        if (val && isValidAccountCandidate(val)) {
          return 'supplier_' + val.trim();
        }
      }
      const pathMatch = url.pathname.match(/\/(?:supplier|seller|store)\/([a-z0-9_-]{3,40})/i);
      if (pathMatch && pathMatch[1] && !IGNORED_ACCOUNT_LABELS.has(pathMatch[1].toLowerCase())) {
        return 'supplier_' + pathMatch[1];
      }
    } catch (_) {
      // Ignore URL parse errors
    }
    return '';
  }

  function detectAccountFromWebStorage() {
    const stores = [window.localStorage, window.sessionStorage];
    const fieldPriority = [
      'business_name',
      'businessName',
      'company_name',
      'companyName',
      'supplier_name',
      'supplierName',
      'store_name',
      'storeName',
      'shop_name',
      'shopName',
      'supplier_id',
      'supplierId',
    ];

    for (const storage of stores) {
      if (!storage) continue;
      try {
        for (let i = 0; i < storage.length; i += 1) {
          const key = storage.key(i);
          if (!key || !/(supplier|seller|store|business|company|profile|user|account)/i.test(key)) {
            continue;
          }
          const raw = storage.getItem(key);
          if (!raw) continue;

          if (raw.trim().startsWith('{')) {
            try {
              const parsed = JSON.parse(raw);
              for (const prop of fieldPriority) {
                const candidate =
                  (parsed && parsed[prop]) ||
                  (parsed && parsed.data && parsed.data[prop]) ||
                  (parsed && parsed.supplier && parsed.supplier[prop]) ||
                  (parsed && parsed.user && parsed.user[prop]);
                if (candidate && isValidAccountCandidate(String(candidate))) {
                  return String(candidate).trim();
                }
              }
            } catch (_) {
              // Ignore non-JSON storage values
            }
          } else if (
            /(supplier_?name|store_?name|business_?name|company_?name|supplier_?id)/i.test(key) &&
            isValidAccountCandidate(raw)
          ) {
            return raw.trim();
          }
        }
      } catch (_) {
        // Storage access may be restricted
      }
    }

    return '';
  }

  function detectActiveAccount() {
    const path = window.location.pathname.toLowerCase();
    if (path.includes('/login') || path.includes('/signin') || path.includes('/auth')) {
      return {
        key: CONFIG.defaultAccountKey,
        label: 'Default (login page)',
        detected: false,
      };
    }

    const fromDom = detectAccountFromDom();
    if (fromDom) {
      return { key: sanitizeAccountKey(fromDom), label: fromDom, detected: true };
    }

    const fromUrl = detectAccountFromUrl();
    if (fromUrl) {
      return { key: sanitizeAccountKey(fromUrl), label: fromUrl, detected: true };
    }

    const fromStorage = detectAccountFromWebStorage();
    if (fromStorage) {
      return { key: sanitizeAccountKey(fromStorage), label: fromStorage, detected: true };
    }

    return {
      key: CONFIG.defaultAccountKey,
      label: 'Default (detecting...)',
      detected: false,
    };
  }

  function getAccountStorageKey(accountKey = currentAccountKey) {
    return CONFIG.storageKeyPrefix + sanitizeAccountKey(accountKey);
  }

  function refreshActiveAccount() {
    const detected = detectActiveAccount();
    const previousKey = currentAccountKey;
    const previousLabel = currentAccountLabel;

    currentAccountKey = detected.key;
    currentAccountLabel = detected.label;

    if (previousKey !== currentAccountKey) {
      if (previousKey !== CONFIG.defaultAccountKey) {
        activeRunToken += 1;
      }
      logInfo(
        'Switched active account context: "' +
          currentAccountLabel +
          '" -> storage key "' +
          getAccountStorageKey() +
          '"'
      );
      updateStatusBadge();
    } else if (previousLabel !== currentAccountLabel) {
      updateStatusBadge();
    }

    return {
      accountKey: currentAccountKey,
      accountLabel: currentAccountLabel,
      storageKey: getAccountStorageKey(),
      detected: detected.detected,
    };
  }

  function readAccountState() {
    const storageKey = getAccountStorageKey();
    const saved = GM_getValue(storageKey, null);
    if (!saved || typeof saved !== 'object') {
      return { ...DEFAULT_ACCOUNT_STATE };
    }
    return {
      isRunning: Boolean(saved.isRunning),
      catalogIndex:
        Number.isFinite(Number(saved.catalogIndex)) && Number(saved.catalogIndex) >= 0
          ? Math.floor(Number(saved.catalogIndex))
          : 0,
      productIndex:
        Number.isFinite(Number(saved.productIndex)) && Number(saved.productIndex) >= 0
          ? Math.floor(Number(saved.productIndex))
          : 0,
    };
  }

  function writeAccountState(patch) {
    const storageKey = getAccountStorageKey();
    const current = readAccountState();
    const next = {
      isRunning: typeof patch.isRunning === 'boolean' ? patch.isRunning : current.isRunning,
      catalogIndex:
        typeof patch.catalogIndex === 'number'
          ? Math.max(0, Math.floor(patch.catalogIndex))
          : current.catalogIndex,
      productIndex:
        typeof patch.productIndex === 'number'
          ? Math.max(0, Math.floor(patch.productIndex))
          : current.productIndex,
      accountLabel: currentAccountLabel,
      updatedAt: Date.now(),
    };
    GM_setValue(storageKey, next);
    updateStatusBadge();
    return next;
  }

  const state = {
    getAccountKey() {
      return currentAccountKey;
    },
    getAccountLabel() {
      return currentAccountLabel;
    },
    getStorageKey() {
      return getAccountStorageKey();
    },
    isRunning() {
      return readAccountState().isRunning;
    },
    setRunning(value) {
      writeAccountState({ isRunning: Boolean(value) });
    },
    getCatalogIndex() {
      return readAccountState().catalogIndex;
    },
    setCatalogIndex(value) {
      writeAccountState({ catalogIndex: Math.max(0, Math.floor(Number(value) || 0)) });
    },
    getProductIndex() {
      return readAccountState().productIndex;
    },
    setProductIndex(value) {
      writeAccountState({ productIndex: Math.max(0, Math.floor(Number(value) || 0)) });
    },
    reset() {
      writeAccountState({ catalogIndex: 0, productIndex: 0 });
      updateStatusBadge(
        'Reset progress for "' + currentAccountLabel + '" to Catalog #0, Product #0.'
      );
    },
  };

  function startAutomation() {
    refreshActiveAccount();
    activeRunToken += 1;
    state.setRunning(true);
    setStatusMessage('Automation started for "' + currentAccountLabel + '".');
    logInfo(
      'Started automation [' +
        state.getStorageKey() +
        '] at catalogIndex=' +
        state.getCatalogIndex() +
        ', productIndex=' +
        state.getProductIndex()
    );
    scheduleWorkflowTick(350);
  }

  function stopAutomation(reason) {
    activeRunToken += 1;
    state.setRunning(false);
    const msg = reason || 'Automation stopped.';
    setStatusMessage(msg);
    logInfo('Stopped [' + state.getStorageKey() + ']:', msg);
  }

  function resetProgress() {
    refreshActiveAccount();
    state.reset();
    logInfo('Progress reset [' + state.getStorageKey() + ']: catalogIndex=0, productIndex=0');
  }

  GM_registerMenuCommand('Start Automation', startAutomation);
  GM_registerMenuCommand('Stop Automation', () =>
    stopAutomation('Stopped from Tampermonkey menu.')
  );
  GM_registerMenuCommand('Reset Progress', resetProgress);
  GM_registerMenuCommand('Set Gemini API Key', setGeminiApiKeyFromMenu);

  // Expose lightweight controls on unsafeWindow for quick console inspection & testing
  try {
    unsafeWindow.__meeshoAuto = {
      start: startAutomation,
      stop: stopAutomation,
      reset: resetProgress,
      setGeminiApiKey: setGeminiApiKeyFromMenu,
      refreshAccount: refreshActiveAccount,
      analyzeImagesWithGemini: (imageUrls, currentTitle) =>
        analyzeImagesWithGemini(imageUrls, currentTitle),
      analyzeHsnWithGemini: (productContext, availableHsnCodes) =>
        analyzeHsnWithGemini(productContext, availableHsnCodes),
      getState: () => ({
        accountKey: state.getAccountKey(),
        accountLabel: state.getAccountLabel(),
        storageKey: state.getStorageKey(),
        geminiKeyConfigured: Boolean(getSavedGeminiApiKey()),
        isRunning: state.isRunning(),
        catalogIndex: state.getCatalogIndex(),
        productIndex: state.getProductIndex(),
        pathname: window.location.pathname,
      }),
    };
  } catch (err) {
    logWarn('Could not attach debug hook to unsafeWindow:', err);
  }

  // ==========================================================================
  // 3. FLOATING STATUS BADGE / TOAST UI
  // ==========================================================================
  const HUD_ID = 'meesho-auto-status-hud';

  function ensureStatusBadge() {
    let hud = document.getElementById(HUD_ID);
    if (hud) return hud;
    if (!document.body) return null;

    hud = document.createElement('div');
    hud.id = HUD_ID;
    hud.setAttribute('role', 'status');
    hud.setAttribute('aria-live', 'polite');
    Object.assign(hud.style, {
      position: 'fixed',
      bottom: '16px',
      right: '16px',
      zIndex: '2147483647',
      width: '286px',
      background: '#0f172a',
      color: '#f8fafc',
      border: '1px solid #334155',
      borderRadius: '10px',
      padding: '12px 14px',
      boxShadow: '0 10px 25px rgba(15, 23, 42, 0.28)',
      fontFamily: 'system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif',
      fontSize: '12px',
      lineHeight: '1.45',
    });

    hud.innerHTML = [
      '<div style="display:flex;align-items:center;justify-content:space-between;gap:8px;margin-bottom:4px;">',
      '  <span style="font-weight:700;letter-spacing:-0.01em;color:#f8fafc;">Meesho Auto-Editor</span>',
      '  <span data-ma-status style="font-weight:600;font-size:11px;">Stopped</span>',
      '</div>',
      '<div data-ma-account style="color:#94a3b8;font-size:11px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;margin-bottom:4px;" title="">Account: Default</div>',
      '<div style="display:flex;align-items:center;gap:8px;color:#cbd5e1;font-variant-numeric:tabular-nums;margin-bottom:6px;font-size:11px;">',
      '  <span data-ma-catalog>Catalog #0</span>',
      '  <span style="color:#475569;">·</span>',
      '  <span data-ma-product>Product #0</span>',
      '  <span style="color:#475569;">·</span>',
      '  <span data-ma-vision style="color:#94a3b8;">Vision: Fallback</span>',
      '</div>',
      '<div data-ma-message style="color:#94a3b8;font-size:11px;min-height:16px;margin-bottom:10px;word-break:break-word;"></div>',
      '<div style="display:flex;align-items:center;gap:6px;">',
      '  <button type="button" data-ma-toggle style="flex:1;padding:6px 10px;border-radius:6px;border:none;font-weight:600;font-size:11px;cursor:pointer;"></button>',
      '  <button type="button" data-ma-reset style="padding:6px 10px;border-radius:6px;border:1px solid #334155;background:#1e293b;color:#e2e8f0;font-weight:500;font-size:11px;cursor:pointer;">Reset</button>',
      '</div>',
    ].join('');

    const toggleBtn = hud.querySelector('[data-ma-toggle]');
    const resetBtn = hud.querySelector('[data-ma-reset]');

    if (toggleBtn) {
      toggleBtn.addEventListener('click', () => {
        if (state.isRunning()) {
          stopAutomation('Stopped from on-page badge.');
        } else {
          startAutomation();
        }
      });
    }

    if (resetBtn) {
      resetBtn.addEventListener('click', () => {
        resetProgress();
      });
    }

    document.body.appendChild(hud);
    return hud;
  }

  function setStatusMessage(message) {
    lastStatusMessage = message;
    updateStatusBadge(message);
  }

  function updateStatusBadge(messageOverride) {
    const hud = ensureStatusBadge();
    if (!hud) return;

    if (typeof messageOverride === 'string') {
      lastStatusMessage = messageOverride;
    }

    const running = state.isRunning();
    const hasGeminiKey = Boolean(getSavedGeminiApiKey());
    const statusEl = hud.querySelector('[data-ma-status]');
    const accountEl = hud.querySelector('[data-ma-account]');
    const catalogEl = hud.querySelector('[data-ma-catalog]');
    const productEl = hud.querySelector('[data-ma-product]');
    const visionEl = hud.querySelector('[data-ma-vision]');
    const messageEl = hud.querySelector('[data-ma-message]');
    const toggleBtn = hud.querySelector('[data-ma-toggle]');

    if (statusEl) {
      statusEl.textContent = running ? 'Running' : 'Stopped';
      statusEl.style.color = running ? '#4ade80' : '#f87171';
    }
    if (accountEl) {
      accountEl.textContent = 'Account: ' + currentAccountLabel;
      accountEl.setAttribute('title', 'Storage key: ' + getAccountStorageKey());
    }
    if (catalogEl) {
      catalogEl.textContent = 'Catalog #' + state.getCatalogIndex();
    }
    if (productEl) {
      productEl.textContent = 'Product #' + state.getProductIndex();
    }
    if (visionEl) {
      visionEl.textContent = hasGeminiKey ? 'Vision: Gemini' : 'Vision: Fallback';
      visionEl.style.color = hasGeminiKey ? '#38bdf8' : '#fbbf24';
    }
    if (messageEl) {
      messageEl.textContent = lastStatusMessage;
    }
    if (toggleBtn) {
      toggleBtn.textContent = running ? 'Stop' : 'Start';
      toggleBtn.style.background = running ? '#dc2626' : '#16a34a';
      toggleBtn.style.color = '#ffffff';
    }
  }

  // ==========================================================================
  // 4. SAFE DELAYS, RESILIENT SELECTORS & REACT FORM HELPERS
  // ==========================================================================
  function assertStillRunning(runToken) {
    if (!state.isRunning() || runToken !== activeRunToken) {
      throw new AutomationStoppedError();
    }
  }

  function randomBetween(minMs, maxMs) {
    return Math.floor(minMs + Math.random() * Math.max(0, maxMs - minMs));
  }

  async function humanDelay(runToken, minMs = CONFIG.minDelayMs, maxMs = CONFIG.maxDelayMs) {
    const total = randomBetween(minMs, maxMs);
    const deadline = Date.now() + total;
    while (Date.now() < deadline) {
      assertStillRunning(runToken);
      const chunk = Math.min(200, Math.max(20, deadline - Date.now()));
      await new Promise((resolve) => setTimeout(resolve, chunk));
    }
    assertStillRunning(runToken);
  }

  function normalizeText(text) {
    return String(text || '')
      .replace(/[*:]/g, ' ')
      .replace(/\s+/g, ' ')
      .trim()
      .toLowerCase();
  }

  function isElementVisible(el) {
    if (!el || !el.isConnected) return false;
    const style = window.getComputedStyle(el);
    if (
      style.display === 'none' ||
      style.visibility === 'hidden' ||
      parseFloat(style.opacity || '1') === 0
    ) {
      return false;
    }
    const rect = el.getBoundingClientRect();
    return rect.width > 0 && rect.height > 0;
  }

  function isElementDisabled(el) {
    if (!el) return true;
    return (
      Boolean(el.disabled) ||
      el.getAttribute('aria-disabled') === 'true' ||
      el.hasAttribute('disabled')
    );
  }

  async function waitForElement(finderFn, runToken, timeoutMs = CONFIG.elementTimeoutMs, label = 'element') {
    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) {
      assertStillRunning(runToken);
      try {
        const result = finderFn();
        if (result) {
          if (Array.isArray(result) ? result.length > 0 : true) {
            return result;
          }
        }
      } catch (err) {
        logWarn('Finder threw while waiting for ' + label + ':', err);
      }
      await new Promise((resolve) => setTimeout(resolve, CONFIG.pollIntervalMs));
    }
    assertStillRunning(runToken);
    return null;
  }

  function safeClick(el) {
    if (!el) return false;
    try {
      el.scrollIntoView({ behavior: 'smooth', block: 'center', inline: 'nearest' });
    } catch (_) {}
    if (typeof el.focus === 'function') {
      try {
        el.focus({ preventScroll: true });
      } catch (_) {}
    }

    const mouseEventInit = { bubbles: true, cancelable: true, view: window };
    el.dispatchEvent(new PointerEvent('pointerdown', mouseEventInit));
    el.dispatchEvent(new MouseEvent('mousedown', mouseEventInit));
    el.dispatchEvent(new PointerEvent('pointerup', mouseEventInit));
    el.dispatchEvent(new MouseEvent('mouseup', mouseEventInit));
    el.click();
    return true;
  }

  function setNativeInputValue(inputEl, value) {
    const proto =
      inputEl instanceof HTMLTextAreaElement
        ? window.HTMLTextAreaElement.prototype
        : window.HTMLInputElement.prototype;
    const descriptor = Object.getOwnPropertyDescriptor(proto, 'value');

    if (descriptor && typeof descriptor.set === 'function') {
      descriptor.set.call(inputEl, value);
    } else {
      inputEl.value = value;
    }

    inputEl.dispatchEvent(new Event('input', { bubbles: true }));
    inputEl.dispatchEvent(new Event('change', { bubbles: true }));
  }

  function isPlaceholderValue(text) {
    const norm = normalizeText(text);
    if (!norm) return true;
    return (
      norm === '-' ||
      norm === '--' ||
      norm === 'none' ||
      norm === 'select' ||
      norm.startsWith('select ') ||
      norm.startsWith('choose ') ||
      norm.startsWith('enter ') ||
      norm.startsWith('search ')
    );
  }

  function findClickableByLabels(labels, root = document) {
    const normalizedTargets = labels.map(normalizeText);
    const candidates = Array.from(
      root.querySelectorAll('button, a, [role="button"], [role="menuitem"], [tabindex="0"]')
    ).filter((el) => isElementVisible(el) && !isElementDisabled(el) && !el.closest('#' + HUD_ID));

    for (const target of normalizedTargets) {
      const exact = candidates.find((el) => {
        const text = normalizeText(el.textContent);
        const aria = normalizeText(el.getAttribute('aria-label'));
        const testId = normalizeText(el.getAttribute('data-testid'));
        return text === target || aria === target || testId === target;
      });
      if (exact) return exact;
    }

    for (const target of normalizedTargets) {
      const partial = candidates.find((el) => {
        const text = normalizeText(el.textContent);
        const aria = normalizeText(el.getAttribute('aria-label'));
        return text.includes(target) || aria.includes(target);
      });
      if (partial) return partial;
    }

    return null;
  }

  function findAllFieldMatches(aliases) {
    const normalizedAliases = aliases.map(normalizeText);
    const matches = [];
    const seenControls = new Set();

    const addMatch = (control, container) => {
      if (!control || seenControls.has(control) || control.closest('#' + HUD_ID)) return;
      seenControls.add(control);
      matches.push({ control, container: container || control.parentElement });
    };

    // Strategy 1: Direct input / select / textarea / combobox attribute matching
    const directControls = Array.from(
      document.querySelectorAll(
        'input:not([type="hidden"]), textarea, select, [role="combobox"], [aria-haspopup="listbox"]'
      )
    ).filter(isElementVisible);

    for (const ctrl of directControls) {
      const attrs = [
        ctrl.getAttribute('aria-label'),
        ctrl.getAttribute('placeholder'),
        ctrl.getAttribute('name'),
        ctrl.getAttribute('data-testid'),
        ctrl.getAttribute('id'),
      ].map(normalizeText);

      if (normalizedAliases.some((alias) => attrs.some((a) => a === alias || a.includes(alias)))) {
        const container =
          ctrl.closest(
            '.MuiFormControl-root, [class*="FormControl" i], [class*="field" i], [class*="input" i], [class*="select" i]'
          ) || ctrl.parentElement;
        addMatch(ctrl, container);
      }
    }

    // Strategy 2: <label> elements (htmlFor or enclosing field container)
    const labels = Array.from(document.querySelectorAll('label')).filter(isElementVisible);
    for (const labelEl of labels) {
      const labelText = normalizeText(labelEl.textContent);
      if (
        !normalizedAliases.some(
          (alias) => labelText === alias || labelText.startsWith(alias + ' ')
        )
      ) {
        continue;
      }

      if (labelEl.htmlFor) {
        const byFor = document.getElementById(labelEl.htmlFor);
        if (byFor && isElementVisible(byFor)) {
          addMatch(byFor, labelEl.parentElement || byFor.parentElement);
          continue;
        }
      }

      let scope = labelEl.parentElement;
      for (let depth = 0; depth < 4 && scope; depth += 1) {
        const found = scope.querySelector(
          'input:not([type="hidden"]), textarea, select, [role="combobox"], [aria-haspopup="listbox"], [class*="select" i][tabindex]'
        );
        if (found && isElementVisible(found)) {
          addMatch(found, scope);
          break;
        }
        scope = scope.parentElement;
      }
    }

    // Strategy 3: Generic visible text label nodes in React/MUI layouts
    const textNodes = Array.from(
      document.querySelectorAll('span, p, div, legend, h4, h5, h6')
    ).filter((el) => {
      if (!isElementVisible(el) || el.closest('#' + HUD_ID)) return false;
      if (el.children.length > 2) return false;
      const text = normalizeText(el.textContent);
      return normalizedAliases.some((alias) => text === alias);
    });

    for (const node of textNodes) {
      let scope = node.parentElement;
      for (let depth = 0; depth < 4 && scope; depth += 1) {
        const found = scope.querySelector(
          'input:not([type="hidden"]), textarea, select, [role="combobox"], [aria-haspopup="listbox"], [role="button"]'
        );
        if (found && isElementVisible(found) && found !== node) {
          addMatch(found, scope);
          break;
        }
        scope = scope.parentElement;
      }
    }

    return matches;
  }

  function findFieldMatch(fieldConfig) {
    const all = findAllFieldMatches(fieldConfig.aliases || [fieldConfig.label]);
    return all.length > 0 ? all[0] : null;
  }

  function getCurrentFieldValue(control, container, aliases) {
    if (!control) return '';

    if (control.tagName === 'SELECT') {
      const opt = control.options[control.selectedIndex];
      const val = (control.value || '').trim();
      const text = opt ? (opt.textContent || '').trim() : '';
      if (!val || isPlaceholderValue(text)) return '';
      return text || val;
    }

    if (control.tagName === 'INPUT' || control.tagName === 'TEXTAREA') {
      const val = (control.value || '').trim();
      if (val && !isPlaceholderValue(val)) return val;
    }

    if (container) {
      const hiddenInput = container.querySelector('input[type="hidden"]');
      if (hiddenInput && hiddenInput.value && !isPlaceholderValue(hiddenInput.value)) {
        return hiddenInput.value.trim();
      }

      const chips = Array.from(
        container.querySelectorAll(
          '.MuiChip-label, [class*="multiValue" i], [class*="chip" i], [class*="tag" i]'
        )
      )
        .filter(isElementVisible)
        .map((c) => (c.textContent || '').trim())
        .filter((t) => t && !isPlaceholderValue(t));
      if (chips.length > 0) {
        return chips.join(', ');
      }
    }

    if (control.tagName !== 'INPUT' && control.tagName !== 'TEXTAREA') {
      const displayText = (control.textContent || '').trim();
      const normDisplay = normalizeText(displayText);
      const isJustLabel = (aliases || []).map(normalizeText).includes(normDisplay);
      if (displayText && !isJustLabel && !isPlaceholderValue(displayText)) {
        return displayText;
      }
    }

    return '';
  }

  function findVisibleDropdownOptions() {
    const selectors = [
      '[role="listbox"] [role="option"]',
      '[role="option"]',
      '[role="menu"] [role="menuitem"]',
      '.MuiMenuItem-root',
      '.MuiAutocomplete-option',
      'li[data-value]',
      '[class*="dropdown" i] li',
      '[class*="popover" i] li',
      '[class*="menu" i] [class*="option" i]',
    ];

    const seen = new Set();
    const results = [];
    for (const sel of selectors) {
      const nodes = document.querySelectorAll(sel);
      for (const node of nodes) {
        if (
          !seen.has(node) &&
          isElementVisible(node) &&
          !isElementDisabled(node) &&
          !node.closest('#' + HUD_ID)
        ) {
          seen.add(node);
          results.push(node);
        }
      }
    }
    return results;
  }

  function findOpenDropdownSearchInput(control) {
    // 1. Newly focused editable input
    if (
      document.activeElement &&
      document.activeElement.tagName === 'INPUT' &&
      !document.activeElement.readOnly &&
      isElementVisible(document.activeElement)
    ) {
      return document.activeElement;
    }

    // 2. Search box inside an open popover / menu / listbox
    const searchSelectors = [
      '[role="listbox"] input:not([type="hidden"])',
      '[role="presentation"] input[type="search"]',
      '[role="presentation"] input[placeholder*="search" i]',
      '[class*="popover" i] input:not([type="hidden"])',
      '[class*="dropdown" i] input[placeholder*="search" i]',
      '[class*="menu" i] input[placeholder*="search" i]',
    ];
    for (const sel of searchSelectors) {
      const input = Array.from(document.querySelectorAll(sel)).find(
        (el) => isElementVisible(el) && !el.readOnly && !el.closest('#' + HUD_ID)
      );
      if (input) return input;
    }

    // 3. The control itself if it is an editable input
    if (control && control.tagName === 'INPUT' && !control.readOnly) {
      return control;
    }

    return null;
  }

  function closeOpenDropdown() {
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
  }

  async function selectDropdownOptionByCandidates(targetCandidates, runToken) {
    const normalizedCandidates = targetCandidates
      .map((c) => normalizeText(c))
      .filter(Boolean);

    const options = await waitForElement(
      () => {
        const list = findVisibleDropdownOptions();
        return list.length > 0 ? list : null;
      },
      runToken,
      2800,
      'dropdown options'
    );

    if (!options || options.length === 0) return false;

    // 1. Exact match against any candidate
    for (const candidate of normalizedCandidates) {
      const exact = options.find((opt) => normalizeText(opt.textContent) === candidate);
      if (exact) {
        safeClick(exact);
        await humanDelay(runToken, 250, 450);
        return true;
      }
    }

    // 2. Starts-with or contains match against any candidate
    for (const candidate of normalizedCandidates) {
      const partial = options.find((opt) => {
        const optText = normalizeText(opt.textContent);
        return optText.startsWith(candidate) || optText.includes(candidate);
      });
      if (partial) {
        safeClick(partial);
        await humanDelay(runToken, 250, 450);
        return true;
      }
    }

    logWarn('Dropdown opened, but no option matched:', targetCandidates.join(' | '));
    return false;
  }

  async function fillSingleField(fieldConfig, runToken) {
    const match = findFieldMatch(fieldConfig);
    if (!match) {
      logWarn('Field not found on edit page:', fieldConfig.label);
      return 'missing';
    }

    const { control, container } = match;
    const existing = getCurrentFieldValue(control, container, fieldConfig.aliases);
    const shouldOverwrite = Boolean(fieldConfig.overwriteExisting);

    if (existing && !shouldOverwrite) {
      logInfo('Skipping "' + fieldConfig.label + '" — already populated with:', existing);
      return 'skipped';
    }

    if (existing && normalizeText(existing) === normalizeText(fieldConfig.value)) {
      logInfo('Field "' + fieldConfig.label + '" already matches target value:', existing);
      return 'skipped';
    }

    logInfo(
      (existing ? 'Updating' : 'Filling') + ' "' + fieldConfig.label + '" ->',
      fieldConfig.value.length > 90
        ? fieldConfig.value.slice(0, 90) + '...'
        : fieldConfig.value
    );

    const valueCandidates = [
      fieldConfig.value,
      ...(Array.isArray(fieldConfig.valueFallbacks) ? fieldConfig.valueFallbacks : []),
    ];

    // Case A: Native <select>
    if (control.tagName === 'SELECT') {
      for (const candidate of valueCandidates) {
        const normTarget = normalizeText(candidate);
        const option = Array.from(control.options).find(
          (opt) =>
            normalizeText(opt.textContent) === normTarget ||
            normalizeText(opt.value) === normTarget ||
            normalizeText(opt.textContent).includes(normTarget)
        );
        if (option) {
          control.value = option.value;
          control.dispatchEvent(new Event('input', { bubbles: true }));
          control.dispatchEvent(new Event('change', { bubbles: true }));
          return 'filled';
        }
      }
      logWarn('No matching <option> inside <select> for:', fieldConfig.label);
      return 'failed';
    }

    // Case B: Custom / Searchable React dropdown or combobox
    const isCombobox =
      fieldConfig.typeHint === 'dropdown' ||
      control.getAttribute('role') === 'combobox' ||
      control.getAttribute('aria-haspopup') === 'listbox' ||
      control.readOnly ||
      (control.tagName !== 'INPUT' && control.tagName !== 'TEXTAREA');

    if (isCombobox) {
      safeClick(control);
      await humanDelay(runToken, 300, 600);

      const searchInput = findOpenDropdownSearchInput(control);
      if (searchInput) {
        setNativeInputValue(searchInput, fieldConfig.value);
        await humanDelay(runToken, 400, 700);
      }

      const selected = await selectDropdownOptionByCandidates(valueCandidates, runToken);
      if (selected) return 'filled';

      // Retry without search filter in case the search box narrowed out synonym options
      if (searchInput && valueCandidates.length > 1) {
        setNativeInputValue(searchInput, '');
        await humanDelay(runToken, 300, 500);
        const retrySelected = await selectDropdownOptionByCandidates(valueCandidates, runToken);
        if (retrySelected) return 'filled';
      }

      if (searchInput && searchInput.value.trim() && fieldConfig.typeHint !== 'dropdown') {
        searchInput.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
        searchInput.blur();
        return 'filled';
      }

      closeOpenDropdown();
      return 'failed';
    }

    // Case C: Standard React-controlled <input> or <textarea>
    safeClick(control);
    setNativeInputValue(control, fieldConfig.value);
    await humanDelay(runToken, 250, 500);

    const options = findVisibleDropdownOptions();
    if (options.length > 0 && control.tagName !== 'TEXTAREA') {
      await selectDropdownOptionByCandidates(valueCandidates, runToken);
    } else {
      control.dispatchEvent(new Event('blur', { bubbles: true }));
    }

    return 'filled';
  }

  // ==========================================================================
  // 5. PRODUCT IMAGE EXTRACTION & GEMINI VISION SEO ENGINE
  // ==========================================================================
  function extractProductImages() {
    const slotOrder = ['Front Image', 'Image 2', 'Image 3', 'Image 4'];
    const discovered = [];
    const seenUrls = new Set();

    const addImage = (label, url) => {
      const cleanUrl = String(url || '').trim();
      if (!cleanUrl || seenUrls.has(cleanUrl)) return;
      if (!/^https?:\/\//i.test(cleanUrl) && !/^data:image\//i.test(cleanUrl)) return;
      if (/\.svg(?:\?|$)/i.test(cleanUrl) || /logo|icon|placeholder/i.test(cleanUrl)) return;
      seenUrls.add(cleanUrl);
      discovered.push({ label, url: cleanUrl });
    };

    // Pass 1: Match explicitly labeled image slots ("Front Image", "Image 2", "Image 3", "Image 4")
    const labelNodes = Array.from(document.querySelectorAll('span, p, div, label')).filter((el) => {
      if (!isElementVisible(el) || el.closest('#' + HUD_ID) || el.children.length > 2) return false;
      const t = normalizeText(el.textContent);
      return slotOrder.some((slot) => t === normalizeText(slot));
    });

    for (const slotLabel of slotOrder) {
      const normSlot = normalizeText(slotLabel);
      const matchingNode = labelNodes.find((el) => normalizeText(el.textContent) === normSlot);
      if (!matchingNode) continue;

      let scope = matchingNode.parentElement;
      for (let depth = 0; depth < 4 && scope; depth += 1) {
        const img = Array.from(scope.querySelectorAll('img')).find((imgEl) => {
          if (!isElementVisible(imgEl)) return false;
          const rect = imgEl.getBoundingClientRect();
          return rect.width >= 36 && rect.height >= 36;
        });
        if (img && (img.currentSrc || img.src)) {
          addImage(slotLabel, img.currentSrc || img.src);
          break;
        }
        scope = scope.parentElement;
      }
    }

    // Pass 2: Fallback — collect remaining visible product gallery images inside the edit form
    if (discovered.length < 4) {
      const allImgs = Array.from(document.querySelectorAll('img')).filter((imgEl) => {
        if (!isElementVisible(imgEl) || imgEl.closest('#' + HUD_ID)) return false;
        if (imgEl.closest('nav, aside, header')) return false;
        const rect = imgEl.getBoundingClientRect();
        return rect.width >= 48 && rect.height >= 48;
      });

      for (const img of allImgs) {
        if (discovered.length >= 4) break;
        const nextLabel = slotOrder[discovered.length] || 'Image ' + (discovered.length + 1);
        addImage(nextLabel, img.currentSrc || img.src);
      }
    }

    return {
      slots: discovered.slice(0, 4),
      urls: discovered.slice(0, 4).map((item) => item.url),
    };
  }

  function gmRequest(options) {
    return new Promise((resolve, reject) => {
      GM_xmlhttpRequest({
        timeout: options.timeout || CONFIG.geminiTimeoutMs,
        ...options,
        onload: (response) => resolve(response),
        onerror: (err) => reject(new Error('Network error during GM_xmlhttpRequest: ' + String(err))),
        ontimeout: () => reject(new Error('Request timed out after ' + (options.timeout || CONFIG.geminiTimeoutMs) + 'ms')),
      });
    });
  }

  function blobToBase64(blob) {
    return new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onloadend = () => {
        const result = String(reader.result || '');
        const commaIdx = result.indexOf(',');
        resolve(commaIdx !== -1 ? result.slice(commaIdx + 1) : result);
      };
      reader.onerror = () => reject(new Error('Failed to read image blob as base64.'));
      reader.readAsDataURL(blob);
    });
  }

  async function fetchImageAsInlinePart(url) {
    if (url.startsWith('data:image/')) {
      const match = url.match(/^data:(image\/[a-zA-Z0-9.+-]+);base64,(.+)$/);
      if (match) {
        return { inlineData: { mimeType: match[1], data: match[2] } };
      }
      return null;
    }

    const res = await gmRequest({
      method: 'GET',
      url,
      responseType: 'blob',
      timeout: 15000,
    });

    if (res.status < 200 || res.status >= 300 || !res.response) {
      throw new Error('HTTP ' + res.status + ' fetching image: ' + url);
    }

    const blob = res.response;
    const mimeType =
      blob.type && blob.type.startsWith('image/') ? blob.type : 'image/jpeg';
    const base64Data = await blobToBase64(blob);
    return {
      inlineData: {
        mimeType,
        data: base64Data,
      },
    };
  }

  function getColorFallbackCandidates(colorName) {
    const c = normalizeText(colorName);
    const synonymMap = {
      gold: ['Gold', 'Golden', 'Metallic Gold', 'Yellow'],
      golden: ['Gold', 'Golden', 'Yellow'],
      'rose gold': ['Rose Gold', 'Gold', 'Pink', 'Peach'],
      silver: ['Silver', 'Grey', 'White'],
      maroon: ['Maroon', 'Red', 'Wine'],
      red: ['Red', 'Maroon', 'Crimson'],
      pink: ['Pink', 'Baby Pink', 'Rani Pink', 'Magenta'],
      magenta: ['Magenta', 'Pink', 'Rani Pink'],
      green: ['Green', 'Dark Green', 'Mehendi', 'Bottle Green'],
      blue: ['Blue', 'Navy Blue', 'Royal Blue', 'Sky Blue'],
      'navy blue': ['Navy Blue', 'Blue'],
      black: ['Black'],
      white: ['White', 'Off White', 'Cream', 'Ivory'],
      cream: ['Cream', 'Off White', 'Beige', 'White'],
      beige: ['Beige', 'Cream', 'Gold'],
      yellow: ['Yellow', 'Mustard', 'Gold'],
      orange: ['Orange', 'Peach'],
      peach: ['Peach', 'Pink', 'Orange'],
      purple: ['Purple', 'Violet', 'Lavender'],
      multicolor: ['Multicolor', 'Multi', 'Multi Color'],
      copper: ['Copper', 'Bronze', 'Brown', 'Gold'],
    };

    const list = synonymMap[c] ? [...synonymMap[c]] : [colorName];
    if (!list.includes(colorName)) list.unshift(colorName);
    return list;
  }

  function buildFallbackSeoAnalysis(currentTitle, imageUrls) {
    const titleText = String(currentTitle || '').trim();

    // Extract meter length from existing title or fall back to CONFIG.fallbackMeterLength
    const meterMatch = titleText.match(
      /(\d+(?:\.\d+)?)\s*(?:m|mtr|mtrs|meter|meters|metre|metres)\b/i
    );
    const meter = meterMatch ? meterMatch[1] : CONFIG.fallbackMeterLength;

    // Detect color from existing title or fall back to CONFIG.fallbackColor
    const knownColors = [
      'Rose Gold',
      'Navy Blue',
      'Multicolor',
      'Gold',
      'Silver',
      'Maroon',
      'Magenta',
      'Red',
      'Pink',
      'Green',
      'Blue',
      'Black',
      'White',
      'Cream',
      'Beige',
      'Yellow',
      'Orange',
      'Peach',
      'Purple',
      'Copper',
    ];
    const matchedColor =
      knownColors.find((c) => new RegExp('\\b' + c + '\\b', 'i').test(titleText)) ||
      CONFIG.fallbackColor;

    const includedComponents = meter + ' Meter Reel';
    const productName =
      'LAVITRA LACE ' +
      matchedColor +
      ' Designer Embroidered Lace Border Roll (' +
      meter +
      ' Meter Reel) for Saree, Dupatta, Blouse & Lehenga';

    const description =
      'Upgrade ethnic and festive outfits with this premium LAVITRA LACE ' +
      matchedColor +
      ' designer lace border reel (' +
      includedComponents +
      '). Crafted from durable cloth material with neat finishing, this ' +
      meter +
      ' meter lace roll is ideal for saree borders, dupatta edging, designer blouses, lehenga hems, kurtis, suits, and DIY sewing or embroidery craft projects. Keywords: ' +
      CONFIG.seoKeywords +
      '.';

    logInfo(
      'Using fallback SEO analysis (images detected=' +
        (imageUrls ? imageUrls.length : 0) +
        ', meter=' +
        meter +
        ', color=' +
        matchedColor +
        '). Set a Gemini API key via menu for live 4-image vision inspection.'
    );

    return {
      source: 'fallback',
      meterLength: meter,
      color: matchedColor,
      includedComponents,
      productName,
      description,
      visualInsights: 'Fallback heuristic derived from existing metadata.',
    };
  }

  /**
   * Configurable hook: Analyzes Front Image + Image 2-4 using the Gemini Vision API.
   * Uses the API key saved via "Set Gemini API Key" menu command, with safe fallback
   * if no API key is configured or if the request fails.
   */
  async function analyzeImagesWithGemini(imageUrls, currentTitle) {
    const apiKey = getSavedGeminiApiKey();
    const validUrls = Array.isArray(imageUrls) ? imageUrls.slice(0, 4) : [];

    if (!apiKey) {
      logWarn('No Gemini API key configured yet — running safe fallback SEO generator.');
      return buildFallbackSeoAnalysis(currentTitle, validUrls);
    }

    if (validUrls.length === 0) {
      logWarn('No product image URLs found on edit page — running safe fallback SEO generator.');
      return buildFallbackSeoAnalysis(currentTitle, validUrls);
    }

    try {
      logInfo(
        'Fetching ' + validUrls.length + ' product image(s) for Gemini (' + CONFIG.geminiModel + ')...'
      );
      const imageParts = [];
      for (let i = 0; i < validUrls.length; i += 1) {
        try {
          const part = await fetchImageAsInlinePart(validUrls[i]);
          if (part) {
            const slotName = i === 0 ? 'Front Image' : 'Image ' + (i + 1);
            imageParts.push({ text: slotName + ':' });
            imageParts.push(part);
          }
        } catch (imgErr) {
          logWarn('Skipping unreadable image #' + (i + 1) + ':', imgErr.message);
        }
      }

      if (imageParts.length === 0) {
        throw new Error('None of the product images could be fetched for vision analysis.');
      }

      const promptText = [
        'You are an e-commerce catalog SEO expert for Meesho Supplier Panel specializing in Indian lace & garment borders (Brand: LAVITRA LACE, Material: Cloth).',
        'Inspect the attached product images carefully (Front Image is first, followed by Image 2 to Image 4) along with the existing title: "' +
          (currentTitle || 'None') +
          '".',
        'Tasks:',
        '1. Read the EXACT meter length printed/shown on Front Image (for example "9 Meter" or "9 Meter Roll" -> meterLength: "9"). If not visible, infer from the title or use "' +
          CONFIG.fallbackMeterLength +
          '".',
        '2. Identify the primary Meesho Color shown across the images (single clean color name like "Gold", "Silver", "Maroon", "Red", "Pink", "Multicolor").',
        '3. Set includedComponents strictly to "<X> Meter Reel" using the meter length from Front Image (e.g., "9 Meter Reel").',
        '4. Observe visual details across Front Image and Image 2-4 (pattern, width, zari/sequin/gota/cutwork/floral/scallop finish, reel packaging).',
        '5. Write an SEO-friendly productName (max 125 characters, clean title case, no emojis, include brand/style, color, lace/border/saree/dupatta/blouse/lehenga keywords, and "<X> Meter Reel").',
        '6. Write an SEO-friendly description (2-4 crisp sentences incorporating the Front Image meter reel length, visual design details observed in Image 2-4, ideal uses for saree, dupatta, blouse, lehenga, suit, craft/sewing, and keywords: ' +
          CONFIG.seoKeywords +
          ').',
      ].join('\n');

      const requestBody = {
        contents: [
          {
            role: 'user',
            parts: [...imageParts, { text: promptText }],
          },
        ],
        generationConfig: {
          responseMimeType: 'application/json',
          responseSchema: {
            type: 'OBJECT',
            properties: {
              meterLength: {
                type: 'STRING',
                description: 'Numeric meter length shown on Front Image, e.g. "9" or "4.5".',
              },
              color: {
                type: 'STRING',
                description: 'Primary Meesho dropdown color name, e.g. "Gold".',
              },
              includedComponents: {
                type: 'STRING',
                description: 'Formatted as "<X> Meter Reel", e.g. "9 Meter Reel".',
              },
              visualInsights: {
                type: 'STRING',
                description: 'Short summary of visual details observed in Front Image and Image 2-4.',
              },
              productName: {
                type: 'STRING',
                description: 'SEO-friendly Meesho product title under 125 characters.',
              },
              description: {
                type: 'STRING',
                description: 'SEO-friendly Meesho product description with relevant lace/garment keywords.',
              },
            },
            required: [
              'meterLength',
              'color',
              'includedComponents',
              'productName',
              'description',
            ],
          },
        },
      };

      const endpoint =
        'https://generativelanguage.googleapis.com/v1beta/models/' +
        encodeURIComponent(CONFIG.geminiModel) +
        ':generateContent';

      const response = await gmRequest({
        method: 'POST',
        url: endpoint,
        headers: {
          'Content-Type': 'application/json',
          'x-goog-api-key': apiKey,
        },
        data: JSON.stringify(requestBody),
        timeout: CONFIG.geminiTimeoutMs,
      });

      if (response.status < 200 || response.status >= 300) {
        throw new Error(
          'Gemini API HTTP ' + response.status + ': ' + String(response.responseText || '').slice(0, 240)
        );
      }

      const payload = JSON.parse(response.responseText);
      const rawText =
        payload &&
        payload.candidates &&
        payload.candidates[0] &&
        payload.candidates[0].content &&
        payload.candidates[0].content.parts &&
        payload.candidates[0].content.parts[0] &&
        payload.candidates[0].content.parts[0].text;

      if (!rawText) {
        throw new Error('Gemini response did not contain JSON text.');
      }

      const cleanedJson = rawText.replace(/^```json\s*/i, '').replace(/```\s*$/i, '').trim();
      const parsed = JSON.parse(cleanedJson);

      const meterClean =
        String(parsed.meterLength || '')
          .replace(/[^0-9.]/g, '')
          .trim() || CONFIG.fallbackMeterLength;
      const colorClean = String(parsed.color || '').trim() || CONFIG.fallbackColor;
      const includedClean =
        String(parsed.includedComponents || '').trim() || meterClean + ' Meter Reel';

      logInfo(
        'Gemini vision complete | meter=' +
          meterClean +
          ' | color=' +
          colorClean +
          ' | included=' +
          includedClean +
          ' | insights=' +
          (parsed.visualInsights || 'n/a')
      );

      return {
        source: 'gemini',
        meterLength: meterClean,
        color: colorClean,
        includedComponents: includedClean,
        productName: String(parsed.productName || '').trim(),
        description: String(parsed.description || '').trim(),
        visualInsights: String(parsed.visualInsights || '').trim(),
      };
    } catch (err) {
      logError('Gemini vision analysis failed — falling back safely:', err);
      return buildFallbackSeoAnalysis(currentTitle, validUrls);
    }
  }

  // ==========================================================================
  // 6. HSN CODE (5% GST) — DROPDOWN SCROLL + GEMINI AI SELECTION
  // ==========================================================================
  function extractUpperHsnHint() {
    const hsnNodes = Array.from(document.querySelectorAll('div, span, p, label, input')).filter(
      (el) => {
        if (!isElementVisible(el) || el.closest('#' + HUD_ID)) return false;
        const text = (el.value || el.textContent || '').trim();
        return /\bhsn\b/i.test(text) && text.length < 180;
      }
    );

    hsnNodes.sort((a, b) => a.getBoundingClientRect().top - b.getBoundingClientRect().top);

    for (const node of hsnNodes) {
      const container = node.closest('div, section') || node.parentElement;
      const combined = ((container ? container.textContent : '') || node.textContent || '').trim();
      const codeMatch = combined.match(/\b(\d{4,8})\b/);
      if (codeMatch) {
        return {
          code: codeMatch[1],
          rawText: combined.replace(/\s+/g, ' ').slice(0, 120),
          top: node.getBoundingClientRect().top,
        };
      }
    }

    return { code: '', rawText: '', top: 0 };
  }

  function findDropdownScrollContainer(options) {
    const directCandidates = [
      '[role="listbox"]',
      '.MuiAutocomplete-listbox',
      '.MuiMenu-list',
      '[class*="listbox" i]',
      '[class*="dropdown" i] [class*="list" i]',
      '[class*="menu" i] [class*="list" i]',
      '[class*="popover" i] [class*="scroll" i]',
    ];

    for (const sel of directCandidates) {
      const el = Array.from(document.querySelectorAll(sel)).find(
        (node) => isElementVisible(node) && !node.closest('#' + HUD_ID)
      );
      if (el && el.scrollHeight > el.clientHeight + 4) {
        return el;
      }
    }

    // Walk up from the first visible dropdown option to locate its scrollable parent container
    if (options && options.length > 0) {
      let parent = options[0].parentElement;
      for (let depth = 0; depth < 6 && parent && parent !== document.body; depth += 1) {
        const style = window.getComputedStyle(parent);
        const overflowY = style.overflowY || style.overflow || '';
        const isScrollableStyle = /(auto|scroll|overlay)/i.test(overflowY);
        if (parent.scrollHeight > parent.clientHeight + 4 && isScrollableStyle) {
          return parent;
        }
        parent = parent.parentElement;
      }
      // Fallback: return nearest ancestor with scrollHeight > clientHeight even without explicit overflowY
      parent = options[0].parentElement;
      for (let depth = 0; depth < 6 && parent && parent !== document.body; depth += 1) {
        if (parent.scrollHeight > parent.clientHeight + 4) {
          return parent;
        }
        parent = parent.parentElement;
      }
    }

    return null;
  }

  async function collectAllHsnOptionsFromDropdown(runToken) {
    const initialOptions = await waitForElement(
      () => {
        const list = findVisibleDropdownOptions();
        return list.length > 0 ? list : null;
      },
      runToken,
      3000,
      'HSN dropdown options'
    );

    if (!initialOptions || initialOptions.length === 0) {
      return { optionsList: [], scrollContainer: null };
    }

    const collected = new Map();
    const recordVisibleOptions = () => {
      let added = 0;
      const visible = findVisibleDropdownOptions();
      for (const opt of visible) {
        const label = (opt.textContent || '').replace(/\s+/g, ' ').trim();
        const norm = normalizeText(label);
        if (!label || !norm || isPlaceholderValue(label)) continue;
        if (!collected.has(norm)) {
          collected.set(norm, label);
          added += 1;
        }
      }
      return added;
    };

    recordVisibleOptions();

    const scrollContainer = findDropdownScrollContainer(initialOptions);
    if (scrollContainer) {
      logInfo(
        'Scrolling lower HSN dropdown container (scrollHeight=' +
          scrollContainer.scrollHeight +
          ', clientHeight=' +
          scrollContainer.clientHeight +
          ') to collect all HSN codes...'
      );

      scrollContainer.scrollTop = 0;
      await humanDelay(runToken, 180, 280);
      recordVisibleOptions();

      let stagnantSteps = 0;
      for (let step = 0; step < CONFIG.hsnMaxScrollSteps; step += 1) {
        assertStillRunning(runToken);
        const prevTop = scrollContainer.scrollTop;
        const stepSize = Math.max(110, Math.floor(scrollContainer.clientHeight * 0.75));
        scrollContainer.scrollTop = prevTop + stepSize;
        scrollContainer.dispatchEvent(new Event('scroll', { bubbles: true }));

        await humanDelay(runToken, 180, 280);
        const addedNow = recordVisibleOptions();

        const reachedBottom =
          scrollContainer.scrollTop + scrollContainer.clientHeight >=
            scrollContainer.scrollHeight - 2 || scrollContainer.scrollTop === prevTop;

        if (addedNow === 0) {
          stagnantSteps += 1;
        } else {
          stagnantSteps = 0;
        }

        if (reachedBottom && stagnantSteps >= 2) break;
        if (stagnantSteps >= 4) break;
      }

      // Reset scroll position to top cleanly
      scrollContainer.scrollTop = 0;
      scrollContainer.dispatchEvent(new Event('scroll', { bubbles: true }));
      await humanDelay(runToken, 180, 260);
    } else {
      logInfo('HSN dropdown has no scrollable overflow; collected visible options directly.');
    }

    const optionsList = Array.from(collected.values());
    logInfo('Collected ' + optionsList.length + ' unique HSN option(s):', optionsList);
    return { optionsList, scrollContainer };
  }

  function buildFallbackHsnSelection(productContext, availableHsnCodes) {
    const list = Array.isArray(availableHsnCodes) ? availableHsnCodes : [];
    const upperCode = String((productContext && productContext.upperHsnCode) || '').trim();
    const hasFivePercentRegex = /(?:\b5\s*%\s*(?:gst)?\b|gst\s*[:\-]?\s*5\s*%)/i;

    // 1. Explicit 5% GST option matching upper HSN code
    if (upperCode) {
      const exact5 = list.find(
        (item) => hasFivePercentRegex.test(item) && item.includes(upperCode)
      );
      if (exact5) {
        return {
          selectedHsn: exact5,
          gstRate: '5%',
          reason: 'Fallback matched explicit 5% GST option aligned with upper HSN ' + upperCode + '.',
          source: 'fallback',
        };
      }
    }

    // 2. Any option explicitly mentioning 5% GST
    const any5 = list.find((item) => hasFivePercentRegex.test(item));
    if (any5) {
      return {
        selectedHsn: any5,
        gstRate: '5%',
        reason: 'Fallback matched explicit 5% GST option in dropdown.',
        source: 'fallback',
      };
    }

    // 3. Preferred 5% GST textile/lace/embroidery HSN code prefix (e.g. 5804, 5808, 5806, 5810)
    const preferredMatch = list.find((item) =>
      CONFIG.preferredHsn5PercentCodes.some((code) => item.includes(code))
    );
    if (preferredMatch) {
      return {
        selectedHsn: preferredMatch,
        gstRate: '5%',
        reason: 'Fallback matched preferred 5% GST lace/embroidery HSN prefix.',
        source: 'fallback',
      };
    }

    // 4. Align with upper HSN code if present
    if (upperCode) {
      const upperMatch = list.find((item) => item.includes(upperCode));
      if (upperMatch) {
        return {
          selectedHsn: upperMatch,
          gstRate: '5%',
          reason: 'Fallback aligned lower HSN with upper HSN ' + upperCode + '.',
          source: 'fallback',
        };
      }
    }

    return {
      selectedHsn: '',
      gstRate: '',
      reason: 'No 5% GST HSN option could be identified in fallback mode.',
      source: 'fallback',
    };
  }

  /**
   * Configurable hook: Uses Gemini API (via stored GM API key) to determine which
   * HSN option from the scrolled Meesho dropdown applies to 5% GST for this product.
   * Falls back cleanly to deterministic 5% GST / lace HSN matching if no key is set.
   */
  async function analyzeHsnWithGemini(productContext, availableHsnCodes) {
    const optionsList = Array.isArray(availableHsnCodes)
      ? availableHsnCodes.map((s) => String(s || '').trim()).filter(Boolean)
      : [];

    if (optionsList.length === 0) {
      return {
        selectedHsn: '',
        gstRate: '',
        reason: 'No HSN options available to evaluate.',
        source: 'fallback',
      };
    }

    const apiKey = getSavedGeminiApiKey();
    if (!apiKey) {
      logWarn('No Gemini API key configured — using safe fallback for 5% GST HSN selection.');
      return buildFallbackHsnSelection(productContext, optionsList);
    }

    try {
      const ctx = productContext || {};
      const promptText = [
        'You are an Indian GST & HSN classification specialist for Meesho Supplier Panel.',
        'Select the SINGLE best HSN option from availableHsnCodes that corresponds to 5% GST for this product (e.g., lace, border, embroidery, sewing trim, textile cloth).',
        '',
        'Product Context:',
        '- Current / SEO Title: ' + (ctx.title || 'Unknown'),
        '- Upper HSN Display on Page: ' + (ctx.upperHsnCode || 'Not shown') + (ctx.upperHsnRaw ? ' (' + ctx.upperHsnRaw + ')' : ''),
        '- Generic Name / Category: ' + (ctx.genericName || 'Sewing & Embroidery'),
        '- Material: ' + (ctx.material || 'Cloth'),
        '- Brand: ' + (ctx.brand || 'LAVITRA LACE'),
        '- Visual Insights: ' + (ctx.visualInsights || 'Textile lace / border roll'),
        '',
        'Available HSN Options from Lower Dropdown (choose EXACTLY ONE string verbatim from this list):',
        ...optionsList.map((code, idx) => idx + 1 + '. ' + code),
        '',
        'Rules:',
        '1. Prioritize any option corresponding to 5% GST for lace / textile / embroidery / braids / borders (such as HSN 5804, 5808, 5806, 5810 or any option labeled 5% GST).',
        '2. Return selectedHsn matching one exact entry from the list above.',
        '3. Keep reason concise (1 sentence).',
      ].join('\n');

      const requestBody = {
        contents: [
          {
            role: 'user',
            parts: [{ text: promptText }],
          },
        ],
        generationConfig: {
          responseMimeType: 'application/json',
          responseSchema: {
            type: 'OBJECT',
            properties: {
              selectedHsn: {
                type: 'STRING',
                description: 'Exact verbatim option string chosen from availableHsnCodes.',
              },
              gstRate: {
                type: 'STRING',
                description: 'Applicable GST rate, e.g. "5%".',
              },
              reason: {
                type: 'STRING',
                description: 'Brief 1-sentence justification for selecting this 5% GST HSN code.',
              },
            },
            required: ['selectedHsn', 'gstRate', 'reason'],
          },
        },
      };

      const endpoint =
        'https://generativelanguage.googleapis.com/v1beta/models/' +
        encodeURIComponent(CONFIG.geminiModel) +
        ':generateContent';

      const response = await gmRequest({
        method: 'POST',
        url: endpoint,
        headers: {
          'Content-Type': 'application/json',
          'x-goog-api-key': apiKey,
        },
        data: JSON.stringify(requestBody),
        timeout: CONFIG.geminiTimeoutMs,
      });

      if (response.status < 200 || response.status >= 300) {
        throw new Error(
          'Gemini HSN API HTTP ' + response.status + ': ' + String(response.responseText || '').slice(0, 200)
        );
      }

      const payload = JSON.parse(response.responseText);
      const rawText =
        payload &&
        payload.candidates &&
        payload.candidates[0] &&
        payload.candidates[0].content &&
        payload.candidates[0].content.parts &&
        payload.candidates[0].content.parts[0] &&
        payload.candidates[0].content.parts[0].text;

      if (!rawText) {
        throw new Error('Gemini HSN response did not contain JSON text.');
      }

      const cleanedJson = rawText.replace(/^```json\s*/i, '').replace(/```\s*$/i, '').trim();
      const parsed = JSON.parse(cleanedJson);
      const aiPick = String(parsed.selectedHsn || '').trim();
      const aiDigits = (aiPick.match(/\b\d{4,8}\b/) || [''])[0];

      // Match AI pick back to an exact entry from availableHsnCodes
      const verified =
        optionsList.find((item) => normalizeText(item) === normalizeText(aiPick)) ||
        optionsList.find((item) => normalizeText(item).includes(normalizeText(aiPick))) ||
        (aiDigits && optionsList.find((item) => item.includes(aiDigits))) ||
        '';

      if (!verified) {
        logWarn('Gemini returned HSN "' + aiPick + '" which was not in dropdown list; using fallback.');
        return buildFallbackHsnSelection(productContext, optionsList);
      }

      logInfo(
        'Gemini selected 5% GST HSN: "' +
          verified +
          '" (' +
          (parsed.gstRate || '5%') +
          ') — ' +
          (parsed.reason || '')
      );

      return {
        selectedHsn: verified,
        gstRate: String(parsed.gstRate || '5%').trim(),
        reason: String(parsed.reason || '').trim(),
        source: 'gemini',
      };
    } catch (err) {
      logError('analyzeHsnWithGemini failed — falling back safely:', err);
      return buildFallbackHsnSelection(productContext, optionsList);
    }
  }

  async function scrollOrSearchAndSelectHsn(targetLabel, control, scrollContainer, runToken) {
    const normTarget = normalizeText(targetLabel);
    const digitsMatch = targetLabel.match(/\b(\d{4,8})\b/);
    const targetDigits = digitsMatch ? digitsMatch[1] : '';

    const findMatchingVisibleOption = () => {
      const visible = findVisibleDropdownOptions();
      return (
        visible.find((opt) => normalizeText(opt.textContent) === normTarget) ||
        (targetDigits &&
          visible.find((opt) => (opt.textContent || '').includes(targetDigits))) ||
        visible.find((opt) => normalizeText(opt.textContent).includes(normTarget)) ||
        null
      );
    };

    // 1. Check if already visible right now
    const immediate = findMatchingVisibleOption();
    if (immediate) {
      safeClick(immediate);
      await humanDelay(runToken, 300, 500);
      return true;
    }

    // 2. If dropdown has a search input, type the HSN digits (or label) to jump directly to it
    const searchInput = findOpenDropdownSearchInput(control);
    if (searchInput) {
      const query = targetDigits || targetLabel;
      logInfo('Typing HSN search query into dropdown:', query);
      setNativeInputValue(searchInput, query);
      await humanDelay(runToken, 350, 650);

      const afterSearch = findMatchingVisibleOption();
      if (afterSearch) {
        safeClick(afterSearch);
        await humanDelay(runToken, 300, 500);
        return true;
      }

      // Clear search query before falling back to scroll scan
      setNativeInputValue(searchInput, '');
      await humanDelay(runToken, 250, 400);
    }

    // 3. Programmatically scroll the dropdown container until the target HSN option renders
    const container =
      (scrollContainer && scrollContainer.isConnected && scrollContainer) ||
      findDropdownScrollContainer(findVisibleDropdownOptions());

    if (container) {
      container.scrollTop = 0;
      container.dispatchEvent(new Event('scroll', { bubbles: true }));
      await humanDelay(runToken, 180, 260);

      for (let step = 0; step < CONFIG.hsnMaxScrollSteps; step += 1) {
        assertStillRunning(runToken);
        const match = findMatchingVisibleOption();
        if (match) {
          safeClick(match);
          await humanDelay(runToken, 300, 500);
          return true;
        }

        const prevTop = container.scrollTop;
        const stepSize = Math.max(110, Math.floor(container.clientHeight * 0.75));
        container.scrollTop = prevTop + stepSize;
        container.dispatchEvent(new Event('scroll', { bubbles: true }));
        await humanDelay(runToken, 180, 280);

        if (container.scrollTop === prevTop) break;
      }
    }

    return false;
  }

  async function stepSelectHsnFivePercentGst(runToken, extraProductContext) {
    if (!CONFIG.enforceHsn5PercentGst) return 'disabled';

    setStatusMessage('Step 4B: Scrolling lower HSN dropdown for 5% GST...');
    const upperHint = extractUpperHsnHint();
    if (upperHint.code) {
      logInfo('Upper HSN display detected:', upperHint.code, '| context:', upperHint.rawText);
    } else {
      logInfo('No static upper HSN text detected; inspecting lower HSN dropdown directly.');
    }

    const hsnMatches = findAllFieldMatches(['HSN Code', 'HSN', 'HSN/SAC', 'Product HSN']);
    if (hsnMatches.length === 0) {
      logWarn('Could not locate HSN dropdown field on edit page.');
      return 'missing';
    }

    // Sort vertically so if both upper and lower HSN fields exist, we target the lower dropdown
    hsnMatches.sort(
      (a, b) => a.control.getBoundingClientRect().top - b.control.getBoundingClientRect().top
    );
    const editableMatches = hsnMatches.filter((m) => !isElementDisabled(m.control));
    const targetMatch =
      editableMatches.length > 0
        ? editableMatches[editableMatches.length - 1]
        : hsnMatches[hsnMatches.length - 1];

    const { control, container } = targetMatch;
    const currentValue = getCurrentFieldValue(control, container, ['HSN Code', 'HSN']);
    const productContext = {
      ...(extraProductContext || {}),
      upperHsnCode: upperHint.code,
      upperHsnRaw: upperHint.rawText,
      currentLowerHsn: currentValue,
    };

    // Native <select> handling
    if (control.tagName === 'SELECT') {
      const availableCodes = Array.from(control.options)
        .map((o) => (o.textContent || o.value || '').replace(/\s+/g, ' ').trim())
        .filter((txt) => txt && !isPlaceholderValue(txt));

      const aiResult = await analyzeHsnWithGemini(productContext, availableCodes);
      assertStillRunning(runToken);

      if (aiResult.selectedHsn) {
        const chosenOpt = Array.from(control.options).find(
          (o) =>
            normalizeText(o.textContent || o.value) === normalizeText(aiResult.selectedHsn) ||
            (o.textContent || '').includes(aiResult.selectedHsn)
        );
        if (chosenOpt) {
          control.value = chosenOpt.value;
          control.dispatchEvent(new Event('input', { bubbles: true }));
          control.dispatchEvent(new Event('change', { bubbles: true }));
          logInfo(
            'Selected 5% GST HSN in <select> (' + aiResult.source + '):',
            (chosenOpt.textContent || chosenOpt.value).trim()
          );
          return 'selected';
        }
      }
      logWarn('Could not select 5% GST HSN option in native <select>.');
      return 'not_found';
    }

    // Open custom / virtualized React dropdown
    logInfo(
      'Opening lower HSN dropdown (current="' +
        (currentValue || 'empty') +
        '") to scroll & collect available HSN codes...'
    );
    safeClick(control);
    await humanDelay(runToken, 350, 650);

    const { optionsList, scrollContainer } = await collectAllHsnOptionsFromDropdown(runToken);
    if (optionsList.length === 0) {
      logWarn('HSN dropdown opened, but no visible options were collected.');
      closeOpenDropdown();
      return 'not_found';
    }

    // Ask Gemini (or fallback) which HSN option corresponds to 5% GST for this product
    setStatusMessage('Analyzing ' + optionsList.length + ' HSN code(s) for 5% GST...');
    const hsnDecision = await analyzeHsnWithGemini(productContext, optionsList);
    assertStillRunning(runToken);

    if (!hsnDecision.selectedHsn) {
      logWarn('No suitable 5% GST HSN code identified; closing dropdown safely.');
      closeOpenDropdown();
      return 'not_found';
    }

    // Ensure dropdown is still open (in case async Gemini call caused blur)
    if (findVisibleDropdownOptions().length === 0) {
      safeClick(control);
      await humanDelay(runToken, 350, 600);
    }

    setStatusMessage('Selecting 5% GST HSN: ' + hsnDecision.selectedHsn.slice(0, 32) + '...');
    const clicked = await scrollOrSearchAndSelectHsn(
      hsnDecision.selectedHsn,
      control,
      scrollContainer,
      runToken
    );

    if (!clicked) {
      logWarn('Failed to locate/click target HSN "' + hsnDecision.selectedHsn + '" after scrolling.');
      closeOpenDropdown();
      return 'not_found';
    }

    logInfo(
      'Auto-filled 5% GST HSN (' +
        hsnDecision.source +
        '): "' +
        hsnDecision.selectedHsn +
        '"'
    );
    return 'selected';
  }

  // ==========================================================================
  // 7. AUTOMATION WORKFLOW (STEPS 1 -> 5)
  // ==========================================================================
  let inventoryNavRetryCount = 0;

  function cleanSidebarNavText(raw) {
    return String(raw || '')
      .replace(/\b(out of stock|low stock|new|beta)\b/gi, ' ')
      .replace(/\b\d+\+?\b/g, ' ')
      .replace(/[*:]/g, ' ')
      .replace(/\s+/g, ' ')
      .trim()
      .toLowerCase();
  }

  function isInventoryLabelElement(el) {
    if (!el || !isElementVisible(el) || el.closest('#' + HUD_ID)) return false;

    const aria = cleanSidebarNavText(el.getAttribute('aria-label'));
    const testId = normalizeText(el.getAttribute('data-testid'));
    if (aria === 'inventory' || aria === 'my inventory' || testId === 'inventory') {
      return true;
    }

    // Check direct text nodes first (e.g., <div>Inventory <span>Out of Stock</span></div>)
    const directText = Array.from(el.childNodes)
      .filter((n) => n.nodeType === Node.TEXT_NODE)
      .map((n) => n.textContent || '')
      .join(' ')
      .trim();
    if (directText && cleanSidebarNavText(directText) === 'inventory') {
      return true;
    }

    // Check first line of innerText or cleaned full text (ignoring badges like "Out of Stock")
    const inner = String(el.innerText || el.textContent || '').trim();
    if (!inner || inner.length > 60) return false;

    const firstLine = inner.split(/\r?\n/)[0].trim();
    if (cleanSidebarNavText(firstLine) === 'inventory') {
      return true;
    }
    if (cleanSidebarNavText(inner) === 'inventory') {
      return true;
    }

    return false;
  }

  function resolveClickableSidebarRow(el, maxLeftBoundary) {
    if (!el) return null;

    // 1. Prefer an enclosing semantic clickable container if still compact & in left sidebar
    const semantic = el.closest('a, button, li, [role="button"], [role="menuitem"], [tabindex]');
    if (semantic && isElementVisible(semantic) && !semantic.closest('#' + HUD_ID)) {
      const rect = semantic.getBoundingClientRect();
      if (rect.height <= 96 && rect.width <= maxLeftBoundary + 80) {
        return semantic;
      }
    }

    // 2. Otherwise walk up 1-3 parent divs to find the nearest cursor:pointer row
    let cursorNode = el;
    for (let depth = 0; depth < 3 && cursorNode && cursorNode !== document.body; depth += 1) {
      const style = window.getComputedStyle(cursorNode);
      const rect = cursorNode.getBoundingClientRect();
      if (
        style.cursor === 'pointer' &&
        rect.height <= 96 &&
        rect.width <= maxLeftBoundary + 80
      ) {
        return cursorNode;
      }
      cursorNode = cursorNode.parentElement;
    }

    return el;
  }

  function findInventorySidebarElement() {
    const maxLeft = Math.max(360, window.innerWidth * 0.35);

    // Strategy 1: Direct <a href*="/inventory"> visible in left sidebar or page
    const hrefLinks = Array.from(document.querySelectorAll('a[href*="/inventory"]')).filter(
      (el) => isElementVisible(el) && !isElementDisabled(el) && !el.closest('#' + HUD_ID)
    );
    const leftHrefLink = hrefLinks.find((el) => el.getBoundingClientRect().left < maxLeft);
    if (leftHrefLink) return leftHrefLink;
    if (hrefLinks.length > 0) return hrefLinks[0];

    // Strategy 2: Search inside sidebar / nav containers across a, button, li, div, span, p
    const sidebarRoots = Array.from(
      document.querySelectorAll(
        'aside, nav, [role="navigation"], [class*="sidebar" i], [class*="drawer" i], [class*="left" i]'
      )
    ).filter((root) => {
      if (!isElementVisible(root) || root.closest('#' + HUD_ID)) return false;
      const rect = root.getBoundingClientRect();
      return rect.left < maxLeft && rect.height >= 120;
    });

    for (const root of sidebarRoots) {
      const nodes = Array.from(root.querySelectorAll('a, button, li, div, span, p')).filter(
        (el) => !isElementDisabled(el) && isInventoryLabelElement(el)
      );
      if (nodes.length > 0) {
        // Pick the deepest / tightest matching element, then resolve its clickable row
        const tightest = nodes[nodes.length - 1];
        return resolveClickableSidebarRow(tightest, maxLeft);
      }
    }

    // Strategy 3: Document-wide fallback restricted to visible elements in left 35% of screen
    const docMatches = Array.from(document.querySelectorAll('a, button, li, div, span, p')).filter(
      (el) => {
        if (isElementDisabled(el) || !isInventoryLabelElement(el)) return false;
        const rect = el.getBoundingClientRect();
        return rect.left >= 0 && rect.left < maxLeft && rect.width < maxLeft && rect.height <= 96;
      }
    );

    if (docMatches.length > 0) {
      // Deduplicate nested ancestors to pick the tightest match
      const leafMatches = docMatches.filter(
        (el) => !docMatches.some((other) => other !== el && el.contains(other))
      );
      const chosen = leafMatches[0] || docMatches[0];
      return resolveClickableSidebarRow(chosen, maxLeft);
    }

    return null;
  }

  function resolveDirectInventoryUrl() {
    // 1. Check if any anchor in the DOM (even collapsed) already has an /inventory href
    const anyLink = document.querySelector('a[href*="/inventory"]');
    if (anyLink && anyLink.href) {
      return anyLink.href;
    }

    // 2. Derive /inventory cleanly from the current Meesho panel URL prefix
    const { origin, pathname } = window.location;
    const panelPrefixMatch = pathname.match(
      /^(\/panel\/v\d+\/new(?:\/[a-z0-9_-]+)?)\/(?:home|dashboard|orders|returns|payments|catalogs|notices|support|quality|claims|advertisements|promotions|settings|warehouse|gst)(?:\/|$)/i
    );
    if (panelPrefixMatch && panelPrefixMatch[1]) {
      return origin + panelPrefixMatch[1] + '/inventory';
    }

    const v3Match = pathname.match(/^(\/panel\/v\d+\/new)(?:\/|$)/i);
    if (v3Match && v3Match[1]) {
      return origin + v3Match[1] + '/inventory';
    }

    return origin + '/panel/v3/new/inventory';
  }

  // Step 1: Navigate to Inventory via left sidebar (with click verification & smooth fallback)
  async function stepGoToInventory(runToken) {
    setStatusMessage('Step 1: Looking for "Inventory" in left sidebar...');
    logInfo('Step 1: Searching left sidebar for "Inventory" navigation item...');

    const inventoryEl = await waitForElement(
      () => findInventorySidebarElement(),
      runToken,
      CONFIG.elementTimeoutMs,
      'Inventory sidebar element'
    );

    if (inventoryEl) {
      await humanDelay(runToken);
      const tagInfo =
        inventoryEl.tagName +
        ' ("' +
        String(inventoryEl.innerText || inventoryEl.textContent || '')
          .replace(/\s+/g, ' ')
          .trim()
          .slice(0, 40) +
        '")';
      logInfo('Clicking left sidebar Inventory element:', tagInfo);
      safeClick(inventoryEl);

      // Verify URL transitions to /inventory within 3.5s
      const navigated = await waitForElement(
        () => (window.location.pathname.toLowerCase().includes('/inventory') ? true : null),
        runToken,
        3500,
        'navigation to /inventory'
      );

      if (navigated) {
        inventoryNavRetryCount = 0;
        logInfo('Successfully navigated to Inventory:', window.location.pathname);
        return;
      }

      // If parent wrapper received click without triggering inner handler, try inner text node too
      const innerSpan = Array.from(inventoryEl.querySelectorAll('a, button, span, div')).find(
        (child) => isElementVisible(child) && cleanSidebarNavText(child.textContent) === 'inventory'
      );
      if (innerSpan && innerSpan !== inventoryEl) {
        logInfo('URL not yet /inventory — dispatching click on inner Inventory label...');
        safeClick(innerSpan);
        const navigatedAfterInner = await waitForElement(
          () => (window.location.pathname.toLowerCase().includes('/inventory') ? true : null),
          runToken,
          2500,
          'navigation to /inventory after inner click'
        );
        if (navigatedAfterInner) {
          inventoryNavRetryCount = 0;
          return;
        }
      }
    } else {
      logWarn('Could not locate visible "Inventory" item in left sidebar after timeout.');
    }

    // Smooth retry or direct route navigation instead of crashing immediately
    inventoryNavRetryCount += 1;
    if (inventoryNavRetryCount <= 2) {
      const targetUrl = resolveDirectInventoryUrl();
      logWarn(
        'Inventory click did not change URL yet (attempt ' +
          inventoryNavRetryCount +
          '/2). Navigating directly to: ' +
          targetUrl
      );
      setStatusMessage('Step 1: Opening Inventory route directly...');
      await humanDelay(runToken, 1200, 2200);
      window.location.assign(targetUrl);
      return;
    }

    inventoryNavRetryCount = 0;
    throw new Error(
      'Could not navigate to Inventory after clicking sidebar and direct route fallback.'
    );
  }

  function findCatalogItems() {
    const selectors = [
      '[data-testid*="catalog-item" i]',
      '[data-testid*="catalog-card" i]',
      '[data-testid*="catalog" i][role="button"]',
      '[class*="catalog-list" i] > div',
      '[class*="catalogList" i] > div',
      '[class*="CatalogList" i] > div',
      '[class*="left" i] [role="listitem"]',
      '[class*="left" i] [class*="catalog" i]',
    ];

    for (const sel of selectors) {
      const items = Array.from(document.querySelectorAll(sel)).filter((el) => {
        if (!isElementVisible(el)) return false;
        const rect = el.getBoundingClientRect();
        return rect.height >= 40 && rect.width >= 100 && rect.left < window.innerWidth * 0.55;
      });
      if (items.length > 0) return items;
    }

    const textMatches = Array.from(document.querySelectorAll('div, li')).filter((el) => {
      if (!isElementVisible(el)) return false;
      const text = (el.textContent || '').trim();
      if (!/catalog\s*(id|#)?/i.test(text)) return false;
      const rect = el.getBoundingClientRect();
      return rect.height >= 48 && rect.height <= 260 && rect.left < window.innerWidth * 0.55;
    });

    return textMatches.filter(
      (el) => !textMatches.some((other) => other !== el && el.contains(other))
    );
  }

  function findProductEditButtons() {
    const candidates = Array.from(
      document.querySelectorAll(
        'a[href*="/catalogs/single/edit"], button, a, [role="button"]'
      )
    ).filter((el) => {
      if (!isElementVisible(el) || isElementDisabled(el)) return false;
      const href = el.getAttribute('href') || '';
      if (href.includes('/catalogs/single/edit')) return true;

      const text = normalizeText(el.textContent);
      const aria = normalizeText(el.getAttribute('aria-label'));
      const testId = normalizeText(el.getAttribute('data-testid'));
      return (
        text === 'edit' ||
        text === 'edit product' ||
        text === 'edit catalog' ||
        aria === 'edit' ||
        aria.includes('edit product') ||
        testId.includes('edit-product')
      );
    });

    return candidates.filter((el) => !el.closest('#' + HUD_ID));
  }

  // Step 2 & 3: Select catalogIndex and click Edit on productIndex
  async function stepInventoryCatalogAndProduct(runToken) {
    const catalogIdx = state.getCatalogIndex();
    const productIdx = state.getProductIndex();

    setStatusMessage('Step 2: Loading catalog #' + catalogIdx + '...');
    logInfo('Step 2: Waiting for catalog list on Inventory page...');

    const catalogs = await waitForElement(
      () => {
        const list = findCatalogItems();
        return list.length > 0 ? list : null;
      },
      runToken,
      CONFIG.elementTimeoutMs,
      'catalog list'
    );

    if (!catalogs || catalogs.length === 0) {
      throw new Error('No catalogs found on Inventory page.');
    }

    logInfo('Found ' + catalogs.length + ' catalog(s). Target catalogIndex=' + catalogIdx);

    if (catalogIdx >= catalogs.length) {
      stopAutomation(
        'All ' + catalogs.length + ' catalog(s) processed for "' + state.getAccountLabel() + '"!'
      );
      return;
    }

    await humanDelay(runToken);
    logInfo('Clicking catalog #' + catalogIdx);
    safeClick(catalogs[catalogIdx]);

    setStatusMessage('Step 3: Finding product #' + productIdx + ' in catalog #' + catalogIdx + '...');
    await humanDelay(runToken);

    const editButtons = await waitForElement(
      () => {
        const btns = findProductEditButtons();
        return btns.length > 0 ? btns : null;
      },
      runToken,
      CONFIG.elementTimeoutMs,
      'product Edit buttons'
    );

    const totalProducts = editButtons ? editButtons.length : 0;
    logInfo(
      'Catalog #' + catalogIdx + ' has ' + totalProducts + ' editable product(s). Target productIndex=' + productIdx
    );

    if (productIdx >= totalProducts) {
      const nextCatalogIdx = catalogIdx + 1;
      logInfo(
        'Finished all products in catalog #' +
          catalogIdx +
          '. Advancing to catalog #' +
          nextCatalogIdx +
          ' (productIndex=0).'
      );
      state.setCatalogIndex(nextCatalogIdx);
      state.setProductIndex(0);

      if (nextCatalogIdx >= catalogs.length) {
        stopAutomation(
          'All catalogs and products processed for "' + state.getAccountLabel() + '"!'
        );
        return;
      }

      setStatusMessage('Moving to Catalog #' + nextCatalogIdx + '...');
      await humanDelay(runToken);
      return;
    }

    setStatusMessage(
      'Opening Edit for Catalog #' + catalogIdx + ', Product #' + productIdx + '...'
    );
    logInfo('Clicking "Edit" button for product #' + productIdx);
    safeClick(editButtons[productIdx]);
  }

  // Step 4 & 5: HSN 5% GST -> 4-Image Gemini Vision SEO -> Fixed Fields -> Submit Request
  async function stepEditAndSubmitProduct(runToken) {
    setStatusMessage('Step 4: Waiting for product edit form...');
    logInfo('Step 4: Waiting for edit form fields on /catalogs/single/edit...');

    const formReady = await waitForElement(
      () => {
        const inputs = document.querySelectorAll('input:not([type="hidden"]), select, textarea');
        return inputs.length >= 2 ? inputs : null;
      },
      runToken,
      CONFIG.elementTimeoutMs,
      'product edit form inputs'
    );

    if (!formReady) {
      throw new Error('Edit form inputs did not appear before timeout.');
    }

    await humanDelay(runToken);

    let updatedCount = 0;
    let skippedCount = 0;

    // Read existing Product Name for context across both image analysis & HSN selection
    const titleMatch = findFieldMatch({
      label: 'Product Name',
      aliases: ['Product Name', 'Product Title', 'Title'],
    });
    const currentTitle = titleMatch
      ? getCurrentFieldValue(titleMatch.control, titleMatch.container, ['Product Name'])
      : '';

    let latestVisualInsights = '';
    let latestTitleForHsn = currentTitle;

    // 4A. Inspect 4 images (Front Image + Image 2-4) & fill SEO/Color/Included Components
    if (CONFIG.enableImageSeoAnalysis) {
      setStatusMessage('Step 4A: Analyzing Front Image & Image 2-4...');
      const extractedImages = extractProductImages();

      logInfo(
        'Extracted ' +
          extractedImages.urls.length +
          ' product image(s): ' +
          extractedImages.slots.map((s) => s.label).join(', ')
      );

      const seoResult = await analyzeImagesWithGemini(extractedImages.urls, currentTitle);
      assertStillRunning(runToken);

      latestVisualInsights = seoResult.visualInsights || '';
      if (seoResult.productName) {
        latestTitleForHsn = seoResult.productName;
      }

      const dynamicFields = [
        {
          label: 'Color',
          aliases: ['Color', 'Colour', 'Primary Color'],
          value: seoResult.color,
          valueFallbacks: getColorFallbackCandidates(seoResult.color),
          typeHint: 'dropdown',
          overwriteExisting: CONFIG.overwriteSeoFields,
        },
        {
          label: 'Included Components',
          aliases: ['Included Components', 'Included Component'],
          value: seoResult.includedComponents,
          typeHint: 'auto',
          overwriteExisting: CONFIG.overwriteSeoFields,
        },
        {
          label: 'Product Name',
          aliases: ['Product Name', 'Product Title', 'Title'],
          value: seoResult.productName,
          typeHint: 'text',
          overwriteExisting: CONFIG.overwriteSeoFields,
        },
        {
          label: 'Description',
          aliases: ['Description', 'Product Description'],
          value: seoResult.description,
          typeHint: 'text',
          overwriteExisting: CONFIG.overwriteSeoFields,
        },
      ];

      for (const dynField of dynamicFields) {
        if (!dynField.value) continue;
        assertStillRunning(runToken);
        setStatusMessage('Updating ' + dynField.label + ' (' + seoResult.source + ')...');
        const outcome = await fillSingleField(dynField, runToken);
        if (outcome === 'filled') updatedCount += 1;
        if (outcome === 'skipped') skippedCount += 1;
        await humanDelay(runToken, CONFIG.fieldMicroDelayMinMs, CONFIG.fieldMicroDelayMaxMs);
      }
    }

    // 4B. HSN Code (5% GST) — scroll lower HSN dropdown, analyze via Gemini AI, scroll/select
    const genericCfg = CONFIG.fixedFields.find((f) => normalizeText(f.label) === 'generic name');
    const materialCfg = CONFIG.fixedFields.find((f) => normalizeText(f.label) === 'material');
    const brandCfg = CONFIG.fixedFields.find((f) => normalizeText(f.label) === 'brand');

    const hsnOutcome = await stepSelectHsnFivePercentGst(runToken, {
      title: latestTitleForHsn,
      genericName: genericCfg ? genericCfg.value : 'Sewing & Embroidery',
      material: materialCfg ? materialCfg.value : 'Cloth',
      brand: brandCfg ? brandCfg.value : 'LAVITRA LACE',
      visualInsights: latestVisualInsights,
    });
    if (hsnOutcome === 'selected') updatedCount += 1;
    await humanDelay(runToken, CONFIG.fieldMicroDelayMinMs, CONFIG.fieldMicroDelayMaxMs);

    // 4C. Fixed / Standard Selections (Generic Name, Material, Net Quantity (N), Brand)
    for (const fixedField of CONFIG.fixedFields) {
      assertStillRunning(runToken);
      setStatusMessage('Setting ' + fixedField.label + '...');
      const outcome = await fillSingleField(fixedField, runToken);
      if (outcome === 'filled') updatedCount += 1;
      if (outcome === 'skipped') skippedCount += 1;
      await humanDelay(runToken, CONFIG.fieldMicroDelayMinMs, CONFIG.fieldMicroDelayMaxMs);
    }

    logInfo(
      'Step 4 complete — updated ' +
        updatedCount +
        ' field(s), skipped ' +
        skippedCount +
        ' field(s).'
    );

    if (CONFIG.dryRun) {
      stopAutomation(
        'Dry run complete (' + updatedCount + ' updated, ' + skippedCount + ' skipped). Skipped submit.'
      );
      return;
    }

    // Step 5: Click "Submit Request"
    setStatusMessage('Step 5: Submitting edit request...');
    const submitBtn = await waitForElement(
      () =>
        findClickableByLabels([
          'Submit Request',
          'Submit',
          'Save and Submit',
          'Save & Submit',
        ]) ||
        Array.from(document.querySelectorAll('button[type="submit"]')).find(
          (el) => isElementVisible(el) && !isElementDisabled(el)
        ),
      runToken,
      CONFIG.elementTimeoutMs,
      'Submit Request button'
    );

    if (!submitBtn) {
      throw new Error('Could not find "Submit Request" button.');
    }

    await humanDelay(runToken);
    logInfo('Step 5: Clicking "Submit Request"...');
    safeClick(submitBtn);

    const confirmBtn = await waitForElement(
      () => {
        const modal = document.querySelector(
          '[role="dialog"], [role="alertdialog"], .MuiDialog-root, [class*="modal" i]'
        );
        if (!modal || !isElementVisible(modal)) return null;
        return findClickableByLabels(['Confirm', 'Yes', 'Proceed', 'Submit', 'OK'], modal);
      },
      runToken,
      CONFIG.confirmModalWaitMs,
      'confirmation modal button'
    );

    if (confirmBtn) {
      logInfo('Confirmation dialog detected. Clicking confirm button...');
      await humanDelay(runToken, 700, 1400);
      safeClick(confirmBtn);
    }

    const nextProductIdx = state.getProductIndex() + 1;
    state.setProductIndex(nextProductIdx);
    logInfo('Incremented productIndex to ' + nextProductIdx + '. Returning to Inventory...');
    setStatusMessage('Submitted! Returning to Inventory for Product #' + nextProductIdx + '...');

    await humanDelay(runToken);

    const sidebarInventory =
      findInventorySidebarElement() || findClickableByLabels(['Back to Inventory', 'Inventory']);

    if (sidebarInventory) {
      safeClick(sidebarInventory);
      const returned = await waitForElement(
        () => (window.location.pathname.toLowerCase().includes('/inventory') ? true : null),
        runToken,
        3500,
        'return to /inventory'
      );
      if (!returned) {
        const directUrl = resolveDirectInventoryUrl();
        logInfo('Navigating directly back to Inventory:', directUrl);
        window.location.assign(directUrl);
      }
    } else {
      window.location.assign(resolveDirectInventoryUrl());
    }
  }

  // ==========================================================================
  // 8. MAIN ORCHESTRATOR & SPA NAVIGATION HOOKS
  // ==========================================================================
  async function runWorkflowTick() {
    refreshActiveAccount();
    if (!state.isRunning() || stepInFlight) return;

    const runToken = activeRunToken;
    stepInFlight = true;

    try {
      const path = window.location.pathname.toLowerCase();
      if (path.includes('/login') || path.includes('/signin') || path.includes('/auth')) {
        setStatusMessage('On login page — waiting for supplier panel to load...');
        return;
      }

      logInfo('Tick [' + state.getStorageKey() + '] on path:', path);

      if (path.includes('/catalogs/single/edit')) {
        await stepEditAndSubmitProduct(runToken);
      } else if (path.includes('/inventory')) {
        await stepInventoryCatalogAndProduct(runToken);
      } else {
        await stepGoToInventory(runToken);
      }
    } catch (err) {
      if (err instanceof AutomationStoppedError) {
        logInfo('Current step halted cleanly because automation was stopped or account changed.');
      } else {
        logError('Unexpected workflow error:', err);
        stopAutomation('Error: ' + (err && err.message ? err.message : String(err)));
      }
    } finally {
      stepInFlight = false;
    }
  }

  function scheduleWorkflowTick(delayMs = 500) {
    setTimeout(() => {
      refreshActiveAccount();
      if (state.isRunning() && !stepInFlight) {
        runWorkflowTick();
      }
    }, delayMs);
  }

  function installSpaNavigationHooks() {
    const notifyUrlChange = () => {
      refreshActiveAccount();
      updateStatusBadge();
      if (state.isRunning()) {
        scheduleWorkflowTick(700);
      }
    };

    const originalPushState = history.pushState;
    history.pushState = function (...args) {
      const result = originalPushState.apply(this, args);
      notifyUrlChange();
      return result;
    };

    const originalReplaceState = history.replaceState;
    history.replaceState = function (...args) {
      const result = originalReplaceState.apply(this, args);
      notifyUrlChange();
      return result;
    };

    window.addEventListener('popstate', notifyUrlChange);
  }

  function init() {
    ensureStatusBadge();
    refreshActiveAccount();
    updateStatusBadge();
    installSpaNavigationHooks();

    setInterval(() => {
      ensureStatusBadge();
      refreshActiveAccount();
      if (state.isRunning() && !stepInFlight) {
        runWorkflowTick();
      }
    }, CONFIG.watchdogIntervalMs);

    logInfo(
      'Loaded v0.2.1 | account="' +
        state.getAccountLabel() +
        '" (' +
        state.getStorageKey() +
        ') | vision=' +
        (getSavedGeminiApiKey() ? 'gemini' : 'fallback') +
        ' | isRunning=' +
        state.isRunning() +
        ' | catalogIndex=' +
        state.getCatalogIndex() +
        ' | productIndex=' +
        state.getProductIndex()
    );

    if (state.isRunning()) {
      setStatusMessage('Resuming automation for "' + state.getAccountLabel() + '"...');
      scheduleWorkflowTick(1200);
    }
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', init, { once: true });
  } else {
    init();
  }
})();
