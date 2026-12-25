import { Console } from "../utils/Console.mjs";
import { alertCancellation } from "./isWeatherAlertCancellationText.mjs";
import { alertIssuedTime, alertSeverity } from "./matchWeatherAlerts.mjs";

const MAX_BYTES = 512 * 1024;

async function readBulletins(response) {
    const reader = response.body.getReader();
    const decoder = new TextDecoder();
    let size = 0;
    let text = "";
    for (;;) {
        const { done, value } = await reader.read();
        if (done) return JSON.parse(text + decoder.decode());
        size += value.byteLength;
        if (size > MAX_BYTES) {
            await reader.cancel();
            throw new RangeError("Alert response too large");
        }
        text += decoder.decode(value, { stream: true });
    }
}

const validText = (value, max) => typeof value === "string" && value.length <= max && Boolean(value.trim());

// Whitelist bulletin fields. Provider IDs, tokens and detail links never replace Apple's.
function fromBulletin(row, areaId, attributionURL) {
    if (row?.areaId !== areaId || row.attributionURL !== attributionURL) return;
    if (!validText(row.description, 512) || !validText(row.source, 256) || !validText(row.areaName, 256)) return;
    if (typeof row.issuedTime !== "string" || !alertIssuedTime(row.issuedTime) || !alertSeverity(row.severity)) return;
    if (!Array.isArray(row.messages) || !row.messages.length || row.messages.length > 3 || !row.messages.every(m => validText(m?.text, 32768))) return;
    const [message, standard, guide] = row.messages.map(m => m.text);
    const cancelled = alertCancellation({ description: row.description, message, urgency: row.urgency, responses: row.responses });
    return {
        areaId,
        areaName: row.areaName,
        source: row.source,
        description: row.description,
        issuedTime: row.issuedTime,
        reportedAt: row.issuedTime,
        severity: row.severity.toLowerCase(),
        urgency: cancelled ? "past" : "unknown",
        message,
        standard,
        guidelines: guide ? guide.split("\n") : [],
    };
}

export default async function iringoAlerts(region, language, attributionURL, signal) {
    if (region.length > 128 || region.startsWith("wk3_")) return;
    const start = Date.now();
    const fail = (outcome, status) => {
        Console.warn("WeatherAlerts.iRingo", { outcome, status, elapsedMs: Date.now() - start });
    };
    const areaId = region.slice(-9);
    const url = new URL("https://weatherkit.pages.dev/api/v1/weatherAlerts");
    url.searchParams.set("lang", /^en(?:-|$)/i.test(language) ? "en" : "zh-CN");
    url.searchParams.set("ids", region);
    if (areaId.startsWith("101")) url.searchParams.set("country", "CN");
    try {
        const response = await globalThis.fetch(url.href, {
            headers: { Accept: "application/json" },
            redirect: "error",
            signal,
        });
        if (response.status !== 200 || !/^application\/json(?:;|$)/i.test(response.headers.get("content-type") ?? "")) {
            await response.body?.cancel();
            return fail("invalid-response", response.status);
        }
        const rows = await readBulletins(response);
        if (!Array.isArray(rows) || rows.length > 32) return fail("invalid-payload");
        const alerts = rows.map(row => fromBulletin(row, areaId, attributionURL));
        if (alerts.some(item => !item)) return fail("invalid-payload");
        Console.info("WeatherAlerts.iRingo", { count: alerts.length, elapsedMs: Date.now() - start });
        return { alerts, areaName: alerts[0]?.areaName ?? "", source: alerts[0]?.source ?? "QWeather" };
    } catch (error) {
        if (signal.aborted) return;
        return fail(["TimeoutError", "AbortError"].includes(error?.name) ? "timeout" : "unavailable");
    }
}
