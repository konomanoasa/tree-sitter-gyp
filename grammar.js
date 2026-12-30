const groups = {
  capturing_group: "",
  non_capturing_group: "?:",
  atomic_group: "?>",
  positive_lookahead_assertion: "?=",
  negative_lookahead_assertion: "?!",
  positive_lookbehind_assertion: "?<=",
  negative_lookbehind_assertion: "?<!",
};

const punctuation = {
  "?": "question",
  ":": "colon",
  "<": "less",
  ">": "greater",
  "=": "equal",
  "!": "bang",
  "?P": "question_p",
  "<=": "lookbehind",
  "<!": "negative_lookbehind",
  "#": "hash",
  "(": "paren",
  ")": "close",
  "|": "bar",
  "\\": "backslash",
  "{": "brace_open",
  "}": "brace_close",
  "-": "minus",
  ",": "comma",
  "*": "star",
  "+": "plus",
};

const specialGroups = [
  "named",
  "reference",
  "conditional",
  "extension",
  "comment",
  "flags_on",
  "flags_off",
  "flags_keep",
  "global_on",
  "global_keep",
];

const simpleEscapes = [
  "character_class_escape",
  "literal_escape",
  "control_escape",
];
const escapes = [
  "hex_escape",
  "unicode_escape",
  "named_unicode_escape",
  "octal_escape",
];

const invalid = (reason) => [reason, "invalid_syntax", reason];
const unfinished = (name) => [
  `eof_${name}`,
  "incomplete_syntax",
  `missing_${name}`,
];
const absence = (name) => [invalid(`missing_${name}`), unfinished(name)];
const violation = (name) => [
  invalid(`invalid_${name}`),
  [`incomplete_${name}`, "incomplete_syntax", `invalid_${name}`],
];
const lexicalIssues = [
  ...[
    "unexpected_token",
    "invalid_character",
    "invalid_encoding",
    "non_ascii_in_bytes",
    "missing_key",
    "unexpected_regex_close",
    "extra_regex_branch",
  ].map(invalid),
  ["incomplete_regex_close", "incomplete_syntax", "unexpected_regex_close"],
  ["invalid_prefix", "invalid_syntax", "invalid_string_prefix"],
  ...[
    "indentation",
    "value",
    "integer",
    "escape",
    "regex_escape",
    "regex_group",
    "regex_range",
    "regex_quantifier",
  ].flatMap(violation),
  ...["dictionary", "string_open", "line_continuation_content"].map(unfinished),
  ...[
    "colon",
    "value",
    "digits",
    "dictionary_close",
    "list_close",
    "parenthesis_close",
    "string_close",
    "comma",
    "line_continuation_newline",
    "regex_class_close",
    "regex_group_close",
  ].flatMap(absence),
];

const patternTokens = ($) => [
  ...[
    "literal_character",
    "wildcard",
    "start_anchor",
    "end_anchor",
    ...simpleEscapes,
    "octal_digits",
    "unicode_character_name",
    "anchor_escape",
    "word_boundary_escape",
    "backspace_escape",
    "class_character",
    "group_name",
    "group_id",
    "flag_set",
    "verbose_whitespace",
    "decimal_digits",
    "escape_sequence",
  ].map((name) => $[name]),
  ...[...Object.keys(groups), ...specialGroups].map(
    (name) => $[`_rx_open_${name}`],
  ),
  ...Object.values(punctuation).map((name) => $[`_rx_${name}`]),
  ...[
    "whole_escape",
    ...escapes,
    "numeric_backreference",
    "x",
    "u",
    "upper_u",
    "named",
    "hex_digits",
    "short_digits",
    "long_digits",
    "reference_digits",
    "class_open",
    "class_close",
    "negation",
    "range",
    "angle_name",
    "comment_text",
    "exact",
    "interval",
  ].map((name) => $[`_rx_${name}`]),
];

const punct = ($, c) => alias($[`_rx_${punctuation[c]}`], c);
const open = ($, name) => field("opening", alias($[`_rx_open_${name}`], "("));
const issue = ($, ...names) =>
  field(
    "issue",
    choice(
      ...names.map((name) => alias($[`_outcome_${name}`], $.syntax_issue)),
    ),
  );
const absent = ($, name) => issue($, `missing_${name}`, `eof_${name}`);
const violated = ($, name) => issue($, `invalid_${name}`, `incomplete_${name}`);
const badCharacter = ($) => issue($, "invalid_character", "invalid_encoding");
const groupClose = ($) => field("closing", punct($, ")"));
const groupEnd = ($) => choice(groupClose($), absent($, "regex_group_close"));
const mode = (name, verbose) => `${name}_${verbose ? "verbose" : "normal"}`;
const named = ($, name, verbose) => alias($[mode(name, verbose)], $[name]);
const header = ($, name, spec) => [
  open($, name),
  ...(spec.match(/\?P|<[=!]|./g) ?? []).map((c) => punct($, c)),
];
const globalFlags = ($, name) =>
  seq(...header($, name, "?"), field("enable", $.flag_set), groupClose($));

const layout = ($, verbose) =>
  verbose
    ? choice($.comment_group, $.verbose_whitespace, $.verbose_comment)
    : $.comment_group;
const prologue = ($, verbose) =>
  choice(layout($, verbose), alias($.global_keep, $.global_flags));
const wholeEscape = ($, ...choices) =>
  seq($._rx_whole_escape, choice(...choices));
const invalidOperand = ($) =>
  choice(
    wholeEscape($, issue($, "invalid_regex_escape")),
    issue($, "unexpected_regex_close"),
  );
