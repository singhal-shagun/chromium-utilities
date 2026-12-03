;(function (global) {
    const SANITIZE_CONFIG = {
        USE_PROFILES: { html: true },
        FORBID_TAGS: [
            "script",
            "style",
            "nav",
            "header",
            "footer",
            "aside",
            "iframe",
            "button"
        ],
        ALLOWED_ATTR: [
            "href",
            "src",
            "alt",
            "title",
            "colspan",
            "rowspan",
            "start",
            "type"
        ]
    }

    /**
     * Register a DOMPurify hook (once per instance) that unwraps `<span>`
     * syntax-highlighting wrappers inside `<pre>` and `<code>` blocks.
     */
    function registerCodeSpanUnwrapHook(purify) {
        if (
            !purify ||
            typeof purify.addHook !== "function" ||
            purify.__unwrapCodeSpansHooked
        ) {
            return
        }

        purify.addHook("afterSanitizeElements", (node) => {
            if (
                node &&
                node.nodeName === "SPAN" &&
                typeof node.closest === "function" &&
                node.closest("pre, code") &&
                typeof node.replaceWith === "function"
            ) {
                node.replaceWith(...node.childNodes)
            }
        })

        purify.__unwrapCodeSpansHooked = true
    }

    /**
     * Strip non-content tags, HTML comments, and styling/framework attributes
     * with DOMPurify before sending HTML to the companion app.
     */
    function sanitizeHtml(rawHtml, purify = global.DOMPurify) {
        if (purify && typeof purify.sanitize === "function") {
            registerCodeSpanUnwrapHook(purify)
            return purify.sanitize(rawHtml, SANITIZE_CONFIG)
        }
        return rawHtml
    }

    function extractBySelector(selector) {
        if (typeof selector !== "string" || !selector.trim()) {
            return {
                ok: false,
                count: 0,
                html: "",
                error: "Selector is empty."
            }
        }

        try {
            const elements = Array.from(document.querySelectorAll(selector))
            if (elements.length !== 1) {
                return {
                    ok: false,
                    count: elements.length,
                    html: "",
                    error:
                        elements.length === 0
                            ? "No elements matched."
                            : "Multiple elements matched."
                }
            }

            return {
                ok: true,
                count: 1,
                html: sanitizeHtml(elements[0].outerHTML),
                error: ""
            }
        } catch (error) {
            return {
                ok: false,
                count: 0,
                html: "",
                error: error.message || "Unable to evaluate selector."
            }
        }
    }

    global.__HTML_TO_MD_EXTRACT = extractBySelector

    if (typeof module !== "undefined" && module.exports) {
        module.exports = {
            extractBySelector,
            sanitizeHtml,
            registerCodeSpanUnwrapHook,
            SANITIZE_CONFIG
        }
    }
})(typeof window !== "undefined" ? window : globalThis)
