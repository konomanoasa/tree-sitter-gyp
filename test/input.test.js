import assert from "node:assert/strict";
import { test } from "node:test";
import { issues, snapshot, walk } from "./support/cst.js";
import { createParser, parse, parseMany } from "./support/parser.js";

test("invalid UTF-8 and NUL stay inside their string or comment without duplicate escape issues", () => {
  const cases = [];
  for (const { bytes, reason } of [
    { bytes: Buffer.from([0xff]), reason: "invalid_encoding" },
    { bytes: Buffer.from([0]), reason: "invalid_character" },
  ]) {
    for (const [prefix, suffix, owner] of [
      ["{'': '", "'}", "string_literal"],
      ["{'': '\\", "'}", "string_literal"],
      ["{'': '\\x1", "'}", "string_literal"],
      ["{'': '\\N{A", "'}", "string_literal"],
      ["{'': f'\\N{A", "}'}", "string_literal"],
      ["{'': r'\\", "'}", "string_literal"],
      ["{'': br'\\", "'}", "string_literal"],
      ["{'': b'\\x1", "'}", "string_literal"],
      ["{'': '<!(call(<(x", ")) )'}", "string_literal"],
      ["{'': f'{", "}'}", "format_field"],
      ["{'': f'{a!", "s:>3}'}", "format_field"],
      ["{'': fr'{a:{b", "}}'}", "format_field"],
      ["{'': f'{a # ", "}\n}'}", "format_field"],
      [`{'': f'{"a`, `}b"}'}`, "format_field"],
      [`{'': f'{f"{a`, `}"}'}`, "format_field"],
      ["{'': f'{a:\\x1", "}'}", "format_field"],
      ["{'': f'{a:\\N{A", "}}'}", "format_field"],
      [`{'': f'{f"\\N{A`, `}"}'}`, "format_field"],
      ["{# ", "\n}", "comment"],
    ]) {
      cases.push({
        source: Buffer.concat([
          Buffer.from(prefix),
          bytes,
          Buffer.from(suffix),
        ]),
        reason,
        owner,
        offset: prefix.length,
      });
    }
  }
  for (const [index, tree] of parseMany(
    cases.map((entry) => entry.source),
  ).entries()) {
    const { reason, owner, offset } = cases[index];
    assert.deepEqual(issues(tree), [
      {
        outcome: "invalid_syntax",
        reason,
        start: [0, offset],
        end: [0, offset + 1],
      },
    ]);
    const parent = [...walk(tree)].find((node) =>
      node.children.some((child) => child.type === "syntax_issue"),
    );
    assert.equal(parent.type, owner);
    assert.ok([...walk(tree)].every((node) => node.type !== "ERROR"));
  }
});

test("only the first leading BOM is skipped and UTF-8 byte positions include it", () => {
  const secondBOM = {
    outcome: "invalid_syntax",
    reason: "unexpected_token",
    start: [0, 3],
    end: [0, 6],
  };
  const cases = [
    ["{}", 0, 0, []],
    ["\uFEFF{}", 3, 3, []],
    ["\uFEFF\uFEFF{}", 3, 6, [secondBOM]],
  ];
  for (const [source, rootStart, bodyStart, expected] of cases) {
    const tree = parse(source);
    assert.equal(tree.hasError, false);
    assert.deepEqual(tree.start, [0, rootStart]);
    assert.deepEqual(issues(tree), expected);
    const body = tree.children.find((node) => node.field === "body");
    assert.equal(body.type, "dictionary");
    assert.deepEqual(body.start, [0, bodyStart]);
  }
});

test("Unicode text, a literal replacement character and interior BOM retain UTF-8 byte ranges", () => {
  const tree = parse("{'日': '🙂�﻿'}");
  assert.deepEqual(issues(tree), []);
  const content = [...walk(tree)].filter(
    (node) => node.type === "string_content",
  );
  assert.deepEqual(
    content.map((node) => [node.start, node.end]),
    [
      [
        [0, 2],
        [0, 5],
      ],
      [
        [0, 9],
        [0, 19],
      ],
    ],
  );
});

