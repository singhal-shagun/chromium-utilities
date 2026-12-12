const test = require("node:test")
const assert = require("node:assert/strict")

const { parsePublicHoldingHistory } = require("../src/core/screener-shareholding")

function makeShareholdingHtml(publicCells) {
    const tds = publicCells.map((v) => `<td>${v}</td>`).join("")
    return `
      <html>
        <body>
          <section id="shareholding" class="card card-large">
            <table class="data-table">
              <tbody>
                <tr>
                  <td class="text"><button>Promoters&nbsp;+</button></td>
                  <td>60.00%</td>
                  <td>60.00%</td>
                </tr>
                <tr>
                  <td class="text"><button>Public&nbsp;<span class="blue-icon">+</span></button></td>
                  ${tds}
                </tr>
              </tbody>
            </table>
          </section>
        </body>
      </html>
    `
}

test("parsePublicHoldingHistory detects when Public holding increased (ASMS case)", () => {
    const html = makeShareholdingHtml(["32.47%", "32.49%"])
    const res = parsePublicHoldingHistory(html)
    assert.equal(res.ok, true)
    assert.equal(res.previous, 32.47)
    assert.equal(res.latest, 32.49)
    assert.equal(res.reduced, false)
})

test("parsePublicHoldingHistory detects when Public holding reduced", () => {
    const html = makeShareholdingHtml(["40.10%", "38.55%", "37.20%"])
    const res = parsePublicHoldingHistory(html)
    assert.equal(res.ok, true)
    assert.equal(res.previous, 38.55)
    assert.equal(res.latest, 37.2)
    assert.equal(res.reduced, true)
})

test("parsePublicHoldingHistory detects unchanged Public holding as not reduced", () => {
    const html = makeShareholdingHtml(["25.00%", "25.00%"])
    const res = parsePublicHoldingHistory(html)
    assert.equal(res.ok, true)
    assert.equal(res.reduced, false)
})

test("parsePublicHoldingHistory returns ok:false with missing_shareholding when #shareholding is missing", () => {
    const res = parsePublicHoldingHistory("<html><body>No shareholding</body></html>")
    assert.equal(res.ok, false)
    assert.equal(res.code, "missing_shareholding")
    assert.match(res.reason, /#shareholding/)
})

test("parsePublicHoldingHistory returns insufficient_history when fewer than 2 quarters exist", () => {
    const html = makeShareholdingHtml(["28.10%"])
    const res = parsePublicHoldingHistory(html)
    assert.equal(res.ok, false)
    assert.equal(res.code, "insufficient_history")
    assert.equal(res.quartersCount, 1)
})
