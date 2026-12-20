import AirQuality from "../class/AirQuality.mjs";
import isWeatherAlertCancellationText from "../function/isWeatherAlertCancellationText.mjs";
import { Console, fetch } from "../utils/index.mjs";
import ForecastNextHour from "./ForecastNextHour.mjs";
import Weather from "./Weather.mjs";

// Public fallback used by NSRingo/WeatherKit v3.2.0. A user-supplied Key always wins.
export const QWEATHER_PUBLIC_TOKEN = "bdd98ec1d87747f3a2e8b1741a5af796";
export const QWEATHER_ALERT_TIMEOUT_SECONDS = 10;

export default class QWeather {
    static #MaximumWeatherAlertPageSize = 2 * 1024 * 1024;
    static #alertCities = {};

    constructor(parameters, token, host = "api.qweather.com") {
        this.Name = "QWeather";
        this.Version = "5.2.1";
        Console.debug(`🟧 ${this.Name} v${this.Version}`);
        this.endpoint = `https://${host || "api.qweather.com"}`;
        this.headers = { "X-QW-Api-Key": String(token ?? "").trim() || QWEATHER_PUBLIC_TOKEN };
        this.version = parameters.version;
        const language = String(parameters.language ?? "").trim();
        this.language = this.#Config.Language[language.toLowerCase()] ?? (language || this.#Config.Language[""]);
        this.latitude = parameters.latitude;
        this.longitude = parameters.longitude;
        this.country = parameters.country;
        this.weatherKitLanguage = String(parameters.weatherKitLanguage ?? parameters.language ?? "").trim() || "zh-CN";
    }

