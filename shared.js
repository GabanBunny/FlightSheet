(function (root) {
  "use strict";

  const DEFAULT_CONFIG = {
    startDate: "2027-04-01",
    endDate: "2027-06-30",
    routes: [
      { orig: "DAD", dest: "HKG" },
      { orig: "HKG", dest: "DAD" },
    ],
    airlines: [
      { code: "UO", shortName: "HK Express", label: "Hong Kong Express (VND)" },
      { code: "HX", shortName: "HK Airlines", label: "Hong Kong Airlines (VND)" },
    ],
    currency: "VND",
    nonstopOnly: true,
  };

  // Map Google Flights Freebase city MIDs back to IATA codes
  const LOC_ALIASES = {
    DAD: "DAD",
    "/m/026yqf": "DAD",
    "/m/01_95z": "DAD",
    SGN: "SGN",
    "/m/0hn4h": "SGN",
    HAN: "HAN",
    "/m/0fnff": "HAN",
    HKG: "HKG",
    "/m/03h64": "HKG",
    SIN: "SIN",
    "/m/06t2t": "SIN",
    BKK: "BKK",
    "/m/0fn2g": "BKK",
  };

  const AIRPORT_GROUPS = [
    {
      group: "Vietnam",
      airports: [
        { code: "SGN", name: "Ho Chi Minh City" },
        { code: "HAN", name: "Hanoi" },
        { code: "DAD", name: "Da Nang" },
        { code: "CXR", name: "Nha Trang" },
        { code: "PQC", name: "Phu Quoc" },
        { code: "DLI", name: "Da Lat" },
        { code: "HUI", name: "Hue" },
        { code: "HPH", name: "Hai Phong" },
        { code: "VCA", name: "Can Tho" },
        { code: "UIH", name: "Quy Nhon" },
        { code: "VII", name: "Vinh" },
        { code: "VDO", name: "Van Don" },
      ],
    },
    {
      group: "International",
      airports: [
        { code: "HKG", name: "Hong Kong" },
        { code: "SIN", name: "Singapore" },
        { code: "BKK", name: "Bangkok (BKK)" },
        { code: "DMK", name: "Bangkok (DMK)" },
        { code: "KUL", name: "Kuala Lumpur" },
        { code: "ICN", name: "Seoul (Incheon)" },
        { code: "NRT", name: "Tokyo (Narita)" },
        { code: "HND", name: "Tokyo (Haneda)" },
        { code: "KIX", name: "Osaka (Kansai)" },
        { code: "TPE", name: "Taipei" },
        { code: "MFM", name: "Macau" },
        { code: "MNL", name: "Manila" },
        { code: "SYD", name: "Sydney" },
        { code: "MEL", name: "Melbourne" },
      ],
    },
  ];

  // JS Date.getUTCDay(): 0 = Sunday .. 6 = Saturday
  const DAYS_VI_BY_UTC_DAY = [
    "Chủ Nhật",
    "Thứ Hai",
    "Thứ Ba",
    "Thứ Tư",
    "Thứ Năm",
    "Thứ Sáu",
    "Thứ Bảy",
  ];

  const PRESET_AIRLINES = [
    { code: "VN", shortName: "Vietnam Airlines", label: "Vietnam Airlines" },
    { code: "VJ", shortName: "Vietjet Air", label: "Vietjet Air" },
    { code: "QH", shortName: "Bamboo", label: "Bamboo Airways" },
    { code: "VU", shortName: "Vietravel", label: "Vietravel Airlines" },
    { code: "UO", shortName: "HK Express", label: "Hong Kong Express" },
    { code: "HX", shortName: "HK Airlines", label: "Hong Kong Airlines" },
    { code: "CX", shortName: "Cathay Pacific", label: "Cathay Pacific" },
    { code: "AK", shortName: "AirAsia", label: "AirAsia" },
    { code: "TR", shortName: "Scoot", label: "Scoot" },
    { code: "SQ", shortName: "Singapore Air", label: "Singapore Airlines" },
  ];

  const KNOWN_AIRLINES = Object.fromEntries(
    PRESET_AIRLINES.map((a) => [a.code, { shortName: a.shortName, label: a.label }])
  );

  function comboKey(orig, dest, airlineCode) {
    return `${orig}-${dest}-${airlineCode || "ALL"}`;
  }

  function normalizeRoutes(routes) {
    if (!Array.isArray(routes)) return [];
    const seen = new Set();
    const out = [];
    for (const r of routes) {
      if (!r || typeof r !== "object") continue;
      const orig = String(r.orig || "").trim().toUpperCase();
      const dest = String(r.dest || "").trim().toUpperCase();
      if (!/^[A-Z]{3}$/.test(orig) || !/^[A-Z]{3}$/.test(dest) || orig === dest) continue;
      const k = `${orig}-${dest}`;
      if (seen.has(k)) continue;
      seen.add(k);
      out.push({ orig, dest });
    }
    return out;
  }

  function parseAirlinesInput(text, currency = "VND") {
    const raw = String(text || "").trim();
    if (!raw) {
      return [{ code: "", shortName: "All airlines", label: `All Airlines (${currency})` }];
    }
    const tokens = raw.split(/[\s,;]+/).filter(Boolean);
    const seen = new Set();
    const out = [];
    for (const tok of tokens) {
      const code = tok.toUpperCase();
      if (!/^[A-Z0-9]{2}$/.test(code)) return null;
      if (seen.has(code)) continue;
      seen.add(code);
      const known = KNOWN_AIRLINES[code];
      out.push({
        code,
        shortName: known ? known.shortName : code,
        label: known ? `${known.label} (${currency})` : `${code} (${currency})`,
      });
    }
    return out.length ? out : null;
  }

  function formatAirlinesInput(airlines) {
    if (!Array.isArray(airlines) || !airlines.length) return "";
    const codes = airlines.map((a) => String(a.code || "").trim().toUpperCase()).filter(Boolean);
    return codes.join(", ");
  }

  function getCombos(config) {
    const cfg = config || DEFAULT_CONFIG;
    const out = [];
    for (const r of cfg.routes) {
      for (const a of cfg.airlines) {
        out.push({
          key: comboKey(r.orig, r.dest, a.code),
          orig: r.orig,
          dest: r.dest,
          code: a.code,
          shortName: a.shortName || a.code,
          label: a.label,
        });
      }
    }
    return out;
  }

  // ---- Minimal Protobuf encoder for Google Flights ?tfs= URL parameter ----
  function encodeVarint(value) {
    const out = [];
    let v = value >>> 0;
    while (v > 0x7f) {
      out.push((v & 0x7f) | 0x80);
      v >>>= 7;
    }
    out.push(v);
    return out;
  }

  function encodeTag(fieldNum, wireType) {
    return encodeVarint((fieldNum << 3) | wireType);
  }

  function encodeVarintField(fieldNum, value) {
    return [...encodeTag(fieldNum, 0), ...encodeVarint(value)];
  }

  function encodeBytesField(fieldNum, bytes) {
    return [...encodeTag(fieldNum, 2), ...encodeVarint(bytes.length), ...bytes];
  }

  function utf8Bytes(str) {
    return Array.from(new TextEncoder().encode(str));
  }

  function encodeStringField(fieldNum, str) {
    return encodeBytesField(fieldNum, utf8Bytes(str));
  }

  function bytesToBase64(bytes) {
    let bin = "";
    for (let i = 0; i < bytes.length; i++) {
      bin += String.fromCharCode(bytes[i]);
    }
    if (typeof btoa === "function") {
      return btoa(bin);
    }
    return Buffer.from(bytes).toString("base64");
  }

  function buildFlightsUrl({ orig, dest, airline, date, currency = "VND", nonstopOnly = true }) {
    const fromAirport = encodeStringField(2, orig);
    const toAirport = encodeStringField(2, dest);

    const flightData = [
      ...encodeStringField(2, date),
      ...(nonstopOnly ? encodeVarintField(5, 0) : []),
      ...(airline ? encodeStringField(6, airline) : []),
      ...encodeBytesField(13, fromAirport),
      ...encodeBytesField(14, toAirport),
    ];

    const info = [
      ...encodeBytesField(3, flightData),
      ...encodeVarintField(8, 1),  // 1 Adult
      ...encodeVarintField(9, 1),  // Economy
      ...encodeVarintField(19, 2), // One-way
    ];

    const tfs = bytesToBase64(info);
    return `https://www.google.com/travel/flights/search?tfs=${encodeURIComponent(tfs)}&hl=en&curr=${encodeURIComponent(currency)}`;
  }

  // ---- Date range utilities (strict UTC, no timezone drift) ----
  function parseIsoDate(iso) {
    const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(iso || "").trim());
    if (!m) return null;
    const y = Number(m[1]);
    const mo = Number(m[2]);
    const d = Number(m[3]);
    const dt = new Date(Date.UTC(y, mo - 1, d));
    if (dt.getUTCFullYear() !== y || dt.getUTCMonth() !== mo - 1 || dt.getUTCDate() !== d) {
      return null;
    }
    return dt;
  }

  function formatIsoDate(dt) {
    const y = dt.getUTCFullYear();
    const m = String(dt.getUTCMonth() + 1).padStart(2, "0");
    const d = String(dt.getUTCDate()).padStart(2, "0");
    return `${y}-${m}-${d}`;
  }

  function formatViDate(dt) {
    return `${dt.getUTCDate()}/${dt.getUTCMonth() + 1}/${dt.getUTCFullYear()}`;
  }

  function getDateRange(startIso, endIso) {
    const start = parseIsoDate(startIso);
    const end = parseIsoDate(endIso);
    if (!start || !end || start > end) return [];
    const dates = [];
    for (let ts = start.getTime(); ts <= end.getTime(); ts += 86400000) {
      const dt = new Date(ts);
      dates.push({
        iso: formatIsoDate(dt),
        viDate: formatViDate(dt),
        viDay: DAYS_VI_BY_UTC_DAY[dt.getUTCDay()],
      });
    }
    return dates;
  }

  function countTargetMonths(startIso, endIso) {
    const start = parseIsoDate(startIso);
    const end = parseIsoDate(endIso);
    if (!start || !end || start > end) return 0;
    return (
      (end.getUTCFullYear() - start.getUTCFullYear()) * 12 +
      (end.getUTCMonth() - start.getUTCMonth()) +
      1
    );
  }

  // ---- Google Flights GetCalendarGraph parser ----
  function extractLocation(node) {
    const found = [];
    function walk(x) {
      if (typeof x === "string") {
        found.push(x);
      } else if (Array.isArray(x)) {
        for (const item of x) walk(item);
      }
    }
    walk(node);
    for (const s of found) {
      if (LOC_ALIASES[s]) return LOC_ALIASES[s];
      if (LOC_ALIASES[s.toUpperCase()]) return LOC_ALIASES[s.toUpperCase()];
    }
    for (const s of found) {
      if (/^[A-Z]{3}$/.test(s)) return s;
    }
    return found[0] || null;
  }

  function extractFReq(reqBody) {
    if (!reqBody || typeof reqBody !== "string") return null;
    let raw = null;
    try {
      const params = new URLSearchParams(reqBody);
      raw = params.get("f.req");
    } catch (_) {
      raw = null;
    }
    if (!raw) {
      const m = /(?:^|&)f\.req=([^&]+)/.exec(reqBody);
      if (m) raw = m[1];
    }
    if (!raw) return null;
    for (let i = 0; i < 2; i++) {
      const trimmed = raw.trimStart();
      if (trimmed.startsWith("[")) return trimmed;
      try {
        raw = decodeURIComponent(raw.replace(/\+/g, " "));
      } catch (_) {
        break;
      }
    }
    return raw.trimStart();
  }

  function parseRequestMeta(reqBody, url, config) {
    const cfg = config || DEFAULT_CONFIG;
    const allowedAirlines = new Set(cfg.airlines.map((a) => String(a.code || "").toUpperCase()));
    const allowAllAirlines = allowedAirlines.has("");

    let currency = null;
    if (url) {
      try {
        const parsedUrl = new URL(url, "https://www.google.com");
        const curr = parsedUrl.searchParams.get("curr");
        if (curr) currency = curr.toUpperCase();
      } catch (_) {
        currency = null;
      }
    }

    const fReq = extractFReq(reqBody);
    if (!fReq) return { ok: false, reason: "no_freq", currency };

    let body;
    try {
      const outerReq = JSON.parse(fReq);
      const bodyRaw = outerReq[1];
      body = typeof bodyRaw === "string" ? JSON.parse(bodyRaw) : bodyRaw;
    } catch (_) {
      return { ok: false, reason: "invalid_req_json", currency };
    }

    const spec =
      Array.isArray(body) && Array.isArray(body[1]) && Array.isArray(body[1][13])
        ? body[1]
        : Array.isArray(body) && Array.isArray(body[0]) && Array.isArray(body[0][13])
        ? body[0]
        : Array.isArray(body)
        ? body[1]
        : null;
    const tripType = Array.isArray(spec) ? spec[2] : null;
    const legs = Array.isArray(spec) ? spec[13] : null;
    if (!Array.isArray(legs) || !legs.length || !Array.isArray(legs[0])) {
      return { ok: false, reason: "no_legs", currency };
    }

    if (tripType === 1 || legs.length > 1) {
      return { ok: false, reason: "roundtrip", currency };
    }

    const leg = legs[0];
    const orig = extractLocation(leg[0]);
    const dest = extractLocation(leg[1]);
    const airlinesRaw = Array.isArray(leg[4]) ? leg[4] : [];
    const airlines = airlinesRaw
      .filter((a) => typeof a === "string")
      .map((a) => a.toUpperCase());

    let matchedAirline = null;
    if (airlines.length === 0 && allowAllAirlines) {
      matchedAirline = "";
    } else if (airlines.length === 1 && allowedAirlines.has(airlines[0])) {
      matchedAirline = airlines[0];
    } else {
      return { ok: false, reason: "unfiltered_airline", orig, dest, airlines, currency };
    }
    if (!orig || !dest) {
      return { ok: false, reason: "missing_route", currency };
    }

    return {
      ok: true,
      orig,
      dest,
      airline: matchedAirline,
      tripType: tripType || 2,
      currency,
    };
  }

  function extractJsonArrayChunks(text) {
    const chunks = [];
    const n = text.length;
    let i = 0;

    while (i < n) {
      const start = text.indexOf("[", i);
      if (start === -1) break;

      let depth = 0;
      let inStr = false;
      let escaped = false;
      let end = -1;

      for (let j = start; j < n; j++) {
        const ch = text[j];
        if (inStr) {
          if (escaped) {
            escaped = false;
          } else if (ch === "\\") {
            escaped = true;
          } else if (ch === '"') {
            inStr = false;
          }
          continue;
        }
        if (ch === '"') {
          inStr = true;
        } else if (ch === "[") {
          depth++;
        } else if (ch === "]") {
          depth--;
          if (depth === 0) {
            end = j + 1;
            break;
          }
        }
      }

      if (end === -1) break;
      try {
        chunks.push(JSON.parse(text.slice(start, end)));
      } catch (_) {
        // ignore non-JSON bracket snippet
      }
      i = end;
    }

    return chunks;
  }

  function extractPriceValue(node) {
    if (!Array.isArray(node)) return null;
    if (
      Array.isArray(node[0]) &&
      typeof node[0][1] === "number" &&
      Number.isFinite(node[0][1])
    ) {
      return Math.round(node[0][1]);
    }
    if (
      node.length >= 2 &&
      node[0] === null &&
      typeof node[1] === "number" &&
      Number.isFinite(node[1])
    ) {
      return Math.round(node[1]);
    }
    return null;
  }

  function parseCalendarResponse(rawText, tripType = 2) {
    if (!rawText || typeof rawText !== "string") {
      return { prices: {}, rpcError: null, seenDates: [] };
    }
    let text = rawText.trimStart();
    if (text.startsWith(")]}'")) {
      const nl = text.indexOf("\n");
      text = nl === -1 ? "" : text.slice(nl + 1).trimStart();
    }

    const chunks = extractJsonArrayChunks(text);
    const prices = {};
    const seenSet = new Set();
    let rpcError = null;
    const ISO_DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

    function isCalendarPriceSlot(val) {
      return val === null || val === undefined || Array.isArray(val);
    }

    function walkPayload(node, depth) {
      if (!Array.isArray(node) || depth > 8) return;
      if (node.length >= 2 && typeof node[0] === "string" && ISO_DATE_RE.test(node[0])) {
        if (node.length >= 3) {
          if (tripType === 2 && node[1] !== null && node[1] !== undefined) return;
          if (isCalendarPriceSlot(node[2]) && parseIsoDate(node[0])) {
            seenSet.add(node[0]);
            const p = extractPriceValue(node[2]);
            if (p !== null) prices[node[0]] = p;
          }
          return;
        }
        if (Array.isArray(node[1]) && parseIsoDate(node[0])) {
          seenSet.add(node[0]);
          const p = extractPriceValue(node[1]);
          if (p !== null) prices[node[0]] = p;
          return;
        }
      }
      for (let i = 0; i < node.length; i++) {
        if (Array.isArray(node[i])) walkPayload(node[i], depth + 1);
      }
    }

    for (const chunk of chunks) {
      if (!Array.isArray(chunk)) continue;
      const envelopes = chunk.length && Array.isArray(chunk[0]) ? chunk : [chunk];
      for (const env of envelopes) {
        if (!Array.isArray(env) || env[0] !== "wrb.fr") continue;
        const innerRaw = env[2];
        if (!innerRaw) {
          if (env[5]) rpcError = env[5];
          continue;
        }
        let payload;
        try {
          payload = typeof innerRaw === "string" ? JSON.parse(innerRaw) : innerRaw;
        } catch (_) {
          continue;
        }
        walkPayload(payload, 0);
      }
    }

    return { prices, rpcError, seenDates: Array.from(seenSet) };
  }

  // ---- Coverage progress ----
  function computeProgress(config, store, seenMap) {
    const cfg = config || DEFAULT_CONFIG;
    const dates = getDateRange(cfg.startDate, cfg.endDate);
    const targetSet = new Set(dates.map((d) => d.iso));
    const totalDays = dates.length;
    const combos = getCombos(cfg).map((c) => {
      const bucket = (store && store[c.key]) || {};
      let captured = 0;
      for (const iso of Object.keys(bucket)) {
        if (targetSet.has(iso) && bucket[iso] !== null && bucket[iso] !== undefined) {
          captured++;
        }
      }
      const seenBucket = (seenMap && seenMap[c.key]) || {};
      const scanned = totalDays > 0 && dates.every((d) => Boolean(seenBucket[d.iso]));
      return {
        ...c,
        captured,
        total: totalDays,
        complete: totalDays > 0 && captured >= totalDays,
        scanned,
      };
    });

    const totalCaptured = combos.reduce((acc, c) => acc + c.captured, 0);
    const totalExpected = combos.reduce((acc, c) => acc + c.total, 0);
    const allComplete = combos.length > 0 && combos.every((c) => c.complete);
    const nextIncomplete = combos.find((c) => !c.complete) || null;

    return { combos, totalCaptured, totalExpected, allComplete, nextIncomplete };
  }

  const api = {
    DEFAULT_CONFIG,
    AIRPORT_GROUPS,
    PRESET_AIRLINES,
    KNOWN_AIRLINES,
    LOC_ALIASES,
    DAYS_VI_BY_UTC_DAY,
    comboKey,
    normalizeRoutes,
    parseAirlinesInput,
    formatAirlinesInput,
    getCombos,
    buildFlightsUrl,
    parseIsoDate,
    getDateRange,
    countTargetMonths,
    extractLocation,
    extractFReq,
    parseRequestMeta,
    extractJsonArrayChunks,
    parseCalendarResponse,
    computeProgress,
  };

  root.GFExporter = api;
  if (typeof module !== "undefined" && module.exports) {
    module.exports = api;
  }
})(typeof globalThis !== "undefined" ? globalThis : self);
