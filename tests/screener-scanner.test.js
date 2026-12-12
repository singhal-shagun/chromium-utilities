const test = require("node:test")
const assert = require("node:assert/strict")

const { scanScreenerStocks } = require("../src/content-scripts/screener-scanner")

function makeCell(text, href) {
    const links = href
        ? [{ getAttribute: (name) => (name === "href" ? href : null) }]
        : []
    return {
        textContent: text,
        querySelectorAll: (sel) => (sel.includes('a[href*="/company/"]') ? links : [])
    }
}

function makeTable(dataRows) {
    const trs = dataRows.map((row) => {
        const cell = makeCell(row.name, row.href)
        return {
            querySelectorAll: (sel) => {
                if (sel.includes('a[href*="/company/"]')) {
                    return cell.querySelectorAll(sel)
                }
                return []
            }
        }
    })

    return {
        querySelectorAll: (sel) => {
            if (sel === "tbody > tr[data-row-company-id]") return trs
            return []
        }
    }
}

function makeDoc(table) {
    return {
        querySelector: () => table
    }
}

test("scanScreenerStocks extracts unique symbols and company hrefs in order", () => {
    const table = makeTable([
        { name: "Reliance", href: "/company/RELIANCE/consolidated/" },
        { name: "ASMS", href: "/company/ASMS/consolidated/" },
        { name: "ASMS Duplicate", href: "/company/ASMS/consolidated/" }
    ])

    const res = scanScreenerStocks({}, makeDoc(table))
    assert.equal(res.ok, true)
    assert.deepEqual(res.symbols, ["RELIANCE", "ASMS"])
    assert.deepEqual(res.items, [
        { symbol: "RELIANCE", href: "/company/RELIANCE/consolidated/" },
        { symbol: "ASMS", href: "/company/ASMS/consolidated/" }
    ])
    assert.equal(res.scannedCount, 2)
})
