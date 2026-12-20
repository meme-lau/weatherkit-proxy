import * as flatbuffers from "flatbuffers";
import AirQuality from "../class/AirQuality.mjs";
import AirQualityScale from "../class/AirQualityScale.mjs";
import ColorfulClouds from "../class/ColorfulClouds.mjs";
import QWeather from "../class/QWeather.mjs";
import Weather from "../class/Weather.mjs";
import WeatherAlerts from "../class/WeatherAlerts.mjs";
import WeatherKit2 from "../class/WeatherKit2.mjs";
import WeatherKit3 from "../class/WeatherKit3.mjs";
import buildSettings from "../function/buildSettings.mjs";
import database from "../function/database.mjs";
import matchWeatherAlerts from "../function/matchWeatherAlerts.mjs";
import mergeWeatherKitAvailability from "../function/mergeWeatherKitAvailability.mjs";
import { buildNativeAlertDetailsURL, caiyunCityAlerts } from "../function/nativeAlertDetails.mjs";
import parseWeatherKitURL from "../function/parseWeatherKitURL.mjs";
import createWeatherAlertsTrace from "../function/weatherAlertsTrace.mjs";
import { Console, fetch } from "../utils/index.mjs";
/***************** Processing *****************/
export async function Response($request, $response, context = {}) {
    // 解构预取数据（从 Hono.js 并发预取传入）
    const { preFetched = {}, enviroments: preEnviroments, parameters: preParameters, Settings: preSettings, Configs: preConfigs } = context;
    // 解构URL
    const url = new URL($request.url);
    Console.debug("url:", url.toJSON());
    // 获取连接参数
    const PATHs = url.pathname.split("/").filter(Boolean);
    Console.debug("PATHs:", PATHs);
    // 解析格式
    const FORMAT = ($response.headers?.["Content-Type"] ?? $response.headers?.["content-type"])?.split(";")?.[0];
    Console.debug("FORMAT:", FORMAT);
    // 打印上游 WeatherKit 原始响应日志
    Console.debug("[Apple Response]", url.pathname, `status: ${$response.status}`, `content-type: ${FORMAT}`);
    if (url.pathname.startsWith("/api/v1/airQualityScale/")) {
        try {
            const preview = typeof $response.body === "string" ? $response.body : $response.bodyBytes ? new TextDecoder().decode(new Uint8Array($response.bodyBytes)) : "(binary)";
            Console.log(`[Apple Response Body] ${url.pathname}`, preview.length > 2000 ? `${preview.slice(0, 2000)}...` : preview);
        } catch (e) {
            Console.log(`[Apple Response Body] ${url.pathname}`, "(无法解析)", e.message);
        }
    }
    /**
     * 设置
     * @type {{Settings: import('../types').Settings}}
     */
    const { Settings, Configs } = preSettings ? { Settings: preSettings, Configs: preConfigs } : buildSettings(database);
    const traceWeatherAlerts = createWeatherAlertsTrace($request, $response);

    if (url.hostname === "weatherkit.apple.com" && url.pathname.startsWith("/api/v3/weather/")) {
        const result = await processWeatherKit3(url, $request, $response, FORMAT, { Settings, preFetched, preEnviroments, preParameters });
        traceWeatherAlerts?.(result);
        return result;
    }

    // 创建空数据
    let body = {};
    // airQualityScale 请求：Apple 200 直接透传；404 时先用 2604 版本号向 Apple 重试一次
    // （Apple 会轮换标尺版本号，客户端持有的旧版本号会 404，2604 是当前在用的版本号），
    // 命中则透传 Apple 的最新标尺；仍失败再回退本地构建。
    if (url.pathname.startsWith("/api/v1/airQualityScale/")) {
        if ($response.status === 200) {
            Console.log(`[proxy] airQualityScale Apple 返回 200，透传: ${url.pathname}`);
            return $response;
        }
        const pathParts = url.pathname.split("/").filter(Boolean);
        const language = pathParts[3] ?? "en";
        const scaleName = pathParts[4] ?? "";

        // Apple 返回 404 且当前数字版本号非 2604：用 2604 重试一次。
        // EU.EAQI 这类无版本 alias 本身含点号，不能把 EAQI 误当成版本号替换。
        const APPLE_SCALE_FALLBACK_VERSION = "2604";
        const versionedScale = scaleName.match(/^(.*)\.(\d+)$/);
        if ($response.status === 404 && versionedScale && versionedScale[2] !== APPLE_SCALE_FALLBACK_VERSION) {
            const retryScaleName = `${versionedScale[1]}.${APPLE_SCALE_FALLBACK_VERSION}`;
            const retryUrl = new URL($request.url);
            const segments = retryUrl.pathname.split("/");
            segments[segments.length - 1] = retryScaleName;
            retryUrl.pathname = segments.join("/");
            Console.log(`[proxy] airQualityScale Apple 返回 404，用 ${APPLE_SCALE_FALLBACK_VERSION} 重试: ${retryUrl.pathname}`);
            try {
                const retryResponse = await fetch({ ...$request, url: retryUrl.toString() });
                if (retryResponse.status === 200) {
                    Console.log(`[proxy] airQualityScale ${APPLE_SCALE_FALLBACK_VERSION} 重试命中，透传: ${retryUrl.pathname}`);
                    return retryResponse;
                }
                Console.log(`[proxy] airQualityScale ${APPLE_SCALE_FALLBACK_VERSION} 重试仍返回 ${retryResponse.status}，回退本地构建: ${scaleName}`);
            } catch (e) {
                Console.warn(`[proxy] airQualityScale ${APPLE_SCALE_FALLBACK_VERSION} 重试异常，回退本地构建: ${scaleName}`, e?.message);
            }
        }

        // 本地构建兜底
        const localScale = AirQualityScale.buildScale(language, scaleName);
        if (localScale) {
            Console.log(`[proxy] airQualityScale Apple 返回 ${$response.status}，本地构建: ${scaleName}`);
            $response.status = 200;
            $response.headers = { ...$response.headers, ...localScale.headers };
            $response.body = localScale.body;
            return $response;
        }
    }
    // 格式判断
    switch (FORMAT) {
        case undefined: // 视为无body
            break;
        case "application/x-www-form-urlencoded":
        case "text/plain":
        default:
            break;
        case "application/x-mpegURL":
        case "application/x-mpegurl":
        case "application/vnd.apple.mpegurl":
        case "audio/mpegurl":
            break;
        case "text/xml":
        case "text/html":
        case "text/plist":
        case "application/xml":
        case "application/plist":
        case "application/x-plist":
            break;
        case "text/vtt":
        case "application/vtt":
            break;
        case "text/json":
        case "application/json":
            body = JSON.parse($response.body);
            Console.debug(`[Apple Response] ${url.pathname}`, body);
            switch (url.hostname) {
                case "weatherkit.apple.com":
                    // 路径判断
                    if (url.pathname.startsWith("/api/v1/availability/")) {
                        body = mergeWeatherKitAvailability(body, Configs?.Availability?.v2);
                    }
                    break;
            }
            $response.body = JSON.stringify(body);
            break;
        case "application/vnd.apple.flatbuffer":
        case "application/protobuf":
        case "application/x-protobuf":
        case "application/vnd.google.protobuf":
        case "application/grpc":
        case "application/grpc+proto":
        case "application/octet-stream": {
            let rawBody = $response.bodyBytes ? new Uint8Array($response.bodyBytes) : ($response.body ?? new Uint8Array());
            switch (FORMAT) {
                case "application/vnd.apple.flatbuffer": {
                    const parameters = preParameters || parseWeatherKitURL(url);
                    const configuredDataSets = Array.isArray(Settings?.DataSets) ? Settings.DataSets : database.WeatherKit.Settings.DataSets;
                    const dataSetMap = Configs?.DataSets ?? database.WeatherKit.Configs.DataSets;
                    // 只解析并处理客户端本次请求、且用户配置允许代理修改的数据集。
                    // Apple 原始 dataSets 仍由转发层完整保留，未进入交集的 root slot 原字节透传。
                    const requestedDataSets = Array.isArray(parameters?.dataSets) ? parameters.dataSets : [];
                    const dataSets = requestedDataSets.filter(dataSet => configuredDataSets.includes(dataSet));
                    const rootNames = dataSets.map(dataSet => dataSetMap[dataSet] ?? dataSet);
                    const shouldReplace = Settings?.Weather?.Replace?.includes(parameters.country);
                    const shouldProcessWeatherAlerts = dataSets.includes("weatherAlerts") && WeatherAlerts.CanUseProvider(Settings);
                    if (!shouldReplace && !shouldProcessWeatherAlerts) {
                        Console.log(`[proxy] 国家 ${parameters.country} 无需替换，直接跳过 FlatBuffer 编解码。`);
                        break;
                    }

                    // 解析FlatBuffer
                    const ByteBuffer = new flatbuffers.ByteBuffer(rawBody);
                    const Builder = new flatbuffers.Builder();
                    // 主机判断
                    switch (url.hostname) {
                        case "weatherkit.apple.com":
                            // 路径判断
                            if (url.pathname.startsWith("/api/v2/weather/")) {
                                body = WeatherKit2.decode(ByteBuffer, rootNames);
                                // // 打印上游 WeatherKit 原始 airQuality 数据
                                // if (body?.airQuality) {
                                //     Console.log(`[WeatherKit 上游 airQuality]`, JSON.stringify(body.airQuality, null, 2));
                                // }
                                // 优先使用 Hono.js 预构建的环境实例，避免重复创建
                                const enviroments = preEnviroments || {
                                    colorfulClouds: new ColorfulClouds(parameters, Settings?.API?.ColorfulClouds?.Token || "Y2FpeXVuX25vdGlmeQ=="),
                                    qWeather: new QWeather(parameters, Settings?.API?.QWeather?.Token, Settings?.API?.QWeather?.Host),
                                    country: parameters.country,
                                };

                                // 记录被实际替换/改动的 root 产品：仅在确有改动时才重编码对应槽位，
                                // 未触及的 root 产品（含 iOS 27 新增 schema）作为不透明表原样透传，避免丢失。
                                const replacementDataSets = new Set();
                                const originalForecastNextHour = body.forecastNextHour;
                                const processableDataSets = shouldReplace ? dataSets : dataSets.filter(dataSet => dataSet === "weatherAlerts");

                                await Promise.all(
                                    processableDataSets.map(async dataSet => {
                                        switch (dataSet) {
                                            case "airQuality": {
                                                const originalAirQuality = body.airQuality;
                                                body.airQuality = await InjectAirQuality(body.airQuality, Settings, enviroments, preFetched);
                                                if (body.airQuality !== originalAirQuality) replacementDataSets.add(dataSet);
                                                break;
                                            }
                                            case "currentWeather": {
                                                const originalCurrentWeather = body.currentWeather;
                                                body.currentWeather = await InjectCurrentWeather(body.currentWeather, Settings, enviroments, preFetched.currentWeather);
                                                if (body.currentWeather !== originalCurrentWeather) replacementDataSets.add(dataSet);
                                                break;
                                            }
                                            case "forecastDaily": {
                                                const originalMetadata = body.forecastDaily?.metadata;
                                                body.forecastDaily = await InjectForecastDaily(body.forecastDaily, Settings, enviroments, preFetched.forecastDaily);
                                                if (body.forecastDaily?.metadata !== originalMetadata) replacementDataSets.add(dataSet);
                                                break;
                                            }
                                            case "forecastHourly": {
                                                const originalMetadata = body.forecastHourly?.metadata;
                                                body.forecastHourly = await InjectForecastHourly(body.forecastHourly, Settings, enviroments, preFetched.forecastHourly);
                                                if (body.forecastHourly?.metadata !== originalMetadata) replacementDataSets.add(dataSet);
                                                break;
                                            }
                                            case "forecastNextHour": {
                                                body.forecastNextHour = await InjectForecastNextHour(body.forecastNextHour, Settings, enviroments, preFetched.forecastNextHour);
                                                if (body.forecastNextHour !== originalForecastNextHour) replacementDataSets.add(dataSet);
                                                break;
                                            }
                                            case "weatherAlerts": {
                                                const originalWeatherAlerts = body.weatherAlerts;
                                                body.weatherAlerts = await InjectWeatherAlerts(body.weatherAlerts, Settings, enviroments, parameters, $request.headers);
                                                if (body.weatherAlerts !== originalWeatherAlerts) replacementDataSets.add(dataSet);
                                                break;
                                            }
                                            default:
                                                break;
                                        }
                                    }),
                                );

                                // WeatherKit 在凌晨偶尔会返回“当日累计量为 0，但同日小时预报已有明显降水”。
                                // 所有预报注入完成后再跨产品校验，这样无论小时数据来自 Apple 还是第三方，
                                // 都能使用客户端实际会看到的最终数据修复每日累计量。
                                const repairedDailyTotals = Weather.repairDailyPrecipitationTotals(body?.forecastDaily?.days, body?.forecastHourly?.hours);
                                if (repairedDailyTotals > 0) {
                                    replacementDataSets.add("forecastDaily");
                                    Console.info("RepairDailyPrecipitationTotals", `已修复 ${repairedDailyTotals} 天的降水累计量`);
                                }

                                // 去掉所有 providerLogo（本仓库既定行为）；被剥离 logo 的可注入区段需要重编码以反映改动。
                                const allSections = ["currentWeather", "forecastDaily", "forecastHourly", "forecastNextHour", "airQuality", "weatherAlerts"];
                                allSections.forEach(s => {
                                    // 预警第三方补全失败或关闭时必须保留整个 Apple 区段的原始字节。
                                    if (s === "weatherAlerts" && !replacementDataSets.has(s)) return;
                                    if (body?.[s]?.metadata?.providerLogo) {
                                        body[s].metadata.providerLogo = undefined;
                                        replacementDataSets.add(s);
                                    }
                                });

                                // 仅在确有替换/剥离时重编码，未触及的产品直接透传上游原始字节。
                                if (replacementDataSets.size) {
                                    const WeatherData = WeatherKit2.encodeRootOverlay(Builder, ByteBuffer, replacementDataSets, body);
                                    Builder.finish(WeatherData);
                                    rawBody = Builder.asUint8Array(); // Of type `Uint8Array`.
                                }
                                break;
                            }
                            break;
                    }
                    break;
                }
                case "application/protobuf":
                case "application/x-protobuf":
                case "application/vnd.google.protobuf":
                    break;
                case "application/grpc":
                case "application/grpc+proto":
                    break;
                case "application/octet-stream":
                    break;
            }
            // 写入二进制数据
            $response.body = rawBody;
            break;
        }
    }
    traceWeatherAlerts?.($response);
    return $response;
}

