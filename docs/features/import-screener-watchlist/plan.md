---
title: "Import Screened Companies to Watchlist"
status: implemented
kind: plan
---

# Import Screened Companies to Watchlist

## 🎯 Scope

Provides a mechanism for users to manually trigger the import of screened companies from a webpage into their watchlist. The action is triggered via an **"Import into Watchlist"** button located in the **Watchlist Import** tab of the extension's side panel UI. When clicked:

1. The extension checks if the active tab's URL matches `SCREENER_SCREEN_URL_PATTERN`.
2. If it does not match, the extension shows an informative message: "This feature is designed to work only on URLs matching the `https://www.screener.in/screens/*` pattern."
3. If it matches, the side panel script requests the Background Service Worker to orchestrate the import, passing the `watchlistImportEndpoint`, target `watchlistId`, and chosen action (append or overwrite).
4. The Background Service Worker runs a DOM scanner query on the active tab for target `tr[data-row-company-id]` table rows to extract company symbols, combines the storage-cached `companionBaseUrl` and `watchlistImportEndpoint` settings into `fullImportUrl`, and completes both stock validation and database commits in a single bulk API request (`POST fullImportUrl`) before notifying the side panel.

**Repeated Values:**

- `companionBaseUrl`: The base URL of the server hosting the companion app's APIs (configured in the existing options UI settings).
- `watchlistImportEndpoint`: The relative URL path for the watchlist import endpoint (default: `/api/portfolio-watchlist/import-from-screener`).
- `fullImportUrl`: The constructed destination address for the API request: `companionBaseUrl + watchlistImportEndpoint`.
- `SCREENER_SCREEN_URL_PATTERN`: The URL pattern matching Screener screens: `https://www.screener.in/screens/*`.

**In scope:**

- A **tabbed side panel UI** with two tabs: **HTML → MD** and **Watchlist Import**. Each tab contains its own heading, description, and feature content. On panel load, the active tab auto-selects based on the current page URL: if it matches `SCREENER_SCREEN_URL_PATTERN`, the **Watchlist Import** tab opens by default; otherwise, the **HTML → MD** tab opens.
- Exposing a configurable input text field for `watchlistImportEndpoint` directly inside the Watchlist Import tab (under a collapsible settings `<details>` container, defaulting to `/api/portfolio-watchlist/import-from-screener`).
- An "Import into Watchlist" action button inside the Watchlist Import tab panel.
- URL-validation check that alerts the user if the active tab is not a matching Screener screen URL.
- Visual DOM selector parser running in the active tab to scrape company tickers/symbols specifically from target `tr` rows under the query chain `body > main > div.card.card-large > div.responsive-holder.fill-card-width > table > tbody > tr` that carry the `data-row-company-id` attribute.
- A **Target Watchlist** `<select>` dropdown in the Watchlist Import tab populated from `GET /api/nse/watchlists`, remembering the last-selected `watchlistId` in extension storage, plus an inline **"+ New watchlist..."** option (`POST /api/nse/watchlists`).
- A toggle/radio selection option in the Watchlist Import tab letting the user choose between appending to or overwriting the selected watchlist *before* initiating the action.
- An optional **"Only import stocks where Public Holding reduced"** checkbox (`filterPublicHoldingReduced`, persisted in `chrome.storage.sync`) with a nested **"Include newly-listed stocks (< 2 quarters)"** sub-option (`includeNewlyListedStocks`). When enabled, the service worker skips purely numeric BSE-only codes (`/^\d+$/`) locally, checks each remaining company's Screener page sequentially (`850ms` interval, 30-min in-memory cache, `429` retry/backoff, fail-fast on persistent `429`/timeout), parses the `Public` row in `#shareholding`, and imports stocks where `latestPublic < previousPublic` (plus `< 2`-quarter stocks when `includeNewlyListedStocks` is enabled), listing excluded rows as `Public holding ↑: <prev>% → <latest>%` (or `=` when unchanged) and `New listing (<2 qtrs)` in scraped order.
- Single unified API call (`POST fullImportUrl`) triggered by the Background Service Worker executing both validation and import actions on the server.
- Toast notifications for reporting the success or failure of the import run.

**Non-goals:**

- Automatic background detection of the Screener webpage without manual trigger.
- Direct local database queries from the Chrome extension (must go through the portfolio application APIs).
- Support for BSE-only tickers or unlisted tickers.

---

## 🏗️ Design

### End-to-End Import Flow

