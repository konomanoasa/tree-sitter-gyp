import assert from "node:assert/strict";
import { test } from "node:test";
import { issues, walk } from "./support/cst.js";
import { parse } from "./support/parser.js";

test("unclosed nested sources lists retain every dictionary, filter and missing close at EOF", () => {
  const filters = "{'sources/': [['include', r'x'], ".repeat(32);
  for (const { source, depth, patterns } of [
    { source: "{'sources/': [".repeat(10), depth: 10, patterns: 0 },
    { source: `{'other': [${filters}`, depth: 33, patterns: 32 },
  ]) {
    const tree = parse(source);
    assert.equal(tree.hasError, false);
    const nodes = [...walk(tree)];
    assert.equal(nodes.filter((n) => n.type === "dictionary").length, depth);
    assert.equal(nodes.filter((n) => n.type === "pattern").length, patterns);
    const eof = [0, source.length];
    assert.deepEqual(
      issues(tree),
      Array.from({ length: 2 * depth }, (_, i) => ({
        outcome: "incomplete_syntax",
        reason: i % 2 === 0 ? "missing_list_close" : "missing_dictionary_close",
        start: eof,
        end: eof,
      })),
    );
  }
});

test("long alternatives, nested groups and an unfinished class retain their structure after an edit", () => {
  const alternativeCount = 512;
  const groupDepth = 120;
  const classCharacterCount = 768;
  const cases = [
    [
      Array(alternativeCount).fill("a").join("|"),
      "concatenation",
      alternativeCount,
      [],
    ],
    [
      `${"(".repeat(groupDepth)}a${")".repeat(groupDepth)}`,
      "capturing_group",
      groupDepth,
      [],
    ],
    [
      `[${"a".repeat(classCharacterCount)}`,
      "class_character",
      classCharacterCount,
      ["missing_regex_class_close"],
    ],
  ];
  for (const [body, kind, count, reasons] of cases) {
    const source = `{'sources/': [['include', r'${body}']]}`;
    const i = source.indexOf("a", source.indexOf("r'"));
    const tree = parse(source, [`${i} 1 b`]);
    assert.deepEqual(
      tree,
      parse(`${source.slice(0, i)}b${source.slice(i + 1)}`),
    );
    assert.equal(tree.hasError, false);
    assert.equal(
      [...walk(tree)].filter((node) => node.type === kind).length,
      count,
    );
    assert.deepEqual(
      issues(tree).map((item) => item.reason),
      reasons,
    );
  }
});
