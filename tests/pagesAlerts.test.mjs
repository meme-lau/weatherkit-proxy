import assert from "node:assert/strict";
import test from "node:test";
import { ByteBuffer } from "flatbuffers";
import { onRequest } from "../alert-pages/functions/api/alerts.js";
import QWeather from "../src/class/QWeather.mjs";
import WeatherKit2 from "../src/class/WeatherKit2.mjs";
import WeatherKit3 from "../src/class/WeatherKit3.mjs";
import { encodeConfigPayload } from "../src/function/configPayload.mjs";
import { GET } from "../src/Vercel.js";
import { appleAlert } from "./fixtures/appleAlert.mjs";

const origin = "https://alerts.example.org";
const secret = "private-test-relay-token-under-test";
const region = "shenzhen-101280601";
const page = "https://www.qweather.com/severe-weather/shenzhen-101280601.html?from=AppleWeatherService";
const endpoint = origin + "/api/alerts?region=" + region + "&lang=zh-CN";
const route = "https://proxy.example/api/v1/weatherAlerts?ids=" + region + "&lang=zh-CN";
const html = `<h1 class="c-submenu__location">深圳市</h1>
<div class="c-city-warning-events warning--blue"><h3>深圳市气象台发布强季风蓝色预警</h3>
<p>发布日期：2026-12-19T17:08+08:00</p><p class="warning-events__txt">测试公告</p>
<div class="warning-defense__txt"><p>1. 测试指南</p></div></div>`;

function configure(t) {
    const keys = ["QWEATHER_PAGES_URL", "QWEATHER_PAGES_SECRET"];
    const saved = keys.map(key => process.env[key]);
    t.after(() =>
        keys.forEach((key, i) => {
            if (saved[i] === undefined) delete process.env[key];
            else process.env[key] = saved[i];
        }),
    );
    process.env.QWEATHER_PAGES_URL = origin + "/";
    process.env.QWEATHER_PAGES_SECRET = secret;
    const logs = [];
    for (const method of ["log", "info", "warn", "error"]) t.mock.method(console, method, (...args) => logs.push(args));
    return logs;
}

async function pages(request, token = secret) {
    return onRequest({ request, env: { QWEATHER_PAGES_SECRET: token } });
}

test("Vercel v1 sends only region, normalized language and service credentials to Pages, which parses the fixed QWeather URL", async t => {
    const logs = configure(t);
    const requests = [];
    t.mock.method(globalThis, "fetch", async (url, init) => {
        const request = new Request(url, init);
        requests.push(request);
        if (request.url === endpoint && requests.length === 1) return pages(request);
        if (request.url === page && requests.length === 2) return new Response(html, { headers: { "Content-Type": "text/html" } });
        return new Response("denied", { status: 403 });
    });
    const headers = { Referer: "https://PRIVATE_ORIGIN.example/", Authorization: "Bearer PRIVATE_APPLE", Cookie: "PRIVATE_COOKIE", "User-Agent": "PRIVATE_DEVICE", "Accept-Language": "PRIVATE_LOCALE" };
    const config = encodeConfigPayload(JSON.stringify({ API: { QWeather: { Token: "PRIVATE_TOKEN" } }, QWEATHER_PAGES_URL: "https://untrusted.example" }));
    const response = await GET(new Request(route.replace("/api/", "/p/" + config + "/api/") + "&QWEATHER_PAGES_URL=https://untrusted.example", { headers }));
    assert.deepEqual(
        requests.map(r => r.url),
        [endpoint, page],
    );
    assert.equal(requests[0].headers.get("authorization"), "Bearer " + secret);
    assert.equal(requests[0].redirect, "error");
    assert.equal(requests[1].redirect, "manual");
    assert.equal(requests[1].headers.has("authorization"), false);
    assert.equal(requests[0].headers.has("referer"), false);
    assert.equal(requests[1].headers.get("referer"), "https://www.qweather.com/");
    for (const r of requests) assert.doesNotMatch(JSON.stringify([...r.headers]), /PRIVATE_/);
    const [detail] = await response.json();
    assert.equal(detail.description, "强季风蓝色预警");
    assert.deepEqual(
        detail.messages.map(m => m.text),
        ["测试公告", "测试指南"],
    );
    assert.doesNotMatch(JSON.stringify(logs), /PRIVATE_|private-test|101280601|shenzhen|untrusted/);
});

