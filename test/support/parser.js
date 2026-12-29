import assert from "node:assert/strict";
import { mkdtempDisposableSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { after } from "node:test";
import Parser from "tree-sitter";
import language from "../../bindings/node/index.js";
import { buildParser, createTreeSitter } from "../../scripts/tree-sitter.js";
import { readTrees } from "./cst.js";

export function createParser() {
  const parser = new Parser();
  parser.setLanguage(language);
  return parser;
}

let runner;
let library;
after(() => runner?.close());

const commandTimeoutMs = 10_000;
const cstOutputLimitBytes = 32 * 1024 * 1024;

function runParserCommand(args) {
  const result = runner.run(args, {
    timeout: commandTimeoutMs,
    maxBuffer: cstOutputLimitBytes,
  });
  assert.ifError(result.error);
  assert.equal(result.signal, null);
  assert.ok(
    result.status === 0 || result.status === 1,
    (result.stdout ?? "") + result.stderr,
  );
  return result;
}

function parseFiles(sources, edits) {
  runner ??= createTreeSitter();
  library ??= buildParser(runner);
  using directory = mkdtempDisposableSync(join(runner.directory, "input-"));
  const paths = sources.map((source, index) => {
    const path = join(directory.path, `${index}.gyp`);
    writeFileSync(path, source);
    return path;
  });
  const result = runParserCommand([
    "parse",
    "--cst",
    "--encoding",
    "utf8",
    "--lib-path",
    library,
    "--lang-name",
    "gyp",
    ...paths,
    ...(edits.length ? ["--edits", ...edits] : []),
  ]);
  const trees = readTrees(result.stdout);
  assert.equal(trees.length, sources.length);
  return trees;
}

export function parse(source, edits = []) {
  const [tree] = parseFiles([source], edits);
  assert.equal(tree.type, "source_file");
  return tree;
}

export function parseMany(sources) {
  return parseFiles(sources, []);
}
