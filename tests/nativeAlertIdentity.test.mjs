import assert from "node:assert/strict";
import test from "node:test";
import { Builder, ByteBuffer } from "flatbuffers";
import WeatherKit2 from "../src/class/WeatherKit2.mjs";
import WeatherKit3 from "../src/class/WeatherKit3.mjs";
import { encodeConfigPayload } from "../src/function/configPayload.mjs";
import { buildNativeAlertDetailsURL } from "../src/function/nativeAlertDetails.mjs";
import app from "../src/Hono.js";

const issuedTime = 1796781900;
const sourceURL = "https://www.qweather.com/severe-weather/test-101010100.html?from=AppleWeatherService";
const config = encodeConfigPayload(JSON.stringify({ DataSets: ["weatherAlerts"], Weather: { Replace: [] }, WeatherAlerts: { Provider: "QWeatherWeb" } }));
const block = (title, color) => `<div class="c-city-warning-events warning--${color}"><h3>测试气象台发布${title}</h3><p>发布日期：2026-12-09T10:05+08:00</p><p class="warning-events__txt">注意防范。</p></div>`;
const html = `<html><title>测试天气预警</title>${block("大风蓝色预警", "blue")}${block("雷电黄色预警", "yellow")}${block("暴雨橙色预警", "orange")}<div class="c-city-warning-around"></div></html>`;
const alerts = () => [
    { id: "00000000-0000-4000-8000-000000000001", description: "暴雨", severity: "SEVERE", issuedTime, urgency: "EXPECTED", responses: ["MONITOR"], detailsUrl: sourceURL, expireTime: issuedTime + 86400 },
    { id: "00000000-0000-4000-8000-000000000002", description: "雷电黄色预警", severity: "MODERATE", issuedTime, urgency: "EXPECTED", responses: ["MONITOR"], detailsUrl: sourceURL, expireTime: issuedTime + 86400 },
];

function encode(version, product) {
    const builder = new Builder();
    if (version === "v2") {
        builder.finish(WeatherKit2.encode(builder, "all", { weatherAlerts: product }));
        return builder.asUint8Array();
    }
    builder.startObject(12);
    builder.finish(builder.endObject());
    const overlay = WeatherKit3.createOverlay(new ByteBuffer(builder.asUint8Array()));
    assert.equal(overlay.replace("weatherAlerts", product), true);
    return overlay.finish();
}