test("bad relay configuration cannot disclose the secret or send a direct fallback request", async t => {
    configure(t);
    const outbound = t.mock.method(globalThis, "fetch", async () => new Response("failed", { status: 500 }));
    for (const url of ["http://relay.example", "https://user:pw@relay.example", origin + "/path", origin + "?key=x", origin + "#x", "invalid"]) {
        process.env.QWEATHER_PAGES_URL = url;
        assert.deepEqual(await (await GET(new Request(route))).json(), []);
    }
    process.env.QWEATHER_PAGES_URL = origin;
    process.env.QWEATHER_PAGES_SECRET = "";
    assert.deepEqual(await (await GET(new Request(route))).json(), []);
    assert.equal(outbound.mock.callCount(), 0);
});

test("relay failures, crossed city data and invalid responses never leak into details or trigger a second upstream", async t => {
    const logs = configure(t);
    let respond;
    const calls = [];
    t.mock.method(globalThis, "fetch", async url => {
        calls.push(String(url));
        return respond();
    });
    const src = QWeather.ExtractWeatherAlertPage(html);
    const valid = { ...src.alerts[0], areaId: "101280601" };
    for (respond of [
        () => new Response("denied", { status: 401 }),
        () => new Response("error", { status: 502 }),
        () => new Response("<html>login</html>"),
        () => new Response("{", { headers: { "Content-Type": "application/json" } }),
        () => Response.json({ region: "other-101280601", ...src, alerts: [valid] }),
        () => Response.json({ region, ...src, alerts: [{ ...valid, areaId: "101281901" }] }),
        () => Response.json({ region, ...src, alerts: [{ ...valid, issuedTime: "bad" }] }),
        () => {
            throw new DOMException("PRIVATE_DETAILS", "TimeoutError");
        },
    ]) {
        const response = await GET(new Request(route));
        assert.equal(response.status, 200);
        assert.deepEqual(await response.json(), []);
        assert.deepEqual(calls.splice(0), [endpoint]);
    }
    assert.doesNotMatch(JSON.stringify(logs), /PRIVATE_|101280601|shenzhen|private-test/);
});

test("Pages requires its own secret and accepts only city identifiers on the dedicated route", async t => {
    configure(t);
    const outbound = t.mock.method(globalThis, "fetch", async () => new Response("not expected"));
    const headers = { Authorization: "Bearer " + secret };
    assert.equal((await pages(new Request(endpoint, { headers }), "")).status, 503);
    assert.equal((await pages(new Request(endpoint))).status, 401);
    assert.equal((await pages(new Request(endpoint, { headers: { Authorization: "Bearer wrong" } }))).status, 401);
    assert.equal((await pages(new Request(origin + "/", { headers }))).status, 404);
    assert.equal((await pages(new Request(endpoint, { headers, method: "POST" }))).status, 405);
    for (const query of ["region=1,2", "region=../bad-101280601", "region=wk3_PRIVATE-101280601", "region=" + region + "&url=https://untrusted.example", "region=" + region + "&region=" + region, "region=" + region + "&lang=invalid"]) {
        assert.equal((await pages(new Request(origin + "/api/alerts?" + query, { headers }))).status, 400);
    }
    assert.equal(outbound.mock.callCount(), 0);
});

test("Pages distinguishes a confirmed empty page from upstream rejection, challenge HTML and timeout", async t => {
    configure(t);
    let respond;
    const urls = [];
    t.mock.method(globalThis, "fetch", async url => {
        urls.push(String(url));
        return respond();
    });
    const request = new Request(endpoint, { headers: { Authorization: "Bearer " + secret } });
    const pageHTML = body => new Response(body, { headers: { "Content-Type": "text/html" } });
    respond = () => pageHTML("<h3>暂无预警</h3>");
    const empty = await pages(request);
    assert.equal(empty.status, 200);
    assert.match(empty.headers.get("cache-control"), /no-store/);
    assert.deepEqual((await empty.json()).alerts, []);
    for (respond of [() => new Response("PRIVATE_403", { status: 403 }), () => pageHTML("<html>PRIVATE_CHALLENGE</html>"), () => new Response("{}")]) {
        const result = await pages(request);
        assert.equal(result.status, result.headers.has("X-Weather-Source-Error") ? 424 : 502);
        assert.doesNotMatch(await result.text(), /PRIVATE_/);
    }
    respond = () => {
        throw new DOMException("PRIVATE_DIAGNOSTIC", "AbortError");
    };
    assert.equal((await pages(request)).status, 504);
    assert.deepEqual(urls, Array(5).fill(page));
});