test("a split field keeps contiguous fragments, grouped byte faults and the next field separate", () => {
  const source = Buffer.concat([
    Buffer.from(`{'k':f'{"x`),
    Buffer.from([0xff, 0xff, 0, 0]),
    Buffer.from(`}日"`),
    Buffer.from([0xff]),
    Buffer.from("}{y}'}"),
  ]);
  const tree = parse(source);
  assert.equal(tree.hasError, false);
  const fields = [...walk(tree)].filter((node) => node.type === "format_field");
  assert.deepEqual(
    fields.map((node) => [node.field, node.start, node.end]),
    [
      ["content", [0, 7], [0, 21]],
      ["content", [0, 21], [0, 24]],
    ],
  );
  assert.deepEqual(
    fields[1].children.map(({ type, field }) => [type, field]),
    [
      ["{", null],
      ["format_expression", "value"],
      ["}", null],
    ],
  );
  assert.deepEqual(
    fields[0].children.map((node) => [
      node.field,
      node.type,
      node.start,
      node.end,
    ]),
    [
      ["content", "format_field_fragment", [0, 7], [0, 10]],
      ["issue", "syntax_issue", [0, 10], [0, 12]],
      ["issue", "syntax_issue", [0, 12], [0, 14]],
      ["content", "format_field_fragment", [0, 14], [0, 19]],
      ["issue", "syntax_issue", [0, 19], [0, 20]],
      ["content", "format_field_fragment", [0, 20], [0, 21]],
    ],
  );
  assert.deepEqual(
    issues(tree).map(({ reason }) => reason),
    ["invalid_encoding", "invalid_character", "invalid_encoding"],
  );
});

test("a complete name after a damaged one leaves the next unmatched brace its own issue", () => {
  const source = Buffer.concat([
    Buffer.from(String.raw`{'k':f'\N{A`),
    Buffer.from([0xff]),
    Buffer.from(String.raw`\N{SPACE}}'}`),
  ]);
  assert.deepEqual(issues(parse(source)), [
    {
      outcome: "invalid_syntax",
      reason: "invalid_encoding",
      start: [0, 11],
      end: [0, 12],
    },
    {
      outcome: "invalid_syntax",
      reason: "invalid_format_field",
      start: [0, 21],
      end: [0, 22],
    },
  ]);
});

test("an independent field fault retains its nested character issue even at EOF", () => {
  for (const { source, outcome, end, offset } of [
    {
      source: "{'k':f'{a!x\0}'}",
      outcome: "invalid_syntax",
      end: 13,
      offset: 11,
    },
    {
      source: "{'k':f'{a\0!x}'}",
      outcome: "invalid_syntax",
      end: 13,
      offset: 9,
    },
    { source: "{'k':f'{a\0", outcome: "incomplete_syntax", end: 10, offset: 9 },
    { source: "{'k':f'{a\0:'}", outcome: "invalid_syntax", end: 11, offset: 9 },
  ]) {
    const tree = parse(source);
    assert.equal(tree.hasError, false);
    const reason = [...walk(tree)].find(
      (node) => node.type === "invalid_format_field",
    );
    assert.deepEqual(
      reason.children.map((child) => child.type),
      ["format_field"],
    );
    assert.deepEqual(
      issues(tree).filter(({ reason }) => !reason.startsWith("missing_")),
      [
        {
          outcome,
          reason: "invalid_format_field",
          start: [0, 7],
          end: [0, end],
        },
        {
          outcome: "invalid_syntax",
          reason: "invalid_character",
          start: [0, offset],
          end: [0, offset + 1],
        },
      ],
    );
  }
});