const alternatives = ($, first, verbose) =>
  choice(
    first,
    seq(
      optional(first),
      repeat1(seq(punct($, "|"), optional(named($, "concatenation", verbose)))),
    ),
  );
const rootBody = ($, verbose) =>
  field("body", alias($[mode("root_alternation", verbose)], $.alternation));

function patternMode(verbose) {
  const local = (name) => mode(name, verbose);
  return {
    [local("_layout")]: ($) => repeat1(layout($, verbose)),
    [local("root_alternation")]: ($) =>
      alternatives(
        $,
        alias($[local("root_concatenation")], $.concatenation),
        verbose,
      ),
    [local("root_concatenation")]: ($) => repeat1($[local("_term")]),
    [local("alternation")]: ($) =>
      alternatives($, named($, "concatenation", verbose), verbose),
    [local("concatenation")]: ($) =>
      choice(
        $[local("_layout")],
        seq(optional($[local("_layout")]), repeat1($[local("_term")])),
      ),
    [local("_term")]: ($) =>
      seq(
        choice(
          $[local("_atom")],
          named($, "repetition", verbose),
          $.start_anchor,
          $.end_anchor,
          wholeEscape(
            $,
            $.anchor_escape,
            $.word_boundary_escape,
            issue($, "incomplete_regex_escape"),
          ),
          invalidOperand($),
          issue($, "incomplete_regex_close"),
          violated($, "regex_quantifier"),
        ),
        optional($[local("_layout")]),
      ),
    [local("repetition")]: ($) =>
      seq(
        choice(field("operand", $[local("_atom")]), invalidOperand($)),
        optional($[local("_layout")]),
        field("quantifier", $.quantifier),
      ),
    [local("_atom")]: ($) =>
      choice(
        $.literal_character,
        $.wildcard,
        wholeEscape($, ...simpleEscapes.map((name) => $[name])),
        ...escapes.map((name) => $[name]),
        $.numeric_backreference,
        $.character_class,
        ...Object.keys(groups).map((name) => named($, name, verbose)),
        named($, "named_capturing_group", verbose),
        $.named_backreference,
        named($, "conditional_group", verbose),
        named($, "extension_group", verbose),
        named($, "scoped_flags_group", verbose),
      ),
    [local("_group_tail")]: ($) =>
      seq(
        optional(field("body", named($, "alternation", verbose))),
        groupEnd($),
      ),
    ...Object.fromEntries(
      Object.entries(groups).map(([name, spec]) => [
        local(name),
        ($) => seq(...header($, name, spec), $[local("_group_tail")]),
      ]),
    ),
    [local("extension_group")]: ($) =>
      seq(
        open($, "extension"),
        violated($, "regex_group"),
        $[local("_group_tail")],
      ),
    [local("named_capturing_group")]: ($) =>
      seq(
        ...header($, "named", "?P<"),
        field("name", alias($._rx_angle_name, $.group_name)),
        punct($, ">"),
        $[local("_group_tail")],
      ),
    [local("conditional_group")]: ($) =>
      seq($[local("_conditional_group_body")], groupEnd($)),
    [local("_conditional_group_body")]: ($) =>
      seq(
        ...header($, "conditional", "?("),
        field("condition", choice($.group_name, $.group_id)),
        punct($, ")"),
        optional(field("yes_pattern", named($, "concatenation", verbose))),
        optional(
          seq(
            punct($, "|"),
            optional(field("no_pattern", named($, "concatenation", verbose))),
            repeat(
              seq(
                issue($, "extra_regex_branch"),
                optional(named($, "concatenation", verbose)),
              ),
            ),
          ),
        ),
      ),
    [local("scoped_flags_group")]: ($) =>
      choice(
        ...[
          ["flags_on", true],
          ["flags_off", false],
          ["flags_keep", verbose],
        ].map(([name, inner]) =>
          seq(
            ...header($, name, "?"),
            $._scoped_flags,
            $[mode("_group_tail", inner)],
          ),
        ),
      ),
  };
}

const labeled = (name, rule) => (name ? field(name, rule) : rule);
const member = ($, name) =>
  choice(
    labeled(name, choice($.class_character, ...escapes.map((id) => $[id]))),
    wholeEscape(
      $,
      labeled(
        name,
        choice($.backspace_escape, ...simpleEscapes.map((id) => $[id])),
      ),
    ),
  );

const openings = { dictionary: "{", list: "[", parenthesis: "(" };
const closings = { dictionary: "}", list: "]", parenthesis: ")" };
const containers = Object.keys(closings);
const strays = {
  ...Object.fromEntries(
    containers.map((kind) => [`stray_${kind}_close`, closings[kind]]),
  ),
  stray_comma: ",",
  stray_colon: ":",
};
const contexts = ["root"];
for (const kind of containers) {
  contexts.push(
    ...contexts.map((context) =>
      context === "root" ? kind : `${context}_${kind}`,
    ),
  );
}
const nestedContext = (context, kind) =>
  containers
    .filter((open) => open === kind || context.includes(open))
    .join("_");
const contextsFor = (kind) =>
  contexts.filter((context) => context.includes(kind));
const rootContexts = ["root", "parenthesis"];

const literal = ($, kind) =>
  field("literal", alias($[`${kind}_literal`], $.string_literal));
const pendingLiteral = ($, prefix) =>
  seq(
    field("prefix", alias(prefix, $.string_prefix)),
    issue($, "eof_string_open"),
  );
const mixedLiteral = (kind, outcome = "invalid_syntax") => ({
  outcome,
  reason: "mixed_string_literal",
  body: ($) => literal($, kind),
});

