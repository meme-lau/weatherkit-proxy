import assert from "node:assert/strict";
import test from "node:test";
import AirQuality from "../src/class/AirQuality.mjs";

const ug = "MICROGRAMS_PER_CUBIC_METER",
    ppb = "PARTS_PER_BILLION",
    ppm = "PARTS_PER_MILLION";
const p = (pollutantType, amount, units = ug) => ({ pollutantType, amount, units });
const sample = () => [p("PM2_5", 25), p("PM10", 50), p("OZONE", 100), p("NO2", 25), p("SO2", 40), p("CO", 700)];
const calc = (pollutants, algorithm, options = {}) => AirQuality.Pollutants2AQI({ metadata: { providerName: "test" }, pollutants }, {}, { algorithm, ...options });

test("mixing-ratio conversions do not change with STP conversion factors", () => {
    assert.equal(AirQuality.ConvertUnit(53, ppb, ppb, 1.88, 1.91), 53);
    assert.equal(AirQuality.ConvertUnit(53, ppb, ppb, -1, 1.91), 53);
    assert.equal(AirQuality.ConvertUnit(0.053, ppm, ppb, 1.88, 1.91), 53);
    assert.equal(AirQuality.ConvertUnit(53, ppb, ppm, -1, 1.91), 0.053);
});

test("invalid concentrations are rejected instead of throwing or becoming valid zero", () => {
    for (const value of [Number.NaN, Number.POSITIVE_INFINITY, -1, null, undefined, ""]) assert.equal(AirQuality.ConvertUnit(value, ug, ug), -1);
});

test("draft CN InstantCast assigns AQI zero to the first category", () => {
    const algorithm = "WAQI_InstantCast_CN_25_DRAFT";
    const result = calc([p("PM2_5", 0)], algorithm);
    assert.equal(result.index, 0);
    assert.equal(result.metadata.temporarilyUnavailable, false);
    assert.equal(result.categoryIndex, 1);

    const { categories } = AirQuality.Config.Scales[algorithm];
    assert.equal(AirQuality.CategoryIndex(-1, categories), -1);
    assert.equal(AirQuality.CategoryIndex(50, categories), 1);
    assert.equal(AirQuality.CategoryIndex(51, categories), 2);
});

test("PM10 over-range extrapolation remains continuous at 604 and 605", () => {
    assert.equal(calc([p("PM10", 604)], "WAQI_InstantCast_US", { allowOverRange: true }).index, 500);
    assert.equal(calc([p("PM10", 605)], "WAQI_InstantCast_US", { allowOverRange: true }).index, 501);
    assert.equal(calc([p("PM10", 605)], "WAQI_InstantCast_US", { allowOverRange: false }).index, 500);
});

test("unknown algorithms preserve input data and mark the calculation unavailable", () => {
    const pollutants = sample();
    const result = calc(pollutants, "unsupported-algorithm");
    assert.equal(result.metadata.temporarilyUnavailable, true);
    assert.deepEqual(result.pollutants, pollutants);
    assert.notEqual(result.scale, "UBA");
});

test("AQHI does not treat missing or invalid required pollutants as clean air", () => {
    for (const algorithm of ["CA_AQHI", "HK_AQHI", "CN_DEATH_AQHI", "CN_DEATH_HK_AQHI", "AQHI_Multi_CN", "AQHI_Multi_CN_HK"]) {
        for (const absent of [["NO2"], ["OZONE"], ["PM10", "PM2_5"]]) {
            const result = calc(
                sample().filter(value => !absent.includes(value.pollutantType)),
                algorithm,
            );
            assert.equal(result.metadata.temporarilyUnavailable, true, `${algorithm} missing ${absent}`);
        }
        const invalid = sample().map(value => (value.pollutantType === "NO2" ? { ...value, amount: Number.NaN } : value));
        assert.equal(calc(invalid, algorithm).metadata.temporarilyUnavailable, true, algorithm);
    }
});

test("Canadian AQHI uses ppb gases, preserves input and rounds its scaled risk", () => {
    const pollutants = sample().map(Object.freeze);
    Object.freeze(pollutants);
    assert.equal(calc(pollutants, "CA_AQHI").index, 5);
    for (const [amount, expected] of [
        [0, 1],
        [29.352901364443454, 2],
        [29.58565572211123, 3],
        [126.49928704508866, 11],
    ]) {
        assert.equal(calc([p("NO2", amount, ppb), p("OZONE", 0, ppb), p("PM2_5", 0)], "CA_AQHI").index, expected);
    }
});
