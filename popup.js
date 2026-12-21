(function () {
  "use strict";

  const GF = globalThis.GFExporter;
  const PRESET_AIRPORT_CODES = new Set(
    GF.AIRPORT_GROUPS.flatMap((g) => g.airports.map((a) => a.code))
  );
  const PRESET_AIRLINE_CODES = new Set(GF.PRESET_AIRLINES.map((a) => a.code));

  const subtitleEl = document.getElementById("subtitle");
  const routeRowsEl = document.getElementById("route-rows");
  const btnAddRoute = document.getElementById("btn-add-route");
  const btnAddReturn = document.getElementById("btn-add-return");
  const airlineChipsEl = document.getElementById("airline-chips");
  const otherAirlinesEl = document.getElementById("other-airlines-input");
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
  // Each draft route tracks { orig, dest, customOrig, customDest }
  let draftRoutes = [];
  let selectedPresetAirlines = new Set();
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

  function buildAirportControl(idx, field, disabled) {
    const customFlag = field === "orig" ? "customOrig" : "customDest";
    const cell = document.createElement("div");
    cell.className = "airport-cell";

    if (draftRoutes[idx][customFlag]) {
      const inp = document.createElement("input");
      inp.type = "text";
      inp.maxLength = 3;
      inp.placeholder = field === "orig" ? "SGN" : "DAD";
      inp.className = "iata-input";
      inp.value = draftRoutes[idx][field] || "";
      inp.disabled = disabled;
      inp.addEventListener("input", () => {
        inp.value = inp.value.toUpperCase().replace(/[^A-Z]/g, "");
        draftRoutes[idx][field] = inp.value;
        dirtyFields = true;
        inp.classList.remove("invalid");
      });
      inp.addEventListener("change", () => saveConfig());

      const backBtn = document.createElement("button");
      backBtn.type = "button";
      backBtn.className = "back-btn";
      backBtn.textContent = "▾";
      backBtn.title = "Pick from airport list";
      backBtn.disabled = disabled;
      backBtn.addEventListener("click", () => {
        draftRoutes[idx][customFlag] = false;
        if (!PRESET_AIRPORT_CODES.has(draftRoutes[idx][field])) {
          draftRoutes[idx][field] = field === "orig" ? "SGN" : "DAD";
        }
        dirtyFields = true;
        renderRouteRows(disabled);
        saveConfig();
      });

      cell.appendChild(inp);
      cell.appendChild(backBtn);
      return cell;
    }

    const sel = document.createElement("select");
    sel.className = "airport-select";
    sel.disabled = disabled;

    for (const grp of GF.AIRPORT_GROUPS) {
      const optGroup = document.createElement("optgroup");
      optGroup.label = grp.group;
      for (const ap of grp.airports) {
        const opt = document.createElement("option");
        opt.value = ap.code;
        opt.textContent = `${ap.name} (${ap.code})`;
        optGroup.appendChild(opt);
      }
      sel.appendChild(optGroup);
    }

    const customOpt = document.createElement("option");
    customOpt.value = "__CUSTOM__";
    customOpt.textContent = "Other (type code)...";
    sel.appendChild(customOpt);

    const val = draftRoutes[idx][field];
    sel.value = PRESET_AIRPORT_CODES.has(val) ? val : "__CUSTOM__";

    sel.addEventListener("change", () => {
      if (sel.value === "__CUSTOM__") {
        draftRoutes[idx][customFlag] = true;
        draftRoutes[idx][field] = "";
        dirtyFields = true;
        renderRouteRows(disabled);
        const rows = routeRowsEl.querySelectorAll(".route-row");
        const targetCell = rows[idx] && rows[idx].querySelectorAll(".airport-cell")[field === "orig" ? 0 : 1];
        const inp = targetCell && targetCell.querySelector("input");
        if (inp) inp.focus();
        return;
      }
      draftRoutes[idx][field] = sel.value;
      dirtyFields = true;
      sel.classList.remove("invalid");
      saveConfig();
    });

    cell.appendChild(sel);
    return cell;
  }

  function renderRouteRows(disabled) {
    routeRowsEl.innerHTML = "";
    draftRoutes.forEach((r, idx) => {
      const row = document.createElement("div");
      row.className = "route-row";

      const origCtrl = buildAirportControl(idx, "orig", disabled);
      const arrow = document.createElement("span");
      arrow.className = "route-arrow";
      arrow.textContent = "→";
      const destCtrl = buildAirportControl(idx, "dest", disabled);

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

      row.appendChild(origCtrl);
      row.appendChild(arrow);
      row.appendChild(destCtrl);
      row.appendChild(rmBtn);
      routeRowsEl.appendChild(row);
    });
  }

  function renderAirlineChips(disabled) {
    airlineChipsEl.innerHTML = "";
    const otherRaw = otherAirlinesEl.value.trim();
    const isAllSelected = selectedPresetAirlines.size === 0 && !otherRaw;

    const allBtn = document.createElement("button");
    allBtn.type = "button";
    allBtn.className = "chip all" + (isAllSelected ? " selected" : "");
    allBtn.textContent = "All Airlines";
    allBtn.disabled = disabled;
    allBtn.addEventListener("click", () => {
      selectedPresetAirlines.clear();
      otherAirlinesEl.value = "";
      otherAirlinesEl.classList.remove("invalid");
      dirtyFields = true;
      renderAirlineChips(disabled);
      saveConfig();
    });
    airlineChipsEl.appendChild(allBtn);

    for (const a of GF.PRESET_AIRLINES) {
      const btn = document.createElement("button");
      btn.type = "button";
      const selected = selectedPresetAirlines.has(a.code);
      btn.className = "chip" + (selected ? " selected" : "");
      btn.textContent = `${a.shortName} (${a.code})`;
      btn.disabled = disabled;
      btn.addEventListener("click", () => {
        if (selectedPresetAirlines.has(a.code)) {
          selectedPresetAirlines.delete(a.code);
        } else {
          selectedPresetAirlines.add(a.code);
        }
        dirtyFields = true;
        renderAirlineChips(disabled);
        saveConfig();
      });
      airlineChipsEl.appendChild(btn);
    }
  }

  function isEditingConfig() {
    const active = document.activeElement;
    return Boolean(
      active &&
        (routeRowsEl.contains(active) ||
          active === otherAirlinesEl ||
          active === startDateEl ||
          active === endDateEl)
    );
  }

  function updateConfigDisabled(disabled) {
    startDateEl.disabled = disabled;
    endDateEl.disabled = disabled;
    nonstopEl.disabled = disabled;
    otherAirlinesEl.disabled = disabled;
    btnAddRoute.disabled = disabled;
    btnAddReturn.disabled = disabled;
    for (const el of routeRowsEl.querySelectorAll("input, select, button.back-btn")) {
      el.disabled = disabled;
    }
    for (const btn of routeRowsEl.querySelectorAll("button.remove-btn")) {
      btn.disabled = disabled || draftRoutes.length <= 1;
    }
    for (const btn of airlineChipsEl.querySelectorAll("button.chip")) {
      btn.disabled = disabled;
    }
  }

  function syncAirlinesFromConfig(airlines) {
    selectedPresetAirlines = new Set();
    const extras = [];
    for (const a of airlines || []) {
      const code = String(a.code || "").trim().toUpperCase();
      if (!code) continue;
      if (PRESET_AIRLINE_CODES.has(code)) {
        selectedPresetAirlines.add(code);
      } else {
        extras.push(code);
      }
    }
    otherAirlinesEl.value = extras.join(", ");
    otherAirlinesEl.classList.remove("invalid");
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
      draftRoutes = (config.routes || []).map((r) => ({
        orig: r.orig,
        dest: r.dest,
        customOrig: !PRESET_AIRPORT_CODES.has(r.orig),
        customDest: !PRESET_AIRPORT_CODES.has(r.dest),
      }));
      if (!draftRoutes.length) {
        draftRoutes = [{ orig: "SGN", dest: "DAD", customOrig: false, customDest: false }];
      }
      syncAirlinesFromConfig(config.airlines);
      dirtyFields = false;
      renderRouteRows(disableConfig);
      renderAirlineChips(disableConfig);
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

    const rowNodes = routeRowsEl.querySelectorAll(".route-row");
    const seenRouteKeys = new Set();
    for (let i = 0; i < draftRoutes.length; i++) {
      const r = draftRoutes[i];
      const origOk = /^[A-Z]{3}$/.test(r.orig);
      const destOk = /^[A-Z]{3}$/.test(r.dest);
      const diffOk = origOk && destOk && r.orig !== r.dest;
      const key = `${r.orig}-${r.dest}`;
      const dup = diffOk && seenRouteKeys.has(key);
      if (diffOk) seenRouteKeys.add(key);

      if (rowNodes[i]) {
        const ctrls = rowNodes[i].querySelectorAll(".airport-cell > input, .airport-cell > select");
        if (ctrls[0]) ctrls[0].classList.toggle("invalid", !origOk || !diffOk || dup);
        if (ctrls[1]) ctrls[1].classList.toggle("invalid", !destOk || !diffOk || dup);
      }
      if (!origOk || !destOk) {
        return { ok: false, error: `Route #${i + 1}: pick an airport or enter a 3-letter IATA code.` };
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
    const combinedCodes = [
      ...Array.from(selectedPresetAirlines),
      ...otherAirlinesEl.value.trim().split(/[\s,;]+/).filter(Boolean),
    ].join(", ");
    const airlines = GF.parseAirlinesInput(combinedCodes, currency);
    otherAirlinesEl.classList.toggle("invalid", !airlines);
    if (!airlines) {
      return { ok: false, error: "Other airlines must be 2-character IATA codes (e.g. NH, JL)." };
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
    const existing = new Set(draftRoutes.map((r) => `${r.orig}-${r.dest}`));
    const suggestions = [
      { orig: "SGN", dest: "DAD" },
      { orig: "HAN", dest: "DAD" },
      { orig: "SGN", dest: "HAN" },
      { orig: "DAD", dest: "HKG" },
      { orig: "SGN", dest: "SIN" },
      { orig: "SGN", dest: "BKK" },
    ];
    let pick = suggestions.find((s) => !existing.has(`${s.orig}-${s.dest}`));
    if (!pick) {
      const codes = Array.from(PRESET_AIRPORT_CODES);
      outer: for (const o of codes) {
        for (const d of codes) {
          if (o !== d && !existing.has(`${o}-${d}`)) {
            pick = { orig: o, dest: d };
            break outer;
          }
        }
      }
    }
    if (!pick) pick = { orig: "SGN", dest: "DAD" };
    draftRoutes.push({ orig: pick.orig, dest: pick.dest, customOrig: false, customDest: false });
    dirtyFields = true;
    renderRouteRows(false);
    saveConfig();
  });

  btnAddReturn.addEventListener("click", () => {
    const last = draftRoutes[draftRoutes.length - 1];
    if (!last || !/^[A-Z]{3}$/.test(last.orig) || !/^[A-Z]{3}$/.test(last.dest) || last.orig === last.dest) {
      statusEl.textContent = "Pick a valid From → To route first.";
      return;
    }
    const revExists = draftRoutes.some((r) => r.orig === last.dest && r.dest === last.orig);
    if (revExists) {
      statusEl.textContent = `Return route ${last.dest} → ${last.orig} is already in the list.`;
      return;
    }
    draftRoutes.push({
      orig: last.dest,
      dest: last.orig,
      customOrig: !PRESET_AIRPORT_CODES.has(last.dest),
      customDest: !PRESET_AIRPORT_CODES.has(last.orig),
    });
    dirtyFields = true;
    renderRouteRows(false);
    saveConfig();
  });

  otherAirlinesEl.addEventListener("input", () => {
    dirtyFields = true;
    otherAirlinesEl.classList.remove("invalid");
    renderAirlineChips(false);
  });
  otherAirlinesEl.addEventListener("change", () => saveConfig());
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
    e.stopPropagation();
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
