const test = require("node:test")
const assert = require("node:assert/strict")

const {
    sanitizeHtml,
    registerCodeSpanUnwrapHook,
    SANITIZE_CONFIG
} = require("../src/content-scripts/extract")

test("SANITIZE_CONFIG strips non-content tags and preserves semantic attributes", () => {
    assert.deepEqual(SANITIZE_CONFIG.USE_PROFILES, { html: true })
    for (const tag of ["script", "style", "nav", "header", "footer", "aside", "iframe", "button"]) {
        assert.ok(SANITIZE_CONFIG.FORBID_TAGS.includes(tag), `Expected ${tag} in FORBID_TAGS`)
    }
    for (const attr of ["href", "src", "alt", "title", "colspan", "rowspan", "start", "type"]) {
        assert.ok(SANITIZE_CONFIG.ALLOWED_ATTR.includes(attr), `Expected ${attr} in ALLOWED_ATTR`)
    }
})

test("sanitizeHtml delegates to DOMPurify.sanitize with SANITIZE_CONFIG", () => {
    let capturedHtml = null
    let capturedConfig = null
    const mockPurify = {
        sanitize(html, config) {
            capturedHtml = html
            capturedConfig = config
            return "<p>Clean</p>"
        }
    }

    const result = sanitizeHtml("<div class='ng-star'><p>Clean</p></div>", mockPurify)
    assert.equal(result, "<p>Clean</p>")
    assert.equal(capturedHtml, "<div class='ng-star'><p>Clean</p></div>")
    assert.deepEqual(capturedConfig, SANITIZE_CONFIG)
})

test("sanitizeHtml returns raw HTML when DOMPurify is unavailable", () => {
    const raw = "<p>Fallback</p>"
    assert.equal(sanitizeHtml(raw, null), raw)
})

test("registerCodeSpanUnwrapHook unwraps spans inside pre/code once", () => {
    const hooks = []
    const mockPurify = {
        addHook(name, fn) {
            hooks.push({ name, fn })
        }
    }

    registerCodeSpanUnwrapHook(mockPurify)
    registerCodeSpanUnwrapHook(mockPurify)
    assert.equal(hooks.length, 1)
    assert.equal(hooks[0].name, "afterSanitizeElements")

    const hookFn = hooks[0].fn
    let replacedWith = null
    hookFn({
        nodeName: "SPAN",
        childNodes: ["const", " x"],
        closest: (sel) => sel === "pre, code",
        replaceWith(...args) {
            replacedWith = args
        }
    })
    assert.deepEqual(replacedWith, ["const", " x"])

    let outsideReplaced = false
    hookFn({
        nodeName: "SPAN",
        childNodes: ["hi"],
        closest: () => null,
        replaceWith() {
            outsideReplaced = true
        }
    })
    assert.equal(outsideReplaced, false)
})
