import assert from "node:assert/strict";
import test from "node:test";
import { decodeConfigPayload, encodeConfigPayload } from "../src/function/configPayload.mjs";
import database from "../src/function/database.mjs";
import { renderIndex } from "../src/function/indexPage.mjs";
import app from "../src/Hono.js";
import { buildNativeAlertDetailsURL } from "../src/function/nativeAlertDetails.mjs";

const CONFIG_FILES = ["weatherkit-proxy.sgmodule", "weatherkit-proxy.srmodule", "weatherkit-proxy.plugin", "weatherkit-proxy.stoverride", "weatherkit-proxy.yaml", "weatherkit-proxy.snippet"];

test("native event locators remain routable through all existing client configurations", async () => {
    const page = new URL(buildNativeAlertDetailsURL({ identifier: "test-101010100", alerts: [{ id: "00000000-0000-4000-8000-000000000001", description: "暴雨橙色预警", severity: "SEVERE", issuedTime: 1796781900 }] }));
    const apiURL = `https://weatherkit.apple.com/api/v1/weatherAlerts?${page.searchParams}`;
    for (const filename of CONFIG_FILES) {
        const content = await downloadConfig(`/conf/${filename}`);
        const line = content.split("\n").find(value => value.includes("weatherAlerts\\?") && value.includes("ids="));
        const start = line.indexOf("^https");
        const pattern = new RegExp(line.slice(start, line.indexOf("$", start) + 1));
        assert.equal(pattern.test(apiURL), true, filename);
    }
});

function encodeConfig(config) {
    return Buffer.from(JSON.stringify(config)).toString("base64url");
}

function encodeCurrentConfig(config) {
    return encodeConfigPayload(JSON.stringify(config));
}

async function downloadConfig(path) {
    const response = await app.request(`https://proxy.example${path}`, { headers: { host: "proxy.example" } });
    assert.equal(response.status, 200);
    return response.text();
}

test("配置页默认代理 airQualityScale，并启用逐日、逐小时与 QWeather 网页预警补全", () => {
    const html = renderIndex("proxy.example", "https");
    const proxyInput = html.match(/<input[^>]*id="proxyAirQualityScale"[^>]*>/)?.[0];
    assert.ok(proxyInput, "配置页应包含 airQualityScale 代理开关");
    assert.match(proxyInput, /\bchecked\b/, "airQualityScale 代理默认应勾选");
    for (const id of ["replaceDaily", "replaceHourly"]) {
        const input = html.match(new RegExp(`<input[^>]*id="${id}"[^>]*>`))?.[0];
        assert.ok(input, `配置页应包含 ${id} 开关`);
        assert.match(input, /\bchecked\b/, `${id} 默认应勾选`);
    }
    assert.match(html, /id="resetConfigBtn"/, "配置页应提供恢复默认配置按钮");
    assert.match(html, /id="domainPolicy"[^>]*value="DIRECT"/, "部署域名分流默认应为 DIRECT");
    const qweatherAlertsInput = html.match(/<input[^>]*id="qweatherWeatherAlerts"[^>]*>/)?.[0];
    assert.ok(qweatherAlertsInput, "纯和风配置应提供天气预警补全开关");
    assert.match(qweatherAlertsInput, /\bchecked\b/, "和风天气预警补全默认应开启");
    assert.match(html, /id="qweatherHost"[^>]*placeholder="[^"]*qweatherapi\.com"/, "和风 Host 应提示使用控制台专属域名");
    assert.match(html, /id="weatherAlertsProvider"/, "配置页应提供天气预警补全数据源");
    const weatherAlertsSelect = html.match(/<select[^>]*id="weatherAlertsProvider"[^>]*>.*?<\/select>/)?.[0];
    assert.ok(weatherAlertsSelect, "配置页应包含天气预警数据源选项");
    assert.match(weatherAlertsSelect, /<option value="QWeatherWeb" selected>/, "高级配置应默认使用 QWeather 网页预警补全");
    assert.match(weatherAlertsSelect, /<option value="WeatherKit">/, "高级配置应允许关闭天气预警补全");
    assert.doesNotMatch(weatherAlertsSelect, /<option value="(?:QWeather|ColorfulClouds)">/, "高级配置不应再提供 API 预警源");
    assert.match(html, /weatherAlertsEnabled: true/, "纯和风预设状态应默认启用预警补全");
    assert.match(html, /weatherAlertsProvider: "QWeatherWeb"/, "高级预设状态应默认启用 QWeather 网页预警补全");
    assert.match(html, /WeatherAlerts: \{ Provider: presetData\.Advanced\.weatherAlertsProvider \}/, "高级配置应保存天气预警数据源");
    assert.match(html, /WeatherAlerts: \{ Provider: "QWeatherWeb" \}/, "纯彩云配置也应默认使用 QWeather 网页预警补全");
    assert.match(html, /WeatherAlerts: \{ Provider: presetData\.QWeather\.weatherAlertsEnabled \? "QWeatherWeb" : "WeatherKit" \}/, "纯和风配置应由显式开关控制网页预警补全");
    assert.match(html, /normalizeWeatherAlertsProvider\(decoded\.WeatherAlerts\?\.Provider\)/, "旧 API 预警配置应无请求迁移为网页源");
    assert.equal(database.WeatherKit.Settings.Weather.ReplaceDaily, true);
    assert.equal(database.WeatherKit.Settings.Weather.ReplaceHourly, true);
    assert.equal(database.WeatherKit.Settings.WeatherAlerts.Provider, "QWeatherWeb");
});

