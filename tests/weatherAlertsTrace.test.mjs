import assert from "node:assert/strict";
import test from "node:test";
import { Builder, ByteBuffer } from "flatbuffers";
import WeatherKit2 from "../src/class/WeatherKit2.mjs";
import WeatherKit3 from "../src/class/WeatherKit3.mjs";
import { Response as processResponse } from "../src/process/Response.mjs";
import { Console } from "../src/utils/index.mjs";

function encode(products) {
    const builder = new Builder();
    builder.startObject(12);
    builder.finish(builder.endObject());
    const overlay = WeatherKit3.createOverlay(new ByteBuffer(builder.asUint8Array()));
    for (const [name, value] of Object.entries(products)) assert.equal(overlay.replace(name, value), true);
    return overlay.finish() ?? builder.asUint8Array();
}

const alertProduct = {
    metadata: { expireTime: 1800000300, readTime: 1800000000, temporarilyUnavailable: false },
    alerts: [{ id: "00000000-0000-4000-8000-000000000001", description: "PRIVATE_ALERT_TEXT", urgency: "EXPECTED", responses: ["MONITOR"], expireTime: 1800086400, eventEndTime: 1800086000 }],
};

function captureTrace(t) {
    const entries = [];
    t.mock.method(Console, "info", (tag, payload) => {
        if (tag === "WeatherAlerts.trace") entries.push(payload);
    });
    return entries;
}

test("background clear forecast remains encoded while unrequested Apple alert validity is preserved", async t => {
    const entries = captureTrace(t);
    const bytes = encode({
        weatherAlerts: alertProduct,
        forecastNextHour: { metadata: { expireTime: 1800000600 }, minutes: [{ startTime: 1800000000, precipitationIntensity: 3 }], condition: [], summary: [] },
    });
    const response = await processResponse(
        { url: "https://weatherkit.apple.com/api/v3/weather/zh-Hans/22.5/114?country=CN&dataSets=forecastNextHour", headers: { "User-Agent": "WeatherKit_weatherd_iOS_Version 27.3 (Build 24C65)", Authorization: "PRIVATE_AUTH" } },
        { status: 200, headers: { "content-type": "application/vnd.apple.flatbuffer" }, bodyBytes: bytes },
        {
            preSettings: { DataSets: ["forecastNextHour"], Weather: { Replace: ["CN"] }, NextHour: { Provider: "ColorfulClouds" } },
            preFetched: {
                forecastNextHour: Promise.resolve({
                    metadata: { providerName: "Caiyun", expireTime: 1800000600, readTime: 1800000000 },
                    forecastStart: 1800000000,
                    forecastEnd: 1800000060,
                    minutes: [{ startTime: 1800000000, precipitationIntensity: 0, perceivedPrecipitationIntensity: 0 }],
                    condition: [{ forecastToken: "CLEAR", startTime: 1800000000, endTime: 0 }],
                    summary: [],
                }),
            },
        },
    );
    const products = WeatherKit3.decodeProducts(new ByteBuffer(new Uint8Array(response.body)), ["weatherAlerts", "forecastNextHour"]).products;
    assert.ok(products.forecastNextHour, "background CLEAR data must remain encoded");
    assert.equal(products.forecastNextHour.metadata.providerName, "Caiyun");
    assert.equal(products.forecastNextHour.minutes[0].precipitationIntensity, 0);
    assert.equal(products.forecastNextHour.condition[0].endTime, undefined);
    assert.equal(products.weatherAlerts.alerts.length, 1);
    assert.equal(entries.length, 1);
    assert.equal(entries[0].client, "weatherd_iOS");
    assert.equal(entries[0].requested, false);
    assert.equal(entries[0].forecastNextHour.input.metadata.expireTime, 1800000600);
    assert.equal(entries[0].forecastNextHour.output.state, "present");
    assert.equal(entries[0].forecastNextHour.output.metadata.expireTime, 1800000600);
    assert.equal(entries[0].forecastNextHour.output.minutes, 1);
    for (const state of [entries[0].input, entries[0].output]) {
        assert.equal(state.state, "present");
        assert.equal(state.count, 1);
        assert.equal(state.metadata.expireTime, 1800000300);
        assert.equal(state.metadata.readTime, 1800000000);
        assert.equal(state.metadata.temporarilyUnavailable, false);
        assert.equal(state.alerts[0].urgency, "EXPECTED");
        assert.deepEqual(state.alerts[0].responses, ["MONITOR"]);
        assert.equal(state.alerts[0].expireTime, 1800086400);
        assert.equal(state.alerts[0].eventEndTime, 1800086000);
    }
    assert.ok(!JSON.stringify(entries).includes("PRIVATE_"));
    assert.ok(!JSON.stringify(entries).includes("22.5"));
});