test("non-ASCII runs in bytes literals keep one issue across UTF-16 buffer boundaries", () => {
  const parser = createParser();
  for (const [prefix, run] of [
    ["b'", "😀é"],
    ["br'a\\", "é😀漢"],
    ["rb'", "猫"],
    ["b'\\x1", "é"],
  ]) {
    const start = `{'k':${prefix}`;
    const source = `${start}${run}x'}`;
    const expectedTree = snapshot(parser.parse(source).rootNode);
    for (let bufferSize = 2; bufferSize <= source.length; bufferSize++) {
      const root = parser.parse(source, null, { bufferSize }).rootNode;
      assert.deepEqual(
        snapshot(root),
        expectedTree,
        JSON.stringify({ source, bufferSize }),
      );
      assert.equal(root.hasError, false, source);
      assert.deepEqual(
        root
          .descendantsOfType("syntax_issue")
          .map((node) => [
            node.parent?.type,
            node.firstNamedChild?.type,
            node.firstNamedChild?.firstNamedChild?.type,
            node.text,
            node.startIndex,
            node.endIndex,
          ]),
        [
          [
            "string_literal",
            "invalid_syntax",
            "non_ascii_in_bytes",
            run,
            start.length,
            start.length + run.length,
          ],
        ],
        source,
      );
    }
  }
});

test("UTF-16 buffer boundaries preserve the source text of each leaf", () => {
  const parser = createParser();
  for (const [source, expected] of [
    ["{'sources/': [['exclude', r'a😀b']]}", "😀"],
    ['{"x":"a😀b"}', "a😀b"],
    ["#a日本😀éz\n", "a日本😀éz"],
    ["{'k':'<(a😀)'}", "a😀"],
    ["{'k':'\\😀'}", "\\😀"],
    ["{'k':'\\N{a😀b}'}", "a😀b"],
    ["{'k':f'{a😀b}'}", "a😀b"],
  ]) {
    const index = source.search(/[\ud800-\udbff]/);
    for (let bufferSize = 2; bufferSize <= index + 2; bufferSize++) {
      const root = parser.parse(source, null, { bufferSize }).rootNode;
      assert.equal(root.hasError, false, source);
      assert.equal(root.descendantForIndex(index).text, expected, source);
      assert.equal(root.descendantsOfType("invalid_syntax").length, 0, source);
    }
  }
});

test("UTF-16 splits preserve issue types and ranges and keep lone surrogates separate from pairs", () => {
  const parser = createParser();
  for (const { source, expected } of [
    { source: "{'k':😀}", expected: [["invalid_value", 5, 7]] },
    { source: "{'k':a😀b}", expected: [["invalid_value", 5, 9]] },
    { source: "{'k':True😀}", expected: [["invalid_value", 5, 11]] },
    { source: "{'k':1😀}", expected: [["invalid_integer", 5, 8]] },
    { source: "{'k':0x😀}", expected: [["invalid_integer", 5, 9]] },
    { source: "{'k':1\ud83d}", expected: [["invalid_encoding", 6, 7]] },
    {
      source: "{'k':0x\ud83d}",
      expected: [
        ["invalid_integer", 5, 7],
        ["invalid_encoding", 7, 8],
      ],
    },
    { source: "{'k':'\\x1😀'}", expected: [["invalid_escape", 6, 9]] },
    {
      source: "{'k':\\😀}",
      expected: [
        ["missing_line_continuation_newline", 6, 6],
        ["invalid_value", 6, 8],
      ],
    },
    {
      source: "{'k':\ud83d😀\ud83d}",
      expected: [
        ["invalid_encoding", 5, 6],
        ["invalid_value", 6, 8],
        ["invalid_encoding", 8, 9],
      ],
    },
    { source: "{'k':'\ud83d\ud83d'}", expected: [["invalid_encoding", 6, 8]] },
    { source: "{'k':'\ude00\ud83d'}", expected: [["invalid_encoding", 6, 8]] },
    {
      source: "{'k':b'é\ude00😀'}",
      expected: [
        ["non_ascii_in_bytes", 7, 8],
        ["invalid_encoding", 8, 9],
        ["non_ascii_in_bytes", 9, 11],
      ],
    },
    {
      source: "{'k':b'😀\ud83d\ud83d'}",
      expected: [
        ["non_ascii_in_bytes", 7, 9],
        ["invalid_encoding", 9, 11],
      ],
    },
    {
      source: "#\ud83d\ud83d\ud83d\n{}",
      expected: [["invalid_encoding", 1, 4]],
    },
  ]) {
    for (let bufferSize = 2; bufferSize <= source.length; bufferSize++) {
      const root = parser.parse(source, null, { bufferSize }).rootNode;
      assert.equal(root.hasError, false, source);
      assert.deepEqual(
        root
          .descendantsOfType("syntax_issue")
          .map((node) => [
            node.firstNamedChild?.firstNamedChild?.type,
            node.startIndex,
            node.endIndex,
          ]),
        expected,
        source,
      );
    }
  }
});

