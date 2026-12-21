import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import vm from "node:vm";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";

const require = createRequire(import.meta.url);
const __dirname = path.dirname(fileURLToPath(import.meta.url));
const extDir = path.resolve(__dirname, "..");

const GF = require(path.join(extDir, "shared.js"));

// 1. Month span helper & CSV cleanup
assert.equal(typeof GF.countTargetMonths, "function", "countTargetMonths must exist");
assert.equal(GF.countTargetMonths("2027-04-01", "2027-06-30"), 3);
assert.equal(GF.countTargetMonths("2027-11-15", "2028-02-10"), 4);
assert.equal(GF.countTargetMonths("2027-04-01", "2027-04-30"), 1);
assert.equal(GF.buildCsv, undefined, "unused CSV builder should be removed");
assert.equal(GF.getCsvFilename, undefined, "unused CSV filename helper should be removed");

function makeReqBody(orig, dest, airlines, tripType = 2) {
  const legs = [[[[[orig, 0]]], [[[dest, 0]]], null, 0, airlines, null, "2027-04-01", null, null, null, null, null, null, null, 3]];
  const body = [null, [null, null, tripType, null, [], 1, [1, 0, 0, 0], null, null, null, null, null, null, legs, null, null, null, 1], ["2027-04-01", "2027-06-30"]];
  const fReq = JSON.stringify([null, JSON.stringify(body)]);
  return `f.req=${encodeURIComponent(fReq)}&at=tok`;
}

function makeResp(items) {
  return `)]}'\n\n` + JSON.stringify([["wrb.fr", null, JSON.stringify([null, items])]]);
}

function createBackgroundHarness({ storageDelayMs = 0 } = {}) {
  const memStore = {};
  const createdTabs = [];
  const updatedTabs = [];
  const downloads = [];
  const eventLog = [];
  let messageListener = null;
  let tabRemovedListener = null;
  let tabUpdatedListener = null;
  let nextTabId = 100;
  let failNextTabUpdate = false;

  const delay = () =>
    storageDelayMs > 0 ? new Promise((r) => setTimeout(r, storageDelayMs)) : Promise.resolve();

  const sandbox = {
    globalThis: null,
    console,
    URL,
    URLSearchParams,
    TextEncoder,
    Buffer,
    Uint8Array,
    Uint32Array,
    encodeURIComponent,
    decodeURIComponent,
    importScripts: (...files) => {
      for (const f of files) {
        vm.runInContext(fs.readFileSync(path.join(extDir, f), "utf8"), ctx);
      }
    },
    chrome: {
      storage: {
        local: {
          get: async (keys) => {
            await delay();
            const out = {};
            for (const k of keys) {
              if (k in memStore) out[k] = JSON.parse(JSON.stringify(memStore[k]));
            }
            return out;
          },
          set: async (obj) => {
            await delay();
            for (const [k, v] of Object.entries(obj)) {
              memStore[k] = JSON.parse(JSON.stringify(v));
              if (k === "gfRun") {
                eventLog.push({ op: "storage.set.gfRun", active: v.active, phase: v.phase, tabId: v.tabId });
              }
            }
          },
        },
      },
      action: {
        setBadgeText: () => {},
        setBadgeBackgroundColor: () => {},
      },
      tabs: {
        query: async () => [],
        create: async (opts) => {
          const tab = { id: nextTabId++, ...opts };
          createdTabs.push(tab);
          eventLog.push({ op: "tabs.create", url: opts.url, id: tab.id });
          return tab;
        },
        update: async (id, opts) => {
          if (failNextTabUpdate) {
            failNextTabUpdate = false;
            throw new Error("No tab with id: " + id);
          }
          const rec = { id, ...opts };
          updatedTabs.push(rec);
          eventLog.push({ op: "tabs.update", url: opts.url, id });
          return rec;
        },
        get: async (id) => {
          const found = createdTabs.find((t) => t.id === id);
          if (!found) throw new Error("No tab");
          return found;
        },
        sendMessage: async () => {},
        onRemoved: { addListener: (fn) => { tabRemovedListener = fn; } },
        onUpdated: { addListener: (fn) => { tabUpdatedListener = fn; } },
      },
      downloads: {
        download: async (opts) => {
          downloads.push(opts);
          return downloads.length;
        },
      },
      runtime: {
        onInstalled: { addListener: () => {} },
        onMessage: { addListener: (fn) => { messageListener = fn; } },
      },
    },
  };
  sandbox.globalThis = sandbox;
  const ctx = vm.createContext(sandbox);
  vm.runInContext(fs.readFileSync(path.join(extDir, "background.js"), "utf8"), ctx);

  function sendMsg(msg, tabId = null) {
    const sender = tabId !== null ? { tab: { id: tabId } } : {};
    return new Promise((resolve) => messageListener(msg, sender, resolve));
  }

  return {
    memStore,
    createdTabs,
    updatedTabs,
    downloads,
    eventLog,
    sendMsg,
    triggerTabRemoved: (id) => tabRemovedListener(id),
    triggerTabUpdated: (id, info) => tabUpdatedListener(id, info),
    setFailNextTabUpdate: () => { failNextTabUpdate = true; },
  };
}