async function processWeatherKit3(url, request, response, format, { Settings, preFetched, preEnviroments, preParameters }) {
    if ((response.status ?? response.statusCode) !== 200 || request.method === "HEAD") return response;
    const binary = format === "application/vnd.apple.flatbuffer";
    if (!binary && format !== "application/json" && format !== "text/json") return response;

    const parameters = preParameters ?? parseWeatherKitURL(url);
    const configured = Settings.DataSets ?? database.WeatherKit.Settings.DataSets;
    const shouldReplace = Settings.Weather?.Replace?.includes(parameters.country);
    const names = [...new Set(parameters.dataSets)].filter(name => {
        if (!WeatherKit3.supports(name) || !configured.includes(name)) return false;
        return name === "weatherAlerts" ? WeatherAlerts.CanUseProvider(Settings) : shouldReplace;
    });
    if (!names.length) return response;

    try {
        let source;
        let products;
        let failed = new Set();
        if (binary) {
            const bytes = response.bodyBytes ?? response.body;
            if (!(bytes instanceof ArrayBuffer || bytes instanceof Uint8Array)) return response;
            source = new flatbuffers.ByteBuffer(new Uint8Array(bytes));
            ({ products, failed } = WeatherKit3.decodeProducts(source, names));
        } else {
            const jsonLimit = 4 * 1024 * 1024;
            const raw = response.bodyBytes ?? response.body;
            if ((raw?.byteLength ?? raw?.length ?? 0) > jsonLimit) return response;
            const text = typeof raw === "string" ? raw : new TextDecoder("utf-8", { fatal: true }).decode(raw);
            products = JSON.parse(text);
            if (!products || typeof products !== "object" || Array.isArray(products)) return response;
        }

        const enviroments = {
            ...(preEnviroments ?? {
                colorfulClouds: new ColorfulClouds(parameters, Settings.API?.ColorfulClouds?.Token || "Y2FpeXVuX25vdGlmeQ=="),
                qWeather: new QWeather(parameters, Settings.API?.QWeather?.Token, Settings.API?.QWeather?.Host),
                country: parameters.country,
            }),
            weatherKit3: true,
        };
        const injectors = {
            airQuality: product => InjectAirQuality(product, Settings, enviroments, preFetched),
            currentWeather: product => InjectCurrentWeather(product, Settings, enviroments, preFetched.currentWeather),
            forecastDaily: product => InjectForecastDaily(product, Settings, enviroments, preFetched.forecastDaily),
            forecastHourly: product => InjectForecastHourly(product, Settings, enviroments, preFetched.forecastHourly),
            forecastNextHour: product => InjectForecastNextHour(product, Settings, enviroments, preFetched.forecastNextHour),
            weatherAlerts: product => InjectWeatherAlerts(product, Settings, enviroments, parameters, request.headers),
        };
        const changes = new Map();
        await Promise.all(
            names
                .filter(name => !failed.has(name))
                .map(async name => {
                    try {
                        const original = products[name];
                        const result = await injectors[name](structuredClone(original));
                        if (result === undefined && original && name === "forecastNextHour") {
                            changes.set(name, undefined);
                            return;
                        }
                        if (!result?.metadata || result.metadata.temporarilyUnavailable || (!original && !result.metadata.providerName)) return;
                        if (JSON.stringify(original) === JSON.stringify(result)) return;
                        delete result.metadata.providerLogo;
                        changes.set(name, result);
                    } catch (error) {
                        Console.warn("WeatherKit3.inject", name, error.message);
                    }
                }),
        );

        let overlay = binary && changes.size ? WeatherKit3.createOverlay(source) : undefined;
        if (overlay) {
            for (const [name, product] of changes) {
                // Reconcile daily totals with the hourly product that will actually be sent.
                if (name !== "forecastDaily" && !overlay.replace(name, product)) changes.delete(name);
            }
        }
        const daily = changes.get("forecastDaily") ?? products.forecastDaily;
        const hourly = changes.get("forecastHourly") ?? products.forecastHourly;
        if (names.includes("forecastDaily") && names.includes("forecastHourly") && Weather.repairDailyPrecipitationTotals(daily?.days, hourly?.hours, binary ? "v3" : "v2") > 0) {
            changes.set("forecastDaily", daily);
        }
        if (!changes.size) return response;

        let body;
        if (binary) {
            overlay ??= WeatherKit3.createOverlay(source);
            if (changes.has("forecastDaily")) overlay.replace("forecastDaily", changes.get("forecastDaily"));
            body = overlay.finish();
            if (!body) return response;
        } else {
            for (const [name, product] of changes) {
                if (product === undefined) delete products[name];
                else products[name] = product;
            }
            body = JSON.stringify(products);
        }
        const staleHeaders = new Set(["content-length", "content-encoding", "etag", "last-modified", "content-md5", "digest", "content-digest", "repr-digest", "cache-control"]);
        const headers = Object.fromEntries(Object.entries(response.headers ?? {}).filter(([name]) => !staleHeaders.has(name.toLowerCase())));
        return { ...response, headers: { ...headers, "cache-control": "no-store" }, body, bodyBytes: undefined };
    } catch (error) {
        Console.warn("WeatherKit3.response", error.message);
        return response;
    }
}

