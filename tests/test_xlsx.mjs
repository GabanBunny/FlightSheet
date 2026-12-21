import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";

const require = createRequire(import.meta.url);
const __dirname = path.dirname(fileURLToPath(import.meta.url));
const extDir = path.resolve(__dirname, "..");

const GF = require(path.join(extDir, "shared.js"));
const GFXlsx = require(path.join(extDir, "xlsx.js"));

// 1. Dynamic filename for 1, 2, and 3+ routes
assert.equal(
  GFXlsx.getXlsxFilename(GF.DEFAULT_CONFIG),
  "DAD-HKG_HKG-DAD_daily_2027-04-01_2027-06-30.xlsx"
);
assert.equal(
  GFXlsx.getXlsxFilename({
    ...GF.DEFAULT_CONFIG,
    routes: [{ orig: "SGN", dest: "NRT" }],
  }),
  "SGN-NRT_daily_2027-04-01_2027-06-30.xlsx"
);
assert.equal(
  GFXlsx.getXlsxFilename({
    ...GF.DEFAULT_CONFIG,
    routes: [
      { orig: "DAD", dest: "HKG" },
      { orig: "SGN", dest: "HKG" },
      { orig: "HAN", dest: "BKK" },
    ],
  }),
  "flights_3routes_daily_2027-04-01_2027-06-30.xlsx"
);

// 2. Binary ZIP header & base64 round-trip
const sampleStore = {
  "DAD-HKG-UO": {
    "2027-04-01": 2450000,
    "2027-04-03": 3100000,
    "2027-06-30": 2890000,
  },
  "DAD-HKG-HX": {
    "2027-04-04": 4200000,
  },
  "HKG-DAD-UO": {
    "2027-04-01": 2150000,
  },
  "HKG-DAD-HX": {
    "2027-06-30": 3950000,
  },
};

const bytes = GFXlsx.buildXlsx(GF.DEFAULT_CONFIG, sampleStore);
assert(bytes instanceof Uint8Array, "buildXlsx must return Uint8Array");
assert.deepEqual(Array.from(bytes.subarray(0, 4)), [0x50, 0x4b, 0x03, 0x04], "ZIP magic bytes");

const b64 = GFXlsx.buildXlsxBase64(GF.DEFAULT_CONFIG, sampleStore);
assert.deepEqual(Buffer.from(b64, "base64"), Buffer.from(bytes), "base64 round-trip mismatch");

