importScripts("shared.js", "xlsx.js");

const {
  DEFAULT_CONFIG,
  comboKey,
  normalizeRoutes,
  getCombos,
  buildFlightsUrl,
  parseRequestMeta,
  parseCalendarResponse,
  computeProgress,
} = globalThis.GFExporter;

const { buildXlsxBase64, getXlsxFilename } = globalThis.GFXlsx;

const STORAGE_KEYS = {
  CONFIG: "gfConfig",
  PRICES: "gfPrices",
  SEEN: "gfSeen",
  META: "gfMeta",
  RUN: "gfRun",
  LOGS: "gfLogs",
};

const MAX_LOGS = 120;

const DEFAULT_RUN = {
  active: false,
  tabId: null,
  comboIndex: 0,
  phase: "idle",
  message: "",
};

// Serialize all chrome.storage.local read-modify-write operations to prevent concurrent overwrites
let storageQueue = Promise.resolve();
function enqueue(fn) {
  const next = storageQueue.then(fn, fn);
  storageQueue = next.then(() => {}, () => {});
  return next;
}

async function appendLog(line) {
  const ts = new Date().toISOString().slice(11, 23);
  const entry = `[${ts}] ${line}`;
  console.log("[GF-Export]", entry);
  const data = await chrome.storage.local.get([STORAGE_KEYS.LOGS]);
  const logs = Array.isArray(data[STORAGE_KEYS.LOGS]) ? data[STORAGE_KEYS.LOGS] : [];
  logs.push(entry);
  if (logs.length > MAX_LOGS) logs.splice(0, logs.length - MAX_LOGS);
  await chrome.storage.local.set({ [STORAGE_KEYS.LOGS]: logs });
}

async function getState() {
  const data = await chrome.storage.local.get([
    STORAGE_KEYS.CONFIG,
    STORAGE_KEYS.PRICES,
    STORAGE_KEYS.SEEN,
    STORAGE_KEYS.META,
    STORAGE_KEYS.RUN,
    STORAGE_KEYS.LOGS,
  ]);
  const config = {
    ...DEFAULT_CONFIG,
    ...(data[STORAGE_KEYS.CONFIG] || {}),
    routes: (data[STORAGE_KEYS.CONFIG] && data[STORAGE_KEYS.CONFIG].routes) || DEFAULT_CONFIG.routes,
    airlines: (data[STORAGE_KEYS.CONFIG] && data[STORAGE_KEYS.CONFIG].airlines) || DEFAULT_CONFIG.airlines,
  };
  const prices = data[STORAGE_KEYS.PRICES] || {};
  const seen = data[STORAGE_KEYS.SEEN] || {};
  const meta = data[STORAGE_KEYS.META] || {
    lastEvent: "Ready. Click Run 1-Click Export to start.",
    warnings: [],
  };
  const run = { ...DEFAULT_RUN, ...(data[STORAGE_KEYS.RUN] || {}) };
  const logs = Array.isArray(data[STORAGE_KEYS.LOGS]) ? data[STORAGE_KEYS.LOGS] : [];
  const progress = computeProgress(config, prices, seen);
  return { config, prices, seen, meta, run, logs, progress };
}

function updateBadge(state) {
  const { progress, run } = state;
  if (run && run.phase === "paused_captcha") {
    chrome.action.setBadgeText({ text: "WAIT" });
    chrome.action.setBadgeBackgroundColor({ color: "#d97706" });
    return;
  }
  if (run && run.phase === "error") {
    chrome.action.setBadgeText({ text: "ERR" });
    chrome.action.setBadgeBackgroundColor({ color: "#dc2626" });
    return;
  }
  if (!progress || !progress.totalExpected) {
    chrome.action.setBadgeText({ text: "" });
    return;
  }
  if (progress.allComplete || (run && run.phase === "done")) {
    chrome.action.setBadgeText({ text: "DONE" });
    chrome.action.setBadgeBackgroundColor({ color: "#15803d" });
  } else if (progress.totalCaptured > 0) {
    const pct = Math.round((progress.totalCaptured / progress.totalExpected) * 100);
    chrome.action.setBadgeText({ text: `${pct}%` });
    chrome.action.setBadgeBackgroundColor({ color: "#1d4ed8" });
  } else if (run && run.active) {
    chrome.action.setBadgeText({ text: "RUN" });
    chrome.action.setBadgeBackgroundColor({ color: "#1d4ed8" });
  } else {
    chrome.action.setBadgeText({ text: "" });
  }
}