test("新配置载荷只使用小写 Base32，并保留大小写敏感配置值", () => {
    const json = JSON.stringify({
        Proxy: { DomainPolicy: "🚀 节点选择" },
        Weather: { Provider: "QWeather" },
        API: { QWeather: { Token: "AbCdEf-123_测试" } },
    });
    const encoded = encodeConfigPayload(json);
    assert.match(encoded, /^b32_[a-z2-7]+$/);
    assert.equal(encoded, encoded.toLowerCase());
    assert.equal(decodeConfigPayload(encoded), json);
});

test("客户端配置只代理 QWeather 地区型 weatherAlerts，不接管坐标或 Apple UUID", async () => {
    for (const filename of CONFIG_FILES) {
        const content = await downloadConfig(`/conf/${filename}`);
        assert.match(content, /\/api\/v1\/airQualityScale\//, filename);
        assert.match(content, /\/api\/v1\/weatherAlerts\\?/, filename);
        assert.match(content, /ids=\[\^&#\]\*-/, `${filename} 应接管带 9 位 Location ID 的和风地区标识`);
        assert.doesNotMatch(content, /ids=-\?\[0-9\]/, `${filename} 不应再接管 API 预警使用的坐标标识`);
        assert.doesNotMatch(content, /ids=\.\{6,\}/, `${filename} 不应接管 Apple 原生预警 UUID`);
        assert.doesNotMatch(content, /__AIR_QUALITY_SCALE_PROXY_/, `${filename} 不应泄露模板标记`);
        assert.match(content, /\/api\/v2\/weather\//, `${filename} 应保留天气代理规则`);
        assert.match(content, /https:\/\/proxy\.example\/api\/v3\/weather\//, `${filename} 应代理 WK3 天气请求`);
    }
});

test("客户端 weatherAlerts 网页规则保留逐用户配置并严格区分标识", async () => {
    const encoded = encodeCurrentConfig({
        WeatherAlerts: { Provider: "QWeatherWeb" },
    });
    const validURLs = ["https://weatherkit.apple.com/api/v1/weatherAlerts?lang=zh-CN&ids=jianye-101190110", "https://weatherkit.apple.com/api/v1/weatherAlerts?timezone=Asia%2FShanghai&ids=jianye-101190110&country=CN"];
    const invalidURLs = [
        "https://weatherkit.apple.com/api/v1/weatherAlerts?ids=jianye-101190110",
        "https://weatherkit.apple.com/api/v1/weatherAlerts?lang=zh-CN&ids=jianye-10119011",
        "https://weatherkit.apple.com/api/v1/weatherAlerts?lang=zh-CN&ids=jianye-1011901100",
        "https://weatherkit.apple.com/api/v1/weatherAlerts?lang=zh-CN&ids=123456789",
        "https://weatherkit.apple.com/api/v1/weatherAlerts?lang=zh-CN&ids=35889ee6-fa82-5f9f-8e49-fad78c4f383a",
        "https://weatherkit.apple.com/api/v1/weatherAlerts?lang=zh-CN&ids=32.115,118.814",
        "https://weatherkit.apple.com/api/v1/weatherAlerts?lang=zh-CN&ids=-90,-180&country=CN",
        "https://weatherkit.apple.com/api/v1/weatherAlerts?lang=zh-CN&ids=32.115%2C118.814",
        "https://weatherkit.apple.com/api/v1/weatherAlerts?lang=zh-CN&ids=.115,118.814",
    ];

    for (const filename of CONFIG_FILES) {
        const content = await downloadConfig(`/conf/${encoded}/${filename}`);
        const patterns = content
            .split("\n")
            .filter(line => line.includes("weatherAlerts\\?") && line.includes("ids="))
            .map(line => {
                const start = line.indexOf("^https");
                const end = line.indexOf("$", start);
                assert.notEqual(start, -1, filename);
                assert.notEqual(end, -1, filename);
                return new RegExp(line.slice(start, end + 1));
            });
        assert.equal(patterns.length, 1, `${filename} 应只保留地区型网页预警规则`);
        for (const url of validURLs)
            assert.ok(
                patterns.some(pattern => pattern.test(url)),
                `${filename}: ${url}`,
            );
        for (const url of invalidURLs)
            assert.ok(
                patterns.every(pattern => !pattern.test(url)),
                `${filename}: ${url}`,
            );

        const configuredTarget = `https://proxy.example/p/${encoded}/api/v1/weatherAlerts?$1`;
        assert.equal(content.split(configuredTarget).length - 1, 1, `${filename} 网页规则应携带配置路径`);
        assert.doesNotMatch(content, /https:\/\/proxy\.example\/api\/v1\/weatherAlerts\?\$1/, `${filename} 不应丢失逐用户配置`);
    }
});

test("页面关闭选项后，同一文件名的客户端配置不代理 airQualityScale", async () => {
    const encoded = encodeConfig({ Proxy: { AirQualityScale: false } });
    for (const filename of CONFIG_FILES) {
        const content = await downloadConfig(`/conf/${encoded}/${filename}`);
        assert.doesNotMatch(content, /\/api\/v1\/airQualityScale\//, filename);
        assert.doesNotMatch(content, /__AIR_QUALITY_SCALE_PROXY_/, `${filename} 不应泄露模板标记`);
    }
});

test("客户端配置可为部署域名渲染自定义分流策略", async () => {
    const encoded = encodeCurrentConfig({
        Proxy: {
            AirQualityScale: true,
            DomainPolicy: "🚀 节点选择",
        },
    });
    const expectations = {
        "weatherkit-proxy.sgmodule": /DOMAIN-SUFFIX,proxy\.example,🚀 节点选择/,
        "weatherkit-proxy.srmodule": /DOMAIN-SUFFIX,proxy\.example,🚀 节点选择/,
        "weatherkit-proxy.plugin": /DOMAIN-SUFFIX,proxy\.example,🚀 节点选择/,
        "weatherkit-proxy.stoverride": /DOMAIN-SUFFIX,proxy\.example,🚀 节点选择/,
        "weatherkit-proxy.yaml": /match: proxy\.example\s+policy: "🚀 节点选择"/,
        "weatherkit-proxy.snippet": /host-suffix, proxy\.example, 🚀 节点选择/,
    };

    for (const [filename, expectation] of Object.entries(expectations)) {
        const content = await downloadConfig(`/conf/${encoded}/${filename}`);
        assert.match(content, expectation, filename);
        assert.doesNotMatch(content, /__DOMAIN_POLICY__/, `${filename} 不应泄露策略占位符`);
    }
});

test("无效分流策略安全回退为 DIRECT", async () => {
    const encoded = encodeCurrentConfig({ Proxy: { DomainPolicy: "PROXY,\nFINAL" } });
    const surge = await downloadConfig(`/conf/${encoded}/weatherkit-proxy.sgmodule`);
    const quantumultx = await downloadConfig(`/conf/${encoded}/weatherkit-proxy.snippet`);
    assert.match(surge, /DOMAIN-SUFFIX,proxy\.example,DIRECT/);
    assert.match(quantumultx, /host-suffix, proxy\.example, direct/);
});

test("Loon 模板使用当前插件规则语法", async () => {
    const content = await downloadConfig("/conf/weatherkit-proxy.plugin");
    assert.match(content, /\[Rewrite\]/);
    assert.match(content, /DEST-PORT,443/);
    assert.doesNotMatch(content, /\[URL Rewrite\]/);
    assert.doesNotMatch(content, /DST-PORT/);
    assert.doesNotMatch(content, /REJECT-NO-DROP/);
});
