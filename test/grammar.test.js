import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import language from "@konomanoasa/tree-sitter-gyp";
import Parser from "tree-sitter";
import { issues, walk } from "./support/cst.js";
import { createParser, parse, parseMany } from "./support/parser.js";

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
    "a<|tag(b^m(c)d": ["a<|tag(b", "^", "m", "(", "c", ")", "d"],
    "<a<b(name)": ["<a", "<", "b", "(", "name", ")"],
    "<|m( a\\tb )": ["<", "|", "m", "(", " a", "\\t", "b ", ")"],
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
    ["'^tag(name)'", ["pattern"]],
    ["r'^|tag(out.txt a b)'", ["pattern"]],
    ["'<|@(name)'", ["pattern"]],
    ["r'<|(paths.txt a b)'", ["file_list_expansion"]],
    ["'>|tag(paths.txt a b)'", ["file_list_expansion"]],
    ["'>tag(name)'", ["variable_expansion"]],
    ["'<@my.tag-2(name)'", ["variable_expansion"]],
    ["r'(?P<n>a(b))'", ["variable_expansion"]],
    [String.raw`'\x3c\x7c(paths.txt a b)'`, []],
    [String.raw`'<t\x61g(name)'`, []],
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
  const parser = createParser();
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

test("format fields separate delimiters, conversion, nested fields and continuous format text", () => {
  const parser = createParser();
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

test("Python group headers, flags and escape categories stay inside static patterns", () => {
  const cases = [
    ["^tag(x)|<dir/path(x)|<名(x)", ["start_anchor", "capturing_group"]],
    [
      "(?P<name>a)(?P=name)(?(name)b|c)",
      ["named_capturing_group", "named_backreference", "conditional_group"],
    ],
    [
      "(?=a)(?!b)(?<=c)(?<!d)(?>e)(?:f)",
      [
        "positive_lookahead_assertion",
        "negative_lookahead_assertion",
        "positive_lookbehind_assertion",
        "negative_lookbehind_assertion",
        "atomic_group",
        "non_capturing_group",
      ],
    ],
    [
      "(?#first)(?i)(?x) a(?-x: b)",
      [
        "comment_group",
        "global_flags",
        "verbose_whitespace",
        "scoped_flags_group",
      ],
    ],
    [
      String.raw`\b(a)\1\A[\b]\d\123\x2e\u0041\N{FULL STOP}\Z`,
      [
        "word_boundary_escape",
        "numeric_backreference",
        "anchor_escape",
        "backspace_escape",
        "character_class_escape",
        "octal_escape",
        "hex_escape",
        "unicode_escape",
        "named_unicode_escape",
      ],
    ],
    [
      "[^]a-z-]|a{,2}?|b++",
      ["character_class", "class_range", "repetition", "quantifier"],
    ],
    [
      String.raw`(?x)\d +&&(?#c)`,
      ["repetition", "verbose_whitespace", "comment_group"],
    ],
    [
      "a(?#)(((a(?#)a(?#)a(?#))(?#))(?#)a(?#))(?#)a(?#)++",
      ["repetition", "comment_group"],
    ],
  ];
  const sources = cases.map(
    ([pattern]) => `{'sources/': [['exclude', r'${pattern}']]}`,
  );
  for (const [i, tree] of parseMany(sources).entries()) {
    assert.deepEqual(issues(tree), [], sources[i]);
    const names = [...walk(tree)].map((node) => node.type);
    assert.ok(
      names.includes("pattern") && !names.includes("ERROR"),
      sources[i],
    );
    for (const kind of cases[i][1])
      assert.ok(names.includes(kind), `${sources[i]}: ${kind}`);
  }
});

test("leading comments, global flags and verbose layout belong to the pattern with or without a body", () => {
  const prefix = "(?#first)(?i)(?x) #note\\n";
  const children = [
    [null, "comment_group"],
    [null, "global_flags"],
    [null, "global_flags"],
    [null, "verbose_whitespace"],
    [null, "verbose_comment"],
    [null, "verbose_whitespace"],
  ];
  for (const [suffix, expected] of [
    ["", children],
    ["a(?#last)", [...children, ["body", "alternation"]]],
  ]) {
    const source = `{'sources/': [['include', '${prefix}${suffix}']]}`;
    const tree = parse(source);
    assert.deepEqual(issues(tree), [], source);
    const pattern = [...walk(tree)].find((node) => node.type === "pattern");
    assert.ok(pattern, source);
    assert.deepEqual(
      pattern.children.map((node) => [node.field, node.type]),
      expected,
      source,
    );
  }
});

test("regex faults have local reasons and preserve the following include pair", () => {
  const cases = [
    ["[ab", "missing_regex_class_close"],
    ["a(b", "missing_regex_group_close"],
    ["a)", "unexpected_regex_close"],
    ["a**", "invalid_regex_quantifier"],
    ["{4,2}", "invalid_regex_quantifier"],
    ["a{1}{4294967295}", "invalid_regex_quantifier"],
    [String.raw`[\d-z]`, "invalid_regex_range"],
    [String.raw`[a-\d]`, "invalid_regex_range"],
    [String.raw`[z-\q]`, "invalid_regex_escape"],
    [String.raw`\q`, "invalid_regex_escape"],
    [String.raw`\400`, "invalid_regex_escape"],
    [String.raw`\x2`, "invalid_regex_escape"],
    [String.raw`\q*`, "invalid_regex_escape"],
    ["a)(?#c)+?b", "unexpected_regex_close"],
    ["(?(1)a|b|c)", "extra_regex_branch"],
    ["a(?i)", "invalid_regex_group"],
    ["(?q:a)", "invalid_regex_group"],
    ["(?i-:a)", "invalid_regex_group"],
    ["(?-a:b)", "invalid_regex_group"],
    ["(?i-L:b)", "invalid_regex_group"],
    ["(?a-u:b)", "invalid_regex_group"],
    ["(?P<>a)", "invalid_regex_group"],
    ["(?()a|b)", "invalid_regex_group"],
    [String.raw`(?\)a)`, "invalid_regex_group"],
    [String.raw`(?i\\)`, "invalid_regex_group"],
  ];
  const sources = cases.map(
    ([pattern]) =>
      `{'sources/': [['exclude', r'${pattern}'], ['include', '.']]}`,
  );
  for (const [i, tree] of parseMany(sources).entries()) {
    const nodes = [...walk(tree)];
    assert.equal(
      nodes.filter((node) => node.type === "pattern").length,
      2,
      sources[i],
    );
    assert.ok(
      nodes.every((node) => node.type !== "ERROR"),
      sources[i],
    );
    assert.deepEqual(
      issues(tree).map(({ outcome, reason }) => [outcome, reason]),
      [["invalid_syntax", cases[i][1]]],
      sources[i],
    );
  }
});

test("a group name extends to its own terminator across other delimiters", () => {
  const cases = [
    { pattern: "(?P<a)b>c)", owner: "named_capturing_group", name: "a)b" },
    { pattern: "(?P<)>c)", owner: "named_capturing_group", name: ")" },
    {
      pattern: "(?P<a)(?P<b>c)",
      owner: "named_capturing_group",
      name: "a)(?P<b",
    },
    { pattern: "(?P=a>b)", owner: "named_backreference", name: "a>b" },
    { pattern: "(?(a>b)c)", owner: "conditional_group", name: "a>b" },
  ];
  const sources = cases.map(
    ({ pattern }) => `{'sources/': [['include', r'${pattern}']]}`,
  );
  for (const [i, tree] of parseMany(sources).entries()) {
    const { owner, name } = cases[i];
    assert.deepEqual(issues(tree), [], sources[i]);
    assert.deepEqual(
      [...walk(tree)].flatMap((node) =>
        node.children
          .filter((child) => child.type === "group_name")
          .map(({ start, end }) => [
            node.type,
            sources[i].slice(start[1], end[1]),
          ]),
      ),
      [[owner, name]],
      sources[i],
    );
  }
});

test("an unterminated group name covers the rest of the pattern", () => {
  const cases = ["?P<a)b|c", "?P<a", "?P=a|b", "?(a|b"];
  const prefix = "{'sources/': [['include', r'(";
  const sources = cases.map(
    (header) => `${prefix}${header}'], ['include', '.']]}`,
  );
  for (const [i, tree] of parseMany(sources).entries()) {
    const start = prefix.length;
    const end = start + cases[i].length;
    assert.deepEqual(
      issues(tree).map((issue) => [
        issue.outcome,
        issue.reason,
        issue.start[1],
        issue.end[1],
      ]),
      [
        ["invalid_syntax", "invalid_regex_group", start, end],
        ["invalid_syntax", "missing_regex_group_close", end, end],
      ],
      sources[i],
    );
  }
});

test("quantifiers retain written counts regardless of magnitude or bound order", () => {
  const cases = [
    ["{4294967294}", [["count", "4294967294"]]],
    ["{4294967295}", [["count", "4294967295"]]],
    ["{4294967296,}", [["minimum", "4294967296"]]],
    ["{,4294967295}", [["maximum", "4294967295"]]],
    [
      "{2,1}",
      [
        ["minimum", "2"],
        ["maximum", "1"],
      ],
    ],
    [
      "{0004,02}?",
      [
        ["minimum", "0004"],
        ["maximum", "02"],
      ],
    ],
    [
      "{18446744073709551616,1}+",
      [
        ["minimum", "18446744073709551616"],
        ["maximum", "1"],
      ],
    ],
  ];
  const sources = cases.map(
    ([quantifier]) => `{'sources/': [['exclude', r'a${quantifier}']]}`,
  );
  for (const [i, tree] of parseMany(sources).entries()) {
    const source = sources[i];
    const [spelling, counts] = cases[i];
    assert.equal(tree.hasError, false, source);
    assert.deepEqual(issues(tree), [], source);
    const quantifier = [...walk(tree)].find(
      (node) => node.type === "quantifier",
    );
    assert.ok(quantifier, source);
    assert.equal(
      source.slice(quantifier.start[1], quantifier.end[1]),
      spelling,
      source,
    );
    assert.deepEqual(
      quantifier.children
        .filter((child) => child.type === "decimal_digits")
        .map((child) => [
          child.field,
          source.slice(child.start[1], child.end[1]),
        ]),
      counts,
      source,
    );
  }
});

test("only the regex operator decoded from an extendable octal escape can change at EOF", () => {
  const invalid = "invalid_syntax";
  const incomplete = "incomplete_syntax";
  const quantifier = "invalid_regex_quantifier";
  const close = "unexpected_regex_close";
  const cases = [
    [
      "'a**\\52",
      [
        ["*", invalid, quantifier],
        ["\\52", incomplete, quantifier],
      ],
    ],
    ["'a**\\520", [["*", invalid, quantifier]]],
    ["'a*\\52", [["\\52", incomplete, quantifier]]],
    ["'a*\\520", []],
    ["'\\53", [["\\53", incomplete, quantifier]]],
    ["'a*+\\77", [["\\77", incomplete, quantifier]]],
    ["'a\\51", [["\\51", incomplete, close]]],
    ["'a\\510", []],
    ["'a*\\052", [["\\052", invalid, quantifier]]],
    ["'a*\\52'", [["\\52", invalid, quantifier]]],
    ["'a\\51b", [["\\51", invalid, close]]],
    ["'a**\\53", [["*\\53", invalid, quantifier]]],
    ["'a*\\77", []],
    ["'(a\\51", []],
    ["r'a*\\52", []],
  ];
  const sources = cases.map(
    ([literal]) => `{'sources/': [['include', ${literal}`,
  );
  for (const [i, tree] of parseMany(sources).entries()) {
    const source = sources[i];
    assert.equal(tree.hasError, false, source);
    const pattern = [...walk(tree)].find((node) => node.type === "pattern");
    assert.ok(pattern, source);
    assert.deepEqual(
      issues(pattern).map(({ start, end, outcome, reason }) => [
        source.slice(start[1], end[1]),
        outcome,
        reason,
      ]),
      cases[i][1],
      source,
    );
  }
});

test("only repairable regex headers, escapes and ranges are incomplete at EOF", () => {
  const group = "invalid_regex_group";
  const regexEscape = "invalid_regex_escape";
  const range = "invalid_regex_range";
  const cases = [
    [String.raw`'(?\4`, group, "1a)"],
    [String.raw`'(?\6`, group, null],
    [String.raw`'(?<\4`, group, "1a)"],
    [String.raw`'(?P\7`, group, "4name>.)"],
    [String.raw`'(?P<\51`, group, "0>.)"],
    ["'(?P<name)", group, ">.)"],
    [String.raw`'(?i\5`, group, "1"],
    [String.raw`'(?-\15`, group, "1:a)"],
    [String.raw`'(?u\14`, group, "1)"],
    [String.raw`'(?\11`, group, "4)"],
    ["'(?ims-", group, "x:a)"],
    ["'(?imsx-", group, "x:a)"],
    [String.raw`'(?imsx-\1`, group, "51:a)"],
    [String.raw`'\\x\6`, regexEscape, "0a"],
    [String.raw`'\\x\01`, regexEscape, null],
    [String.raw`'\\U\7`, regexEscape, null],
    [String.raw`'\\N\17`, regexEscape, "3SPACE}"],
    [String.raw`'[\\\70`, regexEscape, "0]"],
    [String.raw`'[\\40\60`, regexEscape, "0]"],
    [String.raw`'\\40\60`, regexEscape, "0"],
    [String.raw`'[\d-\13`, range, "5"],
    [String.raw`'[\d-\14`, range, null],
    ["r'abc\\", regexEscape, "."],
  ];
  const sources = cases.map(
    ([literal]) => `{'sources/': [['include', ${literal}`,
  );
  const repairs = [];
  for (const [i, tree] of parseMany(sources).entries()) {
    const [, reason, suffix] = cases[i];
    assert.equal(tree.hasError, false, sources[i]);
    assert.deepEqual(
      issues(tree)
        .filter((issue) => issue.reason === reason)
        .map((issue) => issue.outcome),
      [suffix === null ? "invalid_syntax" : "incomplete_syntax"],
      sources[i],
    );
    if (suffix !== null) repairs.push(`${sources[i]}${suffix}']]}`);
  }
  for (const [i, tree] of parseMany(repairs).entries()) {
    assert.equal(tree.hasError, false, repairs[i]);
    assert.deepEqual(issues(tree), [], repairs[i]);
    assert.ok(
      [...walk(tree)].some((node) => node.type === "pattern"),
      repairs[i],
    );
  }
});

test("class ranges keep reversed endpoints and diagnose only missing delimiters at EOF", () => {
  const cases = [
    ["r'[z-a]'", "z", "a", null],
    [String.raw`r'[\xff-\x01]'`, String.raw`\xff`, String.raw`\x01`, null],
    [String.raw`r'[0-\1`, "0", String.raw`\1`, "incomplete_syntax"],
    [String.raw`r'[a-\17`, "a", String.raw`\17`, "incomplete_syntax"],
    [String.raw`'[0-\1`, "0", String.raw`\1`, "incomplete_syntax"],
    [String.raw`'[0-\\7`, "0", String.raw`\\7`, "incomplete_syntax"],
    [String.raw`r'[0-\4`, "0", String.raw`\4`, "incomplete_syntax"],
    [String.raw`r'[0-\1a`, "0", String.raw`\1`, "incomplete_syntax"],
    [String.raw`r'[0-\x01`, "0", String.raw`\x01`, "incomplete_syntax"],
    [String.raw`'[a-\\0\1`, "a", String.raw`\\0`, "incomplete_syntax"],
    [
      String.raw`'[\\xff-\\17\67`,
      String.raw`\\xff`,
      String.raw`\\17\67`,
      "incomplete_syntax",
    ],
    ["r'[b-a", "b", "a", "incomplete_syntax"],
    [String.raw`r'[0-\1'`, "0", String.raw`\1`, "invalid_syntax"],
  ];
  const sources = cases.map(
    ([literal, , , outcome]) =>
      `{'sources/': [['include', ${literal}${outcome === "incomplete_syntax" ? "" : "]]}"}`,
  );
  for (const [i, tree] of parseMany(sources).entries()) {
    const source = sources[i];
    const [, start, end, outcome] = cases[i];
    assert.equal(tree.hasError, false, source);
    const pattern = [...walk(tree)].find((node) => node.type === "pattern");
    assert.ok(pattern, source);
    const range = [...walk(pattern)].find(
      (node) => node.type === "class_range",
    );
    assert.ok(range, source);
    assert.deepEqual(
      range.children
        .filter((node) => node.named)
        .map((node) => [node.field, source.slice(node.start[1], node.end[1])]),
      [
        ["start", start],
        ["end", end],
      ],
      source,
    );
    assert.deepEqual(
      issues(pattern).map((issue) => [issue.outcome, issue.reason]),
      outcome ? [[outcome, "missing_regex_class_close"]] : [],
      source,
    );
  }
});

test("a host line continuation between decoded units preserves the regex hierarchy", () => {
  const shape = (node) => [
    node.type,
    node.field,
    ...node.children
      .filter((child) => child.type !== "escape_sequence")
      .map(shape),
  ];
  for (const body of [
    "[a-z]{2,3}?",
    "(?x:(a) b)|(?P<n>c)(?P=n)",
    String.raw`(?#c)a\x2e`,
    "(?#",
  ]) {
    const units = Array.from(body, (c) => `\\x${c.charCodeAt(0).toString(16)}`);
    const sources = [`{'sources/': [['include', r'${body}']]}`];
    for (let i = 0; i <= units.length; i++) {
      const literal = `${units.slice(0, i).join("")}\\\n${units.slice(i).join("")}`;
      sources.push(`{'sources/': [['include', '${literal}']]}`);
    }
    const trees = parseMany(sources);
    const expected = shape(
      [...walk(trees[0])].find((n) => n.type === "pattern"),
    );
    for (const [i, tree] of trees.entries()) {
      assert.equal(tree.hasError, false, sources[i]);
      const pattern = [...walk(tree)].find((n) => n.type === "pattern");
      assert.ok(pattern, sources[i]);
      assert.deepEqual(shape(pattern), expected, sources[i]);
    }
  }
});

test("a host line continuation in a pattern is an extra that queries find under its parent", () => {
  const root = createParser().parse(
    "{'sources/': [['include', 'a\\\n[\\\nb-\\\nc]\\\n*']]}",
  ).rootNode;
  for (const { parent, start } of [
    { parent: "concatenation", start: 28 },
    { parent: "character_class", start: 31 },
    { parent: "class_range", start: 35 },
    { parent: "repetition", start: 39 },
  ]) {
    const query = new Parser.Query(
      language,
      `(${parent} (escape_sequence) @continuation) @parent`,
    );
    const [match, ...others] = query.matches(root);
    assert.deepEqual(others, [], parent);
    const [owner, continuation] = match.captures.map(({ node }) => node);
    assert.deepEqual(
      [continuation.startIndex, continuation.text, continuation.isExtra],
      [start, "\\\n", true],
      parent,
    );
    const position = owner.children.findIndex(
      ({ id }) => id === continuation.id,
    );
    assert.equal(owner.fieldNameForChild(position), undefined, parent);
  }
});

test("a line continuation that ends an unfinished regex construct stays outside its issue", () => {
  const cases = [
    [String.raw`(?\\`, "invalid_regex_group", 28, 31],
    [String.raw`(?i\\`, "invalid_regex_group", 28, 32],
    [String.raw`(?P<a\\`, "invalid_regex_group", 28, 34],
    [String.raw`[\\`, "invalid_regex_escape", 28, 30],
    [String.raw`\\N{\\`, "invalid_regex_escape", 27, 33],
  ];
  const sources = cases.map(
    ([pattern]) => `{'sources/': [['include', '${pattern}\\\n']]}`,
  );
  for (const [i, tree] of parseMany(sources).entries()) {
    const [, reason, start, end] = cases[i];
    assert.deepEqual(
      issues(tree)
        .filter((item) => item.reason === reason)
        .map((item) => [item.start, item.end]),
      [
        [
          [0, start],
          [0, end],
        ],
      ],
      sources[i],
    );
    assert.deepEqual(
      [...walk(tree)]
        .filter((node) => node.type === "escape_sequence")
        .map((node) => [node.start, node.end]),
      [
        [
          [0, end],
          [1, 0],
        ],
      ],
      sources[i],
    );
  }
});

test("top-level layout follows physical and logical line boundaries for every newline form", () => {
  const cases = [
    [" {}", true],
    ["\t{}", true],
    ["\n {}", false],
    ["# comment\n\t{}", false],
    ["\n \f{}", true],
    ["\f {}", false],
    ["\n \t# comment\n{}", true],
    ["\n \t\n{}", true],
    ["{}\n ", false],
    ["{}\n \n", true],
    ["{}\n # comment", true],
    ["\\\n {}", false],
    ["\n \\\n\f{}", false],
    ["\n \\\n\n{}", true],
    ["\n \\\n# comment\n{}", true],
    ["{}\\\n ", true],
    ["{}\\\n", false],
    ["{}\n \\\n\\\n\n", true],
    ["{}\n \\\n\f", false],
    ["{\n \t'a': [\n 1\n ]\n }", true],
  ];
  const examples = ["\n", "\r\n", "\r"].flatMap((newline) =>
    cases.map(([source, accepted]) => ({
      source: String(source).replaceAll("\n", newline),
      accepted,
    })),
  );
  for (const [index, tree] of parseMany(
    examples.map(({ source }) => source),
  ).entries()) {
    const { source, accepted } = examples[index];
    assert.equal(
      [...walk(tree)].some((node) => node.type === "ERROR"),
      false,
      JSON.stringify(source),
    );
    assert.equal(issues(tree).length === 0, accepted, JSON.stringify(source));
    assert.equal(
      tree.children.filter((node) => node.field === "body").length,
      1,
      JSON.stringify(source),
    );
  }
});

test("root scalars join only within a logical line while container elements allow ordinary newlines", () => {
  const separators = [
    { text: " ", joined: true, indented: false },
    { text: "\n", joined: false, indented: false },
    { text: "\n ", joined: false, indented: true },
    { text: " #c\n ", joined: false, indented: true },
    { text: " #c\\\n ", joined: false, indented: true },
    { text: "\\\n ", joined: true, indented: false },
    { text: " \\ ", joined: true, indented: false },
    { text: "\\\n \\\n ", joined: true, indented: false },
    { text: "\\\n\n ", joined: false, indented: true },
    { text: "\\\n#c\n ", joined: false, indented: true },
    { text: "\n \f", joined: false, indented: false },
  ];
  const scalars = [
    { left: "'a'", right: "r'b'", type: "string" },
    { left: "'''a\nb'''", right: "u'b'", type: "string" },
    { left: "-", right: "1", type: "integer" },
    { left: "+", right: "1", type: "integer" },
  ];
  for (const newline of ["\n", "\r\n", "\r"]) {
    for (const scalar of scalars) {
      const examples = separators.flatMap(({ text, joined, indented }) => {
        const expression = `${scalar.left}${text}${scalar.right}`.replaceAll(
          "\n",
          newline,
        );
        return [
          { source: expression, joined, indented },
          { source: `{}\n${expression}`, joined, indented },
          { source: `{'x':${expression}}`, joined: true, indented: false },
          { source: `[${expression}]`, joined: true, indented: false },
        ];
      });
      for (const [i, tree] of parseMany(
        examples.map(({ source }) => source),
      ).entries()) {
        const example = examples[i];
        const message = JSON.stringify(example.source);
        const nodes = [...walk(tree)];
        assert.ok(
          nodes.every((node) => node.type !== "ERROR"),
          message,
        );
        const values = nodes.filter(
          (node) => node.type === scalar.type && node.field !== "key",
        );
        assert.equal(values.length, example.joined ? 1 : 2, message);
        const reasons = issues(tree).map(({ reason }) => reason);
        assert.equal(
          reasons.includes("invalid_indentation"),
          example.indented,
          message,
        );
        assert.equal(
          reasons.includes("missing_digits"),
          scalar.type === "integer" && !example.joined,
          message,
        );
        if (scalar.type === "string") {
          assert.deepEqual(
            values.map(
              (node) =>
                node.children.filter((child) => child.field === "literal")
                  .length,
            ),
            example.joined ? [2] : [1, 1],
            message,
          );
        }
      }
    }
  }
});

test("separators between root parentheses are unexpected tokens that keep the parentheses open", () => {
  const cases = [
    { source: "(,{})", separators: [1], body: [2, 4] },
    { source: "({}:)", separators: [3], body: [1, 3] },
    { source: "((:,{}),)", separators: [2, 3, 7], body: [4, 6] },
  ];
  const sources = cases.map(({ source }) => source);
  for (const [i, tree] of parseMany(sources).entries()) {
    const { source, separators, body } = cases[i];
    assert.equal(tree.hasError, false, source);
    assert.deepEqual(
      issues(tree),
      separators.map((column) => ({
        outcome: "invalid_syntax",
        reason: "unexpected_token",
        start: [0, column],
        end: [0, column + 1],
      })),
      source,
    );
    assert.deepEqual(
      tree.children
        .filter(({ field }) => field === "body")
        .map(({ type, start, end }) => [type, start[1], end[1]]),
      [["dictionary", ...body]],
      source,
    );
  }
});

test("Unicode escape prefixes that cannot complete within U+10FFFF stay invalid at EOF and before NUL", () => {
  const [eof, nul, completable] = parseMany([
    "{'': '\\U0011",
    "{'': '\\U0011\0'}",
    "{'': '\\U0010",
  ]);
  const prefix = { reason: "invalid_escape", start: [0, 6], end: [0, 12] };
  assert.deepEqual(issues(eof), [
    { outcome: "invalid_syntax", ...prefix },
    {
      outcome: "incomplete_syntax",
      reason: "missing_string_close",
      start: [0, 12],
      end: [0, 12],
    },
    {
      outcome: "incomplete_syntax",
      reason: "missing_dictionary_close",
      start: [0, 12],
      end: [0, 12],
    },
  ]);
  assert.deepEqual(issues(nul), [
    { outcome: "invalid_syntax", ...prefix },
    {
      outcome: "invalid_syntax",
      reason: "invalid_character",
      start: [0, 12],
      end: [0, 13],
    },
  ]);
  assert.deepEqual(issues(completable)[0], {
    outcome: "incomplete_syntax",
    ...prefix,
  });
});

test("bytes literals split byte escapes but leave Unicode escape payloads as text", () => {
  const source = String.raw`{'k':B'\xFF\377\u1\U2\N{x}' + 'text'}`;
  const tree = parse(source);
  assert.equal(tree.hasError, false);
  assert.deepEqual(issues(tree), []);
  const literal = [...walk(tree)].find(
    (node) => node.type === "string_literal" && node.start[1] === 5,
  );
  assert.deepEqual(
    literal.children
      .filter((node) => node.field === "content")
      .map((node) => [node.type, source.slice(node.start[1], node.end[1])]),
    [
      ["escape_sequence", "\\xFF"],
      ["escape_sequence", "\\377"],
      ["escape_sequence", "\\u"],
      ["string_content", "1"],
      ["escape_sequence", "\\U"],
      ["string_content", "2"],
      ["escape_sequence", "\\N"],
      ["string_content", "{x}"],
    ],
  );
});

test("adjacent literals report only incompatible kinds and preserve each literal", () => {
  const cases = [
    ["{'k':'a' rb'b' f'c'}", "rb'b'"],
    ["{'k':t'a' b'b' rt'c'}", "b'b'"],
    ["{'k':b'a' t'b'}", "t'b'"],
    ["{t'a' 'b':1}", "'b'"],
    ["{b'a' 'b':1}", "'b'"],
    ["{'k':f'a' T'b'}", "T'b'"],
  ];
  for (const [i, tree] of parseMany(
    cases.map(([source]) => source),
  ).entries()) {
    const [source, bad] = cases[i];
    const start = source.indexOf(bad);
    assert.equal(tree.hasError, false, source);
    assert.deepEqual(
      issues(tree),
      [
        {
          outcome: "invalid_syntax",
          reason: "mixed_string_literal",
          start: [0, start],
          end: [0, start + bad.length],
        },
      ],
      source,
    );
    const mixed = [...walk(tree)].find(
      (node) => node.type === "mixed_string_literal",
    );
    assert.deepEqual(
      mixed.children.map(({ field, type }) => [field, type]),
      [["literal", "string_literal"]],
      source,
    );
  }
});

test("an adjacent raw bytes prefix at EOF has its own missing opening quote", () => {
  const tree = parse("{'a': 'b' rb");
  assert.deepEqual(issues(tree), [
    {
      outcome: "invalid_syntax",
      reason: "mixed_string_literal",
      start: [0, 10],
      end: [0, 12],
    },
    {
      outcome: "incomplete_syntax",
      reason: "missing_string_open",
      start: [0, 12],
      end: [0, 12],
    },
    {
      outcome: "incomplete_syntax",
      reason: "missing_dictionary_close",
      start: [0, 12],
      end: [0, 12],
    },
  ]);
});

test("EOF prefix issues are incomplete only when a boolean completion removes them", () => {
  const mixed = "mixed_string_literal";
  const extra = "extra_root_value";
  const incomplete = "incomplete_syntax";
  const invalid = "invalid_syntax";
  const cases = [
    ["['a'", "T", "rue", mixed, incomplete],
    ["{b'a' ", "Tr", "ue", mixed, incomplete],
    ["t'a'", "F", "alse", mixed, incomplete],
    ["'a'", "t", "''", mixed, invalid],
    ["'a'", "TR", "''", mixed, invalid],
    ["b'a'", "f", "''", mixed, invalid],
    ["+", "T", "rue", extra, incomplete],
    ["(- ", "Tr", "ue", extra, incomplete],
    ["1+-\\\n", "F", "alse", extra, incomplete],
    ["+\0", "T", "rue", extra, incomplete],
    ["+\n", "T", "rue", extra, invalid],
    ["{}", "F", "alse", extra, invalid],
    ["+", "t", "''", extra, invalid],
  ];
  const sources = cases.map(([before, word]) => before + word);
  const completions = sources.map((source, i) => source + cases[i][2]);
  for (const [i, tree] of parseMany(sources).entries()) {
    const [before, word, , reason, outcome] = cases[i];
    const lines = before.split("\n");
    const row = lines.length - 1;
    const column = lines[row].length;
    const end = [row, column + word.length];
    assert.equal(tree.hasError, false, sources[i]);
    assert.deepEqual(
      issues(tree)
        .filter((item) =>
          [mixed, extra, "missing_string_open"].includes(item.reason),
        )
        .map((item) => [item.reason, item.outcome, item.start, item.end]),
      [
        [reason, outcome, [row, column], end],
        ["missing_string_open", incomplete, end, end],
      ],
      sources[i],
    );
  }
  for (const [i, tree] of parseMany(completions).entries()) {
    const [, , , reason, outcome] = cases[i];
    assert.equal(tree.hasError, false, completions[i]);
    assert.deepEqual(
      issues(tree)
        .filter((item) => item.reason === reason)
        .map((item) => item.outcome),
      outcome === incomplete ? [] : [invalid],
      completions[i],
    );
  }
});

test("root sign ends before an ordinary newline or comment and leaves following digits independent", () => {
  const cases = [
    { source: "-\n 1", boundary: [0, 1] },
    { source: "+ #c\n 1", boundary: [0, 2] },
  ];
  for (const [i, tree] of parseMany(
    cases.map(({ source }) => source),
  ).entries()) {
    const { source, boundary } = cases[i];
    const found = issues(tree);
    assert.deepEqual(
      found.map(({ reason }) => reason),
      [
        "non_dictionary_root",
        "missing_digits",
        "invalid_indentation",
        "extra_root_value",
      ],
      source,
    );
    assert.deepEqual(
      found[1],
      {
        reason: "missing_digits",
        outcome: "invalid_syntax",
        start: boundary,
        end: boundary,
      },
      source,
    );
    const integers = [...walk(tree)].filter((node) => node.type === "integer");
    assert.deepEqual(integers[0].end, boundary);
    assert.deepEqual(integers[1].start, [1, 1]);
    assert.equal(
      integers[0].children.some((node) => node.field === "digits"),
      false,
    );
    assert.equal(integers[1].children[0].type, "decimal_digits");
    if (source.includes("#"))
      assert.ok(tree.children.some((node) => node.type === "comment"));
  }
});

test("indentation outcomes depend on whether EOF additions can resolve the logical line", () => {
  const prefixes = [
    { source: "{}\n ", columns: [[1, 0, 1]] },
    {
      source: "{}\n \\\n\t",
      columns: [
        [1, 0, 1],
        [2, 0, 1],
      ],
    },
    { source: "{}\n \\\n\f", columns: [[1, 0, 1]] },
  ];
  const tails = [
    { text: "", outcome: "incomplete_syntax" },
    { text: "\\", outcome: "incomplete_syntax" },
    { text: "\\\n", outcome: "incomplete_syntax" },
    { text: "{}", outcome: "invalid_syntax" },
    { text: "@", outcome: "invalid_syntax" },
    { text: "\\x", outcome: "invalid_syntax" },
    { text: "\n", outcome: null },
    { text: "#c", outcome: null },
    { text: "\\\n\n", outcome: null },
  ];
  for (const newline of ["\n", "\r\n", "\r"]) {
    const examples = prefixes.flatMap(({ source, columns }) =>
      tails.map(({ text, outcome }) => ({
        source: (source + text).replaceAll("\n", newline),
        columns,
        outcome,
      })),
    );
    for (const [i, tree] of parseMany(
      examples.map(({ source }) => source),
    ).entries()) {
      const { source, columns, outcome } = examples[i];
      const expected =
        outcome === null
          ? []
          : columns.map(([row, start, end]) => {
              const offset =
                newline === "\r"
                  ? source
                      .split("\r")
                      .slice(0, row)
                      .reduce((n, line) => n + line.length + 1, 0)
                  : 0;
              return {
                outcome,
                reason: "invalid_indentation",
                start: [newline === "\r" ? 0 : row, offset + start],
                end: [newline === "\r" ? 0 : row, offset + end],
              };
            });
      assert.deepEqual(
        issues(tree).filter(({ reason }) => reason === "invalid_indentation"),
        expected,
        JSON.stringify(source),
      );
      assert.ok(
        [...walk(tree)].every((node) => node.type !== "ERROR"),
        JSON.stringify(source),
      );
    }
  }
});

test("a colon assigns bad key source to the next entry with or without its comma", () => {
  const runs = [
    { text: "@", reasons: ["unexpected_token"] },
    {
      text: "@ #c\n @\\\n @",
      reasons: ["unexpected_token", "unexpected_token", "unexpected_token"],
    },
    { text: ".", reasons: ["unexpected_token"] },
    { text: "\uFEFF", reasons: ["unexpected_token"] },
    {
      text: Buffer.from([0, 0xff, 0x20, 0x40]),
      reasons: ["invalid_character", "invalid_encoding", "unexpected_token"],
    },
  ];
  const examples = [];
  for (const value of ["1", "'v'", "[]", "{}", "bare"]) {
    for (const wrapper of [
      { open: "", close: "" },
      { open: "{'x':", close: "}" },
      { open: "{'x':[", close: "]}" },
    ]) {
      for (const comma of ["", ","]) {
        for (const run of runs) {
          const prefix = Buffer.from(`${wrapper.open}{'a':${value}${comma} `);
          examples.push({
            source: Buffer.concat([
              prefix,
              Buffer.from(run.text),
              Buffer.from(` : 2}${wrapper.close}`),
            ]),
            start: prefix.length,
            missing: comma === "",
            reasons: run.reasons,
          });
        }
      }
    }
  }
  for (const [i, tree] of parseMany(
    examples.map(({ source }) => source),
  ).entries()) {
    const { source, start, missing, reasons } = examples[i];
    const message = JSON.stringify(source.toString("latin1"));
    const owner = [...walk(tree)].find(
      (node) =>
        node.type === "dictionary" &&
        node.children.filter((child) => child.type === "entry").length === 2,
    );
    assert.ok(owner, message);
    const entries = owner.children.filter((node) => node.type === "entry");
    assert.deepEqual(
      issues(entries[1]).map(({ reason }) => reason),
      reasons,
      message,
    );
    assert.deepEqual(entries[1].start, [0, start], message);
    assert.equal(
      entries[1].children.find((node) => node.field === "value").type,
      "integer",
      message,
    );
    const direct = owner.children
      .filter((node) => node.type === "syntax_issue")
      .flatMap(issues);
    assert.deepEqual(
      direct,
      missing
        ? [
            {
              outcome: "invalid_syntax",
              reason: "missing_comma",
              start: [0, start],
              end: [0, start],
            },
          ]
        : [],
      message,
    );
    assert.ok(
      [...walk(tree)].every((node) => node.type !== "ERROR"),
      message,
    );
  }
});

test("bad source after a complete entry stays with the dictionary until a colon confirms a new entry", () => {
  const cases = [
    {
      source: "{'a':1 @ @}",
      dictionary: ["unexpected_token", "unexpected_token"],
      entries: [[]],
    },
    {
      source: "{'a':1 @",
      dictionary: ["unexpected_token", "missing_dictionary_close"],
      entries: [[]],
    },
    {
      source: "{'a':1 @ 'b':2}",
      dictionary: ["unexpected_token", "missing_comma"],
      entries: [[], []],
    },
    {
      source: "{'a':1 @ 2:3}",
      dictionary: ["unexpected_token", "missing_comma"],
      entries: [[], ["non_string_key"]],
    },
    {
      source: "{'a':1 @ .1:3}",
      dictionary: ["unexpected_token", "missing_comma"],
      entries: [[], ["non_string_key", "invalid_integer"]],
    },
    {
      source: "{'a':1 @, :2}",
      dictionary: ["unexpected_token"],
      entries: [[], ["missing_key"]],
    },
    {
      source: "{'a':1 @ ] :2}",
      dictionary: ["unexpected_token", "unexpected_token", "missing_comma"],
      entries: [[], ["missing_key"]],
    },
    {
      source: "{'a':1 @ :}",
      dictionary: ["missing_comma"],
      entries: [[], ["unexpected_token", "missing_value"]],
    },
    {
      source: "{'a':1 @ :",
      dictionary: ["missing_comma", "missing_dictionary_close"],
      entries: [[], ["unexpected_token", "missing_value"]],
    },
  ];
  for (const [i, tree] of parseMany(
    cases.map(({ source }) => source),
  ).entries()) {
    const expected = cases[i];
    const dictionary = tree.children.find((node) => node.type === "dictionary");
    assert.deepEqual(
      dictionary.children
        .filter((node) => node.type === "syntax_issue")
        .flatMap(issues)
        .map(({ reason }) => reason),
      expected.dictionary,
      expected.source,
    );
    assert.deepEqual(
      dictionary.children
        .filter((node) => node.type === "entry")
        .map((node) => issues(node).map(({ reason }) => reason)),
      expected.entries,
      expected.source,
    );
    assert.ok(
      [...walk(tree)].every((node) => node.type !== "ERROR"),
      expected.source,
    );
  }
});

test("bad source and extra colons keep the following value in its entry", () => {
  const patterns = [
    { text: ": ", reasons: ["unexpected_token"] },
    { text: "@ : ", reasons: ["unexpected_token", "unexpected_token"] },
    {
      text: ": @ : ",
      reasons: ["unexpected_token", "unexpected_token", "unexpected_token"],
    },
    {
      text: "@:@: ",
      reasons: [
        "unexpected_token",
        "unexpected_token",
        "unexpected_token",
        "unexpected_token",
      ],
    },
    {
      text: "@ #c\n :\\\n @ : ",
      reasons: [
        "unexpected_token",
        "unexpected_token",
        "unexpected_token",
        "unexpected_token",
      ],
    },
    { text: "\0 : ", reasons: ["invalid_character", "unexpected_token"] },
    {
      text: Buffer.from([0xff, 0x3a, 0, 0x3a, 0x20]),
      reasons: [
        "invalid_encoding",
        "unexpected_token",
        "invalid_character",
        "unexpected_token",
      ],
    },
  ];
  const values = [
    { text: "2", type: "integer", reasons: [] },
    { text: "-2", type: "integer", reasons: [] },
    { text: "[]", type: "list", reasons: [] },
    { text: "{}", type: "dictionary", reasons: [] },
    { text: "'v'", type: "string", reasons: [] },
    { text: "bare", type: undefined, reasons: ["invalid_value"] },
    { text: "01", type: "integer", reasons: ["invalid_integer"] },
  ];
  const examples = [];
  for (const wrapper of [
    { open: "", close: "" },
    { open: "{'x':", close: "}" },
    { open: "{'x':[", close: "]}" },
  ]) {
    for (const pattern of patterns) {
      for (const value of values) {
        examples.push({
          source: Buffer.concat([
            Buffer.from(`${wrapper.open}{'a': `),
            Buffer.from(pattern.text),
            Buffer.from(`${value.text}}${wrapper.close}`),
          ]),
          start: wrapper.open.length + 1,
          reasons: [...pattern.reasons, ...value.reasons],
          type: value.type,
        });
      }
    }
  }
  for (const [i, tree] of parseMany(
    examples.map(({ source }) => source),
  ).entries()) {
    const { source, start, reasons, type } = examples[i];
    const message = JSON.stringify(source.toString("latin1"));
    const entries = [...walk(tree)].filter(
      (node) =>
        node.type === "entry" && node.start[0] === 0 && node.start[1] === start,
    );
    assert.equal(entries.length, 1, message);
    assert.deepEqual(
      issues(tree).map(({ reason }) => reason),
      reasons,
      message,
    );
    assert.equal(
      entries[0].children.find((node) => node.field === "value")?.type,
      type,
      message,
    );
    assert.deepEqual(issues(entries[0]), issues(tree), message);
    assert.ok(
      [...walk(tree)].every((node) => node.type !== "ERROR"),
      message,
    );
  }
});

test("value recovery stops at separators and closes and preserves an already recognized value", () => {
  const cases = [
    {
      source: "{'a': @ :}",
      entries: [["unexpected_token", "unexpected_token"]],
      outer: [],
    },
    {
      source: "{'a': : @ :",
      entries: [["unexpected_token", "unexpected_token", "unexpected_token"]],
      outer: ["missing_dictionary_close"],
    },
    {
      source: "{'a': : :}",
      entries: [["unexpected_token", "unexpected_token", "missing_value"]],
      outer: [],
    },
    {
      source: "{'a': @ : ,'b':3}",
      entries: [["unexpected_token", "unexpected_token"], []],
      outer: [],
    },
    {
      source: "{'a': : : ,'b':3}",
      entries: [["unexpected_token", "unexpected_token", "missing_value"], []],
      outer: [],
    },
    {
      source: "{'a': @ : ] :2}",
      entries: [["unexpected_token", "unexpected_token"], ["missing_key"]],
      outer: ["unexpected_token", "missing_comma"],
    },
    {
      source: "{'a': 1 @ : 2}",
      entries: [[], ["unexpected_token"]],
      outer: ["missing_comma"],
    },
    {
      source: "{'a': bare @ : 2}",
      entries: [["invalid_value"], ["unexpected_token"]],
      outer: ["missing_comma"],
    },
  ];
  for (const [i, tree] of parseMany(
    cases.map(({ source }) => source),
  ).entries()) {
    const { source, entries, outer } = cases[i];
    const dictionary = tree.children.find((node) => node.type === "dictionary");
    assert.deepEqual(
      dictionary.children
        .filter((node) => node.type === "entry")
        .map((node) => issues(node).map(({ reason }) => reason)),
      entries,
      source,
    );
    assert.deepEqual(
      dictionary.children
        .filter((node) => node.type === "syntax_issue")
        .flatMap(issues)
        .map(({ reason }) => reason),
      outer,
      source,
    );
    assert.ok(
      [...walk(tree)].every((node) => node.type !== "ERROR"),
      source,
    );
  }
});

test("bad source after a recognized key is a value prefix unless a colon follows", () => {
  const cases = [];
  for (const wrapper of [
    { open: "", close: "" },
    { open: "{'outer':[", close: "]}" },
  ]) {
    for (const key of [
      { text: "'a'", reasons: [] },
      { text: "1", reasons: ["non_string_key"] },
      { text: "{}", reasons: ["non_string_key"] },
      { text: "[]", reasons: ["non_string_key"] },
      { text: "bare", reasons: ["invalid_value"] },
    ]) {
      for (const run of [
        { text: "@", reasons: ["unexpected_token"] },
        {
          text: ". #c\n @\\\n",
          reasons: ["unexpected_token", "unexpected_token"],
        },
        { text: "\0", reasons: ["invalid_character"] },
        { text: Buffer.from([0xff]), reasons: ["invalid_encoding"] },
        {
          text: Buffer.from([0x40, 0, 0xff]),
          reasons: [
            "unexpected_token",
            "invalid_character",
            "invalid_encoding",
          ],
        },
      ]) {
        for (const tail of [
          { text: " : 1", missing: false, value: "integer" },
          { text: " 1", missing: true, value: "integer" },
          { text: "", missing: true, value: undefined },
        ]) {
          const prefix = `${wrapper.open}{${key.text} `;
          cases.push({
            source: Buffer.concat([
              Buffer.from(prefix),
              Buffer.from(run.text),
              Buffer.from(`${tail.text}}${wrapper.close}`),
            ]),
            entryStart: wrapper.open.length + 1,
            missingAt: prefix.length,
            missing: tail.missing,
            value: tail.value,
            reasons: [
              ...key.reasons,
              ...(tail.missing ? ["missing_colon"] : []),
              ...run.reasons,
            ],
          });
        }
      }
    }
  }
  for (const [i, tree] of parseMany(
    cases.map(({ source }) => source),
  ).entries()) {
    const { source, entryStart, missingAt, missing, value, reasons } = cases[i];
    const message = JSON.stringify(source.toString("latin1"));
    const entry = [...walk(tree)].find(
      (node) => node.type === "entry" && node.start[1] === entryStart,
    );
    assert.deepEqual(
      issues(tree).map(({ reason }) => reason),
      reasons,
      message,
    );
    assert.deepEqual(issues(entry), issues(tree), message);
    assert.equal(
      entry.children.find((node) => node.field === "value")?.type,
      value,
      message,
    );
    if (missing) {
      assert.deepEqual(
        issues(entry).find(({ reason }) => reason === "missing_colon"),
        {
          outcome: "invalid_syntax",
          reason: "missing_colon",
          start: [0, missingAt],
          end: [0, missingAt],
        },
        message,
      );
    }
    assert.ok(
      [...walk(tree)].every((node) => node.type !== "ERROR"),
      message,
    );
  }
});

test("a missing colon before bad source is incomplete only while the run can gain a colon at EOF", () => {
  const cases = [
    {
      source: "{'a' @",
      outcome: "incomplete_syntax",
      tail: ["missing_dictionary_close"],
    },
    {
      source: "{'a' @ #c",
      outcome: "incomplete_syntax",
      tail: ["missing_dictionary_close"],
    },
    {
      source: "{'a' @\\\n\t",
      outcome: "incomplete_syntax",
      tail: ["missing_dictionary_close"],
    },
    {
      source: "{'a' @\\",
      outcome: "incomplete_syntax",
      tail: ["missing_line_continuation_newline", "missing_dictionary_close"],
    },
    {
      source: "{'a' @ 1",
      outcome: "invalid_syntax",
      tail: ["missing_dictionary_close"],
    },
    { source: "{'a' @, 'b':2}", outcome: "invalid_syntax", tail: [] },
    {
      source: "{'a' @]}",
      outcome: "invalid_syntax",
      tail: ["unexpected_token"],
    },
    {
      source: "{'a' @x:2}",
      outcome: "invalid_syntax",
      tail: ["invalid_value", "missing_comma", "missing_key"],
    },
    {
      source: "{'a' @.1:2}",
      outcome: "invalid_syntax",
      tail: ["invalid_integer", "missing_comma", "missing_key"],
    },
    {
      source: "{'a' @'v':2}",
      outcome: "invalid_syntax",
      tail: ["missing_comma", "missing_key"],
    },
  ];
  for (const [i, tree] of parseMany(
    cases.map(({ source }) => source),
  ).entries()) {
    const { source, outcome, tail } = cases[i];
    const found = issues(tree);
    assert.deepEqual(
      found.slice(0, 2),
      [
        { outcome, reason: "missing_colon", start: [0, 5], end: [0, 5] },
        {
          outcome: "invalid_syntax",
          reason: "unexpected_token",
          start: [0, 5],
          end: [0, 6],
        },
      ],
      source,
    );
    assert.deepEqual(
      found.slice(2).map(({ reason }) => reason),
      tail,
      source,
    );
    assert.ok(
      [...walk(tree)].every((node) => node.type !== "ERROR"),
      source,
    );
  }
});

test("a missing separator or parenthesis before a bare word is incomplete only while an appended quote can join the word to its string", () => {
  const cases = [
    {
      source: "['a' abc",
      reason: "missing_comma",
      outcome: "incomplete_syntax",
      word: [5, 8],
    },
    {
      source: "{'a' abc",
      reason: "missing_colon",
      outcome: "incomplete_syntax",
      word: [5, 8],
    },
    {
      source: "['a' \\ _",
      reason: "missing_comma",
      outcome: "incomplete_syntax",
      word: [7, 8],
    },
    {
      source: "('a' abc",
      reason: "missing_parenthesis_close",
      outcome: "incomplete_syntax",
      word: [5, 8],
    },
    {
      source: "[1 abc",
      reason: "missing_comma",
      outcome: "invalid_syntax",
      word: [3, 6],
    },
    {
      source: "{1 abc",
      reason: "missing_colon",
      outcome: "invalid_syntax",
      word: [3, 6],
    },
    {
      source: "(1 abc",
      reason: "missing_parenthesis_close",
      outcome: "invalid_syntax",
      word: [3, 6],
    },
    {
      source: "['a' abc ",
      reason: "missing_comma",
      outcome: "invalid_syntax",
      word: [5, 8],
    },
    {
      source: "['a' abé",
      reason: "missing_comma",
      outcome: "invalid_syntax",
      word: [5, 9],
    },
    {
      source: "['a' abc]",
      reason: "missing_comma",
      outcome: "invalid_syntax",
      word: [5, 8],
    },
  ];
  for (const [i, tree] of parseMany(
    cases.map(({ source }) => source),
  ).entries()) {
    const { source, reason, outcome, word } = cases[i];
    assert.deepEqual(
      issues(tree).filter(
        ({ start }) => start[0] === 0 && start[1] === word[0],
      ),
      [
        { outcome, reason, start: [0, word[0]], end: [0, word[0]] },
        {
          outcome: "invalid_syntax",
          reason: "invalid_value",
          start: [0, word[0]],
          end: [0, word[1]],
        },
      ],
      source,
    );
    assert.ok(
      [...walk(tree)].every((node) => node.type !== "ERROR"),
      source,
    );
  }
});

test("root indentation owns only its physical whitespace and continuation EOF owns an empty range", () => {
  const cases = [
    {
      source: "\n \t{}",
      expected: [
        {
          outcome: "invalid_syntax",
          reason: "invalid_indentation",
          start: [1, 0],
          end: [1, 2],
        },
      ],
    },
    {
      source: "\f {}",
      expected: [
        {
          outcome: "invalid_syntax",
          reason: "invalid_indentation",
          start: [0, 0],
          end: [0, 2],
        },
      ],
    },
    {
      source: "{}\n ",
      expected: [
        {
          outcome: "incomplete_syntax",
          reason: "invalid_indentation",
          start: [1, 0],
          end: [1, 1],
        },
      ],
    },
    {
      source: "\n \\\n\f{}",
      expected: [
        {
          outcome: "invalid_syntax",
          reason: "invalid_indentation",
          start: [1, 0],
          end: [1, 1],
        },
      ],
    },
    {
      source: "{}\\\n",
      expected: [
        {
          outcome: "incomplete_syntax",
          reason: "missing_line_continuation_content",
          start: [1, 0],
          end: [1, 0],
        },
      ],
    },
  ];
  for (const [index, tree] of parseMany(
    cases.map(({ source }) => source),
  ).entries()) {
    const { source, expected } = cases[index];
    assert.deepEqual(issues(tree), expected, source);
    const owner =
      expected[0].reason === "invalid_indentation"
        ? tree
        : [...walk(tree)].find((node) => node.type === "line_continuation");
    assert.ok(
      owner.children.some(
        (node) => node.type === "syntax_issue" && node.field === "issue",
      ),
    );
  }
});

test("bad source and colon issues occupy separate exact ranges in the same entry", () => {
  const tree = parse("{'a': @ : 2}");
  assert.deepEqual(issues(tree), [
    {
      outcome: "invalid_syntax",
      reason: "unexpected_token",
      start: [0, 6],
      end: [0, 7],
    },
    {
      outcome: "invalid_syntax",
      reason: "unexpected_token",
      start: [0, 8],
      end: [0, 9],
    },
  ]);
  const entry = [...walk(tree)].find((node) => node.type === "entry");
  assert.deepEqual(
    entry.children
      .filter((node) => node.type === "syntax_issue")
      .flatMap(issues),
    issues(tree),
  );
  assert.deepEqual(
    entry.children.find((node) => node.field === "value").start,
    [0, 10],
  );
});

test("each phase keeps marker fields separate from the optional expansion modifier", () => {
  const parser = createParser();
  const cases = [
    ["", ".m", "variable_expansion"],
    ["@", "2a", "variable_expansion", "list"],
    ["!", "pymod_do_main", "command_expansion", "command"],
    ["!@", "_cmd", "command_expansion", "command", "list"],
    ["|", "-my.tag_2", "file_list_expansion", "file_list"],
  ];
  for (const phase of "<>^") {
    for (const [marker, modifier, type, ...fields] of cases) {
      const text = `${phase}${marker}${modifier}(x)`;
      const root = parser.parse(`{'${text}':'${text}'}`).rootNode;
      const nodes = root.descendantsOfType(type);
      assert.equal(root.hasError, false, text);
      assert.equal(nodes.length, 1, text);
      const [node] = nodes;
      assert.equal(node.startIndex, text.length + 5, text);
      assert.equal(node.text, text, text);
      assert.deepEqual(
        node.children.map((child, i) => [
          node.fieldNameForChild(i),
          child.text,
        ]),
        [
          ["phase", phase],
          ...fields.map((field, i) => [field, marker[i]]),
          ["modifier", modifier],
          ["opening", "("],
          [type === "variable_expansion" ? "name" : "content", "x"],
          ["closing", ")"],
        ],
        text,
      );
    }
  }
});

test("expansion openers, trimmed names and bodies retain their source ranges", () => {
  const cases = [
    ["'<( a-b.c )'", "<( a-b.c )", "a-b.c"],
    ["r'>(名)'", ">(名)", "名"],
    ["'^( name )/src'", "^( name )", "name"],
    ["'''<@(root)'''", "<@(root)", "root"],
    [String.raw`u'>@(a\x62)'`, String.raw`>@(a\x62)`, String.raw`a\x62`],
    ["r'^@(names)'", "^@(names)", "names"],
    ["'<()'", "<()", ""],
    ["'<(  )'", "<(  )", ""],
    ["'<!(printf ok)'", "<!(printf ok)", ""],
    ['\'<!@(["echo","(x)"])\'', '<!@(["echo","(x)"])', ""],
    ["'>!(printf ok)'", ">!(printf ok)", ""],
    ["'>!@(printf ok)'", ">!@(printf ok)", ""],
    ["'^!(printf ok)'", "^!(printf ok)", ""],
    ["'^!@(printf ok)'", "^!@(printf ok)", ""],
    ["'<|(out.txt a b)'", "<|(out.txt a b)", ""],
    ["r'>|()'", ">|()", ""],
    ["'^|(out.txt)'", "^|(out.txt)", ""],
    ["'!(echo ok)'", "", ""],
    ["'!@(echo ok)'", "", ""],
    ["'< !@(x) <! @(x) <!@ (x)'", "", ""],
    ["'<@!(x) <|@(x) <@|(x) <!!(x) <||(x)'", "", ""],
    ["'<tag@(x) <tag|(x) <tag (x) <ta+g(x) <名(x)'", "", ""],
    ["'<ta' 'g(x)'", "", ""],
    [String.raw`'<t\x61g(x) <tag\x28x)'`, "", ""],
    ["'<(unclosed <(x)'", "<(x)", "x"],
    [String.raw`'<(a\nb) <(x)'`, "<(x)", "x"],
    [String.raw`r'<(a\nb)'`, String.raw`<(a\nb)`, String.raw`a\nb`],
    [String.raw`'<(a\rb)'`, String.raw`<(a\rb)`, String.raw`a\rb`],
    [String.raw`'<(a\012b)'`, "", ""],
    [String.raw`'<(a\x0ab)'`, "", ""],
    [String.raw`'<(a\u000ab)'`, "", ""],
    [String.raw`'<(a\U0000000Ab)'`, "", ""],
    [String.raw`'<(a\N{line feed}b)'`, "", ""],
    [
      String.raw`'<(\N{SP}\na)'`,
      String.raw`<(\N{SP}\na)`,
      String.raw`\N{SP}\na`,
    ],
    [String.raw`'<(a\x29\nb)'`, String.raw`<(a\x29\nb)`, String.raw`a\x29\nb`],
    [String.raw`'\x3c(x)<(v\x29'`, "", ""],
    ["'<(' 'x)'", "", ""],
  ];
  const sources = cases.map(([literal]) => `{'k':${literal}}`);
  for (const [i, tree] of parseMany(sources).entries()) {
    const [literal, range, name] = cases[i];
    const bytes = Buffer.from(sources[i]);
    const nodes = [...walk(tree)];
    const span = (node) =>
      bytes.subarray(node.start[1], node.end[1]).toString();
    const expansions = nodes.filter((node) => node.type.endsWith("_expansion"));
    assert.deepEqual(expansions.map(span), range ? [range] : [], literal);
    assert.deepEqual(
      nodes.filter((node) => node.type === "variable_name").map(span),
      name ? [name] : [],
      literal,
    );
    if (range) {
      const [expansion] = expansions;
      const start = expansion.start[1];
      const opening = range.slice(0, range.indexOf("(") + 1);
      assert.deepEqual(
        expansion.children
          .slice(0, opening.length)
          .map((node) => [
            node.type,
            node.named,
            node.start[1] - start,
            node.end[1] - start,
          ]),
        [...opening].map((symbol, index) => [symbol, false, index, index + 1]),
        literal,
      );
    }
    assert.deepEqual(issues(tree), [], literal);
    assert.equal(tree.hasError, false, literal);
  }
});

test("only a nonleading LF before the first closing parenthesis blocks each expansion", () => {
  const variable = "variable_expansion";
  const command = "command_expansion";
  const fileList = "file_list_expansion";
  const cases = [
    ["'''<(a\nb)'''", []],
    ["'''<@(a\r)'''", []],
    ["'''>@(a(b\r\nc))'''", []],
    ["'''>(a(b)\nc)'''", [variable]],
    ["'''^(a\nb)'''", []],
    ["'''^!(x() ^@(\nnames))'''", [command, variable]],
    ["'''<(\t\n\u00a0\u3000\na)'''", [variable]],
    [String.raw`'<(\N{INFORMATION SEPARATOR THREE}\na)'`, [variable]],
    [String.raw`'<(\N{INFORMATION SEPARATOR THREEX}\na)'`, []],
    [String.raw`'<!(a\N{RIGHT PARENTHESIS}\nb)'`, [command]],
    ["'''<(\u200b\na)'''", []],
    ["'''<(a\u2028b)'''", [variable]],
    ["'<(a\\\nb)'", [variable]],
    ["r'<(\\\na)'", []],
    ["'''<!(a\n<(b))'''", [variable]],
    ["'''<!(<(\nx))'''", [variable]],
    ["'''<!(<(x)\ny)'''", [command, variable]],
    ["'''^!@(x() >!(a\nb) <(b))'''", [command, variable]],
    ["'''<!@(x() >!(\na))'''", [command, command]],
    ["'''<|tag(out a(b\nc))'''", []],
    ["'''<|tag(out a(b)\nc)'''", [fileList]],
    ["'''<tag(<!cmd(<|(\nout x)))'''", [fileList]],
    ["'''<tag(<!cmd(<|(out x)\n))'''", [variable, command, fileList]],
    ["f'''<({{x}}\na)'''", []],
  ];
  const sources = cases.map(([literal]) => `{'k':${literal}}`);
  for (const [i, tree] of parseMany(sources).entries()) {
    assert.equal(tree.hasError, false, sources[i]);
    assert.deepEqual(issues(tree), [], sources[i]);
    assert.deepEqual(
      [...walk(tree)]
        .map((node) => node.type)
        .filter((type) => type.endsWith("_expansion")),
      cases[i][1],
      sources[i],
    );
  }
});

test("literal recovery retains its own issues and independently complete expansions", () => {
  const cases = [
    { literal: "br'<(x)'", names: [], reasons: [] },
    { literal: "b'<!(@x)'", names: [], reasons: [] },
    { literal: "t'<|tag(out a)'", names: [], reasons: [] },
    { literal: "bf'<(x)'", names: [], reasons: ["invalid_string_prefix"] },
    { literal: "fr'<(x)'", names: ["x"], reasons: [] },
    {
      literal: String.raw`'<!(echo \xG <(x))'`,
      names: ["x"],
      reasons: ["invalid_escape"],
    },
    {
      literal: String.raw`'<|tag(out \xG <m(x))'`,
      names: ["x"],
      reasons: ["invalid_escape"],
    },
    { literal: "'<(a\0) <(x)'", names: ["x"], reasons: ["invalid_character"] },
  ];
  const sources = cases.map(({ literal }) => `{'k':${literal}}`);
  for (const [i, tree] of parseMany(sources).entries()) {
    const { literal, names, reasons } = cases[i];
    assert.equal(tree.hasError, false, literal);
    const nodes = [...walk(tree)];
    assert.deepEqual(
      nodes
        .filter((node) => node.type === "variable_name")
        .map((node) => sources[i].slice(node.start[1], node.end[1])),
      names,
      literal,
    );
    assert.ok(
      nodes.every(
        (node) =>
          !["command_expansion", "file_list_expansion"].includes(node.type),
      ),
      literal,
    );
    assert.deepEqual(
      issues(tree).map((issue) => issue.reason),
      reasons,
      literal,
    );
  }
});

test("binding.gyp's command expansion ends after its quoted JavaScript expression", () => {
  const source = readFileSync(
    new URL("../binding.gyp", import.meta.url),
    "utf8",
  );
  const commands = [...walk(parse(source))].filter(
    (node) => node.type === "command_expansion",
  );
  assert.deepEqual(
    commands.map((node) =>
      source.split("\n")[node.start[0]].slice(node.start[1], node.end[1]),
    ),
    [String.raw`<!(node -p \"require('node-addon-api').targets\")`],
  );
});

test("integers split prefixes, digit runs and separators only for valid operands", () => {
  const accepted = {
    "0xFF_fA": ["0x", ["hex_digits", "FF"], "_", ["hex_digits", "fA"]],
    "0X_E": ["0X", "_", ["hex_digits", "E"]],
    "0b10": ["0b", ["binary_digits", "10"]],
    "0B_1_0": ["0B", "_", ["binary_digits", "1"], "_", ["binary_digits", "0"]],
    "0o10": ["0o", ["octal_digits", "10"]],
    "0O_7": ["0O", "_", ["octal_digits", "7"]],
    "1_000": [["decimal_digits", "1"], "_", ["decimal_digits", "000"]],
    "00_0": [["decimal_digits", "00"], "_", ["decimal_digits", "0"]],
  };
  const rejected = [
    "012",
    "00_1",
    "1__0",
    "0b2",
    "0o8",
    "0xg",
    "0x",
    "0x_",
    "0x__A",
    "10_",
  ];
  const forms = [...Object.keys(accepted), ...rejected];
  const sources = forms.map((text) => `{'k':${text}+2}`);
  for (const [i, tree] of parseMany(sources).entries()) {
    const text = forms[i];
    const nodes = [...walk(tree)];
    const sourceText = (node) => sources[i].slice(node.start[1], node.end[1]);
    const sum = nodes.find((node) => node.type === "binary_expression");
    assert.ok(sum && !tree.hasError, text);
    assert.equal(
      sourceText(sum.children.find((node) => node.type === "+")),
      "+",
      text,
    );
    const [left, right] = sum.children.filter(
      (node) => node.type === "integer",
    );
    assert.equal(sourceText(left), text);
    assert.equal(sourceText(right.children[0]), "2");
    if (text in accepted) {
      assert.deepEqual(issues(tree), [], text);
      assert.deepEqual(
        left.children.map((node) => {
          if (node.named) {
            assert.equal(node.field, "digits", text);
            return [node.type, sourceText(node)];
          }
          assert.equal(node.type, sourceText(node), text);
          return node.type;
        }),
        accepted[text],
        text,
      );
    } else {
      assert.deepEqual(
        left.children.map((node) => node.type),
        ["syntax_issue"],
        text,
      );
      assert.deepEqual(
        issues(tree),
        [
          {
            outcome: "invalid_syntax",
            reason: "invalid_integer",
            start: [0, 5],
            end: [0, 5 + text.length],
          },
        ],
        text,
      );
    }
  }
});

test("format fields separate Python source from literal GYP expansions and escapes", () => {
  const cases = [
    {
      literal: String.raw`Tr'<(outside)\x1{1!s:>{2}}'`,
      fields: ["{1!s:>{2}}", "{2}"],
      names: [],
      reasons: [],
    },
    {
      literal: "t'{2!z}'",
      fields: [],
      names: [],
      reasons: ["invalid_format_field"],
    },
    {
      literal: `f"{'>(inside)'}<(outside)"`,
      fields: ["{'>(inside)'}"],
      names: ["outside"],
      reasons: [],
    },
    {
      literal: "f'{x\0<(inside)}<(outside)'",
      fields: ["{x\0<(inside)}"],
      names: ["outside"],
      reasons: ["invalid_character"],
    },
    {
      literal: String.raw`Fr'{{literal}}\{1!s:>{2}}'`,
      fields: ["{1!s:>{2}}", "{2}"],
      names: [],
      reasons: [],
    },
    {
      literal: `f"{f"{ "}" }"}"`,
      fields: ['{f"{ "}" }"}'],
      names: [],
      reasons: [],
    },
    {
      literal: `f'{(]}'`,
      fields: [],
      names: [],
      reasons: ["invalid_format_field"],
    },
    { literal: `f"{1!=2!r}"`, fields: ["{1!=2!r}"], names: [], reasons: [] },
    {
      literal: `f'{==1}{!=1}{(=1)}'`,
      fields: ["{==1}", "{!=1}", "{(=1)}"],
      names: [],
      reasons: [],
    },
    {
      literal: `f'{t'{['x}'][0]}'}'`,
      fields: ["{t'{['x}'][0]}'}"],
      names: [],
      reasons: [],
    },
    {
      literal: `f'{2:{""}{{>5}'`,
      fields: [`{2:{""}{{>5}`, '{""}'],
      names: [],
      reasons: [],
    },
    {
      literal: `f'{2:{3:{1}}}'`,
      fields: ["{2:{3:{1}}}", "{3:{1}}", "{1}"],
      names: [],
      reasons: [],
    },
    {
      literal: String.raw`f"{a[\"b\"]}<(outside)"`,
      fields: [String.raw`{a[\"b\"]}`],
      names: ["outside"],
      reasons: [],
    },
    {
      literal: String.raw`f'{a=\'b\'}{\\'}'}'`,
      fields: [String.raw`{a=\'b\'}`, String.raw`{\\'}'}`],
      names: [],
      reasons: [],
    },
    {
      literal: "f'{2!s\\\n:>4}'",
      fields: ["{2!s\\\n:>4}"],
      names: [],
      reasons: [],
    },
    {
      literal: "f'{2!s\\\0\n:>4}'",
      fields: ["{2!s\\\0\n:>4}"],
      names: [],
      reasons: ["invalid_character"],
    },
    {
      literal: `f'{1}{}x}'`,
      fields: ["{1}"],
      names: [],
      reasons: ["invalid_format_field", "invalid_format_field"],
    },
    {
      literal: `f'{1!x}'`,
      fields: [],
      names: [],
      reasons: ["invalid_format_field"],
    },
    {
      literal: String.raw`f'\x1'`,
      fields: [],
      names: [],
      reasons: ["invalid_escape"],
    },
    {
      literal: String.raw`f'\N{DIGIT ONE}{1}'`,
      fields: ["{1}"],
      names: [],
      reasons: [],
    },
    {
      literal: String.raw`f'\N{A\{1}<(outside)'`,
      fields: ["{1}"],
      names: ["outside"],
      reasons: ["invalid_escape"],
    },
  ];
  const sources = cases.map(({ literal }) => `{'k':${literal}}`);
  for (const [i, tree] of parseMany(sources).entries()) {
    const { literal, fields, names, reasons } = cases[i];
    const lines = sources[i].split("\n");
    const offset = ([row, column]) =>
      lines
        .slice(0, row)
        .reduce((total, line) => total + line.length + 1, column);
    const ranges = (type) =>
      [...walk(tree)]
        .filter((node) => node.type === type)
        .map((node) => sources[i].slice(offset(node.start), offset(node.end)));
    assert.equal(tree.hasError, false, literal);
    assert.deepEqual(ranges("format_field"), fields, literal);
    assert.deepEqual(ranges("variable_name"), names, literal);
    assert.deepEqual(
      issues(tree).map(({ reason }) => reason),
      reasons,
      literal,
    );
  }
});

test("format expressions keep internal layout and leave surrounding comments and continuations to the field", () => {
  const cases = [
    {
      field: "{ #before\n a #after\n }",
      parts: [
        ["comment", "#before"],
        ["format_expression", "a"],
        ["comment", "#after"],
      ],
    },
    {
      field: "{\\\r\n a \\\r\n!r}",
      parts: [
        ["line_continuation", "\\\r\n"],
        ["format_expression", "a"],
        ["line_continuation", "\\\r\n"],
        ["!", "!"],
        ["conversion_name", "r"],
      ],
    },
    {
      field: "{a # } = ! :\r\\\r=}",
      parts: [
        ["format_expression", "a"],
        ["comment", "# } = ! :"],
        ["line_continuation", "\\\r"],
        ["=", "="],
      ],
    },
    {
      field: "{a #inner\n + b \\\n + c #outer\n:>8}",
      parts: [
        ["format_expression", "a #inner\n + b \\\n + c"],
        ["comment", "#outer"],
        ["format_spec", ":>8"],
      ],
    },
    {
      field: "{(a #inside\n)}",
      parts: [["format_expression", "(a #inside\n)"]],
    },
    { field: '{"#text"}', parts: [["format_expression", '"#text"']] },
    { field: "{\\x}", parts: [["format_expression", "\\x"]] },
    { field: "{a=!=1}", parts: [["format_expression", "a=!=1"]] },
    { field: "{a=!=}", parts: [["format_expression", "a=!="]] },
    { field: "{a=#c\n b}", parts: [["format_expression", "a=#c\n b"]] },
    {
      field: "{a= \\\n!r}",
      parts: [
        ["format_expression", "a"],
        ["=", "="],
        ["line_continuation", "\\\n"],
        ["!", "!"],
        ["conversion_name", "r"],
      ],
    },
    {
      field: "{a=\\\n#c\n}",
      parts: [
        ["format_expression", "a"],
        ["=", "="],
        ["line_continuation", "\\\n"],
        ["comment", "#c"],
      ],
    },
    {
      field: "{a!r # c\n}",
      parts: [
        ["format_expression", "a"],
        ["!", "!"],
        ["conversion_name", "r"],
        ["comment", "# c"],
      ],
    },
    {
      field: "{2!s\\\n:>4}",
      parts: [
        ["format_expression", "2"],
        ["!", "!"],
        ["conversion_name", "s"],
        ["line_continuation", "\\\n"],
        ["format_spec", ":>4"],
      ],
    },
  ];
  const sources = cases.map(({ field }) => `{'k':f'${field}'}`);
  for (const [i, tree] of parseMany(sources).entries()) {
    const lines = sources[i].split("\n");
    const offset = ([row, column]) =>
      lines
        .slice(0, row)
        .reduce((total, line) => total + line.length + 1, column);
    const field = [...walk(tree)].find((node) => node.type === "format_field");
    assert.equal(tree.hasError, false, sources[i]);
    assert.deepEqual(issues(tree), [], sources[i]);
    assert.equal(
      field.children.find((node) => node.field === "value")?.type,
      "format_expression",
      sources[i],
    );
    assert.deepEqual(
      field.children
        .slice(1, -1)
        .map((node) => [
          node.type,
          sources[i].slice(offset(node.start), offset(node.end)),
        ]),
      cases[i].parts,
      sources[i],
    );
  }
});

test("a quote that can still open a string keeps the rest of the input in the unfinished field", () => {
  const prefix = "{'k': f'";
  for (const field of ["{'a", "{'}", "{', 1", "{'a\\'", "{'a' + 'b"]) {
    const source = prefix + field;
    const tree = parse(source);
    assert.equal(tree.hasError, false, source);
    assert.equal(
      [...walk(tree)].filter((node) => node.type === "entry").length,
      1,
      source,
    );
    assert.deepEqual(
      issues(tree).map(({ outcome, reason, start, end }) => [
        outcome,
        reason,
        start[1],
        end[1],
      ]),
      [
        [
          "incomplete_syntax",
          "invalid_format_field",
          prefix.length,
          source.length,
        ],
        [
          "incomplete_syntax",
          "missing_string_close",
          source.length,
          source.length,
        ],
        [
          "incomplete_syntax",
          "missing_dictionary_close",
          source.length,
          source.length,
        ],
      ],
      source,
    );
  }
});

test("a confirmed outer quote leaves the next entry and dictionary close outside the field", () => {
  for (const { field, tail, following } of [
    { field: "{", tail: ', "next": 1}\n', following: [] },
    { field: "{=", tail: ", 'next': 1}", following: [] },
    { field: "{(]", tail: ", 'next': 1}", following: [] },
    { field: "{a!r", tail: ", 'next': 1}", following: [] },
    { field: "{a:", tail: ", 'next': 1}", following: [] },
    { field: '{f"a', tail: ", 'next': 1}\n", following: [] },
    { field: String.raw`{f"""\N{a"""}`, tail: ", 'next': 1}", following: [] },
    {
      field: "{)",
      tail: ', "\0": 1}',
      following: [{ reason: "invalid_character", offset: 3 }],
    },
  ]) {
    const prefix = "{'k': f'";
    const source = `${prefix}${field}'${tail}`;
    const tailStart = source.length - tail.length;
    const tree = parse(source);
    assert.equal(tree.hasError, false, source);
    assert.deepEqual(
      issues(tree),
      [
        {
          outcome: "invalid_syntax",
          reason: "invalid_format_field",
          start: [0, prefix.length],
          end: [0, prefix.length + field.length],
        },
        ...following.map(({ reason, offset }) => ({
          outcome: "invalid_syntax",
          reason,
          start: [0, tailStart + offset],
          end: [0, tailStart + offset + 1],
        })),
      ],
      source,
    );
    const entries = [...walk(tree)].filter((node) => node.type === "entry");
    assert.deepEqual(
      entries.map((node) => source.slice(node.start[1], node.end[1])),
      [source.slice(1, tailStart), tail.slice(2, tail.indexOf("}"))],
      source,
    );
  }
});

test("a string left open at a line break ends its field before the outer quote or the line break", () => {
  const cases = [
    { literal: `f'{"a}'`, field: '{"a}', reasons: [] },
    { literal: `f'{"a}`, field: '{"a}', reasons: ["missing_string_close"] },
    { literal: `f'''{"a}\n{1}'''`, field: '{"a}', reasons: [] },
    { literal: `f'{f"{a:'`, field: '{f"{a:', reasons: [] },
    { literal: `f'{f"{a['b']}'`, field: `{f"{a['b']}`, reasons: [] },
    { literal: `f'{f"'{"a"}'`, field: `{f"'{"a"}`, reasons: [] },
  ];
  const sources = cases.map(({ literal }) => `{'k':${literal}\n}`);
  for (const [i, tree] of parseMany(sources).entries()) {
    const { field, reasons } = cases[i];
    const start = sources[i].indexOf("{", 1);
    const [invalid, ...others] = issues(tree);
    assert.deepEqual(
      invalid,
      {
        outcome: "invalid_syntax",
        reason: "invalid_format_field",
        start: [0, start],
        end: [0, start + field.length],
      },
      sources[i],
    );
    assert.deepEqual(
      others.map(({ reason }) => reason),
      reasons,
      sources[i],
    );
  }
});

test("a fault inside a closed format field is one issue over the whole field", () => {
  const cases = [
    { field: `{f"}"}`, end: [0, 13] },
    { field: String.raw`{f"\x4"}`, end: [0, 15] },
    { field: String.raw`{2:\x3}`, end: [0, 14] },
    { field: String.raw`{2:\N{A{1}}`, end: [0, 18] },
    { field: "{2:{3:{1:{0}}}}", end: [0, 22] },
    { field: "{\\\n}", end: [1, 1] },
    { field: "{=1}", end: [0, 11] },
    { field: "{!r}", end: [0, 11] },
    { field: "{1!ra}", end: [0, 13] },
    { field: "{1!r=}", end: [0, 13] },
    { field: "{1!r!s}", end: [0, 14] },
    { field: `{f"{)}" + 'a'}`, end: [0, 21] },
    { field: `{f"{a:b"}`, end: [0, 16] },
  ];
  const sources = cases.map(({ field }) => `{'k':f'${field}'}`);
  for (const [i, tree] of parseMany(sources).entries()) {
    assert.deepEqual(
      issues(tree),
      [
        {
          outcome: "invalid_syntax",
          reason: "invalid_format_field",
          start: [0, 7],
          end: cases[i].end,
        },
      ],
      sources[i],
    );
  }
});

test("an unfinished format field is incomplete only while appended text can complete it", () => {
  const cases = [
    ["f'{1", "incomplete_syntax"],
    ["f'{1'", "incomplete_syntax"],
    ["f'}", "incomplete_syntax"],
    [`f'{f"}`, "incomplete_syntax"],
    ["f'''{'{}", "incomplete_syntax"],
    ["f'{=", "incomplete_syntax"],
    ["f'{!", "incomplete_syntax"],
    ["f'{=1", "invalid_syntax"],
    ["f'{1:'", "invalid_syntax"],
    ["f'}1", "invalid_syntax"],
    [`f'{f"}"`, "invalid_syntax"],
    ["f'''{1)", "invalid_syntax"],
  ];
  const sources = cases.map(([literal]) => `{'k':${literal}`);
  for (const [i, tree] of parseMany(sources).entries()) {
    assert.deepEqual(
      issues(tree)
        .filter(({ reason }) => reason === "invalid_format_field")
        .map(({ outcome }) => outcome),
      [cases[i][1]],
      sources[i],
    );
  }
});

test("root parentheses are an operand only when an operator follows on their logical line", () => {
  const cases = [
    { source: "({})+1", expected: [["non_dictionary_root", [0, 0], [0, 6]]] },
    { source: "(({})+1)", expected: [["non_dictionary_root", [0, 1], [0, 7]]] },
    {
      source: "({}) \\\n+1",
      expected: [["non_dictionary_root", [0, 0], [1, 2]]],
    },
    {
      source: "()+1",
      expected: [
        ["non_dictionary_root", [0, 0], [0, 4]],
        ["missing_value", [0, 1], [0, 1]],
      ],
    },
    { source: "({})\n+1", expected: [["extra_root_value", [1, 0], [1, 2]]] },
    { source: "({})#c\n+1", expected: [["extra_root_value", [1, 0], [1, 2]]] },
  ];
  const trees = parseMany(
    cases.flatMap(({ source }) => [source, `${source}\n1`]),
  );
  for (const [i, { source, expected }] of cases.entries()) {
    const row = source.split("\n").length;
    const found = trees
      .slice(2 * i, 2 * i + 2)
      .map((tree) =>
        issues(tree).map(({ reason, start, end }) => [reason, start, end]),
      );
    assert.deepEqual(
      found,
      [expected, [...expected, ["extra_root_value", [row, 0], [row, 1]]]],
      source,
    );
  }
});

test("an expression owns an invalid bare operand as its only issue", () => {
  const cases = [
    { source: "{'a':x+1}", value: [5, 6], expression: [5, 8] },
    { source: "{'a':1+x}", value: [7, 8], expression: [5, 8] },
    { source: "{'a':[x+'b',2]}", value: [6, 7], expression: [6, 11] },
    { source: "{'a':(x+1)}", value: [6, 7], expression: [6, 9] },
    { source: "{x+'a':1}", value: [1, 2], expression: [1, 6] },
    { source: "{'a':-x}", value: [6, 7], expression: [5, 7] },
    { source: "{'a':[+ -x, 1]}", value: [9, 10], expression: [6, 10] },
  ];
  const sources = cases.map(({ source }) => source);
  for (const [i, tree] of parseMany(sources).entries()) {
    const { source, value, expression } = cases[i];
    assert.deepEqual(
      issues(tree),
      [
        {
          outcome: "invalid_syntax",
          reason: "invalid_value",
          start: [0, value[0]],
          end: [0, value[1]],
        },
      ],
      source,
    );
    assert.deepEqual(
      [...walk(tree)]
        .filter(({ type }) => /^(?:binary|unary)_expression$/.test(type))
        .map(({ start, end }) => [start[1], end[1]]),
      [expression],
      source,
    );
  }
});

test("a word at EOF can still become the operand of a sign but cannot continue a complete value", () => {
  const cases = [
    { source: "[-Tru", found: [["invalid_value", "incomplete_syntax"]] },
    {
      source: "[-r",
      found: [
        ["missing_digits", "incomplete_syntax"],
        ["missing_comma", "incomplete_syntax"],
        ["missing_string_open", "incomplete_syntax"],
      ],
    },
    {
      source: "[-r'",
      found: [
        ["missing_digits", "invalid_syntax"],
        ["missing_comma", "invalid_syntax"],
        ["missing_string_close", "incomplete_syntax"],
      ],
    },
    { source: "[-r ", found: [["invalid_value", "invalid_syntax"]] },
    {
      source: "[1 r",
      found: [
        ["missing_comma", "invalid_syntax"],
        ["missing_string_open", "incomplete_syntax"],
      ],
    },
  ];
  const sources = cases.map(({ source }) => source);
  for (const [i, tree] of parseMany(sources).entries())
    assert.deepEqual(
      issues(tree)
        .filter(
          ({ reason }) =>
            !["non_dictionary_root", "missing_list_close"].includes(reason),
        )
        .map(({ reason, outcome }) => [reason, outcome]),
      cases[i].found,
      sources[i],
    );
});

test("a key expression is not a string only when the value deciding its type is known", () => {
  const cases = [
    { key: "()", reasons: ["missing_value"] },
    { key: "(x)", reasons: ["invalid_value"] },
    { key: "(x)+'a'", reasons: ["invalid_value"] },
    { key: "(1)", reasons: ["non_string_key"] },
    { key: "(1)+'a'", reasons: ["non_string_key"] },
    { key: "-(x)", reasons: ["non_string_key", "invalid_value"] },
  ];
  const sources = cases.map(({ key }) => `{${key}:1}`);
  for (const [i, tree] of parseMany(sources).entries())
    assert.deepEqual(
      issues(tree).map(({ outcome, reason }) => [outcome, reason]),
      cases[i].reasons.map((reason) => ["invalid_syntax", reason]),
      sources[i],
    );
  assert.deepEqual(
    issues(parse("{(")).map(({ outcome, reason }) => [outcome, reason]),
    [
      "missing_value",
      "missing_parenthesis_close",
      "missing_colon",
      "missing_value",
      "missing_dictionary_close",
    ].map((reason) => ["incomplete_syntax", reason]),
  );
});

test("bad source stands for an operand or a parenthesized value and a stray delimiter does not", () => {
  const cases = [
    { source: "{'k':1+@}", reasons: ["unexpected_token"] },
    { source: "{'k':(@)}", reasons: ["unexpected_token"] },
    { source: "{(@):1}", reasons: ["unexpected_token"] },
    {
      source: "{'k':(@ ])}",
      reasons: ["unexpected_token", "unexpected_token"],
    },
    {
      source: "{'k':(] @)}",
      reasons: ["unexpected_token", "unexpected_token"],
    },
    { source: "{'k':(])}", reasons: ["unexpected_token", "missing_value"] },
    { source: "(@)+1", reasons: ["non_dictionary_root", "unexpected_token"] },
    { source: "(@)", reasons: ["unexpected_token", "missing_dictionary"] },
    {
      source: "{'k':(@",
      reasons: [
        "unexpected_token",
        "missing_parenthesis_close",
        "missing_dictionary_close",
      ],
    },
  ];
  const sources = cases.map(({ source }) => source);
  for (const [i, tree] of parseMany(sources).entries())
    assert.deepEqual(
      issues(tree).map(({ reason }) => reason),
      cases[i].reasons,
      sources[i],
    );
});

test("a plus after bad source in an operand position is the next operator rather than a sign", () => {
  const sources = ["1+@+2", "1+\0+2", "[1+@ + 2]"];
  for (const [i, tree] of parseMany(sources).entries())
    assert.deepEqual(
      [...walk(tree)]
        .filter(({ type }) => type === "binary_expression")
        .map(({ children }) => children.map(({ type }) => type)),
      [
        ["binary_expression", "+", "integer"],
        ["integer", "+", "syntax_issue"],
      ],
      sources[i],
    );
});

test("bad source after an operator leaves every kind of operand in the addition", () => {
  const contexts = [
    { open: "", close: "" },
    { open: "(", close: ")" },
    { open: "{'k':", close: "}" },
    { open: "{'k':(", close: ")}" },
    { open: "{", close: ":1}" },
  ];
  const operands = ["{}", "[2]", "(2)", "-2", "2", "'b'", "True", "x"];
  const cases = contexts.flatMap(({ open, close }) =>
    operands.map((operand) => ({
      source: `${open}'a'+@ ${operand}${close}`,
      addition: [open.length, open.length + 6 + operand.length],
    })),
  );
  const sources = cases.map(({ source }) => source);
  for (const [i, tree] of parseMany(sources).entries()) {
    const { source, addition } = cases[i];
    assert.deepEqual(
      [...walk(tree)]
        .filter(({ type }) => type === "binary_expression")
        .map(({ start, end }) => [start[1], end[1]]),
      [addition],
      source,
    );
    assert.deepEqual(
      issues(tree).filter(({ reason }) => /^(?:missing|extra)_/.test(reason)),
      [],
      source,
    );
  }
});
