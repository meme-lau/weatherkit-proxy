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
    for (const [color, css, severity] of [
        ["蓝", "blue", "MINOR"],
        ["黄", "yellow", "MODERATE"],
        ["橙", "orange", "SEVERE"],
        ["红", "red", "EXTREME"],
    ]) {
        test(`${version} 中山寒冷${color}色预警补全摘要并用同一 Apple ID 打开原生详情`, async t => {
            const detailsUrl = "https://www.qweather.com/severe-weather/zhongshan-101281701.html?from=AppleWeatherService";
            const time = Date.parse("2026-12-19T11:18:32+08:00") / 1000;
            const original = {
                ...alerts()[0],
                severity,
                ...(version === "v3"
                    ? {
                          eventTexts: [
                              { language: "zh-Hans", message: "寒冷" },
                              { language: "en", message: "Cold" },
                              { language: "zh", message: "寒冷，请注意保暖。" },
                          ],
                      }
                    : {}),
                description: "极端天气",
                phenomenon: "寒冷",
                source: "国家预警信息发布中心",
                areaName: "中山市",
                areaId: "442000",
                issuedTime: time,
                expireTime: time + 86400,
                detailsUrl,
            };
            const source = encode(version, {
                metadata: { language: "zh-Hans_CN" },
                detailsUrl: detailsUrl.split("?")[0],
                alerts: [original],
            });
            const page = `<h1 class="c-submenu__location">中山市</h1>
                <div class="c-city-warning-events warning--${css}">
                    <h3>中山市气象台发布寒冷${color}色预警</h3>
                    <p>发布日期：2026-12-19T11:18+08:00</p>
                    <p class="warning-events__txt">【中山全市寒冷${color}色预警】受强冷空气影响，20-21日我市平均气温将下降至10℃左右。</p>
                </div><div class="c-city-warning-around"></div>`;
            t.mock.method(globalThis, "fetch", async (input, init) => {
                if (new URL(input).hostname === "weatherkit.apple.com") {
                    const headers = new Headers(init.headers);
                    if (headers.has("if-none-match") || headers.has("if-modified-since")) return new Response(null, { status: 304 });
                    return new Response(source, { headers: { "content-type": "application/vnd.apple.flatbuffer" } });
                }
                assert.equal(String(input), detailsUrl);
                return new Response(page, { headers: { "content-type": "text/html" } });
            });
            const response = await app.request(`https://proxy.example/p/${config}/api/${version}/weather/zh-Hans-CN/22.52/113.38?country=CN&dataSets=currentWeather&dataSets=weatherAlerts&timezone=Asia/Shanghai`, {
                headers: { "If-None-Match": '"old"', "If-Modified-Since": "Sat, 19 Dec 2026 03:18:32 GMT" },
            });
            assert.equal(response.status, 200);
            const buffer = new ByteBuffer(new Uint8Array(await response.arrayBuffer()));
            const product = version === "v3" ? WeatherKit3.decodeProducts(buffer, ["weatherAlerts"]).products.weatherAlerts : WeatherKit2.decode(buffer, ["weatherAlerts"]).weatherAlerts;
            const [summary] = product.alerts;
            assert.equal(summary.description, `寒冷${color}色预警`);
            for (const key of ["id", "source", "areaId", "issuedTime", "expireTime", "severity"]) assert.equal(summary[key], original[key]);
            assert.equal(summary.phenomenon, summary.description);
            if (version === "v3")
                assert.deepEqual(
                    summary.eventTexts.map(entry => entry.message),
                    [summary.description, "Cold", "寒冷，请注意保暖。"],
                );
            assert.equal(summary.detailsUrl, product.detailsUrl);
            const url = new URL(summary.detailsUrl);
            assert.equal(url.searchParams.get("lang"), "zh-Hans-CN");
            assert.equal(url.origin + url.pathname, "https://weatherkit.apple.com/alertDetails/index.html");
            const details = await (await app.request(`https://proxy.example/p/${config}/api/v1/weatherAlerts?${url.searchParams}`)).json();
            assert.equal(details.length, 1);
            assert.equal(details[0].id, original.id);
            assert.equal(details[0].areaId, original.areaId);
            assert.equal(details[0].description, summary.description);
            assert.ok(details[0].messages[0].text.includes(`中山全市寒冷${color}色预警`));
        });
    }

    test(`${version} avoids combining different QWeather city pages`, async t => {
        const originals = alerts();
        originals[1].detailsUrl = sourceURL.replace("101010100", "101010200");
        const source = encode(version, { metadata: { language: "zh-CN" }, detailsUrl: sourceURL, alerts: originals });
        let pageRequests = 0;
        t.mock.method(globalThis, "fetch", async input => {
            if (new URL(input).hostname === "weatherkit.apple.com") return new Response(source, { headers: { "content-type": "application/vnd.apple.flatbuffer" } });
            pageRequests++;
            return new Response(html, { headers: { "content-type": "text/html" } });
        });
        const response = await app.request(`https://proxy.example/p/${config}/api/${version}/weather/zh-Hans/22.5/114?country=CN&dataSets=weatherAlerts`);
        assert.equal(pageRequests, 0);
        assert.deepEqual(new Uint8Array(await response.arrayBuffer()), source);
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
    test(`${version} 和风网页 403 时按城市编号查询预警，详情重新核对同一事件`, async t => {
        const detailsUrl = "https://www.qweather.com/severe-weather/zhongshan-101281701.html?from=AppleWeatherService";
        const original = { ...alerts()[0], description: "极端天气", phenomenon: "寒冷", areaId: "442000", areaName: "中山市", detailsUrl };
        const source = encode(version, { metadata: { language: "zh-Hans" }, detailsUrl, alerts: [original] });
        const config = encodeConfigPayload(JSON.stringify({ DataSets: ["weatherAlerts"], API: { QWeather: { Token: "test-key", Host: "unit.qweather.com" } } }));
        const base = `https://proxy.example/p/${config}`;
        const bulletin = {
            headline: "中山市气象台发布寒冷橙色预警",
            description: "强冷空气影响，请注意保暖。",
            senderName: "中山市气象台",
            issuedTime: "2026-12-09T10:05+08:00",
            color: { code: "orange" },
            severity: "severe",
            eventType: { name: "寒冷" },
        };
        let calls = 0;
        t.mock.method(globalThis, "fetch", async (input, init) => {
            const url = new URL(input);
            if (url.hostname === "weatherkit.apple.com") return new Response(source, { headers: { "content-type": "application/vnd.apple.flatbuffer" } });
            if (url.hostname === "www.qweather.com") return new Response("Forbidden", { status: 403, headers: { "content-type": "text/html" } });
            if (url.hostname === "raw.githubusercontent.com") return Response.json({ grid: { "113,22": [{ id: "101281701", iso: "CN", name: "中山", latitude: 22.5211, longitude: 113.3824 }] } });
            assert.equal(url.origin + url.pathname, "https://unit.qweather.com/weatheralert/v1/current/22.5211/113.3824");
            assert.equal(new Headers(init.headers).get("X-QW-Api-Key"), "test-key");
            calls++;
            return Response.json({ metadata: {}, alerts: [bulletin] });
        });
        const response = await app.request(`${base}/api/${version}/weather/zh-Hans/22.49/113.35?country=CN&dataSets=weatherAlerts`);
        const buffer = new ByteBuffer(new Uint8Array(await response.arrayBuffer()));
        const product = version === "v3" ? WeatherKit3.decodeProducts(buffer, ["weatherAlerts"]).products.weatherAlerts : WeatherKit2.decode(buffer, ["weatherAlerts"]).weatherAlerts;
        assert.equal(product.alerts[0].phenomenon, "寒冷橙色预警");
        assert.equal(product.alerts[0].detailsUrl, product.detailsUrl);
        const url = new URL(product.detailsUrl);
        assert.equal(url.hostname, "weatherkit.apple.com");
        const read = async () => (await app.request(`${base}/api/v1/weatherAlerts?${url.searchParams}`)).json();
        const [detail] = await read();
        assert.equal(detail.id, original.id);
        assert.equal(detail.messages[0].text, bulletin.description);
        bulletin.issuedTime = "2026-12-09T10:06+08:00";
        assert.deepEqual(await read(), []);
        assert.equal(calls, 3);
    });
}

for (const version of ["v2", "v3"]) {
    for (const withCaiyun of [true, false]) {
        test(`${version} 双 403 三条预警，${withCaiyun ? "复用彩云实况并逐条核对" : "所有外部预警不可用仍可打开摘要"}`, async t => {
            const detailsUrl = "https://www.qweather.com/severe-weather/zhongshan-101281701.html?from=AppleWeatherService";
            const originals = ["寒冷", "大风", "暴雨"].map((phenomenon, i) => ({
                ...alerts()[0],
                id: `00000000-0000-4000-8000-00000000000${i + 1}`,
                description: "极端天气",
                phenomenon,
                severity: ["SEVERE", "MODERATE", "EXTREME"][i],
                areaId: "442000",
                countryCode: "CN",
                detailsUrl,
            }));
            const source = encode(version, { metadata: { language: "zh-Hans-CN", providerName: "国家预警信息发布中心" }, detailsUrl, alerts: originals });
            const content = [
                { title: "中山市气象台发布大风预警", code: "0502", pubtimestamp: issuedTime, description: "大风正文", adcode: 442000 },
                { title: "中山市气象台发布寒冷橙色预警", pubtimestamp: issuedTime, description: "寒冷正文", adcode: 442000 },
                { title: "中山市气象台发布暴雨红色预警", code: "0204", pubtimestamp: issuedTime + 60, description: "不同时间的暴雨", adcode: 442000 },
            ];
            let caiyun = 0;
            const denied = [];
            t.mock.method(globalThis, "fetch", async input => {
                const url = new URL(input);
                if (url.hostname === "weatherkit.apple.com") return new Response(source, { headers: { "content-type": "application/vnd.apple.flatbuffer" } });
                if (url.hostname === "raw.githubusercontent.com") return Response.json({ grid: { "113,22": [{ id: "101281701", iso: "CN", name: "中山", latitude: 22.5211, longitude: 113.3824 }] } });
                if (url.hostname === "api.caiyunapp.com") {
                    caiyun++;
                    assert.equal(url.searchParams.get("alert"), "true");
                    if (!withCaiyun) return new Response("Forbidden", { status: 403 });
                    const realtime = { status: "ok", skycon: "CLEAR_DAY", temperature: 10, pressure: 100000, humidity: 0.5, visibility: 10, cloudrate: 0, apparent_temperature: 6, precipitation: { local: { intensity: 0 } }, wind: { direction: 90, speed: 3 } };
                    return Response.json({ status: "ok", server_time: issuedTime, location: [22.49, 113.35], result: { realtime, alert: { content } } });
                }
                denied.push(url.hostname);
                return new Response("Forbidden", { status: 403, headers: { "content-type": "text/html" } });
            });
            const response = await app.request(`https://proxy.example/api/${version}/weather/zh-Hans/22.49/113.35?country=CN&dataSets=currentWeather,weatherAlerts`);
            const buffer = new ByteBuffer(new Uint8Array(await response.arrayBuffer()));
            const product = version === "v3" ? WeatherKit3.decodeProducts(buffer, ["weatherAlerts"]).products.weatherAlerts : WeatherKit2.decode(buffer, ["weatherAlerts"]).weatherAlerts;
            assert.deepEqual(denied, ["www.qweather.com", "api.qweather.com"]);
            assert.equal(caiyun, 1);
            assert.deepEqual(
                product.alerts.map(a => a.description),
                withCaiyun ? ["寒冷橙色预警", "大风黄色预警", "暴雨预警"] : ["寒冷预警", "大风预警", "暴雨预警"],
            );
            const url = new URL(product.detailsUrl);
            assert.equal(url.hostname, "weatherkit.apple.com");
            assert.ok(product.alerts.every(a => a.detailsUrl === product.detailsUrl));
            const read = async () => (await app.request(`https://proxy.example/api/v1/weatherAlerts?${url.searchParams}`)).json();
            const details = await read();
            assert.deepEqual(
                details.map(a => a.id),
                originals.map(a => a.id),
            );
            assert.deepEqual(
                details.map(a => a.severity),
                ["severe", "moderate", "extreme"],
            );
            assert.equal(details[0].expireTime, new Date(originals[0].expireTime * 1000).toISOString());
            if (withCaiyun) {
                assert.equal(details[0].messages[0].text, "寒冷正文");
                assert.equal(details[1].messages[0].text, "大风正文");
                content[1].pubtimestamp += 60;
                assert.match((await read())[0].messages[0].text, /暂未获取公告正文/);
            }
            assert.match(details[2].messages[0].text, /暂未获取公告正文/);
            assert.equal(denied.length, 2);
        });
    }
}
