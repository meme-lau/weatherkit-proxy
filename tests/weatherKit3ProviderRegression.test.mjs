import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { Builder, ByteBuffer } from "flatbuffers";
import app from "../src/Hono.js";
import WeatherKit2 from "../src/class/WeatherKit2.mjs";
import WeatherKit3 from "../src/class/WeatherKit3.mjs";
import QWeather from "../src/class/QWeather.mjs";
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
    test(`${version} current weather preserves source time with five-minute freshness`, async t => {
        t.mock.method(Date, "now", () => now * 1000);
        const source = encode(version, {
            currentWeather: {
                metadata: { providerName: "Apple" },
                precipitationAmountNext1hByType: [],
                precipitationAmountNext6hByType: [],
                precipitationAmountNext24hByType: [],
                precipitationAmountPrevious1hByType: [],
                precipitationAmountPrevious6hByType: [],
                precipitationAmountPrevious24hByType: [],
            },
        });
        t.mock.method(globalThis, "fetch", async url => {
            if (new URL(url).hostname === "weatherkit.apple.com") return new Response(source, { headers: { "content-type": contentType } });
            return Response.json({
                status: "ok",
                server_time: 1_799_999_400,
                location: [22.54, 114.06],
                result: {
                    realtime: {
                        status: "ok",
                        skycon: "CLOUDY",
                        cloudrate: 0.9,
                        humidity: 0.7,
                        precipitation: { local: { intensity: 0 } },
                        pressure: 101000,
                        temperature: 10.67,
                        apparent_temperature: 9.1,
                        visibility: 10,
                        wind: { direction: 180, speed: 5 },
                    },
                },
            });
        });
        const result = await request(version, "currentWeather");
        assert.equal(result.metadata.reportedTime, 1_799_999_400);
        assert.equal(result.metadata.readTime, 1_800_000_000);
        assert.equal(result.metadata.expireTime, 1_800_000_300);
        assert.ok(Math.abs(result.temperature - 10.67) < 0.00001);
    });

    for (const provider of ["ColorfulClouds", "QWeather"]) {
        for (const invalid of ["missing", "empty", "negative", "null", "bad-time", ...(provider === "QWeather" ? ["boolean", "bad-update"] : [])]) {
            test(`${version} keeps Apple rain when ${provider} minutes are ${invalid}`, async t => {
                const source = encode(version, {
                    forecastNextHour: {
                        metadata: { providerName: "Apple" },
                        forecastStart: now,
                        forecastEnd: now + 3600,
                        condition: [],
                        summary: [],
                        minutes: [{ startTime: now, precipitationIntensity: 6, perceivedPrecipitationIntensity: 1.2 }],
                    },
                });
                t.mock.method(globalThis, "fetch", async url => {
                    if (new URL(url).hostname === "weatherkit.apple.com") return new Response(source, { headers: { "content-type": contentType } });
                    const values = invalid === "missing" ? undefined : invalid === "empty" ? [] : [invalid === "negative" ? -1 : invalid === "boolean" ? true : invalid === "null" ? null : 6];
                    return Response.json(
                        provider === "ColorfulClouds"
                            ? { status: "ok", server_time: invalid === "bad-time" ? "invalid" : now, result: { minutely: { status: "ok", description: "有雨", precipitation_2h: values } } }
                            : { code: "200", updateTime: invalid === "bad-update" ? null : new Date(now * 1000).toISOString(), summary: "有雨", minutely: values?.map(precip => ({ fxTime: invalid === "bad-time" ? "invalid" : new Date(now * 1000).toISOString(), precip })) },
                    );
                });
                const result = await request(version, "forecastNextHour", { NextHour: { Provider: provider } });
                assert.equal(result?.metadata.providerName, "Apple", "invalid provider data must not erase a usable Apple forecast");
                assert.equal(result.minutes[0].precipitationIntensity, 6);
            });
        }
    }
    // Zero meant an omitted endTime in WK2. In WK3 it is an explicit Unix epoch,
    // so an ongoing segment must use an absent optional timestamp instead.
    for (const provider of ["ColorfulClouds", "QWeather"]) {
        for (const scenario of [
            { name: "ongoing rain", rainFrom: 0, rainTo: 120, token: "CONSTANT", conditionEnd: null, summaryEnd: null },
            { name: "ongoing heavy rain", rainFrom: 0, rainTo: 120, intensity: 60, token: "CONSTANT", conditionEnd: null, summaryEnd: null },
            { name: "rain with null description", rainFrom: 0, rainTo: 120, description: null, token: "CONSTANT", conditionEnd: null, summaryEnd: null },
            { name: "rain starting in ten minutes", rainFrom: 10, rainTo: 120, token: "START", conditionEnd: 600, summaryEnd: 600 },
            { name: "rain stopping in five minutes", rainFrom: 0, rainTo: 5, token: "STOP", conditionEnd: 300, summaryEnd: 300 },
            { name: "rain stopping in thirty minutes", rainFrom: 0, rainTo: 30, token: "CONSTANT", conditionEnd: null, summaryEnd: 1800 },
        ]) {
            test(`${version} ${provider} keeps valid end times for ${scenario.name}`, async t => {
                t.mock.method(Date, "now", () => now * 1000);
                t.mock.method(globalThis, "fetch", async url => {
                    if (new URL(url).hostname === "weatherkit.apple.com") return new Response(encode(version, {}), { headers: { "content-type": contentType } });
                    const intensity = index => (index >= scenario.rainFrom && index < scenario.rainTo ? (scenario.intensity ?? 6) : 0);
                    const description = Object.hasOwn(scenario, "description") ? scenario.description : "未来两小时有雨";
                    if (provider === "ColorfulClouds")
                        return Response.json({
                            status: "ok",
                            server_time: now,
                            location: [22.54, 114.06],
                            result: {
                                minutely: {
                                    status: "ok",
                                    description,
                                    probability: [0.95, 0.95, 0.95, 0.95],
                                    precipitation_2h: Array.from({ length: 120 }, (_, index) => intensity(index)),
                                },
                            },
                        });
                    return Response.json({ code: "200", updateTime: new Date(now * 1000).toISOString(), summary: description, minutely: Array.from({ length: 24 }, (_, index) => ({ fxTime: new Date((now + index * 300) * 1000).toISOString(), precip: String(intensity(index * 5) / 12) })) });
                });
                const result = await request(version, "forecastNextHour", { NextHour: { Provider: provider } });
                assert.ok(result, "a visible rain forecast must be retained");
                const start = provider === "ColorfulClouds" ? now - 60 : now;
                const openEnd = version === "v3" ? undefined : 0;
                assert.equal(result.condition[0].forecastToken, scenario.token);
                if (scenario.intensity === 60) assert.equal(result.condition[0].beginCondition, "HEAVY_RAIN");
                assert.equal(result.condition[0].endTime, scenario.conditionEnd === null ? openEnd : start + scenario.conditionEnd);
                assert.equal(result.summary[0].endTime, scenario.summaryEnd === null ? openEnd : start + scenario.summaryEnd);
                assert.equal(result.condition.at(-1).endTime, openEnd);
                assert.equal(result.summary.at(-1).endTime, openEnd);
                for (const row of [...result.condition, ...result.summary]) {
                    assert.ok(row.endTime === openEnd || row.endTime > row.startTime, "a forecast segment must never end before it starts");
                }
                assert.equal(result.minutes.length, 85);
                assert.ok(result.minutes.some(minute => minute.perceivedPrecipitationIntensity > 0.1));
            });
        }
    }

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

    for (const provider of ["ColorfulClouds", "QWeather"]) {
        for (const scenario of ["failed", "clear", "trace"]) {
            test(`${version} ${provider} ${scenario === "failed" ? "failure keeps Apple rain" : `retains ${scenario} minute data`}`, async t => {
                t.mock.method(Date, "now", () => now * 1000);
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
                    if (scenario === "failed") return Response.json({ status: "failed", code: "500" });
                    const intensity = scenario === "clear" ? 0 : 0.09;
                    return Response.json(
                        provider === "ColorfulClouds"
                            ? {
                                  status: "ok",
                                  server_time: now,
                                  location: [22.54, 114.06],
                                  result: {
                                      minutely: {
                                          status: "ok",
                                          description: scenario === "clear" ? "未来两小时无雨" : "附近有雨",
                                          probability: [0.5, 0.5, 0.5, 0.5],
                                          precipitation_2h: Array(120).fill(intensity),
                                      },
                                  },
                              }
                            : { code: "200", updateTime: new Date(now * 1000).toISOString(), summary: scenario === "clear" ? "未来两小时无雨" : "附近有雨", minutely: Array.from({ length: 24 }, (_, index) => ({ fxTime: new Date((now + index * 300) * 1000).toISOString(), precip: String(intensity / 12) })) },
                    );
                });
                const result = await request(version, "forecastNextHour", { NextHour: { Provider: provider } });
                if (scenario === "failed") {
                    assert.equal(result.metadata.providerName, "Apple");
                    assert.equal(result.minutes[0].precipitationIntensity, 2);
                } else {
                    assert.ok(result, "valid clear or trace data must remain in the encoded response");
                    assert.equal(result.metadata.providerName, provider === "ColorfulClouds" ? "彩云天气" : "和风天气");
                    assert.equal(result.metadata.readTime, now);
                    assert.equal(result.metadata.expireTime, now + 600);
                    assert.equal(result.minutes.length, 85);
                    assert.ok(Math.abs(result.minutes[0].precipitationIntensity - (scenario === "clear" ? 0 : 0.09)) < 0.000001);
                    if (scenario === "clear") assert.equal(result.condition[0].forecastToken, "CLEAR");
                    if (version === "v3") {
                        assert.equal(result.condition.at(-1)?.endTime, undefined);
                        assert.equal(result.summary.at(-1)?.endTime, undefined);
                    }
                }
            });
        }
    }

    test(`${version} partial regional cancellation preserves the active Apple alert`, async t => {
        const detailsUrl = "https://www.qweather.com/severe-weather/xiangzhou-101280704.html?from=AppleWeatherService";
        const source = encode(version, {
            weatherAlerts: {
                metadata: { providerName: "QWeather", language: "zh-CN", expireTime: now + 600 },
                detailsUrl,
                alerts: [{ id: "00000000-0000-4000-8000-000000000001", description: "雷电黄色预警", severity: "MODERATE", urgency: "EXPECTED", responses: ["MONITOR"], issuedTime: 1796781900, expireTime: now + 86400 }],
            },
        });
        const html = readFileSync(new URL("./fixtures/qweather-partial-cancellation.html", import.meta.url), "utf8");
        t.mock.method(globalThis, "fetch", async url => {
            const host = new URL(url).hostname;
            if (host === "weatherkit.apple.com") return new Response(source, { headers: { "content-type": contentType } });
            if (host === "www.qweather.com") return new Response(html, { headers: { "content-type": "text/html" } });
            throw new Error(`Unexpected provider: ${host}`);
        });
        const result = await request(version, "weatherAlerts", { WeatherAlerts: { Provider: "QWeatherWeb" } });
        assert.equal(result.alerts.length, 1);
        assert.equal(result.alerts[0].urgency, "EXPECTED");
        assert.deepEqual(result.alerts[0].responses, ["MONITOR"]);
        assert.equal(result.alerts[0].id, "00000000-0000-4000-8000-000000000001");
        assert.equal(result.alerts[0].expireTime, now + 86400);
        assert.equal(result.metadata.expireTime, now + 600);
    });

    for (const cancelled of [false, true]) {
        test(`${version} enriches ${cancelled ? "cancelled" : "severe"} alerts using provider enums`, async t => {
            const detailsUrl = "https://www.qweather.com/severe-weather/shenzhen-101280601.html?from=AppleWeatherService";
            const source = encode(version, {
                weatherAlerts: {
                    metadata: { providerName: "QWeather", language: "zh-CN" },
                    detailsUrl,
                    alerts: [{ id: "00000000-0000-4000-8000-000000000001", description: "极端天气", token: "1003", severity: "SEVERE", importance: version === "v3" ? (cancelled ? "HIGH" : "UNKNOWN") : "HIGHER", responses: [], issuedTime: now }],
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

for (const format of ["JSON", "FlatBuffer"]) {
    test(`WK3 QWeather returns numeric URL coordinates in ${format} forecasts`, async t => {
        const config = encodeConfigPayload(JSON.stringify({ Weather: { Provider: "QWeather", Replace: ["CN"] }, NextHour: { Provider: "QWeather" } }));
        const names = ["currentWeather", "forecastDaily", "forecastHourly", "forecastNextHour"];
        const updateTime = new Date(now * 1000).toISOString();
        const fixtures = {
            "/v7/weather/now": { now: { pubTime: updateTime, temp: "25", text: "小雨" } },
            "/v7/weather/10d": { daily: [{ fxDate: updateTime.slice(0, 10), tempMax: "28", textDay: "小雨" }] },
            "/v7/weather/168h": { hourly: [{ fxTime: updateTime, temp: "25", text: "小雨" }] },
            "/v7/minutely/5m": { summary: "有雨", minutely: [{ fxTime: updateTime, precip: "0.5" }] },
        };
        t.mock.method(Date, "now", () => now * 1000);
        t.mock.method(globalThis, "fetch", async url => {
            const { hostname, pathname } = new URL(url);
            if (hostname === "weatherkit.apple.com") {
                return format === "JSON" ? Response.json({}) : new Response(encode("v3", {}), { headers: { "content-type": contentType } });
            }
            return Response.json({ code: "200", updateTime, ...fixtures[pathname] });
        });
        const response = await app.request(`https://proxy.example/p/${config}/api/v3/weather/zh-Hans/-30.75/119.25?country=CN&dataSets=${names.join(",")}`);
        assert.equal(response.status, 200);
        const products = format === "JSON" ? await response.json() : WeatherKit3.decodeProducts(new ByteBuffer(new Uint8Array(await response.arrayBuffer())), names).products;
        for (const name of names) {
            assert.equal(products[name]?.metadata?.latitude, -30.75, name);
            assert.equal(products[name]?.metadata?.longitude, 119.25, name);
        }
    });
}

test("WK3 Caiyun daily forecast accepts fractional provider timestamps", async t => {
    t.mock.method(globalThis, "fetch", async url => {
        if (new URL(url).hostname === "weatherkit.apple.com") return new Response(encode("v3", {}), { headers: { "content-type": contentType } });
        return Response.json({
            status: "ok",
            server_time: now + 0.625,
            location: [22.54, 114.06],
            result: {
                daily: {
                    status: "ok",
                    skycon: [{ date: "2027-01-15T00:00:00+08:00", value: "HEAVY_RAIN" }],
                    temperature: [{ min: 20, max: 25 }],
                },
            },
        });
    });
    const result = await request("v3", "forecastDaily");
    assert.ok(result, "valid daily data must not be rejected with the metadata");
    assert.equal(result.metadata.reportedTime, now);
    assert.equal(result.days[0].temperatureMax, 25);
    assert.deepEqual(result.days[0].conditionCode, ["HEAVY_RAIN"]);
});

test("WK3 QWeather missing astronomical events preserve usable Apple times", async t => {
    const forecastStart = Date.parse("2027-01-15T00:00:00+08:00") / 1000;
    const source = encode("v3", { forecastDaily: { metadata: { providerName: "Apple" }, days: [{ forecastStart, forecastEnd: forecastStart + 86400, moonrise: forecastStart + 3600, moonset: forecastStart + 7200, sunrise: forecastStart + 21600, sunset: forecastStart + 64800 }] } });
    t.mock.method(globalThis, "fetch", async url =>
        new URL(url).hostname === "weatherkit.apple.com"
            ? new Response(source, { headers: { "content-type": contentType } })
            : Response.json({ code: "200", updateTime: "2027-01-15T12:00:00+08:00", daily: [{ fxDate: "2027-01-15", tempMax: "28", textDay: "中雨", moonrise: "", moonset: "", sunrise: "invalid", sunset: "17:00" }] }),
    );
    const result = await request("v3", "forecastDaily", { Weather: { Provider: "QWeather", Replace: ["CN"] } });
    assert.equal(result.days[0].temperatureMax, 28);
    assert.equal(result.days[0].moonrise, forecastStart + 3600);
    assert.equal(result.days[0].moonset, forecastStart + 7200);
    assert.equal(result.days[0].sunrise, forecastStart + 21600);
    assert.equal(result.days[0].sunset, forecastStart + 61200);
});

test("QWeather air quality can backfill WK3 at a fractional wall-clock second", async t => {
    t.mock.method(Date, "now", () => now * 1000 + 625);
    t.mock.method(globalThis, "fetch", async () => Response.json({ indexes: [{ aqi: "46", code: "us-epa", level: null, primaryPollutant: { code: "pm25" } }], pollutants: [{ code: "pm25", concentration: { value: 10, unit: "μg/m³" }, subIndexes: [{ code: "us-epa", aqi: 46 }] }] }));
    const product = await new QWeather({ country: "CN", latitude: 22.54, longitude: 114.06 }, "test").CurrentAirQuality();
    const bytes = encode("v3", { airQuality: product });
    const result = WeatherKit3.decodeProducts(new ByteBuffer(bytes), ["airQuality"]).products.airQuality;
    assert.equal(result.metadata.readTime, now);
    assert.equal(result.metadata.reportedTime, now);
    assert.equal(result.metadata.expireTime, now + 300);
    assert.equal(result.index, 46);
});
