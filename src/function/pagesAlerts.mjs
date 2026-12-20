import { Console } from "../utils/Console.mjs";

export const ALERTS_PATH = "/api/alerts";

export function validRelaySecret(value) {
    return typeof value === "string" && /^[a-zA-Z0-9._~-]{32,256}$/.test(value);
}

function validAlert(item, areaId) {
    if (item?.areaId !== areaId || typeof item.description !== "string" || !item.description.trim()) return false;
    if (typeof item.issuedTime !== "string" || !Number.isFinite(Date.parse(item.issuedTime))) return false;
    if (!Array.isArray(item.guidelines) || !item.guidelines.every(line => typeof line === "string")) return false;
    return ["message", "source", "severity", "urgency"].every(key => typeof item[key] === "string");
}

// Only server settings determine the destination. Never forward Apple headers or the original URL.
export default async function pagesAlerts(region, language, env) {
    const start = Date.now();
    const fail = (outcome, status) => {
        Console.warn("WeatherAlerts.pages", { outcome, status, elapsedMs: Date.now() - start });
    };
    const token = env.QWEATHER_PAGES_SECRET?.trim();
    const url = URL.parse(env.QWEATHER_PAGES_URL.trim());
    if (!validRelaySecret(token) || url?.protocol !== "https:" || url.href !== url.origin + "/") return fail("invalid-configuration");
    if (region.length > 128 || region.startsWith("wk3_")) return fail("invalid-region");
    url.pathname = ALERTS_PATH;
    url.searchParams.set("region", region);
    url.searchParams.set("lang", /^en(?:-|$)/i.test(language) ? "en" : "zh-CN");
    try {
        const response = await globalThis.fetch(url.href, {
            headers: { Authorization: "Bearer " + token, Accept: "application/json" },
            redirect: "error",
            signal: AbortSignal.timeout(5000),
        });
        if (response.status !== 200 || !/^application\/json(?:;|$)/i.test(response.headers.get("content-type") ?? "")) {
            await response.body?.cancel();
            const reason = response.status === 424 && response.headers.get("X-Weather-Source-Error");
            if (reason === "cloudflare-challenge" || reason === "upstream-forbidden") return fail(reason, response.status);
            return fail("invalid-response", response.status);
        }
        const data = await response.json();
        const areaId = region.slice(-9);
        if (data?.region !== region || !Array.isArray(data.alerts) || !data.alerts.every(item => validAlert(item, areaId))) return fail("invalid-payload");
        const { alerts, areaName, source } = data;
        Console.info("WeatherAlerts.pages", { count: alerts.length, elapsedMs: Date.now() - start });
        return { alerts, areaName, source };
    } catch (error) {
        return fail(["TimeoutError", "AbortError"].includes(error?.name) ? "timeout" : "unavailable");
    }
}
