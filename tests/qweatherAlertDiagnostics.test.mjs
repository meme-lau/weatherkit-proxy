import assert from "node:assert/strict";
import test from "node:test";
import QWeather from "../src/class/QWeather.mjs";
import { encodeConfigPayload } from "../src/function/configPayload.mjs";
import app from "../src/Hono.js";

const region = "private-area-101010100";
const page = `https://www.qweather.com/severe-weather/${region}.html?from=AppleWeatherService`;

function captureLogs(t) {
    const logs = [];
    for (const method of ["log", "info", "warn", "error"]) t.mock.method(console, method, (...args) => logs.push(args));
    return logs;
}

test("v1 separates upstream 403 from an empty page without logging credentials, location or raw UA", async t => {
    const logs = captureLogs(t);
    const config = encodeConfigPayload(JSON.stringify({ API: { QWeather: { Token: "PRIVATE_KEY" } } }));
    const scenarios = [
        [403, "text/html", "PRIVATE_DENIAL", "WeatherKit_weatherd_PRIVATE_VERSION", "http-error", "weatherkit"],
        [200, "text/html; charset=UTF-8", '<h3 class="qweather-title">暂无预警</h3>', "", "no-alerts", "default-safari"],
        [200, "text/html", "<html>PRIVATE_CHALLENGE</html>", "Mozilla/5.0 PRIVATE_VERSION", "unrecognized-page", "browser"],
        [200, "application/json", "{}", "PRIVATE_AGENT", "unexpected-content", "other"],
    ];
    let calls = 0;
    const requests = [];
    t.mock.method(globalThis, "fetch", async (url, init) => {
        requests.push({ url, headers: new Headers(init.headers) });
        const [status, type, body] = scenarios[calls++];
        return new Response(body, { status, headers: { "Content-Type": type } });
    });
    for (const [status, , , agent, outcome, family] of scenarios) {
        const response = await app.request(`https://proxy.example/p/${config}/api/v1/weatherAlerts?ids=${region}&lang=zh-CN&test=PRIVATE_QUERY`, {
            headers: { "User-Agent": agent, Cookie: "PRIVATE_COOKIE", Authorization: "Bearer PRIVATE_AUTH" },
        });
        assert.equal(response.status, 200);
        assert.deepEqual(await response.json(), []);
        const entry = JSON.parse(logs.findLast(([tag]) => tag === "QWeather.FetchWeatherAlertPage")[1]);
        assert.equal(entry.upstreamStatus, status);
        assert.equal(entry.outcome, outcome);
        assert.equal(entry.agent, family);
    }
    assert.equal(calls, scenarios.length);
    for (const { url, headers } of requests) {
        assert.equal(url, page);
        for (const key of ["cookie", "authorization", "x-qw-api-key"]) assert.equal(headers.has(key), false);
    }
    const serialized = JSON.stringify(logs);
    assert.doesNotMatch(serialized, /PRIVATE_|private-area|101010100|AppleWeatherService/);
    assert.ok(!serialized.includes(config));
});

test("network errors do not log raw exception text or trigger another upstream request", async t => {
    const logs = captureLogs(t);
    const fetch = t.mock.method(globalThis, "fetch", async () => {
        throw new DOMException("PRIVATE_DIAGNOSTIC", "AbortError");
    });
    const result = await new QWeather({}).WeatherAlertWeb(page);
    assert.deepEqual(result.alerts, []);
    assert.equal(fetch.mock.callCount(), 1);
    assert.match(JSON.stringify(logs), /timeout/);
    assert.doesNotMatch(JSON.stringify(logs), /PRIVATE_|101010100/);
});