test("widget traces missing and empty alert collections without filling them", async t => {
    const entries = captureTrace(t);
    for (const [product, expected] of [
        [undefined, "missing"],
        [{ metadata: {}, alerts: [] }, "present"],
    ]) {
        const bytes = encode(product ? { weatherAlerts: product } : {});
        const response = await processResponse(
            { url: "https://weatherkit.apple.com/api/v3/weather/zh-Hans/22.5/114?dataSets=weatherAlerts", headers: { "user-agent": "WeatherKit_WeatherWidget_iOS_Version 27.3" } },
            { status: 200, headers: { "content-type": "application/vnd.apple.flatbuffer" }, bodyBytes: bytes },
            { preSettings: { DataSets: [], Weather: { Replace: [] } } },
        );
        assert.deepEqual(response.bodyBytes, bytes);
        const trace = entries.at(-1);
        assert.ok(trace);
        assert.equal(trace.client, "WeatherWidget_iOS");
        assert.equal(trace.requested, true);
        assert.equal(trace.input.state, expected);
        assert.equal(trace.output.state, expected);
        if (product) assert.equal(trace.output.count, 0);
    }
});

test("malformed Apple responses trace decode failure while passing through unchanged", async t => {
    const entries = captureTrace(t);
    const source = { status: 200, headers: { "content-type": "application/vnd.apple.flatbuffer" }, bodyBytes: new Uint8Array([1, 2, 3]) };
    const response = await processResponse({ url: "https://weatherkit.apple.com/api/v3/weather/zh-Hans/22.5/114?dataSets=forecastNextHour" }, source, { preSettings: { DataSets: [], Weather: { Replace: [] } } });
    assert.equal(response, source);
    assert.equal(entries.length, 1);
    assert.equal(entries[0].input.state, "decodeFailed");
    assert.equal(entries[0].output.state, "decodeFailed");
});

test("trace compares original Apple state with the encoded enriched response", async t => {
    const entries = captureTrace(t);
    const product = { ...alertProduct, alerts: alertProduct.alerts.map(alert => ({ ...alert, severity: "MODERATE", issuedTime: 1800000000, urgency: "UNKNOWN", responses: [] })), detailsUrl: "https://www.qweather.com/severe-weather/xiangzhou-101280704.html?from=AppleWeatherService" };
    const response = await processResponse(
        { url: "https://weatherkit.apple.com/api/v3/weather/zh-Hans/22.5/114?dataSets=weatherAlerts" },
        { status: 200, headers: { "content-type": "application/json" }, body: JSON.stringify({ weatherAlerts: product }) },
        { preSettings: { DataSets: ["weatherAlerts"], WeatherAlerts: { Provider: "QWeatherWeb" } }, enviroments: { qWeather: { WeatherAlertWeb: async () => ({ alerts: [{ description: "PRIVATE_ALERT_TEXT", severity: "moderate", issuedTime: "2027-01-15T08:00:00Z", urgency: "expected", responses: ["monitor"] }] }) } } },
    );
    assert.equal(JSON.parse(response.body).weatherAlerts.alerts[0].urgency, "EXPECTED");
    assert.equal(entries[0].input.alerts[0].urgency, "UNKNOWN");
    assert.equal(entries[0].output.alerts[0].urgency, "EXPECTED");
    assert.deepEqual(entries[0].output.alerts[0].responses, ["MONITOR"]);
});

test("v2 alert diagnostics leave passthrough bytes intact", async t => {
    const entries = captureTrace(t);
    const builder = new Builder();
    builder.finish(WeatherKit2.encode(builder, "all", { weatherAlerts: alertProduct }));
    const bytes = builder.asUint8Array();
    const response = await processResponse({ url: "https://weatherkit.apple.com/api/v2/weather/zh-Hans/22.5/114?dataSets=weatherAlerts" }, { status: 200, headers: { "content-type": "application/vnd.apple.flatbuffer" }, bodyBytes: bytes }, { preSettings: { DataSets: [], Weather: { Replace: [] } } });
    assert.deepEqual(response.body, bytes);
    assert.equal(entries[0].version, "v2");
    assert.equal(entries[0].input.count, 1);
    assert.equal(entries[0].output.count, 1);
});

test("diagnostics compare Apple and replacement current-weather freshness", async t => {
    const entries = captureTrace(t);
    const response = await processResponse(
        { url: "https://weatherkit.apple.com/api/v3/weather/zh-Hans/22.5/114?country=CN&dataSets=currentWeather" },
        { status: 200, headers: { "content-type": "application/json" }, body: JSON.stringify({ currentWeather: { metadata: { expireTime: 1800000900, readTime: 1800000000 }, temperature: 23 } }) },
        { preSettings: { DataSets: ["currentWeather"], Weather: { Provider: "ColorfulClouds", Replace: ["CN"] } }, preFetched: { currentWeather: Promise.resolve({ metadata: { providerName: "Caiyun", expireTime: 1800000300, readTime: 1800000000 }, temperature: 24 }) } },
    );
    assert.equal(JSON.parse(response.body).currentWeather.metadata.expireTime, 1800000300);
    assert.equal(entries[0].currentWeather.input.metadata.expireTime, 1800000900);
    assert.equal(entries[0].currentWeather.output.metadata.expireTime, 1800000300);
    assert.equal(entries[0].currentWeather.output.metadata.readTime, 1800000000);
});