async function broadcastState(state) {
  updateBadge(state);
  const tabs = await chrome.tabs.query({
    url: [
      "https://www.google.com/travel/flights*",
      "https://www.google.com.vn/travel/flights*",
    ],
  });
  for (const tab of tabs) {
    if (tab.id !== undefined) {
      const isRunTab = Boolean(state.run.active && tab.id === state.run.tabId);
      chrome.tabs.sendMessage(tab.id, { type: "STATE_UPDATED", state, isRunTab }).catch(() => {});
    }
  }
}

async function downloadXlsx(state) {
  const b64 = buildXlsxBase64(state.config, state.prices);
  const filename = getXlsxFilename(state.config);
  const dataUrl =
    "data:application/vnd.openxmlformats-officedocument.spreadsheetml.sheet;base64," + b64;
  const downloadId = await chrome.downloads.download({
    url: dataUrl,
    filename,
    saveAs: false,
    conflictAction: "uniquify",
  });
  return { downloadId, filename };
}

function comboUrl(config, combo) {
  return buildFlightsUrl({
    orig: combo.orig,
    dest: combo.dest,
    airline: combo.code,
    date: config.startDate,
    currency: config.currency,
    nonstopOnly: config.nonstopOnly,
  });
}

async function handleCalendarCaptured(msg, sender) {
  const state = await getState();
  const { config, prices, seen, meta, run } = state;

  if (run.active && sender && sender.tab && sender.tab.id !== run.tabId) {
    await appendLog(`bg: ignored capture from other tab=${sender.tab.id} (run tab=${run.tabId})`);
    return { ok: false, reason: "wrong_tab", state };
  }

  const parsedMeta = parseRequestMeta(msg.reqBody, msg.url, config);
  await appendLog(
    `bg: parsedMeta=${JSON.stringify(parsedMeta)}` +
      (!parsedMeta.ok ? ` reqHead=${String(globalThis.GFExporter.extractFReq(msg.reqBody) || "").slice(0, 180)}` : "")
  );
  const warnings = Array.isArray(meta.warnings) ? [...meta.warnings] : [];
  const addWarning = (w) => {
    if (!warnings.includes(w)) warnings.push(w);
  };

  if (parsedMeta.currency && parsedMeta.currency !== config.currency) {
    addWarning(`Skipped ${parsedMeta.currency} prices (expected ${config.currency}).`);
    meta.lastEvent = `Skipped non-${config.currency} calendar (${parsedMeta.currency}).`;
    meta.warnings = warnings.slice(-3);
    await chrome.storage.local.set({ [STORAGE_KEYS.META]: meta });
    const nextState = await getState();
    await broadcastState(nextState);
    return { ok: false, reason: "wrong_currency", state: nextState };
  }

  if (!parsedMeta.ok) {
    if (parsedMeta.reason === "roundtrip") {
      addWarning("Skipped round-trip calendar. Switch Google Flights to 'One way'.");
      meta.lastEvent = "Skipped round-trip calendar (need One way).";
    } else if (parsedMeta.reason === "unfiltered_airline") {
      meta.lastEvent = "Ignored calendar with mismatched airline filter.";
    }
    meta.warnings = warnings.slice(-3);
    await chrome.storage.local.set({ [STORAGE_KEYS.META]: meta });
    const nextState = await getState();
    await broadcastState(nextState);
    return { ok: false, reason: parsedMeta.reason, state: nextState };
  }

  const { prices: newPrices, rpcError, seenDates } = parseCalendarResponse(msg.respText, parsedMeta.tripType);
  const keys = Object.keys(newPrices).sort();

  // During an active 1-click run, fall back to the active combo's route if Google rewrote an airport to an unmapped city MID (/m/...)
  let resolvedOrig = parsedMeta.orig;
  let resolvedDest = parsedMeta.dest;
  if (run.active) {
    const activeCombo = getCombos(config)[run.comboIndex];
    const isConfiguredRoute = config.routes.some(
      (r) => r.orig === resolvedOrig && r.dest === resolvedDest
    );
    if (activeCombo && !isConfiguredRoute && activeCombo.code === parsedMeta.airline) {
      resolvedOrig = activeCombo.orig;
      resolvedDest = activeCombo.dest;
    }
  }

  const bucketKey = comboKey(resolvedOrig, resolvedDest, parsedMeta.airline);
  if (seenDates.length) {
    const seenBucket = { ...(seen[bucketKey] || {}) };
    for (const dt of seenDates) seenBucket[dt] = 1;
    seen[bucketKey] = seenBucket;
  }
  await appendLog(
    `bg: parsedResp keys=${keys.length}` +
      (keys.length ? ` (${keys[0]}..${keys[keys.length - 1]})` : ` seen=${seenDates.length} rpcError=${JSON.stringify(rpcError)}`)
  );
  if (!keys.length) {
    if (rpcError) {
      meta.lastEvent = `Google returned empty calendar (RPC ${JSON.stringify(rpcError)}).`;
    }
    await chrome.storage.local.set({
      [STORAGE_KEYS.SEEN]: seen,
      [STORAGE_KEYS.META]: meta,
    });
    const nextState = await getState();
    await broadcastState(nextState);
    return { ok: false, reason: "empty_prices", state: nextState };
  }

  prices[bucketKey] = { ...(prices[bucketKey] || {}), ...newPrices };

  const airlineDisplay = parsedMeta.airline || "ALL";
  meta.lastEvent = `Imported ${keys.length} day(s) for ${resolvedOrig} → ${resolvedDest} (${airlineDisplay}).`;
  meta.warnings = warnings.slice(-3);

  await chrome.storage.local.set({
    [STORAGE_KEYS.PRICES]: prices,
    [STORAGE_KEYS.SEEN]: seen,
    [STORAGE_KEYS.META]: meta,
  });

  const nextState = await getState();
  await broadcastState(nextState);
  return { ok: true, count: keys.length, state: nextState };
}

