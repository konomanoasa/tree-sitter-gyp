import assert from "node:assert/strict";
import { test } from "node:test";
import language from "@konomanoasa/tree-sitter-gyp";
import Parser from "tree-sitter";

test("Node.js language parses GYP with the scanner and exposes node metadata", () => {
  const parser = new Parser();
  parser.setLanguage(language);
  assert.equal(parser.getLanguage(), language);
  const source = '{"a":[1,"x"]}';
  const root = parser.parse(source).rootNode;
  assert.equal(root.type, "source_file");
  assert.equal(root.hasError, false);
  assert.equal(root.text, source);
  assert.equal(root.descendantsOfType("syntax_issue").length, 0);
  assert.ok(
    language.nodeTypeInfo.some(
      (node) => node.type === "source_file" && node.named,
    ),
  );
});

test("Node.js packaged highlights capture GYP integer digits", () => {
  const parser = new Parser();
  parser.setLanguage(language);
  const root = parser.parse('{"a":1}').rootNode;
  const query = new Parser.Query(language, language.HIGHLIGHTS_QUERY);
  assert.deepEqual(
    query
      .captures(root)
      .filter(({ name }) => name === "number")
      .map(({ name, node }) => [name, node.text]),
    [["number", "1"]],
  );
});
