import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { Builder, ByteBuffer } from "flatbuffers";
import app from "../src/Hono.js";
import ColorfulClouds from "../src/class/ColorfulClouds.mjs";
import WeatherKit3 from "../src/class/WeatherKit3.mjs";
import { encodeConfigPayload } from "../src/function/configPayload.mjs";
import { Response as processResponse } from "../src/process/Response.mjs";

const flatBufferType = "application/vnd.apple.flatbuffer";
const path = "/api/v3/weather/zh-Hans/22.54/114.06?country=CN&dataSets=currentWeather,forecastHourly,marineForecast";
const proxyConfig = encodeConfigPayload(JSON.stringify({ Weather: { Provider: "ColorfulClouds", Replace: ["CN"] } }));

test("Vercel dispatches bare and configured v2/v3 routes to the Hono entry point", () => {
    const { routes } = JSON.parse(readFileSync(new URL("../vercel.json", import.meta.url), "utf8"));
    for (const version of ["v2", "v3"]) {
        for (const prefix of ["", `/p/${proxyConfig}`]) {
            const route = routes.find(({ src }) => new RegExp(`^${src}$`).test(`${prefix}/api/${version}/weather/zh-Hans/22.54/114.06`));
            assert.equal(route?.dest, "src/Vercel.js");
        }
    }
});

function table(buffer, position, slot) {
    const offset = buffer.__offset(position, 4 + 2 * slot);
    return offset ? buffer.__indirect(position + offset) : undefined;
}

function stringTable(builder, value) {
    const string = builder.createString(value);
    builder.startObject(1);
    builder.addFieldOffset(0, string, 0);
    return builder.endObject();
}

// Independent fixture for the WK3 slot layout, including an unsupported nested field.
function weatherBytes({ unknownHourly = true } = {}) {
    const builder = new Builder();
    const futureRoot = stringTable(builder, "Apple marine product");
    const hourly = unknownHourly ? stringTable(builder, "Apple future hourly field") : 0;
    builder.startObject(34);
    builder.addFieldFloat32(25, 20, 0);
    const current = builder.endObject();
    builder.startObject(12);
    builder.addFieldOffset(1, current, 0);
    builder.addFieldOffset(3, hourly, 0);
    builder.addFieldOffset(11, futureRoot, 0);
    builder.finish(builder.endObject());
    return builder.asUint8Array();
}

function encodeProducts(products) {
    const overlay = WeatherKit3.createOverlay(new ByteBuffer(weatherBytes({ unknownHourly: false })));
    for (const [name, product] of Object.entries(products)) assert.equal(overlay.replace(name, product), true);
    return overlay.finish();
}

test("downloaded WK3 route forwards the original Accept and rewrites scalar REST JSON", async t => {
    const origin = { currentWeather: { temperature: 20, conditionCode: "RAIN", unknown: true }, marineForecast: { keep: true } };
    const fetchApple = t.mock.method(globalThis, "fetch", async (url, { headers }) => {
        assert.equal(url, `https://weatherkit.apple.com${path}`);
        assert.equal(headers.accept, flatBufferType);
        assert.equal(headers.host, undefined);
        return Response.json(origin, { headers: { etag: '"apple"' } });
    });
    const now = t.mock.method(ColorfulClouds.prototype, "CurrentWeather", async () => ({ metadata: { providerName: "Caiyun" }, temperature: 25, conditionCode: "CLEAR" }));
    t.mock.method(ColorfulClouds.prototype, "ForecastHourly", async () => undefined);
    const res = await app.request(`http://proxy.workers.dev:8787/p/${proxyConfig}${path}`, { headers: { Accept: flatBufferType } });
    assert.equal(res.status, 200);
    assert.equal(fetchApple.mock.callCount(), 1);
    assert.equal(now.mock.callCount(), 1);
    assert.equal(res.headers.get("etag"), null);
    assert.deepEqual(await res.json(), { ...origin, currentWeather: { ...origin.currentWeather, temperature: 25, conditionCode: "CLEAR", metadata: { providerName: "Caiyun" } } });
});

test("WK3 FlatBuffer encodes the condition vector and preserves unsupported products", async t => {
    t.mock.method(globalThis, "fetch", async () => new Response(weatherBytes(), { headers: { "content-type": flatBufferType } }));
    t.mock.method(ColorfulClouds.prototype, "CurrentWeather", async () => ({ metadata: { providerName: "Caiyun", latitude: "22.54", longitude: "114.06" }, temperature: 25, conditionCode: "RAIN" }));
    const hourly = t.mock.method(ColorfulClouds.prototype, "ForecastHourly", async () => assert.fail("a malformed product should be preserved"));
    const res = await app.request(`https://proxy.pages.dev${path}`);
    assert.equal(res.status, 200);
    assert.equal(hourly.mock.callCount(), 0);
    const body = new ByteBuffer(new Uint8Array(await res.arrayBuffer()));
    const root = body.readUint32(0);
    const current = table(body, root, 1);
    assert.equal(body.readFloat32(current + body.__offset(current, 54)), 25);
    const condition = current + body.__offset(current, 6);
    assert.equal(body.__vector_len(condition), 1);
    assert.equal(body.readUint8(body.__vector(condition)), 25); // WK3 ConditionCode.RAIN
    const marine = table(body, root, 11);
    const hourlyTable = table(body, root, 3);
    assert.equal(body.__string(marine + body.__offset(marine, 4)), "Apple marine product");
    assert.equal(body.__string(hourlyTable + body.__offset(hourlyTable, 4)), "Apple future hourly field");
});