    #cache = {
        airQualityCurrentPromise: null,
        historicalAir: null,
    };

    #Config = {
        Language: {
            "": "zh",
            en: "en",
            "en-au": "en",
            "en-ca": "en",
            "en-gb": "en",
            "en-us": "en",
            ja: "ja",
            "ja-jp": "ja",
            zh: "zh",
            "zh-cn": "zh-hans",
            "zh-sg": "zh-hans",
            "zh-hans": "zh-hans",
            "zh-hans-cn": "zh-hans",
            "zh-hant": "zh-hant",
            "zh-hant-hk": "zh-hant",
            "zh-hant-mo": "zh-hant",
            "zh-hant-tw": "zh-hant",
            "zh-hk": "zh-hant",
            "zh-mo": "zh-hant",
            "zh-tw": "zh-hant",
        },
        Pollutants: {
            co: "CO",
            no: "NO",
            no2: "NO2",
            so2: "SO2",
            o3: "OZONE",
            nox: "NOX",
            pm25: "PM2_5",
            pm2p5: "PM2_5",
            pm10: "PM10",
            other: "NOT_AVAILABLE",
            na: "NOT_AVAILABLE",
            undefined: "NOT_AVAILABLE",
            null: "NOT_AVAILABLE",
        },
        Units: {
            "μg/m3": "MICROGRAMS_PER_CUBIC_METER",
            "mg/m3": "MILLIGRAMS_PER_CUBIC_METER",
            ppb: "PARTS_PER_BILLION",
            ppm: "PARTS_PER_MILLION",
        },
        Availability: {
            Minutely: ["CN", "HK", "MO"],
            AirQuality: ["AD", "BE", "BG", "CA", "CN", "HR", "CZ", "DK", "FI", "FR", "DE", "GI", "GR", "HK", "HU", "IE", "JP", "KR", "LV", "LT", "MO", "MT", "NL", "MK", "NO", "PL", "PT", "RO", "RS", "SG", "SK", "SI", "ES", "SE", "CH", "TW", "TH", "GB", "US"],
        },
    };

    static async GetLocationsGrid(qweatherCache, setCache, timeout) {
        Console.debug("☑️ GetLocationsGrid");
        const locationsGrid = qweatherCache?.locationsGrid;
        // cache within 30 days
        if (locationsGrid?.lastUpdated && locationsGrid.lastUpdated + 30 * 24 * 60 * 60 * 1000 > Date.now()) {
            Console.debug("✅ GetLocationsGrid", "Cache found!");
            return locationsGrid.data;
        }

        Console.info("⚠️ GetLocationsGrid", "Cache not found or stale, fetching...");
        try {
            const response = await fetch({
                timeout,
                headers: locationsGrid?.etag ? { "If-None-Match": locationsGrid?.etag } : undefined,
                url: "https://raw.githubusercontent.com/NSRingo/QWeather-Location-Grid/refs/heads/main/data/qweather-china-city-list-grid.json",
            });

            if (response.status === 304) {
                Console.debug("✅ GetLocationsGrid", "Cache not modified");
                setCache({ ...qweatherCache, locationsGrid: { ...locationsGrid, lastUpdated: Date.now() } });
                return locationsGrid.data;
            }

            if (!response.ok) return locationsGrid?.data || null;
            const newLocationsGrid = JSON.parse(response.body);
            const etag = typeof response.headers?.get === "function" ? response.headers.get("ETag") : response.headers?.etag || response.headers?.ETag;
            setCache({
                ...qweatherCache,
                locationsGrid: { etag, lastUpdated: Date.now(), data: newLocationsGrid },
            });
            Console.debug("✅ GetLocationsGrid");
            return newLocationsGrid;
        } catch (error) {
            Console.error("GetLocationsGrid error:", error);
            return locationsGrid?.data || null;
        }
    }

    // Codes by Claude AI
    static GetLocationInfo(locationsGrid, latitude, longitude) {
        Console.debug("☑️ GetLocationInfo");

        if (!locationsGrid) {
            Console.warn("GetLocationInfo", "No locationsGrid provided");
            return null;
        }

        const { gridSize, grid } = locationsGrid;

        // Haversine距离计算
        const distance = (lat1, lng1, lat2, lng2) => {
            const R = 6371; // 地球半径(km)
            const dLat = ((lat2 - lat1) * Math.PI) / 180;
            const dLng = ((lng2 - lng1) * Math.PI) / 180;
            const a = Math.sin(dLat / 2) ** 2 + Math.cos((lat1 * Math.PI) / 180) * Math.cos((lat2 * Math.PI) / 180) * Math.sin(dLng / 2) ** 2;
            return R * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
        };

        const getNearbyGridKeys = (lat, lng, radius = 2) => {
            const centerX = Math.floor(lng / gridSize);
            const centerY = Math.floor(lat / gridSize);
            const keys = [];

            for (let dx = -radius; dx <= radius; dx++) {
                for (let dy = -radius; dy <= radius; dy++) {
                    keys.push(`${centerX + dx},${centerY + dy}`);
                }
            }

            return keys;
        };

        const findNearestFast = (lat, lng) => {
            const keys = getNearbyGridKeys(lat, lng, 2);
            let nearest = null;
            let minDist = Number.POSITIVE_INFINITY;

            for (const key of keys) {
                const locations = grid[key];
                if (!locations) continue;

                for (const loc of locations) {
                    const dist = distance(lat, lng, loc.latitude, loc.longitude);
                    if (dist < minDist) {
                        minDist = dist;
                        nearest = loc;
                    }
                }
            }

            return nearest;
        };

        const nearest = findNearestFast(latitude, longitude);
        Console.debug("✅ GetLocationInfo");
        return nearest;
    }

    /** Determine whether ids is a QWeather severe-weather page identifier. */
    static IsWeatherAlertPageIdentifier(ids) {
        return /^[\p{L}\p{N}._'-]+-[0-9]{9}$/u.test(String(ids ?? "").trim());
    }

    /** Extract a location identifier from an Apple-provided QWeather details URL. */
    static ParseWeatherAlertPageURL(value) {
        try {
            const url = new URL(value);
            if (url.protocol !== "https:" || url.hostname !== "www.qweather.com") return undefined;
            if (url.search !== "?from=AppleWeatherService" || url.hash) return undefined;
            const identifier = decodeURIComponent(url.pathname.match(/^\/{1,2}(?:en\/)?severe-weather\/([^/]+)\.html$/)?.[1] ?? "");
            return QWeather.IsWeatherAlertPageIdentifier(identifier) ? identifier : undefined;
        } catch {
            return undefined;
        }
    }

    /** Build the public QWeather severe-weather page URL for a location identifier. */
    static BuildWeatherAlertPageURL(identifier, language = "zh-CN", includeAppleSource = true) {
        identifier = String(identifier ?? "").trim();
        if (!QWeather.IsWeatherAlertPageIdentifier(identifier)) return undefined;

        const url = new URL("https://www.qweather.com");
        url.pathname = String(language).toLowerCase().startsWith("en") ? `/en/severe-weather/${identifier}.html` : `/severe-weather/${identifier}.html`;
        if (includeAppleSource) url.searchParams.set("from", "AppleWeatherService");
        return url;
    }

    /** Build the Apple details URL whose follow-up request is handled by this proxy. */
    static BuildAppleAlertDetailsURL(identifier, language = "zh-CN") {
        if (!QWeather.IsWeatherAlertPageIdentifier(identifier)) return undefined;
        return `https://weatherkit.apple.com/alertDetails/index.html?ids=${encodeURIComponent(identifier)}&lang=${encodeURIComponent(language)}&party=qweather`;
    }

    /** Extract normalized alert records from a QWeather severe-weather page. */
    static ExtractWeatherAlertPage(html) {
        const sourceHtml = String(html ?? "");
        let city = QWeather.#FirstWeatherAlertPageMatch(sourceHtml, /<h1[^>]*class=["'][^"']*c-submenu__location[^"']*["'][^>]*>([\s\S]*?)<\/h1>/i);
        if (!city) {
            const titleText = QWeather.#FirstWeatherAlertPageMatch(sourceHtml, /<title>([\s\S]*?)<\/title>/i);
            city = titleText.replace(/\s*(?:severe weather warning|灾害预警|天气预警).*$/i, "").trim();
        }
        const administration = QWeather.#FirstWeatherAlertPageMatch(sourceHtml, /<span[^>]*class=["'][^"']*c-submenu__location-adm[^"']*["'][^>]*>([\s\S]*?)<\/span>/i);
        const dataSource = QWeather.#FirstWeatherAlertPageMatch(sourceHtml, /<a[^>]*class=["'][^"']*data-source__txt[^"']*["'][^>]*>([\s\S]*?)<\/a>/i)
            .replace(/^(?:预警数据来源|Warning data source)\s*[:：]\s*/i, "")
            .trim();
        const starts = Array.from(sourceHtml.matchAll(/<div[^>]*class=["']([^"']*\bc-city-warning-events\b[^"']*)["'][^>]*>/gi), match => ({
            index: match.index,
            contentStart: match.index + match[0].length,
            className: match[1],
        }));
        const alerts = [];

        for (const [index, start] of starts.entries()) {
            let end = index + 1 < starts.length ? starts[index + 1].index : sourceHtml.length;
            const nearby = sourceHtml.indexOf('<div class="c-city-warning-around">', start.contentStart);
            if (nearby !== -1 && nearby < end) end = nearby;
            const block = sourceHtml.slice(start.contentStart, end);
            const description = QWeather.#FirstWeatherAlertPageMatch(block, /<h3[^>]*>([\s\S]*?)<\/h3>/i);
            const issueText = QWeather.#FirstWeatherAlertPageMatch(block, /<p[^>]*>\s*((?:Issue\s+date|发布\s*日期)\s*[:：][\s\S]*?)<\/p>/i)
                .replace(/^(?:Issue\s+date|发布\s*日期)\s*[:：]\s*/i, "")
                .trim();
            const message = QWeather.#FirstWeatherAlertPageMatch(block, /<p[^>]*class=["'][^"']*warning-events__txt[^"']*["'][^>]*>([\s\S]*?)<\/p>/i);
            const standardBlock = block.match(/<div[^>]*class=["'][^"']*warning-explain[^"']*["'][^>]*>([\s\S]*?)<\/div>/i)?.[1] ?? "";
            const standard = QWeather.#FirstWeatherAlertPageMatch(standardBlock, /<h4[^>]*>[\s\S]*?<\/h4>\s*<p[^>]*>([\s\S]*?)<\/p>/i);
            const guideBlock = block.match(/<div[^>]*class=["'][^"']*warning-defense__txt[^"']*["'][^>]*>([\s\S]*?)<\/div>/i)?.[1] ?? "";
            const guidelines = Array.from(guideBlock.matchAll(/<p[^>]*>([\s\S]*?)<\/p>/gi), match =>
                QWeather.#DecodeWeatherAlertPageHTML(match[1])
                    .replace(/^\s*\d+[.、]\s*/, "")
                    .trim(),
            ).filter(Boolean);
            const normalizedIssueText = issueText && !/(?:Z|[+-]\d{2}:?\d{2})$/i.test(issueText) ? `${issueText.replace(" ", "T")}+08:00` : issueText;
            const issueDate = new Date(normalizedIssueText);
            if ((!description && !message) || Number.isNaN(issueDate.getTime())) continue;

            const headline = description || message;
            const parsedHeadline = QWeather.#ParseWeatherAlertPageHeadline(headline);
            const source = parsedHeadline.source || dataSource || "QWeather";
            const classColor = start.className.match(/warning--(white|gray|green|blue|yellow|amber|orange|red|purple|black)/i)?.[1];
            const warningColor = QWeather.#NormalizeWeatherAlertColor(classColor, headline, message);
            const cancelled = isWeatherAlertCancellationText(headline, message);

            alerts.push({
                ...(cancelled ? { cancelled: true } : {}),
                description: headline,
                ...(parsedHeadline.eventName ? { eventName: parsedHeadline.eventName } : {}),
                guidelines,
                issuedTime: issueDate.toISOString(),
                // Do not treat the seconds added by toISOString() as observed.
                ...(/T\d{2}:\d{2}(?:Z|[+-]\d{2}:?\d{2})$/i.test(normalizedIssueText) ? { issuedTimePrecision: "minute" } : {}),
                message,
                reportedAt: issueDate.toISOString(),
                ...(cancelled ? { responses: ["allClear"] } : {}),
                severity: QWeather.#WeatherAlertSeverityFromColor(warningColor),
                source,
                standard,
                urgency: cancelled ? "past" : QWeather.#WeatherAlertUrgencyFromColor(warningColor),
            });
        }

        return {
            alerts,
            areaName: city || administration,
            source: alerts.find(alert => alert?.source)?.source || dataSource || "QWeather",
        };
    }

    /** Fetch and extract a QWeather severe-weather page. */
    static async FetchWeatherAlertPage(identifier, language = "zh-CN", requestHeaders = {}) {
        const sourceUrl = QWeather.BuildWeatherAlertPageURL(identifier, language);
        if (!sourceUrl) return { alerts: [], areaName: "", source: "QWeather" };

        const headerEntries = typeof requestHeaders?.entries === "function" ? Array.from(requestHeaders.entries()) : Object.entries(requestHeaders ?? {});
        const normalizedHeaders = Object.fromEntries(headerEntries.map(([key, value]) => [String(key).toLowerCase(), value]));
        const sourceHeaders = {
            Accept: "text/html,application/xhtml+xml",
            "Accept-Language": String(normalizedHeaders["accept-language"] ?? language),
            Referer: "https://www.qweather.com/",
            "User-Agent": String(normalizedHeaders["user-agent"] ?? "").trim() || "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Safari/605.1.15",
        };

        Console.info("☑️ QWeather.FetchWeatherAlertPage", `url: ${sourceUrl}`, `language: ${language}`);
        const sourceResponse = await fetch({
            url: sourceUrl.toString(),
            headers: sourceHeaders,
            timeout: QWEATHER_ALERT_TIMEOUT_SECONDS,
        });
        const contentType = (typeof sourceResponse.headers?.get === "function" ? sourceResponse.headers.get("Content-Type") : undefined) ?? sourceResponse.headers?.["content-type"] ?? sourceResponse.headers?.["Content-Type"] ?? "";
        Console.info("QWeather.FetchWeatherAlertPage", `status: ${sourceResponse.statusCode ?? sourceResponse.status}`, `contentType: ${contentType || "undefined"}`);
        if (sourceResponse.ok === false) {
            Console.warn("QWeather.FetchWeatherAlertPage", `upstreamStatus: ${sourceResponse.statusCode ?? sourceResponse.status}`);
            return { alerts: [], areaName: "", source: "QWeather", upstreamStatus: sourceResponse.statusCode ?? sourceResponse.status };
        }
        if (!contentType.toLowerCase().includes("text/html")) {
            Console.warn("QWeather.FetchWeatherAlertPage", `unexpectedContentType: ${contentType || "undefined"}`);
            return { alerts: [], areaName: "", source: "QWeather" };
        }

        const html = String(sourceResponse.body ?? "");
        const sourceSize = new TextEncoder().encode(html).byteLength;
        Console.debug("QWeather.FetchWeatherAlertPage", `bodyBytes: ${sourceSize}`);
        if (sourceSize > QWeather.#MaximumWeatherAlertPageSize) throw new RangeError("QWeather alert page is too large");

        const extracted = QWeather.ExtractWeatherAlertPage(html);
        const areaId = String(identifier).match(/-(\d+)$/)?.[1];
        const result = {
            ...extracted,
            alerts: extracted.alerts.map(alert => ({
                ...alert,
                ...(areaId && !alert.areaId ? { areaId, areaIdFromPage: true } : {}),
                ...(extracted.areaName && !alert.areaName ? { areaName: extracted.areaName } : {}),
            })),
        };
        Console.info("✅ QWeather.FetchWeatherAlertPage", `alerts: ${result.alerts.length}`, `source: ${result.source}`);
        return result;
    }

    async GeoAPI(path = "city/lookup") {
        Console.debug("☑️ GeoAPI");
        const request = {
            url: `${this.endpoint}/geo/v2/${path}?location=${this.longitude},${this.latitude}`,
            headers: this.headers,
        };
        let metadata;
        try {
            const body = await fetch(request).then(response => JSON.parse(response?.body ?? "{}"));
            switch (body?.code) {
                case "200":
                    metadata = {
                        attributionUrl: body?.location?.[0]?.fxLink,
                        latitude: body?.location?.[0]?.lat,
                        longitude: body?.location?.[0]?.lon,
                        providerName: "和风天气",
                        locationID: body?.location?.[0]?.id,
                    };
                    break;
                default:
                    throw Error(body?.code);
            }
        } catch (error) {
            Console.error(`GeoAPI: ${error}`);
        } finally {
            Console.debug("metadata:", metadata);
            Console.debug("✅ GeoAPI");
        }
        return metadata;
    }

    // Both the summary and a later click can resolve the same public city ID.
    // Never put a device location or an API key in Apple's details URL.
    static async alertCity(identifier, language) {
        const id = identifier.match(/-(101\d{6})$/)?.[1];
        if (!id || !/^zh(?:-|$)/i.test(language)) return;
        const grid = await QWeather.GetLocationsGrid(
            QWeather.#alertCities,
            cache => {
                QWeather.#alertCities = cache;
            },
            3,
        );
        const city = Object.values(grid?.grid ?? {})
            .flat()
            .find(item => item?.id === id && item.iso === "CN");
        if (!Number.isFinite(city?.latitude) || !Number.isFinite(city?.longitude)) {
            Console.warn("WeatherAlerts.cityFallback", { reason: "city-unavailable" });
            return;
        }
        return city;
    }

    async #cityAlerts(identifier, language) {
        const city = await QWeather.alertCity(identifier, language);
        if (!city) return;
        const id = city.id;
        const response = await fetch({
            url: `${this.endpoint}/weatheralert/v1/current/${city.latitude}/${city.longitude}?lang=zh-hans`,
            headers: { ...this.headers, Accept: "application/json" },
            timeout: 4,
        });
        if (!response.ok || !response.body?.trim().startsWith("{")) {
            Console.warn("WeatherAlerts.cityFallback", { status: response.status, reason: "api-unavailable" });
            return;
        }
        const body = JSON.parse(response.body);
        const alerts = [];
        for (const item of Array.isArray(body?.alerts) ? body.alerts : []) {
            const time = Date.parse(item?.issuedTime);
            const headline = typeof item?.headline === "string" && item.headline.trim();
            const message = typeof item?.description === "string" && item.description.trim();
            if (!Number.isFinite(time) || !headline || !message) continue;
            const { eventName, source } = QWeather.#ParseWeatherAlertPageHeadline(headline);
            const color = QWeather.#NormalizeWeatherAlertColor(item.color, headline);
            const severity = QWeather.#WeatherAlertSeverityFromColor(color);
            if (severity === "unknown" || (item.severity && String(item.severity).toLowerCase() !== severity)) continue;
            const cancelled = /^cancel(?:led|ed)?$/i.test(item.messageType?.code ?? item.messageType) || isWeatherAlertCancellationText(headline, message);
            const issuedTime = new Date(time).toISOString();
            alerts.push({
                description: headline,
                eventName,
                message,
                source: item.senderName || source || "QWeather",
                areaId: id,
                areaIdFromPage: true,
                areaName: item.areaName || city.name,
                issuedTime,
                ...(/T\d{2}:\d{2}(?:Z|[+-]\d{2}:?\d{2})$/i.test(item.issuedTime) ? { issuedTimePrecision: "minute" } : {}),
                reportedAt: issuedTime,
                severity,
                urgency: cancelled ? "past" : QWeather.#WeatherAlertUrgencyFromColor(color),
                guidelines: typeof item.instruction === "string" ? item.instruction.split(/\r?\n/).filter(Boolean) : [],
            });
        }
        Console.info("WeatherAlerts.cityFallback", { status: response.status, count: alerts.length });
        return { alerts, areaName: city.name, source: "QWeather" };
    }

    /** Fetch a QWeather page referenced by Apple and normalize its alert data. */
    async WeatherAlertWeb(url, requestHeaders = {}, language = this.weatherKitLanguage) {
        Console.debug("☑️ WeatherAlertWeb");
        const identifier = QWeather.ParseWeatherAlertPageURL(url);
        if (!identifier) {
            Console.debug("✅ WeatherAlertWeb", "Unsupported URL");
            return undefined;
        }
        const weatherKitLanguage = String(language ?? "").trim() || this.weatherKitLanguage;

        const failedWeatherAlerts = {
            alerts: [],
            areaName: "",
            source: "QWeather",
            attributionUrl: String(url),
            detailsUrl: QWeather.BuildAppleAlertDetailsURL(identifier, weatherKitLanguage),
            identifier,
        };
        try {
            const page = await QWeather.FetchWeatherAlertPage(identifier, weatherKitLanguage, requestHeaders);
            if (page.upstreamStatus !== 403) return { ...failedWeatherAlerts, ...page };
            const fallback = await this.#cityAlerts(identifier, weatherKitLanguage).catch(() => undefined);
            return { ...failedWeatherAlerts, ...(fallback?.alerts?.length ? fallback : page) };
        } catch (error) {
            const reason = error?.cause?.code || error?.cause?.message || error?.message || String(error);
            Console.warn("WeatherAlertWeb", `unavailable: ${reason}`);
            return failedWeatherAlerts;
        } finally {
            Console.debug("✅ WeatherAlertWeb");
        }
    }

    async WeatherNow() {
        Console.debug("☑️ WeatherNow");
        const request = {
            url: `${this.endpoint}/v7/weather/now?location=${this.longitude},${this.latitude}`,
            headers: this.headers,
        };
        let currentWeather;
        try {
            const body = await fetch(request).then(response => JSON.parse(response?.body ?? "{}"));
            switch (body?.code) {
                case "200": {
                    const timeStamp = (Date.now() / 1000) | 0;
                    currentWeather = {
                        metadata: {
                            attributionUrl: body?.fxLink,
                            expireTime: timeStamp + Weather.ExpirationInterval,
                            language: "zh-CN", // `${this.language}-${this.country}`,
                            latitude: this.latitude,
                            longitude: this.longitude,

                            providerName: "和风天气",
                            readTime: timeStamp,
                            reportedTime: (new Date(body?.now?.pubTime).getTime() / 1000) | 0,
                            temporarilyUnavailable: false,
                            sourceType: "STATION",
                        },
                        cloudCover: Number.parseInt(body?.now?.cloud, 10),
                        ...Weather.ConvertWeatherCodeField(body?.now?.text),
                        humidity: Number.parseInt(body?.now?.humidity, 10),
                        perceivedPrecipitationIntensity: Number.parseFloat(body?.now?.precip),
                        pressure: Number.parseFloat(body?.now?.pressure),
                        temperature: Number.parseFloat(body?.now?.temp),
                        temperatureApparent: Number.parseFloat(body?.now?.feelsLike),
                        temperatureDewPoint: Number.parseFloat(body?.now?.dew),
                        visibility: Number.parseFloat(body?.now?.vis) * 1000,
                        windDirection: Number.parseInt(body?.now?.wind360, 10),
                        windSpeed: Number.parseFloat(body?.now?.windSpeed),
                    };
                    break;
                }
                case "204":
                case "400":
                case "401":
                case "402":
                case "403":
                case "404":
                case "429":
                case "500":
                case undefined:
                    throw Error(body?.code);
            }
        } catch (error) {
            Console.error(`WeatherNow: ${error}`);
        } finally {
            //Console.debug(`currentWeather: ${JSON.stringify(currentWeather, null, 2)}`);
            Console.debug("✅ WeatherNow");
        }
        return currentWeather;
    }

    async #AirQualityCurrent() {
        Console.debug("☑️ AirQualityCurrent");

        if (!this.#cache.airQualityCurrentPromise) {
            const request = {
                url: `${this.endpoint}/airquality/v1/current/${this.latitude}/${this.longitude}`,
                headers: this.headers,
            };
            this.#cache.airQualityCurrentPromise = fetch(request)
                .then(response => JSON.parse(response?.body ?? "{}"))
                .then(body => {
                    if (body?.error === undefined) {
                        return body;
                    }
                    throw Error(JSON.stringify(body?.error, null, 2));
                })
                .catch(error => {
                    Console.error(`AirQualityCurrent: ${error}`);
                    this.#cache.airQualityCurrentPromise = null;
                    return {};
                });
        } else {
            Console.debug("✅ AirQualityCurrent", "Using cache promise");
        }
        return this.#cache.airQualityCurrentPromise;
    }

    async Minutely() {
        Console.debug("☑️ Minutely");
        // 判断可用性：当前数据源不支持这个国家/地区
        if (!this.#Config.Availability.Minutely.includes(this.country)) {
            Console.warn("Minutely", `Unsupported country: ${this.country}`);
            return;
        }

        const request = {
            url: `${this.endpoint}/v7/minutely/5m?location=${this.longitude},${this.latitude}`,
            headers: this.headers,
        };
        let forecastNextHour;
        try {
            const body = await fetch(request).then(response => JSON.parse(response?.body ?? "{}"));
            switch (body?.code) {
                case "200": {
                    const timeStamp = (Date.now() / 1000) | 0;
                    const reportedTime = Math.trunc(Date.parse(body?.updateTime) / 1000);
                    const minutes = body.minutely;
                    if (
                        !Number.isFinite(reportedTime) ||
                        !Array.isArray(minutes) ||
                        !minutes.length ||
                        minutes.some(minute => {
                            const value = minute?.precip;
                            return (typeof value !== "number" && typeof value !== "string") || String(value).trim() === "" || !Number.isFinite(Number(value)) || Number(value) < 0 || !Number.isFinite(Date.parse(minute?.fxTime));
                        })
                    ) {
                        throw new TypeError("Invalid minutely precipitation series or timestamps");
                    }
                    let minuteStemp = new Date(body?.updateTime).setSeconds(0, 0);
                    minuteStemp = minuteStemp.valueOf() / 1000;
                    forecastNextHour = {
                        metadata: {
                            attributionUrl: body?.fxLink,
                            expireTime: timeStamp + ForecastNextHour.ExpirationInterval,
                            language: "zh-CN", // `${this.language}-${this.country}`, // body?.lang,
                            latitude: this.latitude,
                            longitude: this.longitude,

                            providerName: "和风天气",
                            readTime: timeStamp,
                            reportedTime,
                            temporarilyUnavailable: false,
                            sourceType: "MODELED",
                        },
                        condition: [],
                        forecastEnd: 0,
                        forecastStart: minuteStemp,
                        minutes: body?.minutely
                            ?.map((minutely, _index) => {
                                const minute = {
                                    perceivedPrecipitationIntensity: 0,
                                    precipitationChance: 0,
                                    precipitationIntensity: Number(minutely.precip) * 12,
                                    startTime: Math.trunc(new Date(minutely.fxTime).getTime() / 1000),
                                };
                                let minutes = [{ ...minute }, { ...minute }, { ...minute }, { ...minute }, { ...minute }];
                                minutes = minutes.map((minute, index) => {
                                    minute.startTime = minute.startTime + index * 60;
                                    return minute;
                                });
                                return minutes;
                            })
                            .flat(Number.POSITIVE_INFINITY),
                        summary: [],
                    };
                    forecastNextHour.minutes.length = Math.min(85, forecastNextHour.minutes.length);
                    forecastNextHour.forecastEnd = minuteStemp + 60 * forecastNextHour.minutes.length;
                    forecastNextHour.minutes = ForecastNextHour.Minute(forecastNextHour.minutes, body?.summary, "mmph");
                    forecastNextHour.summary = ForecastNextHour.Summary(forecastNextHour.minutes);
                    forecastNextHour.condition = ForecastNextHour.Condition(forecastNextHour.summary, forecastNextHour.metadata.readTime);
                    break;
                }
                case "204":
                case "400":
                case "401":
                case "402":
                case "403":
                case "404":
                case "429":
                case "500":
                case undefined:
                    throw Error(body?.code);
            }
        } catch (error) {
            Console.error(`Minutely: ${error}`);
            forecastNextHour = undefined;
        } finally {
            //Console.debug(`forecastNextHour: ${JSON.stringify(forecastNextHour, null, 2)}`);
            Console.debug("✅ Minutely");
        }
        return forecastNextHour;
    }

    async Hourly(hours = 168) {
        Console.debug("☑️ Hourly", `host: ${this.host}`);
        const request = {
            url: `${this.endpoint}/v7/weather/${hours}h?location=${this.longitude},${this.latitude}`,
            headers: this.headers,
        };
        let forecastHourly;
        try {
            const body = await fetch(request).then(response => JSON.parse(response?.body ?? "{}"));
            switch (body?.code) {
                case "200": {
                    const timeStamp = (Date.now() / 1000) | 0;
                    forecastHourly = {
                        metadata: {
                            attributionUrl: body?.fxLink,
                            expireTime: timeStamp + Weather.ExpirationInterval,
                            language: "zh-CN", // `${this.language}-${this.country}`, // body?.lang,
                            latitude: this.latitude,
                            longitude: this.longitude,

                            providerName: "和风天气",
                            readTime: timeStamp,
                            reportedTime: Math.trunc(new Date(body?.updateTime).getTime() / 1000),
                            temporarilyUnavailable: false,
                            sourceType: "STATION",
                        },
                        hours: body?.hourly?.map(hourly => {
                            return {
                                cloudCover: Number.parseInt(hourly?.cloud, 10),
                                // cloudCoverHighAltPct: 0, // Not given
                                // cloudCoverLowAltPct: 0, // Not given
                                // cloudCoverMidAltPct: 0, // Not given
                                ...Weather.ConvertWeatherCodeField(hourly?.text),
                                // daylight: false, // Not given
                                forecastStart: (new Date(hourly?.fxTime).getTime() / 1000) | 0,
                                humidity: Number.parseInt(hourly?.humidity, 10),
                                // perceivedPrecipitationIntensity: "", // Not given
                                precipitationAmount: Number.parseFloat(hourly?.precip),
                                precipitationChance: Number.parseInt(hourly?.pop, 10),
                                precipitationIntensity: Number.parseInt(hourly?.precip, 10),
                                // precipitationType: "", // Not given
                                pressure: Number.parseFloat(hourly?.pressure),
                                // pressureTrend: "", // Not given
                                // snowfallAmount: 0, // Not given
                                // snowfallIntensity: 0, // Not given
                                temperature: Number.parseFloat(hourly?.temp),
                                // temperatureApparent: 0, // Not given
                                temperatureDewPoint: Number.parseFloat(hourly?.dew),
                                // uvIndex: 0, // Not given
                                // visibility: 0, // Not given
                                windDirection: Number.parseInt(hourly?.wind360, 10),
                                // windGust: 0, // Not given
                                windSpeed: Number.parseFloat(hourly?.windSpeed),
                            };
                        }),
                    };
                    break;
                }
                case "204":
                case "400":
                case "401":
                case "402":
                case "403":
                case "404":
                case "429":
                case "500":
                case undefined:
                    throw Error(body?.code);
            }
        } catch (error) {
            Console.error(`Hourly: ${error}`);
        } finally {
            //Console.debug(`airQuality: ${JSON.stringify(forecastHourly, null, 2)}`);
            Console.debug("✅ Hourly");
        }
        return forecastHourly;
    }

    async Daily(days = 10) {
        Console.debug("☑️ Daily", `host: ${this.host}`);
        const request = {
            url: `${this.endpoint}/v7/weather/${days}d?location=${this.longitude},${this.latitude}`,
            headers: this.headers,
        };
        let forecastDaily;
        try {
            const body = await fetch(request).then(response => JSON.parse(response?.body ?? "{}"));
            switch (body?.code) {
                case "200": {
                    const timeStamp = (Date.now() / 1000) | 0;
                    const reportedTime = new Date(body?.updateTime);
                    const metadata = {
                        attributionUrl: body?.fxLink,
                        expireTime: timeStamp + Weather.ExpirationInterval,
                        language: "zh-CN", // `${this.language}-${this.country}`, // body?.lang,
                        latitude: this.latitude,
                        longitude: this.longitude,

                        providerName: "和风天气",
                        readTime: timeStamp,
                        reportedTime: Math.trunc(reportedTime.getTime() / 1000),
                        temporarilyUnavailable: false,
                        sourceType: "STATION",
                    };
                    const timezoneOffset = body.updateTime?.match(/(?:[+-]\d{2}:\d{2}|Z)$/)?.[0] ?? "+08:00";
                    forecastDaily = {
                        metadata: metadata,
                        days: body?.daily?.map(daily => {
                            // 日预报按当地午夜与 Apple 对齐，托管服务器可以运行在 UTC。
                            const timeStamp = this.#ConvertTimeStamp(daily?.fxDate, "00:00", timezoneOffset);
                            return {
                                forecastStart: timeStamp,
                                forecastEnd: timeStamp + 24 * 3600, // 24 hours
                                // conditionCode: Weather.ConvertWeatherCode(daily?.textDay), // Not given (用白天数据代替)
                                // humidity 用一整天的数据代替
                                // humidityMax: daily?.humidity, // Not Accurate
                                // humidityMin: daily?.humidity, // Not Accurate
                                maxUvIndex: Number.parseInt(daily?.uvIndex, 10),
                                moonPhase: Weather.ConvertMoonPhase(daily?.moonPhase),
                                moonrise: this.#ConvertTimeStamp(daily?.fxDate, daily?.moonrise, timezoneOffset),
                                moonset: this.#ConvertTimeStamp(daily?.fxDate, daily?.moonset, timezoneOffset),
                                // QWeather does not provide WeatherKit's paired by-type totals.
                                // Keep Apple's scalar/by-type amount pair atomic during the merge.
                                // precipitationAmountByType: [], // Not given
                                // precipitationChance: 0, // Not given
                                // precipitationType: "", // Not given
                                // snowfallAmount: 0, // Not given
                                // solarMidnight: 0, // Not given
                                // solarNoon: 0, // Not given
                                sunrise: this.#ConvertTimeStamp(daily?.fxDate, daily?.sunrise, timezoneOffset),
                                // sunriseAstronomical: 0, // Not given
                                // sunriseCivil: 0, // Not given
                                // sunriseNautical: 0, // Not given
                                sunset: this.#ConvertTimeStamp(daily?.fxDate, daily?.sunset, timezoneOffset),
                                // sunsetAstronomical: 0, // Not given
                                // sunsetCivil: 0, // Not given
                                // sunsetNautical: 0, // Not given
                                temperatureMax: Number.parseFloat(daily?.tempMax),
                                // temperatureMaxTime: 0, // Not given
                                temperatureMin: Number.parseFloat(daily?.tempMin),
                                // temperatureMinTime: 0, // Not given
                                // visibilityMax: 0, // Not given
                                // visibilityMin: 0, // Not given
                                // windGustSpeedMax: 0, // Not given
                                windSpeedAvg: (Number.parseFloat(daily?.windSpeedDay) * 7 + Number.parseFloat(daily?.windSpeedNight) * 17) / 24, // 加权平均：白天7小时，晚上17小时
                                // windSpeedMax: 0, // Not given
                                daytimeForecast: {
                                    forecastStart: timeStamp + 7 * 3600, // 7 hours
                                    forecastEnd: timeStamp + 7 * 3600 + 12 * 3600, // 7 + 12 hours
                                    // cloudCover: 0, // Not given
                                    // cloudCoverHighAltPct: 0, // Not given
                                    // cloudCoverLowAltPct: 0, // Not given
                                    // cloudCoverMidAltPct: 0, // Not given
                                    ...Weather.ConvertWeatherCodeField(daily?.textDay),
                                    // humidity 用一整天的数据代替
                                    // humidityMax: daily?.humidity, // Not Accurate
                                    // humidityMin: daily?.humidity, // Not Accurate
                                    // The daily total cannot be reused as a daytime-only accumulated amount.
                                    // precipitationAmountByType: [], // Not given
                                    // precipitationChance: 0, // Not given
                                    // precipitationType: "", // Not given
                                    // snowfallAmount: 0, // Not given
                                    // temperatureMax: 0, // Not given
                                    // temperatureMin: 0, // Not given
                                    // visibility 用一整天的数据代替
                                    // visibilityMax: 0, // Not given
                                    // visibilityMin: 0, // Not given
                                    windDirection: Number.parseInt(daily?.wind360Day, 10),
                                    // windGustSpeedMax: 0, // Not given
                                    windSpeed: Number.parseFloat(daily?.windSpeedDay),
                                    // windSpeedMax: 0, // Not given
                                },
                                overnightForecast: {
                                    forecastStart: timeStamp + 19 * 3600, // 19 hours
                                    forecastEnd: timeStamp + 19 * 3600 + 12 * 3600, // 19 + 12 hours
                                    // cloudCover: 0, // Not given
                                    // cloudCoverHighAltPct: 0, // Not given
                                    // cloudCoverLowAltPct: 0, // Not given
                                    // cloudCoverMidAltPct: 0, // Not given
                                    ...Weather.ConvertWeatherCodeField(daily?.textNight),
                                    // humidity 用一整天的数据代替
                                    // humidityMax: daily?.humidity, // Not Accurate
                                    // humidityMin: daily?.humidity, // Not Accurate
                                    // The daily total cannot be reused as an overnight-only accumulated amount.
                                    // precipitationAmountByType: [], // Not given
                                    // precipitationChance: 0, // Not given
                                    // precipitationType: "", // Not given
                                    // snowfallAmount: 0, // Not given
                                    // temperatureMax: 0, // Not given
                                    // temperatureMin: 0, // Not given
                                    // visibility 用一整天的数据代替
                                    // visibilityMax: 0, // Not given
                                    // visibilityMin: 0, // Not given
                                    windDirection: Number.parseInt(daily?.wind360Night, 10),
                                    // windGustSpeedMax: 0, // Not given
                                    windSpeed: Number.parseFloat(daily?.windSpeedNight),
                                    // windSpeedMax: 0, // Not given
                                },
                            };
                        }),
                    };
                    break;
                }
                case "204":
                case "400":
                case "401":
                case "402":
                case "403":
                case "404":
                case "429":
                case "500":
                case undefined:
                    throw Error(body?.code);
            }
        } catch (error) {
            Console.error(`Daily: ${error}`);
        } finally {
            //Console.debug(`airQuality: ${JSON.stringify(forecastDaily, null, 2)}`);
            Console.debug("✅ Daily");
        }
        return forecastDaily;
    }

    async #HistoricalAir(locationID = new Number(), date) {
        if (!date) {
            const d = new Date(Date.now() - 86400000);
            date = d.getFullYear() + String(d.getMonth() + 1).padStart(2, "0") + String(d.getDate()).padStart(2, "0");
        }
        Console.debug("☑️ HistoricalAir", `locationID: ${locationID}`, `date: ${date}`);
        const request = {
            url: `${this.endpoint}/v7/historical/air?location=${locationID}&date=${date}`,
            headers: this.headers,
        };
        try {
            const body = await fetch(request).then(response => JSON.parse(response?.body ?? "{}"));
            switch (body?.code) {
                case "200": {
                    return body;
                }
                case "204":
                case "400":
                case "401":
                case "402":
                case "403":
                case "404":
                case "429":
                case "500":
                case undefined:
                    throw Error(body?.code);
            }
        } catch (error) {
            Console.error(`HistoricalAir: ${error}`);
        } finally {
            //Console.debug(`airQuality: ${JSON.stringify(airQuality, null, 2)}`);
            Console.debug("✅ HistoricalAir");
        }
        return {};
    }

    #Metadata(attributionUrl = `https://www.qweather.com/`, sourceType = "MODELED", temporarilyUnavailable = false) {
        const timeStamp = Math.trunc(Date.now() / 1000);
        return {
            longitude: this.longitude,
            providerName: "和风天气",

            reportedTime: timeStamp,
            latitude: this.latitude,
            expireTime: timeStamp + Weather.ExpirationInterval,
            attributionUrl,
            temporarilyUnavailable,
            readTime: timeStamp,
            sourceType,
        };
    }

    /**
     * 创建 WeatherKit 格式污染物对象（airquality/v1/current 数据源）。
     * @link https://dev.qweather.com/docs/airquality/
     * @param {Array<{
     *   code: string,
     *   concentration: { value: number, unit: string },
     *   subIndexes?: Array<{ code: string, aqi: number }>
     * }>} pollutantsObj - 原始污染物数组。
     * @param {string} [scaleCode] - 目标指数口径 code（如 cn-mee / us-epa）。
     * @returns {Array<{
     *   pollutantType: string,
     *   amount: number,
     *   units: string,
     *   index?: number
     * }>} 转换后的污染物数组。
     */
    #CreatePollutants(pollutantsObj, scaleCode) {
        Console.debug("☑️ CreatePollutants");
        Console.debug("pollutantsObj:", pollutantsObj);

        // TODO: what is ppmC? https://dev.qweather.com/docs/resource/air-info/#pollutants
        const pollutants = pollutantsObj
            .filter(pollutant => pollutant.concentration.unit !== "ppmC")
            .map(({ code, concentration, subIndexes = [] }) => {
                const { value, unit } = concentration;
                const normalizedUnit = unit.replace("³", "3");
                const pollutantType = this.#Config.Pollutants[code];
                const indexObj = subIndexes.find(subIndex => subIndex.code === scaleCode);
                if (scaleCode && !indexObj) Console.warn("CreatePollutants", `No index for ${pollutantType} was found for required scale`);

                const friendlyUnits = AirQuality.Config.Units.Friendly;
                const { ugm3, mgm3, ppb, ppm } = AirQuality.Config.Units.WeatherKit;
                switch (normalizedUnit) {
                    case friendlyUnits.MILLIGRAMS_PER_CUBIC_METER:
                        return { pollutantType, amount: AirQuality.ConvertUnit(value, mgm3, ugm3), units: ugm3, index: scaleCode ? (indexObj?.aqi ?? -1) : undefined };
                    case friendlyUnits.PARTS_PER_MILLION:
                        return { pollutantType, amount: AirQuality.ConvertUnit(value, ppm, ppb), units: ppb, index: scaleCode ? (indexObj?.aqi ?? -1) : undefined };
                    default:
                        return { pollutantType, amount: value, units: this.#Config.Units[normalizedUnit], index: scaleCode ? (indexObj?.aqi ?? -1) : undefined };
                }
            });

        Console.debug("✅ CreatePollutants");
        return pollutants;
    }

    /**
     * 创建 WeatherKit 格式污染物对象（v7/air/now 与 historical/air 数据源）。
     * @link https://dev.qweather.com/docs/resource/unit/
     * @param {Object} pollutantsObj - v7 接口返回的污染物键值对象。
     * @returns {Array<{amount: number, pollutantType: string, units: string}>} 转换后的污染物数组。
     */
    #CreatePollutantsV7(pollutantsObj) {
        Console.debug("☑️ CreatePollutantsV7");
        Console.debug("pollutantsObj:", pollutantsObj);

        const { mgm3, ugm3 } = AirQuality.Config.Units.WeatherKit;
        const pollutants = Object.entries(pollutantsObj)
            .map(([name, amount]) => {
                const parsedAmount = Number.parseFloat(amount);
                switch (name) {
                    case "co":
                        return {
                            amount: AirQuality.ConvertUnit(parsedAmount ?? -1, mgm3, ugm3),
                            pollutantType: this.#Config.Pollutants[name],
                            units: ugm3,
                        };
                    case "no":
                    case "no2":
                    case "so2":
                    case "o3":
                    case "nox":
                    case "pm25":
                    case "pm10":
                        return {
                            amount: parsedAmount ?? -1,
                            pollutantType: this.#Config.Pollutants[name],
                            units: ugm3,
                        };
                    default:
                        return null;
                }
            })
            .filter(Boolean);

        Console.debug("✅ CreatePollutantsV7");
        return pollutants;
    }

    async CurrentAirQuality(forcePrimaryPollutant = true) {
        // 判断可用性：当前数据源不支持这个国家/地区
        if (!this.#Config.Availability.AirQuality.includes(this.country)) {
            Console.warn("CurrentAirQuality", `Unsupported country: ${this.country}`);
            return {
                metadata: this.#Metadata(`https://www.qweather.com/air/a/${this.latitude},${this.longitude}?from=AppleWeatherService`, undefined, true),
                pollutants: [],
                previousDayComparison: AirQuality.Config.CompareCategoryIndexes.UNKNOWN,
            };
        }

        const findSupportedIndex = indexes => {
            Console.debug("☑️ findSupportedIndex");

            const supportedCodes = ["cn-mee", "cn-mee-1h", "eu-eea", "us-epa", "us-epa-nc"];
            for (const index of indexes) {
                if (supportedCodes.includes(index.code)) {
                    Console.debug("✅ indexCodeToScale", `index.code: ${index.code}`);
                    return index;
                }
            }

            return {};
        };

        const indexCodeToScale = code => {
            Console.debug("☑️ indexCodeToScale", `code: ${code}`);

            const { HJ6332012, EPA_NowCast, EU_EAQI } = AirQuality.Config.Scales;
            switch (code) {
                // We don't need calcualtion so they are same
                case "cn-mee":
                case "cn-mee-1h":
                    Console.debug("✅ indexCodeToScale", "HJ6332012");
                    return HJ6332012;
                case "us-epa":
                case "us-epa-nc":
                    Console.debug("✅ indexCodeToScale", "EPA_NowCast");
                    return EPA_NowCast;
                case "eu-eea":
                    Console.debug("✅ indexCodeToScale", "EU_EAQI");
                    return EU_EAQI;
                default:
                    Console.error("indexCodeToScale", "不支持的code");
                    return {};
            }
        };

        Console.debug("☑️ CurrentAirQuality");
        const airQualityCurrent = await this.#AirQualityCurrent();
        if (!Array.isArray(airQualityCurrent.pollutants)) {
            Console.error("AirQuality", "Failed to get current air quality data.");
            return {
                metadata: this.#Metadata(
                    // TODO: &lang=zh
                    `https://www.qweather.com/air/a/${this.latitude},${this.longitude}?from=AppleWeatherService`,
                    undefined,
                    true,
                ),
                pollutants: [],
                previousDayComparison: AirQuality.Config.CompareCategoryIndexes.UNKNOWN,
            };
        }

        const supportedIndex = findSupportedIndex(airQualityCurrent.indexes);
        const scale = indexCodeToScale(supportedIndex?.code);

        const particularAirQuality = {
            metadata: this.#Metadata(
                // TODO: &lang=zh
                `https://www.qweather.com/air/a/${this.latitude},${this.longitude}?from=AppleWeatherService`,
            ),
            pollutants: this.#CreatePollutants(airQualityCurrent.pollutants, supportedIndex?.code),
            previousDayComparison: AirQuality.Config.CompareCategoryIndexes.UNKNOWN,
        };

        if (!supportedIndex?.code || !scale?.categories) {
            Console.error("AirQuality", "No supported index found", `airQualityCurrent.indexes[].code = ${JSON.stringify(airQualityCurrent.indexes?.map(({ code }) => code))}`);
            return {
                ...particularAirQuality,
                index: -1,
                isSignificant: false,
                categoryIndex: -1,
                primaryPollutant: "NOT_AVAILABLE",
                scale: AirQuality.ToWeatherKitScale(AirQuality.Config.Scales.HJ6332012.weatherKitScale),
            };
        }

        const index = Number(supportedIndex.aqi);
        const suppliedCategoryIndex = Number.parseInt(supportedIndex.level, 10);
        const categoryIndex = Number.isFinite(suppliedCategoryIndex) && suppliedCategoryIndex > 0 ? suppliedCategoryIndex : AirQuality.CategoryIndex(index, scale.categories);
        const apiPrimaryPollutant = this.#Config.Pollutants[supportedIndex.primaryPollutant?.code] || "NOT_AVAILABLE";
        Console.debug(`apiPrimaryPollutant: ${apiPrimaryPollutant}`);

        if (!forcePrimaryPollutant && apiPrimaryPollutant === "NOT_AVAILABLE") {
            Console.info("CurrentAirQuality", "Max index of pollutants is <= 50, primaryPollutant will be NOT_AVAILABLE.");
        }

        const airQuality = {
            metadata: this.#Metadata(
                // TODO: &lang=zh
                `https://www.qweather.com/air/a/${this.latitude},${this.longitude}?from=AppleWeatherService`,
            ),
            categoryIndex,
            index,
            isSignificant: categoryIndex >= scale.categories.significantIndex,
            ...particularAirQuality,
            primaryPollutant: apiPrimaryPollutant,
            scale: AirQuality.ToWeatherKitScale(scale.weatherKitScale),
        };

        if (airQuality.primaryPollutant === "NOT_AVAILABLE") {
            const calculatedPrimaryPollutant = AirQuality.PrimaryPollutant(particularAirQuality.pollutants, scale.categories);
            const isNotAvailable = !forcePrimaryPollutant && calculatedPrimaryPollutant.index <= 50;
            if (isNotAvailable) {
                Console.info("CurrentAirQuality", `Max index of pollutants ${calculatedPrimaryPollutant.pollutantType} = ${calculatedPrimaryPollutant.index} is <= 50, primaryPollutant will be set to NOT_AVAILABLE.`);
            }
            if (!isNotAvailable) airQuality.primaryPollutant = calculatedPrimaryPollutant.pollutantType;
        }

        Console.debug("✅ CurrentAirQuality");
        return airQuality;
    }

    async prefetchYesterdayAirQuality(locationInfo) {
        Console.debug("☑️ prefetchYesterdayAirQuality");
        if (locationInfo && locationInfo.id && locationInfo.id.length === 9) {
            this.#cache.historicalAir = this.#HistoricalAir(locationInfo.id);
            const result = await this.#cache.historicalAir;
            Console.debug("✅ prefetchYesterdayAirQuality");
            return result;
        }
        Console.warn("prefetchYesterdayAirQuality", "Invalid locationInfo");
        return null;
    }

    async YesterdayAirQuality(locationInfo) {
        Console.debug("☑️ YesterdayAirQuality", "locationInfo:", locationInfo);
        const failedAirQuality = {
            metadata: this.#Metadata(undefined, undefined, true),
            categoryIndex: -1,
            pollutants: [],
        };

        // 判断可用性：当前数据源不支持这个国家/地区
        if (!this.#Config.Availability.AirQuality.includes(this.country)) {
            Console.warn("YesterdayAirQuality", `Unsupported country: ${this.country}`);
            return failedAirQuality;
        }

        // Some locationID at Hong Kong and Macau with length 9 is supported
        if (!locationInfo || locationInfo.iso === "TW" || locationInfo.id.length !== 9) {
            Console.error("YesterdayAirQuality", "Unsupported location");
            return failedAirQuality;
        }

        const historicalAir = await (this.#cache.historicalAir ?? this.#HistoricalAir(locationInfo.id));
        if (!historicalAir.airHourly) {
            Console.error("YesterdayAirQuality", `Failed to get HistoricalAir(${locationInfo.id})`);
            return failedAirQuality;
        }

        const hour = new Date().getHours();
        const categoryIndex = Number.parseInt(historicalAir.airHourly[hour].level, 10);
        const index = Number.parseInt(historicalAir.airHourly[hour].aqi, 10);
        const pollutants = this.#CreatePollutantsV7(historicalAir.airHourly[hour]);
        Console.debug(`hour: ${hour}`, `index: ${index}`);

        Console.debug("✅ YesterdayAirQuality", "pollutants:", pollutants, "categoryIndex:", categoryIndex);
        return {
            metadata: this.#Metadata(historicalAir.fxLink),
            categoryIndex,
            index,
            pollutants,
            primaryPollutant: this.#Config.Pollutants[historicalAir.airHourly[hour].primary] || "NOT_AVAILABLE",
            scale: AirQuality.ToWeatherKitScale(AirQuality.Config.Scales.HJ6332012.weatherKitScale),
        };
    }

    static #NormalizeWeatherAlertColor(color, ...descriptions) {
        const supportedCodes = new Set(["white", "gray", "green", "blue", "yellow", "amber", "orange", "red", "purple", "black"]);
        let code = String(color?.code ?? color ?? "")
            .trim()
            .toLowerCase();
        if (code === "grey") code = "gray";

        if (!supportedCodes.has(code)) {
            const text = descriptions.map(description => String(description ?? "")).join("\n");
            const chineseMatch = text.match(/(琥珀|[白灰绿綠蓝藍黄黃橙红紅紫黑])色\s*(?:预警|預警|警报|警報|警示)/);
            const chineseCodes = {
                白: "white",
                灰: "gray",
                绿: "green",
                綠: "green",
                蓝: "blue",
                藍: "blue",
                黄: "yellow",
                黃: "yellow",
                琥珀: "amber",
                橙: "orange",
                红: "red",
                紅: "red",
                紫: "purple",
                黑: "black",
            };
            code = chineseCodes[chineseMatch?.[1]];

            if (!code) {
                const englishMatch = text.match(/\b(white|gr[ae]y|green|blue|yellow|amber|orange|red|purple|black)\b(?=.{0,30}\b(?:alert|warning)\b)/i);
                code = englishMatch?.[1]?.toLowerCase();
                if (code === "grey") code = "gray";
            }
        }

        return supportedCodes.has(code) ? code : undefined;
    }

    static #DecodeWeatherAlertPageHTML(value) {
        const namedEntities = {
            amp: "&",
            apos: "'",
            gt: ">",
            lt: "<",
            nbsp: " ",
            quot: '"',
        };
        const decodeCodePoint = (match, value, radix) => {
            const codePoint = Number.parseInt(value, radix);
            return Number.isInteger(codePoint) && codePoint >= 0 && codePoint <= 0x10ffff ? String.fromCodePoint(codePoint) : match;
        };
        return String(value ?? "")
            .replace(/<br\s*\/?\s*>/gi, "\n")
            .replace(/<[^>]*>/g, "")
            .replace(/&#(\d+);/g, (match, number) => decodeCodePoint(match, number, 10))
            .replace(/&#x([0-9a-f]+);/gi, (match, number) => decodeCodePoint(match, number, 16))
            .replace(/&(amp|apos|gt|lt|nbsp|quot);/gi, (match, name) => namedEntities[name.toLowerCase()] ?? match)
            .replace(/\r/g, "")
            .replace(/[ \t]+\n/g, "\n")
            .replace(/\n[ \t]+/g, "\n")
            .replace(/[ \t]{2,}/g, " ")
            .replace(/\n{3,}/g, "\n\n")
            .trim();
    }

    static #FirstWeatherAlertPageMatch(source, pattern, fallback = "") {
        const match = String(source ?? "").match(pattern);
        return match ? QWeather.#DecodeWeatherAlertPageHTML(match[1]) : fallback;
    }

    static #ParseWeatherAlertPageHeadline(description) {
        const title = String(description ?? "").trim();
        const chinese = title.match(/^(.+?)(?:发布|發布|更新|变更|變更|解除|取消|撤销|撤消)\s*[:：]?\s*(.+)$/);
        if (chinese?.[1] && chinese?.[2]) return { eventName: chinese[2].trim(), source: chinese[1].trim() };

        const cap = title.match(/^(.+?)\s+issued\b[\s\S]*\s+by\s+(.+)$/i);
        if (cap?.[1] && cap?.[2]) return { eventName: cap[1].trim(), source: cap[2].trim() };

        const issued = title.match(/^(.+?)\s+issued\b\s*[:：]?\s*(.+)$/i);
        if (issued?.[1] && issued?.[2]) {
            const context = issued[2].trim();
            const capContext = /^(?:for\b|\d{1,2}[/:.-]|\p{L}+\s+(?:\d{1,2}\b|at\b|until\b))/iu.test(context);
            return capContext ? { eventName: issued[1].trim(), source: "" } : { eventName: context, source: issued[1].trim() };
        }

        const issues = title.match(/^(.+?)\s+issues?\b\s*[:：]?\s*(.+)$/i);
        if (issues?.[1] && issues?.[2]) return { eventName: issues[2].trim(), source: issues[1].trim() };
        return { eventName: title, source: "" };
    }

    static #WeatherAlertSeverityFromColor(colorCode) {
        return (
            {
                white: "minor",
                gray: "minor",
                green: "minor",
                blue: "minor",
                yellow: "moderate",
                amber: "moderate",
                orange: "severe",
                red: "extreme",
                purple: "extreme",
                black: "extreme",
            }[colorCode] || "unknown"
        );
    }

    static #WeatherAlertUrgencyFromColor(colorCode) {
        return (
            {
                white: "future",
                blue: "future",
                yellow: "future",
                orange: "expected",
                red: "immediate",
            }[colorCode] || "unknown"
        );
    }

    #ConvertTimeStamp(fxDate, time, timezoneOffset) {
        if (!time) return undefined;
        const dateTime = `${fxDate}T${time}:00${timezoneOffset}`;
        const seconds = new Date(dateTime).getTime() / 1000;
        return Number.isFinite(seconds) ? Math.trunc(seconds) : undefined;
    }
}
