import assert from "node:assert/strict";

export function snapshot(node) {
  return [
    node.type,
    node.isNamed,
    node.isMissing,
    node.startIndex,
    node.endIndex,
    node.startPosition,
    node.endPosition,
    node.children.map((child, index) => [
      node.fieldNameForChild(index),
      snapshot(child),
    ]),
  ];
}

export function* walk(node) {
  yield node;
  for (const child of node.children) yield* walk(child);
}

export function issues(tree) {
  return [...walk(tree)]
    .filter((node) => node.type === "syntax_issue")
    .map((node) => ({
      outcome: node.children[0].type,
      reason: node.children[0].children[0].type,
      start: node.start,
      end: node.end,
    }));
}

function* cstRows(output) {
  for (const line of output.split("\n")) {
    const match = /^([0-9]+:[0-9]+) +- +([0-9]+:[0-9]+)( +)([^\n]*)$/.exec(
      line,
    );
    if (!match) continue;
    const [, start, end, padding, label] = match;
    const recovery = label.startsWith("•");
    const content = recovery ? label.slice(1) : label;
    if (content.startsWith("`")) continue;
    const width = line.indexOf("-") - 1;
    const depth =
      padding.length - Math.max(0, width - end.length) + Number(recovery);
    yield { start, end, depth, content, line, recovery };
  }
}

export function readTrees(output) {
  const roots = [];
  const stack = [];
  for (const { start, end, depth, content, line, recovery } of cstRows(
    output,
  )) {
    const match =
      /^(?:([a-z_0-9]+): )?([a-z_A-Z0-9]+|"(?:[^"\\]|\\.)*")(?: |$)/.exec(
        content,
      );
    assert.ok(match, line);
    const [, field, kind] = match;
    const named = !kind.startsWith('"');
    const node = {
      type: named ? kind : JSON.parse(kind),
      named,
      field: field ?? null,
      start: start.split(":").map(Number),
      end: end.split(":").map(Number),
      hasError: recovery,
      children: [],
    };
    if (node.type === "source_file" && node.field === null) stack.length = 0;
    while (stack.length && stack.at(-1).depth >= depth) stack.pop();
    const parent = stack.at(-1)?.node;
    (parent ? parent.children : roots).push(node);
    stack.push({ node, depth });
  }
  return roots;
}
