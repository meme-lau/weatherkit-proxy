import assert from "node:assert/strict";
import test from "node:test";
import { ByteBuffer } from "flatbuffers";
import QWeather from "../src/class/QWeather.mjs";
import WeatherKit2 from "../src/class/WeatherKit2.mjs";
import WeatherKit3 from "../src/class/WeatherKit3.mjs";
import { GET } from "../src/Vercel.js";
import { appleAlert } from "./fixtures/appleAlert.mjs";

const region = "shenzhen-101280601";
const page = QWeather.BuildWeatherAlertPageURL(region).href;
const query = "/api/v1/weatherAlerts?lang=zh-CN&ids=shenzhen-101280601&country=CN";
const endpoint = "https://weatherkit.pages.dev" + query;
const proxy = "https://proxy.example";
const html = (issued = "2026-12-19T17:08+08:00") =>
    new Response(
        `<h1 class="c-submenu__location">深圳市</h1>
<div class="c-city-warning-events warning--blue"><h3>深圳市气象台发布强季风蓝色预警</h3>
<p>发布日期：${issued}</p><p class="warning-events__txt">和风公告</p></div>`,
        { headers: { "Content-Type": "text/html" } },
    );
const bulletin = {
    areaId: "101280601",
    areaName: "深圳市",
    attributionURL: page.split("?")[0],
    description: "强季风蓝色预警",
    issuedTime: "2026-12-19T09:08:00.000Z",
    severity: "minor",
    source: "深圳市气象台",
    messages: [
        { language: "zh-CN", text: "测试公告" },
        { language: "zh-CN", text: "测试指南" },
    ],
    id: "PRIVATE_PROVIDER_ID",
    detailsUrl: "https://PRIVATE_DETAIL.invalid/",
    token: "PRIVATE_TOKEN",
    urgency: "unknown",
};

function setup(t) {
    const keys = ["QWEATHER_IRINGO_FALLBACK", "QWEATHER_PAGES_URL", "QWEATHER_PAGES_SECRET"];
    for (const key of keys) {
        const original = process.env[key];
        t.after(() => {
            if (original === undefined) delete process.env[key];
            else process.env[key] = original;
        });
    }
    delete process.env.QWEATHER_PAGES_URL;
    process.env.QWEATHER_IRINGO_FALLBACK = "1";
    process.env.QWEATHER_PAGES_SECRET = "PRIVATE_SERVICE_CREDENTIAL_NOT_FOR_PUBLIC";
    const logs = [];
    for (const method of ["log", "info", "warn", "error"]) t.mock.method(console, method, (...args) => logs.push(args));
    const state = { logs, calls: [], primary: () => new Response("denied", { status: 403 }), fallback: () => Response.json([bulletin]) };
    t.mock.method(globalThis, "fetch", async (url, options) => {
        const req = new Request(url, options);
        if (req.url.startsWith("https://weatherkit.apple.com/") && state.apple) return new Response(state.apple, { headers: { "Content-Type": "application/vnd.apple.flatbuffer" } });
        state.calls.push(req);
        return req.url.startsWith("https://www.qweather.com/") ? state.primary(req) : state.fallback(req);
    });
    return state;
}

const details = async (path = query) => {
    const headers = { Authorization: "Bearer PRIVATE_APPLE", Cookie: "PRIVATE_COOKIE", "User-Agent": "PRIVATE_DEVICE", "Accept-Language": "PRIVATE_LOCALE" };
    return (await GET(new Request(proxy + path, { headers }))).json();
};

