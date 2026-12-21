(function () {
  "use strict";

  const GF = globalThis.GFExporter;

  const subtitleEl = document.getElementById("subtitle");
  const routeRowsEl = document.getElementById("route-rows");
  const btnAddRoute = document.getElementById("btn-add-route");
  const btnAddReturn = document.getElementById("btn-add-return");
  const airlinesInputEl = document.getElementById("airlines-input");
  const startDateEl = document.getElementById("start-date");
  const endDateEl = document.getElementById("end-date");
  const nonstopEl = document.getElementById("nonstop-only");
  const totalBadgeEl = document.getElementById("total-badge");
  const comboListEl = document.getElementById("combo-list");
  const btnRun = document.getElementById("btn-run");
  const btnDownload = document.getElementById("btn-download");
  const btnClear = document.getElementById("btn-clear");
  const statusEl = document.getElementById("status-msg");
  const warningsEl = document.getElementById("warnings");
  const debugLogEl = document.getElementById("debug-log");
  const btnCopyLog = document.getElementById("btn-copy-log");

  let currentState = null;
  let draftRoutes = [];
  let dirtyFields = false;

  function formatSubtitle(config) {
    const routes = Array.isArray(config.routes) ? config.routes : [];
    const routePart =
      routes.length === 1
        ? `${routes[0].orig} → ${routes[0].dest}`
        : routes.length === 2 &&
          routes[0].orig === routes[1].dest &&
          routes[0].dest === routes[1].orig
        ? `${routes[0].orig} ↔ ${routes[0].dest}`
        : `${routes.length} routes`;
    const codes = GF.formatAirlinesInput(config.airlines);
    const airlinePart = codes || "All airlines";
    return `${routePart} • ${airlinePart}`;
  }

  function renderRouteRows(disabled) {
    routeRowsEl.innerHTML = "";
    draftRoutes.forEach((r, idx) => {
      const row = document.createElement("div");
      row.className = "route-row";

      const origIn = document.createElement("input");
      origIn.type = "text";
      origIn.maxLength = 3;
      origIn.placeholder = "DAD";
      origIn.className = "iata-input";
      origIn.value = r.orig || "";
      origIn.disabled = disabled;
      origIn.addEventListener("input", () => {
        origIn.value = origIn.value.toUpperCase().replace(/[^A-Z]/g, "");
        draftRoutes[idx].orig = origIn.value;
        dirtyFields = true;
        origIn.classList.remove("invalid");
      });
      origIn.addEventListener("change", () => saveConfig());

      const arrow = document.createElement("span");
      arrow.className = "route-arrow";
      arrow.textContent = "→";

      const destIn = document.createElement("input");
      destIn.type = "text";
      destIn.maxLength = 3;
      destIn.placeholder = "HKG";
      destIn.className = "iata-input";
      destIn.value = r.dest || "";
      destIn.disabled = disabled;
      destIn.addEventListener("input", () => {
        destIn.value = destIn.value.toUpperCase().replace(/[^A-Z]/g, "");
        draftRoutes[idx].dest = destIn.value;
        dirtyFields = true;
        destIn.classList.remove("invalid");
      });
      destIn.addEventListener("change", () => saveConfig());

      const rmBtn = document.createElement("button");
      rmBtn.type = "button";
      rmBtn.className = "remove-btn";
      rmBtn.textContent = "×";
      rmBtn.title = "Remove route";
      rmBtn.disabled = disabled || draftRoutes.length <= 1;
      rmBtn.addEventListener("click", () => {
        if (draftRoutes.length <= 1) return;
        draftRoutes.splice(idx, 1);
        dirtyFields = true;
        renderRouteRows(disabled);
        saveConfig();
      });

      row.appendChild(origIn);
      row.appendChild(arrow);
      row.appendChild(destIn);
      row.appendChild(rmBtn);
      routeRowsEl.appendChild(row);
    });
  }

  function isEditingConfig() {
    const active = document.activeElement;
    return Boolean(
      active &&
        (routeRowsEl.contains(active) ||
          active === airlinesInputEl ||
          active === startDateEl ||
          active === endDateEl)
    );
  }

  function updateConfigDisabled(disabled) {
    startDateEl.disabled = disabled;
    endDateEl.disabled = disabled;
    nonstopEl.disabled = disabled;
    airlinesInputEl.disabled = disabled;
    btnAddRoute.disabled = disabled;
    btnAddReturn.disabled = disabled;
    for (const el of routeRowsEl.querySelectorAll("input")) el.disabled = disabled;
    for (const btn of routeRowsEl.querySelectorAll("button.remove-btn")) {
      btn.disabled = disabled || draftRoutes.length <= 1;
    }
  }

  function render(state, { forceSyncInputs = false } = {}) {
    if (!state) return;
    currentState = state;
    const { config, progress, meta, run } = state;

    subtitleEl.textContent = formatSubtitle(config);

    const disableConfig = Boolean(run && (run.active || run.phase === "paused_captcha"));
    if (forceSyncInputs || document.activeElement !== startDateEl) startDateEl.value = config.startDate;
    if (forceSyncInputs || document.activeElement !== endDateEl) endDateEl.value = config.endDate;
    nonstopEl.checked = Boolean(config.nonstopOnly);

    if (forceSyncInputs || (!dirtyFields && !isEditingConfig())) {
      draftRoutes = (config.routes || []).map((r) => ({ orig: r.orig, dest: r.dest }));
      if (!draftRoutes.length) draftRoutes = [{ orig: "DAD", dest: "HKG" }];
      airlinesInputEl.value = GF.formatAirlinesInput(config.airlines);
      airlinesInputEl.classList.remove("invalid");
      dirtyFields = false;
      renderRouteRows(disableConfig);
    }
    updateConfigDisabled(disableConfig);

    totalBadgeEl.textContent = `${progress.totalCaptured} / ${progress.totalExpected}`;
    totalBadgeEl.classList.toggle("done", progress.allComplete || (run && run.phase === "done"));
    totalBadgeEl.classList.toggle("warn", Boolean(run && run.phase === "paused_captcha"));

    if (run && run.active) {
      btnRun.className = "btn stop full";
      btnRun.textContent = "Stop";
    } else if (run && run.phase === "paused_captcha") {
      btnRun.className = "btn resume full";
      btnRun.textContent = "Resume Export";
    } else {
      btnRun.className = "btn primary full";
      btnRun.textContent = "Run 1-Click Export (.xlsx)";
    }

    comboListEl.innerHTML = "";
    for (const c of progress.combos) {
      const pct = c.total > 0 ? Math.min(100, Math.round((c.captured / c.total) * 100)) : 0;
      const item = document.createElement("div");
      item.className = "combo-item";

      const top = document.createElement("div");
      top.className = "combo-top";

      const name = document.createElement("span");
      name.className = "combo-name";
      name.textContent = c.code
        ? `${c.orig} → ${c.dest} • ${c.shortName} (${c.code})`
        : `${c.orig} → ${c.dest} • ${c.shortName}`;

      const count = document.createElement("span");
      count.className = "combo-count" + (c.complete ? " done" : "");
      count.textContent = c.complete ? `${c.captured}/${c.total} ✓` : `${c.captured}/${c.total}`;

      top.appendChild(name);
      top.appendChild(count);

      const track = document.createElement("div");
      track.className = "bar-track";
      const fill = document.createElement("div");
      fill.className = "bar-fill" + (c.complete ? " done" : "");
      fill.style.width = `${pct}%`;
      track.appendChild(fill);

      item.appendChild(top);
      item.appendChild(track);
      comboListEl.appendChild(item);
    }

    btnDownload.disabled = progress.totalCaptured === 0;

    const statusText = (run && run.message) || (meta && meta.lastEvent) || "Ready.";
    statusEl.textContent = statusText;
    statusEl.classList.toggle("warn", Boolean(run && run.phase === "paused_captcha"));

    const warns = meta && Array.isArray(meta.warnings) ? meta.warnings : [];
    if (warns.length) {
      warningsEl.hidden = false;
      warningsEl.textContent = warns.join(" ");
    } else {
      warningsEl.hidden = true;
      warningsEl.textContent = "";
    }

    const logs = Array.isArray(state.logs) ? state.logs : [];
    debugLogEl.textContent = logs.length ? logs.join("\n") : "(no logs yet)";
    debugLogEl.scrollTop = debugLogEl.scrollHeight;
  }

  function validateDraftConfig() {
    const startDate = startDateEl.value;
    const endDate = endDateEl.value;
    if (!startDate || !endDate || startDate > endDate) {
      return { ok: false, error: "Invalid date range (Start must be <= End)." };
    }

    const rowInputs = routeRowsEl.querySelectorAll(".route-row");
    const seenRouteKeys = new Set();
    for (let i = 0; i < draftRoutes.length; i++) {
      const r = draftRoutes[i];
      const origOk = /^[A-Z]{3}$/.test(r.orig);
      const destOk = /^[A-Z]{3}$/.test(r.dest);
      const diffOk = origOk && destOk && r.orig !== r.dest;
      const key = `${r.orig}-${r.dest}`;
      const dup = diffOk && seenRouteKeys.has(key);
      if (diffOk) seenRouteKeys.add(key);
      if (rowInputs[i]) {
        const ins = rowInputs[i].querySelectorAll("input");
        if (ins[0]) ins[0].classList.toggle("invalid", !origOk || !diffOk || dup);
        if (ins[1]) ins[1].classList.toggle("invalid", !destOk || !diffOk || dup);
      }
      if (!origOk || !destOk) {
        return { ok: false, error: `Route #${i + 1}: enter 3-letter airport codes (e.g. DAD → HKG).` };
      }
      if (!diffOk) {
        return { ok: false, error: `Route #${i + 1}: From and To airports must be different.` };
      }
      if (dup) {
        return { ok: false, error: `Route #${i + 1}: duplicate route ${r.orig} → ${r.dest}.` };
      }
    }

    const routes = GF.normalizeRoutes(draftRoutes);
    if (!routes.length) {
      return { ok: false, error: "Add at least one valid route." };
    }

    const currency = (currentState && currentState.config && currentState.config.currency) || "VND";
    const airlines = GF.parseAirlinesInput(airlinesInputEl.value, currency);
    airlinesInputEl.classList.toggle("invalid", !airlines);
    if (!airlines) {
      return { ok: false, error: "Airlines must be 2-character IATA codes (e.g. UO, HX) or blank for all." };
    }

    return {
      ok: true,
      config: {
        routes,
        airlines,
        startDate,
        endDate,
        nonstopOnly: nonstopEl.checked,
      },
    };
  }

  function saveConfig(callback) {
    const check = validateDraftConfig();
    if (!check.ok) {
      statusEl.textContent = check.error;
      statusEl.classList.add("warn");
      if (callback) callback(false);
      return;
    }
    statusEl.classList.remove("warn");
    dirtyFields = false;
    chrome.runtime.sendMessage({ type: "UPDATE_CONFIG", config: check.config }, (res) => {
      if (chrome.runtime.lastError) {
        if (callback) callback(false);
        return;
      }
      if (res && res.state) render(res.state);
      if (callback) callback(Boolean(res && res.ok));
    });
  }

  btnAddRoute.addEventListener("click", () => {
    const last = draftRoutes[draftRoutes.length - 1] || { orig: "DAD", dest: "HKG" };
    draftRoutes.push({ orig: last.orig, dest: "" });
    dirtyFields = true;
    renderRouteRows(false);
    const inputs = routeRowsEl.querySelectorAll(".route-row:last-child input");
    if (inputs[1]) inputs[1].focus();
  });

  btnAddReturn.addEventListener("click", () => {
    const last = draftRoutes[draftRoutes.length - 1];
    if (!last || !/^[A-Z]{3}$/.test(last.orig) || !/^[A-Z]{3}$/.test(last.dest) || last.orig === last.dest) {
      statusEl.textContent = "Fill a valid 3-letter From → To route first.";
      return;
    }
    const revExists = draftRoutes.some((r) => r.orig === last.dest && r.dest === last.orig);
    if (revExists) {
      statusEl.textContent = `Return route ${last.dest} → ${last.orig} is already in the list.`;
      return;
    }
    draftRoutes.push({ orig: last.dest, dest: last.orig });
    dirtyFields = true;
    renderRouteRows(false);
    saveConfig();
  });

  airlinesInputEl.addEventListener("input", () => {
    dirtyFields = true;
    airlinesInputEl.classList.remove("invalid");
  });
  airlinesInputEl.addEventListener("change", () => saveConfig());
  startDateEl.addEventListener("change", () => saveConfig());
  endDateEl.addEventListener("change", () => saveConfig());
  nonstopEl.addEventListener("change", () => saveConfig());

  btnRun.addEventListener("click", () => {
    const run = currentState && currentState.run;
    if (run && run.active) {
      chrome.runtime.sendMessage({ type: "STOP_ONE_CLICK" }, (res) => {
        if (!chrome.runtime.lastError && res && res.state) render(res.state, { forceSyncInputs: true });
      });
      return;
    }
    if (run && run.phase === "paused_captcha") {
      chrome.runtime.sendMessage({ type: "RESUME_ONE_CLICK" }, (res) => {
        if (!chrome.runtime.lastError && res && res.state) render(res.state, { forceSyncInputs: true });
      });
      return;
    }
    // Always validate & persist latest route/airline edits before starting 1-click export
    saveConfig((saved) => {
      if (!saved) return;
      chrome.runtime.sendMessage({ type: "START_ONE_CLICK" }, (res) => {
        if (!chrome.runtime.lastError && res && res.state) render(res.state, { forceSyncInputs: true });
      });
    });
  });

  btnDownload.addEventListener("click", () => {
    chrome.runtime.sendMessage({ type: "DOWNLOAD_XLSX" }, (res) => {
      if (chrome.runtime.lastError) return;
      if (res && res.ok) {
        statusEl.textContent = `Downloaded ${res.filename}`;
      } else if (res && res.error) {
        statusEl.textContent = `Download error: ${res.error}`;
      }
    });
  });

  btnClear.addEventListener("click", () => {
    chrome.runtime.sendMessage({ type: "CLEAR_DATA" }, (res) => {
      if (!chrome.runtime.lastError && res && res.state) render(res.state, { forceSyncInputs: true });
    });
  });

  btnCopyLog.addEventListener("click", (e) => {
    e.preventDefault();
    const text = debugLogEl.textContent || "";
    navigator.clipboard
      .writeText(text)
      .then(() => {
        btnCopyLog.textContent = "Copied!";
        setTimeout(() => {
          btnCopyLog.textContent = "Copy Log";
        }, 1200);
      })
      .catch(() => {});
  });

  chrome.storage.onChanged.addListener(() => {
    chrome.runtime.sendMessage({ type: "GET_STATE" }, (res) => {
      if (!chrome.runtime.lastError && res && res.state) render(res.state);
    });
  });

  chrome.runtime.sendMessage({ type: "GET_STATE" }, (res) => {
    if (!chrome.runtime.lastError && res && res.state) render(res.state, { forceSyncInputs: true });
  });
})();