test("a named escape fragment stops before a lone surrogate after a split pair", () => {
  const parser = createParser();
  const source = "{'k':'\\N{a😀\ud83d}'}";
  const root = parser.parse(source, null, { bufferSize: 2 }).rootNode;
  assert.equal(root.hasError, false);
  assert.deepEqual(
    root
      .descendantsOfType("string_literal")[1]
      .children.map((node) => [node.type, node.text]),
    [
      ["string_delimiter", "'"],
      ["escape_fragment", "\\N{a😀"],
      ["syntax_issue", "\ud83d"],
      ["string_content", "}"],
      ["string_delimiter", "'"],
    ],
  );
});

test("decoding failures between entry components do not fabricate missing separators or values", () => {
  const contexts = [
    { prefix: "{", suffix: ":1}", offset: 1 },
    { prefix: "{'k'", suffix: ":1}", offset: 4 },
    { prefix: "{'k':", suffix: "1}", offset: 5 },
    { prefix: "{'k':", suffix: "}", offset: 5 },
  ];
  const sources = contexts.map(({ prefix, suffix }) =>
    Buffer.concat([
      Buffer.from(prefix),
      Buffer.from([0xff]),
      Buffer.from(suffix),
    ]),
  );
  for (const [index, tree] of parseMany(sources).entries()) {
    const { offset } = contexts[index];
    assert.deepEqual(issues(tree), [
      {
        outcome: "invalid_syntax",
        reason: "invalid_encoding",
        start: [0, offset],
        end: [0, offset + 1],
      },
    ]);
    const entry = [...walk(tree)].find((node) => node.type === "entry");
    assert.ok(entry.children.some((node) => node.type === "syntax_issue"));
  }
});

test("failed prefix lookahead keeps the following invalid byte separate from the bare word", () => {
  for (const { bytes, reason } of [
    { bytes: Buffer.from([0xff]), reason: "invalid_encoding" },
    { bytes: Buffer.from([0]), reason: "invalid_character" },
  ]) {
    const contexts = [
      { prefix: "{'a' abc", suffix: ":1}", wordStart: 5, invalidStart: 8 },
      {
        prefix: "{'': ['a' abc",
        suffix: "]}",
        wordStart: 10,
        invalidStart: 13,
      },
    ];
    const sources = contexts.map(({ prefix, suffix }) =>
      Buffer.concat([Buffer.from(prefix), bytes, Buffer.from(suffix)]),
    );
    for (const [index, tree] of parseMany(sources).entries()) {
      const { wordStart, invalidStart } = contexts[index];
      assert.deepEqual(
        issues(tree).filter((issue) =>
          ["invalid_value", reason].includes(issue.reason),
        ),
        [
          {
            outcome: "invalid_syntax",
            reason: "invalid_value",
            start: [0, wordStart],
            end: [0, invalidStart],
          },
          {
            outcome: "invalid_syntax",
            reason,
            start: [0, invalidStart],
            end: [0, invalidStart + 1],
          },
        ],
      );
      assert.ok([...walk(tree)].every((node) => node.type !== "ERROR"));
    }
  }
});