test("direct 403 uses the public city endpoint once and forwards no caller headers or provider IDs", async t => {
    const state = setup(t);
    state.primary = () => new Response("denied", { status: 403, headers: { "cf-mitigated": "challenge" } });
    const rows = await details(query + "&extra=PRIVATE_CONFIG");
    assert.deepEqual(
        state.calls.map(r => r.url),
        [page, endpoint],
    );
    const [direct, fallback] = state.calls;
    assert.equal(direct.headers.get("referer"), "https://www.qweather.com/");
    assert.equal(fallback.redirect, "error");
    assert.equal(fallback.method, "GET");
    assert.deepEqual([...fallback.headers], [["accept", "application/json"]]);
    assert.equal(rows.length, 1);
    assert.equal(rows[0].description, bulletin.description);
    assert.deepEqual(rows[0].messages, bulletin.messages);
    assert.equal(rows[0].attributionURL, bulletin.attributionURL);
    assert.doesNotMatch(JSON.stringify(rows), /PRIVATE_/);
    assert.doesNotMatch(JSON.stringify(state.logs), /PRIVATE_|shenzhen|101280601/);
    assert.ok(state.logs.some(([tag, data]) => tag === "WeatherAlerts.iRingo" && JSON.parse(data).count === 1));
});

for (const winner of ["QWeather", "iRingo"]) {
    test(`${winner} can finish while the other request is pending and cancels it`, async t => {
        const state = setup(t);
        const direct = Promise.withResolvers();
        const publicFeed = Promise.withResolvers();
        state.primary = () => direct.promise;
        state.fallback = () => publicFeed.promise;
        const pending = details();
        await new Promise(setImmediate);
        assert.deepEqual(
            state.calls.map(r => r.url),
            [page, endpoint],
        );
        const [fast, slow] = winner === "QWeather" ? state.calls : [...state.calls].reverse();
        const loser = winner === "QWeather" ? publicFeed : direct;
        slow.signal.addEventListener("abort", () => loser.reject(slow.signal.reason), { once: true });
        if (winner === "QWeather") direct.resolve(html());
        else publicFeed.resolve(Response.json([bulletin]));
        await new Promise(setImmediate);
        assert.equal(slow.signal.aborted, true);
        assert.equal(fast.signal.aborted, false);
        const [row] = await pending;
        assert.equal(row.messages[0].text, winner === "QWeather" ? "和风公告" : "测试公告");
        assert.doesNotMatch(JSON.stringify(state.logs), /timeout|unavailable/);
        assert.ok(state.logs.some(([tag, data]) => tag === "WeatherAlerts.race" && JSON.parse(data).winner === winner));
    });
}

test("the shared four-second deadline cancels both stalled sources and returns an empty result", async t => {
    const state = setup(t);
    t.mock.timers.enable({ apis: ["setTimeout"] });
    const stalled = req => new Promise((_, reject) => req.signal.addEventListener("abort", () => reject(req.signal.reason), { once: true }));
    state.primary = stalled;
    state.fallback = stalled;
    const pending = details();
    await new Promise(setImmediate);
    t.mock.timers.tick(3999);
    assert.equal(state.calls.length, 2);
    assert.ok(state.calls.every(req => !req.signal.aborted));
    t.mock.timers.tick(1);
    assert.deepEqual(await pending, []);
    assert.ok(state.calls.every(req => req.signal.aborted));
});

test("fast empty pages, HTTP failures and timeouts cannot mask a valid iRingo result", async t => {
    const state = setup(t);
    state.fallback = async () => {
        await new Promise(setImmediate);
        return Response.json([bulletin]);
    };
    for (const status of [200, 401, 429, 503, "timeout"]) {
        state.primary = () => {
            if (status === "timeout") throw new DOMException("PRIVATE", "AbortError");
            return new Response("<h3>暂无预警</h3>", { status, headers: { "Content-Type": "text/html" } });
        };
        const [row] = await details();
        assert.equal(row?.description, bulletin.description);
        assert.deepEqual(
            state.calls.splice(0).map(r => r.url),
            [page, endpoint],
        );
    }
});

test("empty or invalid iRingo data cannot mask a slower QWeather page", async t => {
    const state = setup(t);
    state.primary = async () => {
        await new Promise(setImmediate);
        return html();
    };
    for (const rows of [[], [{ ...bulletin, areaId: "101000000" }]]) {
        state.fallback = () => Response.json(rows);
        const [row] = await details();
        assert.equal(row.messages[0].text, "和风公告");
        assert.deepEqual(
            state.calls.splice(0).map(r => r.url),
            [page, endpoint],
        );
    }
});