// 2. Main end-to-end 1-click flow + persist-before-navigate ordering + uniquify download
{
  const h = createBackgroundHarness();
  await h.sendMsg({
    type: "CALENDAR_CAPTURED",
    url: "https://www.google.com/_/GetCalendarGraph?curr=VND",
    reqBody: makeReqBody("DAD", "HKG", ["UO"]),
    respText: makeResp([["2027-04-01", null, [[null, 1111111]]]]),
  });

  h.eventLog.length = 0;
  const startRes = await h.sendMsg({ type: "START_ONE_CLICK" });
  assert.equal(startRes.ok, true);
  assert.equal(h.createdTabs.length, 1, "must open exactly 1 visible tab");
  const runTabId = startRes.state.run.tabId;
  assert.equal(startRes.state.run.active, true);
  assert.equal(startRes.state.run.comboIndex, 0);
  assert.equal(startRes.state.progress.totalCaptured, 0, "START_ONE_CLICK clears stale prices");

  // Critical fix 2: gfRun (active: true) must be persisted BEFORE navigating to Google Flights URL
  const setIdx = h.eventLog.findIndex((e) => e.op === "storage.set.gfRun" && e.active === true);
  const navIdx = h.eventLog.findIndex((e) => (e.op === "tabs.create" || e.op === "tabs.update") && String(e.url || "").includes("google.com/travel/flights"));
  assert(setIdx !== -1 && navIdx !== -1 && setIdx < navIdx, `Must persist gfRun before Google Flights navigation: ${JSON.stringify(h.eventLog)}`);

  // Tab isolation
  assert.equal((await h.sendMsg({ type: "GET_STATE" }, runTabId)).isRunTab, true);
  assert.equal((await h.sendMsg({ type: "GET_STATE" }, 9999)).isRunTab, false);

  // Important fix 4: ignore CALENDAR_CAPTURED from unrelated tab during active run, and reject non-VND
  const rogue = await h.sendMsg({
    type: "CALENDAR_CAPTURED",
    url: "https://www.google.com/_/GetCalendarGraph?curr=VND",
    reqBody: makeReqBody("DAD", "HKG", ["UO"]),
    respText: makeResp([["2027-04-01", null, [[null, 9999999]]]]),
  }, 9999);
  assert.equal(rogue.ok, false);
  assert.equal(rogue.state.progress.totalCaptured, 0, "unrelated tab must not pollute active run");

  const usd = await h.sendMsg({
    type: "CALENDAR_CAPTURED",
    url: "https://www.google.com/_/GetCalendarGraph?curr=USD",
    reqBody: makeReqBody("DAD", "HKG", ["UO"]),
    respText: makeResp([["2027-04-01", null, [[null, 150]]]]),
  }, runTabId);
  assert.equal(usd.ok, false);
  assert.equal(usd.state.progress.totalCaptured, 0, "USD prices must not be written into VND buckets");

  // CAPTCHA pause + closing tab preserves paused_captcha & comboIndex (Important fix 2)
  const capRes = await h.sendMsg({ type: "CAPTCHA_DETECTED" }, runTabId);
  assert.equal(capRes.state.run.active, false);
  assert.equal(capRes.state.run.phase, "paused_captcha");
  await h.triggerTabRemoved(runTabId);
  const afterClosePaused = await h.sendMsg({ type: "GET_STATE" });
  assert.equal(afterClosePaused.state.run.phase, "paused_captcha", "closing tab while paused must preserve paused_captcha");
  assert.equal(afterClosePaused.state.run.tabId, null);
  assert.equal(afterClosePaused.state.run.comboIndex, 0);

  // RESUME_ONE_CLICK persists active:true BEFORE navigating to Google Flights URL
  h.eventLog.length = 0;
  const resumeRes = await h.sendMsg({ type: "RESUME_ONE_CLICK" });
  assert.equal(resumeRes.ok, true);
  assert.equal(resumeRes.state.run.active, true);
  const resTabId = resumeRes.state.run.tabId;
  const rSetIdx = h.eventLog.findIndex((e) => e.op === "storage.set.gfRun" && e.active === true);
  const rNavIdx = h.eventLog.findIndex((e) => (e.op === "tabs.create" || e.op === "tabs.update") && String(e.url || "").includes("google.com/travel/flights"));
  assert(rSetIdx !== -1 && rNavIdx !== -1 && rSetIdx < rNavIdx, `RESUME must persist before navigation: ${JSON.stringify(h.eventLog)}`);

  // tabs.onUpdated /sorry/ pauses cleanly
  await h.triggerTabUpdated(resTabId, { url: "https://www.google.com/sorry/index?continue=..." });
  assert.equal((await h.sendMsg({ type: "GET_STATE" }, resTabId)).state.run.phase, "paused_captcha");

  // Resume on existing tab -> still persists BEFORE tabs.update
  h.eventLog.length = 0;
  await h.sendMsg({ type: "RESUME_ONE_CLICK" });
  const r2SetIdx = h.eventLog.findIndex((e) => e.op === "storage.set.gfRun" && e.active === true);
  const r2NavIdx = h.eventLog.findIndex((e) => e.op === "tabs.update" && String(e.url || "").includes("google.com/travel/flights"));
  assert(r2SetIdx !== -1 && r2NavIdx !== -1 && r2SetIdx < r2NavIdx, `RESUME reuse-tab must persist before tabs.update: ${JSON.stringify(h.eventLog)}`);

  // Walk all 4 combos sequentially
  const combos = [
    ["DAD", "HKG", "UO", 2450000],
    ["DAD", "HKG", "HX", 3500000],
    ["HKG", "DAD", "UO", 2300000],
    ["HKG", "DAD", "HX", 3400000],
  ];
  for (let i = 0; i < combos.length; i++) {
    const [orig, dest, code, price] = combos[i];
    const cap = await h.sendMsg({
      type: "CALENDAR_CAPTURED",
      url: "https://www.google.com/_/GetCalendarGraph?hl=en&curr=VND",
      reqBody: makeReqBody(orig, dest, [code]),
      respText: makeResp([["2027-04-01", null, [[null, price]]]]),
    }, resTabId);
    assert.equal(cap.ok, true);
    const step = await h.sendMsg({ type: "STEP_DONE", comboIndex: i }, resTabId);
    assert.equal(step.ok, true);
  }

  assert.equal(h.downloads.length, 1);
  assert.equal(h.downloads[0].filename, "DAD-HKG_HKG-DAD_daily_2027-04-01_2027-06-30.xlsx");
  assert.equal(h.downloads[0].conflictAction, "uniquify", "Windows Excel lock safety requires uniquify");
  assert(h.downloads[0].url.startsWith("data:application/vnd.openxmlformats-officedocument.spreadsheetml.sheet;base64,"));
  const dlBytes = Buffer.from(h.downloads[0].url.split(",", 2)[1], "base64");
  assert.deepEqual(Array.from(dlBytes.subarray(0, 4)), [0x50, 0x4b, 0x03, 0x04]);

  // Important fix 2: closing tab after done preserves done phase & message
  await h.triggerTabRemoved(resTabId);
  const afterCloseDone = await h.sendMsg({ type: "GET_STATE" });
  assert.equal(afterCloseDone.state.run.phase, "done");
  assert.equal(afterCloseDone.state.run.tabId, null);
  assert(afterCloseDone.state.run.message.includes("Downloaded"));
}

