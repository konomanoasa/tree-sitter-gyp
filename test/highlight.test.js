import assert from "node:assert/strict";
import {
  mkdirSync,
  mkdtempSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, test } from "node:test";
import { createTreeSitter, packageName, root } from "../scripts/tree-sitter.js";

const commandTimeoutMs = 60_000;
const firstCaptureColor = 17;
const newlineByte = 0x0a;

function decodeEntities(text) {
  return text
    .replaceAll("&lt;", "<")
    .replaceAll("&gt;", ">")
    .replaceAll("&quot;", '"')
    .replaceAll("&#39;", "'")
    .replaceAll("&amp;", "&");
}

function renderedCaptures(html, source) {
  const start = html.indexOf("<pre><code>");
  const end = html.indexOf("</code></pre>");
  assert.ok(start >= 0 && end >= start, html);
  const content = html.slice(start + "<pre><code>".length, end);
  const stack = [];
  const captures = [];
  let text = "";
  for (const part of content.matchAll(
    /<span class='([^']*)'>|<[/]span>|([^<]+)/g,
  )) {
    if (part[1] !== undefined) stack.push(part[1].replaceAll(" ", "."));
    else if (part[0] === "</span>") assert.notEqual(stack.pop(), undefined);
    else {
      const decoded = decodeEntities(part[2]);
      text += decoded;
      captures.push(
        ...Array(Buffer.byteLength(decoded)).fill(stack.at(-1) ?? ""),
      );
    }
  }
  assert.equal(stack.length, 0, "unclosed highlight span");
  assert.equal(
    text.replace(/\n$/, ""),
    source.replace(/\n$/, ""),
    "rendered source differs from the input",
  );
  return captures;
}

function createHighlighter({ directory, root, run, captureNames }) {
  const parserDirectory = join(directory, "parsers");
  mkdirSync(parserDirectory);
  symlinkSync(root, join(parserDirectory, "tree-sitter-test"), "junction");
  const configPath = join(directory, "highlight.json");
  const capturePath = join(directory, "captures.txt");
  writeFileSync(
    configPath,
    JSON.stringify({
      "parser-directories": [parserDirectory],
      theme: Object.fromEntries(
        captureNames.map((name, index) => [name, index + firstCaptureColor]),
      ),
    }),
  );
  writeFileSync(capturePath, `${captureNames.join("\n")}\n`);

  return (scope, source) => {
    const path = join(directory, "highlight.txt");
    writeFileSync(path, source);
    const captures = renderedCaptures(
      run([
        "highlight",
        "--check",
        "--captures-path",
        capturePath,
        "--config-path",
        configPath,
        "--html",
        "--layout",
        "fragment",
        "--style",
        "classes",
        "--scope",
        scope,
        path,
      ]),
      source,
    );
    for (const capture of captures) {
      assert.ok(
        capture === "" || captureNames.includes(capture),
        `unexpected final capture: ${capture}`,
      );
    }
    return captures;
  };
}

function assertCaptures(source, actual, ranges) {
  const bytes = Buffer.from(source);
  const expected = Array(bytes.length).fill("");
  let previousEnd = 0;
  for (const [start, end, capture] of ranges) {
    assert.ok(
      Number.isSafeInteger(start) && start >= previousEnd,
      "expected ranges must be ordered and disjoint",
    );
    assert.ok(
      Number.isSafeInteger(end) && end > start && end <= bytes.length,
      "expected range exceeds source bytes",
    );
    expected.fill(capture, start, end);
    previousEnd = end;
  }
  for (const [index, byte] of bytes.entries()) {
    if (byte !== newlineByte)
      assert.equal(
        actual[index],
        expected[index],
        `byte ${index} in ${JSON.stringify(source)}`,
      );
  }
}

const captureNames = [
  "boolean",
  "character.special",
  "comment",
  "keyword.modifier",
  "label",
  "number",
  "operator",
  "property",
  "punctuation.bracket",
  "punctuation.delimiter",
  "punctuation.special",
  "string",
  "string.escape",
  "string.regexp",
  "string.special.symbol",
  "variable",
];
let highlight;

let directory;
let runner;
before(() => {
  directory = mkdtempSync(join(tmpdir(), `${packageName}-highlight-`));
  runner = createTreeSitter();
  highlight = createHighlighter({
    directory,
    root,
    run: assertCommand,
    captureNames,
  });
});
after(() => {
  try {
    runner?.close();
  } finally {
    if (directory) rmSync(directory, { recursive: true, force: true });
  }
});

