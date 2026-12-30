import assert from "node:assert/strict";
import { test } from "node:test";
import { snapshot } from "./support/cst.js";
import { createParser, parse, parseMany } from "./support/parser.js";

const nestedFilters = "{'sources/': [['exclude', r'['], ".repeat(12);
const histories = [
  {
    name: "a grouped key changes type and loses its closing parenthesis beside a grouped value",
    source: "{('a'+'b'):('x'+'y'), 'tail':0}",
    edits: [
      { byte: 2, deleteBytes: 3, insert: "123" },
      { byte: 9, deleteBytes: 1, insert: "" },
      { byte: 9, deleteBytes: 0, insert: ")" },
      { byte: 2, deleteBytes: 3, insert: "'a'" },
    ],
  },
  {
    name: "a deeply nested filter list closes, becomes an addition and reopens",
    source: nestedFilters,
    edits: [
      { byte: nestedFilters.length, deleteBytes: 0, insert: "]" },
      { byte: nestedFilters.length + 1, deleteBytes: 0, insert: " + []" },
      { byte: nestedFilters.length + 1, deleteBytes: 5, insert: "" },
      { byte: nestedFilters.length, deleteBytes: 1, insert: "" },
    ],
  },
  {
    name: "ordinary numeric escapes lose and regain their final digit",
    source: "{'': '\\x41\\u0041\\101'}",
    edits: [
      { byte: 9, deleteBytes: 1, insert: "" },
      { byte: 9, deleteBytes: 0, insert: "1" },
      { byte: 15, deleteBytes: 1, insert: "" },
      { byte: 15, deleteBytes: 0, insert: "1" },
    ],
  },
  {
    name: "global flag edits and list addition preserve or remove the static pattern",
    source: "{'sources/': [['exclude', r'(?a)(?u)[z-a]']], 'tail': 0}",
    edits: [
      { byte: 30, deleteBytes: 1, insert: "u" },
      { byte: 30, deleteBytes: 1, insert: "a" },
      { byte: 44, deleteBytes: 0, insert: " + []" },
      { byte: 34, deleteBytes: 1, insert: "a" },
      { byte: 44, deleteBytes: 5, insert: "" },
      { byte: 34, deleteBytes: 1, insert: "u" },
    ],
  },
  {
    name: "inline flags, character ranges and escaped operators change inside a filter",
    source: "{'sources/': [['exclude', r'(?x:[a-z] a)+'], ['include', '.']]}",
    edits: [
      { byte: 30, deleteBytes: 1, insert: "i" },
      { byte: 30, deleteBytes: 1, insert: "x" },
      { byte: 35, deleteBytes: 1, insert: "A" },
      { byte: 35, deleteBytes: 1, insert: "z" },
      { byte: 36, deleteBytes: 1, insert: "" },
      { byte: 36, deleteBytes: 0, insert: "]" },
      { byte: 26, deleteBytes: 1, insert: "" },
      { byte: 26, deleteBytes: 0, insert: "r" },
    ],
  },
  {
    name: "a conditional switches verbose mode in one branch and reopens a character class in the other",
    source: "{'sources/': [['include', r'(?x:(a)(?(1)(?-x: b)|[c]))']]}",
    edits: [
      { byte: 42, deleteBytes: 1, insert: "" },
      { byte: 50, deleteBytes: 2, insert: "" },
      { byte: 50, deleteBytes: 0, insert: "]" },
      { byte: 51, deleteBytes: 0, insert: ")" },
      { byte: 42, deleteBytes: 0, insert: "-" },
    ],
  },
  {
    name: "an octal escape at EOF gains a digit or a closing quote after a bad quantifier",
    source: "{'sources/': [['include', 'a**\\52",
    edits: [
      { byte: 33, deleteBytes: 0, insert: "0" },
      { byte: 33, deleteBytes: 1, insert: "'" },
      { byte: 33, deleteBytes: 1, insert: "" },
      { byte: 32, deleteBytes: 1, insert: "1" },
      { byte: 33, deleteBytes: 0, insert: "0" },
    ],
  },
  {
    name: "an EOF class and its host delimiters close and reopen independently",
    source: "{'sources/': [['exclude', r'[ab",
    edits: [
      { byte: 31, deleteBytes: 0, insert: "]" },
      { byte: 32, deleteBytes: 0, insert: "'" },
      { byte: 33, deleteBytes: 0, insert: "]]}" },
      { byte: 33, deleteBytes: 3, insert: "" },
      { byte: 32, deleteBytes: 1, insert: "" },
      { byte: 31, deleteBytes: 1, insert: "" },
    ],
  },
  {
    name: "a decoded delimiter and a variable expansion introduced by an escape change pattern ownership",
    source: "{'sources/': [['include', '\\x2ename)']]}",
    edits: [
      { byte: 29, deleteBytes: 2, insert: "3c" },
      { byte: 31, deleteBytes: 0, insert: "(" },
      { byte: 31, deleteBytes: 1, insert: "" },
      { byte: 29, deleteBytes: 2, insert: "2e" },
    ],
  },
  {
    name: "a caret switches between an expansion phase and a regex anchor as the filter key changes",
    source: "{'sources/': [['include', '^@(names)']]}",
    edits: [
      { byte: 9, deleteBytes: 1, insert: "" },
      { byte: 27, deleteBytes: 0, insert: "!" },
      { byte: 9, deleteBytes: 0, insert: "/" },
      { byte: 27, deleteBytes: 1, insert: "<" },
      { byte: 27, deleteBytes: 1, insert: "^" },
    ],
  },
  {
    name: "a phase or modifier edit switches a file list between a filter pattern and an expansion",
    source: "{'sources/': [['include', '^|tag(out)']]}",
    edits: [
      { byte: 27, deleteBytes: 1, insert: "<" },
      { byte: 30, deleteBytes: 1, insert: "+" },
      { byte: 30, deleteBytes: 1, insert: "-" },
      { byte: 27, deleteBytes: 1, insert: "^" },
    ],
  },
  {
    name: "source filter keys, actions and later elements reclassify the preceding literal",
    source: "{'sources/': [['exclude', r'a'], ['include', '.']]}",
    edits: [
      { byte: 9, deleteBytes: 1, insert: "" },
      { byte: 9, deleteBytes: 0, insert: "/" },
      { byte: 16, deleteBytes: 1, insert: "x" },
      { byte: 16, deleteBytes: 1, insert: "e" },
      { byte: 29, deleteBytes: 0, insert: "<(name)" },
      { byte: 29, deleteBytes: 7, insert: "" },
      { byte: 30, deleteBytes: 0, insert: " 'b'" },
      { byte: 30, deleteBytes: 4, insert: "" },
      { byte: 30, deleteBytes: 0, insert: ", 9" },
      { byte: 30, deleteBytes: 3, insert: "" },
    ],
  },
  {
    name: "command markers change between bare text and early or late command expansions",
    source: "{'k':'!(echo)'}",
    edits: [
      { byte: 6, deleteBytes: 0, insert: "<" },
      { byte: 6, deleteBytes: 1, insert: ">" },
      { byte: 8, deleteBytes: 0, insert: "@" },
      { byte: 6, deleteBytes: 1, insert: "^" },
      { byte: 6, deleteBytes: 1, insert: "" },
    ],
  },
  {
    name: "changing the outer marker, modifier or close preserves a nested expansion",
    source: "{'k':'<|tag(out >(x))'}",
    edits: [
      { byte: 20, deleteBytes: 1, insert: "" },
      { byte: 20, deleteBytes: 0, insert: ")" },
      { byte: 8, deleteBytes: 0, insert: "@" },
      { byte: 7, deleteBytes: 1, insert: "!" },
      { byte: 7, deleteBytes: 1, insert: "" },
      { byte: 8, deleteBytes: 3, insert: "" },
      { byte: 8, deleteBytes: 0, insert: "my.tag-2" },
    ],
  },
  {
    name: "radix and separator edits reclassify the entire integer including untouched digit runs",
    source: "{'n':0x1_00+2}",
    edits: [
      { byte: 6, deleteBytes: 1, insert: "b" },
      { byte: 10, deleteBytes: 1, insert: "2" },
      { byte: 6, deleteBytes: 1, insert: "O" },
      { byte: 8, deleteBytes: 1, insert: "" },
      { byte: 5, deleteBytes: 2, insert: "" },
      { byte: 6, deleteBytes: 0, insert: "_" },
      { byte: 7, deleteBytes: 0, insert: "_" },
      { byte: 7, deleteBytes: 1, insert: "" },
    ],
  },
  {
    name: "editing a grouped root changes an incomplete radix, unary sign and binary operand",
    source: "({'k':0x})",
    edits: [
      { byte: 8, deleteBytes: 0, insert: "E" },
      { byte: 9, deleteBytes: 0, insert: "+--1" },
      { byte: 0, deleteBytes: 1, insert: "" },
      { byte: 0, deleteBytes: 0, insert: "(" },
      { byte: 8, deleteBytes: 1, insert: "_" },
      { byte: 9, deleteBytes: 0, insert: "2" },
    ],
  },
  {
    name: "appending a quote or newline resolves the same unfinished field in different ways",
    source: "{'k': f'{'a",
    edits: [
      { byte: 11, deleteBytes: 0, insert: "'}'}" },
      { byte: 11, deleteBytes: 4, insert: "" },
      { byte: 10, deleteBytes: 1, insert: ', "next": 1}' },
      { byte: 22, deleteBytes: 0, insert: "\n" },
      { byte: 22, deleteBytes: 1, insert: "" },
      { byte: 22, deleteBytes: 0, insert: "'}'}" },
    ],
  },
  {
    name: "a damaged format field closes, changes its conversion and rejoins after byte repair",
    source: Buffer.concat([Buffer.from("{'k':f'{x"), Buffer.from([0xff])]),
    edits: [
      { byte: 10, deleteBytes: 0, insert: "!r}<(y)'}" },
      { byte: 11, deleteBytes: 1, insert: "x" },
      { byte: 11, deleteBytes: 1, insert: "s" },
      { byte: 9, deleteBytes: 1, insert: "" },
      { byte: 9, deleteBytes: 0, insert: "日" },
      { byte: 10, deleteBytes: 1, insert: "" },
      { byte: 9, deleteBytes: 2, insert: "日" },
    ],
  },
  {
    name: "extending and shortening a format expression changes ownership of comments and continuations",
    source: "{'':f'{a #c\n}'}",
    edits: [
      { byte: 12, deleteBytes: 0, insert: "+b" },
      { byte: 7, deleteBytes: 1, insert: "" },
      { byte: 7, deleteBytes: 0, insert: "a" },
      { byte: 9, deleteBytes: 2, insert: "\\" },
      { byte: 11, deleteBytes: 2, insert: "" },
      { byte: 11, deleteBytes: 0, insert: "!r" },
    ],
  },
  {
    name: "format prefix and replacement braces split and rejoin string contents",
    source: "{'k':f'{2}<(x)'}",
    edits: [
      { byte: 5, deleteBytes: 1, insert: "r" },
      { byte: 5, deleteBytes: 1, insert: "rf" },
      { byte: 10, deleteBytes: 1, insert: "" },
      { byte: 10, deleteBytes: 0, insert: ":03d}" },
    ],
  },
  {
    name: "closing a variable splits ordinary text and deleting its close rejoins it",
    source: "{'x':'abc<(name)def'}",
    edits: [
      { byte: 15, deleteBytes: 1, insert: "" },
      { byte: 15, deleteBytes: 0, insert: ")" },
    ],
  },
  {
    name: "an expansion closes, splits across literals, rejoins and reopens",
    source: "{'k':'<(root/src'}",
    edits: [
      { byte: 12, deleteBytes: 0, insert: ")" },
      { byte: 8, deleteBytes: 0, insert: "' '" },
      { byte: 8, deleteBytes: 3, insert: "" },
      { byte: 12, deleteBytes: 1, insert: "" },
    ],
  },
  {
    name: "newlines before and after a nested close change which expansion survives",
    source: "{'k':'''<!(a<(b)c)'''}",
    edits: [
      { byte: 16, deleteBytes: 0, insert: "\n" },
      { byte: 15, deleteBytes: 0, insert: "\n" },
      { byte: 14, deleteBytes: 1, insert: "" },
      { byte: 14, deleteBytes: 1, insert: "" },
      { byte: 12, deleteBytes: 0, insert: "() " },
      { byte: 17, deleteBytes: 0, insert: "a\\nb" },
      { byte: 19, deleteBytes: 1, insert: "r" },
    ],
  },
  {
    name: "inner parentheses around a nested expansion change the text and close it belongs to",
    source: "{'k':'<!(a(b<(c(d))e)f)'}",
    edits: [
      { byte: 10, deleteBytes: 1, insert: "" },
      { byte: 10, deleteBytes: 0, insert: "((" },
      { byte: 20, deleteBytes: 0, insert: ")" },
      { byte: 16, deleteBytes: 1, insert: "" },
      { byte: 16, deleteBytes: 0, insert: "((" },
      { byte: 13, deleteBytes: 1, insert: "" },
      { byte: 13, deleteBytes: 0, insert: "^" },
      { byte: 7, deleteBytes: 1, insert: "" },
    ],
  },
  {
    name: "a raw prefix or escape edit changes a multiline filter between regex and GYP",
    source: String.raw`{'sources/': [['include', '<(a\nb)']]}`,
    edits: [
      { byte: 26, deleteBytes: 0, insert: "r" },
      { byte: 26, deleteBytes: 1, insert: "" },
      { byte: 31, deleteBytes: 1, insert: "r" },
      { byte: 31, deleteBytes: 1, insert: "x0a" },
      { byte: 29, deleteBytes: 1, insert: " " },
    ],
  },
  {
    name: "closing a sequence of unmatched openers invalidates cached lookahead",
    source: `{'k':'${"<!(f()".repeat(64)}<(x)'}`,
    edits: [
      { byte: 394, deleteBytes: 0, insert: ")".repeat(64) },
      { byte: 395, deleteBytes: 63, insert: "" },
      { byte: 394, deleteBytes: 1, insert: "" },
    ],
  },
  {
    name: "key gap becomes a value prefix when its colon is removed across comments and continuations",
    source: "{'a' @ #c\n @\\\n : 1}",
    edits: [
      { byte: 15, deleteBytes: 1, insert: "" },
      { byte: 15, deleteBytes: 0, insert: ":" },
      { byte: 15, deleteBytes: 3, insert: "" },
      { byte: 15, deleteBytes: 0, insert: ": 1" },
      { byte: 15, deleteBytes: 1, insert: ", 'b':" },
    ],
  },
  {
    name: "EOF appends resolve or invalidate the colon missing before a bad source run",
    source: "{'a' @",
    edits: [
      { byte: 6, deleteBytes: 0, insert: " #c\n: 1}" },
      { byte: 6, deleteBytes: 8, insert: "" },
      { byte: 6, deleteBytes: 0, insert: "}" },
      { byte: 6, deleteBytes: 1, insert: " 1}" },
      { byte: 6, deleteBytes: 3, insert: "" },
      { byte: 6, deleteBytes: 0, insert: "@ : 1}" },
      { byte: 8, deleteBytes: 2, insert: "" },
    ],
  },
  {
    name: "EOF appends resolve or invalidate the separator missing before a bare word, also after its string is reused",
    source: "{'a' abc",
    edits: [
      { byte: 8, deleteBytes: 0, insert: "''" },
      { byte: 8, deleteBytes: 2, insert: "" },
      { byte: 4, deleteBytes: 0, insert: ": 'b'" },
      { byte: 2, deleteBytes: 0, insert: "z" },
      { byte: 2, deleteBytes: 1, insert: "" },
      { byte: 13, deleteBytes: 0, insert: " " },
      { byte: 13, deleteBytes: 1, insert: "" },
      { byte: 13, deleteBytes: 0, insert: "''}" },
      { byte: 13, deleteBytes: 3, insert: "" },
      { byte: 10, deleteBytes: 3, insert: "abé" },
    ],
  },
  {
    name: "a multibyte value after a key gap changes its boundary when a continuation byte breaks",
    source: Buffer.concat([
      Buffer.from("{'a' @ "),
      Buffer.from([0xff]),
      Buffer.from(": 1}"),
    ]),
    edits: [
      { byte: 7, deleteBytes: 1, insert: "é" },
      { byte: 8, deleteBytes: 1, insert: "@" },
      { byte: 7, deleteBytes: 2, insert: "é" },
      { byte: 7, deleteBytes: 2, insert: "" },
    ],
  },
  {
    name: "value recovery changes ownership only when a value or comma is inserted",
    source: "{'a': @ : 2}",
    edits: [
      { byte: 6, deleteBytes: 0, insert: "1 " },
      { byte: 6, deleteBytes: 2, insert: "" },
      { byte: 8, deleteBytes: 0, insert: "," },
      { byte: 8, deleteBytes: 1, insert: "" },
      { byte: 6, deleteBytes: 1, insert: ":" },
      { byte: 6, deleteBytes: 1, insert: "@" },
      { byte: 10, deleteBytes: 1, insert: "" },
      { byte: 10, deleteBytes: 0, insert: "2" },
      { byte: 8, deleteBytes: 0, insert: "#c\n" },
      { byte: 12, deleteBytes: 2, insert: "\\\n, 'b': 3" },
      { byte: 14, deleteBytes: 0, insert: ":" },
      { byte: 14, deleteBytes: 1, insert: "#d\n2" },
    ],
  },
  {
    name: "bad key source changes owner when the confirming colon or comma is edited",
    source: "{'a':1 @ @ :2}",
    edits: [
      { byte: 10, deleteBytes: 1, insert: "" },
      { byte: 10, deleteBytes: 0, insert: ":" },
      { byte: 6, deleteBytes: 0, insert: "," },
      { byte: 6, deleteBytes: 1, insert: "" },
      { byte: 8, deleteBytes: 0, insert: "#c\n" },
      { byte: 8, deleteBytes: 3, insert: "" },
      { byte: 9, deleteBytes: 1, insert: "'k'" },
    ],
  },
  {
    name: "continued indentation changes between incomplete invalid and blank after EOF edits",
    source: "{}\n \\\n\t",
    edits: [
      { byte: 7, deleteBytes: 0, insert: "{}" },
      { byte: 7, deleteBytes: 2, insert: "" },
      { byte: 7, deleteBytes: 0, insert: "#c" },
      { byte: 7, deleteBytes: 2, insert: "\\" },
      { byte: 8, deleteBytes: 0, insert: "\n" },
      { byte: 9, deleteBytes: 0, insert: "\n" },
      { byte: 9, deleteBytes: 1, insert: "" },
    ],
  },
  {
    name: "root scalar joins change when containers or explicit continuations are added and removed",
    source: "'a'\n 'b'",
    edits: [
      { byte: 3, deleteBytes: 0, insert: "\\" },
      { byte: 3, deleteBytes: 1, insert: "" },
      { byte: 8, deleteBytes: 0, insert: "]" },
      { byte: 0, deleteBytes: 0, insert: "[" },
      { byte: 0, deleteBytes: 1, insert: "" },
    ],
  },
  {
    name: "root strings rejoin when a continuation loses or regains its newline",
    source: "'a' \\\n'b'",
    edits: [
      { byte: 5, deleteBytes: 1, insert: " " },
      { byte: 5, deleteBytes: 1, insert: "" },
      { byte: 5, deleteBytes: 0, insert: "\n\n" },
      { byte: 6, deleteBytes: 1, insert: "" },
    ],
  },
  {
    name: "damaged root integer digits follow logical-line edits after the invalid byte",
    source: Buffer.concat([
      Buffer.from("-"),
      Buffer.from([0xff]),
      Buffer.from(" 12"),
    ]),
    edits: [
      { byte: 2, deleteBytes: 0, insert: "\n" },
      { byte: 2, deleteBytes: 1, insert: "\\\n" },
      { byte: 2, deleteBytes: 2, insert: "\\" },
      { byte: 2, deleteBytes: 1, insert: "#" },
      { byte: 2, deleteBytes: 1, insert: "@" },
      { byte: 2, deleteBytes: 1, insert: "" },
    ],
  },
  {
    name: "a signed EOF prefix switches between a boolean operand and an extra root string",
    source: "+T",
    edits: [
      { byte: 2, deleteBytes: 0, insert: "rue" },
      { byte: 3, deleteBytes: 2, insert: "" },
      { byte: 3, deleteBytes: 0, insert: "''" },
      { byte: 3, deleteBytes: 2, insert: "" },
      { byte: 1, deleteBytes: 0, insert: "\n" },
      { byte: 1, deleteBytes: 1, insert: "" },
    ],
  },
  {
    name: "an adjacent EOF prefix becomes a boolean or a confirmed mixed literal",
    source: "['a'T",
    edits: [
      { byte: 5, deleteBytes: 0, insert: "rue" },
      { byte: 5, deleteBytes: 3, insert: "" },
      { byte: 4, deleteBytes: 1, insert: "t" },
      { byte: 4, deleteBytes: 1, insert: "F" },
      { byte: 1, deleteBytes: 0, insert: "b" },
      { byte: 6, deleteBytes: 0, insert: "alse" },
    ],
  },
  {
    name: "root sign and missing digits respond to logical-line and container edits",
    source: "-\n 1",
    edits: [
      { byte: 1, deleteBytes: 0, insert: "\\" },
      { byte: 1, deleteBytes: 1, insert: "" },
      { byte: 4, deleteBytes: 0, insert: "]" },
      { byte: 0, deleteBytes: 0, insert: "[" },
      { byte: 0, deleteBytes: 1, insert: "" },
      { byte: 1, deleteBytes: 0, insert: "# c" },
    ],
  },
  {
    name: "root layout changes after initial newline, form feed and blank-line edits",
    source: " {}\n ",
    edits: [
      { byte: 0, deleteBytes: 0, insert: "\n" },
      { byte: 2, deleteBytes: 0, insert: "\f" },
      { byte: 7, deleteBytes: 0, insert: "\n" },
      { byte: 2, deleteBytes: 1, insert: "" },
      { byte: 0, deleteBytes: 1, insert: "" },
    ],
  },
  {
    name: "continued indentation is reclassified when a distant blank line becomes a value",
    source: "\n \\\n\f# c\n{}",
    edits: [
      { byte: 5, deleteBytes: 4, insert: "" },
      { byte: 5, deleteBytes: 0, insert: "\n" },
      { byte: 5, deleteBytes: 1, insert: "# c\n" },
      { byte: 2, deleteBytes: 2, insert: "" },
    ],
  },
  {
    name: "continued indentation follows a backslash losing and regaining its newline",
    source: Buffer.concat([
      Buffer.from("#c\n \\"),
      Buffer.from([0xff]),
      Buffer.from("\n {}"),
    ]),
    edits: [
      { byte: 8, deleteBytes: 2, insert: "#d" },
      { byte: 5, deleteBytes: 1, insert: "" },
      { byte: 5, deleteBytes: 0, insert: "#" },
      { byte: 5, deleteBytes: 1, insert: " " },
      { byte: 8, deleteBytes: 2, insert: "{}" },
    ],
  },
  {
    name: "root string end is reclassified when a following literal appears or disappears",
    source: "{} 'a'\n {}",
    edits: [
      { byte: 8, deleteBytes: 0, insert: "'b'" },
      { byte: 8, deleteBytes: 3, insert: "" },
      { byte: 6, deleteBytes: 0, insert: " #c" },
      { byte: 10, deleteBytes: 3, insert: "r'x'" },
      { byte: 11, deleteBytes: 3, insert: "" },
      { byte: 10, deleteBytes: 1, insert: "x" },
    ],
  },
  {
    name: "terminal continuation content appears and disappears at EOF",
    source: "{}\\\r\n",
    edits: [
      { byte: 5, deleteBytes: 0, insert: " " },
      { byte: 5, deleteBytes: 1, insert: "" },
      { byte: 5, deleteBytes: 0, insert: "\n " },
      { byte: 3, deleteBytes: 2, insert: "\n" },
    ],
  },
  {
    name: "filter prefix edits switch between regex, bytes and template contents",
    source: String.raw`{'sources/': [['exclude', r'\.cc$']]}`,
    edits: [
      { byte: 27, deleteBytes: 0, insert: "b" },
      { byte: 27, deleteBytes: 1, insert: "t" },
      { byte: 27, deleteBytes: 1, insert: "" },
    ],
  },
  {
    name: "editing a leading bytes prefix reclassifies adjacent literals and non-ASCII text",
    source: "{'': b'é' rb'x' t'y'}",
    edits: [
      { byte: 5, deleteBytes: 1, insert: "t" },
      { byte: 5, deleteBytes: 1, insert: "" },
      { byte: 5, deleteBytes: 0, insert: "B" },
    ],
  },
  {
    name: "prefix edits switch between ordinary, raw and uninterpreted bodies without leaking state",
    source: String.raw`{'': br'\x1' '\x1'}`,
    edits: [
      { byte: 5, deleteBytes: 1, insert: "" },
      { byte: 5, deleteBytes: 1, insert: "u" },
      { byte: 5, deleteBytes: 1, insert: "fr" },
      { byte: 5, deleteBytes: 2, insert: "rr" },
      { byte: 5, deleteBytes: 2, insert: "rF" },
      { byte: 5, deleteBytes: 2, insert: "" },
    ],
  },
  {
    name: "unknown prefix body retains protected quotes and newlines across edits",
    source: String.raw`{'': rr'a\'b'}`,
    edits: [
      { byte: 5, deleteBytes: 2, insert: "br" },
      { byte: 5, deleteBytes: 2, insert: "ur" },
      { byte: 10, deleteBytes: 1, insert: "\n" },
      { byte: 9, deleteBytes: 1, insert: "" },
      { byte: 9, deleteBytes: 0, insert: "\\" },
    ],
  },
  {
    name: "non-ASCII literal suffixes broken, restored and reclassified by their first character",
    source: "{'': [aé, 1é, é]}",
    edits: [
      { byte: 8, deleteBytes: 1, insert: "x" },
      { byte: 7, deleteBytes: 2, insert: "é" },
      { byte: 6, deleteBytes: 1, insert: "1" },
      { byte: 7, deleteBytes: 2, insert: "" },
      { byte: 7, deleteBytes: 0, insert: "é" },
    ],
  },
  {
    name: "inserting a list ancestor changes a stray close into a structural boundary",
    source: "{'a':{'b':1], 'c':2}}",
    edits: [
      { byte: 5, deleteBytes: 0, insert: "[" },
      { byte: 5, deleteBytes: 1, insert: "" },
      { byte: 11, deleteBytes: 1, insert: "" },
    ],
  },
  {
    name: "inserting a dictionary ancestor changes a stray close in nested lists",
    source: "[[1},2],3]",
    edits: [
      { byte: 0, deleteBytes: 0, insert: "{'a':" },
      { byte: 0, deleteBytes: 5, insert: "" },
      { byte: 3, deleteBytes: 1, insert: "" },
    ],
  },
  {
    name: "extra dictionary and list colons repaired without losing surrounding structure",
    source: "{'a'::[1:2], 'b':3}",
    edits: [
      { byte: 5, deleteBytes: 1, insert: "" },
      { byte: 7, deleteBytes: 1, insert: "," },
      { byte: 5, deleteBytes: 0, insert: ":" },
    ],
  },
  {
    name: "invalid byte after prefix lookahead removed in two edits",
    source: Buffer.concat([
      Buffer.from("{'a' abc"),
      Buffer.from([0xff]),
      Buffer.from(":1}"),
    ]),
    edits: [
      { byte: 5, deleteBytes: 3, insert: "" },
      { byte: 5, deleteBytes: 1, insert: "" },
    ],
  },
  {
    name: "a sign followed by an invalid byte switches between integer and unary operands before repair",
    source: Buffer.concat([
      Buffer.from("{'': -"),
      Buffer.from([0xff]),
      Buffer.from("12}"),
    ]),
    edits: [
      { byte: 7, deleteBytes: 2, insert: "True" },
      { byte: 7, deleteBytes: 4, insert: "(1)" },
      { byte: 7, deleteBytes: 3, insert: "foo" },
      { byte: 7, deleteBytes: 3, insert: "12" },
      { byte: 6, deleteBytes: 1, insert: "" },
      { byte: 5, deleteBytes: 1, insert: "+" },
    ],
  },
  {
    name: "damaged line continuation repaired before newline deletion and reinsertion",
    source: Buffer.concat([
      Buffer.from("{}\\"),
      Buffer.from([0xff]),
      Buffer.from("\n"),
    ]),
    edits: [
      { byte: 3, deleteBytes: 1, insert: "" },
      { byte: 3, deleteBytes: 1, insert: "" },
      { byte: 3, deleteBytes: 0, insert: "\n" },
    ],
  },
  {
    name: "list punctuation deletion, repair and EOF truncation",
    source: "{'k': [1, 2]}",
    edits: [
      { byte: 8, deleteBytes: 1, insert: "" },
      { byte: 8, deleteBytes: 0, insert: "," },
      { byte: 11, deleteBytes: 2, insert: "" },
      { byte: 11, deleteBytes: 0, insert: "]}" },
    ],
  },
  {
    name: "raw prefix insertion, escape repair and quote replacement",
    source: String.raw`{'k': '\x1'}`,
    edits: [
      { byte: 6, deleteBytes: 0, insert: "r" },
      { byte: 6, deleteBytes: 1, insert: "" },
      { byte: 10, deleteBytes: 0, insert: "2" },
      { byte: 6, deleteBytes: 1, insert: "'''" },
      { byte: 13, deleteBytes: 1, insert: "'''" },
    ],
  },
  {
    name: "a value inserted before, then between consecutive comments",
    source: "{'k':[\n# a\n# b\n# c\n# d\n]}",
    edits: [
      { byte: 6, deleteBytes: 0, insert: "1" },
      { byte: 16, deleteBytes: 0, insert: ", 2 " },
      { byte: 16, deleteBytes: 4, insert: "" },
      { byte: 15, deleteBytes: 1, insert: "" },
      { byte: 15, deleteBytes: 0, insert: "\n" },
      { byte: 6, deleteBytes: 1, insert: "" },
    ],
  },
  {
    name: "a root continuation between comments gains and loses invalid indentation",
    source: "\n# a\n  \\\n# b\n# c\n",
    edits: [
      { byte: 9, deleteBytes: 0, insert: "{} " },
      { byte: 9, deleteBytes: 3, insert: "" },
      { byte: 0, deleteBytes: 0, insert: "{}" },
    ],
  },
  {
    name: "comment boundaries, line continuation and multibyte replacement",
    source: "{'k': '日', # tail\n'b': 2}",
    edits: [
      { byte: 13, deleteBytes: 1, insert: "" },
      { byte: 13, deleteBytes: 0, insert: "#" },
      { byte: 7, deleteBytes: 3, insert: "🙂" },
      { byte: 14, deleteBytes: 0, insert: "\\\n" },
      { byte: 15, deleteBytes: 1, insert: "" },
      { byte: 15, deleteBytes: 0, insert: "\n" },
    ],
  },
  {
    name: "multibyte characters broken after invalid bytes, escapes, signs and line continuations",
    source: Buffer.concat([
      Buffer.from("{'a': '"),
      Buffer.from([0xff]),
      Buffer.from("日', 'b': '\\x1é', 'c': -é}\\é\n"),
    ]),
    edits: [
      { byte: 10, deleteBytes: 1, insert: "x" },
      { byte: 24, deleteBytes: 1, insert: "x" },
      { byte: 35, deleteBytes: 1, insert: "x" },
      { byte: 39, deleteBytes: 1, insert: "x" },
    ],
  },
  {
    name: "literals and bad source continued after comments and line continuations",
    source: Buffer.concat([
      Buffer.from(
        "{'k' #c\n: 1, 'v': 'a' \\\n, 'w': @ #c\n, 'u': 'b\n#c\n, 's': -",
      ),
      Buffer.from([0xff]),
      Buffer.from(" #c\n, 'z': 1}"),
    ]),
    edits: [
      { byte: 62, deleteBytes: 0, insert: "1" },
      { byte: 49, deleteBytes: 1, insert: "'c'" },
      { byte: 36, deleteBytes: 0, insert: "1" },
      { byte: 24, deleteBytes: 1, insert: "'y'" },
      { byte: 8, deleteBytes: 1, insert: "'x'" },
    ],
  },
  {
    name: "tokens after comments and adjacent continuations reopen the value before them",
    source: "{[1\\\n\\\n ]\\\n#c\n#d\n: 1}",
    edits: [
      { byte: 8, deleteBytes: 0, insert: ")" },
      { byte: 8, deleteBytes: 1, insert: "" },
      { byte: 14, deleteBytes: 0, insert: "+" },
      { byte: 14, deleteBytes: 1, insert: "" },
      { byte: 17, deleteBytes: 0, insert: "+" },
    ],
  },
  {
    name: "an operator after a spaced root continuation extends the value before it",
    source: "1 \\ 2",
    edits: [
      { byte: 4, deleteBytes: 0, insert: "+" },
      { byte: 4, deleteBytes: 1, insert: "" },
    ],
  },
  {
    name: "an operator gained or lost after root parentheses rereads them",
    source: "(1) + 5",
    edits: [
      { byte: 4, deleteBytes: 0, insert: "'q'" },
      { byte: 4, deleteBytes: 3, insert: "" },
      { byte: 4, deleteBytes: 1, insert: "" },
      { byte: 3, deleteBytes: 0, insert: " \\\n+" },
      { byte: 0, deleteBytes: 0, insert: "(" },
      { byte: 8, deleteBytes: 0, insert: "#c\n" },
      { byte: 13, deleteBytes: 0, insert: ")" },
    ],
  },
];

