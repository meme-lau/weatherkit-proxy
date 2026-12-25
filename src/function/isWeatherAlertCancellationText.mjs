// Explicitly active, hypothetical and partial notices take precedence over a
// provider's inferred all-clear. Absence of a statement is not a cancellation.
function textState(...values) {
    const text = values.map(value => String(value ?? "")).join("\n");
    const compact = text
        .replace(/[ \t\u3000]/gu, "")
        .replace(/取消|撤销|撤消|撤銷/gu, "解除")
        .replace(/(?:预警|預警|警报|警報|警示)(?:信号|信號)?/gu, "预警")
        .replace(/部分(?:地區|区域|區域)/gu, "部分地区");
    const stillActive = /(?:仍|继续|繼續|持续|持續|维持|維持|正在).{0,12}(?:生效|有效)|(?:其余|其餘|其他|剩余).{0,12}(?:保持|维持|維持|继续|繼續|不变|不變)/u;
    const notFinal = /(?:未(?!来|來)|不(?!再符合)|无须|无需|無需|预计|預計|可能|(?<!已|经|經)[将將]|计划|計劃|拟|擬|明天|明日|如果|若|待)[^，。；\n]{0,24}解除/u;
    const partial = /部分地区[^，。；\n]{0,24}解除|解除[^，。；\n]{0,16}部分地区/u;
    const conditional = /解除(?:[^，。；\n]{0,30}预警)?(?:之?[后後前]|时|時|条件|條件)/u;
    if (stillActive.test(compact) || notFinal.test(compact) || partial.test(compact) || conditional.test(compact)) return false;
    if (/\b(?:still active|remains? in (?:force|effect)|(?:not|never|may|might|will|could|until|if|when|once|wait for|await)\b[^.!?\n]{0,48}\b(?:cancelled|canceled|all[ -]?clear))\b/i.test(text)) return false;
    if (/解除[^，。；\n]{0,30}预警|预警(?:已|已经|已經|现已|現已)解除/u.test(compact)) return true;
    if (/已(?:经|經)?[将將][^，。；\n]{0,30}预警解除/u.test(compact)) return true;
    if (/\b(?:cancelled|canceled|all[ -]?clear)\b/i.test(text)) return true;
}

export default function isWeatherAlertCancellationText(...values) {
    return textState(...values) === true;
}

/** True for cancelled, false for active, undefined if Apple supplied no status. */
export function alertCancellation(alert) {
    const state = textState(alert?.description, alert?.message);
    if (state !== undefined) return state;
    if (typeof alert?.cancelled === "boolean") return alert.cancelled;
    const urgency = String(alert?.urgency ?? "")
        .trim()
        .toUpperCase();
    const responses = Array.isArray(alert?.responses)
        ? alert.responses.map(value =>
              String(value)
                  .replace(/[\s_-]/g, "")
                  .toUpperCase(),
          )
        : [];
    if (urgency === "PAST" || responses.includes("ALLCLEAR")) return true;
    if (["IMMEDIATE", "EXPECTED", "FUTURE"].includes(urgency) || responses.some(value => !["UNKNOWN", "NONE"].includes(value))) return false;
}