```mermaid
sequenceDiagram
  participant U as User
  participant SP as Side Panel Script
  participant SW as Background Service Worker
  participant T as Active Screener Tab
  participant API as Portfolio Express API
  participant DB as SQLite DB

  U->>SP: Open side panel
  SP->>SP: loadInitialState() — resolve active tab URL
  alt URL matches SCREENER_SCREEN_URL_PATTERN
    SP->>SP: switchTab("tab-watchlist-import")
  else URL does not match
    SP->>SP: switchTab("tab-html-markdown")
  end
  U->>SP: Select Target Watchlist, Action (Append/Overwrite) & click "Import into Watchlist"
  SP->>SP: Check active tab URL
  alt URL does not match SCREENER_SCREEN_URL_PATTERN
    SP->>U: Display "Designed to work only on Screener screen pages"
  else URL matches SCREENER_SCREEN_URL_PATTERN
    SP->>SW: Request Import (payload: { watchlistImportEndpoint, action, watchlistId })
    SW->>T: executeScript(screenerScanner)
    T->>T: Query Selector: body > main > div.card.card-large > div.responsive-holder.fill-card-width > table > tbody > tr[data-row-company-id]
    T->>T: Extract symbols from /company/{SYMBOL}/ URL links
    T-->>SW: Return extracted symbols list
    SW->>SW: Load companionBaseUrl from storage
    SW->>SW: Construct fullImportUrl = base_url + endpoint_url
    SW->>API: POST fullImportUrl (payload: { symbols: [...], action: 'append'|'overwrite', watchlistId })
    API->>DB: Query nse_securities to filter valid NSE symbols
    DB-->>API: Return valid NSE stocks
    alt action is Overwrite
      API->>DB: DELETE FROM watchlist_stocks WHERE watchlist_id = ?
    end
    API->>DB: INSERT INTO watchlist_stocks (id, watchlist_id, symbol, company_name, added_at)
    DB-->>API: Completion status
    API-->>SW: 200 OK (returns { watchlistId, watchlistName, added: [...], duplicates: [...], invalid: [...] })
    SW-->>SP: Send completion payload { ok: true, importedCount, skippedCount, duplicatesCount, added, duplicates, invalid, symbols }
    SP->>U: Display status counts & render interactive result details table in UI (#import-results-container)
    SW->>SW: Trigger chrome.notifications (Toast with "Watchlist Import" context)
  end
```

---

## 📋 Implementation Map

### Chrome Extension (Chromium Utilities)

| Path | Action | Purpose |
| ------ | -------- | --------- |
| `manifest.json` | **modified** | Added `https://www.screener.in/*` to `host_permissions` so the service worker can fetch company `#shareholding` pages. |
| `src/core/storage.js` | **modified** | Update default settings object to include `watchlistImportEndpoint`, `selectedWatchlistId`, `filterPublicHoldingReduced`, and `includeNewlyListedStocks`. |
| `src/core/companion-api.js` | **modified** | Update `readResponseErrorDetail()` to extract `<title>` from HTML error pages (e.g. `502 - Bad Gateway`) instead of exposing raw HTML/CSS. |
| `src/core/screener-shareholding.js` | **added** | Pure HTML parser (`parsePublicHoldingHistory`) that extracts the `Public` row from Screener.in's `#shareholding` section and compares the latest two quarters. |
| `src/content-scripts/screener-scanner.js` | **added** | Content script that queries `body > main > div.card.card-large > div.responsive-holder.fill-card-width > table > tbody > tr[data-row-company-id]` to extract `{ symbol, href }` pairs in scraped order. Exposed as `window.__SCREENER_SCAN`. |
| `src/background/service-worker.js` | **modified** | Added `fetchCompanionJson()` helper, `get-watchlists` (`GET /api/nse/watchlists`), `create-watchlist` (`POST /api/nse/watchlists`), and sequential `filterByPublicHoldingReduced()` (`850ms` interval, 30-min cache, `429` backoff/retry, fail-fast on persistent `429`/timeout, skipping numeric BSE-only codes locally); updated `import-watchlist` to send `watchlistId` and return `watchlistName`, `excluded`, `insufficientHistory`, `checkFailed`, and `publicHoldingBySymbol`. |
| `src/app/sidepanel/sidepanel.html` | **modified** | Restructured into a **tabbed layout** (`HTML → MD` and `Watchlist Import`). Added the **Target Watchlist** `<select>` dropdown, refresh (`↻`) button, inline `#new-watchlist-row` creation controls, append/overwrite radio options, `"Only import stocks where Public Holding reduced"` checkbox, "Import into Watchlist" button, collapsible `<details>` endpoint setting, status area, and `#import-results-container`. |
| `src/app/sidepanel/sidepanel.js` | **modified** | Added `switchTab()`, `loadWatchlists()`, inline watchlist creation (`handleCreateWatchlist()`), persisted `selectedWatchlistId` and `filterPublicHoldingReduced`, stale-error clearing on retry, `handleWatchlistImport()`, and `renderImportResults()` (including `Public holding ↑: <prev>% → <latest>%` and `Public Hold N/A` statuses). |
| `src/app/sidepanel/sidepanel.css` | **modified** | Added styles for `.tabs-header`, `.tab-button`, `.tab-panel`, `.watchlist-section`, `.watchlist-target-group`, `.watchlist-select-row`, `.new-watchlist-row`, `.watchlist-controls`, `.radio-group`, `.watchlist-settings`, `.watchlist-status`, and `.import-table`. |