// Missing or non-finite provider fields must not overwrite usable Apple values.
function prepareProviderProduct(product, enviroments) {
    if (!enviroments.weatherKit3 || !product?.metadata) return product;
    if (product.metadata.temporarilyUnavailable) return undefined;
    return JSON.parse(JSON.stringify(product, (_key, value) => (value == null || (typeof value === "number" && !Number.isFinite(value)) ? undefined : value)));
}

function mergeWK3Forecast(original, provider, series) {
    if (!provider?.metadata || !Array.isArray(provider[series])) return original;
    const rows = provider[series].filter(row => Number.isFinite(row?.forecastStart) && row.forecastStart > 0);
    if (!rows.length) return original;
    const metadata = { ...original?.metadata, ...provider.metadata, temporarilyUnavailable: false };
    if (!original?.[series]?.length) return { ...original, metadata, [series]: rows };
    const timestamps = new Set(rows.map(row => row.forecastStart));
    if (!original[series].some(row => timestamps.has(row.forecastStart))) return original;
    return { ...original, metadata, [series]: Weather.mergeForecast(original[series], rows) };
}

/**
 * 注入当前天气数据
 * @param {any} currentWeather - 当前天气数据对象
 * @param {import('../types').Settings} Settings - 设置对象
 * @param {any} enviroments - 环境变量
 * @param {Promise<any>} [preFetchedData] - 预取的数据
 * @returns {Promise<any>} 注入后的当前天气数据
 */