function assertCommand(arguments_) {
  const result = runner.run(arguments_, {
    timeout: commandTimeoutMs,
  });
  assert.ifError(result.error);
  assert.equal(result.status, 0, result.stdout + result.stderr);
  assert.doesNotMatch(result.stderr, /Non-standard highlight captures/);
  return result.stdout;
}

const finalCaptureCases = [
  {
    name: "template fields highlight comments and continuations only outside the expression",
    source: "{'':t'{#p\na #i\n + b \\\n#t\n}'}",
    captures: [
      [0, 1, "punctuation.bracket"],
      [1, 4, "punctuation.delimiter"],
      [4, 5, "string"],
      [5, 6, "punctuation.delimiter"],
      [6, 7, "punctuation.special"],
      [7, 9, "comment"],
      [20, 21, "punctuation.special"],
      [22, 24, "comment"],
      [25, 26, "punctuation.special"],
      [26, 27, "punctuation.delimiter"],
      [27, 28, "punctuation.bracket"],
    ],
  },
  {
    name: "format fields distinguish markers, conversion and format text",
    source: "{'':f'{2!s:>8}'}",
    captures: [
      [0, 1, "punctuation.bracket"],
      [1, 4, "punctuation.delimiter"],
      [4, 5, "string"],
      [5, 6, "punctuation.delimiter"],
      [6, 7, "punctuation.special"],
      [8, 9, "punctuation.special"],
      [9, 10, "character.special"],
      [10, 11, "punctuation.delimiter"],
      [11, 13, "string"],
      [13, 14, "punctuation.special"],
      [14, 15, "punctuation.delimiter"],
      [15, 16, "punctuation.bracket"],
    ],
  },
  {
    name: "grouped roots, boolean operands and integer additions",
    source: "({'k':-False+(0xE)})",
    captures: [
      [0, 2, "punctuation.bracket"],
      [2, 3, "punctuation.delimiter"],
      [3, 4, "property"],
      [4, 6, "punctuation.delimiter"],
      [6, 7, "operator"],
      [7, 12, "boolean"],
      [12, 13, "operator"],
      [13, 14, "punctuation.bracket"],
      [14, 17, "number"],
      [17, 20, "punctuation.bracket"],
    ],
  },
  {
    name: "integer prefixes, separators and digit runs are numbers only in valid literals",
    source: "{'':-0xFF_FF+0b_1+0O7+1_000+0x_}",
    captures: [
      [0, 1, "punctuation.bracket"],
      [1, 4, "punctuation.delimiter"],
      [4, 5, "operator"],
      [5, 12, "number"],
      [12, 13, "operator"],
      [13, 17, "number"],
      [17, 18, "operator"],
      [18, 21, "number"],
      [21, 22, "operator"],
      [22, 27, "number"],
      [27, 28, "operator"],
      [31, 32, "punctuation.bracket"],
    ],
  },
  {
    name: "only direct string keys highlight literal contents as properties",
    source: "{'a' 'b':0,('c'):1,'d'+'e':2}",
    captures: [
      [0, 1, "punctuation.bracket"],
      [1, 2, "punctuation.delimiter"],
      [2, 3, "property"],
      [3, 4, "punctuation.delimiter"],
      [5, 6, "punctuation.delimiter"],
      [6, 7, "property"],
      [7, 9, "punctuation.delimiter"],
      [9, 10, "number"],
      [10, 11, "punctuation.delimiter"],
      [11, 12, "punctuation.bracket"],
      [12, 13, "punctuation.delimiter"],
      [13, 14, "string"],
      [14, 15, "punctuation.delimiter"],
      [15, 16, "punctuation.bracket"],
      [16, 17, "punctuation.delimiter"],
      [17, 18, "number"],
      [18, 20, "punctuation.delimiter"],
      [20, 21, "string"],
      [21, 22, "punctuation.delimiter"],
      [22, 23, "operator"],
      [23, 24, "punctuation.delimiter"],
      [24, 25, "string"],
      [25, 27, "punctuation.delimiter"],
      [27, 28, "number"],
      [28, 29, "punctuation.bracket"],
    ],
  },
  {
    name: "adjacent expansions, nested variable, name escape and incomplete suffix",
    source: String.raw`{'<(k)':'<!(f(<(x)))>( y\x62 )<(u'}`,
    captures: [
      [0, 1, "punctuation.bracket"],
      [1, 2, "punctuation.delimiter"],
      [2, 6, "property"],
      [6, 9, "punctuation.delimiter"],
      [9, 12, "punctuation.special"],
      [12, 14, "string"],
      [14, 16, "punctuation.special"],
      [16, 17, "variable"],
      [17, 18, "punctuation.special"],
      [18, 19, "string"],
      [19, 20, "punctuation.special"],
      [20, 22, "punctuation.special"],
      [22, 23, "string"],
      [23, 24, "variable"],
      [24, 28, "string.escape"],
      [28, 29, "string"],
      [29, 30, "punctuation.special"],
      [30, 33, "string"],
      [33, 34, "punctuation.delimiter"],
      [34, 35, "punctuation.bracket"],
    ],
  },
  {
    name: "each nested expansion separates its modifier, punctuation and body",
    source: "{'k':'<|tag(out >@m(x) ^!cmd(y))'}",
    captures: [
      [0, 1, "punctuation.bracket"],
      [1, 2, "punctuation.delimiter"],
      [2, 3, "property"],
      [3, 6, "punctuation.delimiter"],
      [6, 8, "punctuation.special"],
      [8, 11, "keyword.modifier"],
      [11, 12, "punctuation.special"],
      [12, 16, "string"],
      [16, 18, "punctuation.special"],
      [18, 19, "keyword.modifier"],
      [19, 20, "punctuation.special"],
      [20, 21, "variable"],
      [21, 22, "punctuation.special"],
      [22, 23, "string"],
      [23, 25, "punctuation.special"],
      [25, 28, "keyword.modifier"],
      [28, 29, "punctuation.special"],
      [29, 30, "string"],
      [30, 32, "punctuation.special"],
      [32, 33, "punctuation.delimiter"],
      [33, 34, "punctuation.bracket"],
    ],
  },
  ...["@", "|"].map((marker) => ({
    name: `^${marker} starts an expansion in sources and a regex in sources/`,
    source: `{'sources':['^${marker}(x)'],'sources/':[['include','^${marker}(x)']]}`,
    captures: [
      [0, 1, "punctuation.bracket"],
      [1, 2, "punctuation.delimiter"],
      [2, 9, "property"],
      [9, 11, "punctuation.delimiter"],
      [11, 12, "punctuation.bracket"],
      [12, 13, "punctuation.delimiter"],
      [13, 16, "punctuation.special"],
      [16, 17, marker === "@" ? "variable" : "string"],
      [17, 18, "punctuation.special"],
      [18, 19, "punctuation.delimiter"],
      [19, 20, "punctuation.bracket"],
      [20, 22, "punctuation.delimiter"],
      [22, 30, "property"],
      [30, 32, "punctuation.delimiter"],
      [32, 34, "punctuation.bracket"],
      [34, 35, "punctuation.delimiter"],
      [35, 42, "string"],
      [42, 45, "punctuation.delimiter"],
      [45, 46, "operator"],
      [46, 47, marker === "@" ? "string.regexp" : "operator"],
      [47, 48, "punctuation.bracket"],
      [48, 49, "string.regexp"],
      [49, 50, "punctuation.bracket"],
      [50, 51, "punctuation.delimiter"],
      [51, 54, "punctuation.bracket"],
    ],
  })),
  {
    name: "punctuation, literals, comments and line continuation",
    source: "{'a': -2} #x\n\\\n",
    captures: [
      [0, 1, "punctuation.bracket"],
      [1, 2, "punctuation.delimiter"],
      [2, 3, "property"],
      [3, 4, "punctuation.delimiter"],
      [4, 5, "punctuation.delimiter"],
      [6, 7, "operator"],
      [7, 8, "number"],
      [8, 9, "punctuation.bracket"],
      [10, 12, "comment"],
      [13, 14, "punctuation.special"],
    ],
  },
  {
    name: "malformed escape remains uncolored",
    source: String.raw`{'': '\x1'}`,
    captures: [
      [0, 1, "punctuation.bracket"],
      [1, 3, "punctuation.delimiter"],
      [3, 4, "punctuation.delimiter"],
      [5, 6, "punctuation.delimiter"],
      [9, 10, "punctuation.delimiter"],
      [10, 11, "punctuation.bracket"],
    ],
  },
  {
    name: "unfinished malformed escape remains uncolored",
    source: String.raw`{'': '\x1`,
    captures: [
      [0, 1, "punctuation.bracket"],
      [1, 3, "punctuation.delimiter"],
      [3, 4, "punctuation.delimiter"],
      [5, 6, "punctuation.delimiter"],
    ],
  },
  {
    name: "named Unicode escape highlights the name and introducer separately from the braces",
    source: String.raw`{'': '\N{SPACE}'}`,
    captures: [
      [0, 1, "punctuation.bracket"],
      [1, 3, "punctuation.delimiter"],
      [3, 4, "punctuation.delimiter"],
      [5, 6, "punctuation.delimiter"],
      [6, 8, "string.escape"],
      [8, 9, "punctuation.bracket"],
      [9, 14, "string.escape"],
      [14, 15, "punctuation.bracket"],
      [15, 16, "punctuation.delimiter"],
      [16, 17, "punctuation.bracket"],
    ],
  },
  {
    name: "recognized out of range Unicode escape",
    source: String.raw`{'': '\U00110000'}`,
    captures: [
      [0, 1, "punctuation.bracket"],
      [1, 3, "punctuation.delimiter"],
      [3, 4, "punctuation.delimiter"],
      [5, 6, "punctuation.delimiter"],
      [6, 16, "string.escape"],
      [16, 17, "punctuation.delimiter"],
      [17, 18, "punctuation.bracket"],
    ],
  },
  {
    name: "colon inside an entry issue",
    source: "{'a': @ : 2}",
    captures: [
      [0, 1, "punctuation.bracket"],
      [1, 2, "punctuation.delimiter"],
      [2, 3, "property"],
      [3, 4, "punctuation.delimiter"],
      [4, 5, "punctuation.delimiter"],
      [8, 9, "punctuation.delimiter"],
      [10, 11, "number"],
      [11, 12, "punctuation.bracket"],
    ],
  },
  {
    name: "colons inside entry and list issues",
    source: "{'a'::[1:2]}",
    captures: [
      [0, 1, "punctuation.bracket"],
      [1, 2, "punctuation.delimiter"],
      [2, 3, "property"],
      [3, 4, "punctuation.delimiter"],
      [4, 6, "punctuation.delimiter"],
      [6, 7, "punctuation.bracket"],
      [7, 8, "number"],
      [8, 9, "punctuation.delimiter"],
      [9, 10, "number"],
      [10, 12, "punctuation.bracket"],
    ],
  },
  {
    name: "colon outside an entry remains uncolored",
    source: "{}:",
    captures: [[0, 2, "punctuation.bracket"]],
  },
  {
    name: "a command nested in a variable name keeps its own captures",
    source: "{'':'<(a<!(b)c)'}",
    captures: [
      [0, 1, "punctuation.bracket"],
      [1, 3, "punctuation.delimiter"],
      [3, 4, "punctuation.delimiter"],
      [4, 5, "punctuation.delimiter"],
      [5, 7, "punctuation.special"],
      [7, 8, "variable"],
      [8, 11, "punctuation.special"],
      [11, 12, "string"],
      [12, 13, "punctuation.special"],
      [13, 14, "variable"],
      [14, 15, "punctuation.special"],
      [15, 16, "punctuation.delimiter"],
      [16, 17, "punctuation.bracket"],
    ],
  },
  {
    name: "raw bytes keep their backslash in the string capture",
    source: String.raw`{'': br'\x1'}`,
    captures: [
      [0, 1, "punctuation.bracket"],
      [1, 3, "punctuation.delimiter"],
      [3, 4, "punctuation.delimiter"],
      [5, 7, "string"],
      [7, 8, "punctuation.delimiter"],
      [8, 11, "string"],
      [11, 12, "punctuation.delimiter"],
      [12, 13, "punctuation.bracket"],
    ],
  },
  {
    name: "unknown prefix body stays string content",
    source: String.raw`{'': rr'\x1'}`,
    captures: [
      [0, 1, "punctuation.bracket"],
      [1, 3, "punctuation.delimiter"],
      [3, 4, "punctuation.delimiter"],
      [7, 8, "punctuation.delimiter"],
      [8, 11, "string"],
      [11, 12, "punctuation.delimiter"],
      [12, 13, "punctuation.bracket"],
    ],
  },
  ...["{}\\", "{}\\ "].map((source) => ({
    name: `continuation only colors its marker in ${JSON.stringify(source)}`,
    source,
    captures: [
      [0, 2, "punctuation.bracket"],
      [2, 3, "punctuation.special"],
    ],
  })),
];

