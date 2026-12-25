import assert from "node:assert/strict";
import { Builder, ByteBuffer } from "flatbuffers";
import WeatherKit2 from "../../src/class/WeatherKit2.mjs";
import WeatherKit3 from "../../src/class/WeatherKit3.mjs";

export function appleAlert(version, { page, issued, id, alerts }) {
    const issuedTime = Date.parse(issued) / 1000;
    const product = {
        metadata: { providerName: "Apple", language: "zh-CN" },
        detailsUrl: page,
        alerts: alerts ?? [{ id, description: "极端天气", severity: "MINOR", responses: [], issuedTime, expireTime: issuedTime + 86400, detailsUrl: page }],
    };
    const builder = new Builder();
    if (version === "v2") {
        builder.finish(WeatherKit2.encode(builder, "all", { weatherAlerts: product }));
        return builder.asUint8Array();
    }
    builder.startObject(12);
    builder.finish(builder.endObject());
    const overlay = WeatherKit3.createOverlay(new ByteBuffer(builder.asUint8Array()));
    assert.ok(overlay.replace("weatherAlerts", product));
    return overlay.finish();
}
