;(function (global) {
    function stripTags(html) {
        return String(html || "")
            .replace(/<[^>]+>/g, " ")
            .replace(/&nbsp;|&amp;/gi, (m) => (m.toLowerCase() === "&amp;" ? "&" : " "))
            .replace(/\s+/g, " ")
            .trim()
    }

    function parseNumber(raw) {
        const cleaned = stripTags(raw)
            .replace(/Cr\./gi, "")
            .replace(/[₹,%\s]/g, "")
            .trim()
        if (!cleaned || cleaned === "-" || cleaned === "—") {
            return null
        }
        const num = Number(cleaned)
        return Number.isFinite(num) ? num : null
    }

    function extractSection(html, sectionId) {
        const re = new RegExp(
            `<section\\b[^>]*\\bid=["']${sectionId}["'][^>]*>([\\s\\S]*?)<\\/section>`,
            "i"
        )
        const m = String(html || "").match(re)
        return m ? m[1] : ""
    }

    function parseTopRatios(html) {
        const out = {}
        const ulMatch = String(html || "").match(/<ul\b[^>]*\bid=["']top-ratios["'][^>]*>([\s\S]*?)<\/ul>/i)
        if (!ulMatch) return out

        const liRegex = /<li\b[^>]*>([\s\S]*?)<\/li>/gi
        let liMatch
        while ((liMatch = liRegex.exec(ulMatch[1])) !== null) {
            const liHtml = liMatch[1]
            const nameMatch = liHtml.match(/<span\b[^>]*\bclass=["'][^"']*\bname\b[^"']*["'][^>]*>([\s\S]*?)<\/span>/i)
            const valMatch = liHtml.match(/<span\b[^>]*\bclass=["'][^"']*\bvalue\b[^"']*["'][^>]*>([\s\S]*?)<\/span>/i)
            if (!nameMatch || !valMatch) continue

            const name = stripTags(nameMatch[1]).toLowerCase()
            if (name === "high / low") continue
            const numMatch = valMatch[1].match(/<span\b[^>]*\bclass=["'][^"']*\bnumber\b[^"']*["'][^>]*>([\s\S]*?)<\/span>/i)
            const numVal = parseNumber(numMatch ? numMatch[1] : valMatch[1])
            if (numVal === null) continue

            if (name === "market cap") out.marketCapCr = numVal
            else if (name === "current price") out.currentPrice = numVal
            else if (name === "stock p/e") out.stockPe = numVal
            else if (name === "book value") out.bookValue = numVal
            else if (name === "dividend yield") out.divYield = numVal
            else if (name === "roce") out.rocePct = numVal
            else if (name === "roe") out.roePct = numVal
            else if (name === "face value") out.faceValue = numVal
            else if (name === "graham" || name === "graham number") out.grahamNumber = numVal
            else if (name === "price to book value") out.priceToBook = numVal
            else if (name === "net debt to equity") out.netDebtToEquity = numVal
            else if (name === "int coverage") out.intCoverage = numVal
            else if (name === "target price 10yr pe") out.targetPrice10YrPe = numVal
            else if (name === "distance from graham") out.distanceFromGraham = numVal
            else if (name === "distance to 3yr pe") out.distanceTo3YrPe = numVal
            else if (name === "distance to 5yr pe") out.distanceTo5YrPe = numVal
            else if (name === "distance to 7yr pe") out.distanceTo7YrPe = numVal
            else if (name === "distance to 10yr pe") out.distanceTo10YrPe = numVal
        }
        return out
    }

    function parseLatestRowValue(sectionHtml, labelPattern) {
        if (!sectionHtml) return null
        const rowRegex = /<tr\b[^>]*>([\s\S]*?)<\/tr>/gi
        let rowMatch
        while ((rowMatch = rowRegex.exec(sectionHtml)) !== null) {
            const cells = []
            const cellRegex = /<td\b[^>]*>([\s\S]*?)<\/td>/gi
            let cellMatch
            while ((cellMatch = cellRegex.exec(rowMatch[1])) !== null) {
                cells.push(cellMatch[1])
            }
            if (cells.length < 2) continue
            const label = stripTags(cells[0])
            if (!labelPattern.test(label)) continue

            for (let i = cells.length - 1; i >= 1; i -= 1) {
                const val = parseNumber(cells[i])
                if (val !== null) return val
            }
        }
        return null
    }

    function parseRangesTable(sectionHtml, headerPattern) {
        const out = {}
        if (!sectionHtml) return out
        const tableRegex = /<table\b[^>]*\bclass=["'][^"']*\branges-table\b[^"']*["'][^>]*>([\s\S]*?)<\/table>/gi
        let tableMatch
        while ((tableMatch = tableRegex.exec(sectionHtml)) !== null) {
            const tableHtml = tableMatch[1]
            const thMatch = tableHtml.match(/<th\b[^>]*>([\s\S]*?)<\/th>/i)
            if (!thMatch || !headerPattern.test(stripTags(thMatch[1]))) continue

            const rowRegex = /<tr\b[^>]*>([\s\S]*?)<\/tr>/gi
            let rowMatch
            while ((rowMatch = rowRegex.exec(tableHtml)) !== null) {
                const cells = []
                const cellRegex = /<td\b[^>]*>([\s\S]*?)<\/td>/gi
                let cellMatch
                while ((cellMatch = cellRegex.exec(rowMatch[1])) !== null) {
                    cells.push(cellMatch[1])
                }
                if (cells.length < 2) continue
                const period = stripTags(cells[0]).toLowerCase()
                const val = parseNumber(cells[1])
                if (val === null) continue
                if (period.includes("10 years")) out.y10 = val
                else if (period.includes("5 years")) out.y5 = val
                else if (period.includes("3 years")) out.y3 = val
                else if (period.includes("ttm")) out.ttm = val
            }
            break
        }
        return out
    }

    /**
     * Parses fundamental ratios, balance-sheet debt, cash flows, and CAGR metrics
     * from a Screener.in company HTML page.
     *
     * @param {string} html
     * @returns {{ ok: boolean, data?: object }}
     */
    function parseCompanyFundamentals(html) {
        const source = String(html || "")
        if (!source) return { ok: false }

        const ratios = parseTopRatios(source)
        const plHtml = extractSection(source, "profit-loss")
        const bsHtml = extractSection(source, "balance-sheet")
        const cfHtml = extractSection(source, "cash-flow")

        const ttmEps = parseLatestRowValue(plHtml, /^eps in rs/i)
        const salesCagr = parseRangesTable(plHtml, /compounded sales growth/i)
        const profitCagr = parseRangesTable(plHtml, /compounded profit growth/i)

        const equityCapitalCr = parseLatestRowValue(bsHtml, /^equity capital/i)
        const reservesCr = parseLatestRowValue(bsHtml, /^reserves/i)
        const borrowingsCr = parseLatestRowValue(bsHtml, /^borrowings/i)

        const operatingCashFlowCr = parseLatestRowValue(cfHtml, /^cash from operating activity/i)
        const freeCashFlowCr = parseLatestRowValue(cfHtml, /^free cash flow/i)

        const data = {
            ...ratios,
            ...(ttmEps !== null ? { ttmEps } : {}),
            ...(salesCagr.y3 !== undefined ? { salesCagr3y: salesCagr.y3 } : {}),
            ...(salesCagr.y5 !== undefined ? { salesCagr5y: salesCagr.y5 } : {}),
            ...(salesCagr.y10 !== undefined ? { salesCagr10y: salesCagr.y10 } : {}),
            ...(profitCagr.y3 !== undefined ? { profitCagr3y: profitCagr.y3 } : {}),
            ...(profitCagr.y5 !== undefined ? { profitCagr5y: profitCagr.y5 } : {}),
            ...(profitCagr.y10 !== undefined ? { profitCagr10y: profitCagr.y10 } : {}),
            ...(equityCapitalCr !== null ? { equityCapitalCr } : {}),
            ...(reservesCr !== null ? { reservesCr } : {}),
            ...(borrowingsCr !== null ? { borrowingsCr } : {}),
            ...(operatingCashFlowCr !== null ? { operatingCashFlowCr } : {}),
            ...(freeCashFlowCr !== null ? { freeCashFlowCr } : {}),
        }

        if (Object.keys(data).length === 0) {
            return { ok: false }
        }
        return { ok: true, data }
    }

    const ScreenerFundamentals = {
        parseCompanyFundamentals
    }

    global.ScreenerFundamentals = ScreenerFundamentals

    if (typeof module !== "undefined" && module.exports) {
        module.exports = ScreenerFundamentals
    }
})(typeof window !== "undefined" ? window : globalThis)
