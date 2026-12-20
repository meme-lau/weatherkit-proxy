// Identity constraints adapted from patrickyanxxxxx/WeatherKit-WK3 24c3f93 (Apache-2.0).
const severities = new Set(["EXTREME", "SEVERE", "MODERATE", "MINOR"]);
const genericTitles = new Set(["恶劣天气", "惡劣天氣", "极端天气", "極端天氣", "severeweather", "severeweatheralert", "extremeweather", "extremeweatheralert", "weatheralert", "other", "unknown", "其他", "其它", "未知"]);

export function alertSeverity(value) {
    const severity = typeof value === "string" ? value.toUpperCase() : "";
    return severities.has(severity) ? severity : undefined;
}

export function alertIssuedTime(value) {
    const seconds = typeof value === "number" ? value : typeof value === "string" ? Date.parse(value) / 1000 : Number.NaN;
    return Number.isInteger(seconds) && seconds > 0 && seconds <= 0xffffffff ? seconds : undefined;
}

function title(text) {
    let value = String(text || "")
        .normalize("NFKC")
        .trim();
    value = value.replace(/^.+?(?:发布|發布|更新|变更|變更|解除|取消|撤销|撤消)\s*[:：]?\s*/, "");
    value = value.replace(/^(?:解除|取消|撤销|撤消)\s*/, "");
    const english = value.match(/^.+?\s+issues?\s*[:：]?\s+(.+)$/i);
    if (english) value = english[1].replace(/^(?:a|an|the)\s+/i, "");
    value = value.toLowerCase().replace(/[。．.!！]+$/u, "");
    const color = value.match(/(白|灰|绿|綠|蓝|藍|黄|黃|橙|红|紅|紫|黑)色|\b(white|gr[ae]y|green|blue|yellow|amber|orange|red|purple|black)\b/i)?.[0];
    const type = value
        .replace(/(?:白|灰|绿|綠|蓝|藍|黄|黃|橙|红|紅|紫|黑)色|\b(?:white|gr[ae]y|green|blue|yellow|amber|orange|red|purple|black)\b/gi, "")
        .replace(/\s+/g, "")
        .replace(/(?:预警(?:信号)?|預警(?:信號)?)+$/u, "");
    return { type, color, generic: !color && genericTitles.has(type) };
}

function appleTitle(alert) {
    const primary = title(alert?.eventName || alert?.description);
    // A Chinese card can carry the event in the second line ("极端天气" / "寒冷").
    // CAP categories and provider codes such as Met are not localized event names.
    if ((!primary.type || primary.generic) && /\p{Script=Han}/u.test(alert?.phenomenon ?? "")) {
        const phenomenon = title(alert.phenomenon);
        if (phenomenon.type && !phenomenon.generic) return phenomenon;
    }
    return primary;
}

function compatibleArea(original, source) {
    if (!original.areaId || !source.areaId || original.areaId === source.areaId) return true;
    // The city code inferred from Apple's QWeather page is not an administrative
    // division code. Explicit event areas and comparable city codes must agree.
    if (!source.areaIdFromPage || !/^101\d{6}$/.test(source.areaId) || !/^\d{6}$/.test(original.areaId)) return false;
    const city = name =>
        String(name ?? "")
            .trim()
            .replace(/市$/u, "");
    return !original.areaName || !source.areaName || city(original.areaName) === city(source.areaName);
}

/** Match events independently of source order; ambiguity never establishes identity. */
export default function matchWeatherAlerts(originals = [], sources = []) {
    const matches = originals.map(() => undefined);
    const reasons = originals.map(() => "unmatched");
    const events = sources.map((source, index) => ({ index, source, name: title(source?.eventName || source?.description) }));
    const candidateIndexes = originals.map((original, index) => {
        const reject = reason => {
            reasons[index] = reason;
            return undefined;
        };
        const severity = alertSeverity(original?.severity);
        const issuedTime = alertIssuedTime(original?.issuedTime);
        if (!issuedTime) return reject("missing-issued-time");
        if (!severity) return reject("unverified-severity");
        const identity = appleTitle(original);
        let candidates = events.filter(({ name }) => {
            if (!identity.type || !name.type || name.generic) return false;
            return identity.generic || (identity.type === name.type && (!identity.color || !name.color || identity.color === name.color));
        });
        if (!candidates.length) return reject("title-mismatch");
        candidates = candidates.filter(({ source }) => alertSeverity(source.severity) === severity);
        if (!candidates.length) return reject("severity-mismatch");
        candidates = candidates.filter(({ source }) => compatibleArea(original, source));
        if (!candidates.length) return reject("area-mismatch");
        candidates = candidates.filter(({ source }) => {
            const published = alertIssuedTime(source.issuedTime);
            if (published === issuedTime) return true;
            return !identity.generic && source.issuedTimePrecision === "minute" && published === issuedTime - (issuedTime % 60);
        });
        if (!candidates.length) return reject("issued-time-mismatch");
        if (candidates.length > 1) return reject("ambiguous-match");
        return candidates[0].index;
    });
    const uses = new Map();
    for (const candidate of candidateIndexes) if (candidate !== undefined) uses.set(candidate, (uses.get(candidate) ?? 0) + 1);
    candidateIndexes.forEach((candidate, index) => {
        if (candidate === undefined) return;
        if (uses.get(candidate) !== 1) reasons[index] = "shared-candidate";
        else {
            matches[index] = sources[candidate];
            reasons[index] = "matched";
        }
    });
    return { matches, reasons, matched: matches.filter(Boolean).length };
}
