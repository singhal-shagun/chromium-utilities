;(function (global) {
    const HEALTH_CHECK_TIMEOUT_MS = 5000
    const MAX_ERROR_DETAIL_CHARS = 500

    /**
     * Extract a human-readable error detail from a non-OK companion HTTP response.
     * Prefers JSON `{ error }` / `{ message }` fields, falling back to plain text.
     */
    async function readResponseErrorDetail(response) {
        let bodyText = ""
        try {
            bodyText = await response.text()
        } catch {
            return ""
        }

        const trimmed = (bodyText || "").trim()
        if (!trimmed) {
            return ""
        }

        try {
            const parsed = JSON.parse(trimmed)
            if (parsed && typeof parsed === "object") {
                const msg =
                    typeof parsed.error === "string"
                        ? parsed.error
                        : typeof parsed.message === "string"
                          ? parsed.message
                          : ""
                if (msg.trim()) {
                    return msg.trim().slice(0, MAX_ERROR_DETAIL_CHARS)
                }
            }
        } catch {
            // Not JSON — fall back to raw text below
        }

        if (/^<!doctype\s+html|^<html[\s>]/i.test(trimmed)) {
            const titleMatch = trimmed.match(/<title[^>]*>([\s\S]*?)<\/title>/i)
            const title = titleMatch ? titleMatch[1].trim() : ""
            return title
                ? title.slice(0, MAX_ERROR_DETAIL_CHARS)
                : response.statusText || "Service unavailable"
        }

        return trimmed.slice(0, MAX_ERROR_DETAIL_CHARS)
    }

    /**
     * Call the companion app's health-check endpoint and throw an Error with
     * the server-reported reason when unavailable or unhealthy.
     */
    async function checkCompanionHealth(baseUrl, fetchImpl = fetch) {
        const url = `${baseUrl.replace(/\/+$/, "")}/api/companion-app-connection-test`
        const fetchOptions = { method: "GET" }
        if (
            typeof AbortSignal !== "undefined" &&
            typeof AbortSignal.timeout === "function"
        ) {
            fetchOptions.signal = AbortSignal.timeout(HEALTH_CHECK_TIMEOUT_MS)
        }

        let response
        try {
            response = await fetchImpl(url, fetchOptions)
        } catch (err) {
            throw new Error(
                `Companion app not reachable at ${baseUrl}. ` +
                    `Make sure it is running and allowed (host_permissions). ` +
                    `Original error: ${err.message}`
            )
        }

        if (!response.ok) {
            const detail = await readResponseErrorDetail(response)
            throw new Error(
                detail
                    ? `Health check returned ${response.status}: ${detail}`
                    : `Health check returned ${response.status}`
            )
        }
    }

    const CompanionApi = {
        readResponseErrorDetail,
        checkCompanionHealth
    }

    global.CompanionApi = CompanionApi

    if (typeof module !== "undefined" && module.exports) {
        module.exports = CompanionApi
    }
})(typeof window !== "undefined" ? window : globalThis)