const structuralIssues = {
  mixed_key: mixedLiteral("key"),
  mixed_value: mixedLiteral("value"),
  mixed_bytes: mixedLiteral("bytes"),
  mixed_template: mixedLiteral("template"),
  mixed_pending_true: mixedLiteral("pending_true", "incomplete_syntax"),
  mixed_pending_false: mixedLiteral("pending_false", "incomplete_syntax"),
  ...Object.fromEntries(
    violation("format_field").map(([id, outcome, reason]) => [
      id,
      {
        outcome,
        reason,
        body: ($) => seq($[`_${id}`], optional($._field_text)),
      },
    ]),
  ),
  invalid_split_field: {
    reason: "invalid_format_field",
    body: ($) => alias($.invalid_field_parts, $.format_field),
  },
  incomplete_split_field: {
    outcome: "incomplete_syntax",
    reason: "invalid_format_field",
    body: ($) => alias($.incomplete_field_parts, $.format_field),
  },
  invalid_unicode_escape: {
    reason: "invalid_unicode_escape",
    body: ($) => alias($.invalid_split_escape, $.escape_sequence),
  },
  ...Object.fromEntries(
    rootContexts.map((context) => [
      `non_dictionary_root_${context}`,
      {
        reason: "non_dictionary_root",
        body: ($) =>
          choice(
            container($, "list", context),
            $.string,
            $.integer,
            $.boolean,
            unary($, context),
            addition($, context),
          ),
      },
    ]),
  ),
  extra_root_value: { reason: "extra_root_value", body: ($) => $._value_root },
  pending_root_operand: {
    outcome: "incomplete_syntax",
    reason: "extra_root_value",
    body: ($) => alias($.pending_operand_string, $.string),
  },
  empty_root_group: {
    reason: "missing_dictionary",
    body: ($) => $._missing_value,
  },
  ...Object.fromEntries(
    Object.entries(strays).map(([name, token]) => [
      name,
      { reason: "unexpected_token", body: ($) => alias($[`_${name}`], token) },
    ]),
  ),
  unexpected_comma: { reason: "unexpected_comma", body: () => "," },
  root_delimiter: {
    reason: "unexpected_token",
    body: () => choice("}", "]", ")", ":", ","),
  },
  unexpected_colon: {
    reason: "unexpected_token",
    body: ($) => alias($._colon, ":"),
  },
  ...Object.fromEntries(
    contextsFor("dictionary").map((context) => [
      `non_string_key_${context}`,
      {
        reason: "non_string_key",
        body: ($) => $[`_other_key_${context}`],
      },
    ]),
  ),
};

function issueRulesFor(id, outcome, reason, source) {
  return [
    [`_outcome_${id}`, ($) => alias($[`_reason_${id}`], $[outcome])],
    [`_reason_${id}`, ($) => alias(source($), $[reason])],
  ];
}

const issueRules = Object.fromEntries([
  ...lexicalIssues.flatMap(([id, outcome, reason]) =>
    issueRulesFor(id, outcome, reason, ($) => $[`_${id}`]),
  ),
  ...Object.entries(structuralIssues).flatMap(
    ([id, { outcome = "invalid_syntax", reason, body }]) => [
      ...issueRulesFor(id, outcome, reason, ($) => $[`body_${id}`]),
      [`body_${id}`, body],
    ],
  ),
]);

const invalidValue = ($) => violated($, "value");
const value = ($, name, context) =>
  choice(field(name, $[`_value_${context}`]), invalidValue($));
const joined = ($, context, body) =>
  context === "root" ? seq(body, $._join_end) : body;
const container = ($, kind, context, name) =>
  joined(
    $,
    context,
    labeled(name, alias($[`${kind}_${nestedContext(context, kind)}`], $[kind])),
  );
const addition = ($, context) =>
  alias($[`addition_${context}`], $.binary_expression);
const group = ($, context, name) => {
  const body = joined(
    $,
    context,
    labeled(
      name,
      alias(
        $[`group_${nestedContext(context, "parenthesis")}`],
        $.parenthesized_expression,
      ),
    ),
  );
  return rootContexts.includes(context)
    ? seq(body, $._operand_group_end)
    : body;
};
const hexadecimalEscape = ($, introducer, marker, digits) =>
  seq(
    alias(introducer, marker),
    field("digits", alias(token.immediate(digits), $.hexadecimal_digits)),
  );
const unary = ($, context) => alias($[`unary_${context}`], $.unary_expression);
const signs = () => repeat1(field("sign", choice("+", "-")));
const unaryRule = ($, ...groups) =>
  seq(
    $._signs,
    choice(field("operand", $.boolean), ...groups, invalidValue($)),
  );
const additionTail = ($, right) => {
  const operand = choice(field("right", right), invalidValue($));
  return seq(
    field("operator", alias($._add, "+")),
    choice(
      operand,
      prec.right(seq($._bad_run, optional(operand))),
      absent($, "value"),
    ),
  );
};
const opening = ($, kind, context) => {
  const nested =
    kind === "list" ? alias($._list_open, openings.list) : openings[kind];
  const root = alias($[`_root_${kind}_open`], openings[kind]);
  return field("opening", context === kind ? choice(nested, root) : nested);
};
const closing = ($, kind, context) =>
  choice(
    field("closing", closings[kind]),
    issue($, `eof_${kind}_close`),
    ...(context !== kind || kind === "parenthesis"
      ? [issue($, `missing_${kind}_close`)]
      : []),
  );
