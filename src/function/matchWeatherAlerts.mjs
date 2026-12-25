// Identity constraints adapted from patrickyanxxxxx/WeatherKit-WK3 24c3f93 (Apache-2.0).
import { alertCancellation } from "./isWeatherAlertCancellationText.mjs";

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

// Use the same suffix handling when displaying a title and re-matching it on click.
export function trimAlertTitle(title) {
    return String(title ?? "")
        .trim()
        .replace(/\s*[。．.!！]+$/gu, "")
        .replace(/\s*[[【][^\]】]+[\]】]\s*$/u, "")
        .replace(/\s*[。．.!！]+$/gu, "")
        .replace(/预警信号$/u, "预警")
        .replace(/預警信號$/u, "預警");
}

function title(text) {
    let value = trimAlertTitle(text).normalize("NFKC");
    value = value.replace(/^.+?(?:发布|發布|更新|变更|變更|解除|取消|撤销|撤消)\s*[:：]?\s*/, "");
    value = value.replace(/^(?:解除|取消|撤销|撤消)\s*/, "");
    const english = value.match(/^.+?\s+issues?\s*[:：]?\s+(.+)$/i);
    if (english) value = english[1].replace(/^(?:a|an|the)\s+/i, "");
    value = value.toLowerCase().replace(/[。．.!！]+$/u, "");
    const color = value.match(/(白|灰|绿|綠|蓝|藍|黄|黃|橙|红|紅|紫|黑)色|\b(white|gr[ae]y|green|blue|yellow|amber|orange|red|purple|black)\b/i)?.[0];
    const type = value
        .replace(/(?:白|灰|绿|綠|蓝|藍|黄|黃|橙|红|紅|紫|黑)色|\b(?:white|gr[ae]y|green|blue|yellow|amber|orange|red|purple|black)\b/gi, "")
        .replace(/\s+/g, "")
        .replace(/(?:预警(?:信号)?|預警(?:信號)?|警报|警報)+$/u, "");
    return { type, color, generic: !color && genericTitles.has(type) };
}

export function isGenericAlertTitle(value) {
    return title(value).generic;
}

function appleTitle(alert) {
    const primary = title(alert?.eventName || alert?.description);
    if (primary.type && !primary.generic) return primary;
    // A localized event name constrains a generic Apple title. Ignore CAP
    // categories (Met, Other, etc.) and opaque provider codes.
    const phenomenon = alert?.phenomenon;
    if (/\p{Script=Han}|\b(?:warning|watch|advisory|alert)\b/iu.test(phenomenon ?? "")) {
        const name = title(phenomenon);
        if (name.type && !name.generic) return name;
    }
    return primary;
}

/** Match events independently of source order; ambiguity never establishes identity. */
export default function matchWeatherAlerts(originals = [], sources = []) {
    const matches = originals.map(() => undefined);
    const reasons = originals.map(() => "unmatched");
    const events = sources.map(source => ({ name: title(source?.eventName || source?.description), cancelled: alertCancellation(source) === true }));
    const candidateIndexes = originals.map((original, index) => {
        const severity = alertSeverity(original?.severity);
        const issuedTime = alertIssuedTime(original?.issuedTime);
        if (!severity || !issuedTime) {
            reasons[index] = !issuedTime ? "missing-issued-time" : "unverified-severity";
            return [];
        }
        const identity = appleTitle(original);
        const cancelled = alertCancellation(original);
        const candidates = [];
        for (let sourceIndex = 0; sourceIndex < sources.length; sourceIndex++) {
            const source = sources[sourceIndex];
            const { name: candidate, cancelled: sourceCancelled } = events[sourceIndex];
            if (cancelled !== undefined && cancelled !== sourceCancelled) continue;
            if (!identity.type || !candidate.type || candidate.generic) continue;
            if (!identity.generic && (identity.type !== candidate.type || (identity.color && candidate.color && identity.color !== candidate.color))) continue;
            if (alertSeverity(source?.severity) !== severity || alertIssuedTime(source?.issuedTime) !== issuedTime) continue;
            if (original?.areaId && source?.areaId && original.areaId !== source.areaId) continue;
            candidates.push(sourceIndex);
        }
        if (candidates.length !== 1) reasons[index] = candidates.length ? "ambiguous-match" : "identity-mismatch";
        return candidates;
    });
    // Count before assigning so neither Apple's order nor the page order breaks ties.
    const directClaims = Array(sources.length).fill(0);
    const allClaims = Array(sources.length).fill(0);
    for (const indexes of candidateIndexes) {
        if (indexes.length === 1) directClaims[indexes[0]]++;
        for (const i of indexes) allClaims[i]++;
    }
    candidateIndexes.forEach((indexes, index) => {
        if (!indexes.length) return;
        // Eliminate only confirmed one-to-one matches. The remaining bulletin
        // must be unique in both directions, even among other unresolved alerts.
        const direct = indexes.length === 1;
        const remaining = direct ? indexes : indexes.filter(i => directClaims[i] !== 1);
        if (remaining.length !== 1) return;
        const [candidate] = remaining;
        const claims = direct ? directClaims[candidate] : allClaims[candidate];
        if (claims !== 1) reasons[index] = "shared-candidate";
        else {
            matches[index] = sources[candidate];
            reasons[index] = "matched";
        }
    });
    return { matches, reasons, matched: matches.filter(Boolean).length };
}