// 3. Critical fix 1: concurrent CALENDAR_CAPTURED calls must NOT overwrite/drop each other
{
  const h = createBackgroundHarness({ storageDelayMs: 15 });
  const p1 = h.sendMsg({
    type: "CALENDAR_CAPTURED",
    url: "https://www.google.com/_/GetCalendarGraph?curr=VND",
    reqBody: makeReqBody("DAD", "HKG", ["UO"]),
    respText: makeResp([["2027-04-01", null, [[null, 2450000]]]]),
  });
  const p2 = h.sendMsg({
    type: "CALENDAR_CAPTURED",
    url: "https://www.google.com/_/GetCalendarGraph?curr=VND",
    reqBody: makeReqBody("DAD", "HKG", ["UO"]),
    respText: makeResp([["2027-06-01", null, [[null, 2950000]]]]),
  });
  await Promise.all([p1, p2]);
  const st = (await h.sendMsg({ type: "GET_STATE" })).state;
  assert.equal(st.prices["DAD-HKG-UO"]["2027-04-01"], 2450000, "first concurrent capture must not be lost");
  assert.equal(st.prices["DAD-HKG-UO"]["2027-06-01"], 2950000, "second concurrent capture must not be lost");
}

// 4. Important fix 3 & 5: 0-price run does NOT silently download blank xlsx; failed tabs.update resets active:false
{
  const h = createBackgroundHarness();
  const s = await h.sendMsg({ type: "START_ONE_CLICK" });
  const tabId = s.state.run.tabId;
  // Walk all 4 combos with 0 prices captured
  for (let i = 0; i < 4; i++) {
    await h.sendMsg({ type: "STEP_DONE", comboIndex: i }, tabId);
  }
  const st = (await h.sendMsg({ type: "GET_STATE" })).state;
  assert.equal(h.downloads.length, 0, "must not auto-download blank xlsx when 0 prices captured");
  assert.equal(st.run.phase, "error", "0-price run should surface error phase");

  // Failed tabs.update mid-run resets active cleanly
  const s2 = await h.sendMsg({ type: "START_ONE_CLICK" });
  h.setFailNextTabUpdate();
  await h.sendMsg({ type: "STEP_DONE", comboIndex: 0 }, s2.state.run.tabId);
  const afterFail = (await h.sendMsg({ type: "GET_STATE" })).state;
  assert.equal(afterFail.run.active, false, "failed tabs.update must not leave run stuck active");
  assert.equal(afterFail.run.phase, "idle");
}

