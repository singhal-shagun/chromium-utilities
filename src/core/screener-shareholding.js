;(function (global) {
    function stripTags(html) {
        return String(html || "")
            .replace(/<[^>]+>/g, " ")
            .replace(/&nbsp;/gi, " ")
            .replace(/\s+/g, " ")
            .trim()
    }

    function parsePercent(cellText) {
        const cleaned = stripTags(cellText).replace(/[,%]/g, "").trim()
        if (!cleaned || cleaned === "-" || cleaned === "—") {
            return null
        }
        const num = Number(cleaned)
        return Number.isFinite(num) ? num : null
    }

    /**
     * Parse the `#shareholding` section of a Screener.in company page HTML
     * and compare the last two quarters of the `Public` row.
     *
     * @param {string} html
     * @returns {{ ok: boolean, previous?: number, latest?: number, reduced?: boolean, reason?: string }}
     */
    function parsePublicHoldingHistory(html) {
        const source = String(html || "")
        const sectionMatch = source.match(
            /<section\b[^>]*\bid=["']shareholding["'][^>]*>([\s\S]*?)<\/section>/i
        )
        if (!sectionMatch) {
            return {
                ok: false,
                code: "missing_shareholding",
                reason: "Missing #shareholding section"
            }
        }

        const sectionHtml = sectionMatch[1]
        const rowRegex = /<tr\b[^>]*>([\s\S]*?)<\/tr>/gi
        let rowMatch

        while ((rowMatch = rowRegex.exec(sectionHtml)) !== null) {
            const rowHtml = rowMatch[1]
            const cells = []
            const cellRegex = /<td\b[^>]*>([\s\S]*?)<\/td>/gi
            let cellMatch
            while ((cellMatch = cellRegex.exec(rowHtml)) !== null) {
                cells.push(cellMatch[1])
            }
            if (cells.length < 2) continue

            const label = stripTags(cells[0])
            if (!/^public\b/i.test(label)) continue

            const values = cells
                .slice(1)
                .map(parsePercent)
                .filter((v) => v !== null)

            if (values.length < 2) {
                return {
                    ok: false,
                    code: "insufficient_history",
                    quartersCount: values.length,
                    reason: "Fewer than 2 quarterly Public holding values"
                }
            }

            const previous = values[values.length - 2]
            const latest = values[values.length - 1]
            return {
                ok: true,
                previous,
                latest,
                reduced: latest < previous
            }
        }

        return {
            ok: false,
            code: "insufficient_history",
            quartersCount: 0,
            reason: "Public row not found in #shareholding"
        }
    }

    const ScreenerShareholding = {
        parsePublicHoldingHistory
    }

    global.ScreenerShareholding = ScreenerShareholding

    if (typeof module !== "undefined" && module.exports) {
        module.exports = ScreenerShareholding
    }
})(typeof window !== "undefined" ? window : globalThis)