async function pauseForCaptcha(reasonMsg) {
  const state = await getState();
  if (!state.run.active) return state;
  const run = {
    ...state.run,
    active: false,
    phase: "paused_captcha",
    message: reasonMsg || "Google verification detected — complete it in the tab, then click Resume.",
  };
  const meta = { ...state.meta, lastEvent: run.message };
  await chrome.storage.local.set({
    [STORAGE_KEYS.RUN]: run,
    [STORAGE_KEYS.META]: meta,
  });
  const nextState = await getState();
  await broadcastState(nextState);
  return nextState;
}

async function navigateTabSafely(tabId, url) {
  try {
    await chrome.tabs.update(tabId, { url, active: true });
    return true;
  } catch (_) {
    const state = await getState();
    const run = { ...DEFAULT_RUN, message: "Run stopped (tab closed)." };
    const meta = { ...state.meta, lastEvent: run.message };
    await chrome.storage.local.set({
      [STORAGE_KEYS.RUN]: run,
      [STORAGE_KEYS.META]: meta,
    });
    const nextState = await getState();
    await broadcastState(nextState);
    return false;
  }
}

chrome.runtime.onInstalled.addListener(async () => {
  const state = await getState();
  updateBadge(state);
});

chrome.tabs.onRemoved.addListener((tabId) => {
  enqueue(async () => {
    const state = await getState();
    if (state.run.tabId !== tabId) return;

    if (state.run.active) {
      const run = { ...DEFAULT_RUN, message: "Run tab closed." };
      const meta = { ...state.meta, lastEvent: "Run stopped (tab closed)." };
      await chrome.storage.local.set({
        [STORAGE_KEYS.RUN]: run,
        [STORAGE_KEYS.META]: meta,
      });
    } else if (state.run.phase === "paused_captcha" || state.run.phase === "done") {
      // Preserve paused_captcha (so Resume still recreates the tab) and done status
      await chrome.storage.local.set({
        [STORAGE_KEYS.RUN]: { ...state.run, tabId: null },
      });
    } else {
      await chrome.storage.local.set({
        [STORAGE_KEYS.RUN]: { ...DEFAULT_RUN },
      });
    }

    const nextState = await getState();
    await broadcastState(nextState);
  });
});