// 5. Closing an actively running tab resets to idle
{
  const h = createBackgroundHarness();
  const s = await h.sendMsg({ type: "START_ONE_CLICK" });
  await h.triggerTabRemoved(s.state.run.tabId);
  const afterClose = (await h.sendMsg({ type: "GET_STATE" })).state;
  assert.equal(afterClose.run.active, false);
  assert.equal(afterClose.run.phase, "idle");
  assert.equal(afterClose.run.tabId, null);
}

// 6. bridge.js pure helpers (including visible-only CAPTCHA guard)
{
  const bridgeCode = fs.readFileSync(path.join(extDir, "bridge.js"), "utf8");
  const makeBridgeCtx = (queryMatches) => {
    const c = vm.createContext({
      globalThis: null,
      window: { addEventListener: () => {} },
      document: {
        readyState: "complete",
        body: null,
        addEventListener: () => {},
        querySelectorAll: () => queryMatches,
      },
      chrome: { runtime: { onMessage: { addListener: () => {} }, sendMessage: async () => ({}) } },
      GFExporter: GF,
      console,
    });
    c.globalThis = c;
    vm.runInContext(bridgeCode, c);
    return c.GFBridgeHelpers;
  };

  const hiddenIframe = { getBoundingClientRect: () => ({ width: 0, height: 0 }), getAttribute: () => null };
  const visibleIframe = { getBoundingClientRect: () => ({ width: 300, height: 400 }), getAttribute: () => null };

  assert.equal(makeBridgeCtx([hiddenIframe]).hasVisibleCaptcha(), false, "hidden 0x0 recaptcha iframe must not trigger false pause");
  assert.equal(makeBridgeCtx([visibleIframe]).hasVisibleCaptcha(), true, "visible recaptcha frame must trigger pause");
  assert.equal(makeBridgeCtx([]).isCaptchaPage("/sorry/index", false), true);
  assert.equal(makeBridgeCtx([]).shouldStopStepping({ comboCaptured: 91, comboTotal: 91, clicksDone: 1, maxClicks: 5 }), true);
  assert.equal(makeBridgeCtx([]).shouldStopStepping({ comboCaptured: 60, comboTotal: 91, clicksDone: 5, maxClicks: 5 }), true);
  assert.equal(makeBridgeCtx([]).shouldStopStepping({ comboCaptured: 60, comboTotal: 91, clicksDone: 1, maxClicks: 5 }), false);
}

