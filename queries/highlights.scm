[
  (string_content)
  (string_prefix)
  (format_text)
] @string

(format_spec
  ":" @punctuation.delimiter)

(string_delimiter) @punctuation.delimiter

(entry
  key: (string
    literal: (string_literal
      content: (string_content) @property)))

(variable_name
  (string_content) @variable)

[
  (literal_character)
  (class_character)
] @string.regexp

[
  (conversion_name)
  (wildcard)
  (character_class_escape)
] @character.special

[
  (escape_sequence
    !digits
    !name)
  (escape_fragment)
  (escaped_brace)
  (literal_escape)
  (control_escape)
  (backspace_escape)
  (hexadecimal_digits)
  (unicode_character_name)
  "\\x"
  "\\u"
  "\\U"
  "\\N"
] @string.escape

(escape_sequence
  [
    "\\"
    (octal_digits)
  ] @string.escape)

(octal_escape
  [
    "\\"
    (octal_digits)
  ] @string.escape)

(group_name) @label

(group_id) @string.special.symbol

(numeric_backreference
  "\\" @string.special.symbol)

[
  (flag_set)
  (expansion_modifier)
] @keyword.modifier

(boolean) @boolean

(integer
  prefix: _ @number)

(integer
  digits: _ @number)

(integer
  "_" @number)

(quantifier
  (decimal_digits) @number)

[
  "#"
  (comment_content)
] @comment

[
  "?"
  "?P"
  "@"
] @punctuation.special

(line_continuation
  "\\" @punctuation.special)

[
  (start_anchor)
  (end_anchor)
  (anchor_escape)
  (word_boundary_escape)
  "^"
  "-"
  "*"
  "+"
  "="
  "!"
  "<="
  "<!"
] @operator

(alternation
  "|" @operator)

(conditional_group
  "|" @operator)

(quantifier
  "?" @operator)

(_
  opening: [
    "("
    "["
    "{"
  ] @punctuation.bracket)

(_
  closing: [
    ")"
    "]"
    "}"
  ] @punctuation.bracket)

(format_field
  [
    "{"
    "}"
    "="
    "!"
  ] @punctuation.special)

(conditional_group
  [
    "("
    ")"
  ] @punctuation.bracket)

[
  "<"
  ">"
] @punctuation.bracket

(atomic_group
  ">" @operator)

(_
  phase: [
    "<"
    ">"
    "^"
  ] @punctuation.special)

(_
  command: "!" @punctuation.special)

(variable_expansion
  [
    "("
    ")"
  ] @punctuation.special)

(command_expansion
  [
    "("
    ")"
  ] @punctuation.special)

(file_list_expansion
  [
    "|"
    "("
    ")"
  ] @punctuation.special)

(entry
  separator: ":" @punctuation.delimiter)

(entry
  (syntax_issue
    (invalid_syntax
      (unexpected_token
        ":" @punctuation.delimiter))))

(list
  (syntax_issue
    (invalid_syntax
      (unexpected_token
        ":" @punctuation.delimiter))))

(dictionary
  "," @punctuation.delimiter)

(list
  "," @punctuation.delimiter)

(unexpected_comma
  "," @punctuation.delimiter)

(quantifier
  "," @punctuation.delimiter)

(non_capturing_group
  ":" @punctuation.delimiter)

(scoped_flags_group
  ":" @punctuation.delimiter)