test("invalid bytes after an integer sign preserve digits of the same logical line without derived issues", () => {
  const issue = (outcome, reason, start, end) => ({
    outcome,
    reason,
    start,
    end,
  });
  const cases = [
    {
      source: Buffer.from([0x2d, 0, 0xff, 0x31, 0x32]),
      expected: [
        issue("invalid_syntax", "non_dictionary_root", [0, 0], [0, 5]),
        issue("invalid_syntax", "invalid_character", [0, 1], [0, 2]),
        issue("invalid_syntax", "invalid_encoding", [0, 2], [0, 3]),
      ],
      digits: [
        [
          [0, 3],
          [0, 5],
        ],
      ],
    },
  ];
  for (const { byte, reason } of [
    { byte: 0xff, reason: "invalid_encoding" },
    { byte: 0, reason: "invalid_character" },
  ]) {
    const source = (prefix, suffix) =>
      Buffer.concat([
        Buffer.from(prefix),
        Buffer.from([byte]),
        Buffer.from(suffix),
      ]);
    const invalid = (row, column) =>
      issue("invalid_syntax", reason, [row, column], [row, column + 1]);
    cases.push(
      {
        source: source("{'': -", "12}"),
        expected: [invalid(0, 6)],
        digits: [
          [
            [0, 7],
            [0, 9],
          ],
        ],
      },
      {
        source: Buffer.concat([
          source("{'': -", " "),
          Buffer.from([byte]),
          Buffer.from("12}"),
        ]),
        expected: [invalid(0, 6), invalid(0, 8)],
        digits: [
          [
            [0, 9],
            [0, 11],
          ],
        ],
      },
      {
        source: source("{'': -", "}"),
        expected: [invalid(0, 6)],
        digits: [],
      },
      {
        source: source("{'': -", ""),
        expected: [
          invalid(0, 6),
          issue(
            "incomplete_syntax",
            "missing_dictionary_close",
            [0, 7],
            [0, 7],
          ),
        ],
        digits: [],
      },
      {
        source: source("-", " 12"),
        expected: [
          issue("invalid_syntax", "non_dictionary_root", [0, 0], [0, 5]),
          invalid(0, 1),
        ],
        digits: [
          [
            [0, 3],
            [0, 5],
          ],
        ],
      },
      {
        source: source("-", "\\\n12"),
        expected: [
          issue("invalid_syntax", "non_dictionary_root", [0, 0], [1, 2]),
          invalid(0, 1),
        ],
        digits: [
          [
            [1, 0],
            [1, 2],
          ],
        ],
      },
      {
        source: source("-", "\n12"),
        expected: [
          issue("invalid_syntax", "non_dictionary_root", [0, 0], [0, 2]),
          invalid(0, 1),
          issue("invalid_syntax", "extra_root_value", [1, 0], [1, 2]),
        ],
        digits: [],
      },
    );
  }
  for (const [index, tree] of parseMany(
    cases.map(({ source }) => source),
  ).entries()) {
    const { source, expected, digits } = cases[index];
    const message = JSON.stringify(source.toString("latin1"));
    assert.deepEqual(issues(tree), expected, message);
    const integer = [...walk(tree)].find((node) => node.type === "integer");
    assert.equal(
      integer.children.find((node) => node.named)?.type,
      "syntax_issue",
      message,
    );
    assert.deepEqual(
      integer.children
        .filter((node) => node.field === "digits")
        .map((node) => [node.start, node.end]),
      digits,
      message,
    );
    assert.ok(
      [...walk(tree)].every((node) => node.type !== "ERROR"),
      message,
    );
  }
});

test("invalid bytes between a sign and its operand stay in the unary expression", () => {
  const cases = [];
  for (const { byte, reason } of [
    { byte: 0, reason: "invalid_character" },
    { byte: 0xff, reason: "invalid_encoding" },
  ]) {
    for (const [value, field, type] of [
      ["True", "operand", "boolean"],
      ["(1)", "operand", "parenthesized_expression"],
      ["foo", "issue", "syntax_issue"],
    ]) {
      const source = Buffer.concat([
        Buffer.from("{'k':[-"),
        Buffer.from([byte]),
        Buffer.from(`${value}]}`),
      ]);
      const expected = [
        { outcome: "invalid_syntax", reason, start: [0, 7], end: [0, 8] },
      ];
      if (field === "issue") {
        expected.push({
          outcome: "invalid_syntax",
          reason: "invalid_value",
          start: [0, 8],
          end: [0, 11],
        });
      }
      cases.push({ source, field, type, expected });
    }
  }
  for (const [index, tree] of parseMany(
    cases.map(({ source }) => source),
  ).entries()) {
    const { source, field, type, expected } = cases[index];
    const message = JSON.stringify(source.toString("latin1"));
    assert.deepEqual(issues(tree), expected, message);
    const unary = [...walk(tree)].find(
      (node) => node.type === "unary_expression",
    );
    assert.ok(unary, message);
    assert.equal(unary.children[0].type, "-", message);
    assert.deepEqual(
      unary.children
        .filter((node) => node.named)
        .map((node) => [node.field, node.type]),
      [
        ["issue", "syntax_issue"],
        [field, type],
      ],
      message,
    );
    assert.equal(tree.hasError, false, message);
  }
});

