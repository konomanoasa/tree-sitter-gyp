import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import language from "@konomanoasa/tree-sitter-gyp";
import Parser from "tree-sitter";
import { issues, readTrees, walk } from "./support/cst.js";
import { parse, parseMany } from "./support/parser.js";

test("filter literals retain the written byte ranges for equivalent regex escapes", () => {
  for (const spelling of [String.raw`r'\.'`, String.raw`'\\.'`]) {
    const source = `{'日本': {'sources/': [['include', ${spelling}]]}}`;
    const start = Buffer.byteLength(
      source.slice(0, source.indexOf("\\", source.indexOf("include"))),
    );
    const size = spelling.startsWith("r") ? 2 : 3;
    const tree = parse(source);
    assert.deepEqual(issues(tree), []);
    const escapes = [...walk(tree)].filter(
      (node) => node.type === "literal_escape",
    );
    assert.deepEqual(
      escapes.map((node) => [node.start, node.end]),
      [
        [
          [0, start],
          [0, start + size],
        ],
      ],
    );
  }
});

test("only directly written static sources filter pairs acquire a pattern", () => {
  const sources = [
    "{'sources': [['exclude', r'.']]}",
    "{'sources!': [['include', '.']]}",
    "{'other/': [['exclude', r'.']]}",
    "{'sources' '/': [['exclude', '.']]}",
    "{('sources/'): [['exclude', r'.']]}",
    "{'sources/': ([['include', r'.']])}",
    "{'sources/': [['other', '.'], ['in' 'clude', '.']]}",
    "{'sources/': [['exclude', r'<(name)'], ['include', '<!(cmd)']]}",
    "{'sources/': [['exclude', 'a' 'b'], ['include', 'a' + 'b']]}",
    "{'sources/': [['exclude', 'a', 1], ['include', f'{x}']]}",
    "{rb'sources/': [['exclude', '[']]}",
    "{'sources/': [[b'include', '['], ['exclude', rB'['], ['include', b'(']]}",
    "{'sources/': [['include', t'['], [Tr'exclude', '(']]}",
    "{'sources/': [['exclude', '[']] + [['include', '(']] + []}",
    "{'sources/': [['exclude', r'<|(paths.txt a b)'], ['include', '>tag(name)']]}",
    "{'sources/': [['exclude', r'(?P<n>a(b))'], ['include', '>|(paths.txt a b)']]}",
    String.raw`{'sources/': [['include', '\x3c\x7c(paths.txt a b)'], ['exclude', '<@my.tag-2(name)']]}`,
    String.raw`{'sources/': [['exclude', '\N{FULL STOP}']]}`,
    String.raw`{'sources/': [['exclude', '\x3c(name)'], ['include', '<\x28name)']]}`,
  ];
  for (const [i, tree] of parseMany(sources).entries()) {
    assert.deepEqual(issues(tree), [], sources[i]);
    assert.ok(
      [...walk(tree)].every((n) => n.type !== "pattern" && n.type !== "ERROR"),
      sources[i],
    );
  }
});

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

test("parentheses around a filter pair, operation or literal affect only that pair", () => {
  const source =
    "{'sources/': [['include', 'a'], (['exclude', 'b']), " +
    "[('include'), 'c'], ['exclude', ('d')], ['include', 'e']]}";
  const tree = parse(source);
  assert.equal(tree.hasError, false);
  assert.deepEqual(issues(tree), []);
  assert.deepEqual(
    [...walk(tree)]
      .filter((node) =>
        ["pattern", "parenthesized_expression"].includes(node.type),
      )
      .map((node) => [node.type, source.slice(node.start[1], node.end[1])]),
    [
      ["pattern", "a"],
      ["parenthesized_expression", "(['exclude', 'b'])"],
      ["parenthesized_expression", "('include')"],
      ["parenthesized_expression", "('d')"],
      ["pattern", "e"],
    ],
  );
});

