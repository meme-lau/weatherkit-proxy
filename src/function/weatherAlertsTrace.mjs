import { ByteBuffer } from "flatbuffers";
import WeatherKit2 from "../class/WeatherKit2.mjs";
import WeatherKit3 from "../class/WeatherKit3.mjs";
import { Console } from "../utils/Console.mjs";
import { requestedDataSets } from "./parseWeatherKitURL.mjs";

const urgencyValues = new Set(["UNKNOWN", "IMMEDIATE", "EXPECTED", "FUTURE", "PAST"]);
const responseValues = new Set(["UNKNOWN", "NONE", "SHELTER", "EVACUATE", "PREPARE", "EXECUTE", "AVOID", "MONITOR", "ASSESS", "ALLCLEAR", "ALL_CLEAR"]);

function time(value) {
    if (typeof value === "number" && Number.isFinite(value)) return value;
    if (typeof value === "string" && /^\d{4}-\d{2}-\d{2}T[\d:.+Z-]{8,24}$/.test(value)) return value;
}

function summarize(response, version, name = "weatherAlerts") {
    try {
        if ((response.status ?? response.statusCode) !== 200) return { state: "notDecoded" };
        const format = Object.entries(response.headers ?? {})
            .find(([key]) => key.toLowerCase() === "content-type")?.[1]
            ?.split(";")[0];
        const body = response.body;
        const raw = body instanceof Uint8Array || body instanceof ArrayBuffer || (typeof body === "string" && body.length) ? body : response.bodyBytes;
        let product;
        if (format === "application/vnd.apple.flatbuffer") {
            if (!(raw instanceof Uint8Array || raw instanceof ArrayBuffer)) return { state: "decodeFailed" };
            const buffer = new ByteBuffer(raw instanceof Uint8Array ? raw : new Uint8Array(raw));
            if (version === "v3") {
                const decoded = WeatherKit3.decodeProducts(buffer, [name]);
                if (decoded.failed.has(name)) return { state: "decodeFailed" };
                product = decoded.products[name];
            } else product = WeatherKit2.decode(buffer, [name])[name];
        } else if (format === "application/json" || format === "text/json") {
            if ((raw?.byteLength ?? raw?.length ?? 0) > 4 * 1024 * 1024) return { state: "notDecoded" };
            product = JSON.parse(typeof raw === "string" ? raw : new TextDecoder("utf-8", { fatal: true }).decode(raw))[name];
        } else return { state: "notDecoded" };
        if (!product || typeof product !== "object") return { state: "missing" };
        const alerts = Array.isArray(product.alerts) ? product.alerts : [];
        const metadata = product.metadata ?? {};
        const freshness = {
            expireTime: time(metadata.expireTime),
            readTime: time(metadata.readTime),
            reportedTime: time(metadata.reportedTime),
            temporarilyUnavailable: typeof metadata.temporarilyUnavailable === "boolean" ? metadata.temporarilyUnavailable : undefined,
        };
        if (name === "currentWeather") return { state: "present", metadata: freshness };
        if (name === "forecastNextHour") return { state: "present", metadata: freshness, minutes: Array.isArray(product.minutes) ? product.minutes.length : 0, forecastStart: time(product.forecastStart), forecastEnd: time(product.forecastEnd) };
        return {
            state: "present",
            count: alerts.length,
            metadata: freshness,
            alerts: alerts.slice(0, 16).map(alert => ({
                urgency: urgencyValues.has(String(alert.urgency).toUpperCase()) ? alert.urgency : undefined,
                responses: (Array.isArray(alert.responses) ? alert.responses : []).filter(value => responseValues.has(String(value).toUpperCase())),
                effectiveTime: time(alert.effectiveTime),
                eventOnsetTime: time(alert.eventOnsetTime),
                eventEndTime: time(alert.eventEndTime),
                expireTime: time(alert.expireTime),
            })),
        };
    } catch {
        return { state: "decodeFailed" };
    }
}

/** Observe the actual incoming and encoded outgoing alert product without logging location, IDs, text or credentials. */
export default function createWeatherAlertsTrace(request, response) {
    const url = new URL(request.url);
    const version = url.hostname === "weatherkit.apple.com" ? url.pathname.match(/^\/api\/(v[23])\/weather\//)?.[1] : undefined;
    if (!version) return undefined;
    const userAgent = Object.entries(request.headers ?? {}).find(([key]) => key.toLowerCase() === "user-agent")?.[1] ?? "";
    const client = String(userAgent).match(/WeatherKit_(WeatherWidget|Weather|weatherd|destinationd)_(iOS|macOS)(?:_|\b)/);
    const input = summarize(response, version);
    const currentWeather = summarize(response, version, "currentWeather");
    const forecastNextHour = summarize(response, version, "forecastNextHour");
    return output => {
        try {
            Console.info("WeatherAlerts.trace", {
                version,
                client: client ? `${client[1]}_${client[2]}` : "other",
                requested: requestedDataSets(url).includes("weatherAlerts"),
                status: output.status ?? output.statusCode,
                input,
                output: summarize(output, version),
                currentWeather: { input: currentWeather, output: summarize(output, version, "currentWeather") },
                forecastNextHour: { input: forecastNextHour, output: summarize(output, version, "forecastNextHour") },
            });
        } catch {
            // Diagnostics must never change a weather response.
        }
    };
}
