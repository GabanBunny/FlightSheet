# FlightSheet — Flight Calendar to Excel

A zero-dependency **Brave / Chromium (Manifest V3)** extension that captures daily Google Flights calendar prices in one click and downloads a ready-to-use styled Excel (`.xlsx`) workbook — no API key, no signup, and no Python required.

---

## Features

- **1-Click Export:** Opens a single visible tab, walks through each configured route and airline sequentially, opens the Departure calendar, steps across your date range, and downloads the `.xlsx` automatically.
- **Single or Multi-Route Dropdowns:** Pick airports from grouped **Vietnam** and **International** dropdown lists (or type any custom 3-letter IATA code) — run a single route (`SGN → DAD`), a round-trip pair (`DAD ↔ HKG`), or multiple routes side by side in one sheet.
- **One-Click Airline Picker:** Click **All Airlines** (cheapest across every carrier) or pick individual airlines like **Vietnam Airlines (`VN`)**, **Vietjet Air (`VJ`)**, **Bamboo (`QH`)**, **Vietravel (`VU`)**, **HK Express (`UO`)**, **HK Airlines (`HX`)**, plus an optional box for any other IATA code.
- **Styled Excel Output (`.xlsx`):**
  - Single worksheet named `Daily Prices` with side-by-side tables per route
  - Blue merged route banners (`#BDD7EE`) and gray bold headers (`#F2F2F2`)
  - Vietnamese weekdays (`Thứ Hai` – `Chủ Nhật`) with yellow weekend highlights (`#FFFF00` on `Thứ Bảy` & `Chủ Nhật`)
  - Right-aligned `#,##0` VND number formatting and bordered empty cells for dates with no flights
- **Safe & Transparent:** Passively reads calendar responses from your own Brave session. If Google ever shows a verification/CAPTCHA screen, FlightSheet pauses immediately so you can complete it yourself and click **Resume Export**.

---

## Installation (Brave / Chrome / Edge)

1. Download or clone this repository (`git clone https://github.com/GabanBunny/FlightSheet.git`).
2. Open **`brave://extensions`** in Brave (or `chrome://extensions` in Chrome).
3. Enable **Developer mode** (top-right toggle).
4. Click **Load unpacked** and select the cloned **`FlightSheet`** folder.
5. *(Recommended)* Click the puzzle-piece icon in Brave's toolbar and **pin FlightSheet** for quick access.

> **Updating after changes:** Return to `brave://extensions` and click the **Reload** icon on **FlightSheet — Flight Calendar to Excel**.

---

## How to Use

1. **Open the FlightSheet popup** from Brave's toolbar.
2. **Pick your routes** from the **From → To** airport dropdowns (grouped into **Vietnam** and **International**, with an **Other (type code)...** option at the bottom):
   - **Single route:** Keep 1 row (e.g. `Ho Chi Minh City (SGN) → Da Nang (DAD)`) and remove extras with `×`.
   - **Round-trip pair:** Pick row 1, then click **`⇄ Return`** to add the reverse direction automatically.
   - **Multi-route:** Click **`+ Add`** to add as many routes as you want.
3. **Pick airlines:**
   - Click **All Airlines** for the cheapest fare across every airline, or click one or more airline pills (e.g. **Vietnam Airlines (VN)**, **Vietjet Air (VJ)**, **HK Express (UO)**).
   - Need another airline? Type its 2-letter code in the optional **Other airline codes** box.
4. **Pick dates & stops:**
   - Set **Start** and **End** dates (default: `2027-04-01` to `2027-06-30`).
   - Check **Nonstop only** for direct flights only, or uncheck to include connecting flights.
5. **Click `Run 1-Click Export (.xlsx)`:**
   - Brave opens one tab and steps through each route/airline automatically while showing live progress in the bottom-right **FlightSheet** widget.
   - Leave the tab open until it finishes (usually ~15–45 seconds depending on the number of routes and months).
   - When finished, Brave automatically saves the styled `.xlsx` to your Downloads folder.

### Output Filenames

| Routes Configured | Downloaded Filename |
|---|---|
| 1 route (`SGN → NRT`) | `SGN-NRT_daily_<start>_<end>.xlsx` |
| 2 routes (`DAD → HKG`, `HKG → DAD`) | `DAD-HKG_HKG-DAD_daily_<start>_<end>.xlsx` |
| 3+ routes | `flights_<N>routes_daily_<start>_<end>.xlsx` |

*(If an older file with the same name is open in Excel, Brave automatically saves a numbered copy so downloads aren't blocked.)*

---

## Controls During a Run

- **Stop:** Cancels the active 1-click run immediately (available in both the popup and bottom-right widget).
- **Resume Export:** Appears if Google showed a verification/CAPTCHA page — solve it in the tab, then click **Resume Export** to continue from the same route.
- **Download .xlsx:** Exports whatever prices have been captured so far (useful if you stopped early).
- **Clear:** Resets captured prices, progress, and logs.

---

## Troubleshooting

- **An airline shows `0/91` days captured:** Google Flights currently has no published fares for that airline/date range/stop filter (common for far-future seasonal schedules). Try an earlier date range or uncheck **Nonstop only** to verify.
- **Paused on Google verification (`/sorry`):** Complete the verification in the visible Google Flights tab, then click **Resume Export**.
- **Something unexpected happened:** Open the FlightSheet popup, expand **Debug Log** at the bottom, and click **Copy Log** to inspect each step and network capture.

---

## Files Overview

| File | Purpose |
|---|---|
| `manifest.json` | Extension permissions (`storage`, `downloads`, `tabs`) and script wiring |
| `shared.js` | Google Flights `?tfs=` URL builder, `GetCalendarPicker`/`GetCalendarGraph` parser, route/airline validation |
| `xlsx.js` | Zero-dependency OpenXML + ZIP `.xlsx` workbook builder |
| `capture_main.js` | Passive `fetch`/`XMLHttpRequest` observer for Google Flights calendar responses |
| `bridge.js` | Single-tab calendar stepper, CAPTCHA detector, and floating progress widget |
| `background.js` | Serialized state machine, tab lifecycle handling, and `.xlsx` downloads |
| `popup.html` / `popup.css` / `popup.js` | Toolbar popup UI |
| `tests/test_xlsx.mjs`, `tests/test_runner.mjs` | Automated Node + Python (`openpyxl`/`pandas`) verification tests |

### Running Tests Locally

```bash
node tests/test_xlsx.mjs
node tests/test_runner.mjs
```