const stray = ($, context) =>
  [
    ...containers
      .filter((kind) => !context.includes(kind))
      .map((kind) => `stray_${kind}_close`),
    ...(context === "parenthesis" ? ["stray_comma", "stray_colon"] : []),
  ].map((name) => issue($, name));
const sequence = (opening, leading, segment, closing) =>
  seq(opening, repeat(choice(leading, segment)), closing);
const segment = ($, item, trailing, separator) =>
  seq(
    item,
    repeat(trailing),
    choice(separator, absent($, "comma"), $._items_end),
  );
const groupJunk = ($, context) => choice($._bad_source, ...stray($, context));
const groupRest = ($, context, content) =>
  seq(
    content,
    choice(
      field("closing", closings.parenthesis),
      $[`_group_recovery_${context}`],
    ),
  );
const groupRule = ($, context, rest, restAfterBad = rest) => {
  const leading = stray($, context);
  return seq(
    opening($, "parenthesis", context),
    ...(leading.length ? [repeat(choice(...leading))] : []),
    choice(
      rest,
      seq($._bad_source, repeat(groupJunk($, context)), restAfterBad),
    ),
  );
};
const valueGroupRule = ($, context, rest) =>
  groupRule(
    $,
    context,
    choice($[rest], $[`_group_empty_${context}`]),
    choice($[rest], $[`_group_bad_${context}`]),
  );
const containerRules = {};
for (const context of contexts) {
  const atom = `_atom_${context}`;
  const expression = `_value_${context}`;
  containerRules[atom] = ($) =>
    choice(
      container($, "dictionary", context),
      container($, "list", context),
      $.string,
      $.integer,
      $.boolean,
      unary($, context),
      group($, context),
    );
  containerRules[expression] = ($) => choice($[atom], addition($, context));
  containerRules[`addition_${context}`] = ($) =>
    seq(value($, "left", context), $[`_addition_tail_${context}`]);
  containerRules[`_addition_tail_${context}`] = ($) => additionTail($, $[atom]);
  containerRules[`unary_${context}`] = ($) =>
    unaryRule($, group($, context, "operand"));
  if (context.includes("parenthesis")) {
    containerRules[`_group_rest_${context}`] = ($) =>
      groupRest($, context, value($, "value", context));
    containerRules[`_group_empty_${context}`] = ($) =>
      groupRest($, context, absent($, "value"));
    containerRules[`_group_bad_${context}`] = ($) =>
      seq(optional($._missing_value), closing($, "parenthesis", context));
    containerRules[`group_${context}`] = ($) =>
      valueGroupRule($, context, `_group_rest_${context}`);
    containerRules[`_group_recovery_${context}`] = ($) =>
      choice(
        absent($, "parenthesis_close"),
        seq(repeat1(groupJunk($, context)), closing($, "parenthesis", context)),
      );
  }
}
for (const context of contextsFor("dictionary")) {
  const grouped = ($, type) =>
    alias(
      $[`${type}_key_group_${nestedContext(context, "parenthesis")}`],
      $.parenthesized_expression,
    );
  containerRules[`_key_addition_tail_${context}`] = ($) =>
    additionTail(
      $,
      choice($[`_string_key_atom_${context}`], $[`_other_key_atom_${context}`]),
    );
  for (const type of ["string", "other"]) {
    const key = `_${type}_key_${context}`;
    const atom = `_${type}_key_atom_${context}`;
    const typed = ($, name) =>
      type === "string"
        ? choice(field(name, $[key]), invalidValue($))
        : field(name, $[key]);
    containerRules[atom] = ($) =>
      choice(
        grouped($, type),
        ...(type === "string"
          ? [alias($.key_string, $.string)]
          : [
              container($, "dictionary", context),
              container($, "list", context),
              $.integer,
              $.boolean,
              alias($[`key_unary_${context}`], $.unary_expression),
            ]),
      );
    containerRules[key] = ($) =>
      choice(
        $[atom],
        alias($[`${type}_key_addition_${context}`], $.binary_expression),
      );
    containerRules[`${type}_key_addition_${context}`] = ($) =>
      seq(typed($, "left"), $[`_key_addition_tail_${context}`]);
    if (context.includes("parenthesis")) {
      const rest = `_${type}_key_group_rest_${context}`;
      containerRules[rest] = ($) => groupRest($, context, typed($, "value"));
      containerRules[`${type}_key_group_${context}`] = ($) =>
        type === "string"
          ? valueGroupRule($, context, rest)
          : groupRule($, context, $[rest]);
    }
  }
  containerRules[`key_unary_${context}`] = ($) =>
    unaryRule(
      $,
      field("operand", grouped($, "string")),
      field("operand", grouped($, "other")),
    );
  containerRules[`dictionary_${context}`] = ($) =>
    sequence(
      opening($, "dictionary", context),
      choice(
        issue($, "unexpected_comma"),
        prec.right($._bad_run),
        ...stray($, context),
      ),
      $[`_dictionary_segment_${context}`],
      closing($, "dictionary", context),
    );
  containerRules[`_dictionary_segment_${context}`] = ($) =>
    segment(
      $,
      field("entry", alias($[`entry_${context}`], $.entry)),
      choice(seq($._dictionary_bad_run, $._bad_run), ...stray($, context)),
      ",",
    );
  containerRules[`entry_${context}`] = ($) => {
    const separator = field("separator", alias($._colon, ":"));
    const entryValue = $[`_entry_value_${context}`];
    const sources = (key, value) =>
      seq(field("key", alias(key, $.string)), separator, field("value", value));
    return choice(
      seq(
        choice(
          field("key", $[`_string_key_${context}`]),
          invalidValue($),
          issue($, `non_string_key_${context}`, "missing_key"),
        ),
        choice(
          seq(optional(seq($._key_bad_run, $._bad_run)), separator),
          absent($, "colon"),
        ),
        entryValue,
      ),
      seq($._bad_run, separator, entryValue),
      seq(
        sources(
          $.filters_key,
          alias($[`filters_${nestedContext(context, "list")}`], $.list),
        ),
        $._filters_end,
      ),
      sources(
        $.addition_key,
        alias($[`list_addition_${context}`], $.binary_expression),
      ),
    );
  };
  containerRules[`list_addition_${context}`] = ($) =>
    seq(
      field(
        "left",
        choice(
          alias($[`list_operand_${nestedContext(context, "list")}`], $.list),
          alias($[`list_addition_${context}`], $.binary_expression),
        ),
      ),
      $[`_addition_tail_${context}`],
    );
  containerRules[`_entry_value_${context}`] = ($) =>
    seq(
      repeat(issue($, "unexpected_colon")),
      choice(
        value($, "value", context),
        seq(
          $._bad_source,
          repeat(choice($._bad_source, issue($, "unexpected_colon"))),
          optional(value($, "value", context)),
        ),
        absent($, "value"),
      ),
    );
}
for (const context of contextsFor("list")) {
  const list = ($, kind, end) =>
    sequence(
      opening($, "list", context),
      choice(
        issue($, "unexpected_comma", "unexpected_colon"),
        $._bad_source,
        ...stray($, context),
      ),
      $[`_${kind}_segment_${context}`],
      end,
    );
  for (const kind of context.includes("dictionary")
    ? ["list", "filters"]
    : ["list"]) {
    containerRules[`${kind}_${context}`] = ($) =>
      list($, kind, closing($, "list", context));
    containerRules[`_${kind}_segment_${context}`] = ($) =>
      segment(
        $,
        kind === "list"
          ? value($, "element", context)
          : choice(
              value($, "element", context),
              field("element", alias($[`filter_pair_${context}`], $.list)),
            ),
        choice($._bad_source, ...stray($, context)),
        choice(",", issue($, "unexpected_colon")),
      );
  }
  if (context.includes("dictionary")) {
    containerRules[`list_operand_${context}`] = ($) =>
      list($, "list", field("closing", "]"));
    containerRules[`filter_pair_${context}`] = ($) =>
      seq(
        field("opening", alias($._filter_open, "[")),
        field("element", $.string),
        ",",
        field("element", alias($.pattern_string, $.string)),
        optional(","),
        closing($, "list", context),
      );
  }
}

