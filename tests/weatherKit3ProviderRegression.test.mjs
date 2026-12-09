import assert from "node:assert/strict";
import test from "node:test";
import { Builder, ByteBuffer } from "flatbuffers";
import app from "../src/Hono.js";
import WeatherKit2 from "../src/class/WeatherKit2.mjs";
import WeatherKit3 from "../src/class/WeatherKit3.mjs";
import { encodeConfigPayload } from "../src/function/configPayload.mjs";

const contentType = "application/vnd.apple.flatbuffer";
const now = 1_800_000_000;

function encode(version, products) {
    const builder = new Builder();
    if (version === "v2") {
        builder.finish(WeatherKit2.encode(builder, "all", products));
        return builder.asUint8Array();
    }
    builder.startObject(12);
    builder.finish(builder.endObject());
    const overlay = WeatherKit3.createOverlay(new ByteBuffer(builder.asUint8Array()));
    for (const [name, value] of Object.entries(products)) assert.equal(overlay.replace(name, value), true);
    return overlay.finish() ?? builder.asUint8Array();
}

async function request(version, dataset, settings = {}) {
    const config = encodeConfigPayload(JSON.stringify({ Weather: { Provider: "ColorfulClouds", Replace: ["CN"] }, ...settings }));
    const response = await app.request(`https://proxy.example/p/${config}/api/${version}/weather/zh-Hans/22.54/114.06?country=CN&dataSets=${dataset}`);
    assert.equal(response.status, 200);
    const buffer = new ByteBuffer(new Uint8Array(await response.arrayBuffer()));
    return version === "v2" ? WeatherKit2.decode(buffer, [dataset])[dataset] : WeatherKit3.decodeProducts(buffer, [dataset]).products[dataset];
}

for (const version of ["v2", "v3"]) {
    for (const fractional of [false, true]) {
        test(`${version} rainy Caiyun minutes survive ${fractional ? "fractional" : "integer"} server timestamps`, async t => {
            t.mock.method(Date, "now", () => now * 1000);
            t.mock.method(globalThis, "fetch", async url => {
                if (new URL(url).hostname === "weatherkit.apple.com") return new Response(encode(version, {}), { headers: { "content-type": contentType } });
                return Response.json({
                    status: "ok",
                    server_time: now + (fractional ? 0.625 : 0),
                    location: [22.54, 114.06],
                    result: {
                        minutely: {
                            status: "ok",
                            description: "未来两小时有雨",
                            probability: [0.8, 0.9, 0.8, 0.8],
                            precipitation_2h: Array(120).fill(2),
                        },
                    },
                });
            });
            const result = await request(version, "forecastNextHour", { NextHour: { Provider: "ColorfulClouds" } });
            assert.ok(result, "rain forecast must be present when Apple has no next-hour product");
            assert.equal(result.minutes.length, 85);
            assert.equal(result.minutes[0].precipitationIntensity, 2);
            assert.equal(result.minutes[0].precipitationChance, 80);
            assert.equal(result.metadata.reportedTime, now);
            assert.equal(result.condition[0].forecastToken, "CONSTANT");
        });
    }

    for (const failed of [false, true]) {
        test(`${version} ${failed ? "keeps Apple rain when Caiyun fails" : "removes Apple rain when Caiyun reports no visible rain"}`, async t => {
            const source = encode(version, {
                forecastNextHour: {
                    metadata: { providerName: "Apple", reportedTime: now },
                    forecastStart: now,
                    forecastEnd: now + 3600,
                    condition: [],
                    summary: [],
                    minutes: [{ startTime: now, precipitationIntensity: 2, perceivedPrecipitationIntensity: 0.5 }],
                },
            });
            t.mock.method(globalThis, "fetch", async url => {
                if (new URL(url).hostname === "weatherkit.apple.com") return new Response(source, { headers: { "content-type": contentType } });
                return Response.json(
                    failed
                        ? { status: "failed" }
                        : {
                              status: "ok",
                              server_time: now,
                              location: [22.54, 114.06],
                              result: {
                                  minutely: {
                                      status: "ok",
                                      description: "附近有雨",
                                      probability: [0.5, 0.5, 0.5, 0.5],
                                      precipitation_2h: Array(120).fill(0.09),
                                  },
                              },
                          },
                );
            });
            const result = await request(version, "forecastNextHour", { NextHour: { Provider: "ColorfulClouds" } });
            if (failed) {
                assert.equal(result.metadata.providerName, "Apple");
                assert.equal(result.minutes[0].precipitationIntensity, 2);
            } else assert.equal(result, undefined);
        });
    }

    for (const cancelled of [false, true]) {
        test(`${version} enriches ${cancelled ? "cancelled" : "severe"} alerts using provider enums`, async t => {
            const detailsUrl = "https://www.qweather.com/severe-weather/shenzhen-101280601.html?from=AppleWeatherService";
            const source = encode(version, {
                weatherAlerts: {
                    metadata: { providerName: "QWeather", language: "zh-CN" },
                    detailsUrl,
                    alerts: [{ id: "00000000-0000-4000-8000-000000000001", description: "极端天气", token: "1003", severity: "UNKNOWN", importance: version === "v3" ? (cancelled ? "HIGH" : "UNKNOWN") : "HIGHER", responses: [], issuedTime: now }],
                },
            });
            t.mock.method(globalThis, "fetch", async url => {
                if (new URL(url).hostname === "weatherkit.apple.com") return new Response(source, { headers: { "content-type": contentType } });
                return new Response(
                    `<html><title>深圳天气预警</title><div class="c-city-warning-events warning--orange"><h3>深圳市气象台${cancelled ? "解除" : "发布"}暴雨橙色预警信号。</h3><p>发布日期：2027-01-15T16:00:00+08:00</p><p class="warning-events__txt">${cancelled ? "暴雨预警已经解除。" : "暴雨持续，请注意防范。"}</p></div><div class="c-city-warning-around"></div></html>`,
                    { headers: { "content-type": "text/html" } },
                );
            });
            const result = await request(version, "weatherAlerts", { WeatherAlerts: { Provider: "QWeatherWeb" } });
            assert.match(result.alerts[0].description, /暴雨/);
            assert.equal(result.alerts[0].importance, version === "v3" ? "HIGH" : "HIGHER");
            if (cancelled) assert.deepEqual(result.alerts[0].responses, [version === "v3" ? "ALL_CLEAR" : "ALLCLEAR"]);
            assert.equal(result.alerts[0].id, "00000000-0000-4000-8000-000000000001");
        });
    }

    test(`${version} QWeather minutely accepts millisecond ISO timestamps`, async t => {
        t.mock.method(Date, "now", () => now * 1000);
        t.mock.method(globalThis, "fetch", async url => {
            if (new URL(url).hostname === "weatherkit.apple.com") return new Response(encode(version, {}), { headers: { "content-type": contentType } });
            return Response.json({ code: "200", updateTime: new Date(now * 1000).toISOString(), summary: "未来两小时有雨", minutely: Array.from({ length: 24 }, (_, index) => ({ fxTime: new Date((now + index * 300) * 1000 + 625).toISOString(), precip: "0.5" })) });
        });
        const result = await request(version, "forecastNextHour", { NextHour: { Provider: "QWeather" } });
        assert.ok(result, "valid precipitation must survive fractional source timestamps");
        assert.equal(result.minutes[0].startTime, now);
        assert.equal(result.minutes[0].precipitationIntensity, 6);
        assert.equal(result.minutes.length, 85);
    });
}