test("signs around an invalid byte share one operand that only the last sign can lack", () => {
  const root = "non_dictionary_root";
  const cases = [];
  for (const { byte, reason } of [
    { byte: 0, reason: "invalid_character" },
    { byte: 0xff, reason: "invalid_encoding" },
  ]) {
    for (const { before, after, type, parts, reasons } of [
      {
        before: "{'k':[+",
        after: "-1]}",
        type: "integer",
        parts: ["-", "decimal_digits"],
        reasons: [reason],
      },
      {
        before: "{'k':[+",
        after: "+1]}",
        type: "integer",
        parts: ["+", "decimal_digits"],
        reasons: [reason],
      },
      {
        before: "{'k':[+",
        after: "#c\n-1]}",
        type: "integer",
        parts: ["comment", "-", "decimal_digits"],
        reasons: [reason],
      },
      {
        before: "{'k':+",
        after: "-True}",
        type: "unary_expression",
        parts: ["-", "boolean"],
        reasons: [reason],
      },
      {
        before: "{'k':+",
        after: "-(1)}",
        type: "unary_expression",
        parts: ["-", "parenthesized_expression"],
        reasons: [reason],
      },
      {
        before: "{'k':+",
        after: "-x}",
        type: "unary_expression",
        parts: ["-", "invalid_value"],
        reasons: [reason, "invalid_value"],
      },
      {
        before: "{'k':+",
        after: "-}",
        type: "integer",
        parts: ["-", "missing_digits"],
        reasons: [reason, "missing_digits"],
      },
      {
        before: "{+",
        after: "-1:2}",
        type: "integer",
        parts: ["-", "decimal_digits"],
        reasons: ["non_string_key", reason],
      },
      {
        before: "+",
        after: " \\\n-1",
        type: "integer",
        parts: ["line_continuation", "-", "decimal_digits"],
        reasons: [root, reason],
      },
      {
        before: "+",
        after: "-",
        type: "integer",
        parts: ["-", "missing_digits"],
        reasons: [root, reason, "missing_digits"],
      },
      {
        before: "+",
        after: "\n-1",
        type: "integer",
        parts: [],
        reasons: [root, reason, "extra_root_value"],
      },
    ]) {
      cases.push({
        source: Buffer.concat([
          Buffer.from(before),
          Buffer.from([byte]),
          Buffer.from(after),
        ]),
        signed: [type, "+", reason, ...parts],
        reasons,
      });
    }
  }
  for (const [index, tree] of parseMany(
    cases.map(({ source }) => source),
  ).entries()) {
    const { source, signed, reasons } = cases[index];
    const message = JSON.stringify(source.toString("latin1"));
    const node = [...walk(tree)].find(
      ({ children }) => children[0]?.type === "+",
    );
    assert.deepEqual(
      [
        node.type,
        ...node.children.map((child) =>
          child.type === "syntax_issue"
            ? child.children[0].children[0].type
            : child.type,
        ),
      ],
      signed,
      message,
    );
    assert.deepEqual(
      issues(tree).map((issue) => issue.reason),
      reasons,
      message,
    );
    assert.equal(tree.hasError, false, message);
  }
});