const digitPatterns = {
  decimal: /[0-9]+/,
  binary: /[01]+/,
  octal: /[0-7]+/,
  hex: /[0-9a-fA-F]+/,
};
const digits = ($, base) =>
  field("digits", alias(digitPatterns[base], $[`${base}_digits`]));
const digitGroups = ($, base) =>
  seq(digits($, base), repeat($[`_${base}_group`]));

function basedInteger($, letter, base) {
  return seq(
    field("prefix", choice(`0${letter}`, `0${letter.toUpperCase()}`)),
    optional("_"),
    digitGroups($, base),
  );
}

const continuationNewline = ($) =>
  choice(
    $._line_continuation_end,
    seq(
      $._terminal_continuation_newline,
      issue($, "eof_line_continuation_content"),
    ),
  );

const expansionTypes = ($) => [
  $.variable_expansion,
  $.command_expansion,
  $.file_list_expansion,
];
const listMarker = ($) => optional(field("list", alias($._list_marker, "@")));
const expansionRule = ($, body, ...markers) =>
  seq(
    field(
      "phase",
      choice(
        alias($._early, "<"),
        alias($._late, ">"),
        alias($._latelate, "^"),
      ),
    ),
    ...markers,
    optional(field("modifier", $.expansion_modifier)),
    field("opening", alias($._expansion_open, "(")),
    optional(body),
    field("closing", alias($._expansion_close, ")")),
  );
const savedDepth = ($, body) =>
  ["zero", "one"].map((digit) =>
    seq($[`_save_${digit}`], optional(body), $[`_restore_${digit}`]),
  );

const stringClose = ($) =>
  field("closing", alias($._string_end, $.string_delimiter));
const stringEnd = ($) => choice(stringClose($), $._absent_string_close);

function stringRule($, text) {
  const kinds = [text, "bytes", "template"];
  const untyped = literal($, "untyped");
  return choice(
    repeat1(untyped),
    seq(
      repeat(untyped),
      choice(
        ...kinds.map((kind) => {
          const adjacent = (other, name = other) =>
            kind === other ? literal($, name) : issue($, `mixed_${name}`);
          return seq(
            literal($, kind),
            repeat(
              choice(
                untyped,
                ...kinds.map((other) => adjacent(other)),
                adjacent("template", "pending_true"),
                adjacent(text, "pending_false"),
              ),
            ),
          );
        }),
      ),
    ),
  );
}

const prefixedLiteral = ($, prefix, body) =>
  seq(
    field("prefix", prefix),
    choice(seq(body, stringEnd($)), issue($, "eof_string_open")),
  );

const textLiteral = ($, body) =>
  choice(seq(body, stringEnd($)), prefixedLiteral($, $.string_prefix, body));