async function InjectCurrentWeather(currentWeather, Settings, enviroments, preFetchedData) {
    Console.debug("☑️ InjectCurrentWeather");
    if (!Settings?.Weather?.Replace?.includes(enviroments.country)) {
        Console.warn("InjectCurrentWeather", `Unreplaced country: ${enviroments.country}`);
        Console.debug("✅ InjectCurrentWeather");
        return currentWeather;
    }
    let newCurrentWeather;
    if (preFetchedData) {
        newCurrentWeather = await preFetchedData;
        Console.info("InjectCurrentWeather", "使用预取数据");
    } else {
        switch (Settings?.Weather?.Provider) {
            case "WeatherKit":
            default:
                break;
            case "QWeather": {
                newCurrentWeather = await enviroments.qWeather.WeatherNow();
                break;
            }
            case "ColorfulClouds": {
                newCurrentWeather = await enviroments.colorfulClouds.CurrentWeather();
                break;
            }
        }
    }
    newCurrentWeather = prepareProviderProduct(newCurrentWeather, enviroments);
    if (newCurrentWeather?.metadata) {
        newCurrentWeather.metadata = { ...currentWeather?.metadata, ...newCurrentWeather.metadata };
        currentWeather = { ...currentWeather, ...newCurrentWeather };
    }
    Console.debug("✅ InjectCurrentWeather");
    return currentWeather;
}

/**
 * 注入每日天气预报数据
 * @param {any} forecastDaily - 每日预报数据对象
 * @param {import('../types').Settings} Settings - 设置对象
 * @param {any} enviroments - 环境变量
 * @param {Promise<any>} [preFetchedData] - 预取的数据
 * @returns {Promise<any>} 注入后的每日预报数据
 */
async function InjectForecastDaily(forecastDaily, Settings, enviroments, preFetchedData) {
    Console.debug("☑️ InjectForecastDaily");
    const replaceDaily = Settings?.Weather?.ReplaceDaily ?? true;
    if (!replaceDaily || !Settings?.Weather?.Replace?.includes(enviroments.country)) {
        Console.info("InjectForecastDaily", `Unreplaced or skipped country: ${enviroments.country}`);
        Console.debug("✅ InjectForecastDaily");
        return forecastDaily;
    }
    let newForecastDaily;
    if (preFetchedData) {
        newForecastDaily = await preFetchedData;
        Console.info("InjectForecastDaily", "使用预取数据");
    } else {
        switch (Settings?.Weather?.Provider) {
            case "WeatherKit":
            default:
                break;
            case "QWeather": {
                newForecastDaily = await enviroments.qWeather.Daily();
                break;
            }
            case "ColorfulClouds": {
                const dailysteps = forecastDaily?.days?.length || 11;
                const begin = forecastDaily?.days?.[0]?.forecastStart;
                newForecastDaily = await enviroments.colorfulClouds.Daily(dailysteps, begin);
                break;
            }
        }
    }
    newForecastDaily = prepareProviderProduct(newForecastDaily, enviroments);
    if (enviroments.weatherKit3) return mergeWK3Forecast(forecastDaily, newForecastDaily, "days");
    if (forecastDaily && newForecastDaily?.metadata) {
        forecastDaily.metadata = { ...forecastDaily?.metadata, ...newForecastDaily.metadata };
        Weather.mergeForecast(forecastDaily?.days, newForecastDaily?.days);
    }
    Console.debug("✅ InjectForecastDaily");
    return forecastDaily;
}

/**
 * 注入小时天气预报数据
 * @param {any} forecastHourly - 小时预报数据对象
 * @param {import('../types').Settings} Settings - 设置对象
 * @param {any} enviroments - 环境变量
 * @returns {Promise<any>} 注入后的小时预报数据
 */