test("disabled public access and private relay never call iRingo", async t => {
    const state = setup(t);
    delete process.env.QWEATHER_IRINGO_FALLBACK;
    await details(query + "&QWEATHER_IRINGO_FALLBACK=1");
    assert.deepEqual(
        state.calls.splice(0).map(r => r.url),
        [page],
    );
    process.env.QWEATHER_IRINGO_FALLBACK = "1";
    process.env.QWEATHER_PAGES_URL = "https://relay.example";
    state.fallback = () => new Response("denied", { status: 424, headers: { "X-Weather-Source-Error": "cloudflare-challenge" } });
    await details();
    assert.deepEqual(
        state.calls.splice(0).map(r => r.url),
        ["https://relay.example/api/alerts?region=shenzhen-101280601&lang=zh-CN"],
    );
    await details(query + "&WeatherAlerts.Provider=WeatherKit");
    await details("/api/v1/weatherAlerts?ids=22.5,114.1");
    assert.equal(state.calls.length, 0);
});

test("public feed normalizes language and rejects reserved event locators", async t => {
    const state = setup(t);
    state.fallback = () => Response.json([]);
    await details(query.replace("zh-CN", "en-US-x-PRIVATE"));
    assert.equal(state.calls[1].url, endpoint.replace("zh-CN", "en"));
    state.calls.length = 0;
    await QWeather.FetchWeatherAlertPage("wk3_PRIVATE-101280601");
    assert.equal(
        state.calls.some(r => r.url.startsWith("https://weatherkit.pages.dev/")),
        false,
    );
});

test("untrusted responses and timeouts cannot become local alerts or initiate retries", async t => {
    const state = setup(t);
    for (const fallback of [
        () => new Response("not JSON", { status: 403 }),
        () => Response.redirect("https://PRIVATE_REDIRECT.invalid"),
        () => new Response("<h3>404</h3>"),
        () => Response.json({ alerts: [bulletin] }),
        () => Response.json([{ ...bulletin, areaId: "101000000" }]),
        () => Response.json([{ ...bulletin, attributionURL: "https://invalid.example/" }]),
        () => Response.json([{ ...bulletin, messages: [] }]),
        () => Response.json([{ ...bulletin, issuedTime: "bad" }]),
        () => Response.json([{ ...bulletin, severity: "bad" }]),
        () => Response.json([{ ...bulletin, extra: "x".repeat(600000) }]),
        () => {
            throw new DOMException("PRIVATE_DETAIL", "TimeoutError");
        },
    ]) {
        state.fallback = fallback;
        assert.deepEqual(await details(), []);
        assert.deepEqual(
            state.calls.splice(0).map(r => r.url),
            [page, endpoint],
        );
    }
    assert.doesNotMatch(JSON.stringify(state.logs), /PRIVATE_/);
});

for (const version of ["v2", "v3"]) {
    test(`${version} race keeps the Apple UUID, rechecks details and preserves ambiguous or unavailable summaries`, async t => {
        const state = setup(t);
        const id = "00000000-0000-4000-8000-000000000123";
        state.apple = appleAlert(version, { page, issued: bulletin.issuedTime, id });
        const summary = async () => new Uint8Array(await (await GET(new Request(proxy + "/api/" + version + "/weather/zh-Hans/22.5/114.1?country=CN&dataSets=weatherAlerts"))).arrayBuffer());
        const bytes = new ByteBuffer(await summary());
        const product = version === "v2" ? WeatherKit2.decode(bytes, ["weatherAlerts"]).weatherAlerts : WeatherKit3.decodeProducts(bytes, ["weatherAlerts"]).products.weatherAlerts;
        assert.equal(product.alerts[0].id, id);
        assert.equal(product.alerts[0].description, bulletin.description);
        const link = new URL(product.detailsUrl);
        assert.match(link.searchParams.get("ids"), /^wk3_/);
        const read = () => details("/api/v1/weatherAlerts" + link.search);
        const [detail] = await read();
        assert.equal(detail.id, id);
        assert.deepEqual(detail.messages, bulletin.messages);
        assert.deepEqual(
            state.calls.splice(0).map(r => r.url),
            [page, endpoint, page, endpoint],
        );
        for (const rows of [[], [bulletin, bulletin], [{ ...bulletin, issuedTime: "2026-12-19T09:09:00.000Z" }], [{ ...bulletin, severity: "extreme" }]]) {
            state.fallback = () => Response.json(rows);
            assert.deepEqual(await summary(), state.apple);
            assert.deepEqual(await read(), []);
        }

        // A fast, valid page for the same city may describe a different event.
        state.primary = () => html("2026-12-19T17:09+08:00");
        state.fallback = async () => {
            await new Promise(setImmediate);
            return Response.json([bulletin]);
        };
        assert.notDeepEqual(await summary(), state.apple);
        assert.equal((await read())[0]?.id, id);

        state.primary = async () => {
            await new Promise(setImmediate);
            return html();
        };
        state.fallback = () => Response.json([bulletin, bulletin]);
        assert.notDeepEqual(await summary(), state.apple);
        assert.equal((await read())[0]?.messages[0].text, "和风公告");
    });
}