test("literal text and expansion names span adjacent ordinary fragments", () => {
  const cases = Object.entries({
    "abc>def": ["abc>def"],
    "a<^!@b<(name)c>d": ["a<^!@b", "<", "(", "name", ")", "c>d"],
    "a<(b^(c)d": ["a<(b", "^", "(", "c", ")", "d"],
    "a<!(b^c>d)e": ["a", "<", "!", "(", "b^c>d", ")", "e"],
    "<( a b )": ["<", "(", " ", "a b", " ", ")"],
    "a^b\\n>c": ["a^b", "\\n", ">c"],
    "<!((a)b(c))": ["<", "!", "(", "(a)b(c)", ")"],
    "<(((a<(b)))c)": ["<", "(", "((a", "<", "(", "b", ")", "))c", ")"],
    "<( (a<!((b)c))d )": [
      ["<", "(", " ", "(a"],
      ["<", "!", "(", "(b)c", ")"],
      [")d", " ", ")"],
    ].flat(),
    "<!(a(b\\t)c)": ["<", "!", "(", "a(b", "\\t", ")c", ")"],
  });
  const prefix = "{'x':'";
  const sources = cases.map(([body]) => `${prefix}${body}'}`);
  for (const [i, tree] of parseMany(sources).entries()) {
    const [body, expected] = cases[i];
    assert.deepEqual(issues(tree), [], body);
    const leaves = [...walk(tree)].filter(
      (node) =>
        !node.children.length &&
        node.start[1] >= prefix.length &&
        node.start[1] < prefix.length + body.length,
    );
    assert.deepEqual(
      leaves.map((node) => sources[i].slice(node.start[1], node.end[1])),
      expected,
      body,
    );
  }
});

test("only expansions that run before sources filtering prevent a static pattern", () => {
  const cases = [
    ["'^(name)'", ["pattern"]],
    ["r'^@(names)'", ["pattern"]],
    ["'^!(printf ok)'", ["pattern"]],
    ["r'^!@(printf ok)'", ["pattern"]],
    ["'^!(<(name))'", ["command_expansion", "variable_expansion"]],
    ["'^@(names)>(suffix)'", ["variable_expansion", "variable_expansion"]],
    ["'''<(a\nb)'''", ["pattern"]],
    [String.raw`'<(a\nb)'`, ["pattern"]],
    [String.raw`'\x3c(a\nb)'`, ["pattern"]],
    [String.raw`'\x3c(\na)'`, []],
    [String.raw`r'<(a\nb)'`, ["variable_expansion"]],
    [String.raw`r'<(a\)'`, ["variable_expansion"]],
    [String.raw`r'\<(a)'`, ["variable_expansion"]],
    [String.raw`r'<(a\(b)'`, ["pattern"]],
    ["'''<(a\n<(b))'''", ["variable_expansion"]],
    ["'''<!(x()<(a\nb))'''", ["command_expansion"]],
  ];
  const sources = cases.map(
    ([literal]) => `{'sources/': [['include', ${literal}]]}`,
  );
  for (const [i, tree] of parseMany(sources).entries()) {
    assert.equal(tree.hasError, false, sources[i]);
    assert.deepEqual(issues(tree), [], sources[i]);
    assert.deepEqual(
      [...walk(tree)]
        .map((node) => node.type)
        .filter((type) => type === "pattern" || type.endsWith("_expansion")),
      cases[i][1],
      sources[i],
    );
  }
});

test("list addition preserves filters inside independently keyed dictionaries", () => {
  const source =
    "{'sources/': [{'sources/': [['include', r'^(linux|mac)']]}, ['exclude', r'[']] # filters\n" +
    " + [['include', r'(']]}";
  const tree = parse(source);
  assert.equal(tree.hasError, false);
  assert.deepEqual(issues(tree), []);
  const patterns = [...walk(tree)].filter((node) => node.type === "pattern");
  const start = source.indexOf("^(linux");
  assert.deepEqual(
    patterns.map((node) => [node.start, node.end]),
    [
      [
        [0, start],
        [0, start + "^(linux|mac)".length],
      ],
    ],
  );
  const sum = [...walk(tree)].find((node) => node.type === "binary_expression");
  assert.ok(sum);
  assert.deepEqual(
    sum.children
      .filter((node) => node.type === "list")
      .map((node) => node.field),
    ["left", "right"],
  );
});