for (const version of ["v2", "v3"]) {
    test(`${version} simultaneous yellow alerts keep the right UUIDs when one Apple title is generic`, async t => {
        const [wind, cold] = alerts();
        wind.description = "恶劣天气";
        wind.severity = "MODERATE";
        wind.expireTime = issuedTime + 7200;
        cold.description = "寒冷";
        const source = encode(version, { metadata: { language: "zh-CN", providerName: "Apple" }, detailsUrl: sourceURL, alerts: [wind, cold] });
        const coldBlock = block("寒冷黄色预警", "yellow");
        const windBlock = block("强季风黄色预警", "yellow");
        let page = coldBlock + windBlock;
        t.mock.method(globalThis, "fetch", async input => {
            if (new URL(input).hostname === "weatherkit.apple.com") return new Response(source, { headers: { "content-type": "application/vnd.apple.flatbuffer" } });
            return new Response(page, { headers: { "content-type": "text/html" } });
        });
        const response = await app.request(`https://proxy.example/p/${config}/api/${version}/weather/zh-Hans/22.5/114?country=CN&dataSets=weatherAlerts`);
        const buffer = new ByteBuffer(new Uint8Array(await response.arrayBuffer()));
        const product = version === "v3" ? WeatherKit3.decodeProducts(buffer, ["weatherAlerts"]).products.weatherAlerts : WeatherKit2.decode(buffer, ["weatherAlerts"]).weatherAlerts;
        const expected = [
            [wind.id, "强季风黄色预警"],
            [cold.id, "寒冷黄色预警"],
        ];
        const identities = items => items.map(item => [item.id, item.description]);
        assert.deepEqual(identities(product.alerts), expected);
        assert.deepEqual(
            product.alerts.map(item => item.expireTime),
            [wind.expireTime, cold.expireTime],
        );
        const url = new URL(product.detailsUrl);
        assert.match(url.searchParams.get("ids"), /^wk3_/);
        page = windBlock + coldBlock;
        const read = async () => (await app.request(`https://proxy.example/p/${config}/api/v1/weatherAlerts${url.search}`)).json();
        const details = await read();
        assert.deepEqual(identities(details), expected);
        assert.deepEqual(
            details.map(detail => Date.parse(detail.expireTime) / 1000),
            [wind.expireTime, cold.expireTime],
        );
        page = block("大雾黄色预警", "yellow") + coldBlock;
        assert.deepEqual(await read(), []);
    });

    test(`${version} summary and native details share original Apple UUIDs across page reordering`, async t => {
        const originals = alerts();
        const source = encode(version, { metadata: { language: "zh-CN", providerName: "Apple", expireTime: issuedTime + 600, readTime: issuedTime }, detailsUrl: sourceURL, alerts: originals });
        t.mock.method(globalThis, "fetch", async input => {
            const host = new URL(input).hostname;
            if (host === "weatherkit.apple.com") return new Response(source, { headers: { "content-type": "application/vnd.apple.flatbuffer" } });
            if (host === "www.qweather.com") return new Response(html, { headers: { "content-type": "text/html" } });
            throw new Error(`Unexpected host: ${host}`);
        });
        const response = await app.request(`https://proxy.example/p/${config}/api/${version}/weather/zh-Hans/22.5/114?country=CN&dataSets=weatherAlerts&timezone=Asia/Shanghai`);
        assert.equal(response.status, 200);
        const buffer = new ByteBuffer(new Uint8Array(await response.arrayBuffer()));
        const product = version === "v3" ? WeatherKit3.decodeProducts(buffer, ["weatherAlerts"]).products.weatherAlerts : WeatherKit2.decode(buffer, ["weatherAlerts"]).weatherAlerts;
        const url = new URL(product.detailsUrl);
        assert.match(url.searchParams.get("ids"), /^wk3_/);
        assert.equal(url.pathname, "/alertDetails/index.html");
        assert.equal(url.searchParams.get("timezone"), "Asia/Shanghai");
        assert.deepEqual(
            product.alerts.map(alert => alert.id),
            originals.map(alert => alert.id),
        );
        assert.ok(product.alerts.every(alert => alert.detailsUrl === product.detailsUrl));
        assert.equal(product.metadata.expireTime, issuedTime + 600);
        const detailsResponse = await app.request(`https://proxy.example/p/${config}/api/v1/weatherAlerts?${url.searchParams}`);
        assert.equal(detailsResponse.status, 200);
        const details = await detailsResponse.json();
        assert.deepEqual(
            details.map(alert => alert.id),
            originals.map(alert => alert.id),
        );
        assert.deepEqual(
            details.map(alert => alert.description),
            ["暴雨橙色预警", "雷电黄色预警"],
        );
        assert.deepEqual(
            details.map(alert => alert.detailsUrl),
            originals.map(alert => `#${alert.id}`),
        );
    });

    test(`${version} partially matched groups keep original collection and summary URLs`, async t => {
        const originals = alerts();
        originals[1].issuedTime += 60;
        const source = encode(version, { metadata: { language: "zh-CN", providerName: "Apple" }, detailsUrl: sourceURL, alerts: originals });
        t.mock.method(globalThis, "fetch", async input => (new URL(input).hostname === "weatherkit.apple.com" ? new Response(source, { headers: { "content-type": "application/vnd.apple.flatbuffer" } }) : new Response(html, { headers: { "content-type": "text/html" } })));
        const response = await app.request(`https://proxy.example/p/${config}/api/${version}/weather/zh-Hans/22.5/114?country=CN&dataSets=weatherAlerts`);
        const buffer = new ByteBuffer(new Uint8Array(await response.arrayBuffer()));
        const product = version === "v3" ? WeatherKit3.decodeProducts(buffer, ["weatherAlerts"]).products.weatherAlerts : WeatherKit2.decode(buffer, ["weatherAlerts"]).weatherAlerts;
        assert.equal(product.detailsUrl, sourceURL);
        assert.ok(product.alerts.every(alert => alert.detailsUrl === sourceURL));
        assert.deepEqual(
            product.alerts.map(alert => alert.id),
            originals.map(alert => alert.id),
        );
    });
}

