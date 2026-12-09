import { Builder } from "flatbuffers";
import seedFlatBufferRootOverlay, { inspectOffsetTableRoot, inspectTable } from "../function/flatBufferRootOverlay.mjs";
import { enums, roots, tables } from "../proto/apple/wk3.mjs";
import { Console } from "../utils/index.mjs";

const VECTOR_LIMIT = 8192;
const ITEM_LIMIT = 100_000;
const FLOAT_MAX = 3.4028234663852886e38;
// Shared alert enrichment emits the pinned WK2 names. Translate names, never
// numeric ordinals: WK2 and WK3 use different enum layouts.
const providerEnumAliases = {
    ImportanceType: { HIGHER: "HIGH", LOWER: "LOW" },
    ResponseType: { ALLCLEAR: "ALL_CLEAR" },
};
const scalars = {
    bool: { width: 1, read: "readUint8", write: "Int8", min: 0, max: 1 },
    byte: { width: 1, read: "readInt8", write: "Int8", min: -128, max: 127 },
    ubyte: { width: 1, read: "readUint8", write: "Int8", min: 0, max: 255 },
    ushort: { width: 2, read: "readUint16", write: "Int16", min: 0, max: 65535 },
    uint: { width: 4, read: "readUint32", write: "Int32", min: 0, max: 4294967295 },
    float: { width: 4, read: "readFloat32", write: "Float32", min: -FLOAT_MAX, max: FLOAT_MAX },
};
const fieldsByType = Object.fromEntries(
    Object.entries(tables).map(([type, fields]) => [
        type,
        fields.map(([name, declaration], slot) => {
            const vector = declaration.endsWith("[]");
            const optional = declaration.endsWith("?");
            const fieldType = vector ? declaration.slice(0, -2) : optional ? declaration.slice(0, -1) : declaration;
            const values = enums[fieldType];
            const scalar = scalars[values ? "ubyte" : fieldType];
            return { name, slot, type: fieldType, vector, optional, values, scalar, width: scalar?.width ?? 4 };
        }),
    ]),
);

function readReference(source, position) {
    const offset = source.readUint32(position);
    const target = position + offset;
    if (offset < 4 || target + 4 > source.capacity()) throw new RangeError("WK3 reference outside buffer");
    return target;
}

function readValue(source, position, field, budget) {
    const { type, values, scalar } = field;
    if (!scalar) {
        const target = readReference(source, position);
        if (type !== "string") return readTable(source, target, type, budget);
        const length = source.readUint32(target);
        if (target + 4 + length >= source.capacity() || source.readUint8(target + 4 + length) !== 0) throw new RangeError("Invalid WK3 string");
        return source.__string(position);
    }
    const value = position === undefined ? 0 : source[scalar.read](position);
    if (!Number.isFinite(value) || (values && !Object.hasOwn(values, value))) throw new RangeError(`Invalid WK3 ${type}`);
    if (values) return values[value];
    return type === "bool" ? Boolean(value) : value;
}