test("global and scoped flags retain every set even when the flags conflict", () => {
  const cases = [
    [
      "r'(?a)(?#gap)(?iu)b'",
      [
        ["enable", "a"],
        ["enable", "iu"],
      ],
    ],
    [
      String.raw`'(?x)(?u) # gap\n(?\x61)b'`,
      [
        ["enable", "x"],
        ["enable", "u"],
        ["enable", String.raw`\x61`],
      ],
    ],
    [
      "r'(?a)(?ia)(?u:b)'",
      [
        ["enable", "a"],
        ["enable", "ia"],
        ["enable", "u"],
      ],
    ],
    [
      "r'(?L)(?aLu:b)'",
      [
        ["enable", "L"],
        ["enable", "aLu"],
      ],
    ],
    [
      "r'(?i-i:b)'",
      [
        ["enable", "i"],
        ["disable", "i"],
      ],
    ],
  ];
  const sources = cases.map(
    ([literal]) => `{'日': 0, 'sources/': [['include', ${literal}]]}`,
  );
  for (const [i, tree] of parseMany(sources).entries()) {
    const source = sources[i];
    const bytes = Buffer.from(source);
    assert.equal(tree.hasError, false, source);
    assert.deepEqual(issues(tree), [], source);
    assert.deepEqual(
      [...walk(tree)]
        .filter((node) => node.type === "flag_set")
        .map((node) => [
          node.field,
          bytes.subarray(node.start[1], node.end[1]).toString(),
        ]),
      cases[i][1],
      source,
    );
  }
});

test("conflicting x flags preserve the enclosing layout and repeated flags act once", () => {
  const literal = "literal_character";
  const verbose = "verbose_whitespace";
  const cases = [
    ["(?x-x:a b)", [literal]],
    ["(?x)(?x-x:a b)", [verbose]],
    ["(?xx-xx:a b)", [literal]],
    ["(?x)(?xx-xx:a b)", [verbose]],
    ["(?xx:a b) c", [verbose, literal]],
    ["(?x)(?-xx:a b) c", [literal, verbose]],
    ["(?x:(?x-x:a b) c) d", [verbose, verbose, literal]],
    ["(?x)(?-x:(?x-x:a b) c) d", [literal, literal, verbose]],
  ];
  const sources = cases.map(
    ([pattern]) => `{'sources/': [['include', r'${pattern}']]}`,
  );
  for (const [i, tree] of parseMany(sources).entries()) {
    const source = sources[i];
    assert.equal(tree.hasError, false, source);
    assert.deepEqual(issues(tree), [], source);
    assert.deepEqual(
      [...walk(tree)]
        .filter((node) => source.slice(node.start[1], node.end[1]) === " ")
        .map((node) => node.type),
      cases[i][1],
      source,
    );
  }
});