test("invalid reserved native IDs never reach Apple or fetch a source page", async t => {
    let calls = 0;
    t.mock.method(globalThis, "fetch", async () => {
        calls++;
        return Response.json([]);
    });
    for (const ids of ["wk3_", "wk3_!", `wk3_${Buffer.from(JSON.stringify({ region: "../bad-101010100", alerts: [] })).toString("base64url")}`]) {
        const response = await app.request(`https://proxy.example/api/v1/weatherAlerts?ids=${encodeURIComponent(ids)}&lang=zh-CN`);
        assert.deepEqual(await response.json(), []);
    }
    assert.equal(calls, 0);
});

test("native locators reject oversized or unverifiable event identities", () => {
    const valid = { identifier: "test-101010100", alerts: alerts() };
    for (const invalid of [
        { identifier: "../bad-101010100" },
        { language: "zh-CN&token=bad" },
        { timezone: "Asia/Shanghai?token=bad" },
        { alerts: [] },
        { alerts: Array.from({ length: 33 }, () => alerts()[0]) },
        { alerts: [alerts()[0], alerts()[0]] },
        { alerts: [{ ...alerts()[0], id: "not-a-uuid" }] },
        { alerts: [{ ...alerts()[0], issuedTime: 0 }] },
        { alerts: [{ ...alerts()[0], severity: "UNKNOWN" }] },
        { alerts: [{ ...alerts()[0], description: "a".repeat(513) }] },
    ])
        assert.throws(() => buildNativeAlertDetailsURL({ ...valid, ...invalid }));
});

test("altered native payloads and mismatched region suffixes are rejected before fetch", async t => {
    const url = new URL(buildNativeAlertDetailsURL({ identifier: "test-101010100", alerts: alerts() }));
    const ids = url.searchParams.get("ids");
    const encoded = ids.match(/^wk3_(.+)-101010100$/)[1];
    const original = JSON.parse(Buffer.from(encoded, "base64url").toString("utf8"));
    let calls = 0;
    t.mock.method(globalThis, "fetch", async () => {
        calls++;
        return new Response(html, { headers: { "content-type": "text/html" } });
    });
    for (const mutate of [
        payload => {
            payload.auth = "unexpected";
        },
        payload => {
            payload.region = "https://invalid.example/test-101010100";
        },
        payload => {
            payload.alerts[0].extra = "unexpected";
        },
        payload => {
            payload.alerts[0].expireTime = "1796781900";
        },
        payload => {
            payload.alerts[0].eventEndTime = -1;
        },
        payload => {
            payload.alerts[0].cancelled = "false";
        },
        payload => {
            payload.alerts[0].issuedTime = "1796781900";
        },
    ]) {
        const payload = structuredClone(original);
        mutate(payload);
        const invalid = `wk3_${Buffer.from(JSON.stringify(payload)).toString("base64url")}-101010100`;
        const response = await app.request(`https://proxy.example/api/v1/weatherAlerts?lang=zh-CN&ids=${invalid}`);
        assert.deepEqual(await response.json(), []);
    }
    const response = await app.request(`https://proxy.example/api/v1/weatherAlerts?lang=zh-CN&ids=${ids.slice(0, -9)}101010200`);
    assert.deepEqual(await response.json(), []);
    assert.equal(calls, 0);
});