async function InjectForecastHourly(forecastHourly, Settings, enviroments, preFetchedData) {
    Console.debug("☑️ InjectForecastHourly");
    const replaceHourly = Settings?.Weather?.ReplaceHourly ?? true;
    if (!replaceHourly || !Settings?.Weather?.Replace?.includes(enviroments.country)) {
        Console.info("InjectForecastHourly", `Unreplaced or skipped country: ${enviroments.country}`);
        Console.debug("✅ InjectForecastHourly");
        return forecastHourly;
    }
    let newForecastHourly;
    if (preFetchedData) {
        newForecastHourly = await preFetchedData;
        Console.info("InjectForecastHourly", "使用预取数据");
    } else {
        switch (Settings?.Weather?.Provider) {
            case "WeatherKit":
            default:
                break;
            case "QWeather": {
                newForecastHourly = await enviroments.qWeather.Hourly();
                break;
            }
            case "ColorfulClouds": {
                Console.debug("✅ InjectForecastHourly ColorfulClouds");
                const hourlysteps = forecastHourly?.hours?.length || 273;
                const begin = forecastHourly?.hours?.[0]?.forecastStart;
                newForecastHourly = await enviroments.colorfulClouds.ForecastHourly(hourlysteps, begin);
                break;
            }
        }
    }
    newForecastHourly = prepareProviderProduct(newForecastHourly, enviroments);
    if (enviroments.weatherKit3) return mergeWK3Forecast(forecastHourly, newForecastHourly, "hours");
    if (forecastHourly && newForecastHourly?.metadata) {
        forecastHourly.metadata = { ...forecastHourly?.metadata, ...newForecastHourly.metadata };
        forecastHourly.hours = Weather.mergeForecast(forecastHourly?.hours, newForecastHourly?.hours);
    }
    Console.debug("✅ InjectForecastHourly");
    return forecastHourly;
}

/**
 * 注入下一小时天气预报数据
 * @param {any} forecastNextHour - 下一小时预报数据对象
 * @param {import('../types').Settings} Settings - 设置对象
 * @param {any} enviroments - 环境变量
 * @param {Promise<any>} [preFetchedData] - 预取的数据
 * @returns {Promise<any>} 注入后的下一小时预报数据
 */
async function InjectForecastNextHour(forecastNextHour, Settings, enviroments, preFetchedData) {
    Console.debug("☑️ InjectForecastNextHour");

    if (!Settings?.Weather?.Replace?.includes(enviroments.country)) {
        Console.info("InjectForecastNextHour", `Unreplaced country: ${enviroments.country}`);
        Console.debug("✅ InjectForecastNextHour");
        return forecastNextHour;
    }

    // if (forecastNextHour) {
    //     Console.debug("✅ InjectForecastNextHour");
    //     return forecastNextHour;
    // }

    let newForecastNextHour;
    if (preFetchedData) {
        newForecastNextHour = await preFetchedData;
        Console.info("InjectForecastNextHour", "使用预取数据");
    } else {
        switch (Settings?.NextHour?.Provider) {
            case "WeatherKit":
                break;
            case "QWeather": {
                newForecastNextHour = await enviroments.qWeather.Minutely();
                break;
            }
            case "ColorfulClouds":
            default: {
                newForecastNextHour = await enviroments.colorfulClouds.Minutely();
                break;
            }
        }
    }
    newForecastNextHour = prepareProviderProduct(newForecastNextHour, enviroments);
    if (newForecastNextHour?.metadata) {
        // Match WeatherKit-WK3: retain valid clear/trace forecasts and let the
        // client choose their presentation instead of deleting the product.
        if (enviroments.weatherKit3) {
            // Shared providers use WK2's zero sentinel for an open-ended period.
            // WK3 endTime is nullable: explicit zero means the Unix epoch, not
            // "no end". Normalize only provider segments, preserving Apple data.
            for (const segment of [...(newForecastNextHour.condition ?? []), ...(newForecastNextHour.summary ?? [])]) {
                if (segment?.endTime === 0) delete segment.endTime;
            }
        }
        newForecastNextHour.metadata = { ...forecastNextHour?.metadata, ...newForecastNextHour.metadata };
        forecastNextHour = { ...forecastNextHour, ...newForecastNextHour };
    }
    Console.debug("✅ InjectForecastNextHour");
    return forecastNextHour;
}

/**
 * Complete an existing Apple summary from the QWeather page referenced by its
 * details URL. The operation is intentionally conservative: it never adds
 * alerts. Blocked mainland pages can still display the original Apple summaries.
 */
async function InjectWeatherAlerts(weatherAlerts, Settings, enviroments, parameters, requestHeaders = {}) {
    if (!weatherAlerts?.metadata) return weatherAlerts;
    if (!Array.isArray(weatherAlerts.alerts) || !weatherAlerts.alerts.length) return weatherAlerts;

    const providerName = WeatherAlerts.ResolveProvider(Settings);
    if (!WeatherAlerts.CanUseProvider(Settings, providerName)) return weatherAlerts;
    // Some responses only carry the page URL on individual summaries.
    const collectionRegion = QWeather.ParseWeatherAlertPageURL(weatherAlerts.detailsUrl);
    const itemUrl = weatherAlerts.alerts[0]?.detailsUrl;
    const pageUrl = !weatherAlerts.detailsUrl || weatherAlerts.detailsUrl === itemUrl?.split("?")[0] ? itemUrl : weatherAlerts.detailsUrl;
    const identifier = collectionRegion || QWeather.ParseWeatherAlertPageURL(pageUrl);
    if (identifier) {
        for (const alert of weatherAlerts.alerts) {
            const region = QWeather.ParseWeatherAlertPageURL(alert?.detailsUrl);
            if (!region && collectionRegion) continue;
            if (region !== identifier) {
                Console.info("WeatherAlerts.enrich", { total: weatherAlerts.alerts.length, matched: 0, detailsConverted: false, reason: "inconsistent-pages" });
                return weatherAlerts;
            }
        }
    }
    const language = (weatherAlerts.metadata.language || parameters.language || "zh-CN").trim().replaceAll("_", "-");
    const sourceAlerts = await enviroments.qWeather.WeatherAlertWeb(pageUrl, requestHeaders, language);
    const summary = sourceAlerts?.upstreamStatus === 403 && /-101\d{6}$/.test(identifier) && /^zh(?:-|$)/i.test(language) && weatherAlerts.alerts.every(alert => !alert.countryCode || alert.countryCode === "CN");
    if (summary) {
        sourceAlerts.alerts = await caiyunCityAlerts(identifier, language, Settings, enviroments.colorfulClouds).catch(() => []);
    } else if (!Array.isArray(sourceAlerts?.alerts) || !sourceAlerts.alerts.length) {
        Console.info("WeatherAlerts.enrich", { total: weatherAlerts.alerts.length, matched: 0, detailsConverted: false, reason: identifier ? "empty-page" : "unsupported-page-url" });
        return weatherAlerts;
    }
    const identity = matchWeatherAlerts(weatherAlerts.alerts, sourceAlerts.alerts);
    const reasons = Object.fromEntries([...new Set(identity.reasons)].map(reason => [reason, identity.reasons.filter(value => value === reason).length]));
    if (!summary && !identity.matched) {
        Console.info("WeatherAlerts.enrich", { total: weatherAlerts.alerts.length, matched: 0, detailsConverted: false, reasons });
        return weatherAlerts;
    }

    const candidate = {
        ...weatherAlerts,
        metadata: { ...weatherAlerts.metadata },
        alerts: weatherAlerts.alerts.map(alert => ({
            ...alert,
            ...(Array.isArray(alert?.responses) ? { responses: [...alert.responses] } : {}),
        })),
    };
    WeatherAlerts.applyMatches(candidate.alerts, identity.matches);
    if (summary) WeatherAlerts.completeSummaryTitles(candidate.alerts);
    if (sourceAlerts.attributionUrl) candidate.metadata.attributionUrl = sourceAlerts.attributionUrl;
    let detailsConverted = false;
    if (identifier && (summary || identity.matched === candidate.alerts.length)) {
        try {
            const detailsUrl = buildNativeAlertDetailsURL({ identifier, language, timezone: parameters.timezone, alerts: candidate.alerts, summary });
            candidate.detailsUrl = detailsUrl;
            for (const alert of candidate.alerts) alert.detailsUrl = detailsUrl;
            detailsConverted = true;
        } catch {
            // A locator requires every original identity; retain original URLs otherwise.
            reasons["invalid-locator"] = 1;
        }
    }
    Console.info("WeatherAlerts.enrich", { total: candidate.alerts.length, matched: identity.matched, detailsConverted, reasons, ...(summary ? { mode: "summary", caiyunCount: sourceAlerts.alerts.length } : {}) });
    if (summary && !detailsConverted && !identity.matched) return weatherAlerts;
    return candidate;
}

