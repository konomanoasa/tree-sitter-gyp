import data from "./properties.json" with { type: "json" };
import { mergeRanges } from "./ranges.js";

export const unicodeVersion = data.version;
const { Zs, WS, B, S } = data.properties;
export const expansionSpaces = mergeRanges([...Zs, ...WS, ...B, ...S]);
export const expansionNames = Object.entries(data.expansionNameToCodePoint);