test("decoded pattern leaves retain the original UTF-8 spelling across physical lines", () => {
  const cases = [
    [
      String.raw`r'\x2e'`,
      [
        ["\\x", "\\x"],
        ["hexadecimal_digits", "2e"],
      ],
    ],

    [
      String.raw`r'(?P<n>.)\1\123\u0041\U00000041\N{SPACE}'`,
      [
        ["(", "("],
        ["?P", "?P"],
        ["<", "<"],
        ["group_name", "n"],
        [">", ">"],
        ["wildcard", "."],
        [")", ")"],
        ["\\", "\\"],
        ["group_id", "1"],
        ["\\", "\\"],
        ["octal_digits", "123"],
        ["\\u", "\\u"],
        ["hexadecimal_digits", "0041"],
        ["\\U", "\\U"],
        ["hexadecimal_digits", "00000041"],
        ["\\N", "\\N"],
        ["{", "{"],
        ["unicode_character_name", "SPACE"],
        ["}", "}"],
      ],
    ],
    [
      String.raw`'\x5cx\x34\x31'`,
      [
        ["\\x", String.raw`\x5cx`],
        ["hexadecimal_digits", String.raw`\x34\x31`],
      ],
    ],
    [String.raw`'\x2e'`, [["wildcard", String.raw`\x2e`]]],
    [String.raw`'\b'`, [["literal_character", String.raw`\b`]]],
    [String.raw`r'\b'`, [["word_boundary_escape", String.raw`\b`]]],
    [
      String.raw`u'日\U0001F642\056'`,
      [
        ["literal_character", "日"],
        ["literal_character", String.raw`\U0001F642`],
        ["wildcard", String.raw`\056`],
      ],
    ],
    [
      "'a\\\r\nb'",
      [
        ["literal_character", "a"],
        ["escape_sequence", "\\\r\n"],
        ["literal_character", "b"],
      ],
    ],
    ["'" + "\\\\" + "\\\n" + ".'", [["literal_escape", "\\\\" + "\\\n" + "."]]],
    [
      "R'''日\r\n🙂'''",
      [
        ["literal_character", "日"],
        ["literal_character", "\r\n"],
        ["literal_character", "🙂"],
      ],
    ],
    [
      String.raw`'\x28?x:a\x20b\x29'`,
      [
        ["(", String.raw`\x28`],
        ["?", "?"],
        ["flag_set", "x"],
        [":", ":"],
        ["literal_character", "a"],
        ["verbose_whitespace", String.raw`\x20`],
        ["literal_character", "b"],
        [")", String.raw`\x29`],
      ],
    ],
  ];
  const sources = cases.map(
    ([literal]) => `{'sources/': [['include', ${literal}]]}`,
  );
  for (const [i, tree] of parseMany(sources).entries()) {
    const bytes = Buffer.from(sources[i]);
    const rows = [0];
    for (let j = 0; j < bytes.length; j++)
      if (bytes[j] === 10) rows.push(j + 1);
    const offset = ([row, column]) => rows[row] + column;
    const pattern = [...walk(tree)].find((node) => node.type === "pattern");
    assert.ok(pattern, sources[i]);
    assert.deepEqual(issues(tree), [], sources[i]);
    const leaves = [...walk(pattern)].filter(
      (node) => node.children.length === 0,
    );
    assert.deepEqual(
      leaves.map((node) => [
        node.type,
        bytes.subarray(offset(node.start), offset(node.end)).toString(),
      ]),
      cases[i][1],
      sources[i],
    );
  }
});

test("scoped flags and lookbehind operators keep distinct roles", () => {
  const root = parse("{'sources/': [['include', r'(?im-x:(?<=a)(?<!b))']]}");
  assert.deepEqual(issues(root), []);
  const nodes = [...walk(root)];
  assert.deepEqual(
    nodes.filter((node) => node.type === "flag_set").map((node) => node.field),
    ["enable", "disable"],
  );
  assert.deepEqual(
    nodes
      .filter((node) => ["-", "<=", "<!"].includes(node.type))
      .map((node) => node.type),
    ["-", "<=", "<!"],
  );
});

test("an unfinished regex class belongs to its literal at either the quote or EOF", () => {
  const prefix = "{'sources/': [['include', r'[ab";
  for (const [suffix, outcome] of [
    ["']]}", "invalid_syntax"],
    ["", "incomplete_syntax"],
  ]) {
    const nodes = [...walk(parse(prefix + suffix))];
    const set = nodes.find((node) => node.type === "character_class");
    assert.ok(set);
    const issue = set.children.find((node) => node.field === "issue");
    assert.ok(issue);
    assert.deepEqual(
      issue.children.map((node) => node.type),
      [outcome],
    );
    assert.equal(
      issue.children[0].children[0].type,
      "missing_regex_class_close",
    );
    assert.deepEqual(issue.start, [0, prefix.length]);
    assert.deepEqual(issue.end, issue.start);
    assert.ok(nodes.every((node) => node.type !== "ERROR"));
  }
});

test("empty source exposes the required dictionary at EOF", () => {
  assert.deepEqual(issues(parse("")), [
    {
      outcome: "incomplete_syntax",
      reason: "missing_dictionary",
      start: [0, 0],
      end: [0, 0],
    },
  ]);
});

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
  const parser = new Parser();
  parser.setLanguage(language);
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

