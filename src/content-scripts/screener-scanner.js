; (function (global) {
    function extractRowItem(row) {
        const links = Array.from(row.querySelectorAll('a[href*="/company/"]'))
        for (const link of links) {
            const href = link.getAttribute("href") || ""
            const match = href.match(/\/company\/([^\/]+)/)
            if (match && match[1]) {
                const symbol = match[1].trim().toUpperCase()
                if (symbol) {
                    return { symbol, href }
                }
            }
        }
        return null
    }

    function scanScreenerStocks(_options = {}, doc = document) {
        try {
            const tableSelector =
                "body > main > div.card.card-large > div.responsive-holder.fill-card-width > table"
            const table = doc.querySelector(tableSelector)
            const rows = table
                ? Array.from(table.querySelectorAll("tbody > tr[data-row-company-id]"))
                : []

            const symbols = []
            const items = []
            const seen = new Set()

            for (const row of rows) {
                const item = extractRowItem(row)
                if (item && !seen.has(item.symbol)) {
                    seen.add(item.symbol)
                    symbols.push(item.symbol)
                    items.push(item)
                }
            }

            if (symbols.length === 0) {
                const path = String(doc.location?.pathname || global.location?.pathname || "")
                const compMatch = path.match(/\/company\/([^\/]+)/i)
                if (compMatch && compMatch[1]) {
                    const symbol = compMatch[1].trim().toUpperCase()
                    if (symbol) {
                        symbols.push(symbol)
                        items.push({ symbol, href: path })
                    }
                } else {
                    const fallbackLinks = Array.from(doc.querySelectorAll('a[href*="/company/"]'))
                    for (const link of fallbackLinks) {
                        const href = link.getAttribute("href") || ""
                        const match = href.match(/\/company\/([^\/]+)/)
                        if (match && match[1]) {
                            const symbol = match[1].trim().toUpperCase()
                            if (symbol && !seen.has(symbol)) {
                                seen.add(symbol)
                                symbols.push(symbol)
                                items.push({ symbol, href })
                            }
                        }
                    }
                }
            }

            return {
                ok: true,
                symbols: symbols,
                items: items,
                scannedCount: symbols.length,
                error: ""
            }
        } catch (error) {
            return {
                ok: false,
                symbols: [],
                items: [],
                scannedCount: 0,
                error: error.message || "Failed to scan Screener stocks."
            }
        }
    }

    global.__SCREENER_SCAN = scanScreenerStocks

    if (typeof module !== "undefined" && module.exports) {
        module.exports = {
            scanScreenerStocks
        }
    }
})(typeof window !== "undefined" ? window : globalThis)