test("a newer page announcement cannot be attached to an older cached Apple UUID", async t => {
    const url = new URL(buildNativeAlertDetailsURL({ identifier: "test-101010100", alerts: alerts() }));
    let calls = 0;
    t.mock.method(globalThis, "fetch", async () => {
        calls++;
        return new Response(html.replaceAll("10:05", "10:06"), { headers: { "content-type": "text/html" } });
    });
    const response = await app.request(`https://proxy.example/api/v1/weatherAlerts?${url.searchParams}`);
    assert.deepEqual(await response.json(), []);
    assert.equal(calls, 1);
});

for (const version of ["v2", "v3"]) {
    for (const scenario of ["repeated dataSets", "level suffix", "Apple expiry", "status change"]) {
        test(`${version} preserves alert identity and details across ${scenario}`, async t => {
            const original = { ...alerts()[1], description: "极端天气", eventEndTime: issuedTime + 7200 };
            const source = encode(version, { metadata: { language: "zh-CN", providerName: "Apple" }, detailsUrl: sourceURL, alerts: [original] });
            const query = scenario === "repeated dataSets" ? "dataSets=currentWeather&dataSets=weatherAlerts,weatherAlerts" : "dataSets=weatherAlerts";
            let page = block(scenario === "level suffix" ? "寒冷黄色预警信号[III/较重]。" : "寒冷黄色预警", "yellow");
            let forwarded;
            let fetched = 0;
            t.mock.method(globalThis, "fetch", async input => {
                const url = new URL(input);
                if (url.hostname === "weatherkit.apple.com") {
                    forwarded = url.search;
                    return new Response(source, { headers: { "content-type": "application/vnd.apple.flatbuffer" } });
                }
                fetched++;
                return new Response(page, { headers: { "content-type": "text/html" } });
            });
            const response = await app.request(`https://proxy.example/p/${config}/api/${version}/weather/zh-Hans/22.5/114?country=CN&${query}`);
            const buffer = new ByteBuffer(new Uint8Array(await response.arrayBuffer()));
            const product = version === "v3" ? WeatherKit3.decodeProducts(buffer, ["weatherAlerts"]).products.weatherAlerts : WeatherKit2.decode(buffer, ["weatherAlerts"]).weatherAlerts;
            assert.equal(forwarded, `?country=CN&${query}`);
            assert.equal(fetched, 1);
            assert.equal(product.alerts[0].description, "寒冷黄色预警");
            const url = new URL(product.detailsUrl);
            assert.match(url.searchParams.get("ids"), /^wk3_/);
            const read = async () => (await app.request(`https://proxy.example/p/${config}/api/v1/weatherAlerts${url.search}`)).json();
            if (scenario === "status change") {
                page = block("寒冷黄色预警", "yellow").replace("发布", "解除");
                assert.deepEqual(await read(), []);
                return;
            }
            const [detail] = await read();
            assert.equal(detail?.id, original.id);
            assert.equal(detail.description, "寒冷黄色预警");
            if (scenario === "Apple expiry") {
                assert.equal(Date.parse(detail.expireTime) / 1000, original.expireTime);
                assert.equal(Date.parse(detail.eventEndTime) / 1000, original.eventEndTime);
            }
        });
    }
}

test("old native links and public pages still work without fabricating an expiry", async t => {
    const event = { id: alerts()[1].id, description: "雷电黄色预警", issuedTime, areaId: "101010100", severity: "MODERATE" };
    const payload = { region: "test-101010100", alerts: [event] };
    const old = `wk3_${Buffer.from(JSON.stringify(payload)).toString("base64url")}-101010100`;
    t.mock.method(globalThis, "fetch", async () => new Response(html, { headers: { "content-type": "text/html" } }));
    for (const ids of [old, payload.region]) {
        const res = await app.request(`https://proxy.example/api/v1/weatherAlerts?lang=zh-CN&ids=${ids}`);
        const data = await res.json();
        const detail = data.find(item => item.description === event.description);
        assert.ok(detail);
        assert.equal(detail.expireTime, undefined);
        if (ids === old) assert.equal(detail.id, event.id);
    }
});