chrome.tabs.onUpdated.addListener((tabId, changeInfo) => {
  if (!changeInfo || (!changeInfo.url && changeInfo.status !== "complete")) return;
  enqueue(async () => {
    const state = await getState();
    if (state.run.tabId !== tabId) return;
    if (changeInfo.url) {
      await appendLog(`bg: tab ${tabId} url=${changeInfo.url.slice(0, 120)}`);
      if (state.run.active && changeInfo.url.includes("/sorry")) {
        await pauseForCaptcha("Google verification (/sorry) detected — complete it in the tab, then click Resume.");
      }
    } else if (changeInfo.status === "complete") {
      await appendLog(`bg: tab ${tabId} status=complete (active=${state.run.active}, idx=${state.run.comboIndex})`);
    }
  });
});

chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  (async () => {
    if (!msg || !msg.type) {
      sendResponse({ ok: false, error: "missing_type" });
      return;
    }

    if (msg.type === "ADD_LOG") {
      await enqueue(() => appendLog(msg.text || ""));
      sendResponse({ ok: true });
      return;
    }

    if (msg.type === "GET_STATE") {
      const state = await enqueue(() => getState());
      updateBadge(state);
      const isRunTab = Boolean(state.run.active && sender && sender.tab && sender.tab.id === state.run.tabId);
      sendResponse({ ok: true, state, isRunTab });
      return;
    }

    if (msg.type === "CALENDAR_CAPTURED") {
      const res = await enqueue(() => handleCalendarCaptured(msg, sender));
      sendResponse(res);
      return;
    }

    if (msg.type === "UPDATE_CONFIG") {
      const res = await enqueue(async () => {
        const state = await getState();
        const incoming = msg.config || {};
        const updated = { ...state.config, ...incoming };
        if (incoming.routes !== undefined) {
          const cleanRoutes = normalizeRoutes(incoming.routes);
          if (!cleanRoutes.length) {
            return { ok: false, error: "At least one valid route (3-letter From ≠ To) is required.", state };
          }
          updated.routes = cleanRoutes;
        }
        if (incoming.airlines !== undefined) {
          if (!Array.isArray(incoming.airlines) || !incoming.airlines.length) {
            return { ok: false, error: "Invalid airlines list.", state };
          }
          updated.airlines = incoming.airlines;
        }
        const toStore = {
          [STORAGE_KEYS.CONFIG]: updated,
          [STORAGE_KEYS.SEEN]: {},
        };
        if (updated.nonstopOnly !== state.config.nonstopOnly || updated.currency !== state.config.currency) {
          toStore[STORAGE_KEYS.PRICES] = {};
        }
        await chrome.storage.local.set(toStore);
        const nextState = await getState();
        await broadcastState(nextState);
        return { ok: true, state: nextState };
      });
      sendResponse(res);
      return;
    }

    if (msg.type === "CLEAR_DATA") {
      const res = await enqueue(async () => {
        const meta = { lastEvent: "Cleared captured prices.", warnings: [] };
        const run = { ...DEFAULT_RUN };
        await chrome.storage.local.set({
          [STORAGE_KEYS.PRICES]: {},
          [STORAGE_KEYS.SEEN]: {},
          [STORAGE_KEYS.META]: meta,
          [STORAGE_KEYS.RUN]: run,
          [STORAGE_KEYS.LOGS]: [],
        });
        const nextState = await getState();
        await broadcastState(nextState);
        return { ok: true, state: nextState };
      });
      sendResponse(res);
      return;
    }

    if (msg.type === "START_ONE_CLICK") {
      const res = await enqueue(async () => {
        const state = await getState();
        const combos = getCombos(state.config);
        if (!combos.length) return { ok: false, error: "no_combos" };

        const first = combos[0];
        const url = comboUrl(state.config, first);
        // Create blank tab first, persist active run state BEFORE navigating so bridge.js never races storage
        const tab = await chrome.tabs.create({ url: "about:blank", active: true });
        const run = {
          active: true,
          tabId: tab.id,
          comboIndex: 0,
          phase: "running",
          message: `Step 1/${combos.length}: ${first.orig} → ${first.dest} (${first.shortName})`,
        };
        const meta = { lastEvent: run.message, warnings: [] };
        await chrome.storage.local.set({
          [STORAGE_KEYS.PRICES]: {},
          [STORAGE_KEYS.SEEN]: {},
          [STORAGE_KEYS.RUN]: run,
          [STORAGE_KEYS.META]: meta,
          [STORAGE_KEYS.LOGS]: [],
        });
        await appendLog(`bg: START_ONE_CLICK tab=${tab.id} range=${state.config.startDate}..${state.config.endDate} nonstop=${state.config.nonstopOnly}`);
        const okNav = await navigateTabSafely(tab.id, url);
        const nextState = await getState();
        await broadcastState(nextState);
        return { ok: okNav, state: nextState };
      });
      sendResponse(res);
      return;
    }

    if (msg.type === "STOP_ONE_CLICK") {
      const res = await enqueue(async () => {
        const state = await getState();
        const run = { ...state.run, active: false, phase: "idle", message: "Stopped." };
        const meta = { ...state.meta, lastEvent: "Stopped 1-click export." };
        await chrome.storage.local.set({
          [STORAGE_KEYS.RUN]: run,
          [STORAGE_KEYS.META]: meta,
        });
        const nextState = await getState();
        await broadcastState(nextState);
        return { ok: true, state: nextState };
      });
      sendResponse(res);
      return;
    }

    if (msg.type === "RESUME_ONE_CLICK") {
      const res = await enqueue(async () => {
        const state = await getState();
        const combos = getCombos(state.config);
        const idx = Math.max(0, Math.min(state.run.comboIndex || 0, combos.length - 1));
        const target = combos[idx];
        const url = comboUrl(state.config, target);

        let tabId = state.run.tabId;
        let hasTab = false;
        if (tabId !== null) {
          try {
            await chrome.tabs.get(tabId);
            hasTab = true;
          } catch (_) {
            hasTab = false;
          }
        }
        if (!hasTab) {
          const tab = await chrome.tabs.create({ url: "about:blank", active: true });
          tabId = tab.id;
        }

        const run = {
          active: true,
          tabId,
          comboIndex: idx,
          phase: "running",
          message: `Resuming ${idx + 1}/${combos.length}: ${target.orig} → ${target.dest} (${target.shortName})`,
        };
        const meta = { ...state.meta, lastEvent: run.message };
        // Persist active state BEFORE navigating the tab
        await chrome.storage.local.set({
          [STORAGE_KEYS.RUN]: run,
          [STORAGE_KEYS.META]: meta,
        });
        const okNav = await navigateTabSafely(tabId, url);
        const nextState = await getState();
        await broadcastState(nextState);
        return { ok: okNav, state: nextState };
      });
      sendResponse(res);
      return;
    }

    if (msg.type === "CAPTCHA_DETECTED") {
      const res = await enqueue(async () => {
        const state = await getState();
        if (state.run.active && (!sender.tab || sender.tab.id === state.run.tabId)) {
          const nextState = await pauseForCaptcha();
          return { ok: true, state: nextState };
        }
        return { ok: false, state };
      });
      sendResponse(res);
      return;
    }

    if (msg.type === "STEP_DONE") {
      const res = await enqueue(async () => {
        const state = await getState();
        const { run } = state;
        await appendLog(`bg: STEP_DONE msgIdx=${msg.comboIndex} runIdx=${run.comboIndex} active=${run.active} tab=${sender && sender.tab ? sender.tab.id : "none"} captured=${state.progress.totalCaptured}`);
        if (!run.active) return { ok: false, reason: "not_active", state };
        if (sender && sender.tab && sender.tab.id !== run.tabId) {
          return { ok: false, reason: "wrong_tab", state };
        }
        if (msg.comboIndex !== undefined && msg.comboIndex !== run.comboIndex) {
          return { ok: false, reason: "stale_step", state };
        }

        const combos = getCombos(state.config);
        const nextIdx = run.comboIndex + 1;

        if (nextIdx < combos.length) {
          const nextCombo = combos[nextIdx];
          const url = comboUrl(state.config, nextCombo);
          const nextRun = {
            active: true,
            tabId: run.tabId,
            comboIndex: nextIdx,
            phase: "running",
            message: `Step ${nextIdx + 1}/${combos.length}: ${nextCombo.orig} → ${nextCombo.dest} (${nextCombo.shortName})`,
          };
          const meta = { ...state.meta, lastEvent: nextRun.message };
          await chrome.storage.local.set({
            [STORAGE_KEYS.RUN]: nextRun,
            [STORAGE_KEYS.META]: meta,
          });
          const okNav = await navigateTabSafely(run.tabId, url);
          const nextState = await getState();
          await broadcastState(nextState);
          return { ok: okNav, state: nextState };
        }

        // All combos finished -> refuse to silently claim Done with 0 captured prices
        if (state.progress.totalCaptured === 0) {
          const errMsg =
            "No prices captured (0 days). Check Google Flights loaded the calendar and try again.";
          const errRun = {
            active: false,
            tabId: run.tabId,
            comboIndex: nextIdx,
            phase: "error",
            message: errMsg,
          };
          const meta = { ...state.meta, lastEvent: errMsg };
          await chrome.storage.local.set({
            [STORAGE_KEYS.RUN]: errRun,
            [STORAGE_KEYS.META]: meta,
          });
          const nextState = await getState();
          await broadcastState(nextState);
          return { ok: false, reason: "no_prices_captured", state: nextState };
        }

        let finalMsg = "Done! Downloaded styled Excel file.";
        let finalPhase = "done";
        try {
          const dl = await downloadXlsx(state);
          finalMsg = `Done! Downloaded ${dl.filename}.`;
        } catch (err) {
          finalPhase = "error";
          finalMsg = `Capture complete, download failed: ${err && err.message ? err.message : String(err)}`;
        }

        const doneRun = {
          active: false,
          tabId: run.tabId,
          comboIndex: nextIdx,
          phase: finalPhase,
          message: finalMsg,
        };
        const meta = { ...state.meta, lastEvent: finalMsg };
        await chrome.storage.local.set({
          [STORAGE_KEYS.RUN]: doneRun,
          [STORAGE_KEYS.META]: meta,
        });
        const nextState = await getState();
        await broadcastState(nextState);
        return { ok: finalPhase === "done", state: nextState };
      });
      sendResponse(res);
      return;
    }

    if (msg.type === "DOWNLOAD_XLSX") {
      const state = await enqueue(() => getState());
      const dl = await downloadXlsx(state);
      sendResponse({ ok: true, ...dl });
      return;
    }

    sendResponse({ ok: false, error: "unknown_type" });
  })().catch((err) => {
    sendResponse({ ok: false, error: err && err.message ? err.message : String(err) });
  });

  return true;
});