test("non-ASCII invalid literals retain their complete byte range and following entry", () => {
  const cases = [
    { token: "é", reason: "invalid_value", owner: "entry", start: 5, end: 7 },
    {
      token: "a日🙂",
      reason: "invalid_value",
      owner: "entry",
      start: 5,
      end: 13,
    },
    { token: "a@é", reason: "invalid_value", owner: "entry", start: 5, end: 9 },
    {
      token: "1é",
      reason: "invalid_integer",
      owner: "integer",
      start: 5,
      end: 8,
    },
    {
      token: "1日🙂",
      reason: "invalid_integer",
      owner: "integer",
      start: 5,
      end: 13,
    },
    {
      token: "1@é",
      reason: "invalid_integer",
      owner: "integer",
      start: 5,
      end: 9,
    },
    {
      token: "1e+é",
      reason: "invalid_integer",
      owner: "integer",
      start: 5,
      end: 10,
    },
    {
      token: "-1é",
      reason: "invalid_integer",
      owner: "integer",
      start: 6,
      end: 9,
    },
  ];
  const sources = cases.map(({ token }) => `{'': ${token}, 'ok': 2}`);
  for (const [index, tree] of parseMany(sources).entries()) {
    const { reason, owner, start, end } = cases[index];
    assert.deepEqual(
      issues(tree),
      [
        {
          outcome: "invalid_syntax",
          reason,
          start: [0, start],
          end: [0, end],
        },
      ],
      sources[index],
    );
    const parent = [...walk(tree)].find((node) =>
      node.children.some((child) => child.type === "syntax_issue"),
    );
    assert.equal(parent.type, owner, sources[index]);
    const dictionary = tree.children.find((node) => node.type === "dictionary");
    assert.equal(
      dictionary.children.filter((node) => node.type === "entry").length,
      2,
      sources[index],
    );
    assert.ok(
      [...walk(tree)].every((node) => node.type !== "ERROR"),
      sources[index],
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

test("every prefix of valid nested literals can be completed without an invalid issue", () => {
  const complete = [
    String.raw`{'key': [r'raw\text', u'\x12\u1234\U00012345\N{LATIN CAPITAL LETTER A}', -123], 'b': '''line
2''', 'e': {}}`,
    "{# comment\r\n'a' \\\n: + \\\n2, 'b': ['a' # join\n'b']}",
    String.raw`{'k': [b'\x00\377' rb'a', T'{1}' Rt'\x1']}`,
    "(({'k': [0x_E + --0b_1, 0o7, 0_0, True, False, f'{2:03d}']}))",
    "{'k': f'{'a'}'}",
    "{'k':f'{'}'}'}",
    `{"k": fr"{["a"][0]}"}`,
    "{'k': f'''{'''a\nb'''}'''}",
    "{'k': f'{'a\\\nb' + 'c'}'}",
  ];
  const sources = complete.flatMap((source) =>
    Array.from({ length: source.length + 1 }, (_, length) =>
      source.slice(0, length),
    ),
  );
  const trees = parseMany(sources);
  for (const [index, tree] of trees.entries()) {
    assert.equal(tree.type, "source_file", sources[index]);
    assert.ok(
      [...walk(tree)].every((node) => node.type !== "ERROR"),
      sources[index],
    );
    assert.ok(
      issues(tree).every((issue) => issue.outcome === "incomplete_syntax"),
      sources[index],
    );
  }
  for (const tree of parseMany(complete)) assert.deepEqual(issues(tree), []);
});

test("comments and continuations stay separate extras and leave the next indentation visible", () => {
  const parser = new Parser();
  parser.setLanguage(language);
  const source =
    "\n  # pre\r\n \t#\n  \\\n{'k': [\n# one\n #two\n\\\n\n#three\r\n]}";
  const root = parser.parse(source).rootNode;
  assert.equal(root.hasError, false);
  const extras = new Parser.Query(
    language,
    "[(comment) (line_continuation)] @extra",
  );
  assert.deepEqual(
    extras
      .captures(root)
      .map(({ node }) => [
        node.parent?.type,
        node.isExtra,
        node.text,
        node.children.map((child) => child.text),
      ]),
    [
      ["source_file", true, "# pre", ["#", " pre"]],
      ["source_file", true, "#", ["#"]],
      ["source_file", true, "\\\n", ["\\"]],
      ["list", true, "# one", ["#", " one"]],
      ["list", true, "#two", ["#", "two"]],
      ["list", true, "\\\n", ["\\"]],
      ["list", true, "#three", ["#", "three"]],
    ],
  );
  assert.deepEqual(
    root.descendantsOfType("invalid_indentation").map((node) => node.text),
    ["  "],
  );
});

test("layout between container tokens preserves values and ownership", () => {
  const layouts = [
    " ",
    "\t",
    "\f",
    "\n",
    "\r",
    "\r\n",
    "# comment\n",
    "\\\n",
    "\\\r\n",
  ];
  const tokens = ["{", "'key'", ":", "[", "+", "12", ",", "{", "}", "]", "}"];
  const sources = layouts.map((layout) => tokens.join(layout));
  for (const tree of parseMany(sources)) {
    assert.deepEqual(issues(tree), []);
    const semantic = [...walk(tree)].filter((node) =>
      ["dictionary", "entry", "list", "integer"].includes(node.type),
    );
    assert.deepEqual(
      semantic.map((node) => [node.type, node.field]),
      [
        ["dictionary", "body"],
        ["entry", "entry"],
        ["list", "value"],
        ["integer", "element"],
        ["dictionary", "element"],
      ],
    );
  }
});

test("single token insertions keep supported recovery inside public syntax issues", () => {
  const source = "{'a':[1,'x',{'b':2}]}";
  const insertions = [
    ":",
    ",",
    "}",
    "]",
    "{",
    "[",
    "'",
    '"',
    "r",
    "-",
    "#",
    "\\",
    "\0",
    "@",
  ];
  const sources = [
    ...new Set(
      insertions.flatMap((inserted) =>
        Array.from(
          { length: source.length + 1 },
          (_, index) => source.slice(0, index) + inserted + source.slice(index),
        ),
      ),
    ),
  ];
  const sourcesPerBatch = 64;
  for (let offset = 0; offset < sources.length; offset += sourcesPerBatch) {
    const batch = sources.slice(offset, offset + sourcesPerBatch);
    for (const [index, tree] of parseMany(batch).entries()) {
      assert.equal(tree.type, "source_file", batch[index]);
      assert.ok(
        [...walk(tree)].every((node) => node.type !== "ERROR"),
        batch[index],
      );
    }
  }
});

test("non-ASCII runs in bytes literals keep one issue across UTF-16 buffer boundaries", () => {
  const parser = new Parser();
  parser.setLanguage(language);
  for (const [prefix, run] of [
    ["b'", "😀é"],
    ["br'a\\", "é😀漢"],
    ["rb'", "猫"],
    ["b'\\x1", "é"],
  ]) {
    const start = `{'k':${prefix}`;
    const source = `${start}${run}x'}`;
    for (let bufferSize = 2; bufferSize <= source.length; bufferSize++) {
      const root = parser.parse(source, null, { bufferSize }).rootNode;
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
  const parser = new Parser();
  parser.setLanguage(language);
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
  const parser = new Parser();
  parser.setLanguage(language);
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
  const parser = new Parser();
  parser.setLanguage(language);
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

test("format fields separate delimiters, conversion, nested fields and continuous format text", () => {
  const parser = new Parser();
  parser.setLanguage(language);
  const leaves = (node) =>
    node.childCount ? node.children.flatMap(leaves) : [node.text];
  for (const [body, expected] of Object.entries({
    "{2:03d}": ["{", "2", ":", "03d", "}"],
    "{x:>8}": ["{", "x", ":", ">8", "}"],
    "{ x = !r:>8}": ["{", "x", "=", "!", "r", ":", ">8", "}"],
    "{x:>10.{p}f}": ["{", "x", ":", ">10.", "{", "p", "}", "f", "}"],
    "{x:>{𝒜 #c\n}}": ["{", "x", ":", ">", "{", "𝒜", "#", "c", "}", "}"],
    "{x:ab\\x41cd}": ["{", "x", ":", "ab", "\\x", "41", "cd", "}"],
    "{𝒜:>8}": ["{", "𝒜", ":", ">8", "}"],
  })) {
    const source = `{'k':f'${body}'}`;
    for (const bufferSize of [2, 32768]) {
      const root = parser.parse(source, null, { bufferSize }).rootNode;
      assert.equal(root.hasError, false, source);
      assert.equal(root.descendantsOfType("syntax_issue").length, 0, source);
      assert.deepEqual(
        leaves(root.descendantsOfType("format_field")[0]),
        expected,
        source,
      );
    }
  }
});