for (const history of histories) {
  test(`${history.name} matches fresh CST after every edit`, () => {
    let source = Buffer.from(history.source);
    const edits = [];
    for (const { byte, deleteBytes, insert } of history.edits) {
      assert.ok(
        byte >= 0 && deleteBytes >= 0 && byte + deleteBytes <= source.length,
      );
      source = Buffer.concat([
        source.subarray(0, byte),
        Buffer.from(insert),
        source.subarray(byte + deleteBytes),
      ]);
      edits.push(`${byte} ${deleteBytes} ${insert}`);
      const incremental = parse(history.source, edits);
      const fresh = parse(source);
      const message = `${history.name}: edit ${edits.length}`;
      assert.equal(incremental.hasError, false, message);
      assert.equal(fresh.hasError, false, message);
      assert.deepEqual(incremental, fresh, message);
    }
  });
}

test("adding and removing a low surrogate changes the preceding word or integer boundary", () => {
  const parser = createParser();
  const options = { bufferSize: 2 };
  for (const [prefix, paired] of [
    ["True", "invalid_value"],
    ["1", "invalid_integer"],
  ]) {
    const start = `{'k':${prefix}\ud83d`;
    const index = start.length;
    const at = (column) => ({ row: 0, column });
    let tree = parser.parse(`${start}}`, null, options);
    for (const low of ["\ude00", ""]) {
      const source = `${start}${low}}`;
      const oldEndIndex = index + (low ? 0 : 1);
      const newEndIndex = index + low.length;
      tree.edit({
        startIndex: index,
        oldEndIndex,
        newEndIndex,
        startPosition: at(index),
        oldEndPosition: at(oldEndIndex),
        newEndPosition: at(newEndIndex),
      });
      tree = parser.parse(source, tree, options);
      const root = tree.rootNode;
      assert.equal(root.toString(), parser.parse(source).rootNode.toString());
      assert.deepEqual(
        root
          .descendantsOfType("syntax_issue")
          .map((node) => [
            node.firstNamedChild?.firstNamedChild?.type,
            node.startIndex,
            node.endIndex,
          ]),
        low
          ? [[paired, 5, newEndIndex]]
          : [["invalid_encoding", index - 1, index]],
      );
    }
  }
});

