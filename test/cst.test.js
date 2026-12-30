import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { readTrees, walk } from "./support/cst.js";
import { createParser, parse, parseMany } from "./support/parser.js";

const metadata = JSON.parse(
  readFileSync(new URL("../src/node-types.json", import.meta.url), "utf8"),
);

test("regex character classes and comment groups expose only delimiter and issue fields", () => {
  for (const type of ["character_class", "comment_group"]) {
    const node = metadata.find((entry) => entry.type === type && entry.named);
    assert.deepEqual(
      Object.keys(node.fields).sort(),
      ["closing", "issue", "opening"],
      type,
    );
  }
});

test("metadata makes issue classifications singular and retains the recognized escape", () => {
  for (const type of [
    "syntax_issue",
    "invalid_syntax",
    "incomplete_syntax",
    "invalid_unicode_escape",
  ]) {
    const node = metadata.find((entry) => entry.type === type && entry.named);
    assert.equal(node.children.required, true, type);
    assert.equal(node.children.multiple, false, type);
  }
  const tree = parse(String.raw`{'': '\U00110000'}`);
  const reason = [...walk(tree)].find(
    (node) => node.type === "invalid_unicode_escape",
  );
  assert.equal(reason.children[0].type, "escape_sequence");
  assert.deepEqual(reason.children[0].start, reason.start);
  assert.deepEqual(reason.children[0].end, reason.end);
});

test("metadata declares one node for every field that holds a single part", () => {
  const cases = [
    { type: "source_file", field: "body", required: false },
    { type: "unary_expression", field: "operand", required: false },
    { type: "class_range", field: "start", required: true },
    { type: "class_range", field: "operator", required: false },
    { type: "class_range", field: "end", required: false },
    { type: "global_flags", field: "enable", required: true },
    { type: "global_flags", field: "closing", required: true },
    { type: "named_backreference", field: "closing", required: true },
  ];
  for (const { type, field, required } of cases) {
    const node = metadata.find((entry) => entry.type === type && entry.named);
    const { multiple, required: actual } = node.fields[field];
    assert.deepEqual([multiple, actual], [false, required], `${type}.${field}`);
  }
});

test("field lookups return the first direct child with the field but no descendant of a child", () => {
  const parser = createParser();
  const fields = new Set(
    metadata.flatMap((entry) => Object.keys(entry.fields ?? {})),
  );
  for (const source of [
    "{}",
    "(({}))",
    "[('a'), x] + -(1)",
    "+T",
    "{'a' 'b': [], 'c' b'd': {'e': 'f'}, b'g' 'h': t'i' 'j'}",
    "{('a'): 1, 'b' + ('c'): 2, (3): 4, 5 + 6: 7, -('d'): 8}",
    "{'k': f'{a\0}{b\0!x}', 'l': f'{c\0",
    "{'sources/': [['include', 'a']], 'z': [{'sources/': [['b']] + []}]}",
    "{'sources/': [['include', r'(?i)(?P<n>a*)|(b(?>c)(?:d))(?(n)e|f)(?q:g)']]}",
    "{'sources/': [['exclude', r'(?x)(?=a)(?!b)(?<=c)(?<!d)(?i-x:e|f)*']]}",
  ]) {
    const nodes = [parser.parse(source).rootNode];
    for (const node of nodes) {
      nodes.push(...node.children);
      for (const field of fields) {
        const direct = node.children.find(
          (_, index) => node.fieldNameForChild(index) === field,
        );
        assert.equal(
          node.childForFieldName(field)?.id,
          direct?.id,
          `${node.type}.${field} in ${JSON.stringify(source)}`,
        );
      }
    }
  }
});

test("a lookup by byte finds the first child ending after it across layout, comments and continuations", () => {
  const parser = createParser();
  for (const source of [
    "[1 ]",
    "{'a': 1 , 'b' : 2 }",
    "@ \n{} @ \n",
    "{} #a\n \n #b\n",
    "[1 #a\n #b\n , 2 \\\n \\\n ]",
    "[f'''{ #a\n #b\n a #c\n \\\n }''']",
  ]) {
    const nodes = [parser.parse(source).rootNode];
    for (const node of nodes) {
      nodes.push(...node.children);
      for (let index = node.startIndex; index < node.endIndex; index++) {
        const message = `${node.type} at ${index} in ${JSON.stringify(source)}`;
        const expected = node.children.find((child) => child.endIndex > index);
        assert.equal(node.firstChildForIndex(index)?.id, expected?.id, message);
        const cursor = node.walk();
        cursor.gotoFirstChildForIndex(index);
        assert.equal(cursor.currentNode.id, (expected ?? node).id, message);
      }
    }
  }
});