for (const { name, source, captures } of finalCaptureCases) {
  test(`gyp: ${name}`, () => {
    assertCaptures(source, highlight("source.gyp", source), captures);
  });
}

function captures(source) {
  const path = join(directory, "invalid.gyp");
  writeFileSync(path, source);
  return assertCommand([
    "query",
    "--scope",
    "source.gyp",
    "--captures",
    join(root, "queries/highlights.scm"),
    path,
  ])
    .split("\n")
    .flatMap((line) => {
      const match = line.match(
        /capture: [0-9]+ - ([a-z.]+), start: \(([0-9]+), ([0-9]+)\), end: \(([0-9]+), ([0-9]+)\)/,
      );
      return match
        ? [
            {
              name: match[1],
              start: [Number(match[2]), Number(match[3])],
              end: [Number(match[4]), Number(match[5])],
            },
          ]
        : [];
    });
}

test("CRLF continuation captures exclude both newline bytes", () => {
  assert.deepEqual(
    captures("{}\\\r\n").filter(({ name }) => name === "punctuation.special"),
    [{ name: "punctuation.special", start: [0, 2], end: [0, 3] }],
  );
});

test("each bar has one capture for a file list, a regex branch or a conditional", () => {
  const source = "{'k':'<|m(out)', 'sources/':[['include','a|(?(1)b|c)']]}";
  assert.deepEqual(
    captures(source)
      .filter(
        ({ start: [, from], end: [, to] }) => source.slice(from, to) === "|",
      )
      .map(({ name }) => name),
    ["punctuation.special", "operator", "operator"],
  );
});