test("WK3 binary passthrough preserves response bytes when configured data sets do not match", async t => {
    const bytes = weatherBytes({ unknownHourly: false });
    t.mock.method(globalThis, "fetch", async () => new Response(bytes, { headers: { "content-type": flatBufferType } }));
    const res = await app.request("https://proxy.vercel.app/api/v3/weather/en-US/22.54/114.06?country=US&dataSets=marineForecast");
    assert.equal(res.status, 200);
    assert.deepEqual(new Uint8Array(await res.arrayBuffer()), bytes);
});

test("WK3 replaces QWeather daily and hourly data and encodes the hourly precipitation range", async t => {
    const updateTime = "2026-12-07T00:00:00+08:00";
    const forecastStart = Date.parse(updateTime) / 1000;
    const metadata = { providerName: "Apple", latitude: 22.54, longitude: 114.06 };
    const source = encodeProducts({
        forecastDaily: { metadata, days: [{ forecastStart, forecastEnd: forecastStart + 86400, temperatureMax: 20, daytimeForecast: { conditionCode: ["CLOUDY"] } }] },
        forecastHourly: { metadata, hours: [{ forecastStart, temperature: 20, conditionCode: ["CLOUDY"], humidity: 80 }] },
    });
    t.mock.method(globalThis, "fetch", async url => {
        const request = new URL(url);
        if (request.hostname === "weatherkit.apple.com") return new Response(source, { headers: { "content-type": flatBufferType } });
        if (request.pathname.endsWith("/10d")) return Response.json({ code: "200", updateTime, daily: [{ fxDate: "2026-12-07", tempMax: "26", textDay: "中雨" }] });
        if (request.pathname.endsWith("/168h")) return Response.json({ code: "200", updateTime, hourly: [{ fxTime: updateTime, temp: "23", text: "中雨", precip: "2.5" }] });
        assert.fail(`Unexpected request path ${request.pathname}`);
    });
    const config = encodeConfigPayload(JSON.stringify({ Weather: { Provider: "QWeather", Replace: ["CN"] } }));
    const res = await app.request(`https://proxy.vercel.app/p/${config}/api/v3/weather/zh-Hans/22.54/114.06?country=CN&dataSets=forecastDaily,forecastHourly`);
    assert.equal(res.status, 200);
    const { products, failed } = WeatherKit3.decodeProducts(new ByteBuffer(new Uint8Array(await res.arrayBuffer())), ["forecastDaily", "forecastHourly"]);
    assert.equal(failed.size, 0);
    const day = products.forecastDaily.days[0];
    assert.equal(day.temperatureMax, 26);
    assert.deepEqual(day.daytimeForecast.conditionCode, ["RAIN"]);
    assert.deepEqual(day.precipitationAmountByType, [{ precipitationType: ["RAIN"], expected: 2.5, minimum: 2.5, maximum: 2.5 }]);
    const hour = products.forecastHourly.hours[0];
    assert.equal(hour.temperature, 23);
    assert.equal(hour.humidity, 80);
    assert.deepEqual(hour.conditionCode, ["RAIN"]);
    assert.deepEqual(hour.precipitationAmount, { expected: 2.5, minimum: 2.5, maximum: 2.5 });
});

test("invalid WK3 JSON and error responses pass through", async () => {
    const request = { url: `https://weatherkit.apple.com${path}` };
    for (const input of [
        { status: 200, headers: { "content-type": "application/json" }, body: "{" },
        { status: 503, headers: { "content-type": "application/json" }, body: '{"currentWeather":{"temperature":19}}' },
    ]) {
        assert.equal(await processResponse(request, input), input);
    }
});

test("WK3 preserves upstream not-modified responses", async t => {
    t.mock.method(globalThis, "fetch", async () => new Response(null, { status: 304, headers: { etag: '"apple"' } }));
    const res = await app.request("https://proxy.pages.dev/api/v3/weather/en-US/22.54/114.06?country=US&dataSets=currentWeather");
    assert.equal(res.status, 304);
    assert.equal(res.headers.get("etag"), '"apple"');
    assert.equal(await res.text(), "");
});

test("WK3 backfills an empty daily forecast and excludes rejected hourly changes from daily totals", async t => {
    const forecastStart = 1_800_000_000;
    const metadata = { providerName: "Apple", temporarilyUnavailable: true };
    const names = ["forecastDaily", "forecastHourly"];
    const source = encodeProducts({
        forecastDaily: { metadata },
        forecastHourly: { metadata: { providerName: "Apple" }, hours: [{ forecastStart, temperature: 20, precipitationAmount: 0 }] },
    });
    t.mock.method(globalThis, "fetch", async () => new Response(source, { headers: { "content-type": flatBufferType } }));
    t.mock.method(ColorfulClouds.prototype, "Daily", async () => ({ metadata: { providerName: "Caiyun" }, days: [{ forecastStart, forecastEnd: forecastStart + 86400, temperatureMax: 26 }] }));
    t.mock.method(ColorfulClouds.prototype, "ForecastHourly", async () => ({ metadata: { providerName: "Caiyun" }, hours: [{ forecastStart, humidity: 128, precipitationAmount: 2.5 }] }));
    const res = await app.request(`https://proxy.pages.dev/api/v3/weather/zh-Hans/22.54/114.06?country=CN&dataSets=${names.join(",")}`);
    assert.equal(res.status, 200);
    const { products } = WeatherKit3.decodeProducts(new ByteBuffer(new Uint8Array(await res.arrayBuffer())), names);
    assert.equal(products.forecastDaily.days[0].temperatureMax, 26);
    assert.equal(products.forecastDaily.days[0].precipitationAmountByType, undefined);
    assert.equal(products.forecastHourly.hours[0].precipitationAmount.expected, 0);
});
