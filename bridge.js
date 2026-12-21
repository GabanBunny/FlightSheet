(function (root) {
  "use strict";

  const MSG_SOURCE = "gf-daily-exporter";
  const STEP_DELAY_MS = 1800;
  const WAIT_INPUT_TIMEOUT_MS = 15000;

  let widgetRoot = null;
  let collapsed = false;
  let latestState = null;
  let latestIsRunTab = false;
  let stepperRunning = false;
  let stepperAborted = false;

  // Pure decision helpers (exposed for automated unit tests)
  function isCaptchaPage(pathname, hasCaptchaElement) {
    return Boolean((pathname && pathname.includes("/sorry")) || hasCaptchaElement);
  }

  function shouldStopStepping({ comboCaptured, comboTotal, comboScanned, clicksDone, maxClicks }) {
    if (comboTotal <= 0) return true;
    if (comboCaptured >= comboTotal) return true;
    if (comboScanned) return true;
    return clicksDone >= maxClicks;
  }

  function hasVisibleCaptcha() {
    if (typeof document === "undefined" || !document.querySelectorAll) return false;
    const nodes = document.querySelectorAll('iframe[src*="recaptcha"], form#captcha-form, #captcha-form');
    for (const el of nodes) {
      if (isVisible(el)) return true;
    }
    return false;
  }

  root.GFBridgeHelpers = { isCaptchaPage, shouldStopStepping, hasVisibleCaptcha };

  function sleep(ms) {
    return new Promise((resolve) => setTimeout(resolve, ms));
  }

  function isVisible(el) {
    if (!el || el.disabled || el.getAttribute("aria-disabled") === "true") return false;
    const rect = el.getBoundingClientRect ? el.getBoundingClientRect() : { width: 1, height: 1 };
    return rect.width > 0 && rect.height > 0;
  }

  // shortcut: relies on English aria-labels from ?hl=en URL param, upgrade with localized selectors if manually opened in another locale
  function findDepartureInput() {
    const selectors = [
      'input[aria-label*="Departure" i]',
      'input[placeholder*="Departure" i]',
      '[role="button"][aria-label*="Departure" i]',
    ];
    for (const sel of selectors) {
      const nodes = document.querySelectorAll(sel);
      for (const el of nodes) {
        if (isVisible(el)) return el;
      }
    }
    return null;
  }

  function findNextMonthButton() {
    const isNextMonthLabel = (el) => {
      const label = (el.getAttribute("aria-label") || "").trim();
      return /\bnext\b/i.test(label) && !/\b(day|flight|result|page)\b/i.test(label);
    };
    const dialogButtons = document.querySelectorAll('[role="dialog"] button[aria-label]');
    for (const btn of dialogButtons) {
      if (isVisible(btn) && isNextMonthLabel(btn)) return btn;
    }
    const fallbackButtons = document.querySelectorAll('button[aria-label*="Next month" i]');
    for (const btn of fallbackButtons) {
      if (isVisible(btn)) return btn;
    }
    return null;
  }

  function debugLog(text) {
    console.log("[GF-Export]", text);
    try {
      chrome.runtime.sendMessage({ type: "ADD_LOG", text: `page: ${text}` }).catch(() => {});
    } catch (_) {}
  }

  function describeVisibleControls(rootNode, selector, limit = 8) {
    if (!rootNode || !rootNode.querySelectorAll) return "";
    const out = [];
    for (const el of rootNode.querySelectorAll(selector)) {
      if (!isVisible(el)) continue;
      const lbl = el.getAttribute("aria-label") || el.getAttribute("placeholder") || (el.textContent || "").trim().slice(0, 30);
      if (lbl) out.push(`${el.tagName.toLowerCase()}[${lbl.slice(0, 40)}]`);
      if (out.length >= limit) break;
    }
    return out.join(", ") || "(none)";
  }

  async function refreshState() {
    const res = await chrome.runtime.sendMessage({ type: "GET_STATE" });
    if (res && res.state) {
      latestState = res.state;
      latestIsRunTab = Boolean(res.isRunTab);
      renderWidget();
    }
    return res;
  }

  async function runAutoStepper() {
    if (stepperRunning || !latestState || !latestIsRunTab) return;
    stepperRunning = true;
    stepperAborted = false;

    const myComboIndex = latestState.run.comboIndex;
    const GF = root.GFExporter;
    const maxClicks = GF
      ? GF.countTargetMonths(latestState.config.startDate, latestState.config.endDate) + 2
      : 5;

    try {
      debugLog(`stepper start idx=${myComboIndex} maxClicks=${maxClicks} ready=${document.readyState} url=${window.location ? window.location.pathname : ""}`);
      // Wait briefly for Google Flights' Wiz listeners to hydrate after document load
      if (document.readyState !== "complete") {
        await Promise.race([
          new Promise((r) => window.addEventListener("load", r, { once: true })),
          sleep(4000),
        ]);
      }
      await sleep(1000);
      if (stepperAborted || !latestIsRunTab) {
        debugLog(`stepper aborted after hydrate (aborted=${stepperAborted}, isRunTab=${latestIsRunTab})`);
        return;
      }

      // Never touch DOM if Google shows verification / CAPTCHA
      if (isCaptchaPage(window.location ? window.location.pathname : "", hasVisibleCaptcha())) {
        debugLog("captcha detected before Departure search");
        await chrome.runtime.sendMessage({ type: "CAPTCHA_DETECTED" });
        return;
      }

      // Wait for Departure input to render
      const deadline = Date.now() + WAIT_INPUT_TIMEOUT_MS;
      let depInput = null;
      while (Date.now() < deadline && !stepperAborted) {
        if (isCaptchaPage(window.location ? window.location.pathname : "", hasVisibleCaptcha())) {
          debugLog("captcha detected while waiting for Departure input");
          await chrome.runtime.sendMessage({ type: "CAPTCHA_DETECTED" });
          return;
        }
        depInput = findDepartureInput();
        if (depInput) break;
        await sleep(500);
      }

      if (stepperAborted || !latestIsRunTab) return;

      if (!depInput) {
        debugLog(`Departure input NOT found! Visible inputs/btns: ${describeVisibleControls(document, 'input, [role="button"], button')}`);
      } else {
        const depDesc = `${depInput.tagName.toLowerCase()}[aria=${depInput.getAttribute("aria-label") || ""}, ph=${depInput.getAttribute("placeholder") || ""}]`;
        debugLog(`found Departure: ${depDesc}`);
        // Open calendar dialog with 1 retry if pre-hydration click was ignored
        for (let attempt = 0; attempt < 2 && !stepperAborted; attempt++) {
          if (depInput.focus) depInput.focus();
          depInput.click();
          await sleep(STEP_DELAY_MS);
          const nb = findNextMonthButton();
          debugLog(`Departure click #${attempt + 1}: nextBtn=${nb ? nb.getAttribute("aria-label") : "null"} dialogs=${document.querySelectorAll('[role="dialog"]').length}`);
          if (nb) break;
          depInput = findDepartureInput() || depInput;
        }
        if (!findNextMonthButton()) {
          const dlg = document.querySelector('[role="dialog"]');
          debugLog(`Next button NOT found. dialog btns: ${describeVisibleControls(dlg || document, 'button[aria-label]', 12)}`);
        }
      }

      let clicksDone = 0;
      let exitReason = "done";
      while (!stepperAborted) {
        if (isCaptchaPage(window.location ? window.location.pathname : "", hasVisibleCaptcha())) {
          debugLog("captcha detected in month loop");
          await chrome.runtime.sendMessage({ type: "CAPTCHA_DETECTED" });
          return;
        }

        const res = await refreshState();
        if (!res || !res.isRunTab || !res.state.run.active || res.state.run.comboIndex !== myComboIndex) {
          debugLog(`loop stopped: state changed (isRunTab=${res && res.isRunTab}, active=${res && res.state.run.active}, idx=${res && res.state.run.comboIndex})`);
          return;
        }

        const combo = res.state.progress.combos[myComboIndex];
        const captured = combo ? combo.captured : 0;
        const total = combo ? combo.total : 0;
        const scanned = Boolean(combo && combo.scanned);
        if (shouldStopStepping({ comboCaptured: captured, comboTotal: total, comboScanned: scanned, clicksDone, maxClicks })) {
          exitReason = captured >= total
            ? `complete(${captured}/${total})`
            : scanned
            ? `scanned_end(${captured}/${total})`
            : `maxClicks(${clicksDone}/${maxClicks})`;
          break;
        }

        let nextBtn = findNextMonthButton();
        if (!nextBtn) {
          await sleep(800);
          nextBtn = findNextMonthButton();
        }
        if (!nextBtn) {
          exitReason = `no_next_btn(clicks=${clicksDone}, captured=${captured}/${total})`;
          break;
        }
        debugLog(`clicking Next #${clicksDone + 1} (${nextBtn.getAttribute("aria-label")}) captured=${captured}/${total}`);
        nextBtn.click();
        clicksDone++;
        await sleep(STEP_DELAY_MS);
      }

      debugLog(`month loop ended: ${exitReason} aborted=${stepperAborted}`);
      if (stepperAborted) return;
      // Allow final in-flight GetCalendarGraph response to arrive before moving to next route
      await sleep(STEP_DELAY_MS);

      const finalCheck = await refreshState();
      if (
        finalCheck &&
        finalCheck.isRunTab &&
        finalCheck.state.run.active &&
        finalCheck.state.run.comboIndex === myComboIndex
      ) {
        const stepRes = await chrome.runtime.sendMessage({ type: "STEP_DONE", comboIndex: myComboIndex });
        debugLog(`STEP_DONE sent -> ok=${stepRes && stepRes.ok} reason=${stepRes && stepRes.reason}`);
      } else {
        debugLog(`skipped STEP_DONE (isRunTab=${finalCheck && finalCheck.isRunTab}, active=${finalCheck && finalCheck.state.run.active}, idx=${finalCheck && finalCheck.state.run.comboIndex})`);
      }
    } catch (err) {
      debugLog(`stepper ERROR: ${err && err.message ? err.message : String(err)}`);
    } finally {
      stepperRunning = false;
    }
  }

  // Forward captured GetCalendarGraph payloads & debug logs from MAIN world to background service worker
  window.addEventListener("message", function (event) {
    if (event.source !== window || !event.data || event.data.source !== MSG_SOURCE) {
      return;
    }
    if (event.data.kind === "log") {
      chrome.runtime.sendMessage({ type: "ADD_LOG", text: `main: ${event.data.text}` }).catch(() => {});
      return;
    }
    chrome.runtime
      .sendMessage({
        type: "CALENDAR_CAPTURED",
        url: event.data.url,
        reqBody: event.data.reqBody,
        respText: event.data.respText,
      })
      .then((res) => {
        if (res && res.state) {
          latestState = res.state;
          renderWidget();
        }
      })
      .catch(() => {});
  });

  chrome.runtime.onMessage.addListener((msg) => {
    if (msg && msg.type === "STATE_UPDATED" && msg.state) {
      latestState = msg.state;
      latestIsRunTab = Boolean(msg.isRunTab);
      if (!latestIsRunTab || !latestState.run.active) {
        stepperAborted = true;
      } else if (!stepperRunning) {
        runAutoStepper();
      }
      renderWidget();
    }
  });

  function ensureWidget() {
    if (widgetRoot || !document.body) return widgetRoot;
    const host = document.createElement("div");
    host.id = "gf-daily-exporter-host";
    host.style.cssText =
      "position:fixed;right:16px;bottom:16px;z-index:2147483647;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,sans-serif;";
    const shadow = host.attachShadow({ mode: "open" });
    shadow.innerHTML = `
      <style>
        .card {
          width: 292px;
          background: #0f172a;
          color: #f8fafc;
          border: 1px solid #334155;
          border-radius: 12px;
          box-shadow: 0 10px 28px rgba(0, 0, 0, 0.35);
          overflow: hidden;
          font-size: 12px;
          line-height: 1.4;
        }
        .header {
          display: flex;
          align-items: center;
          justify-content: space-between;
          padding: 9px 12px;
          background: #1e293b;
          cursor: pointer;
          user-select: none;
        }
        .title {
          font-weight: 600;
          font-size: 12.5px;
          display: flex;
          align-items: center;
          gap: 6px;
        }
        .pill {
          background: #2563eb;
          color: #fff;
          border-radius: 999px;
          padding: 1px 7px;
          font-size: 11px;
          font-weight: 600;
        }
        .pill.done { background: #16a34a; }
        .pill.warn { background: #d97706; }
        .body { padding: 10px 12px 12px; }
        .row {
          display: flex;
          align-items: center;
          justify-content: space-between;
          padding: 4px 0;
          border-bottom: 1px solid #1e293b;
        }
        .row:last-of-type { border-bottom: none; }
        .label { color: #e2e8f0; font-size: 11.5px; }
        .count { font-variant-numeric: tabular-nums; font-weight: 600; color: #93c5fd; }
        .count.done { color: #4ade80; }
        .status {
          margin-top: 8px;
          padding: 6px 8px;
          background: #1e293b;
          border-radius: 6px;
          color: #cbd5e1;
          font-size: 11px;
          word-break: break-word;
        }
        .status.warn { background: #451a03; color: #fde68a; }
        .actions { display: flex; gap: 6px; margin-top: 9px; }
        button {
          flex: 1;
          border: none;
          border-radius: 7px;
          padding: 7px 8px;
          font-size: 11.5px;
          font-weight: 600;
          cursor: pointer;
        }
        .btn-stop { background: #dc2626; color: #fff; }
        .btn-stop:hover { background: #b91c1c; }
        .btn-resume { background: #d97706; color: #fff; }
        .btn-resume:hover { background: #b45309; }
        .btn-xlsx { background: #16a34a; color: #fff; }
        .btn-xlsx:hover { background: #15803d; }
        .btn-xlsx:disabled { background: #334155; color: #94a3b8; cursor: not-allowed; }
      </style>
      <div class="card">
        <div class="header" id="hdr">
          <div class="title">
            <span>FlightSheet</span>
            <span class="pill" id="summary-pill">0/0</span>
          </div>
          <span id="toggle-icon">−</span>
        </div>
        <div class="body" id="body">
          <div id="rows"></div>
          <div class="status" id="status">Ready.</div>
          <div class="actions">
            <button class="btn-stop" id="btn-control" hidden>Stop</button>
            <button class="btn-xlsx" id="btn-xlsx" disabled>Download .xlsx</button>
          </div>
        </div>
      </div>
    `;

    shadow.getElementById("hdr").addEventListener("click", () => {
      collapsed = !collapsed;
      renderWidget();
    });

    shadow.getElementById("btn-control").addEventListener("click", () => {
      if (!latestState) return;
      if (latestState.run.active) {
        stepperAborted = true;
        chrome.runtime.sendMessage({ type: "STOP_ONE_CLICK" }).catch(() => {});
      } else if (latestState.run.phase === "paused_captcha") {
        chrome.runtime.sendMessage({ type: "RESUME_ONE_CLICK" }).catch(() => {});
      }
    });

    shadow.getElementById("btn-xlsx").addEventListener("click", () => {
      chrome.runtime.sendMessage({ type: "DOWNLOAD_XLSX" }).catch(() => {});
    });

    document.body.appendChild(host);
    widgetRoot = shadow;
    return widgetRoot;
  }

  function renderWidget() {
    if (!latestState) return;
    const shadow = ensureWidget();
    if (!shadow) return;

    const { progress, meta, run } = latestState;
    const pill = shadow.getElementById("summary-pill");
    const body = shadow.getElementById("body");
    const toggle = shadow.getElementById("toggle-icon");
    const rowsEl = shadow.getElementById("rows");
    const statusEl = shadow.getElementById("status");
    const btnControl = shadow.getElementById("btn-control");
    const btnXlsx = shadow.getElementById("btn-xlsx");

    pill.textContent = `${progress.totalCaptured}/${progress.totalExpected}`;
    pill.classList.toggle("done", progress.allComplete || run.phase === "done");
    pill.classList.toggle("warn", run.phase === "paused_captcha");
    body.style.display = collapsed ? "none" : "block";
    toggle.textContent = collapsed ? "+" : "−";

    rowsEl.innerHTML = "";
    for (const c of progress.combos) {
      const row = document.createElement("div");
      row.className = "row";
      const lbl = document.createElement("span");
      lbl.className = "label";
      lbl.textContent = `${c.orig} → ${c.dest} (${c.shortName})`;
      const cnt = document.createElement("span");
      cnt.className = "count" + (c.complete ? " done" : "");
      cnt.textContent = c.complete ? `${c.captured}/${c.total} ✓` : `${c.captured}/${c.total}`;
      row.appendChild(lbl);
      row.appendChild(cnt);
      rowsEl.appendChild(row);
    }

    statusEl.classList.toggle("warn", run.phase === "paused_captcha");
    statusEl.textContent =
      (run && run.message) || (meta && meta.lastEvent) || "Waiting for calendar data...";

    if (run.active) {
      btnControl.hidden = false;
      btnControl.className = "btn-stop";
      btnControl.textContent = "Stop";
    } else if (run.phase === "paused_captcha") {
      btnControl.hidden = false;
      btnControl.className = "btn-resume";
      btnControl.textContent = "Resume";
    } else {
      btnControl.hidden = true;
    }

    btnXlsx.disabled = progress.totalCaptured === 0;
  }

  function init() {
    refreshState()
      .then((res) => {
        debugLog(`init: isRunTab=${res && res.isRunTab} active=${res && res.state && res.state.run.active} phase=${res && res.state && res.state.run.phase} idx=${res && res.state && res.state.run.comboIndex}`);
        if (res && res.isRunTab && res.state && res.state.run.active) {
          runAutoStepper();
        }
      })
      .catch((err) => {
        debugLog(`init ERROR: ${err && err.message ? err.message : String(err)}`);
      });
  }

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", init, { once: true });
  } else {
    init();
  }
})(typeof globalThis !== "undefined" ? globalThis : self);