test("regex literals, escapes, negated classes, counts and comments have distinct leaf captures", () => {
  const source = String.raw`{'sources/': [['exclude', 'a\\.[^b]{2,3}(?#inside)(?x:#last)']]} # outside`;
  const start = source.indexOf("a\\\\");
  const end = source.indexOf("'", start);
  const ranges = captures(source).filter(
    ({ name, start: [, column] }) =>
      (column >= start && column < end) || name === "comment",
  );
  assert.deepEqual(
    ranges.map(({ name, start: [, from], end: [, to] }) => [
      source.slice(from, to),
      name,
    ]),
    [
      ["a", "string.regexp"],
      ["\\\\.", "string.escape"],
      ["[", "punctuation.bracket"],
      ["^", "operator"],
      ["b", "string.regexp"],
      ["]", "punctuation.bracket"],
      ["{", "punctuation.bracket"],
      ["2", "number"],
      [",", "punctuation.delimiter"],
      ["3", "number"],
      ["}", "punctuation.bracket"],
      ["(", "punctuation.bracket"],
      ["?", "punctuation.special"],
      ["#", "comment"],
      ["inside", "comment"],
      [")", "punctuation.bracket"],
      ["(", "punctuation.bracket"],
      ["?", "punctuation.special"],
      ["x", "keyword.modifier"],
      [":", "punctuation.delimiter"],
      ["#", "comment"],
      ["last)", "comment"],
      ["#", "comment"],
      [" outside", "comment"],
    ],
  );
});