/**
 * 注入并合并空气质量数据（污染物、指数、昨日对比）
 * @param {any} airQuality - WeatherKit 原始空气质量对象
 * @param {import('../types').Settings} Settings - 设置对象
 * @param {any} enviroments - 各数据源实例与定位信息
 * @param {Object} [preFetched={}] - 预取的数据（含 pollutants、index、locationsGrid 等）
 * @returns {Promise<any>} 合并后的空气质量对象
 */
async function InjectAirQuality(airQuality, Settings, enviroments, preFetched = {}) {
    // Step1. 修复污染物单位，并将 Apple 内置 AQ scale 归一为稳定的无版本标识
    airQuality = AirQuality.FixPollutantsUnits(airQuality, { appleProduct: true });
    airQuality = AirQuality.NormalizeScaleIdentifier(airQuality);

    // Step2. 判断原始污染物是否为空，并在需要时注入污染物数据
    const isPollutantEmpty = !Array.isArray(airQuality?.pollutants) || airQuality.pollutants.length === 0;
    const needReplacePollutants = Settings?.AirQuality?.Current?.Pollutants?.Provider && Settings.AirQuality.Current.Pollutants.Provider !== "WeatherKit";
    const shouldInjectPollutants = isPollutantEmpty || needReplacePollutants;
    const injectedPollutants = shouldInjectPollutants ? (preFetched.pollutants ? await preFetched.pollutants : await InjectPollutants(Settings, enviroments)) : airQuality;
    if (shouldInjectPollutants && preFetched.pollutants) Console.info("InjectAirQuality", "污染物使用预取数据");
    const needPollutants = shouldInjectPollutants && !!(injectedPollutants?.metadata && !injectedPollutants.metadata.temporarilyUnavailable);

    // Step3. 根据污染物补齐情况与替换配置，决定是否注入 AQI 指数
    const needInjectIndex = needPollutants || Settings?.AirQuality?.Current?.Index?.Replace?.some(scaleName => AirQuality.ScaleMatches(airQuality?.scale, scaleName));
    let injectedIndex = injectedPollutants;
    if (needInjectIndex) {
        if (preFetched.index) {
            injectedIndex = await preFetched.index;
            Console.info("InjectAirQuality", "指数使用预取数据");
        } else {
            injectedIndex = await InjectIndex(injectedPollutants, Settings, enviroments);
        }
    }

    // Step4. 计算昨日对比是否需要重算；若未知则注入昨日对比结果
    const weatherKitComparison = airQuality?.previousDayComparison ?? AirQuality.Config.CompareCategoryIndexes.UNKNOWN;
    const previousDayComparison = needInjectIndex && Settings?.AirQuality?.Comparison?.ReplaceWhenCurrentChange ? AirQuality.Config.CompareCategoryIndexes.UNKNOWN : weatherKitComparison;
    const needInjectComparison = previousDayComparison === AirQuality.Config.CompareCategoryIndexes.UNKNOWN;
    const currentIndexProvider = needInjectIndex ? Settings?.AirQuality?.Current?.Index?.Provider : "WeatherKit";
    const injectedComparison = needInjectComparison ? await InjectComparison(injectedIndex, currentIndexProvider, Settings, enviroments, preFetched) : { ...injectedIndex, previousDayComparison: weatherKitComparison };

    // Step5. 收集各阶段元数据，拼接最终 providerName 展示文案
    const weatherKitMetadata = airQuality?.metadata;
    const pollutantMetadata = injectedPollutants?.metadata;
    const indexMetadata = injectedIndex?.metadata;
    const comparisonMetadata = injectedComparison?.metadata;

    const pName = needPollutants && pollutantMetadata && !pollutantMetadata.temporarilyUnavailable ? pollutantMetadata.providerName : null;
    const iName = needInjectIndex && indexMetadata && !indexMetadata.temporarilyUnavailable ? indexMetadata.providerName : null;
    const cName = needInjectComparison && comparisonMetadata && !comparisonMetadata.temporarilyUnavailable ? comparisonMetadata.providerName : null;

    const providers = [];
    if (pName && pName === iName && (!cName || pName === cName)) {
        // 如果各环节提供商都一致（或者没开启部分注入），则合并展示，去除多余的“污染物”、“指数”前缀
        providers.push(AirQuality.appendScaleToProviderName(injectedIndex, Settings));
    } else {
        if ((!needInjectIndex || !needPollutants || !needInjectComparison) && weatherKitMetadata?.providerName && !weatherKitMetadata.temporarilyUnavailable) {
            providers.push(weatherKitMetadata.providerName);
        }
        if (pName) providers.push(`污染物：${pName}`);
        if (iName) providers.push(`指数：${AirQuality.appendScaleToProviderName(injectedIndex, Settings)}`);
        if (cName) providers.push(`对比昨日：${cName}`);
    }

    const activeMetadata = injectedIndex?.metadata && !injectedIndex.metadata.temporarilyUnavailable && injectedIndex.metadata.attributionUrl ? injectedIndex.metadata : pollutantMetadata && !pollutantMetadata.temporarilyUnavailable && pollutantMetadata.attributionUrl ? pollutantMetadata : null;

    // Step7. 合并输出：优先使用可用注入结果，并统一 metadata / pollutants / previousDayComparison
    airQuality = {
        ...airQuality,
        ...(injectedIndex?.metadata && !injectedIndex.metadata.temporarilyUnavailable ? injectedIndex : {}),
        metadata: {
            ...(airQuality?.metadata ? airQuality.metadata : injectedPollutants?.metadata),
            providerName: providers.join("\n"),
            ...(activeMetadata ? { attributionUrl: activeMetadata.attributionUrl } : {}),
        },
        pollutants: AirQuality.ConvertPollutants(airQuality, injectedPollutants, needInjectIndex, injectedIndex, Settings) ?? [],
        previousDayComparison: injectedComparison?.previousDayComparison ?? AirQuality.Config.CompareCategoryIndexes.UNKNOWN,
    };
    Console.debug("airQuality:", airQuality);
    return airQuality;
}

