/** A bulletin covering multiple areas cannot be treated as all-clear while it explicitly keeps a warning active. */
export default function isWeatherAlertCancellationText(...values) {
    const text = values.map(value => String(value ?? "")).join("\n");
    const compact = text.replace(/\s+/g, "");
    if (/(?:预警|預警|警报|警報|警示)(?:信号|信號)?(?:仍(?:然)?(?:在)?|继续|繼續|持续|持續)(?:生效|有效)/u.test(compact)) return false;
    return /(?:解除|取消|撤销|撤消).{0,30}(?:预警|預警|警报|警報|警示)|\b(?:cancelled|canceled|all[ -]?clear)\b/i.test(text);
}