test("issues are directly owned, share their classification range and retain ordered children", () => {
  const tree = parse("{'a' 1, 'b': [2 3}, 'c': '\\x1'}");
  for (const node of walk(tree)) {
    assert.notEqual(node.type, "ERROR");
    if (node.type === "syntax_issue") {
      assert.equal(node.field, "issue");
      assert.equal(node.children.length, 1);
      const outcome = node.children[0];
      assert.equal(outcome.children.length, 1);
      for (const classified of [outcome, outcome.children[0]]) {
        assert.deepEqual(classified.start, node.start);
        assert.deepEqual(classified.end, node.end);
      }
    }
  }
});

test("public metadata exposes issue classifications without internal scanner symbols", () => {
  assert.deepEqual(
    metadata.filter((entry) => entry.type.startsWith("_")),
    [{ type: "_", named: false }],
  );
  for (const type of [
    "syntax_issue",
    "invalid_syntax",
    "incomplete_syntax",
    "dictionary",
    "list",
    "entry",
  ]) {
    assert.ok(
      metadata.some((entry) => entry.type === type && entry.named),
      type,
    );
  }
});

test("CST reader preserves anonymous leaves, fields, error markers and separate roots", () => {
  const output = `0:0 - 0:2   source_file
0:0 - 0:2     body: dictionary
0:0 - 0:1       "{"
0:1 - 0:2       "}"
0:0  - 0:12  •source_file
0:11 - 0:12     ERROR
0:11 - 0:12       ":"
`;
  assert.deepEqual(readTrees(output), [
    {
      type: "source_file",
      named: true,
      field: null,
      start: [0, 0],
      end: [0, 2],
      hasError: false,
      children: [
        {
          type: "dictionary",
          named: true,
          field: "body",
          start: [0, 0],
          end: [0, 2],
          hasError: false,
          children: [
            {
              type: "{",
              named: false,
              field: null,
              start: [0, 0],
              end: [0, 1],
              hasError: false,
              children: [],
            },
            {
              type: "}",
              named: false,
              field: null,
              start: [0, 1],
              end: [0, 2],
              hasError: false,
              children: [],
            },
          ],
        },
      ],
    },
    {
      type: "source_file",
      named: true,
      field: null,
      start: [0, 0],
      end: [0, 12],
      hasError: true,
      children: [
        {
          type: "ERROR",
          named: true,
          field: null,
          start: [0, 11],
          end: [0, 12],
          hasError: false,
          children: [
            {
              type: ":",
              named: false,
              field: null,
              start: [0, 11],
              end: [0, 12],
              hasError: false,
              children: [],
            },
          ],
        },
      ],
    },
  ]);
  assert.throws(() => readTrees("0:0 - 0:1   ???"), assert.AssertionError);
});

test("CST reader treats multiline leaf displays as text rather than child nodes", () => {
  const [tree] = readTrees(`0:0 - 1:1   source_file
0:0 - 1:1     content: string_content
0:0 - 0:2       \`a\\n\`
1:0 - 1:1       \`b\`
`);
  assert.deepEqual(tree.children, [
    {
      type: "string_content",
      named: true,
      field: "content",
      start: [0, 0],
      end: [1, 1],
      hasError: false,
      children: [],
    },
  ]);
});

test("public leaves preserve source bytes and sibling ranges across syntax and decoding failures", () => {
  const sources = [
    Buffer.from("{'日': [-0x_FF_00, 1_000, r'a', {'b': 'é'}]} # c\r\n"),
    Buffer.from("{'x': @ : 2, 'y': [1 2}"),
    Buffer.from("{'x': '''a\nb'''}"),
    Buffer.from("{'x': '\\x1"),
    Buffer.concat([
      Buffer.from("{'x': '"),
      Buffer.from([0xff, 0]),
      Buffer.from("é'}"),
    ]),
  ];
  for (const [index, tree] of parseMany(sources).entries()) {
    const source = sources[index];
    const starts = [0];
    for (let byte = 0; byte < source.length; byte++) {
      if (source[byte] === 0x0a) starts.push(byte + 1);
    }
    const offset = ([row, column]) => starts[row] + column;
    assert.equal(offset(tree.end), source.length);
    const covered = new Uint8Array(source.length);
    for (const node of walk(tree)) {
      assert.equal(node.hasError, false);
      assert.ok(!["ERROR", "MISSING"].includes(node.type));
      const start = offset(node.start);
      const end = offset(node.end);
      assert.ok(start >= 0 && start <= end && end <= source.length);
      let previous = start;
      for (const child of node.children) {
        assert.ok(offset(child.start) >= previous);
        assert.ok(offset(child.end) <= end);
        previous = offset(child.end);
      }
      if (node.children.length === 0) {
        for (let byte = start; byte < end; byte++) {
          assert.equal(covered[byte], 0, `overlapping leaf at byte ${byte}`);
          covered[byte] = 1;
        }
      }
    }
    for (let byte = 0; byte < source.length; byte++) {
      if (!covered[byte]) {
        assert.ok(
          [0x09, 0x0a, 0x0c, 0x0d, 0x20].includes(source[byte]),
          `uncovered byte ${byte} in input ${index}`,
        );
      }
    }
  }
});
