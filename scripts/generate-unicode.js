import { readFileSync, writeFileSync } from "node:fs";
import { mergeRanges } from "../unicode/ranges.js";

const output = new URL("../unicode/properties.json", import.meta.url);
const version = "17.0.0";
const sources = [
  `https://www.unicode.org/Public/${version}/ucd/NameAliases.txt`,
  `https://www.unicode.org/Public/${version}/ucd/UnicodeData.txt`,
];

async function readUcd(source, version) {
  const response = await fetch(source, { signal: AbortSignal.timeout(30_000) });
  if (!response.ok) throw new Error(`${source} returned ${response.status}`);
  const text = await response.text();
  const name = source.split("/").at(-1).slice(0, -4);
  if (name === "UnicodeData") {
    const rows = text.trimEnd().split("\n");
    if (
      !rows[0].startsWith("0000;<control>;") ||
      !rows.at(-1)?.startsWith("10FFFD;<Plane 16 Private Use, Last>;") ||
      rows.some((row) => row.split(";").length !== 15)
    )
      throw new Error(`Invalid or incomplete UCD data from ${source}`);
    return text;
  }
  const header = `# ${name}-${version}.txt`;
  if (!text.startsWith(header) || !/#\s*EOF$/.test(text.trimEnd()))
    throw new Error(`Invalid or incomplete UCD data from ${source}`);
  return text;
}

const check = process.argv[2] === "--check";
if (process.argv.length !== (check ? 3 : 2))
  throw new Error("Usage: node scripts/generate-unicode.js [--check]");

const [aliases, unicodeData] = await Promise.all(
  sources.map((source) => readUcd(source, version)),
);
const properties = { B: [], S: [], WS: [], Zs: [] };
const points = new Set();
const names = new Map();
for (const line of unicodeData.trimEnd().split("\n")) {
  const [value, name, category, , bidi] = line.split(";");
  const keys = [category, bidi].filter((key) => Object.hasOwn(properties, key));
  if (!keys.length && name !== "RIGHT PARENTHESIS") continue;
  const code = Number.parseInt(value, 16);
  for (const key of keys) properties[key].push([code, code]);
  points.add(code);
  if (!name.startsWith("<")) names.set(name, code);
}
for (const key of Object.keys(properties)) {
  properties[key] = mergeRanges(properties[key]);
}
for (const line of aliases.split("\n")) {
  if (!line || line.startsWith("#")) continue;
  const [value, alias] = line.split(";");
  const code = Number.parseInt(value, 16);
  if (points.has(code)) names.set(alias, code);
}
const expansionNameToCodePoint = Object.fromEntries(
  [...names.keys()].sort().map((name) => [name, names.get(name)]),
);
const data = { version, sources, properties, expansionNameToCodePoint };
const json = JSON.stringify(data, null, 2).replace(
  /\[\n +([0-9]+(?:,\n +[0-9]+)*)\n +\]/g,
  (_, row) => `[${row.replaceAll(/,\n +/g, ", ")}]`,
);
const generated = `${json}\n`;
if (check) {
  if (readFileSync(output, "utf8") !== generated)
    throw new Error(
      "unicode/properties.json is stale. Run npm run generate:unicode.",
    );
} else writeFileSync(output, generated);
