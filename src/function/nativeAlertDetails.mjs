// Event locator design adapted from patrickyanxxxxx/WeatherKit-WK3 24c3f93 (Apache-2.0).
import QWeather from "../class/QWeather.mjs";
import WeatherAlerts from "../class/WeatherAlerts.mjs";
import { alertCancellation } from "./isWeatherAlertCancellationText.mjs";
import matchWeatherAlerts, { alertIssuedTime, alertSeverity } from "./matchWeatherAlerts.mjs";

const PREFIX = "wk3_";
const MAX_IDS = 16384,
    MAX_JSON_BYTES = 12000,
    MAX_ALERTS = 32;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const base64url = bytes =>
    btoa(String.fromCharCode(...bytes))
        .replace(/\+/g, "-")
        .replace(/\//g, "_")
        .replace(/=+$/, "");

export function isNativeAlertDetailsID(ids) {
    return typeof ids === "string" && ids.startsWith(PREFIX);
}

function exactKeys(value, keys) {
    if (!value || typeof value !== "object" || Array.isArray(value) || Object.keys(value).length !== keys.length || keys.some(key => !Object.hasOwn(value, key))) throw new TypeError("Invalid event locator shape");
}

function languageTag(value) {
    if (typeof value !== "string" || value.length > 64 || !/^[a-zA-Z]{2,8}(?:-[a-zA-Z0-9]{1,8})*$/.test(value)) throw new TypeError("Invalid alert language");
}

function validate(payload) {
    exactKeys(payload, ["region", "alerts"]);
    if (typeof payload.region !== "string" || payload.region.length > 128 || !QWeather.IsWeatherAlertPageIdentifier(payload.region)) throw new TypeError("Invalid alert region");
    if (!Array.isArray(payload.alerts) || !payload.alerts.length || payload.alerts.length > MAX_ALERTS) throw new RangeError("Invalid alert count");
    const used = new Set();
    for (const alert of payload.alerts) {
        // Older installed links have only the five original identity fields.
        const optional = ["expireTime", "eventEndTime", "cancelled"].filter(key => Object.hasOwn(alert, key));
        exactKeys(alert, ["id", "description", "severity", "issuedTime", "areaId", ...optional]);
        for (const key of optional) {
            const value = alert[key];
            if (key === "cancelled" ? typeof value !== "boolean" : !Number.isInteger(value) || alertIssuedTime(value) !== value) throw new TypeError("Invalid alert status or time");
        }
        if (typeof alert.id !== "string" || !UUID.test(alert.id) || used.has(alert.id)) throw new TypeError("Invalid alert UUID");
        used.add(alert.id);
        if (typeof alert.description !== "string" || !alert.description.trim() || alert.description.length > 512) throw new TypeError("Invalid alert title");
        if (!alertSeverity(alert.severity) || alertSeverity(alert.severity) !== alert.severity || !alertIssuedTime(alert.issuedTime) || alertIssuedTime(alert.issuedTime) !== alert.issuedTime) throw new TypeError("Invalid alert identity");
        if (typeof alert.areaId !== "string" || alert.areaId.length > 128 || !/^[a-zA-Z0-9_.:-]*$/.test(alert.areaId)) throw new TypeError("Invalid alert area");
    }
    return payload;
}

export function buildNativeAlertDetailsURL({ identifier, language = "zh-CN", timezone, alerts }) {
    languageTag(language);
    if (timezone !== undefined && (typeof timezone !== "string" || !/^[a-zA-Z0-9_+/-]{1,128}$/.test(timezone))) throw new TypeError("Invalid alert timezone");
    if (!Array.isArray(alerts) || !alerts.length || alerts.length > MAX_ALERTS) throw new RangeError("Invalid alert count");
    const payload = validate({
        region: identifier,
        alerts: alerts.map(alert => ({
            id: typeof alert.id === "string" ? alert.id.toLowerCase() : alert.id,
            description: alert.description,
            severity: alertSeverity(alert.severity),
            issuedTime: alertIssuedTime(alert.issuedTime),
            areaId: alert.areaId || "",
            ...(alert.expireTime ? { expireTime: alertIssuedTime(alert.expireTime) } : {}),
            ...(alert.eventEndTime ? { eventEndTime: alertIssuedTime(alert.eventEndTime) } : {}),
            cancelled: alertCancellation(alert) === true,
        })),
    });
    const bytes = new TextEncoder().encode(JSON.stringify(payload));
    if (bytes.length > MAX_JSON_BYTES) throw new RangeError("Alert locator too large");
    // Keep the public nine-digit suffix and lang-first query compatible with
    // already-installed client rewrite rules; the complete identity stays in the payload.
    const ids = `${PREFIX}${base64url(bytes)}-${payload.region.match(/-(\d{9})$/)[1]}`;
    if (ids.length > MAX_IDS) throw new RangeError("Alert locator too long");
    const url = new URL("https://weatherkit.apple.com/alertDetails/index.html");
    url.searchParams.set("lang", language);
    url.searchParams.set("ids", ids);
    url.searchParams.set("party", "qweather");
    if (timezone !== undefined) url.searchParams.set("timezone", timezone);
    return url.toString();
}

function parse(ids) {
    if (!isNativeAlertDetailsID(ids) || ids.length > MAX_IDS) throw new TypeError("Invalid alert locator");
    const locator = ids.match(/^wk3_([a-zA-Z0-9_-]+)-(\d{9})$/);
    if (!locator) throw new TypeError("Invalid alert locator");
    const encoded = locator[1];
    if (!/^[a-zA-Z0-9_-]+$/.test(encoded) || encoded.length % 4 === 1) throw new TypeError("Invalid alert encoding");
    const binary = atob(encoded.replace(/-/g, "+").replace(/_/g, "/") + "=".repeat((4 - (encoded.length % 4)) % 4));
    const bytes = Uint8Array.from(binary, value => value.charCodeAt(0));
    if (bytes.length > MAX_JSON_BYTES || base64url(bytes) !== encoded) throw new TypeError("Invalid alert encoding");
    const payload = validate(JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes)));
    if (!payload.region.endsWith(`-${locator[2]}`)) throw new TypeError("Mismatched alert region");
    return payload;
}

/** Re-match the public page at click time; return only the original events and UUIDs. */
export async function resolveNativeAlertDetails(ids, language, fetchAlerts) {
    const payload = parse(ids);
    languageTag(language);
    const extracted = await fetchAlerts(payload.region, language, alerts => matchWeatherAlerts(payload.alerts, alerts).matched === payload.alerts.length);
    const { matches, matched } = matchWeatherAlerts(payload.alerts, Array.isArray(extracted?.alerts) ? extracted.alerts : []);
    if (matched !== payload.alerts.length) throw new Error("Missing or ambiguous alert identity");
    const country = /-101\d{6}$/.test(payload.region) ? "CN" : "";
    return matches.map((source, index) => {
        const detail = WeatherAlerts.Build({ ...extracted, alerts: [source] }, { identifier: payload.region, language, countryCode: country, eventSource: country, attributionUrl: QWeather.BuildWeatherAlertPageURL(payload.region, language, false)?.toString() })[0];
        const { id, expireTime, eventEndTime } = payload.alerts[index];
        if (expireTime) detail.expireTime = new Date(expireTime * 1000).toISOString();
        if (eventEndTime) detail.eventEndTime = new Date(eventEndTime * 1000).toISOString();
        return { ...detail, id, detailsUrl: `#${id}`, precedence: index };
    });
}
