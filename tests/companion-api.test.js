const test = require("node:test")
const assert = require("node:assert/strict")

const {
    readResponseErrorDetail,
    checkCompanionHealth
} = require("../src/core/companion-api")

test("readResponseErrorDetail extracts JSON error field", async () => {
    const res = new Response(
        JSON.stringify({
            ok: false,
            error: "Missing required environment variables: LLM_API_KEY, LLM_ENDPOINT, LLM_MODEL"
        }),
        { status: 503 }
    )
    const detail = await readResponseErrorDetail(res)
    assert.equal(
        detail,
        "Missing required environment variables: LLM_API_KEY, LLM_ENDPOINT, LLM_MODEL"
    )
})

test("readResponseErrorDetail falls back to plain text when not JSON", async () => {
    const res = new Response("Bad Gateway", { status: 502 })
    const detail = await readResponseErrorDetail(res)
    assert.equal(detail, "Bad Gateway")
})

test("readResponseErrorDetail extracts title from HTML error pages", async () => {
    const html =
        "<!DOCTYPE html><html lang=\"en\"><head><title>502 - Bad Gateway</title><style>body{}</style></head><body>Oops</body></html>"
    const res = new Response(html, { status: 502, statusText: "Bad Gateway" })
    const detail = await readResponseErrorDetail(res)
    assert.equal(detail, "502 - Bad Gateway")
})

test("readResponseErrorDetail returns empty string for empty body", async () => {
    const res = new Response("", { status: 503 })
    const detail = await readResponseErrorDetail(res)
    assert.equal(detail, "")
})

test("checkCompanionHealth includes server error message on 503", async () => {
    const mockFetch = async () =>
        new Response(
            JSON.stringify({
                ok: false,
                error: "Missing required environment variables: LLM_API_KEY, LLM_ENDPOINT, LLM_MODEL"
            }),
            { status: 503 }
        )

    await assert.rejects(
        () => checkCompanionHealth("https://api.shagun-agent.localhost", mockFetch),
        {
            message:
                "Health check returned 503: Missing required environment variables: LLM_API_KEY, LLM_ENDPOINT, LLM_MODEL"
        }
    )
})

test("checkCompanionHealth wraps network errors with actionable context", async () => {
    const mockFetch = async () => {
        throw new TypeError("Failed to fetch")
    }

    await assert.rejects(
        () => checkCompanionHealth("https://api.shagun-agent.localhost", mockFetch),
        /Companion app not reachable at https:\/\/api\.shagun-agent\.localhost.*Failed to fetch/
    )
})

test("checkCompanionHealth resolves on 200 OK", async () => {
    const mockFetch = async () =>
        new Response(JSON.stringify({ ok: true }), { status: 200 })

    await assert.doesNotReject(() =>
        checkCompanionHealth("https://api.shagun-agent.localhost", mockFetch)
    )
})
