// Event locator design adapted from patrickyanxxxxx/WeatherKit-WK3 24c3f93 (Apache-2.0).

import ColorfulClouds from "../class/ColorfulClouds.mjs";
import QWeather from "../class/QWeather.mjs";
import WeatherAlerts from "../class/WeatherAlerts.mjs";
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
    const summary = payload?.mode === "summary";
    exactKeys(payload, summary ? ["region", "alerts", "mode"] : ["region", "alerts"]);
    if (summary && !/-101\d{6}$/.test(payload.region)) throw new TypeError("Invalid summary region");
    if (typeof payload.region !== "string" || payload.region.length > 128 || !QWeather.IsWeatherAlertPageIdentifier(payload.region)) throw new TypeError("Invalid alert region");
    if (!Array.isArray(payload.alerts) || !payload.alerts.length || payload.alerts.length > MAX_ALERTS) throw new RangeError("Invalid alert count");
    const used = new Set();
    for (const alert of payload.alerts) {
        const keys = ["id", "description", "severity", "issuedTime", "areaId"];
        if (summary) {
            keys.push("effectiveTime", "expireTime", "past");
            if (!alertIssuedTime(alert.effectiveTime) || alertIssuedTime(alert.effectiveTime) !== alert.effectiveTime) throw new TypeError("Invalid effective time");
            if (typeof alert.past !== "boolean" || (alert.expireTime !== 0 && alertIssuedTime(alert.expireTime) !== alert.expireTime)) throw new TypeError("Invalid summary status");
            if (!/^[\p{Script=Han}0-9（）()、· -]{1,80}$/u.test(alert.description)) throw new TypeError("Invalid Chinese summary");
        }
        exactKeys(alert, keys);
        if (typeof alert.id !== "string" || !UUID.test(alert.id) || used.has(alert.id)) throw new TypeError("Invalid alert UUID");
        used.add(alert.id);
        if (typeof alert.description !== "string" || !alert.description.trim() || alert.description.length > 512) throw new TypeError("Invalid alert title");
        if (!(summary && alert.severity === "UNKNOWN") && (!alertSeverity(alert.severity) || alertSeverity(alert.severity) !== alert.severity)) throw new TypeError("Invalid alert severity");
        if (!(summary && alert.issuedTime === 0) && (!alertIssuedTime(alert.issuedTime) || alertIssuedTime(alert.issuedTime) !== alert.issuedTime)) throw new TypeError("Invalid alert issue time");
        if (typeof alert.areaId !== "string" || alert.areaId.length > 128 || !/^[a-zA-Z0-9_.:-]*$/.test(alert.areaId)) throw new TypeError("Invalid alert area");
    }
    return payload;
}

export function buildNativeAlertDetailsURL({ identifier, language = "zh-CN", timezone, alerts, summary = false }) {
    languageTag(language);
    if (timezone !== undefined && (typeof timezone !== "string" || !/^[a-zA-Z0-9_+/-]{1,128}$/.test(timezone))) throw new TypeError("Invalid alert timezone");
    if (!Array.isArray(alerts) || !alerts.length || alerts.length > MAX_ALERTS) throw new RangeError("Invalid alert count");
    const payload = validate({
        region: identifier,
        ...(summary ? { mode: "summary" } : {}),
        alerts: alerts.map(alert => ({
            id: typeof alert.id === "string" ? alert.id.toLowerCase() : alert.id,
            description: alert.description,
            severity: alertSeverity(alert.severity) ?? (summary ? "UNKNOWN" : undefined),
            issuedTime: alertIssuedTime(alert.issuedTime) ?? (summary ? 0 : undefined),
            areaId: alert.areaId || "",
            ...(summary
                ? { effectiveTime: alertIssuedTime(alert.effectiveTime) || alertIssuedTime(alert.issuedTime) || alertIssuedTime(alert.eventOnsetTime), expireTime: alertIssuedTime(alert.expireTime) || 0, past: alert.urgency === "PAST" || alert.responses?.some(value => /^(allclear|all_clear)$/i.test(value)) === true }
                : {}),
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

// A cold worker can resolve the same city without sending the user's GPS or
// putting a provider credential or bulletin text into the Apple URL.
export async function caiyunCityAlerts(region, language, settings, cachedProvider) {
    if (!settings.Weather?.Replace?.includes("CN") || ![settings.Weather?.Provider, settings.AirQuality?.Current?.Pollutants?.Provider].includes("ColorfulClouds")) return [];
    const cached = await cachedProvider?.realtimeAlerts?.(true);
    if (cached !== undefined) return cached;
    const city = await QWeather.alertCity(region, language);
    if (!city || !settings.API?.ColorfulClouds?.Token) return [];
    return new ColorfulClouds({ ...city, version: "v1", country: "CN", language, includeAlerts: true }, settings.API.ColorfulClouds.Token).realtimeAlerts();
}

/** Re-match at click time; return only the original events and UUIDs. */
export async function resolveNativeAlertDetails(ids, language, fetchAlerts) {
    const payload = parse(ids);
    languageTag(language);
    const summary = payload.mode === "summary";
    const extracted = await fetchAlerts(payload.region, language, summary);
    const { matches, matched } = matchWeatherAlerts(payload.alerts, Array.isArray(extracted?.alerts) ? extracted.alerts : []);
    if (!summary && matched !== payload.alerts.length) throw new Error("Missing or ambiguous alert identity");
    const country = /-101\d{6}$/.test(payload.region) ? "CN" : "";
    return matches.map((source, index) => {
        const alert = payload.alerts[index];
        if (summary) {
            const issuedTime = alert.issuedTime ? new Date(alert.issuedTime * 1000).toISOString() : undefined;
            source = {
                ...(source ?? { description: alert.description, issuedTime, reportedAt: issuedTime, severity: alert.severity.toLowerCase(), source: "预警摘要", message: "暂未获取公告正文，请查看预警来源以确认最新信息。" }),
                effectiveTime: new Date(alert.effectiveTime * 1000).toISOString(),
                ...(alert.expireTime ? { expireTime: new Date(alert.expireTime * 1000).toISOString() } : {}),
                ...(alert.past ? { urgency: "past" } : {}),
            };
        }
        const detail = WeatherAlerts.Build({ ...extracted, alerts: [source] }, { identifier: payload.region, language, countryCode: country, eventSource: country, attributionUrl: QWeather.BuildWeatherAlertPageURL(payload.region, language, false)?.toString() })[0];
        const { id, areaId } = payload.alerts[index];
        return { ...detail, ...(areaId ? { areaId } : {}), id, detailsUrl: `#${id}`, precedence: index };
    });
}