### Watchlist Application (shagun-agent)

| Path | Action | Purpose |
| ------ | -------- | --------- |
| `server/db/stocks.js` | **modified** | Implement `importWatchlistFromScreener(symbols, action, watchlistId)`, which resolves the target watchlist (or default), preloads existing symbols into a `Set` for `O(1)` duplicate checks, clears `watchlist_stocks` for that `watchlistId` (on overwrite), inserts valid NSE stocks, and returns `{ watchlistId, watchlistName, added, duplicates, invalid, importedCount, skippedCount }` inside a SQLite transaction. |
| `server/routes/nseStocksRoute.js` | **modified** | Expose and export a named route controller function `importFromScreener(req, res)` that validates target payload structure (including optional `watchlistId`) and delegates to the database controller. |
| `server/server.js` | **modified** | Import `importFromScreener` from the stocks route file and register `POST /api/portfolio-watchlist/import-from-screener` on the Express API router. |
| `src/app/(tabs)/portfolio-watchlist.tsx` | **modified** | Refresh named watchlists via `fetchWatchlists()` when switching to the `Watchlists` tab or when the browser tab regains focus/visibility. |

---

## 🔑 Key Decisions

| Decision | Choice | Trade-off / Why not the alternative |
| ---------- | -------- | -------------------------------------- |
| **Side Panel Layout** | Tabbed UI with auto-selection based on active tab URL | **Alternative:** Single-pane layout with both features vertically stacked, separated by an `<hr>` divider.<br>**Why not:** Tabs cleanly isolate features, reduce visual clutter, and the auto-tab-selection provides natural context — if the user is on a Screener page, the Watchlist tab opens automatically; otherwise, the HTML→MD tab takes precedence. |
| **API Endpoints Construction** | Expose user-configurable relative `watchlistImportEndpoint` settings input inside a details drawer in the Watchlist Import tab | **Alternative:** Expose the relative endpoint path on the main extensions options screen.<br>**Why not:** The relative URL setting governs features isolation, only altering the watchlist import action; putting it inside the tab's collapsible settings keeps config details contextual and options neat. |
| **POST Request Executor** | Execute the import POST fetch call from the Background Service Worker | **Alternative:** Launch the POST fetch request directly from sidepanel.js.<br>**Why not:** Exiting or closing the Chrome side panel element mid-process would kill the fetch script execution. Offloading to the background worker guarantees completion, permits keep-alive resets, and lets background toast announcements execute continuously. |
| **Consolidated API Endpoint** | Single atomic endpoint route (`fullImportUrl`) | **Alternative:** Making independent verify and import API calls.<br>**Why not:** Reduces network request round-trips, avoids client-side complexity, and ensures that validation and database modifications happen in a single transaction context. |
| **Locator Parsing Precision** | Query rows matching custom table chain selector with `[data-row-company-id]` | **Alternative:** Parsing all anchor links on the page.<br>**Why not:** Limits extraction to the screener results table only, avoiding links in headers, sidebars, charts, or other page widgets. |
| **User Prompting Method** | In-panel Radio selection elements | **Alternative:** standard Browser dialog (`window.confirm`).<br>**Why not:** A side-panel option maintains a fluid sidebar experience and allows displaying stock stats dynamically without interrupting the workflow. |

---

## 📚 References

- [Companion Watchlist Import Plan](D:\Tutorials\Javascript\shagun-agent\docs\import-screener-watchlist\plan.md)