async function InjectPollutants(Settings, enviroments) {
    Console.debug("☑️ InjectPollutants");

    switch (Settings?.AirQuality?.Current?.Pollutants?.Provider) {
        case "QWeather": {
            const currentAirQuality = await enviroments.qWeather.CurrentAirQuality();
            Console.debug("✅ InjectPollutants");
            return currentAirQuality;
        }
        case "ColorfulClouds":
        default: {
            const currentAirQuality = await enviroments.colorfulClouds.CurrentAirQuality();
            Console.debug("✅ InjectPollutants");
            return currentAirQuality;
        }
    }
}

/**
 * 注入空气质量数据
 * @param {any} airQuality - 空气质量数据对象
 * @param {import('../types').Settings} Settings - 设置对象
 * @param {any} enviroments - 环境变量
 * @returns {Promise<any>} 注入后的空气质量数据
 */
async function InjectIndex(airQuality, Settings, enviroments) {
    Console.debug("☑️ InjectIndex");

    switch (Settings?.AirQuality?.Current?.Index?.Provider) {
        case "QWeather": {
            const currentAirQuality = await enviroments.qWeather.CurrentAirQuality(Settings.AirQuality.Current.Index.ForceCNPrimaryPollutants);
            Console.debug("✅ InjectIndex");
            return currentAirQuality;
        }
        case "ColorfulCloudsUS":
        case "ColorfulCloudsCN": {
            const currentAirQuality = await enviroments.colorfulClouds.CurrentAirQuality(Settings.AirQuality.Current.Index.Provider === "ColorfulCloudsUS", Settings.AirQuality.Current.Index.ForceCNPrimaryPollutants);
            Console.debug("✅ InjectIndex");
            return currentAirQuality;
        }
        case "Calculate":
        default: {
            const currentAirQuality = AirQuality.Pollutants2AQI(airQuality, Settings);
            Console.debug("✅ InjectIndex");
            return currentAirQuality;
        }
    }
}

