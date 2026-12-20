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

test("a concrete phenomenon disambiguates generic Apple titles without guessing by severity", () => {
    const cold = source({ description: "寒冷黄色预警", eventName: "寒冷黄色预警" });
    const original = apple({ description: "极端天气", phenomenon: "寒冷" });
    WeatherAlerts.mergeAlerts([original], [source()]);
    assert.equal(original.description, "极端天气");
    WeatherAlerts.mergeAlerts([original], [source(), cold]);
    assert.equal(original.description, "寒冷黄色预警");
    assert.equal(original.phenomenon, "寒冷黄色预警");
});

test("generic phenomenon and short Apple title are enriched together", () => {
    const original = apple({ description: "雷电", phenomenon: "极端天气" });
    WeatherAlerts.mergeAlerts([original], [source()]);
    assert.equal(original.description, "雷电黄色预警");
    assert.equal(original.phenomenon, "雷电黄色预警");
});

test("minute precision never crosses a minute or relaxes second-precision or generic matches", () => {
    const minute = source({ issuedTimePrecision: "minute" });
    for (const [original, page] of [
        [apple({ issuedTime: issuedTime - 1 }), minute],
        [apple({ issuedTime: issuedTime + 60 }), minute],
        [apple({ issuedTime: issuedTime + 1 }), source()],
        [apple({ issuedTime: issuedTime + 1, description: "极端天气", phenomenon: "Met" }), minute],
        [apple({ areaId: "442000" }), source({ areaId: "101281701" })],
        [apple({ areaId: "442000", areaName: "中山市" }), source({ areaId: "101280601", areaIdFromPage: true, areaName: "深圳市" })],
        [apple({ areaId: "101010100" }), source({ areaId: "101281701", areaIdFromPage: true })],
    ]) {
        const before = structuredClone(original);
        WeatherAlerts.mergeAlerts([original], [page]);
        assert.deepEqual(original, before);
    }
});