function stringBody($, ...expansions) {
  return seq(
    field("opening", alias($._string_start, $.string_delimiter)),
    repeat(
      choice(
        field(
          "content",
          choice(
            $.string_content,
            $._escape,
            $.escaped_brace,
            $.escape_fragment,
            $.format_field,
            alias($.field_parts, $.format_field),
            ...expansions,
          ),
        ),
        seq(
          $._string_name_error,
          choice(
            issue($, "invalid_escape"),
            field("content", $.escape_fragment),
          ),
        ),
        issue(
          $,
          "invalid_escape",
          "incomplete_escape",
          "invalid_unicode_escape",
          "invalid_format_field",
          "incomplete_format_field",
          "invalid_split_field",
          "incomplete_split_field",
          "non_ascii_in_bytes",
          "invalid_character",
          "invalid_encoding",
        ),
      ),
    ),
  );
}

export default grammar({
  name: "gyp",

  conflicts: ($) => [
    [$.filters_key, $.addition_key],
    [$._atom_parenthesis, $.body_non_dictionary_root_parenthesis],
    [$._atom_parenthesis, $._root_value_parenthesis],
    [$._root_value_parenthesis, $._group_rest_parenthesis],
    [$._value_parenthesis, $.body_non_dictionary_root_parenthesis],
    [$._reason_missing_value, $.body_empty_root_group],
    [$._group_bad_parenthesis, $.body_empty_root_group],
  ],

  extras: ($) => [
    $._layout,
    $._layout_run,
    $.comment,
    $.line_continuation,
    $.escape_sequence,
  ],

  externals: ($) => [
    $.string_prefix,
    $._pending_raw_prefix,
    $._pending_true_prefix,
    $._pending_false_prefix,
    $._pending_operand_prefix,
    $._bytes_prefix,
    $._template_prefix,
    $._string_start,
    $._sources_start,
    $._list_open,
    $._filter_open,
    $._filters_end,
    $._items_end,
    $._pattern_start,
    ...patternTokens($),
    ...lexicalIssues.map(([id]) => $[`_${id}`]),
    $._string_end,
    $._string_content,
    $._simple_escape,
    $._string_octal,
    $._string_x,
    $._string_u,
    $._string_upper_u,
    $._string_named_escape,
    $._string_name_error,
    $.escaped_brace,
    $.escape_fragment,
    $._layout_run_start,
    $._layout_run_next,
    $._layout_run_gap,
    $._layout_run_end,
    $._comment_start,
    $.comment_content,
    $._comment_end,
    $._line_continuation_start,
    $._line_continuation_end,
    $._line_continuation_recovery_end,
    $._integer_start,
    $._integer_end,
    $.boolean,
    $._add,
    $._field_open,
    $._field_close,
    $.format_expression,
    $._field_debug,
    $._field_conversion,
    $.conversion_name,
    $._field_colon,
    $.format_text,
    $._invalid_format_field,
    $._incomplete_format_field,
    $._split_field,
    $._invalid_split_field,
    $._incomplete_split_field,
    $._field_text,
    $._field_end,
    $._invalid_unicode_escape,
    ...Object.keys(strays).map((name) => $[`_${name}`]),
    $._colon,
    $._layout,
    $._first_line,
    $._root_begin,
    $._root_end,
    $._root_group_end,
    $._operand_group_end,
    ...containers.map((kind) => $[`_root_${kind}_open`]),
    $._join_end,
    $._terminal_continuation_newline,
    $._dictionary_bad_run,
    $._key_bad_run,
    $._early,
    $._late,
    $._latelate,
    $._command_marker,
    $._list_marker,
    $._file_list_marker,
    $.expansion_modifier,
    $._expansion_open,
    $._expansion_close,
    $._save_zero,
    $._save_one,
    $._restore_zero,
    $._restore_one,
    $._name_text,
    $._leading_space,
    $._trailing_space,
    $._error_sentinel,
  ],

  rules: {
    source_file: ($) =>
      seq(
        optional($._first_line),
        repeat($._root_junk),
        choice(
          seq($._root_begin, $._root_value_root, $._root_end),
          issue($, "eof_dictionary"),
        ),
        repeat(
          choice(
            seq(
              $._root_begin,
              choice(
                issue($, "extra_root_value", "pending_root_operand"),
                invalidValue($),
              ),
              $._root_end,
            ),
            $._root_junk,
          ),
        ),
      ),
    ...Object.fromEntries(
      rootContexts.map((context) => [
        `_root_value_${context}`,
        ($) =>
          choice(
            container($, "dictionary", context, "body"),
            issue($, `non_dictionary_root_${context}`),
            invalidValue($),
            seq(
              joined(
                $,
                context,
                groupRule($, "parenthesis", $._root_group_rest),
              ),
              $._root_group_end,
            ),
          ),
      ]),
    ),
    _root_group_rest: ($) =>
      groupRest(
        $,
        "parenthesis",
        choice(
          $._root_value_parenthesis,
          issue($, "eof_dictionary", "empty_root_group"),
        ),
      ),
    _root_junk: ($) =>
      choice(
        violated($, "indentation"),
        seq(choice(issue($, "root_delimiter"), $._bad_source), $._root_end),
      ),
    _bad_source: ($) =>
      issue($, "unexpected_token", "invalid_character", "invalid_encoding"),
    _bad_run: ($) => repeat1($._bad_source),
    string: ($) => stringRule($, "value"),
    key_string: ($) => stringRule($, "key"),
    untyped_literal: ($) =>
      choice(
        seq(issue($, "invalid_prefix"), $._plain_body, stringEnd($)),
        pendingLiteral($, $._pending_raw_prefix),
      ),
    pending_true_literal: ($) => pendingLiteral($, $._pending_true_prefix),
    pending_false_literal: ($) => pendingLiteral($, $._pending_false_prefix),
    pending_operand_string: ($) => literal($, "pending_operand"),
    pending_operand_literal: ($) =>
      pendingLiteral($, $._pending_operand_prefix),
    key_literal: ($) => textLiteral($, $._plain_body),
    value_literal: ($) => textLiteral($, $._value_body),
    bytes_literal: ($) =>
      prefixedLiteral(
        $,
        alias($._bytes_prefix, $.string_prefix),
        $._plain_body,
      ),
    template_literal: ($) =>
      prefixedLiteral(
        $,
        alias($._template_prefix, $.string_prefix),
        $._plain_body,
      ),
    _absent_string_close: ($) => absent($, "string_close"),
    string_content: ($) => prec.right(repeat1($._string_content)),
    filters_key: ($) => prec.dynamic(1, literal($, "sources")),
    addition_key: ($) => literal($, "sources"),
    sources_literal: ($) =>
      seq(
        optional(field("prefix", $.string_prefix)),
        field("opening", alias($._sources_start, $.string_delimiter)),
        field("content", $.string_content),
        stringClose($),
      ),
    pattern_string: ($) => literal($, "pattern"),
    pattern_literal: ($) =>
      seq(
        optional(field("prefix", $.string_prefix)),
        field("opening", alias($._pattern_start, $.string_delimiter)),
        optional(field("content", $.pattern)),
        stringEnd($),
      ),
    _escape: ($) =>
      alias(choice($._simple_escape, $.split_escape), $.escape_sequence),
    split_escape: ($) =>
      choice(
        seq(
          alias($._string_octal, "\\"),
          field("digits", alias(token.immediate(/[0-7]{1,3}/), $.octal_digits)),
        ),
        hexadecimalEscape($, $._string_x, "\\x", /[0-9A-Fa-f]{2}/),
        hexadecimalEscape($, $._string_u, "\\u", /[0-9A-Fa-f]{4}/),
        hexadecimalEscape($, $._string_upper_u, "\\U", /[0-9A-Fa-f]{8}/),
        seq(
          $._string_named_escape,
          token.immediate("\\N"),
          field("opening", token.immediate("{")),
          field("name", $.unicode_character_name),
          field("closing", token.immediate("}")),
        ),
      ),
    invalid_split_escape: ($) =>
      hexadecimalEscape($, $._invalid_unicode_escape, "\\U", /[0-9A-Fa-f]{8}/),
    pattern: ($) =>
      choice(
        rootBody($, false),
        seq(repeat1(prologue($, false)), optional(rootBody($, false))),
        seq(
          repeat(prologue($, false)),
          alias($.global_on, $.global_flags),
          repeat(choice(prologue($, true), alias($.global_on, $.global_flags))),
          optional(rootBody($, true)),
        ),
      ),
    _scoped_flags: ($) =>
      seq(
        choice(
          field("enable", $.flag_set),
          seq(
            optional(field("enable", $.flag_set)),
            punct($, "-"),
            field("disable", $.flag_set),
          ),
        ),
        punct($, ":"),
      ),
    global_keep: ($) => globalFlags($, "global_keep"),
    global_on: ($) => globalFlags($, "global_on"),
    ...patternMode(false),
    ...patternMode(true),
    octal_escape: ($) =>
      seq($._rx_octal_escape, punct($, "\\"), field("digits", $.octal_digits)),
    numeric_backreference: ($) =>
      seq(
        $._rx_numeric_backreference,
        punct($, "\\"),
        field("group", alias($._rx_reference_digits, $.group_id)),
      ),
    hex_escape: ($) =>
      seq(
        $._rx_hex_escape,
        alias($._rx_x, "\\x"),
        field("digits", alias($._rx_hex_digits, $.hexadecimal_digits)),
      ),
    unicode_escape: ($) =>
      seq(
        $._rx_unicode_escape,
        choice(
          seq(
            alias($._rx_u, "\\u"),
            field("digits", alias($._rx_short_digits, $.hexadecimal_digits)),
          ),
          seq(
            alias($._rx_upper_u, "\\U"),
            field("digits", alias($._rx_long_digits, $.hexadecimal_digits)),
          ),
        ),
      ),
    named_unicode_escape: ($) =>
      seq(
        $._rx_named_unicode_escape,
        alias($._rx_named, "\\N"),
        field("opening", punct($, "{")),
        field("name", $.unicode_character_name),
        field("closing", punct($, "}")),
      ),
    quantifier: ($) =>
      seq(
        choice(
          field(
            "operator",
            choice(punct($, "*"), punct($, "+"), punct($, "?")),
          ),
          seq(
            field("opening", alias($._rx_exact, "{")),
            field("count", $.decimal_digits),
            field("closing", punct($, "}")),
          ),
          seq(
            field("opening", alias($._rx_interval, "{")),
            optional(field("minimum", $.decimal_digits)),
            punct($, ","),
            optional(field("maximum", $.decimal_digits)),
            field("closing", punct($, "}")),
          ),
        ),
        optional(field("modifier", choice(punct($, "?"), punct($, "+")))),
      ),
    _character_class_body: ($) =>
      seq(
        field("opening", alias($._rx_class_open, "[")),
        optional(alias($._rx_negation, "^")),
        repeat(choice(member($), $.class_range, $._bad_class_escape)),
      ),
    character_class: ($) =>
      seq(
        $._character_class_body,
        choice(
          field("closing", alias($._rx_class_close, "]")),
          absent($, "regex_class_close"),
        ),
      ),
    class_range: ($) =>
      seq(
        member($, "start"),
        choice(
          field("operator", alias($._rx_range, "-")),
          violated($, "regex_range"),
        ),
        choice(member($, "end"), $._bad_class_escape),
      ),
    _bad_class_escape: ($) => wholeEscape($, violated($, "regex_escape")),
    named_backreference: ($) =>
      seq(
        ...header($, "reference", "?P="),
        field("name", $.group_name),
        groupClose($),
      ),
    comment_group: ($) => seq($._comment_group_body, groupEnd($)),
    _comment_group_body: ($) =>
      seq(...header($, "comment", "?#"), optional($._comment_body)),
    verbose_comment: ($) => seq(punct($, "#"), optional($._comment_body)),
    _comment_body: ($) =>
      choice(
        alias($._rx_comment_text, $.comment_content),
        seq(
          optional(alias($._rx_comment_text, $.comment_content)),
          violated($, "regex_escape"),
        ),
      ),
    _plain_body: ($) => stringBody($),
    format_field: ($) =>
      seq(
        field("opening", alias($._field_open, "{")),
        field("value", $.format_expression),
        optional(alias($._field_debug, "=")),
        optional(
          seq(
            alias($._field_conversion, "!"),
            field("conversion", $.conversion_name),
          ),
        ),
        optional($.format_spec),
        field("closing", alias($._field_close, "}")),
      ),
    format_spec: ($) =>
      seq(
        alias($._field_colon, ":"),
        repeat($._format_part),
        optional(
          seq(
            $.format_field,
            repeat(choice($._format_part, $.format_field, $.escaped_brace)),
          ),
        ),
      ),
    _format_part: ($) => choice($.format_text, $._escape),
    ...Object.fromEntries(
      ["", "invalid_", "incomplete_"].flatMap((prefix) => [
        [
          `_${prefix}field_head`,
          ($) => seq($[`_${prefix}split_field`], optional($._field_text)),
        ],
        [
          `${prefix}field_parts`,
          ($) =>
            seq(
              field(
                "content",
                alias($[`_${prefix}field_head`], $.format_field_fragment),
              ),
              $._field_tail,
            ),
        ],
      ]),
    ),
    _field_tail: ($) => seq(repeat1($._field_segment), $._field_end),
    _field_segment: ($) =>
      seq(
        badCharacter($),
        optional(
          field("content", alias($._field_text, $.format_field_fragment)),
        ),
      ),
    _value_body: ($) => stringBody($, ...expansionTypes($)),
    variable_expansion: ($) => expansionRule($, $._name_body, listMarker($)),
    _name_body: ($) =>
      choice(
        alias($._leading_space, $.string_content),
        seq(
          optional(alias($._leading_space, $.string_content)),
          field("name", $.variable_name),
          optional(alias($._trailing_space, $.string_content)),
        ),
        ...savedDepth($, $._name_body),
      ),
    variable_name: ($) =>
      repeat1(
        choice(
          alias($._name_content, $.string_content),
          $._escape,
          $.escaped_brace,
          ...expansionTypes($),
        ),
      ),
    _name_content: ($) => prec.right(repeat1($._name_text)),
    command_expansion: ($) =>
      expansionRule(
        $,
        $._expansion_body,
        field("command", alias($._command_marker, "!")),
        listMarker($),
      ),
    file_list_expansion: ($) =>
      expansionRule(
        $,
        $._expansion_body,
        field("file_list", alias($._file_list_marker, "|")),
      ),
    _expansion_body: ($) =>
      choice(
        repeat1(
          field(
            "content",
            choice(
              $.string_content,
              $._escape,
              $.escaped_brace,
              ...expansionTypes($),
            ),
          ),
        ),
        ...savedDepth($, $._expansion_body),
      ),
    integer: ($) =>
      choice(
        seq(optional($._signs), $._integer_literal),
        seq($._open_signs, absent($, "digits")),
        $._damaged_signs,
      ),
    _damaged_signs: ($) =>
      repeat1(prec.right(seq(signs(), repeat1(badCharacter($))))),
    _open_signs: ($) => seq(optional($._damaged_signs), signs()),
    _signs: ($) => choice($._open_signs, $._damaged_signs),
    _integer_literal: ($) =>
      choice(
        seq($._integer_start, $._integer_body, $._integer_end),
        violated($, "integer"),
      ),
    _integer_body: ($) =>
      choice(
        digitGroups($, "decimal"),
        basedInteger($, "b", "binary"),
        basedInteger($, "o", "octal"),
        basedInteger($, "x", "hex"),
      ),
    ...Object.fromEntries(
      Object.keys(digitPatterns).map((base) => [
        `_${base}_group`,
        ($) => seq("_", digits($, base)),
      ]),
    ),
    _layout_run: ($) =>
      seq(
        $._layout_run_start,
        optional(
          seq(
            $._layout_run_next,
            repeat(seq($._layout_run_gap, $._layout_run_next)),
            $._layout_run_gap,
          ),
        ),
        $._layout_run_end,
      ),
    comment: ($) =>
      seq(
        alias($._comment_start, "#"),
        repeat(choice($.comment_content, badCharacter($))),
        $._comment_end,
      ),
    line_continuation: ($) =>
      seq(
        alias($._line_continuation_start, "\\"),
        choice(
          continuationNewline($),
          seq(
            repeat1(badCharacter($)),
            choice(continuationNewline($), $._line_continuation_recovery_end),
          ),
          absent($, "line_continuation_newline"),
        ),
      ),
    ...containerRules,
    ...issueRules,
  },
});