async function InjectComparison(airQuality, currentIndexProvider, Settings, enviroments, preFetched = {}) {
    Console.debug("☑️ InjectComparison");

    const { UNKNOWN } = AirQuality.Config.CompareCategoryIndexes;

    /**
     * HJ 633—2012
     * [环境空气质量指数（AQI）技术规定（试行）_中华人民共和国生态环境部]{@link https://www.mee.gov.cn/ywgz/fgbz/bz/bzwb/jcffbz/201203/t20120302_224166.shtml}
     */
    const isHJ6332012 = (currentIndexProvider, currentScale, Settings) => {
        Console.debug("☑️ isHJ6332012", `currentIndexProvider: ${currentIndexProvider}`);

        switch (currentIndexProvider) {
            case "Calculate": {
                Console.debug(`Settings?.AirQuality?.Calculate?.Algorithm: ${Settings?.AirQuality?.Calculate?.Algorithm}`);
                const result = Settings?.AirQuality?.Calculate?.Algorithm === "WAQI_InstantCast_CN";
                Console.debug("✅ isHJ6332012", result);
                return result;
            }
            case "QWeather":
            case "ColorfulCloudsCN": {
                Console.debug("✅ isHJ6332012", true);
                return true;
            }
            case "WeatherKit": {
                const result = AirQuality.ScaleMatches(currentScale, AirQuality.Config.Scales.HJ6332012.weatherKitScale.name);
                Console.debug("✅ isHJ6332012", result);
                return result;
            }
            default: {
                Console.debug("✅ isHJ6332012", false);
                return false;
            }
        }
    };
    /**
     * EPA 454/B-18-007
     * [Technical Assistance Document for the Reporting of Daily Air Quality – the Air Quality Index (AQI)]{@link https://www.airnow.gov/sites/default/files/2020-05/aqi-technical-assistance-document-sept2018.pdf}
     */
    const isEPA454_B18007 = currentIndexProvider => {
        Console.debug("☑️ isHJ6332012", `currentIndexProvider: ${currentIndexProvider}`);

        switch (currentIndexProvider) {
            case "WAQI":
            case "ColorfulCloudsUS": {
                Console.debug("✅ isHJ6332012", true);
                return true;
            }
            default: {
                Console.debug("✅ isHJ6332012", false);
                return false;
            }
        }
    };

    const colorfulCloudsComparison = async (useUsa, currentCategoryIndex) => {
        Console.debug("☑️ colorfulCloudsComparison", `currentCategoryIndex: ${currentCategoryIndex}`);
        const yesterdayAirQuality = await enviroments.colorfulClouds.YesterdayAirQuality(useUsa);

        const getMetadata = (temporarilyUnavailable = false) => ({
            ...yesterdayAirQuality.metadata,
            providerName: yesterdayAirQuality.metadata.providerName,
            temporarilyUnavailable,
        });

        if (!yesterdayAirQuality.metadata.temporarilyUnavailable) {
            if (currentCategoryIndex) {
                const comparisonAirQuality = {
                    ...yesterdayAirQuality,
                    metadata: getMetadata(false),
                    previousDayComparison: AirQuality.CompareCategoryIndexes(currentCategoryIndex, yesterdayAirQuality.categoryIndex),
                };
                Console.debug("✅ colorfulCloudsComparison");
                return comparisonAirQuality;
            } else {
                const colorfulCloudsCurrent = await enviroments.colorfulClouds.CurrentAirQuality(useUsa);
                if (!colorfulCloudsCurrent.metadata.temporarilyUnavailable) {
                    Console.debug(`colorfulCloudsCurrent?.index: ${colorfulCloudsCurrent?.index}`);
                    const comparisonAirQuality = {
                        ...yesterdayAirQuality,
                        metadata: getMetadata(false),
                        previousDayComparison: AirQuality.CompareCategoryIndexes(colorfulCloudsCurrent.categoryIndex, yesterdayAirQuality.categoryIndex),
                    };
                    Console.debug("✅ colorfulCloudsComparison");
                    return comparisonAirQuality;
                }
            }
        }

        Console.error("colorfulCloudsComparison", `无法从彩云天气获取${yesterdayAirQuality.metadata.temporarilyUnavailable ? "昨日" : "今日"}的空气质量数据`);
        return {
            ...yesterdayAirQuality,
            metadata: getMetadata(true),
            previousDayComparison: UNKNOWN,
        };
    };
    const qweatherComparison = async (currentCategoryIndex, pollutantsToAirQuality) => {
        Console.debug("☑️ qweatherComparison", `currentCategoryIndex: ${currentCategoryIndex}`);
        const locationsGrid = preFetched?.locationsGrid ?? (await QWeather.GetLocationsGrid(undefined, () => {}));
        const { latitude, longitude } = enviroments.qWeather;
        const locationInfo = QWeather.GetLocationInfo(locationsGrid, latitude, longitude);

        const yesterdayQWeather = await enviroments.qWeather.YesterdayAirQuality(locationInfo);

        const getMetadata = (indexProvider, temporarilyUnavailable = false) => ({
            ...yesterdayQWeather.metadata,
            providerName: indexProvider,
            temporarilyUnavailable,
        });

        if (!yesterdayQWeather.metadata.temporarilyUnavailable) {
            const airQualityFromPollutants = pollutantsToAirQuality ? pollutantsToAirQuality(yesterdayQWeather) : undefined;
            const yesterdayAirQuality = airQualityFromPollutants
                ? {
                      ...airQualityFromPollutants,
                      metadata: {
                          ...airQualityFromPollutants.metadata,
                          providerName: airQualityFromPollutants.metadata.providerName,
                      },
                  }
                : {
                      ...yesterdayQWeather,
                      metadata: {
                          ...yesterdayQWeather.metadata,
                          providerName: yesterdayQWeather.metadata.providerName,
                      },
                  };

            if (currentCategoryIndex) {
                const comparisonAirQuality = {
                    ...yesterdayQWeather,
                    metadata: getMetadata(yesterdayAirQuality.metadata.providerName, false),
                    previousDayComparison: AirQuality.CompareCategoryIndexes(currentCategoryIndex, yesterdayAirQuality.categoryIndex),
                };
                Console.debug("✅ qweatherComparison");
                return comparisonAirQuality;
            } else {
                const qweatherCurrent = await enviroments.qWeather.CurrentAirQuality();
                if (!qweatherCurrent.metadata.temporarilyUnavailable) {
                    Console.debug(`qweatherCurrent?.index: ${qweatherCurrent?.index}`);

                    const comparisonAirQuality = {
                        ...yesterdayQWeather,
                        metadata: getMetadata(yesterdayAirQuality.metadata.providerName, false),
                        previousDayComparison: AirQuality.CompareCategoryIndexes(qweatherCurrent.categoryIndex, yesterdayAirQuality.categoryIndex),
                    };
                    Console.debug("✅ qweatherComparison");
                    return comparisonAirQuality;
                }
            }
        }

        Console.error("qweatherComparison", `无法从和风天气获取${yesterdayQWeather.metadata.temporarilyUnavailable ? "昨日" : "今日"}空气质量数据`);
        return {
            ...yesterdayQWeather,
            metadata: getMetadata(yesterdayQWeather.metadata.providerName, true),
            previousDayComparison: UNKNOWN,
        };
    };

    switch (Settings?.AirQuality?.Comparison?.Yesterday?.IndexProvider) {
        case "Calculate": {
            const algorithm = AirQuality.chooseAlogrithm(airQuality, Settings);
            const PollutantsProvider = Settings?.AirQuality?.Comparison?.Yesterday?.PollutantsProvider;
            Console.debug(`Settings?.AirQuality?.Comparison?.Yesterday?.PollutantsProvider: ${PollutantsProvider}`);

            if (algorithm !== "") {
                switch (PollutantsProvider) {
                    case "ColorfulCloudsCN": {
                        const comparisonAirQuality = await colorfulCloudsComparison(false, isHJ6332012(currentIndexProvider, airQuality?.scale, Settings) ? airQuality?.categoryIndex : undefined);
                        Console.debug("✅ InjectComparison");
                        return comparisonAirQuality;
                    }
                    case "QWeather":
                    default: {
                        const pollutantsToAirQuality = airQuality => AirQuality.Pollutants2AQI(airQuality, Settings, { algorithm });
                        const comparisonAirQuality = await qweatherComparison(airQuality?.categoryIndex, pollutantsToAirQuality);
                        Console.debug("✅ InjectComparison");
                        return comparisonAirQuality;
                    }
                }
            }

            Console.error("InjectComparison", "不支持今日空气质量的标准");
            return { metadata: { providerName: "iRingo", temporarilyUnavailable: true }, previousDayComparison: UNKNOWN };
        }
        case "QWeather": {
            const comparisonAirQuality = await qweatherComparison(isHJ6332012(currentIndexProvider, airQuality?.scale, Settings) ? airQuality?.categoryIndex : undefined);
            Console.debug("✅ InjectComparison");
            return comparisonAirQuality;
        }
        case "ColorfulCloudsCN": {
            // Use injected AQI or ColorfulClouds AQI depends on data source
            const comparisonAirQuality = colorfulCloudsComparison(false, isHJ6332012(currentIndexProvider, airQuality?.scale, Settings) ? airQuality?.categoryIndex : undefined);
            Console.debug("✅ InjectComparison");
            return comparisonAirQuality;
        }
        case "ColorfulCloudsUS":
        default: {
            const comparisonAirQuality = colorfulCloudsComparison(true, isEPA454_B18007(currentIndexProvider) ? airQuality?.categoryIndex : undefined);
            Console.debug("✅ InjectComparison");
            return comparisonAirQuality;
        }
    }
}
