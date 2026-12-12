; (function () {
    "use strict"

    importScripts(
        "../core/constants.js",
        "../core/companion-api.js",
        "../core/screener-shareholding.js"
    )

    const DEFAULT_BASE_URL = globalThis.COMPANION_DEFAULT_BASE_URL
    const MAX_HTML_BYTES = 1024 * 1024

    // ─── Injected content ───────────────────────────────────────────

    /**
     * Inject extract.js into a tab via chrome.scripting.executeScript.
     * Returns a promise that resolves when injection completes.
     */
    async function ensureExtractInjected(tabId) {
        try {
            await chrome.scripting.executeScript({
                target: { tabId },
                files: [
                    "src/vendor/purify.min.js",
                    "src/content-scripts/extract.js"
                ]
            })
        } catch (err) {
            throw new Error(`Failed to inject extract script: ${err.message}`)
        }
    }

    // ─── Storage helpers ────────────────────────────────────────────

    async function getSettings() {
        const defaults = { companionBaseUrl: DEFAULT_BASE_URL }
        return new Promise((resolve, reject) => {
            chrome.storage.sync.get(defaults, (result) => {
                if (chrome.runtime.lastError) {
                    reject(chrome.runtime.lastError)
                } else {
                    resolve(result)
                }
            })
        })
    }

    // ─── Extraction ─────────────────────────────────────────────────

    async function extractSelectors(tabId, selectors) {
        const results = []
        for (const selector of selectors) {
            const frames = await chrome.scripting.executeScript({
                target: { tabId },
                func: (sel) => {
                    if (typeof window.__HTML_TO_MD_EXTRACT === "function") {
                        return window.__HTML_TO_MD_EXTRACT(sel)
                    }
                    return {
                        ok: false,
                        count: 0,
                        html: "",
                        error: "Extract helper not loaded."
                    }
                },
                args: [selector]
            })
            const result = frames?.[0]?.result
            if (!result || !result.ok) {
                throw new Error(
                    `Selector "${selector}": ${result?.error || "extraction failed"}`
                )
            }
            results.push(result)
        }
        return results
    }

    // ─── Service worker keep-alive ──────────────────────────────────
    // MV3 service workers are killed after ~30s of inactivity. A pending
    // fetch() that is simply waiting for a response does NOT count as
    // activity, so long-running companion calls get interrupted. Writing
    // to chrome.storage.local (or any extension API) resets the idle
    // timer, keeping the worker alive while the request waits.
    function createHeartbeat(intervalMs = 20000) {
        let timer = null
        const tick = () => {
            // Trivial write — the call itself (not the value) resets the
            // service worker idle timer. 20s < 30s leaves a safe margin.
            chrome.storage.local
                .set({ __swHeartbeat: Date.now() })
                .catch(() => { })
        }
        return {
            start() {
                if (timer) return
                tick()
                timer = setInterval(tick, intervalMs)
            },
            stop() {
                if (timer) {
                    clearInterval(timer)
                    timer = null
                }
            }
        }
    }

    // ─── POST to companion ──────────────────────────────────────────

    async function postHtmlAndGetZip(baseUrl, concatenatedHtml, pageUrl) {
        const url = `${baseUrl.replace(/\/+$/, "")}/api/html-elements-to-markdown`
        // Keep the service worker alive across a slow companion response.
        const heartbeat = createHeartbeat()
        heartbeat.start()
        try {
            const response = await fetch(url, {
                method: "POST",
                headers: { "Content-Type": "application/json; charset=utf-8" },
                // Send the source page URL so the companion can resolve relative
                // <img> src attributes (e.g. `/assets/...`) to their real origin.
                body: JSON.stringify({
                    html: concatenatedHtml,
                    url: pageUrl || null
                })
            })
            if (!response.ok) {
                const detail = await CompanionApi.readResponseErrorDetail(response)
                throw new Error(
                    detail
                        ? `Companion app returned ${response.status}: ${detail}`
                        : `Companion app returned ${response.status}`
                )
            }
            // The response is a ZIP archive (binary blob)
            const blob = await response.blob()
            return blob
        } finally {
            heartbeat.stop()
        }
    }

    // ─── Download ZIP ───────────────────────────────────────────────

    function downloadZip(blob, filename) {
        return new Promise((resolve, reject) => {
            const reader = new FileReader()
            reader.onload = async () => {
                const dataUrl = reader.result
                try {
                    const downloadId = await chrome.downloads.download({
                        url: dataUrl,
                        filename: `${filename.replace(/\.zip$/i, "")}.zip`,
                        saveAs: true
                    })
                    resolve(downloadId)
                } catch (err) {
                    reject(err)
                }
            }
            reader.onerror = () => reject(new Error("Failed to read ZIP blob"))
            reader.readAsDataURL(blob)
        })
    }

    // ─── Notifications ──────────────────────────────────────────────

    function showNotification(
        title,
        message,
        contextMessage = "HTML → Markdown"
    ) {
        const iconUrl = chrome.runtime.getURL("icons/icon128.png")
        const baseOpts = {
            type: "basic",
            title: title,
            message: message,
            contextMessage: contextMessage
        }

        // Pass a callback (not a promise) so the async image-download failure
        // from Chrome's notification internals cannot surface as an
        // "Uncaught (in promise)" rejection in the extension's error log.
        chrome.notifications.create({ ...baseOpts, iconUrl }, () => {
            if (chrome.runtime.lastError) {
                // Icon was missing/unreachable ("Unable to download all specified
                // images") — retry without an icon so the notification still shows.
                const err = chrome.runtime.lastError.message || ""
                if (/image/i.test(err)) {
                    chrome.notifications.create(baseOpts, () => { })
                }
            }
        })
    }

    const WATCHLISTS_ENDPOINT = "/api/nse/watchlists"

    async function fetchCompanionJson(path, options = {}, timeoutMs = 8000) {
        const settings = await getSettings()
        const baseUrl = (settings.companionBaseUrl || DEFAULT_BASE_URL).replace(
            /\/+$/,
            ""
        )
        const cleanPath = path.replace(/^\/+/, "")
        const response = await fetch(`${baseUrl}/${cleanPath}`, {
            ...options,
            signal: AbortSignal.timeout(timeoutMs)
        })
        if (!response.ok) {
            const detail = await CompanionApi.readResponseErrorDetail(response)
            throw new Error(
                `Server returned ${response.status}${detail ? ` — ${detail}` : ""}`
            )
        }
        return response.json()
    }

    const SCREENER_ORIGIN = "https://www.screener.in"
    const SHAREHOLDING_CONCURRENCY = 3

    async function fetchScreenerShareholdingStatus(item) {
        const candidatePaths = [item.href]
        if (item.href && item.href.includes("/consolidated/")) {
            candidatePaths.push(`/company/${item.symbol}/`)
        }

        let sawInsufficientHistory = false

        for (const path of candidatePaths) {
            if (!path) continue
            const url = path.startsWith("http")
                ? path
                : `${SCREENER_ORIGIN}${path.startsWith("/") ? "" : "/"}${path}`
            try {
                const res = await fetch(url, {
                    method: "GET",
                    credentials: "include",
                    signal: AbortSignal.timeout(10000)
                })
                if (!res.ok) continue
                const html = await res.text()
                const parsed =
                    ScreenerShareholding.parsePublicHoldingHistory(html)
                if (parsed.ok) {
                    return {
                        status: parsed.reduced ? "included" : "excluded",
                        previous: parsed.previous,
                        latest: parsed.latest
                    }
                }
                if (
                    parsed.code === "insufficient_history" ||
                    parsed.code === "missing_shareholding"
                ) {
                    sawInsufficientHistory = true
                }
            } catch (_) {
                // Try fallback path or mark failed below
            }
        }
        return {
            status: sawInsufficientHistory ? "insufficient_history" : "failed"
        }
    }

    async function filterByPublicHoldingReduced(
        items,
        { includeNewlyListedStocks = false } = {}
    ) {
        const results = new Array(items.length)
        let cursor = 0

        async function worker() {
            while (cursor < items.length) {
                const idx = cursor++
                results[idx] = await fetchScreenerShareholdingStatus(items[idx])
                if (cursor < items.length) {
                    await new Promise((r) => setTimeout(r, 80))
                }
            }
        }

        const workerCount = Math.min(SHAREHOLDING_CONCURRENCY, items.length)
        await Promise.all(Array.from({ length: workerCount }, () => worker()))

        const includedSymbols = []
        const excludedSymbols = []
        const insufficientHistorySymbols = []
        const checkFailedSymbols = []
        const publicHoldingBySymbol = {}

        items.forEach((item, idx) => {
            const res = results[idx]
            if (
                typeof res.previous === "number" &&
                typeof res.latest === "number"
            ) {
                publicHoldingBySymbol[item.symbol] = {
                    previous: res.previous,
                    latest: res.latest
                }
            }
            if (res.status === "included") {
                includedSymbols.push(item.symbol)
            } else if (res.status === "excluded") {
                excludedSymbols.push(item.symbol)
            } else if (res.status === "insufficient_history") {
                insufficientHistorySymbols.push(item.symbol)
                if (includeNewlyListedStocks) {
                    includedSymbols.push(item.symbol)
                }
            } else {
                checkFailedSymbols.push(item.symbol)
            }
        })

        return {
            includedSymbols,
            excludedSymbols,
            insufficientHistorySymbols,
            checkFailedSymbols,
            publicHoldingBySymbol
        }
    }

    function buildEmptyImportResponse({
        invalid,
        excluded = [],
        insufficientHistory = [],
        checkFailed = [],
        publicHoldingBySymbol = {},
        watchlistId = "",
        scannedCount,
        symbols
    }) {
        return {
            ok: true,
            importedCount: 0,
            skippedCount: invalid.length,
            duplicatesCount: 0,
            added: [],
            duplicates: [],
            invalid,
            excluded,
            insufficientHistory,
            checkFailed,
            publicHoldingBySymbol,
            watchlistId,
            watchlistName: "",
            scannedCount,
            matchedCount: 0,
            symbols
        }
    }

    // ─── Message handler (side panel ↔ service worker) ─────────────

    chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
        if (msg.type === "import-watchlist") {
            const doImport = async () => {
                try {
                    await chrome.scripting.executeScript({
                        target: { tabId: msg.tabId },
                        files: ["src/content-scripts/screener-scanner.js"]
                    })

                    const filterPublicHoldingReduced = Boolean(
                        msg.filterPublicHoldingReduced
                    )
                    const frames = await chrome.scripting.executeScript({
                        target: { tabId: msg.tabId },
                        func: () => {
                            if (typeof window.__SCREENER_SCAN === "function") {
                                return window.__SCREENER_SCAN()
                            }
                            return {
                                ok: false,
                                symbols: [],
                                error: "Scanner helper not loaded."
                            }
                        }
                    })

                    const scanResult = frames?.[0]?.result
                    if (!scanResult || !scanResult.ok) {
                        throw new Error(
                            scanResult?.error ||
                            "Failed to scan Screener page DOM."
                        )
                    }

                    const {
                        symbols: scannedSymbols,
                        items: scannedItems = []
                    } = scanResult
                    if (scannedSymbols.length === 0) {
                        throw new Error(
                            "No stock symbols found in the Screener table."
                        )
                    }

                    const endpoint =
                        msg.watchlistImportEndpoint ||
                        "/api/portfolio-watchlist/import-from-screener"

                    const heartbeat = createHeartbeat()
                    heartbeat.start()
                    try {
                        let symbolsToImport = scannedSymbols
                        let preInvalidSymbols = []
                        let excludedSymbols = []
                        let insufficientHistorySymbols = []
                        let checkFailedSymbols = []
                        let publicHoldingBySymbol = {}
                        const scannedCount = scannedSymbols.length
                        const includeNewlyListedStocks = Boolean(
                            msg.includeNewlyListedStocks
                        )

                        if (filterPublicHoldingReduced) {
                            const allItems =
                                scannedItems.length > 0
                                    ? scannedItems
                                    : scannedSymbols.map((s) => ({
                                          symbol: s,
                                          href: `/company/${s}/`
                                      }))
                            // BSE-only companies on Screener.in use purely numeric scrip codes
                            // (e.g. /company/543210/), whereas NSE tickers contain letters.
                            const nseItems = []
                            for (const item of allItems) {
                                if (/^\d+$/.test(item.symbol)) {
                                    preInvalidSymbols.push(item.symbol)
                                } else {
                                    nseItems.push(item)
                                }
                            }

                            if (nseItems.length === 0) {
                                sendResponse(
                                    buildEmptyImportResponse({
                                        invalid: preInvalidSymbols,
                                        watchlistId: msg.watchlistId || "",
                                        scannedCount,
                                        symbols: scannedSymbols
                                    })
                                )
                                return
                            }

                            const filtered =
                                await filterByPublicHoldingReduced(nseItems, {
                                    includeNewlyListedStocks
                                })
                            symbolsToImport = filtered.includedSymbols
                            excludedSymbols = filtered.excludedSymbols
                            insufficientHistorySymbols =
                                filtered.insufficientHistorySymbols
                            checkFailedSymbols = filtered.checkFailedSymbols
                            publicHoldingBySymbol =
                                filtered.publicHoldingBySymbol

                            if (symbolsToImport.length === 0) {
                                sendResponse(
                                    buildEmptyImportResponse({
                                        invalid: preInvalidSymbols,
                                        excluded: excludedSymbols,
                                        insufficientHistory:
                                            insufficientHistorySymbols,
                                        checkFailed: checkFailedSymbols,
                                        publicHoldingBySymbol,
                                        watchlistId: msg.watchlistId || "",
                                        scannedCount,
                                        symbols: scannedSymbols
                                    })
                                )
                                return
                            }
                        }

                        const resultData = await fetchCompanionJson(
                            endpoint,
                            {
                                method: "POST",
                                headers: {
                                    "Content-Type":
                                        "application/json; charset=utf-8"
                                },
                                body: JSON.stringify({
                                    symbols: symbolsToImport,
                                    action: msg.action,
                                    ...(msg.watchlistId
                                        ? { watchlistId: msg.watchlistId }
                                        : {})
                                })
                            },
                            15000
                        )
                        const mergedInvalid = Array.from(
                            new Set([
                                ...preInvalidSymbols,
                                ...(Array.isArray(resultData.invalid)
                                    ? resultData.invalid
                                    : [])
                            ])
                        )
                        const importedCount = Array.isArray(resultData.added)
                            ? resultData.added.length
                            : (resultData.importedCount ??
                              symbolsToImport.length)
                        const skippedCount = mergedInvalid.length
                        const duplicatesCount = Array.isArray(resultData.duplicates)
                            ? resultData.duplicates.length
                            : 0

                        showNotification(
                            "Watchlist Imported",
                            `Successfully imported ${importedCount} stock(s) (skipped ${skippedCount} non-NSE, ${duplicatesCount} duplicate(s)).`,
                            "Watchlist Import"
                        )

                        sendResponse({
                            ok: true,
                            importedCount: importedCount,
                            skippedCount: skippedCount,
                            duplicatesCount: duplicatesCount,
                            added: resultData.added || [],
                            duplicates: resultData.duplicates || [],
                            invalid: mergedInvalid,
                            excluded: excludedSymbols,
                            insufficientHistory: insufficientHistorySymbols,
                            checkFailed: checkFailedSymbols,
                            publicHoldingBySymbol,
                            watchlistId:
                                resultData.watchlistId || msg.watchlistId || "",
                            watchlistName: resultData.watchlistName || "",
                            scannedCount: scannedCount,
                            matchedCount: symbolsToImport.length,
                            symbols: scannedSymbols
                        })
                    } finally {
                        heartbeat.stop()
                    }
                } catch (err) {
                    showNotification(
                        "Import Failed",
                        err.message,
                        "Watchlist Import"
                    )
                    sendResponse({ ok: false, error: err.message })
                }
            }

            doImport()
            return true
        }

        if (msg.type === "get-watchlists") {
            fetchCompanionJson(WATCHLISTS_ENDPOINT, { method: "GET" })
                .then((watchlists) => sendResponse({ ok: true, watchlists }))
                .catch((err) => sendResponse({ ok: false, error: err.message }))
            return true
        }

        if (msg.type === "create-watchlist") {
            fetchCompanionJson(WATCHLISTS_ENDPOINT, {
                method: "POST",
                headers: { "Content-Type": "application/json; charset=utf-8" },
                body: JSON.stringify({ name: msg.name })
            })
                .then((watchlist) => sendResponse({ ok: true, watchlist }))
                .catch((err) => sendResponse({ ok: false, error: err.message }))
            return true
        }

        // Probe a tab to check if we have injection permission
        if (msg.type === "check-permission") {
            chrome.scripting
                .executeScript({
                    target: { tabId: msg.tabId },
                    func: () => true
                })
                .then(() => sendResponse({ ok: true }))
                .catch((err) => {
                    if (/cannot access/i.test(err.message)) {
                        sendResponse({ ok: false, needsPermission: true })
                    } else {
                        sendResponse({ ok: false, error: err.message })
                    }
                })
            return true
        }

        // Resolve the active tab (service worker has activeTab access).
        // Scope the query to the side panel's own window when provided, so the
        // filename reflects the tab the user actually opened the panel in
        // (rather than whatever window was last focused).
        if (msg.type === "resolve-tab") {
            const query = Number.isInteger(msg.windowId)
                ? { active: true, windowId: msg.windowId }
                : { active: true, lastFocusedWindow: true }
            chrome.tabs
                .query(query)
                .then((tabs) => {
                    if (tabs.length > 0) {
                        sendResponse({
                            tabId: tabs[0].id,
                            title: tabs[0].title || "page",
                            // `url` is available here under the same activeTab /
                            // host-permission gating that already gives us `title`.
                            url: tabs[0].url
                        })
                    } else {
                        sendResponse({ error: "No active tab found." })
                    }
                })
                .catch((err) => sendResponse({ error: err.message }))
            return true // keep channel open for async response
        }

        // Inject picker.js into a tab and start the picker UI
        if (msg.type === "inject-picker") {
            chrome.scripting
                .executeScript({
                    target: { tabId: msg.tabId },
                    files: ["src/content-scripts/picker.js"]
                })
                .then(() =>
                    chrome.tabs.sendMessage(msg.tabId, {
                        type: "html-markdown-picker-start"
                    })
                )
                .then(() => sendResponse({ ok: true }))
                .catch((err) => {
                    if (/cannot access/i.test(err.message)) {
                        sendResponse({
                            error: err.message,
                            needsPermission: true
                        })
                    } else {
                        sendResponse({ error: err.message })
                    }
                })
            return true
        }

        // Validate a selector by injecting extract.js and running it
        if (msg.type === "validate-selector") {
            const doValidate = () =>
                chrome.scripting.executeScript({
                    target: { tabId: msg.tabId },
                    func: (sel) => {
                        if (typeof window.__HTML_TO_MD_EXTRACT === "function") {
                            return window.__HTML_TO_MD_EXTRACT(sel)
                        }
                        return {
                            ok: false,
                            count: 0,
                            html: "",
                            error: "Extract helper not loaded."
                        }
                    },
                    args: [msg.selector]
                })

            ensureExtractInjected(msg.tabId)
                .then(doValidate)
                .then((frames) => {
                    const result = frames?.[0]?.result
                    sendResponse(
                        result || { ok: false, error: "No result from page." }
                    )
                })
                .catch((err) => {
                    if (/cannot access/i.test(err.message)) {
                        sendResponse({
                            error: err.message,
                            needsPermission: true
                        })
                    } else {
                        sendResponse({ error: err.message })
                    }
                })
            return true
        }
    })

    // ─── Port message handler (popup ↔ service worker) ──────────────

    chrome.runtime.onConnect.addListener((port) => {
        if (port.name !== "html-markdown-convert") {
            return
        }

        port.onMessage.addListener(async (msg) => {
            if (msg.type !== "start-convert") {
                return
            }

            const { selectors, filename, tabId, url } = msg

            try {
                // ── Step 1: Pre-flight health check ────────────────────────
                const settings = await getSettings()
                const baseUrl = settings.companionBaseUrl || DEFAULT_BASE_URL
                await CompanionApi.checkCompanionHealth(baseUrl)
                port.postMessage({ step: "connection", status: "success" })

                // ── Step 2: Extraction ─────────────────────────────────────
                await ensureExtractInjected(tabId)
                const results = await extractSelectors(tabId, selectors)

                // Concatenate HTML
                const concatenatedHtml = results.map((r) => r.html).join("\n\n")
                const byteLength = new TextEncoder().encode(
                    concatenatedHtml
                ).length
                if (byteLength > MAX_HTML_BYTES) {
                    throw new Error(
                        `Concatenated HTML exceeds ${MAX_HTML_BYTES} bytes (${byteLength} bytes). Reduce the number of selectors.`
                    )
                }

                port.postMessage({ step: "extraction", status: "success" })

                // ── Step 3: Upload & Download ──────────────────────────────
                // Determine the source page URL so the companion can resolve
                // relative asset URLs (e.g. `/assets/...`) against the real
                // origin. Prefer the URL the side panel captured at resolve-tab
                // time (msg.url); fall back to querying the tab directly. If
                // neither is available, the companion falls back to localhost.
                let pageUrl =
                    typeof url === "string" && url.trim()
                        ? url.trim()
                        : undefined
                if (!pageUrl && tabId !== null && tabId !== undefined) {
                    try {
                        const tab = await chrome.tabs.get(tabId)
                        pageUrl = tab?.url
                    } catch {
                        pageUrl = undefined
                    }
                }

                const zipBlob = await postHtmlAndGetZip(
                    baseUrl,
                    concatenatedHtml,
                    pageUrl
                )
                port.postMessage({ step: "upload", status: "success" })

                // ── Download ZIP ───────────────────────────────────────────
                await downloadZip(zipBlob, filename)

                // ── Notification ───────────────────────────────────────────
                showNotification(
                    "Conversion Complete",
                    `"${filename}.zip" has been downloaded.`
                )

                port.postMessage({
                    step: "done",
                    status: "success",
                    filename: `${filename}.zip`
                })
            } catch (error) {
                port.postMessage({
                    step: "error",
                    status: "error",
                    message: error.message
                })
                showNotification("Conversion Failed", error.message)
            }
        })
    })

    // ─── Side panel: open on action click ──────────────────────────

    try {
        chrome.sidePanel.setPanelBehavior({ openPanelOnActionClick: true })
    } catch (_) {
        // Side panel API may not be available in all Chrome versions
    }
})()
