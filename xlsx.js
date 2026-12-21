(function (root) {
  "use strict";

  const encoder = new TextEncoder();

  // Standard IEEE 802.3 CRC-32 table
  const CRC_TABLE = new Uint32Array(256);
  for (let i = 0; i < 256; i++) {
    let c = i;
    for (let k = 0; k < 8; k++) {
      c = (c & 1) ? (0xedb88320 ^ (c >>> 1)) : (c >>> 1);
    }
    CRC_TABLE[i] = c >>> 0;
  }

  function crc32(bytes) {
    let c = 0xffffffff;
    for (let i = 0; i < bytes.length; i++) {
      c = CRC_TABLE[(c ^ bytes[i]) & 0xff] ^ (c >>> 8);
    }
    return (c ^ 0xffffffff) >>> 0;
  }

  function writeU16(buf, offset, val) {
    buf[offset] = val & 0xff;
    buf[offset + 1] = (val >>> 8) & 0xff;
  }

  function writeU32(buf, offset, val) {
    buf[offset] = val & 0xff;
    buf[offset + 1] = (val >>> 8) & 0xff;
    buf[offset + 2] = (val >>> 16) & 0xff;
    buf[offset + 3] = (val >>> 24) & 0xff;
  }

  // Minimal store-only (method 0) ZIP builder with UTF-8 flag (bit 11)
  function packZip(files) {
    const entries = files.map((f) => {
      const nameBytes = encoder.encode(f.name);
      const dataBytes = typeof f.data === "string" ? encoder.encode(f.data) : f.data;
      return { nameBytes, dataBytes, crc: crc32(dataBytes) };
    });

    let totalLocal = 0;
    let totalCentral = 0;
    for (const e of entries) {
      e.offset = totalLocal;
      totalLocal += 30 + e.nameBytes.length + e.dataBytes.length;
      totalCentral += 46 + e.nameBytes.length;
    }

    const out = new Uint8Array(totalLocal + totalCentral + 22);
    let pos = 0;

    // Local file headers + file payloads
    for (const e of entries) {
      writeU32(out, pos, 0x04034b50);
      writeU16(out, pos + 4, 20);      // version needed 2.0
      writeU16(out, pos + 6, 0x0800);  // UTF-8 filename flag
      writeU16(out, pos + 8, 0);       // compression: store
      writeU16(out, pos + 10, 0);      // mod time
      writeU16(out, pos + 12, 0x5421); // mod date (valid DOS date)
      writeU32(out, pos + 14, e.crc);
      writeU32(out, pos + 18, e.dataBytes.length);
      writeU32(out, pos + 22, e.dataBytes.length);
      writeU16(out, pos + 26, e.nameBytes.length);
      writeU16(out, pos + 28, 0);
      out.set(e.nameBytes, pos + 30);
      out.set(e.dataBytes, pos + 30 + e.nameBytes.length);
      pos += 30 + e.nameBytes.length + e.dataBytes.length;
    }

    const centralOffset = pos;

    // Central directory headers
    for (const e of entries) {
      writeU32(out, pos, 0x02014b50);
      writeU16(out, pos + 4, 20);
      writeU16(out, pos + 6, 20);
      writeU16(out, pos + 8, 0x0800);
      writeU16(out, pos + 10, 0);
      writeU16(out, pos + 12, 0);
      writeU16(out, pos + 14, 0x5421);
      writeU32(out, pos + 16, e.crc);
      writeU32(out, pos + 20, e.dataBytes.length);
      writeU32(out, pos + 24, e.dataBytes.length);
      writeU16(out, pos + 28, e.nameBytes.length);
      writeU16(out, pos + 30, 0);
      writeU16(out, pos + 32, 0);
      writeU16(out, pos + 34, 0);
      writeU16(out, pos + 36, 0);
      writeU32(out, pos + 38, 0);
      writeU32(out, pos + 42, e.offset);
      out.set(e.nameBytes, pos + 46);
      pos += 46 + e.nameBytes.length;
    }

    // End of central directory record
    writeU32(out, pos, 0x06054b50);
    writeU16(out, pos + 4, 0);
    writeU16(out, pos + 6, 0);
    writeU16(out, pos + 8, entries.length);
    writeU16(out, pos + 10, entries.length);
    writeU32(out, pos + 12, totalCentral);
    writeU32(out, pos + 16, centralOffset);
    writeU16(out, pos + 20, 0);

    return out;
  }

  function escapeXml(str) {
    return String(str)
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;")
      .replace(/'/g, "&apos;");
  }

  function colLetter(colIdxZeroBased) {
    let n = colIdxZeroBased + 1;
    let s = "";
    while (n > 0) {
      const rem = (n - 1) % 26;
      s = String.fromCharCode(65 + rem) + s;
      n = Math.floor((n - 1) / 26);
    }
    return s;
  }

  function cellRef(rowOneBased, colZeroBased) {
    return `${colLetter(colZeroBased)}${rowOneBased}`;
  }

  function strCell(ref, text, styleIdx) {
    return `<c r="${ref}" t="inlineStr" s="${styleIdx}"><is><t>${escapeXml(text)}</t></is></c>`;
  }

  function numCell(ref, num, styleIdx) {
    if (num === null || num === undefined || !Number.isFinite(num)) {
      return `<c r="${ref}" s="${styleIdx}"/>`;
    }
    return `<c r="${ref}" s="${styleIdx}"><v>${Math.round(num)}</v></c>`;
  }

  function buildStylesXml() {
    return (
      `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>` +
      `<styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">` +
      `<fonts count="2">` +
      `<font><sz val="11"/><name val="Calibri"/></font>` +
      `<font><b/><sz val="11"/><name val="Calibri"/></font>` +
      `</fonts>` +
      `<fills count="5">` +
      `<fill><patternFill patternType="none"/></fill>` +
      `<fill><patternFill patternType="gray125"/></fill>` +
      `<fill><patternFill patternType="solid"><fgColor rgb="FFBDD7EE"/><bgColor indexed="64"/></patternFill></fill>` +
      `<fill><patternFill patternType="solid"><fgColor rgb="FFF2F2F2"/><bgColor indexed="64"/></patternFill></fill>` +
      `<fill><patternFill patternType="solid"><fgColor rgb="FFFFFF00"/><bgColor indexed="64"/></patternFill></fill>` +
      `</fills>` +
      `<borders count="2">` +
      `<border><left/><right/><top/><bottom/><diagonal/></border>` +
      `<border><left style="thin"/><right style="thin"/><top style="thin"/><bottom style="thin"/><diagonal/></border>` +
      `</borders>` +
      `<cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs>` +
      `<cellXfs count="6">` +
      `<xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/>` +
      `<xf numFmtId="0" fontId="1" fillId="2" borderId="1" xfId="0" applyFont="1" applyFill="1" applyBorder="1" applyAlignment="1"><alignment horizontal="center" vertical="center"/></xf>` +
      `<xf numFmtId="0" fontId="1" fillId="3" borderId="1" xfId="0" applyFont="1" applyFill="1" applyBorder="1" applyAlignment="1"><alignment horizontal="center"/></xf>` +
      `<xf numFmtId="0" fontId="0" fillId="0" borderId="1" xfId="0" applyBorder="1" applyAlignment="1"><alignment horizontal="center"/></xf>` +
      `<xf numFmtId="0" fontId="0" fillId="4" borderId="1" xfId="0" applyFill="1" applyBorder="1" applyAlignment="1"><alignment horizontal="center"/></xf>` +
      `<xf numFmtId="3" fontId="0" fillId="0" borderId="1" xfId="0" applyNumberFormat="1" applyBorder="1" applyAlignment="1"><alignment horizontal="right"/></xf>` +
      `</cellXfs>` +
      `<cellStyles count="1"><cellStyle name="Normal" xfId="0" builtinId="0"/></cellStyles>` +
      `</styleSheet>`
    );
  }

  function buildSheetXml(config, store) {
    const GF = root.GFExporter || (typeof require === "function" ? require("./shared.js") : null);
    const cfg = config || GF.DEFAULT_CONFIG;
    const dates = GF.getDateRange(cfg.startDate, cfg.endDate);
    const colHeaders = ["Ngày", "Thứ", ...cfg.airlines.map((a) => a.label)];
    const tableWidth = colHeaders.length;

    const colsXml = [];
    const merges = [];
    const row1Cells = [];
    const row2Cells = [];

    for (let idx = 0; idx < cfg.routes.length; idx++) {
      const route = cfg.routes[idx];
      const c0 = idx * (tableWidth + 1);
      const title = `${route.orig} - ${route.dest}`;

      if (idx > 0) {
        const sepCol = c0; // 1-based column index of blank separator
        colsXml.push(`<col min="${sepCol}" max="${sepCol}" width="4" customWidth="1"/>`);
      }

      merges.push(`${cellRef(1, c0)}:${cellRef(1, c0 + tableWidth - 1)}`);
      row1Cells.push(strCell(cellRef(1, c0), title, 1));
      for (let j = 1; j < tableWidth; j++) {
        row1Cells.push(`<c r="${cellRef(1, c0 + j)}" s="1"/>`);
      }

      for (let j = 0; j < tableWidth; j++) {
        const colNum = c0 + j + 1;
        const width = j >= 2 ? 22 : 12;
        colsXml.push(`<col min="${colNum}" max="${colNum}" width="${width}" customWidth="1"/>`);
        row2Cells.push(strCell(cellRef(2, c0 + j), colHeaders[j], 2));
      }
    }

    const rowsXml = [
      `<row r="1">${row1Cells.join("")}</row>`,
      `<row r="2">${row2Cells.join("")}</row>`,
    ];

    for (let i = 0; i < dates.length; i++) {
      const d = dates[i];
      const rowNum = i + 3;
      const isWeekend = d.viDay === "Thứ Bảy" || d.viDay === "Chủ Nhật";
      const textStyle = isWeekend ? 4 : 3;
      const cells = [];

      for (let idx = 0; idx < cfg.routes.length; idx++) {
        const route = cfg.routes[idx];
        const c0 = idx * (tableWidth + 1);
        cells.push(strCell(cellRef(rowNum, c0), d.viDate, textStyle));
        cells.push(strCell(cellRef(rowNum, c0 + 1), d.viDay, textStyle));
        for (let aIdx = 0; aIdx < cfg.airlines.length; aIdx++) {
          const code = cfg.airlines[aIdx].code;
          const bucket = (store && store[GF.comboKey(route.orig, route.dest, code)]) || {};
          const price = bucket[d.iso];
          cells.push(numCell(cellRef(rowNum, c0 + 2 + aIdx), price, 5));
        }
      }

      rowsXml.push(`<row r="${rowNum}">${cells.join("")}</row>`);
    }

    const mergeXml = merges.length
      ? `<mergeCells count="${merges.length}">${merges.map((r) => `<mergeCell ref="${r}"/>`).join("")}</mergeCells>`
      : "";

    return (
      `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>` +
      `<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">` +
      `<cols>${colsXml.join("")}</cols>` +
      `<sheetData>${rowsXml.join("")}</sheetData>` +
      mergeXml +
      `</worksheet>`
    );
  }

  function buildXlsx(config, store) {
    const contentTypes =
      `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>` +
      `<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">` +
      `<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>` +
      `<Default Extension="xml" ContentType="application/xml"/>` +
      `<Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/>` +
      `<Override PartName="/xl/worksheets/sheet1.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>` +
      `<Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/>` +
      `</Types>`;

    const rootRels =
      `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>` +
      `<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">` +
      `<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/>` +
      `</Relationships>`;

    const workbookXml =
      `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>` +
      `<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">` +
      `<sheets><sheet name="Daily Prices" sheetId="1" r:id="rId1"/></sheets>` +
      `</workbook>`;

    const workbookRels =
      `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>` +
      `<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">` +
      `<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/>` +
      `<Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/>` +
      `</Relationships>`;

    return packZip([
      { name: "[Content_Types].xml", data: contentTypes },
      { name: "_rels/.rels", data: rootRels },
      { name: "xl/workbook.xml", data: workbookXml },
      { name: "xl/_rels/workbook.xml.rels", data: workbookRels },
      { name: "xl/styles.xml", data: buildStylesXml() },
      { name: "xl/worksheets/sheet1.xml", data: buildSheetXml(config, store) },
    ]);
  }

  function buildXlsxBase64(config, store) {
    const bytes = buildXlsx(config, store);
    if (typeof Buffer !== "undefined" && typeof btoa !== "function") {
      return Buffer.from(bytes).toString("base64");
    }
    let bin = "";
    const chunkSize = 0x8000;
    for (let i = 0; i < bytes.length; i += chunkSize) {
      bin += String.fromCharCode.apply(null, bytes.subarray(i, i + chunkSize));
    }
    return btoa(bin);
  }

  function getXlsxFilename(config) {
    const GF = root.GFExporter || (typeof require === "function" ? require("./shared.js") : null);
    const cfg = config || GF.DEFAULT_CONFIG;
    const routes = Array.isArray(cfg.routes) ? cfg.routes : [];
    let prefix = "flights";
    if (routes.length === 1) {
      prefix = `${routes[0].orig}-${routes[0].dest}`;
    } else if (routes.length === 2) {
      prefix = `${routes[0].orig}-${routes[0].dest}_${routes[1].orig}-${routes[1].dest}`;
    } else if (routes.length > 2) {
      prefix = `flights_${routes.length}routes`;
    }
    const safePrefix = prefix.replace(/[^A-Za-z0-9_-]/g, "");
    return `${safePrefix}_daily_${cfg.startDate}_${cfg.endDate}.xlsx`;
  }

  const api = {
    buildXlsx,
    buildXlsxBase64,
    getXlsxFilename,
  };

  root.GFXlsx = api;
  if (typeof module !== "undefined" && module.exports) {
    module.exports = api;
  }
})(typeof globalThis !== "undefined" ? globalThis : self);