// 7. Regression tests for GetCalendarPicker capture & flexible payload parsing
{
  // 7a. capture_main.js must emit capture messages for GetCalendarPicker (via fetch and XHR)
  const posted = [];
  const captureCode = fs.readFileSync(path.join(extDir, "capture_main.js"), "utf8");
  class FakeXHR {
    open(method, url) { this._url = url; }
    addEventListener(ev, fn) { if (ev === "load") this._onLoad = fn; }
    send() {
      this.status = 200;
      this.responseType = "";
      this.responseText = makeResp([["2027-04-01", null, [[null, 2450000]]]]);
      if (this._onLoad) this._onLoad();
    }
  }
  const fakeWindow = {
    location: { origin: "https://www.google.com", pathname: "/travel/flights/search", search: "" },
    postMessage: (msg) => posted.push(msg),
    fetch: async () => ({
      ok: true,
      status: 200,
      clone() {
        return { text: async () => makeResp([["2027-04-02", null, [[null, 2550000]]]]) };
      },
    }),
  };
  const capCtx = vm.createContext({
    window: fakeWindow,
    XMLHttpRequest: FakeXHR,
    URLSearchParams,
    TextDecoder,
    ArrayBuffer,
  });
  vm.runInContext(captureCode, capCtx);

  await fakeWindow.fetch(
    "https://www.google.com/_/FlightsFrontendUi/data/travel.frontend.flights.FlightsFrontendService/GetCalendarPicker?hl=en&curr=VND",
    { method: "POST", body: makeReqBody("DAD", "HKG", ["UO"]) }
  );
  const xhr = new FakeXHR();
  xhr.open("POST", "https://www.google.com/_/FlightsFrontendUi/data/travel.frontend.flights.FlightsFrontendService/GetCalendarPicker?hl=en&curr=VND");
  xhr.send(makeReqBody("DAD", "HKG", ["UO"]));
  await new Promise((r) => setTimeout(r, 0));

  const captures = posted.filter((m) => m.kind === "capture");
  assert.equal(captures.length, 2, `Expected 2 GetCalendarPicker captures (fetch + XHR), got ${captures.length}`);

  // 7b. parseCalendarResponse handles nested GetCalendarPicker payloads (payload[0] / month wrappers / 2-elem) while skipping round-trip pairs
  const pickerNested = `)]}'\n\n` + JSON.stringify([[
    "wrb.fr",
    null,
    JSON.stringify([
      [
        ["2027-04-01", null, [[null, 2450000]]],
        ["2027-04-02", [[null, 2550000]]],
        ["2027-04-03", "2027-04-10", [[null, 9999999]]],
      ],
    ]),
  ]]);
  const parsed = GF.parseCalendarResponse(pickerNested, 2);
  assert.deepEqual(parsed.prices, { "2027-04-01": 2450000, "2027-04-02": 2550000 });
  assert.deepEqual(parsed.seenDates.sort(), ["2027-04-01", "2027-04-02"]);
}