test("fixed insertion and removal histories across every token boundary match fresh CST", () => {
  const source = "{'k': [r'a', -2, {'b': '''c'''}]}";
  const insertion = "#\n";
  const sources = Array.from(
    { length: source.length + 1 },
    (_, index) => source.slice(0, index) + insertion + source.slice(index),
  );
  const fresh = parseMany(sources);
  const original = parse(source);
  for (let index = 0; index < sources.length; index++) {
    const edit = `${index} 0 ${insertion}`;
    assert.deepEqual(
      parse(source, [edit]),
      fresh[index],
      `insertion at ${index}`,
    );
    assert.deepEqual(
      parse(source, [edit, `${index} ${insertion.length} `]),
      original,
      `repair at ${index}`,
    );
  }
});

test("an edit directly before comments, continuations or the root value reuses most of them", () => {
  const parser = createParser();
  const count = 1000;
  const at = (text) => {
    const lines = text.split("\n");
    return { row: lines.length - 1, column: lines[lines.length - 1].length };
  };
  for (const { head, remove = "", insert = "", rest } of [
    { head: "{'a': 1", insert: ",", rest: `${" \\\n".repeat(count)}}` },
    { head: "{'a': 1", insert: ",", rest: `${" #c\n".repeat(count)}}` },
    { head: "[1", insert: "x", rest: `${"#c\n".repeat(count)}, 2]` },
    { head: "", insert: " ", rest: `{${"'a': 1, ".repeat(count)}}` },
    { head: "#c\n", insert: "\n", rest: `{${"'a': 1, ".repeat(count)}}` },
    { head: "#c\n", insert: "#c\n", rest: `[${"1, ".repeat(count)}]` },
    { head: "\n", insert: "\n", rest: `({${"'a': 1, ".repeat(count)}})` },
    { head: "\n", insert: " ", rest: `{${"'a': 1, ".repeat(count)}}` },
    { head: "", insert: "\\\n", rest: `{${"'a': 1, ".repeat(count)}}` },
    { head: "#c\n", insert: "\\\n", rest: `[${"1, ".repeat(count)}]` },
    { head: "", remove: "#c\n", rest: `{${"'a': 1, ".repeat(count)}}` },
    { head: "", remove: "\n", rest: `'x'${" 'a'".repeat(count)}` },
  ]) {
    const old = parser.parse(head + remove + rest);
    old.edit({
      startIndex: head.length,
      oldEndIndex: head.length + remove.length,
      newEndIndex: head.length + insert.length,
      startPosition: at(head),
      oldEndPosition: at(head + remove),
      newEndPosition: at(head + insert),
    });
    const [fresh, edited] = [null, old].map((tree) => {
      let callbacks = 0;
      const { rootNode } = parser.parse(head + insert + rest, tree, {
        progressCallback: () => {
          callbacks++;
          return false;
        },
      });
      return { tree: snapshot(rootNode), callbacks };
    });
    const message = JSON.stringify([head, remove, insert, rest.slice(0, 10)]);
    assert.deepEqual(edited.tree, fresh.tree, message);
    assert.ok(
      2 * edited.callbacks < fresh.callbacks,
      `${message}: ${edited.callbacks} of ${fresh.callbacks} callbacks`,
    );
  }
});