test("escape fragments highlight up to decoding failures and NUL without capturing the invalid byte", () => {
  for (const invalid of [Buffer.from([0]), Buffer.from([0xff])]) {
    for (const fragment of ["\\", "\\x4", "\\u123", "\\U0001", "\\N{LATIN"]) {
      const prefix = Buffer.from("{'': 'a");
      const source = Buffer.concat([
        prefix,
        Buffer.from(fragment),
        invalid,
        Buffer.from("b'}"),
      ]);
      const end = prefix.length + fragment.length;
      const result = captures(source);
      assert.deepEqual(
        result.filter(({ name }) => name === "string.escape"),
        [{ name: "string.escape", start: [0, prefix.length], end: [0, end] }],
      );
      assert.ok(
        result.every(
          (capture) => capture.end[1] <= end || capture.start[1] > end,
        ),
      );
      assert.ok(
        result.some(
          (capture) =>
            capture.name === "string" &&
            capture.start[1] === end + 1 &&
            capture.end[1] === end + 2,
        ),
      );
    }
  }
});

test("string and raw filter escapes keep separate arguments while decoded filter characters retain their spelling", () => {
  const source = String.raw`{'s':'\x41\101\N{SPACE}', 'sources/':[['include',r'\x41'],['exclude','\x41']]}`;
  assert.deepEqual(
    captures(source)
      .filter(
        ({ name }) => name === "string.escape" || name === "string.regexp",
      )
      .map(({ name, start: [, a], end: [, b] }) => [source.slice(a, b), name]),
    [
      ["\\x", "string.escape"],
      ["41", "string.escape"],
      ["\\", "string.escape"],
      ["101", "string.escape"],
      ["\\N", "string.escape"],
      ["SPACE", "string.escape"],
      ["\\x", "string.escape"],
      ["41", "string.escape"],
      ["\\x41", "string.regexp"],
    ],
  );
});