test("relay all-clear flags cannot override an explicitly active bulletin", async t => {
    const state = setup(t);
    state.fallback = () => Response.json([{ ...bulletin, urgency: "past", responses: ["allClear"], messages: [{ text: "目前尚未解除强季风蓝色预警信号。" }] }]);
    const [detail] = await details();
    assert.notEqual(detail.urgency, "past");
    assert.ok(!detail.responses.includes("allClear"));
});

for (const version of ["v2", "v3"]) {
    test(`${version} prefer complete coverage over a faster partial result, retaining partial matches at the deadline`, async t => {
        const state = setup(t);
        t.mock.timers.enable({ apis: ["setTimeout"] });
        const issuedTime = Date.parse(bulletin.issuedTime) / 1000;
        const alerts = [
            { id: "00000000-0000-4000-8000-000000000001", description: "恶劣天气", severity: "MINOR", issuedTime, responses: [] },
            { id: "00000000-0000-4000-8000-000000000002", description: "寒冷", severity: "MODERATE", issuedTime, responses: [] },
        ];
        state.apple = appleAlert(version, { page, issued: bulletin.issuedTime, alerts });
        const cold = { ...bulletin, description: "寒冷黄色预警", severity: "moderate" };
        const windPage = await html().text();
        const coldPage = windPage.replace("warning--blue", "warning--yellow").replace("强季风蓝色", "寒冷黄色");
        const webPage = text => new Response(text, { headers: { "Content-Type": "text/html" } });
        const summary = async () => {
            const result = await GET(new Request(`${proxy}/api/${version}/weather/zh-Hans/22.5/114.1?country=CN&dataSets=weatherAlerts`));
            const bytes = new ByteBuffer(new Uint8Array(await result.arrayBuffer()));
            return version === "v2" ? WeatherKit2.decode(bytes, ["weatherAlerts"]).weatherAlerts : WeatherKit3.decodeProducts(bytes, ["weatherAlerts"]).products.weatherAlerts;
        };
        for (const fastPage of [false, true]) {
            const slow = Promise.withResolvers();
            state.primary = () => (fastPage ? webPage(coldPage) : slow.promise);
            state.fallback = () => (fastPage ? slow.promise : Response.json([cold]));
            const pending = summary();
            await new Promise(setImmediate);
            slow.resolve(fastPage ? Response.json([cold, bulletin]) : webPage(windPage + coldPage));
            const product = await pending;
            assert.deepEqual(
                product.alerts.map(a => a.description),
                ["强季风蓝色预警", "寒冷黄色预警"],
            );
            assert.match(product.detailsUrl, /ids=wk3_/);
        }
        state.primary = req => new Promise((_, reject) => req.signal.addEventListener("abort", () => reject(req.signal.reason), { once: true }));
        state.fallback = () => Response.json([cold]);
        const pending = summary();
        await new Promise(setImmediate);
        t.mock.timers.tick(4000);
        const product = await pending;
        assert.deepEqual(
            product.alerts.map(a => a.description),
            ["恶劣天气", "寒冷黄色预警"],
        );
        assert.equal(product.detailsUrl, page);
        assert.equal(state.calls.at(-2).signal.aborted, true);
    });
}