test("a sign followed by NUL respects logical lines and separate list elements", () => {
  const root = ["non_dictionary_root", "invalid_character"];
  const missingComma = ["invalid_character", "missing_comma"];
  const cases = [
    { source: "-\0True", owner: "unary_expression", reasons: root },
    { source: "+\0\\\n(1)", owner: "unary_expression", reasons: root },
    {
      source: "-\0\nTrue",
      owner: "integer",
      reasons: [...root, "extra_root_value"],
    },
    {
      source: "{'k':[-\0#c\nFalse]}",
      owner: "unary_expression",
      reasons: ["invalid_character"],
    },
    {
      source: "{'k':[-\0True False]}",
      owner: "unary_expression",
      reasons: missingComma,
    },
    { source: "{'k':[-\0r'x']}", owner: "integer", reasons: missingComma },
  ];
  for (const [index, tree] of parseMany(
    cases.map(({ source }) => source),
  ).entries()) {
    const { source, owner, reasons } = cases[index];
    assert.deepEqual(
      issues(tree).map(({ reason }) => reason),
      reasons,
      source,
    );
    const signed = [...walk(tree)].find((node) =>
      node.children.some(({ type }) => type === "-" || type === "+"),
    );
    assert.equal(signed?.type, owner, source);
    assert.equal(tree.hasError, false, source);
  }
});

test("invalid bytes after a line continuation marker do not duplicate missing newline or indentation issues", () => {
  const contexts = [
    {
      prefix: "{}\\",
      suffix: "\n",
      invalid: [0, 3],
      continuation: [
        [0, 2],
        [1, 0],
      ],
      trailing: [
        {
          outcome: "incomplete_syntax",
          reason: "missing_line_continuation_content",
          start: [1, 0],
          end: [1, 0],
        },
      ],
    },
    {
      prefix: "{}\\",
      suffix: "",
      invalid: [0, 3],
      continuation: [
        [0, 2],
        [0, 4],
      ],
      trailing: [],
    },
    {
      prefix: "{}\n \\",
      suffix: "\n\n",
      invalid: [1, 2],
      continuation: [
        [1, 1],
        [2, 0],
      ],
      trailing: [],
    },
  ];
  for (const { bytes, reason } of [
    { bytes: Buffer.from([0xff]), reason: "invalid_encoding" },
    { bytes: Buffer.from([0]), reason: "invalid_character" },
  ]) {
    const sources = contexts.map(({ prefix, suffix }) =>
      Buffer.concat([Buffer.from(prefix), bytes, Buffer.from(suffix)]),
    );
    for (const [index, tree] of parseMany(sources).entries()) {
      const { invalid, continuation, trailing } = contexts[index];
      assert.deepEqual(issues(tree), [
        {
          outcome: "invalid_syntax",
          reason,
          start: invalid,
          end: [invalid[0], invalid[1] + 1],
        },
        ...trailing,
      ]);
      const node = [...walk(tree)].find(
        (node) => node.type === "line_continuation",
      );
      assert.equal(
        node.children.find((child) => child.named)?.type,
        "syntax_issue",
      );
      assert.deepEqual([node.start, node.end], continuation);
      assert.ok([...walk(tree)].every((node) => node.type !== "ERROR"));
    }
  }
});

test("unsupported prefix bodies retain decoding failures without derived escape issues", () => {
  for (const { byte, reason } of [
    { byte: 0, reason: "invalid_character" },
    { byte: 0xff, reason: "invalid_encoding" },
  ]) {
    const sources = ["bf", "rr"].map((prefix) =>
      Buffer.concat([
        Buffer.from(`{'': ${prefix}'\\`),
        Buffer.from([byte]),
        Buffer.from("é'}"),
      ]),
    );
    for (const tree of parseMany(sources)) {
      assert.deepEqual(issues(tree), [
        {
          outcome: "invalid_syntax",
          reason: "invalid_string_prefix",
          start: [0, 5],
          end: [0, 7],
        },
        { outcome: "invalid_syntax", reason, start: [0, 9], end: [0, 10] },
      ]);
      const literal = [...walk(tree)].find(
        (node) =>
          node.type === "string_literal" &&
          node.children.some((child) => child.type === "syntax_issue"),
      );
      assert.equal(
        literal.children.filter((node) => node.field === "issue").length,
        2,
      );
      assert.deepEqual(
        literal.children.find((node) => node.field === "closing").start,
        [0, 12],
      );
      assert.ok([...walk(tree)].every((node) => node.type !== "ERROR"));
    }
  }
});
