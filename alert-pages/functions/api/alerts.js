import { bearerAuth } from "hono/bearer-auth";
import { handle } from "hono/cloudflare-pages";
import { Hono } from "hono/tiny";
import HonoWorkerAdapter from "../../../src/class/HonoWorkerAdapter.mjs";
import QWeather from "../../../src/class/QWeather.mjs";
import { ALERTS_PATH, validRelaySecret } from "../../../src/function/pagesAlerts.mjs";

const app = new Hono();

app.all(ALERTS_PATH, async (c, next) => {
    c.header("Cache-Control", "private, no-store");
    if (c.req.method !== "GET") return c.text("Method Not Allowed", 405, { Allow: "GET" });
    const token = c.env.QWEATHER_PAGES_SECRET?.trim();
    if (!validRelaySecret(token)) return c.text("Service Unavailable", 503);
    return bearerAuth({ token })(c, next);
});

app.get(ALERTS_PATH, async c => {
    const request = await HonoWorkerAdapter.buildRequest(c.req);
    const params = new URL(request.url).searchParams;
    const region = params.get("region");
    const lang = params.get("lang");
    if (params.size !== 2 || !["zh-CN", "en"].includes(lang) || !region || region.length > 128 || region.startsWith("wk3_") || !QWeather.IsWeatherAlertPageIdentifier(region)) return c.text("Invalid query", 400);
    try {
        const headers = { "User-Agent": "WeatherKit-Proxy/1.0 (+https://github.com/meme-lau/weatherkit-proxy)" };
        const result = await QWeather.ReadWeatherAlertPage(region, lang, headers, 4);
        // A proxied custom domain may replace 502 bodies and headers with a generic CDN error.
        if (result?.error) return c.text("Weather source unavailable", 424, { "X-Weather-Source-Error": result.error });
        if (!result?.alerts) return c.text("Weather source unavailable", 502);
        return HonoWorkerAdapter.writeResponse(c, {
            headers: { "Content-Type": "application/json; charset=utf-8" },
            body: JSON.stringify({ region, ...result }),
        });
    } catch (error) {
        return c.text("Weather source unavailable", error?.name === "AbortError" ? 504 : 502);
    }
});

export const onRequest = handle(app);