function readTable(source, position, type, budget) {
    if (--budget.remaining < 0) throw new RangeError("WK3 product exceeds decoding budget");
    const fields = fieldsByType[type];
    const { objectLength, vtableLength } = inspectTable(source, position, source.position(), source.capacity(), type);
    if ((vtableLength - 4) / 2 > fields.length) throw new RangeError(`Unrecognized WK3 ${type} fields`);
    const data = {};
    for (const field of fields) {
        const { name, slot, optional, vector, scalar, width } = field;
        const offset = source.__offset(position, 4 + 2 * slot);
        if (!offset) {
            if (scalar && !vector && !optional) data[name] = readValue(source, undefined, field, budget);
            continue;
        }
        if (offset < 4 || offset + (vector ? 4 : width) > objectLength) throw new RangeError(`WK3 ${type}.${name} outside table`);
        const address = position + offset;
        if (vector) {
            const target = readReference(source, address);
            const length = source.readUint32(target);
            if (length > VECTOR_LIMIT || target + 4 + length * width > source.capacity()) throw new RangeError(`Invalid WK3 ${type}.${name} vector`);
            data[name] = Array.from({ length }, (_, index) => readValue(source, target + 4 + index * width, field, budget));
        } else {
            data[name] = readValue(source, address, field, budget);
        }
    }
    if (type !== "UUID") return data;
    if (data.bytes?.length !== 16) throw new RangeError("Invalid WK3 UUID");
    const hex = data.bytes.map(byte => byte.toString(16).padStart(2, "0")).join("");
    return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

function writeValue(builder, value, field, budget) {
    const { type, values, scalar } = field;
    if (!scalar) {
        if (type !== "string") return writeTable(builder, value, type, budget);
        if (typeof value !== "string") throw new TypeError("Expected a WK3 string");
        return builder.createString(value);
    }
    if (values) {
        const aliases = providerEnumAliases[type];
        if (aliases && Object.hasOwn(aliases, value)) value = aliases[value];
        value = values.indexOf(value);
    }
    if (type === "bool" && typeof value === "boolean") value = Number(value);
    if (!Number.isFinite(value) || value < scalar.min || value > scalar.max || (type !== "float" && !Number.isInteger(value))) {
        throw new RangeError(`Invalid WK3 ${field.name}`);
    }
    return value;
}

function writeTable(builder, data, type, budget) {
    if (--budget.remaining < 0) throw new RangeError("WK3 product exceeds encoding budget");
    if (type === "UUID" && typeof data === "string") {
        const hex = data.replaceAll("-", "");
        if (!/^[\da-f]{32}$/i.test(hex)) throw new RangeError("Invalid WK3 UUID");
        data = { bytes: Array.from({ length: 16 }, (_, index) => Number.parseInt(hex.slice(index * 2, index * 2 + 2), 16)) };
    }
    if (typeof data !== "object" || data === null || Array.isArray(data)) throw new TypeError(`Expected a WK3 ${type} object`);
    const fields = fieldsByType[type];
    const encodedValues = fields.map(field => {
        let value = data[field.name];
        if (value == null) return undefined;
        // Providers share the scalar REST/WK2 model. Convert only fields whose wire shape changes in WK3.
        if (field.type === "PrecipitationRange" && typeof value === "number") value = { expected: value, minimum: value, maximum: value };
        if (type === "Metadata" && ["latitude", "longitude"].includes(field.name) && typeof value === "string" && value.trim()) value = Number(value);
        if (!field.vector) return writeValue(builder, value, field, budget);
        if (field.values && typeof value === "string") value = [value];
        if (!Array.isArray(value) || value.length > VECTOR_LIMIT) throw new RangeError(`Invalid WK3 ${field.name} vector`);
        const elements = value.map(entry => writeValue(builder, entry, field, budget));
        builder.startVector(field.width, elements.length, field.width);
        const write = field.scalar ? `write${field.scalar.write}` : "addOffset";
        for (let index = elements.length - 1; index >= 0; index--) builder[write](elements[index]);
        return builder.endVector();
    });
    builder.startObject(fields.length);
    for (const field of fields) {
        const value = encodedValues[field.slot];
        if (value === undefined) continue;
        if (field.vector || !field.scalar) builder.addFieldOffset(field.slot, value, 0);
        else builder[`addField${field.scalar.write}`](field.slot, value, field.optional ? null : 0);
    }
    return builder.endObject();
}

export default class WeatherKit3 {
    static supports(name) {
        return Object.hasOwn(roots, name);
    }

    static decodeProducts(source, names) {
        const { presentSlots } = inspectOffsetTableRoot(source, false);
        const positions = new Map(presentSlots.map(({ slot, tablePosition }) => [slot, tablePosition]));
        const products = {};
        const failed = new Set();
        for (const name of names) {
            const [slot, type] = roots[name];
            if (!positions.has(slot)) continue;
            try {
                products[name] = readTable(source, positions.get(slot), type, { remaining: ITEM_LIMIT });
            } catch (error) {
                failed.add(name);
                Console.warn("WeatherKit3.decode", name, error.message);
            }
        }
        return { products, failed };
    }

    static createOverlay(source) {
        const builder = new Builder();
        const overlay = seedFlatBufferRootOverlay(builder, source, { validateProductTables: false });
        const replacements = new Map();
        return {
            replace(name, product) {
                const [slot, type] = roots[name];
                try {
                    replacements.set(slot, product === undefined ? null : writeTable(builder, product, type, { remaining: ITEM_LIMIT }));
                    return true;
                } catch (error) {
                    Console.warn("WeatherKit3.encode", name, error.message);
                    return false;
                }
            },
            finish() {
                if (!replacements.size) return undefined;
                builder.finish(overlay.createRoot(replacements));
                return builder.asUint8Array();
            },
        };
    }
}
