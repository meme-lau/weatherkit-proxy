import assert from "node:assert/strict";
import test from "node:test";
import WeatherAlerts from "../src/class/WeatherAlerts.mjs";

const issuedTime = 1796781900;
const apple = (extra = {}) => ({ id: "00000000-0000-4000-8000-000000000001", description: "雷电黄色预警", severity: "MODERATE", issuedTime, urgency: "EXPECTED", responses: ["MONITOR"], ...extra });
const source = (extra = {}) => ({ description: "雷电黄色预警", eventName: "雷电黄色预警", severity: "moderate", issuedTime: "2026-12-09T02:05:00Z", source: "测试气象台", ...extra });

test("unrelated cancellation never falls back to the Apple array index", () => {
    const alerts = [apple()];
    const before = structuredClone(alerts);
    WeatherAlerts.mergeAlerts(alerts, [source({ description: "台风蓝色预警", eventName: "台风蓝色预警", cancelled: true })]);
    assert.deepEqual(alerts, before);
});

test("known Apple status remains authoritative even when a matched page says all clear", () => {
    const alerts = [apple()];
    WeatherAlerts.mergeAlerts(alerts, [source({ cancelled: true, responses: ["allClear"], urgency: "past" })]);
    assert.equal(alerts[0].urgency, "EXPECTED");
    assert.deepEqual(alerts[0].responses, ["MONITOR"]);
});

test("different Apple UUIDs and areas are neither deduplicated nor reordered", () => {
    const alerts = [apple({ areaId: "101010100", description: "暴雨红色预警", severity: "EXTREME" }), apple({ id: "00000000-0000-4000-8000-000000000002", areaId: "101010200", description: "暴雨橙色预警", severity: "SEVERE", issuedTime: issuedTime + 60 })];
    const before = structuredClone(alerts);
    WeatherAlerts.mergeAlerts(alerts, [source({ description: "台风蓝色预警", eventName: "台风蓝色预警" })]);
    assert.deepEqual(alerts, before);
});

for (const mismatch of [{ severity: "severe" }, { issuedTime: "2026-12-09T02:06:00Z" }, { areaId: "101010200" }]) {
    test(`alert identity rejects mismatched ${Object.keys(mismatch)[0]}`, () => {
        const alerts = [apple({ areaId: "101010100" })];
        const before = structuredClone(alerts);
        WeatherAlerts.mergeAlerts(alerts, [source(mismatch)]);
        assert.deepEqual(alerts, before);
    });
}

test("missing original issuance or severity cannot establish an alert identity", () => {
    for (const incomplete of [{ issuedTime: 0 }, { severity: "UNKNOWN" }]) {
        const alerts = [apple(incomplete)];
        const before = structuredClone(alerts);
        WeatherAlerts.mergeAlerts(alerts, [source()]);
        assert.deepEqual(alerts, before);
    }
});

test("ambiguous page events and shared candidates do not force a match", () => {
    for (const [alerts, sources] of [
        [[apple()], [source(), source()]],
        [[apple(), apple({ id: "00000000-0000-4000-8000-000000000002" })], [source()]],
    ]) {
        const before = structuredClone(alerts);
        WeatherAlerts.mergeAlerts(alerts, sources);
        assert.deepEqual(alerts, before);
    }
});

test("unique generic Apple event can be enriched by matching severity and issuance", () => {
    const alerts = [apple({ description: "恶劣天气" })];
    WeatherAlerts.mergeAlerts(alerts, [source()]);
    assert.equal(alerts[0].description, "雷电黄色预警");
    assert.equal(alerts[0].id, "00000000-0000-4000-8000-000000000001");
});

test("a generic alert takes only the last unclaimed bulletin, independently of Apple and provider order", () => {
    const named = apple({ description: "寒冷" });
    const generic = apple({ id: "00000000-0000-4000-8000-000000000002", description: "极端天气" });
    const cold = source({ description: "寒冷黄色预警", eventName: undefined });
    const wind = source({ description: "强季风黄色预警", eventName: undefined });
    const orders = (a, b) => [
        [a, b],
        [b, a],
    ];
    for (const originals of orders(named, generic)) {
        for (const bulletins of orders(cold, wind)) {
            const result = WeatherAlerts.mergeAlerts(structuredClone(originals), bulletins);
            assert.deepEqual(
                result.map(item => item.description),
                originals.map(item => (item.id === named.id ? "寒冷黄色预警" : "强季风黄色预警")),
            );
        }
    }
});

test("unresolved or conflicting alerts cannot take a bulletin by elimination", () => {
    const named = apple();
    const generic = apple({ id: "00000000-0000-4000-8000-000000000002", description: "恶劣天气" });
    const second = apple({ id: "00000000-0000-4000-8000-000000000003", description: "极端天气" });
    const wind = source({ eventName: "强季风黄色预警", description: "强季风黄色预警" });
    const cold = source({ eventName: "寒冷黄色预警", description: "寒冷黄色预警" });
    for (const { originals, bulletins } of [
        { originals: [generic, second], bulletins: [wind, cold] },
        { originals: [named, generic, second], bulletins: [source(), wind] },
        { originals: [named, generic], bulletins: [source(), wind, cold] },
        { originals: [named, generic], bulletins: [source(), { ...wind, issuedTime: issuedTime + 60 }] },
        { originals: [named, generic, { ...second, description: named.description }], bulletins: [source(), wind] },
    ]) {
        const result = WeatherAlerts.mergeAlerts(structuredClone(originals), bulletins);
        assert.deepEqual(
            result.map(item => item.description),
            originals.map(item => item.description),
        );
    }
});

test("use the concrete Apple phenomenon before assigning a generic title by elimination", () => {
    const cold = source({ description: "寒冷黄色预警", eventName: undefined });
    const wind = source({ description: "强季风黄色预警", eventName: undefined });
    const generic = apple({ description: "恶劣天气", phenomenon: "雷电" });
    const named = apple({ id: "00000000-0000-4000-8000-000000000002", description: "寒冷" });
    WeatherAlerts.mergeAlerts([generic, named], [cold, wind]);
    assert.equal(generic.description, "恶劣天气");
    assert.equal(named.description, "寒冷黄色预警");
    const specific = apple({ description: "极端天气警报。", phenomenon: "强季风" });
    WeatherAlerts.mergeAlerts([specific], [cold, wind]);
    assert.equal(specific.description, "强季风黄色预警");
    for (const phenomenon of ["Other", "Met", "11B01", "其他", "未知"]) {
        const alert = apple({ description: "极端天气警报", phenomenon });
        WeatherAlerts.mergeAlerts([alert], [wind]);
        assert.equal(alert.description, "强季风黄色预警");
    }
});

test("a cancellation cannot rename a known active alert or attach allClear when responses are empty", () => {
    for (const status of [{ urgency: "EXPECTED", responses: [] }, { urgency: "UNKNOWN", responses: ["MONITOR"] }, { urgency: "IMMEDIATE" }]) {
        const target = apple(status);
        const before = structuredClone(target);
        WeatherAlerts.mergeAlerts([target], [source({ description: "测试气象台解除雷电黄色预警", cancelled: true, urgency: "past", responses: ["allClear"] })]);
        assert.deepEqual(target, before);
    }
});