function assertResumes(parser, source, context) {
  let callbacks = 0;
  const whole = parser.parse(source, null, {
    progressCallback: () => {
      callbacks++;
      return false;
    },
  });
  const expected = snapshot(whole.rootNode);
  for (let stop = 1; stop <= callbacks; stop++) {
    let calls = 0;
    const options = { progressCallback: () => ++calls === stop };
    const message = `${context}, stop ${stop}`;
    assert.equal(parser.parse(source, null, options), null, message);
    assert.equal(calls, stop, message);
    assert.deepEqual(
      snapshot(parser.parse(source).rootNode),
      expected,
      message,
    );
  }
  return callbacks;
}

test("a parse stopped at any step resumes with the tree of an uninterrupted parse", () => {
  const parser = createParser();
  for (const source of [
    "{'sources/': [['include', '[0-]']]}",
    "{'k':'<|tag(a(b<!@cmd(>m(x)))c)'}",
    "+\0Tr",
    "(+\0Tr",
    "[+\0Tr",
  ]) {
    let stops = 0;
    // A comment's step count is coprime to the 100-step callback interval.
    for (let comments = 0; comments < 100; comments++)
      stops += assertResumes(
        parser,
        "#c\n".repeat(comments) + source,
        `${JSON.stringify(source)} after ${comments} comments`,
      );
    assert.ok(stops > 0, JSON.stringify(source));
  }
});

test("resuming at each progress callback preserves fields and ranges in repeated parts", () => {
  const parser = createParser();
  const minRepetitions = 20;
  const maxRepetitions = 50;
  for (const [head, part, tail] of [
    ["{'a': 1", "_1", "}"],
    ["{'a': [1", ", 1", "]}"],
    ["{'a': [1,\n", "# c\n", "2]}"],
    ["{'a': 1", ", 'a': 1", "}"],
    ["{'a': f'{1", "\x001", "}'}"],
    ["{'sources/': [['include', r'[a", "\\q-a", "]']]}"],
  ]) {
    let stops = 0;
    for (let count = minRepetitions; count <= maxRepetitions; count++)
      stops += assertResumes(
        parser,
        head + part.repeat(count) + tail,
        `${JSON.stringify(part)} x ${count}`,
      );
    assert.ok(stops > 0, JSON.stringify(part));
  }
});