// 8. Flexible routes, airlines input, all-airlines mode, and exact seenDates coverage
{
  // 8a. normalizeRoutes & parseAirlinesInput
  assert.deepEqual(
    GF.normalizeRoutes([
      { orig: " sgn ", dest: "nrt" },
      { orig: "SGN", dest: "NRT" }, // duplicate
      { orig: "DAD", dest: "DAD" }, // same airport rejected
      { orig: "12", dest: "HKG" },  // invalid rejected
    ]),
    [{ orig: "SGN", dest: "NRT" }]
  );

  assert.deepEqual(GF.parseAirlinesInput("uo, hx", "VND"), [
    { code: "UO", shortName: "HK Express", label: "Hong Kong Express (VND)" },
    { code: "HX", shortName: "HK Airlines", label: "Hong Kong Airlines (VND)" },
  ]);
  assert.deepEqual(GF.parseAirlinesInput("nh, jl", "VND"), [
    { code: "NH", shortName: "NH", label: "NH (VND)" },
    { code: "JL", shortName: "JL", label: "JL (VND)" },
  ]);
  assert.deepEqual(GF.parseAirlinesInput("   ", "VND"), [
    { code: "", shortName: "All airlines", label: "All Airlines (VND)" },
  ]);
  assert.equal(GF.parseAirlinesInput("INVALID_CODE", "VND"), null, "invalid airline code should return null");
  assert.equal(GF.comboKey("SGN", "NRT", ""), "SGN-NRT-ALL");

  // 8b. All-airlines mode: parseRequestMeta accepts unfiltered requests (airlines=[])
  const allAirlinesCfg = {
    ...GF.DEFAULT_CONFIG,
    routes: [{ orig: "SGN", dest: "NRT" }],
    airlines: GF.parseAirlinesInput("", "VND"),
  };
  const allMeta = GF.parseRequestMeta(
    makeReqBody("SGN", "NRT", null),
    "https://www.google.com/_/GetCalendarPicker?curr=VND",
    allAirlinesCfg
  );
  assert.deepEqual(
    { ok: allMeta.ok, orig: allMeta.orig, dest: allMeta.dest, airline: allMeta.airline },
    { ok: true, orig: "SGN", dest: "NRT", airline: "" }
  );

  // 8c. Important fix 1: metadata tuples & partial/out-of-order dates must NOT prematurely mark combo scanned
  const metaAndPartialResp = makeResp([
    ["2028-03-01", 1], // metadata tuple (not null/array price slot) -> must be ignored
    ["2027-04-03", null, null], // only end date seen, missing 2027-04-01 & 2027-04-02
  ]);
  const parsedMetaPartial = GF.parseCalendarResponse(metaAndPartialResp, 2);
  assert.deepEqual(parsedMetaPartial.seenDates, ["2027-04-03"], "metadata tuple [date, 1] must not pollute seenDates");

  const h = createBackgroundHarness();
  await h.sendMsg({
    type: "UPDATE_CONFIG",
    config: { startDate: "2027-04-01", endDate: "2027-04-03" },
  });
  const s = await h.sendMsg({ type: "START_ONE_CLICK" });
  const tabId = s.state.run.tabId;
  await h.sendMsg({
    type: "CALENDAR_CAPTURED",
    url: "https://www.google.com/_/GetCalendarPicker?hl=en&curr=VND",
    reqBody: makeReqBody("DAD", "HKG", ["HX"]),
    respText: metaAndPartialResp,
  }, tabId);
  let st = (await h.sendMsg({ type: "GET_STATE" }, tabId)).state;
  assert.equal(
    st.progress.combos.find((c) => c.key === "DAD-HKG-HX").scanned,
    false,
    "seeing only endDate without earlier target dates must NOT mark combo scanned"
  );

  // Now observe the remaining 2 target dates -> combo.scanned becomes true
  await h.sendMsg({
    type: "CALENDAR_CAPTURED",
    url: "https://www.google.com/_/GetCalendarPicker?hl=en&curr=VND",
    reqBody: makeReqBody("DAD", "HKG", ["HX"]),
    respText: makeResp([
      ["2027-04-01", null, null],
      ["2027-04-02", null, null],
    ]),
  }, tabId);
  st = (await h.sendMsg({ type: "GET_STATE" }, tabId)).state;
  const hxCombo = st.progress.combos.find((c) => c.key === "DAD-HKG-HX");
  assert.equal(hxCombo.captured, 0);
  assert.equal(hxCombo.scanned, true, "combo should be scanned once every target date is observed");

  // 8d. Important fix 2: UPDATE_CONFIG clears stale gfSeen (and gfPrices when nonstopOnly changes)
  await h.sendMsg({
    type: "CALENDAR_CAPTURED",
    url: "https://www.google.com/_/GetCalendarPicker?hl=en&curr=VND",
    reqBody: makeReqBody("DAD", "HKG", ["UO"]),
    respText: makeResp([["2027-04-01", null, [[null, 2450000]]]]),
  }, tabId);
  await h.sendMsg({ type: "STOP_ONE_CLICK" });
  const upd = await h.sendMsg({ type: "UPDATE_CONFIG", config: { nonstopOnly: false } });
  assert.equal(upd.state.progress.combos.find((c) => c.key === "DAD-HKG-HX").scanned, false, "UPDATE_CONFIG must clear stale gfSeen");
  assert.equal(upd.state.progress.totalCaptured, 0, "toggling nonstopOnly must clear stale gfPrices");

  // bridge.js shouldStopStepping stops early when comboScanned is true
  const bridgeCode = fs.readFileSync(path.join(extDir, "bridge.js"), "utf8");
  const c = vm.createContext({
    globalThis: null,
    window: { addEventListener: () => {} },
    document: { readyState: "complete", body: null, addEventListener: () => {}, querySelectorAll: () => [] },
    chrome: { runtime: { onMessage: { addListener: () => {} }, sendMessage: async () => ({}) } },
    GFExporter: GF,
    console,
  });
  c.globalThis = c;
  vm.runInContext(bridgeCode, c);
  assert.equal(
    c.GFBridgeHelpers.shouldStopStepping({ comboCaptured: 0, comboTotal: 91, comboScanned: true, clicksDone: 1, maxClicks: 5 }),
    true
  );

  // Single-route 1-click flow downloads SGN-NRT_daily_...xlsx after 1 combo
  const hSingle = createBackgroundHarness();
  await hSingle.sendMsg({
    type: "UPDATE_CONFIG",
    config: {
      routes: [{ orig: "SGN", dest: "NRT" }],
      airlines: GF.parseAirlinesInput("", "VND"),
      startDate: "2027-04-01",
      endDate: "2027-04-05",
    },
  });
  const s1 = await hSingle.sendMsg({ type: "START_ONE_CLICK" });
  const t1 = s1.state.run.tabId;
  await hSingle.sendMsg({
    type: "CALENDAR_CAPTURED",
    url: "https://www.google.com/_/GetCalendarPicker?hl=en&curr=VND",
    reqBody: makeReqBody("SGN", "NRT", null),
    respText: makeResp([["2027-04-01", null, [[null, 5200000]]]]),
  }, t1);
  await hSingle.sendMsg({ type: "STEP_DONE", comboIndex: 0 }, t1);
  assert.equal(hSingle.downloads.length, 1);
  assert.equal(hSingle.downloads[0].filename, "SGN-NRT_daily_2027-04-01_2027-04-05.xlsx");

  // 9. Dropdown catalogs, friendly domestic airline names, and unknown city-MID fallback during 1-click run
  assert(Array.isArray(GF.AIRPORT_GROUPS) && GF.AIRPORT_GROUPS.length >= 2);
  assert(GF.AIRPORT_GROUPS[0].airports.some((a) => a.code === "SGN"));
  assert(GF.AIRPORT_GROUPS[0].airports.some((a) => a.code === "DAD"));
  assert.deepEqual(GF.parseAirlinesInput("VN, VJ", "VND"), [
    { code: "VN", shortName: "Vietnam Airlines", label: "Vietnam Airlines (VND)" },
    { code: "VJ", shortName: "Vietjet Air", label: "Vietjet Air (VND)" },
  ]);

  const hDom = createBackgroundHarness();
  await hDom.sendMsg({
    type: "UPDATE_CONFIG",
    config: {
      routes: [{ orig: "SGN", dest: "DAD" }],
      airlines: GF.parseAirlinesInput("VN", "VND"),
      startDate: "2027-04-01",
      endDate: "2027-04-02",
    },
  });
  const sDom = await hDom.sendMsg({ type: "START_ONE_CLICK" });
  const tDom = sDom.state.run.tabId;
  // Simulate Google rewriting SGN -> unmapped Freebase MID /m/0unknown_city during active run
  const domCap = await hDom.sendMsg({
    type: "CALENDAR_CAPTURED",
    url: "https://www.google.com/_/GetCalendarPicker?hl=en&curr=VND",
    reqBody: makeReqBody("/m/0unknown_city", "DAD", ["VN"]),
    respText: makeResp([["2027-04-01", null, [[null, 1450000]]]]),
  }, tDom);
  assert.equal(domCap.ok, true);
  assert.equal(domCap.state.prices["SGN-DAD-VN"]["2027-04-01"], 1450000);
}

console.log("ALL RUNNER TESTS PASSED!");