for (const version of ["v2", "v3"]) {
    test(`${version} relayed summary and v1 details keep the Apple UUID and reject changed or unavailable events`, async t => {
        configure(t);
        const id = "00000000-0000-4000-8000-000000000001";
        const original = appleAlert(version, { page, issued: "2026-12-19T17:08+08:00", id });
        let bulletin = html;
        const calls = [];
        t.mock.method(globalThis, "fetch", async (url, options) => {
            if (new URL(url).hostname === "weatherkit.apple.com") return new Response(original, { headers: { "Content-Type": "application/vnd.apple.flatbuffer" } });
            calls.push(String(url));
            if (url === endpoint) return pages(new Request(url, options));
            if (url === page && bulletin) return new Response(bulletin, { headers: { "Content-Type": "text/html" } });
            return new Response("denied", { status: 403 });
        });
        const target = `https://proxy.example/api/${version}/weather/zh-Hans/22.543/114.123?country=CN&dataSets=weatherAlerts`;
        const summary = () => GET(new Request(target));
        const buffer = new ByteBuffer(new Uint8Array(await (await summary()).arrayBuffer()));
        const product = version === "v2" ? WeatherKit2.decode(buffer, ["weatherAlerts"]).weatherAlerts : WeatherKit3.decodeProducts(buffer, ["weatherAlerts"]).products.weatherAlerts;
        assert.equal(product.alerts[0].description, "强季风蓝色预警");
        assert.equal(product.alerts[0].id, id);
        const url = new URL(product.detailsUrl);
        assert.match(url.searchParams.get("ids"), /^wk3_/);
        const details = async () => (await GET(new Request("https://proxy.example/api/v1/weatherAlerts" + url.search))).json();
        const [detail] = await details();
        assert.equal(detail.id, id);
        assert.equal(detail.messages[0].text, "测试公告");
        assert.deepEqual(calls.splice(0), [endpoint, page, endpoint, page]);
        for (bulletin of [html.replace("17:08", "17:09"), html + html, "<h3>暂无预警</h3>", null]) {
            assert.deepEqual(new Uint8Array(await (await summary()).arrayBuffer()), original);
            assert.deepEqual(await details(), []);
            assert.deepEqual(calls.splice(0), [endpoint, page, endpoint, page]);
        }
        await GET(new Request(target + "&WeatherAlerts.Provider=WeatherKit"));
        assert.deepEqual(calls, []);
    });
}

test("Pages English requests have no private locale suffix and cannot follow a redirect", async t => {
    configure(t);
    const calls = [];
    t.mock.method(globalThis, "fetch", async (url, options) => {
        calls.push(String(url));
        if (new URL(url).origin === origin) return pages(new Request(url, options));
        return Response.redirect("https://untrusted.example/");
    });
    const response = await GET(new Request(route.replace("zh-CN", "en-US")));
    assert.deepEqual(await response.json(), []);
    assert.deepEqual(calls, [endpoint.replace("zh-CN", "en"), "https://www.qweather.com/en/severe-weather/shenzhen-101280601.html?from=AppleWeatherService"]);
});

test("Pages distinguishes Cloudflare challenges, plain 403 and other upstream errors without exposing HTML", async t => {
    const logs = configure(t);
    let upstream, result;
    t.mock.method(globalThis, "fetch", async (url, options) => {
        if (url === endpoint) {
            const response = await pages(new Request(url, options));
            result = { status: response.status, headers: response.headers, body: await response.clone().text() };
            return response;
        }
        assert.equal(url, page);
        const headers = new Headers({ "Content-Type": "text/html", "cf-ray": "PRIVATE_RAY" });
        if (upstream.challenge) headers.set("cf-mitigated", "challenge");
        return new Response("PRIVATE_CHALLENGE" + html, { status: upstream.status, headers });
    });
    for (upstream of [
        { status: 403, challenge: true, reason: "cloudflare-challenge" },
        { status: 403, challenge: false, reason: "upstream-forbidden" },
        { status: 503, challenge: false, reason: null },
        { status: 200, challenge: true, reason: null },
    ]) {
        logs.length = 0;
        result = null;
        assert.deepEqual(await (await GET(new Request(route))).json(), []);
        assert.equal(result.status, upstream.reason ? 424 : 502);
        assert.equal(result.headers.get("X-Weather-Source-Error"), upstream.reason);
        assert.doesNotMatch(result.body, /PRIVATE_/);
        const source = JSON.parse(logs.find(([tag]) => tag === "QWeather.FetchWeatherAlertPage")[1]);
        assert.equal(source.outcome, upstream.challenge ? "cloudflare-challenge" : "http-error");
        const relay = JSON.parse(logs.find(([tag]) => tag === "WeatherAlerts.pages")[1]);
        assert.equal(relay.outcome, upstream.reason ?? "invalid-response");
        assert.doesNotMatch(JSON.stringify(logs), /PRIVATE_|private-test/);
    }
});
