const test = require("node:test")
const assert = require("node:assert/strict")
const { parseCompanyFundamentals } = require("../src/core/screener-fundamentals.js")

test("parseCompanyFundamentals extracts top-ratios, P&L CAGRs, balance sheet debt, and free cash flow", () => {
    const sampleHtml = `
        <ul id="top-ratios">
            <li class="flex flex-space-between" data-source="default">
                <span class="name">Market Cap</span>
                <span class="nowrap value">₹ <span class="number">17,38,525</span> Cr.</span>
            </li>
            <li class="flex flex-space-between" data-source="default">
                <span class="name">Current Price</span>
                <span class="nowrap value">₹ <span class="number">1,285</span></span>
            </li>
            <li class="flex flex-space-between" data-source="default">
                <span class="name">Stock P/E</span>
                <span class="nowrap value"><span class="number">21.2</span></span>
            </li>
            <li class="flex flex-space-between" data-source="default">
                <span class="name">Book Value</span>
                <span class="nowrap value">₹ <span class="number">698</span></span>
            </li>
            <li class="flex flex-space-between" data-source="default">
                <span class="name">ROCE</span>
                <span class="nowrap value"><span class="number">10.3</span> %</span>
            </li>
            <li class="flex flex-space-between" data-source="default">
                <span class="name">ROE</span>
                <span class="nowrap value"><span class="number">8.91</span> %</span>
            </li>
            <li class="flex flex-space-between" data-source="quick-ratio">
                <span class="name">Graham</span>
                <span class="nowrap value">₹ <span class="number">976</span></span>
            </li>
            <li class="flex flex-space-between" data-source="quick-ratio">
                <span class="name">Net Debt to Equity</span>
                <span class="nowrap value"><span class="number">0.24</span></span>
            </li>
        </ul>
        <section id="profit-loss">
            <table class="data-table">
                <tr><td>EPS in Rs</td><td>55.1</td><td>60.6</td></tr>
            </table>
            <table class="ranges-table">
                <tr><th colspan="2">Compounded Sales Growth</th></tr>
                <tr><td>10 Years:</td><td>15%</td></tr>
                <tr><td>5 Years:</td><td>18%</td></tr>
                <tr><td>3 Years:</td><td>6%</td></tr>
            </table>
            <table class="ranges-table">
                <tr><th colspan="2">Compounded Profit Growth</th></tr>
                <tr><td>10 Years:</td><td>10%</td></tr>
                <tr><td>5 Years:</td><td>12%</td></tr>
                <tr><td>3 Years:</td><td>5%</td></tr>
            </table>
        </section>
        <section id="balance-sheet">
            <table class="data-table">
                <tr><td>Borrowings +</td><td>3,10,000</td><td>3,40,000</td></tr>
            </table>
        </section>
        <section id="cash-flow">
            <table class="data-table">
                <tr><td>Cash from Operating Activity +</td><td>1,40,000</td><td>1,60,000</td></tr>
                <tr><td>Free Cash Flow</td><td>42,000</td><td>55,500</td></tr>
            </table>
        </section>
    `

    const res = parseCompanyFundamentals(sampleHtml)
    assert.equal(res.ok, true)
    assert.equal(res.data.marketCapCr, 1738525)
    assert.equal(res.data.currentPrice, 1285)
    assert.equal(res.data.stockPe, 21.2)
    assert.equal(res.data.bookValue, 698)
    assert.equal(res.data.rocePct, 10.3)
    assert.equal(res.data.roePct, 8.91)
    assert.equal(res.data.grahamNumber, 976)
    assert.equal(res.data.netDebtToEquity, 0.24)
    assert.equal(res.data.ttmEps, 60.6)
    assert.equal(res.data.salesCagr5y, 18)
    assert.equal(res.data.profitCagr5y, 12)
    assert.equal(res.data.borrowingsCr, 340000)
    assert.equal(res.data.operatingCashFlowCr, 160000)
    assert.equal(res.data.freeCashFlowCr, 55500)
})
