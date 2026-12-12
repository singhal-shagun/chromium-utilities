; (function () {
    "use strict"

    const state = {
        settings: null,
        activeTabId: null,
        activeTabTitle: "page",
        activeTabUrl: "",
        activePickerRow: null
    }

    function $(selector) {
        return document.querySelector(selector)
    }

    /** Format an error for display — includes stack trace when available. */
    function fmtErr(err) {
        if (!err) return "Unknown error"
        const stack = err.stack
        if (stack) return stack
        return err.message || String(err)
    }

    // ─── Initialization ─────────────────────────────────────────────

    function init() {
        function start() {
            bindEvents()
            loadInitialState()
        }

        if (document.readyState === "loading") {
            document.addEventListener("DOMContentLoaded", start)
        } else {
            start()
        }

        chrome.runtime.onMessage.addListener(handlePickerSelection)
    }

    function bindEvents() {
        $("#add-row-btn").addEventListener("click", () => addRow())
        $("#convert-btn").addEventListener("click", handleConvert)
        $("#import-watchlist-btn").addEventListener(
            "click",
            handleWatchlistImport
        )
        $("#watchlist-endpoint").addEventListener(
            "change",
            saveWatchlistEndpoint
        )
        $("#filter-public-reduced").addEventListener(
            "change",
            saveFilterPublicReduced
        )
        $("#include-newly-listed").addEventListener(
            "change",
            saveFilterPublicReduced
        )
        $("#watchlist-select").addEventListener(
            "change",
            handleWatchlistSelectChange
        )
        $("#refresh-watchlists-btn").addEventListener(
            "click",
            loadWatchlists
        )
        $("#create-watchlist-btn").addEventListener(
            "click",
            handleCreateWatchlist
        )
        $("#cancel-new-watchlist-btn").addEventListener(
            "click",
            hideNewWatchlistRow
        )
        $("#new-watchlist-name").addEventListener("keydown", (e) => {
            if (e.key === "Enter") {
                e.preventDefault()
                handleCreateWatchlist()
            }
        })
        $("#tab-html-markdown").addEventListener("click", () =>
            switchTab("tab-html-markdown")
        )
        $("#tab-watchlist-import").addEventListener("click", () =>
            switchTab("tab-watchlist-import")
        )
    }

    async function loadInitialState() {
        try {
            const settings = await HtmlMarkdownStorage.getSettings()
            state.settings = settings
            if (settings.watchlistImportEndpoint) {
                $("#watchlist-endpoint").value =
                    settings.watchlistImportEndpoint
            }
            const filterReduced = Boolean(settings.filterPublicHoldingReduced)
            $("#filter-public-reduced").checked = filterReduced
            const includeNewEl = $("#include-newly-listed")
            if (includeNewEl) {
                includeNewEl.checked = Boolean(
                    settings.includeNewlyListedStocks
                )
                includeNewEl.disabled = !filterReduced
            }
            const tab = await resolveTab()
            state.activeTabId = tab.tabId
            state.activeTabTitle = tab.title || "page"
            state.activeTabUrl = tab.url || ""
            $("#filename").value = inferFilename(state.activeTabTitle)
            addRow()
            setStatus("Ready. Add selectors and click Convert.", "info")

            const pattern = /^https:\/\/(www\.)?screener\.in\/screens\//i
            if (pattern.test(state.activeTabUrl)) {
                switchTab("tab-watchlist-import")
            } else {
                switchTab("tab-html-markdown")
            }

            loadWatchlists()
        } catch (error) {
            setStatus(`Unable to initialize:\n${fmtErr(error)}`, "error")
        }
    }

    function switchTab(tabId) {
        document
            .querySelectorAll(".tab-button")
            .forEach((btn) => btn.classList.remove("active"))
        document
            .querySelectorAll(".tab-panel")
            .forEach((panel) => panel.classList.remove("active"))

        if (tabId === "tab-html-markdown") {
            $("#tab-html-markdown").classList.add("active")
            $("#panel-html-markdown").classList.add("active")
        } else if (tabId === "tab-watchlist-import") {
            $("#tab-watchlist-import").classList.add("active")
            $("#panel-watchlist-import").classList.add("active")
        }
    }

    // `inferFilename` is provided as a global by src/core/filename.js
    // (loaded in sidepanel.html); it falls back to a built-in basic slug
    // when slug.js is unavailable.

    // ─── Selector row management ────────────────────────────────────

    function addRow(selectorValue = "") {
        const row = document.createElement("div")
        row.className = "row-card"
        row.innerHTML = `
      <input class="selector-input" type="text" placeholder="Selector (e.g. article)" value="${selectorValue}" />
      <div class="row-actions">
        <button class="secondary pick-btn" type="button">Pick element</button>
        <button class="secondary remove-btn" type="button">Remove</button>
      </div>
      <div class="row-status">Enter a selector to validate it.</div>
    `

        row.querySelector(".selector-input").addEventListener("input", () => {
            row.querySelector(".row-status").textContent =
                "Waiting for validation."
            row.querySelector(".row-status").className = "row-status"
        })

        row.querySelector(".pick-btn").addEventListener("click", () =>
            pickElementForRow(row)
        )
        row.querySelector(".remove-btn").addEventListener("click", () => {
            if ($("#rows").children.length > 1) {
                row.remove()
            } else {
                row.querySelector(".selector-input").value = ""
                row.querySelector(".row-status").textContent =
                    "Remove the selector text to clear it."
                row.querySelector(".row-status").className = "row-status"
            }
        })

        $("#rows").appendChild(row)
    }

    // ─── Tab resolution (via service worker) ────────────────────────

    /** Ask the service worker for the active tab of the side panel's window. */
    async function resolveTab() {
        let windowId
        try {
            const win = await chrome.windows.getCurrent()
            if (win && typeof win.id === "number") windowId = win.id
        } catch {
            // Fall back to the service worker's lastFocusedWindow default.
        }
        const resp = await chrome.runtime.sendMessage({
            type: "resolve-tab",
            ...(typeof windowId === "number" ? { windowId } : {})
        })
        if (resp.error) throw new Error(resp.error)
        return resp
    }

    // ─── Element picker ─────────────────────────────────────────────

    /**
     * Request optional host permissions for all http/https pages.
     * Returns true if granted, false otherwise.
     */
    async function requestHostPermission() {
        try {
            return await chrome.permissions.request({
                origins: ["http://*/*", "https://*/*"]
            })
        } catch {
            return false
        }
    }

    /**
     * Send a message to the service worker, retrying once if the
     * response indicates host permission is needed.
     */
    async function sendWithPermissionRetry(msg) {
        const resp = await chrome.runtime.sendMessage(msg)
        if (!resp.needsPermission) return resp

        // Request host permission and retry
        const granted = await requestHostPermission()
        if (!granted) {
            return { error: "Host permission denied. Grant it and try again." }
        }
        // Retry the original message
        return chrome.runtime.sendMessage(msg)
    }

    async function pickElementForRow(row) {
        state.activePickerRow = row
        const pickBtn = row.querySelector(".pick-btn")
        pickBtn.textContent = "Picking…"

        try {
            const tab = await resolveTab()
            state.activeTabId = tab.tabId
            state.activeTabTitle = tab.title || "page"
            state.activeTabUrl = tab.url || ""

            const resp = await sendWithPermissionRetry({
                type: "inject-picker",
                tabId: tab.tabId
            })
            if (resp.error) throw new Error(resp.error)

            setStatus(
                "Hover over the page and click an element to capture its selector.",
                "info"
            )
        } catch (err) {
            pickBtn.textContent = "Pick element"
            setStatus(fmtErr(err), "error")
        }
    }

    /** Handles element-picker selection messages from the content script. */
    function handlePickerSelection(message) {
        if (message && message.type === "html-markdown-picker-selection") {
            if (state.activePickerRow) {
                const pickBtn = state.activePickerRow.querySelector(".pick-btn")
                pickBtn.textContent = "Change element"

                const selectorInput =
                    state.activePickerRow.querySelector(".selector-input")
                selectorInput.value = message.selector
                state.activePickerRow.querySelector(".row-status").textContent =
                    "Selected from page."
                state.activePickerRow.querySelector(".row-status").className =
                    "row-status success"
            }
            state.activePickerRow = null
            setStatus(
                "Selector captured. Validate it before converting.",
                "success"
            )
        }
        if (message && message.type === "html-markdown-picker-cancelled") {
            if (state.activePickerRow) {
                const pickBtn = state.activePickerRow.querySelector(".pick-btn")
                pickBtn.textContent = "Pick element"
            }
            state.activePickerRow = null
            setStatus("Picker cancelled.", "info")
        }
    }

    // ─── Watchlist flow ─────────────────────────────────────────────

    const NEW_WATCHLIST_VALUE = "__new__"

    async function loadWatchlists() {
        const select = $("#watchlist-select")
        const refreshBtn = $("#refresh-watchlists-btn")
        if (!select) return

        select.disabled = true
        if (refreshBtn) refreshBtn.disabled = true
        select.innerHTML = '<option value="">Loading watchlists...</option>'

        try {
            const resp = await chrome.runtime.sendMessage({
                type: "get-watchlists"
            })
            if (!resp || !resp.ok) {
                throw new Error(resp?.error || "Unable to load watchlists.")
            }

            const watchlists = Array.isArray(resp.watchlists)
                ? resp.watchlists
                : []
            renderWatchlistOptions(watchlists)
            select.disabled = false
            if ($("#watchlist-status")?.classList.contains("error")) {
                setWatchlistStatus("", "")
            }
        } catch (err) {
            select.innerHTML =
                '<option value="">Companion app offline — click ↻</option>'
            select.disabled = true
            setWatchlistStatus(
                `Could not load watchlists: ${err.message}`,
                "error"
            )
        } finally {
            if (refreshBtn) refreshBtn.disabled = false
        }
    }

    function renderWatchlistOptions(watchlists, preferredId) {
        const select = $("#watchlist-select")
        if (!select) return
        select.innerHTML = ""

        for (const wl of watchlists) {
            const opt = document.createElement("option")
            opt.value = wl.id
            const countLabel =
                typeof wl.count === "number" ? ` (${wl.count})` : ""
            opt.textContent = `${wl.name}${countLabel}`
            select.appendChild(opt)
        }

        const newOpt = document.createElement("option")
        newOpt.value = NEW_WATCHLIST_VALUE
        newOpt.textContent = "+ New watchlist..."
        select.appendChild(newOpt)

        const targetId =
            preferredId || state.settings?.selectedWatchlistId || ""
        const hasTarget = watchlists.some((w) => w.id === targetId)

        if (hasTarget) {
            select.value = targetId
        } else if (watchlists.length > 0) {
            select.value = watchlists[0].id
            saveSelectedWatchlistId(watchlists[0].id)
        } else {
            select.value = NEW_WATCHLIST_VALUE
            showNewWatchlistRow()
        }
    }

    async function saveSelectedWatchlistId(watchlistId) {
        if (!state.settings) return
        state.settings.selectedWatchlistId = watchlistId
        try {
            await HtmlMarkdownStorage.saveSettings(state.settings)
        } catch (_) {
            // Non-fatal persistence failure
        }
    }

    function showNewWatchlistRow() {
        const row = $("#new-watchlist-row")
        const input = $("#new-watchlist-name")
        if (row) row.hidden = false
        if (input) {
            input.value = ""
            input.focus()
        }
    }

    function hideNewWatchlistRow() {
        const row = $("#new-watchlist-row")
        const select = $("#watchlist-select")
        if (row) row.hidden = true
        if (select && select.value === NEW_WATCHLIST_VALUE) {
            const fallback =
                state.settings?.selectedWatchlistId ||
                Array.from(select.options).find(
                    (o) => o.value && o.value !== NEW_WATCHLIST_VALUE
                )?.value ||
                ""
            select.value = fallback
        }
    }

    function handleWatchlistSelectChange() {
        const select = $("#watchlist-select")
        if (!select) return
        if (select.value === NEW_WATCHLIST_VALUE) {
            showNewWatchlistRow()
        } else {
            const row = $("#new-watchlist-row")
            if (row) row.hidden = true
            if (select.value) {
                saveSelectedWatchlistId(select.value)
            }
        }
    }

    async function handleCreateWatchlist() {
        const input = $("#new-watchlist-name")
        const createBtn = $("#create-watchlist-btn")
        const name = input ? input.value.trim() : ""
        if (!name) {
            setWatchlistStatus("Please enter a watchlist name.", "error")
            return
        }

        if (createBtn) createBtn.disabled = true
        setWatchlistStatus("Creating watchlist...", "info")
        try {
            const resp = await chrome.runtime.sendMessage({
                type: "create-watchlist",
                name
            })
            if (!resp || !resp.ok || !resp.watchlist) {
                throw new Error(resp?.error || "Failed to create watchlist.")
            }

            const row = $("#new-watchlist-row")
            if (row) row.hidden = true
            await saveSelectedWatchlistId(resp.watchlist.id)
            await loadWatchlists()
            const select = $("#watchlist-select")
            if (select) select.value = resp.watchlist.id
            setWatchlistStatus(
                `Created watchlist "${resp.watchlist.name}".`,
                "success"
            )
        } catch (err) {
            setWatchlistStatus(err.message, "error")
        } finally {
            if (createBtn) createBtn.disabled = false
        }
    }

    async function saveFilterPublicReduced() {
        const filterReduced = Boolean($("#filter-public-reduced")?.checked)
        const includeNewEl = $("#include-newly-listed")
        if (includeNewEl) {
            includeNewEl.disabled = !filterReduced
        }
        if (!state.settings) return
        state.settings.filterPublicHoldingReduced = filterReduced
        state.settings.includeNewlyListedStocks = Boolean(includeNewEl?.checked)
        try {
            await HtmlMarkdownStorage.saveSettings(state.settings)
        } catch (_) {
            // Non-fatal persistence failure
        }
    }

    async function saveWatchlistEndpoint() {
        const val = $("#watchlist-endpoint").value.trim()
        if (!val) return
        try {
            state.settings.watchlistImportEndpoint = val
            await HtmlMarkdownStorage.saveSettings(state.settings)
        } catch (err) {
            setWatchlistStatus(
                `Failed to save settings: ${err.message}`,
                "error"
            )
        }
    }

    async function handleWatchlistImport() {
        setWatchlistStatus("", "")
        const container = $("#import-results-container")
        if (container) container.innerHTML = ""
        const btn = $("#import-watchlist-btn")
        btn.disabled = true

        try {
            const tab = await resolveTab()
            state.activeTabId = tab.tabId
            state.activeTabTitle = tab.title || "page"
            state.activeTabUrl = tab.url || ""

            const pattern = /^https:\/\/(www\.)?screener\.in\/screens\//i
            if (!pattern.test(state.activeTabUrl)) {
                setWatchlistStatus(
                    "This feature is designed to work only on URLs matching the https://www.screener.in/screens/* pattern.",
                    "error"
                )
                btn.disabled = false
                return
            }

            const watchlistId = $("#watchlist-select")?.value || ""
            if (!watchlistId || watchlistId === NEW_WATCHLIST_VALUE) {
                setWatchlistStatus(
                    "Please select or create a target watchlist first.",
                    "error"
                )
                btn.disabled = false
                return
            }

            const filterPublicHoldingReduced = Boolean(
                $("#filter-public-reduced")?.checked
            )
            const includeNewlyListedStocks = Boolean(
                $("#include-newly-listed")?.checked
            )
            const actionVal = document.querySelector(
                'input[name="watchlist-action"]:checked'
            ).value
            const endpointVal =
                $("#watchlist-endpoint").value.trim() ||
                HtmlMarkdownStorage.DEFAULT_SETTINGS.watchlistImportEndpoint

            setWatchlistStatus(
                filterPublicHoldingReduced
                    ? "Scanning page and checking Public Holding..."
                    : "Scanning page and importing...",
                "info"
            )

            const resp = await sendWithPermissionRetry({
                type: "import-watchlist",
                tabId: tab.tabId,
                action: actionVal,
                watchlistId,
                filterPublicHoldingReduced,
                includeNewlyListedStocks,
                watchlistImportEndpoint: endpointVal
            })

            if (!resp) {
                throw new Error("No response received from background task.")
            }
            if (!resp.ok) {
                throw new Error(
                    resp.error || "Failed to perform watchlist import."
                )
            }

            if (filterPublicHoldingReduced && resp.matchedCount === 0) {
                setWatchlistStatus(
                    `0 of ${resp.scannedCount} scanned rows matched the Public Holding reduced filter.`,
                    "info"
                )
                renderImportResults(resp)
                return
            }

            const targetLabel = resp.watchlistName
                ? ` into "${resp.watchlistName}"`
                : ""
            let statusMsg = `Successfully imported ${resp.importedCount} stocks${targetLabel}.`
            if (filterPublicHoldingReduced && typeof resp.scannedCount === "number") {
                statusMsg += ` (${resp.matchedCount} of ${resp.scannedCount} scanned rows matched).`
            }
            if ((resp.skippedCount || 0) > 0 || (resp.duplicatesCount || 0) > 0) {
                statusMsg += ` (skipped: ${resp.skippedCount || 0} non-NSE, ${resp.duplicatesCount || 0} duplicate(s)).`
            }

            setWatchlistStatus(statusMsg, "success")
            renderImportResults(resp)
            loadWatchlists()
        } catch (err) {
            setWatchlistStatus(fmtErr(err), "error")
        } finally {
            btn.disabled = false
        }
    }

    function renderImportResults(resp) {
        const container = $("#import-results-container")
        if (!container) return
        container.innerHTML = ""

        if (!resp || !Array.isArray(resp.symbols) || resp.symbols.length === 0) {
            return
        }

        const table = document.createElement("table")
        table.className = "import-table"

        // Create table header
        const thead = document.createElement("thead")
        thead.innerHTML = `
            <tr>
                <th>Symbol</th>
                <th>Status</th>
            </tr>
        `
        table.appendChild(thead)

        const tbody = document.createElement("tbody")

        // Sets for fast lookup
        const addedSet = new Set(resp.added || [])
        const duplicatesSet = new Set(resp.duplicates || [])
        const invalidSet = new Set(resp.invalid || [])
        const excludedSet = new Set(resp.excluded || [])
        const insufficientHistorySet = new Set(resp.insufficientHistory || [])
        const checkFailedSet = new Set(resp.checkFailed || [])

        // Map status based on membership in the original order
        for (const symbol of resp.symbols) {
            let status = ""
            let className = ""

            if (addedSet.has(symbol)) {
                status = insufficientHistorySet.has(symbol)
                    ? "Added (New listing)"
                    : "Added"
                className = "status-added"
            } else if (duplicatesSet.has(symbol)) {
                status = insufficientHistorySet.has(symbol)
                    ? "Duplicate (New listing)"
                    : "Duplicate"
                className = "status-duplicate"
            } else if (invalidSet.has(symbol)) {
                status = "Invalid/non-NSE"
                className = "status-invalid"
            } else if (excludedSet.has(symbol)) {
                const holding = resp.publicHoldingBySymbol?.[symbol]
                if (
                    holding &&
                    typeof holding.previous === "number" &&
                    typeof holding.latest === "number"
                ) {
                    const trend = holding.latest > holding.previous ? "↑" : "="
                    status = `Public holding ${trend}: ${holding.previous}% → ${holding.latest}%`
                } else {
                    status = "Public holding not reduced"
                }
                className = "status-excluded"
            } else if (insufficientHistorySet.has(symbol)) {
                status = "New listing (<2 qtrs)"
                className = "status-excluded"
            } else if (checkFailedSet.has(symbol)) {
                status = "Public Hold N/A"
                className = "status-duplicate"
            } else {
                continue
            }

            const tr = document.createElement("tr")
            tr.innerHTML = `
                <td class="import-symbol">${symbol}</td>
                <td class="${className}">${status}</td>
            `
            tbody.appendChild(tr)
        }

        table.appendChild(tbody)
        container.appendChild(table)
    }

    function setWatchlistStatus(message, type) {
        const el = $("#watchlist-status")
        if (!el) return
        el.textContent = message || ""
        el.className = `watchlist-status ${type || ""}`.trim()
    }

    // ─── Convert flow ───────────────────────────────────────────────

    async function handleConvert() {
        try {
            const tab = await resolveTab()
            state.activeTabId = tab.tabId
            state.activeTabTitle = tab.title || "page"
            state.activeTabUrl = tab.url || ""

            // Check permission before starting the full convert flow
            const permCheck = await sendWithPermissionRetry({
                type: "check-permission",
                tabId: tab.tabId
            })
            if (permCheck.error) throw new Error(permCheck.error)
        } catch (err) {
            setStatus(fmtErr(err), "error")
            return
        }

        // Collect selectors from rows
        const rows = Array.from($("#rows").children)
        const selectorValues = []
        const errors = []

        for (const row of rows) {
            const selector = row.querySelector(".selector-input").value.trim()
            if (!selector) {
                continue
            }

            // Validate selector (exactly one match)
            const validation = await validateSelector(selector)
            if (!validation.ok) {
                errors.push(validation.error)
                const statusEl = row.querySelector(".row-status")
                statusEl.textContent = validation.error
                statusEl.className = "row-status error"
                continue
            }

            selectorValues.push(selector)
            const statusEl = row.querySelector(".row-status")
            statusEl.textContent = `Matched 1 element (${validation.html.length} chars).`
            statusEl.className = "row-status success"
        }

        if (errors.length) {
            setStatus(errors.join(" "), "error")
            return
        }

        if (!selectorValues.length) {
            setStatus("Add at least one selector before converting.", "error")
            return
        }

        // Disable UI during conversion
        setConverting(true)
        resetStepIndicators()
        setStatus("Starting conversion…", "info")

        const filename = (
            $("#filename").value || inferFilename(state.activeTabTitle)
        ).replace(/\.md$/i, "")

        // Open a port to the background service worker
        let port
        try {
            port = chrome.runtime.connect({ name: "html-markdown-convert" })
        } catch (connError) {
            setStatus(
                `Failed to connect to extension:\n${fmtErr(connError)}`,
                "error"
            )
            setConverting(false)
            return
        }

        // Handle messages from the service worker
        port.onMessage.addListener((msg) => {
            switch (msg.step) {
                case "connection":
                    updateStep("connection", msg.status === "success")
                    setStatus(
                        "Companion app reachable. Extracting elements…",
                        "info"
                    )
                    break

                case "extraction":
                    updateStep("extraction", msg.status === "success")
                    setStatus(
                        "Elements extracted. Sending to companion app…",
                        "info"
                    )
                    break

                case "upload":
                    updateStep("upload", msg.status === "success")
                    setStatus("Upload successful. Downloading ZIP…", "info")
                    break

                case "done":
                    setStatus(
                        `Conversion complete. "${msg.filename}" downloaded.`,
                        "success"
                    )
                    setConverting(false)
                    port.disconnect()
                    break

                case "error":
                    setStatus(msg.message || "Conversion failed.", "error")
                    setConverting(false)
                    port.disconnect()
                    break
            }
        })

        port.onDisconnect.addListener(() => {
            if (chrome.runtime.lastError) {
                setStatus(
                    `Connection lost: ${chrome.runtime.lastError.message}`,
                    "error"
                )
                setConverting(false)
            }
        })

        // Send the convert request
        port.postMessage({
            type: "start-convert",
            selectors: selectorValues,
            filename: filename,
            tabId: state.activeTabId,
            url: state.activeTabUrl
        })
    }

    // ─── Selector validation ────────────────────────────────────────

    async function validateSelector(selector) {
        try {
            const tab = await resolveTab()
            state.activeTabId = tab.tabId

            const resp = await sendWithPermissionRetry({
                type: "validate-selector",
                tabId: tab.tabId,
                selector
            })

            if (!resp || !resp.ok) {
                return { ok: false, error: resp?.error || "Validation failed." }
            }

            return {
                ok: true,
                html: resp.html,
                count: resp.count
            }
        } catch (error) {
            return { ok: false, error: fmtErr(error) }
        }
    }

    // ─── Step indicator helpers ─────────────────────────────────────

    function resetStepIndicators() {
        document.querySelectorAll(".step").forEach((el) => {
            el.classList.remove("success", "error", "active")
            el.querySelector(".step-icon").textContent = "○"
            el.querySelector(".step-status").textContent = ""
        })
    }

    function updateStep(stepName, isSuccess) {
        const el = document.querySelector(`.step[data-step="${stepName}"]`)
        if (!el) {
            return
        }

        el.classList.remove("active")
        if (isSuccess) {
            el.classList.add("success")
            el.querySelector(".step-icon").textContent = "✓"
            el.querySelector(".step-status").textContent = "Done"
        } else {
            el.classList.add("error")
            el.querySelector(".step-icon").textContent = "✗"
            el.querySelector(".step-status").textContent = "Failed"
        }
    }

    function setConverting(active) {
        $("#convert-btn").disabled = active
        $("#add-row-btn").disabled = active
        if (active) {
            $("#convert-btn").textContent = "Converting…"
        } else {
            $("#convert-btn").textContent = "Convert"
        }
    }

    // ─── Status display ─────────────────────────────────────────────

    function setStatus(message, type) {
        const statusEl = $("#status")
        statusEl.textContent = message || ""
        statusEl.className = `status ${type || ""}`.trim()
    }

    // ─── Start ──────────────────────────────────────────────────────

    init()
})()