// 3. Verify ZIP integrity, XML structure, Vietnamese UTF-8, styles, merged cells, and XML escaping via Python
const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "gf-xlsx-test-"));
try {
  const xlsxPath = path.join(tmpDir, "daily.xlsx");
  fs.writeFileSync(xlsxPath, bytes);

  // Also test XML escaping in airline label
  const customCfg = {
    ...GF.DEFAULT_CONFIG,
    startDate: "2027-04-01",
    endDate: "2027-04-04",
    airlines: [
      { code: "UO", shortName: "A & B", label: "A & B <VND>" },
      { code: "HX", shortName: "HX", label: 'Hong Kong "HX" > 0' },
    ],
  };
  const escapedPath = path.join(tmpDir, "escaped.xlsx");
  fs.writeFileSync(escapedPath, GFXlsx.buildXlsx(customCfg, sampleStore));

  // Single route + All Airlines (1 airline column -> A1:C1 merge, no separator col)
  const singleCfg = {
    ...GF.DEFAULT_CONFIG,
    startDate: "2027-04-01",
    endDate: "2027-04-03",
    routes: [{ orig: "SGN", dest: "NRT" }],
    airlines: [{ code: "", shortName: "All airlines", label: "All Airlines (VND)" }],
  };
  const singleStore = {
    [GF.comboKey("SGN", "NRT", "")]: { "2027-04-01": 5200000 },
  };
  const singlePath = path.join(tmpDir, "single.xlsx");
  fs.writeFileSync(singlePath, GFXlsx.buildXlsx(singleCfg, singleStore));

  // 3 routes side-by-side (A1:D1, F1:I1, K1:N1)
  const multiCfg = {
    ...GF.DEFAULT_CONFIG,
    startDate: "2027-04-01",
    endDate: "2027-04-02",
    routes: [
      { orig: "DAD", dest: "HKG" },
      { orig: "SGN", dest: "HKG" },
      { orig: "HAN", dest: "BKK" },
    ],
  };
  const multiPath = path.join(tmpDir, "multi.xlsx");
  fs.writeFileSync(multiPath, GFXlsx.buildXlsx(multiCfg, sampleStore));

  const pyCheck = `
import sys, zipfile, xml.etree.ElementTree as ET

xlsx_path, escaped_path, single_path, multi_path = sys.argv[1:5]

for p in (xlsx_path, escaped_path, single_path, multi_path):
    with zipfile.ZipFile(p, "r") as zf:
        assert zf.testzip() is None, f"Corrupt ZIP: {p}"
        for name in zf.namelist():
            if name.endswith(".xml") or name.endswith(".rels"):
                ET.fromstring(zf.read(name))

with zipfile.ZipFile(xlsx_path, "r") as zf:
    ns = {"s": "http://schemas.openxmlformats.org/spreadsheetml/2006/main"}
    wb = ET.fromstring(zf.read("xl/workbook.xml"))
    sheets = wb.findall(".//s:sheet", ns)
    assert [s.attrib["name"] for s in sheets] == ["Daily Prices"]

    styles = ET.fromstring(zf.read("xl/styles.xml"))
    fills = [f.attrib.get("rgb") for f in styles.findall(".//s:fgColor", ns)]
    assert "FFBDD7EE" in fills, fills
    assert "FFF2F2F2" in fills, fills
    assert "FFFFFF00" in fills, fills
    xfs = styles.findall("./s:cellXfs/s:xf", ns)
    assert any(xf.attrib.get("numFmtId") == "3" for xf in xfs), "missing #,##0 numFmtId=3"

    sheet = ET.fromstring(zf.read("xl/worksheets/sheet1.xml"))
    merges = {m.attrib["ref"] for m in sheet.findall(".//s:mergeCell", ns)}
    assert "A1:D1" in merges and "F1:I1" in merges, merges

    cols = sheet.findall(".//s:col", ns)
    col_widths = {int(c.attrib["min"]): float(c.attrib["width"]) for c in cols}
    assert col_widths[1] == 12 and col_widths[2] == 12
    assert col_widths[3] == 22 and col_widths[4] == 22
    assert col_widths[6] == 12 and col_widths[7] == 12
    assert col_widths[8] == 22 and col_widths[9] == 22

    cells = {}
    for c in sheet.findall(".//s:c", ns):
        ref = c.attrib["r"]
        style = c.attrib.get("s")
        t = c.attrib.get("t")
        if t == "inlineStr":
            text_el = c.find("./s:is/s:t", ns)
            val = text_el.text if text_el is not None else ""
        else:
            v_el = c.find("./s:v", ns)
            val = v_el.text if v_el is not None else None
        cells[ref] = (val, style, t)

    assert cells["A1"][0] == "DAD - HKG" and cells["A1"][1] == "1"
    assert cells["F1"][0] == "HKG - DAD" and cells["F1"][1] == "1"
    assert cells["A2"][0] == "Ngày" and cells["A2"][1] == "2"
    assert cells["B2"][0] == "Thứ" and cells["B2"][1] == "2"
    assert cells["C2"][0] == "Hong Kong Express (VND)" and cells["C2"][1] == "2"

    # Row 3 = 1/4/2027 (Thứ Năm - weekday)
    assert cells["A3"] == ("1/4/2027", "3", "inlineStr")
    assert cells["B3"] == ("Thứ Năm", "3", "inlineStr")
    assert cells["C3"] == ("2450000", "5", None)
    assert cells["D3"] == (None, "5", None)  # empty styled cell, never 0 or NaN
    assert cells["H3"] == ("2150000", "5", None)

    # Row 5 = 3/4/2027 (Thứ Bảy - weekend yellow style 4), Row 6 = 4/4/2027 (Chủ Nhật)
    assert cells["A5"] == ("3/4/2027", "4", "inlineStr")
    assert cells["B5"] == ("Thứ Bảy", "4", "inlineStr")
    assert cells["C5"] == ("3100000", "5", None)
    assert cells["A6"] == ("4/4/2027", "4", "inlineStr")
    assert cells["B6"] == ("Chủ Nhật", "4", "inlineStr")
    assert cells["D6"] == ("4200000", "5", None)

    # Last row = Row 93 = 30/6/2027
    assert cells["A93"][0] == "30/6/2027"
    assert cells["C93"] == ("2890000", "5", None)
    assert cells["I93"] == ("3950000", "5", None)

with zipfile.ZipFile(escaped_path, "r") as zf:
    ns = {"s": "http://schemas.openxmlformats.org/spreadsheetml/2006/main"}
    sheet = ET.fromstring(zf.read("xl/worksheets/sheet1.xml"))
    c2 = sheet.find(".//s:c[@r='C2']/s:is/s:t", ns)
    d2 = sheet.find(".//s:c[@r='D2']/s:is/s:t", ns)
    assert c2.text == "A & B <VND>", c2.text
    assert d2.text == 'Hong Kong "HX" > 0', d2.text

# Strict zero-warning verification via openpyxl and pandas.read_excel
import warnings, openpyxl, pandas as pd
with warnings.catch_warnings():
    warnings.simplefilter("error")
    wb_ox = openpyxl.load_workbook(xlsx_path)
    assert wb_ox.sheetnames == ["Daily Prices"]
    ws_ox = wb_ox["Daily Prices"]
    assert ws_ox["A1"].value == "DAD - HKG"
    assert ws_ox["C3"].value == 2450000
    assert ws_ox["D3"].value is None
    df_pd = pd.read_excel(xlsx_path, sheet_name="Daily Prices", header=1)
    assert df_pd.loc[0, "Ngày"] == "1/4/2027"
    assert df_pd.loc[0, "Hong Kong Express (VND)"] == 2450000
    assert pd.isna(df_pd.loc[0, "Hong Kong Airlines (VND)"])

    # Single route + all airlines verification
    wb_s = openpyxl.load_workbook(single_path)
    ws_s = wb_s["Daily Prices"]
    assert {str(r) for r in ws_s.merged_cells.ranges} == {"A1:C1"}
    assert ws_s["A1"].value == "SGN - NRT"
    assert ws_s["C2"].value == "All Airlines (VND)"
    assert ws_s["C3"].value == 5200000

    # 3-route layout verification
    wb_m = openpyxl.load_workbook(multi_path)
    ws_m = wb_m["Daily Prices"]
    assert {str(r) for r in ws_m.merged_cells.ranges} == {"A1:D1", "F1:I1", "K1:N1"}
    assert ws_m["K1"].value == "HAN - BKK"

print("PYTHON XLSX VERIFICATION OK")
`;

  const out = execFileSync("python", ["-c", pyCheck, xlsxPath, escapedPath, singlePath, multiPath], {
    encoding: "utf8",
  });
  assert(out.includes("PYTHON XLSX VERIFICATION OK"), out);
} finally {
  fs.rmSync(tmpDir, { recursive: true, force: true });
}

console.log("ALL XLSX TESTS PASSED!");
