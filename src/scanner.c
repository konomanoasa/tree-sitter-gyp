#include "tokens.h"
#include "tree_sitter/alloc.h"
#include "tree_sitter/parser.h"
#include <stdint.h>
#include <string.h>

static void advance(TSLexer *lexer) {
  lexer->advance(lexer, false);
}
static bool newline(int32_t c) {
  return c == '\n' || c == '\r';
}
static bool horizontal_space(int32_t c) {
  return c == ' ' || c == '\t' || c == '\f';
}
static bool space(int32_t c) {
  return horizontal_space(c) || newline(c);
}
static bool digit(int32_t c) {
  return c >= '0' && c <= '9';
}

static bool quote(int32_t c) {
  return c == '\'' || c == '"';
}
static bool high_surrogate(int32_t c) {
  return c >= 0xd800 && c <= 0xdbff;
}
static bool low_surrogate(int32_t c) {
  return c >= 0xdc00 && c <= 0xdfff;
}
static bool invalid_encoding(int32_t c) {
  return c < 0 || (c >= 0xd800 && c <= 0xdfff);
}
static bool bad_character(int32_t c) {
  return c == 0 || invalid_encoding(c);
}

static bool octal(int32_t c) {
  return c >= '0' && c <= '7';
}
static int hex(int32_t c) {
  if (digit(c)) return (int)(c - '0');
  if (c >= 'a' && c <= 'f') return (int)(c - 'a' + 10);
  if (c >= 'A' && c <= 'F') return (int)(c - 'A' + 10);
  return -1;
}
static unsigned hex_escape_width(int32_t kind) {
  return kind == 'x' ? 2 : kind == 'u' ? 4 : 8;
}
static bool ascii_alpha(int32_t c) {
  return (c >= 'a' && c <= 'z') || (c >= 'A' && c <= 'Z');
}

static void consume_character(TSLexer *lexer) {
  const int32_t first = lexer->lookahead;
  advance(lexer);
  if (first == '\r' && lexer->lookahead == '\n') advance(lexer);
}

static unsigned
consume_quotes(TSLexer *lexer, int32_t delimiter, unsigned limit) {
  unsigned count = 0;
  for (; count < limit && lexer->lookahead == delimiter; count++)
    advance(lexer);
  return count;
}

static void mark_spaces(TSLexer *lexer) {
  do advance(lexer);
  while (space(lexer->lookahead));
  lexer->mark_end(lexer);
}

static bool emit(TSLexer *lexer, const bool *valid, enum Token token) {
  if (!valid[token]) return false;
  lexer->result_symbol = (TSSymbol)token;
  if (lexer->lookahead > 0x7f) advance(lexer);
  return true;
}

static bool extra_start(int32_t c) {
  return c == '#' || c == '\\';
}

static void skip_bad_characters(TSLexer *lexer) {
  while (!lexer->eof(lexer) && bad_character(lexer->lookahead)) advance(lexer);
}

static void skip_extra(TSLexer *lexer, int32_t first) {
  if (first == '#') {
    while (!lexer->eof(lexer) && !newline(lexer->lookahead)) advance(lexer);
  } else {
    skip_bad_characters(lexer);
    if (newline(lexer->lookahead)) consume_character(lexer);
  }
}

static bool skip_layout(TSLexer *lexer, bool implicit_join) {
  for (;;) {
    while (space(lexer->lookahead)) {
      if (!implicit_join && newline(lexer->lookahead)) return false;
      advance(lexer);
    }
    const int32_t first = lexer->lookahead;
    if (!extra_start(first)) return true;
    advance(lexer);
    skip_extra(lexer, first);
  }
}

typedef struct {
  uint32_t remaining;
  int32_t class_value;
  int32_t global_charset;
} PatternState;

enum { PATTERN_END = -1, HOST_CONTINUATION = -2, HOST_INVALID = -3 };
enum { CLASS_START = -1, CHARACTER_SET = -2, UNKNOWN_CHARACTER = -3 };

typedef struct {
  TSLexer *lexer;
  uint32_t offset;
  uint32_t limit;
  int32_t octal_max;
  bool raw;
} PatternInput;

static int32_t source_peek(const PatternInput *input) {
  return input->offset == input->limit || input->lexer->eof(input->lexer)
    ? PATTERN_END
    : input->lexer->lookahead;
}

static int32_t take_scalar(TSLexer *lexer) {
  const int32_t first = lexer->lookahead;
  advance(lexer);
  if (first < 0xd800 || first > 0xdfff) return first;
  const int32_t low = lexer->lookahead;
  if (!high_surrogate(first) || !low_surrogate(low)) return -1;
  advance(lexer);
  return 0x10000 + ((first - 0xd800) << 10) + (low - 0xdc00);
}

// Emits a taken decode failure with the failures after it, stopping before a
// surrogate pair that a UTF-16 buffer boundary splits.
static bool emit_decode_failures(TSLexer *lexer, const bool *valid) {
  do lexer->mark_end(lexer);
  while (invalid_encoding(lexer->lookahead) && take_scalar(lexer) < 0);
  return emit(lexer, valid, INVALID_ENCODING);
}

static int32_t source_take(PatternInput *input) {
  int32_t c = source_peek(input);
  if (c != PATTERN_END) {
    c = take_scalar(input->lexer);
    input->offset++;
  }
  return c;
}

static int32_t source_character(PatternInput *input) {
  int32_t c = source_take(input);
  if (c == '\r') {
    if (source_peek(input) == '\n') source_take(input);
    c = '\n';
  }
  return c;
}

static int32_t octal_max(int32_t value, unsigned remaining) {
  return remaining ? ((value + 1) << (3 * remaining)) - 1 : 0;
}

static bool can_be(const PatternInput *input, int32_t last, int32_t c) {
  return last == PATTERN_END
    ? input->lexer->eof(input->lexer)
    : c <= input->octal_max && (c / 8 == last || c / 64 == last);
}

static bool can_change(const PatternInput *input, int32_t last) {
  return last == PATTERN_END ? input->lexer->eof(input->lexer)
                             : input->octal_max != 0;
}

static int32_t control_value(int32_t c) {
  switch (c) {
    case 'a':
      return '\a';
    case 'b':
      return '\b';
    case 'f':
      return '\f';
    case 'n':
      return '\n';
    case 'r':
      return '\r';
    case 't':
      return '\t';
    case 'v':
      return '\v';
    default:
      return PATTERN_END;
  }
}

static int32_t pattern_character(PatternInput *input) {
  input->octal_max = 0;
  const int32_t first = source_character(input);
  if (first != '\\' || input->raw) return first;
  const int32_t c = source_peek(input);
  const int32_t control = control_value(c);
  if (control != PATTERN_END) {
    source_take(input);
    return control;
  }
  switch (c) {
    case PATTERN_END:
    case 'N':
      return HOST_INVALID;
    case '\r':
    case '\n':
      source_character(input);
      return HOST_CONTINUATION;
    case '\\':
    case '\'':
    case '"':
      return source_take(input);
    case 'x':
    case 'u':
    case 'U': {
      source_take(input);
      const unsigned width = hex_escape_width(c);
      uint32_t value = 0;
      for (unsigned i = 0; i < width; i++) {
        const int d = hex(source_peek(input));
        if (d < 0) return HOST_INVALID;
        source_take(input);
        value = value * 16 + (unsigned)d;
      }
      return value <= 0x10ffff ? (int32_t)value : HOST_INVALID;
    }
    default:
      if (octal(c)) {
        int32_t value = 0;
        unsigned digits = 0;
        for (; digits < 3 && octal(source_peek(input)); digits++)
          value = value * 8 + source_take(input) - '0';
        if (input->lexer->eof(input->lexer))
          input->octal_max = octal_max(value, 3 - digits);
        return value;
      }
      return '\\';
  }
}

static int32_t pattern_next(PatternInput *input) {
  int32_t c;
  do c = pattern_character(input);
  while (c == HOST_CONTINUATION);
  return c;
}

static int32_t literal_quotes(TSLexer *lexer, bool *raw) {
  *raw = lexer->lookahead == 'r' || lexer->lookahead == 'R';
  if (*raw || lexer->lookahead == 'u' || lexer->lookahead == 'U')
    advance(lexer);
  return quote(lexer->lookahead) ? lexer->lookahead : 0;
}

static bool literal_word(
  TSLexer *lexer,
  int32_t delimiter,
  unsigned width,
  const char *word
) {
  if (width == 2) return false;
  for (; *word; word++) {
    if (lexer->lookahead != *word) return false;
    advance(lexer);
  }
  return consume_quotes(lexer, delimiter, width) == width;
}

enum Marker { MARK_NONE, MARK_PHASE, MARK_COMMAND, MARK_LIST, MARK_SUFFIX };

static bool expansion_space(int32_t c) {
  for (
    size_t i = 0; i < sizeof(expansion_spaces) / sizeof(*expansion_spaces); i++
  ) {
    if (c < expansion_spaces[i].lo) return false;
    if (c <= expansion_spaces[i].hi) return true;
  }
  return false;
}

enum ExpansionLine { LEADING, CONTENT, PASSED, REJECTED };

static enum ExpansionLine expansion_line(enum ExpansionLine line, int32_t c) {
  if (c == HOST_CONTINUATION || (line == LEADING && expansion_space(c)))
    return line;
  if (c == ')') return PASSED;
  return c == '\n' ? REJECTED : CONTENT;
}

typedef struct {
  enum Marker marker;
  uint32_t depth;
  uint32_t pending;
  enum ExpansionLine line;
  bool decoded;
} ExpansionProbe;

static bool
expansion_closes(ExpansionProbe *probe, int32_t source, int32_t value) {
  const int32_t c = probe->decoded ? value : source;
  const enum Marker previous = probe->marker;
  if (probe->pending) {
    probe->line = expansion_line(probe->line, value);
    if (probe->line == PASSED) probe->depth = probe->pending;
    if (probe->line == PASSED || probe->line == REJECTED) probe->pending = 0;
  }
  if (c == '(') {
    if (probe->depth) probe->depth++;
    if (previous != MARK_NONE) {
      probe->pending = 1;
      probe->line = LEADING;
    } else if (probe->pending) probe->pending++;
  } else if (c == ')' && probe->depth && --probe->depth == 0) return true;
  if (c == '<' || c == '>') probe->marker = MARK_PHASE;
  else if (c == '!' && previous == MARK_PHASE) probe->marker = MARK_COMMAND;
  else if (c == '@' && (previous == MARK_PHASE || previous == MARK_COMMAND))
    probe->marker = MARK_LIST;
  else if (
    probe->decoded &&
    previous != MARK_NONE &&
    ((previous == MARK_PHASE && c == '|') ||
      ascii_alpha(c) ||
      digit(c) ||
      c == '-' ||
      c == '_' ||
      c == '.')
  )
    probe->marker = MARK_SUFFIX;
  else probe->marker = MARK_NONE;
  return false;
}

static bool pattern_extent(
  TSLexer *lexer,
  int32_t delimiter,
  unsigned width,
  bool raw,
  uint32_t *extent
) {
  PatternInput input = {lexer, 0, UINT32_MAX, 0, raw};
  ExpansionProbe written = {0}, decoded = {.decoded = true};
  while (width != 2 && !lexer->eof(lexer)) {
    const int32_t c = lexer->lookahead;
    int32_t value = c;
    if (bad_character(c) && !high_surrogate(c)) return false;
    if (width == 1 && newline(c)) break;
    if (c == delimiter) {
      const unsigned count = consume_quotes(lexer, delimiter, width);
      if (count == width) break;
      input.offset += count;
    } else if (c == '\\') {
      const uint32_t start = input.offset;
      value = pattern_character(&input);
      if (value == HOST_INVALID) return false;
      if (input.offset == start + 1) {
        expansion_closes(&written, c, value);
        expansion_closes(&decoded, c, value);
        value = source_character(&input);
        if (bad_character(value)) return false;
      }
    } else {
      value = source_character(&input);
    }
    if (
      (high_surrogate(c) && invalid_encoding(value)) ||
      expansion_closes(&written, c, value) ||
      (value != HOST_CONTINUATION && expansion_closes(&decoded, c, value))
    )
      return false;
  }
  *extent = input.offset;
  return true;
}

static bool filter_pair(TSLexer *lexer) {
  skip_layout(lexer, true);
  bool raw;
  int32_t delimiter = literal_quotes(lexer, &raw);
  if (!delimiter) return false;
  unsigned width = consume_quotes(lexer, delimiter, 3);
  const char *action = lexer->lookahead == 'i' ? "include" : "exclude";
  if (!literal_word(lexer, delimiter, width, action)) return false;
  skip_layout(lexer, true);
  if (lexer->lookahead != ',') return false;
  advance(lexer);
  skip_layout(lexer, true);
  delimiter = literal_quotes(lexer, &raw);
  if (!delimiter) return false;
  width = consume_quotes(lexer, delimiter, 3);
  uint32_t extent;
  if (!pattern_extent(lexer, delimiter, width, raw, &extent)) return false;
  skip_layout(lexer, true);
  if (lexer->lookahead == ',') {
    advance(lexer);
    skip_layout(lexer, true);
  }
  if (lexer->eof(lexer)) return true;
  if (lexer->lookahead != ']') return false;
  advance(lexer);
  skip_layout(lexer, true);
  return lexer->lookahead != '+';
}

static void pattern_mark(PatternState *state, PatternInput *input) {
  if (!state) return;
  input->lexer->mark_end(input->lexer);
  state->remaining = input->limit - input->offset;
}

static enum Token regex_escape_error(const PatternInput *input, int32_t last) {
  return can_change(input, last) ? INCOMPLETE_REGEX_ESCAPE
                                 : INVALID_REGEX_ESCAPE;
}

static enum Token regex_hex_escape(
  PatternState *state,
  PatternInput *input,
  int32_t kind,
  int32_t *value
) {
  const unsigned width = hex_escape_width(kind);
  uint32_t code = 0;
  for (unsigned i = 0; i < width; i++) {
    const int32_t c = pattern_next(input);
    if (hex(c) < 0) {
      const uint32_t limit = 0x10ffffu >> 4 * (width - i - 1);
      for (const char *d = "0123456789abcdefABCDEF"; *d; d++)
        if (can_be(input, c, *d) && code * 16 + (unsigned)hex(*d) <= limit)
          return INCOMPLETE_REGEX_ESCAPE;
      return INVALID_REGEX_ESCAPE;
    }
    code = code * 16 + (unsigned)hex(c);
    pattern_mark(state, input);
  }
  if (code > 0x10ffff) return INVALID_REGEX_ESCAPE;
  *value = (int32_t)code;
  input->octal_max = 0;
  return kind == 'x' ? RX_HEX_ESCAPE : RX_UNICODE_ESCAPE;
}

static void mark_unit(PatternState *state, PatternInput *input, int32_t c) {
  pattern_mark(state, input);
  if (c == '\\' && pattern_next(input) != PATTERN_END)
    pattern_mark(state, input);
}

static enum Token regex_named_escape(PatternState *state, PatternInput *input) {
  int32_t c = pattern_next(input);
  if (c != '{')
    return can_be(input, c, '{') ? INCOMPLETE_REGEX_ESCAPE
                                 : INVALID_REGEX_ESCAPE;
  pattern_mark(state, input);
  for (bool empty = true;; empty = false) {
    c = pattern_next(input);
    if (c == PATTERN_END) return regex_escape_error(input, c);
    mark_unit(state, input, c);
    if (c == '}') return empty ? INVALID_REGEX_ESCAPE : RX_NAMED_UNICODE_ESCAPE;
  }
}

static enum Token regex_digit_escape(
  PatternState *state,
  PatternInput *input,
  int32_t first,
  bool in_class,
  int32_t *value
) {
  if (in_class && !octal(first)) return regex_escape_error(input, first);
  if (first == '0' || in_class) {
    *value = first - '0';
    if (input->octal_max) return RX_OCTAL_ESCAPE;
    for (unsigned digits = 1; digits < 3; digits++) {
      const int32_t next = pattern_next(input);
      if (!octal(next)) {
        // All octal digits share the same octal prefix as '7'.
        input->octal_max = can_be(input, next, '7')
          ? octal_max(*value, (first <= '3' ? 3 : 2) - digits)
          : 0;
        return RX_OCTAL_ESCAPE;
      }
      pattern_mark(state, input);
      *value = *value * 8 + next - '0';
    }
  } else {
    if (
      !octal(first) ||
      !octal(pattern_next(input)) ||
      !octal(pattern_next(input))
    )
      return RX_NUMERIC_BACKREFERENCE;
    pattern_mark(state, input);
  }
  if (first > '3') return regex_escape_error(input, first);
  input->octal_max = 0;
  return RX_OCTAL_ESCAPE;
}

static enum Token regex_escape(
  PatternState *state,
  PatternInput *input,
  bool in_class,
  int32_t *value
) {
  const int32_t c = pattern_next(input);
  if (c == PATTERN_END) return regex_escape_error(input, c);
  *value = c;
  pattern_mark(state, input);
  if (digit(c)) return regex_digit_escape(state, input, c, in_class, value);
  const int32_t control = control_value(c);
  if (control != PATTERN_END) {
    *value = control;
    if (c == 'b') return in_class ? BACKSPACE_ESCAPE : WORD_BOUNDARY_ESCAPE;
    return CONTROL_ESCAPE;
  }
  switch (c) {
    case 'x':
    case 'u':
    case 'U':
      return regex_hex_escape(state, input, c, value);
    case 'N':
      *value = UNKNOWN_CHARACTER;
      return regex_named_escape(state, input);
    case 'd':
    case 'D':
    case 's':
    case 'S':
    case 'w':
    case 'W':
      *value = CHARACTER_SET;
      return CHARACTER_CLASS_ESCAPE;
    case 'A':
    case 'Z':
    case 'z':
      return in_class ? INVALID_REGEX_ESCAPE : ANCHOR_ESCAPE;
    case 'B':
      return in_class ? INVALID_REGEX_ESCAPE : WORD_BOUNDARY_ESCAPE;
    default:
      return ascii_alpha(c) ? INVALID_REGEX_ESCAPE : LITERAL_ESCAPE;
  }
}

static bool flag_char(int32_t c) {
  return c > 0 && c < 128 && strchr("aiLmsux", (int)c) != NULL;
}

static unsigned flag_bit(int32_t c) {
  return 1u << ((unsigned)c - 'a');
}

static int32_t extension_character(PatternInput *input, PatternState *issue) {
  const int32_t c = pattern_next(input);
  if (c != PATTERN_END && c != ')') mark_unit(issue, input, c);
  return c;
}

static enum Token regex_group_error(
  const PatternInput *input,
  int32_t last,
  const char *expected
) {
  for (; *expected; expected++)
    if (can_be(input, last, *expected)) return INCOMPLETE_REGEX_GROUP;
  return INVALID_REGEX_GROUP;
}

static bool conflicting_flags(unsigned enable, unsigned disable) {
  return (enable & disable) ||
    ((enable & flag_bit('u')) && (enable & flag_bit('a')));
}

static enum Token
regex_flags(PatternInput *input, PatternState *issue, int32_t c) {
  unsigned enable = 0, disable = 0;
  bool minus = false;
  while (flag_char(c) || c == '-') {
    if (c == '-') {
      if (minus) return INVALID_REGEX_GROUP;
      minus = true;
    } else {
      if (c == 'L' || (minus && (c == 'a' || c == 'u')))
        return INVALID_REGEX_GROUP;
      if (minus) disable |= flag_bit(c);
      else enable |= flag_bit(c);
    }
    c = extension_character(input, issue);
  }
  if (conflicting_flags(enable, disable)) return INVALID_REGEX_GROUP;
  if (c == ':' && (!minus || disable))
    return (enable & flag_bit('x')) ? RX_OPEN_FLAGS_ON
      : (disable & flag_bit('x'))   ? RX_OPEN_FLAGS_OFF
                                    : RX_OPEN_FLAGS_KEEP;
  if (c == ')' && !minus)
    return (enable & flag_bit('x')) ? RX_OPEN_GLOBAL_ON : RX_OPEN_GLOBAL_KEEP;
  for (const char *flag = minus ? "imsx" : "aimsux"; *flag; flag++) {
    const unsigned bit = flag_bit(*flag);
    const bool conflict =
      minus ? enable & bit : conflicting_flags(enable | bit, 0);
    if (!conflict && can_be(input, c, *flag)) return INCOMPLETE_REGEX_GROUP;
  }
  const char *expected = "):-";
  if (minus) expected = disable ? ":" : "";
  return regex_group_error(input, c, expected);
}

static enum Token group_with_name(
  PatternInput *input,
  PatternState *issue,
  int32_t end,
  enum Token token
) {
  bool empty = true;
  int32_t c;
  while (
    (c = extension_character(input, issue)) != PATTERN_END &&
    c != end &&
    c != ')'
  )
    empty = false;
  if (c == end && !empty) return token;
  if (c == ')' && token == RX_OPEN_CONDITIONAL) pattern_mark(issue, input);
  return can_change(input, c) ? INCOMPLETE_REGEX_GROUP : INVALID_REGEX_GROUP;
}

static enum Token regex_extension(PatternInput *input, PatternState *issue) {
  const int32_t c = extension_character(input, issue);
  switch (c) {
    case ':':
      return RX_OPEN_NON_CAPTURING_GROUP;
    case '>':
      return RX_OPEN_ATOMIC_GROUP;
    case '=':
      return RX_OPEN_POSITIVE_LOOKAHEAD_ASSERTION;
    case '!':
      return RX_OPEN_NEGATIVE_LOOKAHEAD_ASSERTION;
    case '#':
      return RX_OPEN_COMMENT;
    case '(':
      return group_with_name(input, issue, ')', RX_OPEN_CONDITIONAL);
    case '<': {
      const int32_t kind = extension_character(input, issue);
      if (kind == '=') return RX_OPEN_POSITIVE_LOOKBEHIND_ASSERTION;
      if (kind == '!') return RX_OPEN_NEGATIVE_LOOKBEHIND_ASSERTION;
      return regex_group_error(input, kind, "=!");
    }
    case 'P': {
      const int32_t kind = extension_character(input, issue);
      if (kind == '<') return group_with_name(input, issue, '>', RX_OPEN_NAMED);
      if (kind == '=')
        return group_with_name(input, issue, ')', RX_OPEN_REFERENCE);
      return regex_group_error(input, kind, "<=");
    }
    default:
      if (flag_char(c) || c == '-') return regex_flags(input, issue, c);
  }
  return regex_group_error(input, c, ":>=!#(<P-aimsux");
}

static uint64_t read_count(PatternInput *input, int32_t *c) {
  uint64_t count = 0;
  for (; digit(*c); *c = pattern_next(input))
    if (count < UINT32_MAX) count = count * 10 + (uint32_t)(*c - '0');
  return count;
}

static enum Token read_quantifier(
  PatternState *state,
  PatternInput *input,
  int32_t first,
  const bool *valid
) {
  enum Token token = first == '*' ? RX_STAR
    : first == '+'                ? RX_PLUS
                                  : RX_OPTIONAL;
  bool accepted = true;
  if (first == '{') {
    token = RX_EXACT;
    int32_t c = pattern_next(input);
    const bool lower = digit(c);
    const uint64_t min = read_count(input, &c);
    uint64_t max = min;
    if (c == ',') {
      token = RX_INTERVAL;
      c = pattern_next(input);
      if (digit(c)) max = read_count(input, &c);
    } else if (!lower) return LITERAL_CHARACTER;
    if (c != '}') return LITERAL_CHARACTER;
    accepted = min <= max && max < UINT32_MAX;
  }
  if (accepted && valid[token]) return token;
  if (input->octal_max) return INCOMPLETE_REGEX_QUANTIFIER;
  pattern_mark(state, input);
  const int32_t modifier = pattern_next(input);
  if (modifier == '?' || modifier == '+') pattern_mark(state, input);
  return INVALID_REGEX_QUANTIFIER;
}

static enum Token regex_punctuation(int32_t c, const bool *valid) {
  static const struct {
    char character;
    enum Token token;
  } tokens[] = {
    {'?', RX_QUESTION},
    {':', RX_COLON},
    {'<', RX_LESS},
    {'>', RX_GREATER},
    {'=', RX_EQUAL},
    {'!', RX_BANG},
    {'#', RX_HASH},
    {'(', RX_PAREN},
    {')', RX_HEADER_CLOSE},
    {'-', RX_MINUS},
    {'\\', RX_BACKSLASH},
    {'{', RX_NAME_OPEN},
    {'}', RX_NAME_CLOSE},
    {',', RX_COMMA},
    {'}', RX_BRACE_CLOSE},
    {'?', RX_LAZY},
    {'+', RX_POSSESSIVE},
  };
  for (size_t i = 0; i < sizeof(tokens) / sizeof(*tokens); i++)
    if (c == tokens[i].character && valid[tokens[i].token])
      return tokens[i].token;
  return ERROR_SENTINEL;
}

static bool verbose_space(int32_t c) {
  return space(c) || c == '\v';
}

static enum Token regex_comment(
  PatternState *state,
  PatternInput *input,
  int32_t first,
  bool verbose
) {
  const int32_t terminator = verbose ? '\n' : ')';
  if (first == '\\') {
    const int32_t escaped = pattern_next(input);
    if (escaped == PATTERN_END) return regex_escape_error(input, escaped);
    pattern_mark(state, input);
  }
  for (;;) {
    const int32_t c = pattern_next(input);
    if (c == terminator || c == PATTERN_END) break;
    if (c == '\\' && pattern_next(input) == PATTERN_END) break;
    pattern_mark(state, input);
  }
  return verbose ? VERBOSE_COMMENT : RX_COMMENT_TEXT;
}

static enum Token
regex_flag_set(PatternState *state, PatternInput *input, int32_t first) {
  int32_t c = first;
  int32_t charset = 0;
  do {
    if (c == 'a' || c == 'u') charset = c;
    pattern_mark(state, input);
    c = pattern_next(input);
  } while (flag_char(c));
  if (c == ')' && charset) {
    if (state->global_charset && state->global_charset != charset)
      return INVALID_REGEX_GROUP;
    state->global_charset = charset;
  }
  return FLAG_SET;
}

static enum Token regex_group_name(
  PatternState *state,
  PatternInput *input,
  int32_t first,
  const bool *valid
) {
  const int32_t terminator = valid[RX_ANGLE_NAME] ? '>' : ')';
  bool numeric = true;
  int32_t c = first;
  do {
    numeric = numeric && digit(c);
    mark_unit(state, input, c);
    c = pattern_next(input);
  } while (c != terminator && c != PATTERN_END);
  return valid[RX_ANGLE_NAME]    ? RX_ANGLE_NAME
    : numeric && valid[GROUP_ID] ? GROUP_ID
                                 : GROUP_NAME;
}

static int32_t class_escape_max(const PatternInput *input, int32_t prefix) {
  int32_t limit = 0;
  for (int32_t c = prefix * 8; c <= input->octal_max; c++) {
    if (!can_be(input, prefix, c)) continue;
    int32_t value = c;
    if (c == 'N' || c == 'U') return 0x10ffff;
    if (c == 'u') value = 0xffff;
    else if (c == 'x') value = 0xff;
    else if (octal(c)) value = octal_max(c - '0', c <= '3' ? 2 : 1);
    else if (digit(c)) continue;
    else if (ascii_alpha(c)) value = control_value(c);
    if (value > limit) limit = value;
  }
  return limit;
}

static enum Token
regex_range(const PatternState *state, PatternInput *input, int32_t next) {
  const bool can_close = can_be(input, next, ']');
  int32_t last = next;
  if (next == '\\') {
    const enum Token escape = regex_escape(NULL, input, true, &last);
    if (escape == INVALID_REGEX_ESCAPE || escape == INCOMPLETE_REGEX_ESCAPE)
      last = UNKNOWN_CHARACTER;
    if (escape == LITERAL_ESCAPE)
      input->octal_max = class_escape_max(input, last);
  }
  if (state->class_value == CHARACTER_SET || last == CHARACTER_SET)
    return can_close ? INCOMPLETE_REGEX_RANGE : INVALID_REGEX_RANGE;
  if (last < 0 || state->class_value <= last) return RX_RANGE;
  return can_close || state->class_value <= input->octal_max
    ? INCOMPLETE_REGEX_RANGE
    : INVALID_REGEX_RANGE;
}

static enum Token regex_class_token(
  PatternState *state,
  PatternInput *input,
  int32_t first,
  const bool *valid
) {
  if (first == '^' && valid[RX_NEGATION]) return RX_NEGATION;
  if (first == ']' && state->class_value != CLASS_START) return RX_CLASS_CLOSE;
  if (first == '-' && valid[RX_RANGE]) {
    const int32_t next = pattern_next(input);
    if (next != ']' && next != PATTERN_END)
      return regex_range(state, input, next);
  }
  state->class_value = first;
  return CLASS_CHARACTER;
}

static enum Token pattern_token(
  PatternState *state,
  PatternInput *input,
  int32_t first,
  const bool *valid
) {
  if (
    valid[RX_QUESTION_P] ||
    valid[RX_LOOKBEHIND] ||
    valid[RX_NEGATIVE_LOOKBEHIND]
  ) {
    const int32_t next = pattern_next(input);
    pattern_mark(state, input);
    return first == '?' ? RX_QUESTION_P
      : next == '='     ? RX_LOOKBEHIND
                        : RX_NEGATIVE_LOOKBEHIND;
  }
  const enum Token punctuation = regex_punctuation(first, valid);
  if (punctuation != ERROR_SENTINEL) return punctuation;
  if (valid[RX_X] || valid[RX_U] || valid[RX_NAMED]) {
    const int32_t code = pattern_next(input);
    pattern_mark(state, input);
    return code == 'x' ? RX_X
      : code == 'u'    ? RX_U
      : code == 'U'    ? RX_UPPER_U
                       : RX_NAMED;
  }
  if (valid[UNICODE_CHARACTER_NAME]) {
    int32_t c = first;
    while (c != '}' && c != PATTERN_END) {
      mark_unit(state, input, c);
      c = pattern_next(input);
    }
    return UNICODE_CHARACTER_NAME;
  }
  if (valid[RX_HEX_DIGITS] || valid[RX_SHORT_DIGITS] || valid[RX_LONG_DIGITS]) {
    const unsigned width = valid[RX_HEX_DIGITS] ? 2
      : valid[RX_SHORT_DIGITS]                  ? 4
                                                : 8;
    for (unsigned i = 1; i < width; i++) pattern_next(input);
    pattern_mark(state, input);
    return width == 2 ? RX_HEX_DIGITS
      : width == 4    ? RX_SHORT_DIGITS
                      : RX_LONG_DIGITS;
  }
  if (valid[OCTAL_DIGITS]) {
    for (unsigned i = 1; i < 3 && octal(pattern_next(input)); i++)
      pattern_mark(state, input);
    return OCTAL_DIGITS;
  }
  if (valid[RX_REFERENCE_DIGITS]) {
    if (digit(pattern_next(input))) pattern_mark(state, input);
    return RX_REFERENCE_DIGITS;
  }
  if (valid[INCOMPLETE_REGEX_GROUP]) {
    const enum Token kind = regex_extension(input, state);
    return kind == INCOMPLETE_REGEX_GROUP ? kind : INVALID_REGEX_GROUP;
  }
  if (valid[DECIMAL_DIGITS]) {
    while (digit(pattern_next(input))) pattern_mark(state, input);
    return DECIMAL_DIGITS;
  }
  if (valid[FLAG_SET]) return regex_flag_set(state, input, first);
  if (valid[GROUP_NAME] || valid[RX_ANGLE_NAME])
    return regex_group_name(state, input, first, valid);
  if (valid[RX_COMMENT_TEXT])
    return first == ')' ? RX_CLOSE : regex_comment(state, input, first, false);
  if (valid[CLASS_CHARACTER])
    return regex_class_token(state, input, first, valid);
  if (first == '\\')
    return regex_escape(
      state,
      input,
      valid[BACKSPACE_ESCAPE],
      &state->class_value
    );
  if (first == '#' && valid[VERBOSE_COMMENT])
    return regex_comment(state, input, first, true);
  if (verbose_space(first) && valid[VERBOSE_WHITESPACE]) {
    while (verbose_space(pattern_next(input))) pattern_mark(state, input);
    return VERBOSE_WHITESPACE;
  }
  switch (first) {
    case '(': {
      if (pattern_next(input) != '?') return RX_OPEN_CAPTURING_GROUP;
      const enum Token group = regex_extension(input, NULL);
      return valid[group] ? group : RX_OPEN_EXTENSION;
    }
    case ')':
      if (valid[RX_CLOSE]) return RX_CLOSE;
      return input->octal_max ? INCOMPLETE_REGEX_CLOSE : UNEXPECTED_REGEX_CLOSE;
    case '[':
      state->class_value = CLASS_START;
      return RX_CLASS_OPEN;
    case '|':
      return valid[RX_BAR] ? RX_BAR : EXTRA_REGEX_BRANCH;
    case '.':
      return WILDCARD;
    case '^':
      return START_ANCHOR;
    case '$':
      return END_ANCHOR;
    case '*':
    case '+':
    case '?':
    case '{':
      return read_quantifier(state, input, first, valid);
    default:
      return LITERAL_CHARACTER;
  }
}

static bool pattern_missing_close(TSLexer *lexer, const bool *valid) {
  const bool eof = lexer->eof(lexer);
  return emit(
           lexer,
           valid,
           eof ? EOF_REGEX_CLASS_CLOSE : MISSING_REGEX_CLASS_CLOSE
         ) ||
    emit(lexer, valid, eof ? EOF_REGEX_GROUP_CLOSE : MISSING_REGEX_GROUP_CLOSE);
}

static bool
scan_pattern(PatternState *state, TSLexer *lexer, const bool *valid, bool raw) {
  PatternInput input = {lexer, 0, state->remaining, 0, raw};
  lexer->mark_end(lexer);
  const int32_t first = pattern_character(&input);
  if (first == '\\' && valid[RX_WHOLE_ESCAPE]) {
    const enum Token kind = regex_escape(
      NULL,
      &input,
      !valid[RX_NUMERIC_BACKREFERENCE],
      &state->class_value
    );
    switch (kind) {
      case RX_OCTAL_ESCAPE:
      case RX_NUMERIC_BACKREFERENCE:
      case RX_HEX_ESCAPE:
      case RX_UNICODE_ESCAPE:
      case RX_NAMED_UNICODE_ESCAPE:
        return emit(lexer, valid, kind);
      default:
        return emit(lexer, valid, RX_WHOLE_ESCAPE);
    }
  }
  pattern_mark(state, &input);
  const enum Token token = first == HOST_CONTINUATION
    ? RX_CONTINUATION
    : pattern_token(state, &input, first, valid);
  return emit(lexer, valid, token);
}

enum StringMode {
  STRING_ESCAPED = 0,
  STRING_RAW = 1,
  STRING_FORMAT = 2,
  STRING_BYTES = 4,
  STRING_TEMPLATE = 8,
  STRING_OPAQUE = 16
};
enum LineTail {
  LINE_FIRST,
  LINE_UNKNOWN,
  LINE_FREE,
  LINE_INCOMPLETE,
  LINE_CONTENT
};
enum Next { NEXT_OTHER, NEXT_LITERAL, NEXT_SIGNED_PART, NEXT_EOF_JOIN };
enum RunEnd { RUN_COLON, RUN_EOF, RUN_OTHER };
enum { DEPTH_LEVELS = 32 };

typedef struct {
  uint8_t quote;
  bool triple;
  bool cut_name;
  uint8_t mode;
} Literal;

static bool consume_closing(TSLexer *lexer, const Literal *literal) {
  const unsigned width = literal->triple ? 3 : 1;
  return consume_quotes(lexer, literal->quote, width) == width;
}

typedef struct {
  uint32_t unmatched_gaps[DEPTH_LEVELS];
  unsigned gap_count;
  uint32_t line_opens;
  bool line_rejected;
  uint32_t field_remaining;
  Literal literal;
  bool in_pattern;
  PatternState pattern;
  bool extra_examined;
  bool implicit_join;
  enum LineTail line_tail;
  enum Next next;
} Scanner;

typedef struct {
  unsigned count;
  char text[sizeof("False")];
  bool ascii;
} Word;

static bool number_start(int32_t first, int32_t second) {
  return digit(first) || (first == '.' && digit(second));
}
static bool letter(int32_t c) {
  return ascii_alpha(c) || c == '_';
}
static bool word_start(int32_t c) {
  return letter(c) || (c > 0x7f && c != 0xfeff && !invalid_encoding(c));
}
static bool value_start(int32_t c, bool number) {
  return number ||
    quote(c) ||
    word_start(c) ||
    c == '{' ||
    c == '[' ||
    c == '(' ||
    c == '+' ||
    c == '-';
}
static bool literal_boundary(int32_t c) {
  return space(c) ||
    quote(c) ||
    c == 0xfeff ||
    c == '{' ||
    c == '}' ||
    c == '[' ||
    c == ']' ||
    c == '(' ||
    c == ')' ||
    c == ':' ||
    c == ',' ||
    c == '#' ||
    c == '+' ||
    c == '-' ||
    c == '\\' ||
    bad_character(c);
}
static bool unexpected_character(int32_t c) {
  return (!literal_boundary(c) || c == 0xfeff) && !digit(c) && !word_start(c);
}
static bool
emit_character(TSLexer *lexer, const bool *valid, enum Token token) {
  advance(lexer);
  lexer->mark_end(lexer);
  return emit(lexer, valid, token);
}

static Word read_word(TSLexer *lexer) {
  Word word = {.ascii = letter(lexer->lookahead)};
  for (; !literal_boundary(lexer->lookahead); word.count++) {
    if (word.count + 1 < sizeof(word.text) && lexer->lookahead < 128)
      word.text[word.count] = (char)lexer->lookahead;
    word.ascii =
      word.ascii && (letter(lexer->lookahead) || digit(lexer->lookahead));
    advance(lexer);
  }
  return word;
}

static bool raw_pair(const Word *word, char partner) {
  const int first = word->text[0] | 32;
  const int second = word->text[1] | 32;
  return word->count == 2 &&
    ((first == 'r' && second == partner) ||
      (second == 'r' && first == partner));
}

static bool format_brace(const Literal *literal, int32_t c) {
  return (literal->mode & STRING_FORMAT) && (c == '{' || c == '}');
}

static bool closes_cut_name(Literal *literal, int32_t brace) {
  const bool closes = literal->cut_name && brace == '}';
  literal->cut_name = false;
  return closes;
}

static uint8_t prefix_mode(const Word *word) {
  if (word->count == 1) {
    switch (word->text[0] | 32) {
      case 'u':
        return STRING_ESCAPED;
      case 'r':
        return STRING_RAW;
      case 'b':
        return STRING_BYTES;
      case 'f':
        return STRING_FORMAT;
      case 't':
        return STRING_TEMPLATE | STRING_FORMAT;
    }
  }
  if (raw_pair(word, 'b')) return STRING_RAW | STRING_BYTES;
  if (raw_pair(word, 'f')) return STRING_RAW | STRING_FORMAT;
  if (raw_pair(word, 't')) return STRING_RAW | STRING_TEMPLATE | STRING_FORMAT;
  return STRING_OPAQUE;
}

static bool starts_literal(const Word *word, TSLexer *lexer) {
  return (word->ascii && quote(lexer->lookahead)) ||
    (lexer->eof(lexer) && prefix_mode(word) != STRING_OPAQUE);
}

static enum Next
examine_next_token(TSLexer *lexer, bool implicit_join, bool string_end) {
  if (!skip_layout(lexer, implicit_join)) return NEXT_OTHER;
  if (lexer->eof(lexer)) return NEXT_OTHER;
  const int32_t first = lexer->lookahead;
  if (bad_character(first) || first == '(') return NEXT_SIGNED_PART;
  if (quote(first)) return NEXT_LITERAL;
  const Word word = read_word(lexer);
  if (starts_literal(&word, lexer)) return NEXT_LITERAL;
  if (string_end && word.ascii && lexer->eof(lexer)) return NEXT_EOF_JOIN;
  return word_start(first) || number_start(first, word.text[1])
    ? NEXT_SIGNED_PART
    : NEXT_OTHER;
}

static bool emit_examining_next(
  Scanner *scanner,
  TSLexer *lexer,
  const bool *valid,
  enum Token token
) {
  scanner->next = examine_next_token(lexer, scanner->implicit_join, false);
  return emit(lexer, valid, token);
}

static enum RunEnd bad_run_end(TSLexer *lexer) {
  for (;;) {
    skip_layout(lexer, true);
    const int32_t c = lexer->lookahead;
    if (lexer->eof(lexer)) return RUN_EOF;
    if (!bad_character(c) && !unexpected_character(c))
      return c == ':' ? RUN_COLON : RUN_OTHER;
    advance(lexer);
  }
}

static enum Token bad_character_token(int32_t c) {
  if (c == 0) return INVALID_CHARACTER;
  return invalid_encoding(c) ? INVALID_ENCODING : ERROR_SENTINEL;
}

static bool scan_bad_character(
  Scanner *scanner,
  TSLexer *lexer,
  const bool *valid,
  bool bad_source
) {
  const enum Token token = bad_character_token(lexer->lookahead);
  if (lexer->eof(lexer) || !valid[token]) return false;
  do advance(lexer);
  while (!lexer->eof(lexer) && bad_character_token(lexer->lookahead) == token);
  lexer->mark_end(lexer);
  return bad_source ? emit_examining_next(scanner, lexer, valid, token)
                    : emit(lexer, valid, token);
}

static enum Token escape_failure(TSLexer *lexer) {
  if (lexer->eof(lexer)) return INCOMPLETE_ESCAPE;
  if (bad_character(lexer->lookahead)) return ESCAPE_FRAGMENT;
  return INVALID_ESCAPE;
}

static enum Token
scan_hex_escape(TSLexer *lexer, int32_t kind, int32_t *decoded, bool split) {
  const unsigned count = hex_escape_width(kind);
  uint32_t value = 0;
  unsigned consumed = 0;
  advance(lexer);
  if (split) lexer->mark_end(lexer);
  for (; consumed < count && hex(lexer->lookahead) >= 0; consumed++) {
    value = value * 16 + (uint32_t)hex(lexer->lookahead);
    advance(lexer);
  }
  const bool overflow = ((uint64_t)value << 4 * (count - consumed)) > 0x10ffff;
  if (consumed < count)
    return overflow ? INVALID_ESCAPE : escape_failure(lexer);
  if (overflow) return INVALID_UNICODE_ESCAPE;
  if (decoded) *decoded = (int32_t)value;
  return SIMPLE_ESCAPE;
}

static int32_t expansion_name(const char *name) {
  for (
    size_t i = 0; i < sizeof(expansion_names) / sizeof(*expansion_names); i++
  )
    if (!strcmp(name, expansion_names[i].name))
      return expansion_names[i].code_point;
  return '\\';
}

static enum Token
scan_name(Literal *literal, TSLexer *lexer, bool mark, int32_t *decoded) {
  bool empty = true;
  char name[sizeof(expansion_names[0].name)];
  size_t length = 0;
  literal->cut_name = false;
  advance(lexer);
  for (;;) {
    if (mark) lexer->mark_end(lexer);
    const int32_t c = lexer->lookahead;
    if (c == '}') {
      advance(lexer);
      if (mark) lexer->mark_end(lexer);
      if (decoded) {
        name[length] = '\0';
        *decoded = expansion_name(name);
      }
      return empty ? INVALID_ESCAPE : SIMPLE_ESCAPE;
    }
    if (
      bad_character(c) ||
      format_brace(literal, c) ||
      (!literal->triple && newline(c))
    ) {
      literal->cut_name = bad_character(c);
      return escape_failure(lexer);
    }
    if (c > 127 || length == sizeof(name) - 1) decoded = NULL;
    else name[length++] = (char)(c >= 'a' && c <= 'z' ? c - 32 : c);
    if (c == literal->quote) {
      if (consume_closing(lexer, literal)) return STRING_END;
    } else {
      advance(lexer);
      if (
        c == '\\' &&
        lexer->lookahead != '}' &&
        !format_brace(literal, lexer->lookahead) &&
        !bad_character(lexer->lookahead)
      )
        consume_character(lexer);
    }
    empty = false;
  }
}

enum EscapeMode { DECODE_ESCAPE, FIELD_ESCAPE, STRING_ESCAPE };
static enum Token read_escape(
  Literal *literal,
  TSLexer *lexer,
  enum EscapeMode mode,
  int32_t *decoded
) {
  const bool mark = mode != DECODE_ESCAPE;
  const bool split = mode == STRING_ESCAPE;
  if (split) lexer->mark_end(lexer);
  advance(lexer);
  const int32_t kind = lexer->lookahead;
  const bool raw = literal->mode & STRING_RAW;
  const bool bytes = literal->mode & STRING_BYTES;
  enum Token token = raw ? RAW_ESCAPE : SIMPLE_ESCAPE;
  if (high_surrogate(kind)) {
    if (mark) lexer->mark_end(lexer);
    const int32_t scalar = take_scalar(lexer);
    if (scalar < 0 || bytes) return ESCAPE_FRAGMENT;
    if (decoded && !raw) *decoded = control_value(scalar);
  } else if (bad_character(kind)) {
    token = escape_failure(lexer);
  } else if (bytes && kind > 0x7f) {
    token = ESCAPE_FRAGMENT;
  } else if (format_brace(literal, kind)) {
    token = STRING_CONTENT;
  } else if (raw) {
    if (decoded && newline(kind)) *decoded = '\n';
    if (decoded && kind == ')') *decoded = ')';
    consume_character(lexer);
  } else if (kind == 'x' || (!bytes && (kind == 'u' || kind == 'U'))) {
    token = scan_hex_escape(lexer, kind, decoded, split);
    if (bytes && token == INVALID_ESCAPE && lexer->lookahead > 0x7f)
      token = ESCAPE_FRAGMENT;
    if (split && token == SIMPLE_ESCAPE)
      return kind == 'x' ? STRING_X : kind == 'u' ? STRING_U : STRING_UPPER_U;
  } else if (!bytes && kind == 'N') {
    advance(lexer);
    if (lexer->lookahead == '{') {
      token = scan_name(literal, lexer, mark && !split, decoded);
      if (!split) return token;
      if (token == SIMPLE_ESCAPE) return STRING_NAMED_ESCAPE;
      if (token == STRING_END) return STRING_NAME_ERROR;
    } else token = escape_failure(lexer);
  } else if (octal(kind)) {
    if (split) {
      lexer->mark_end(lexer);
      return STRING_OCTAL;
    }
    int32_t value = 0;
    for (unsigned i = 0; i < 3 && octal(lexer->lookahead); i++) {
      value = value * 8 + lexer->lookahead - '0';
      advance(lexer);
    }
    if (decoded) *decoded = value;
  } else {
    if (decoded) {
      if (newline(kind)) *decoded = HOST_CONTINUATION;
      else if (kind == ')') *decoded = ')';
      else *decoded = control_value(kind);
    }
    consume_character(lexer);
  }
  if (mark) lexer->mark_end(lexer);
  return token;
}

static bool end_string(
  Scanner *scanner,
  TSLexer *lexer,
  const bool *valid,
  enum Token token
) {
  lexer->mark_end(lexer);
  scanner->literal = (Literal){0};
  scanner->in_pattern = false;
  scanner->next = examine_next_token(lexer, scanner->implicit_join, true);
  return emit(lexer, valid, token);
}

static bool expansion_marker(int32_t c) {
  return c == '<' || c == '>' || c == '^';
}

static bool
skip_field_string(TSLexer *lexer, int32_t delimiter, unsigned width) {
  while (!lexer->eof(lexer)) {
    if (lexer->lookahead == delimiter) {
      if (consume_quotes(lexer, delimiter, width) == width) return true;
    } else {
      if (width == 1 && newline(lexer->lookahead)) return false;
      if (lexer->lookahead == '\\') {
        advance(lexer);
        if (lexer->eof(lexer)) return false;
      }
      consume_character(lexer);
    }
  }
  return false;
}

enum FieldPart { FIELD_EXPRESSION, FIELD_GROUP, FIELD_SPEC, FIELD_STRING };
enum { FIELD_NESTING = 3 };

typedef struct {
  enum FieldPart part;
  Literal literal;
  char closing;
  unsigned depth;
  bool has_expression;
  bool converted;
  bool has_nested;
} FieldFrame;

typedef struct {
  FieldFrame *frames;
  size_t size;
  size_t capacity;
  bool invalid;
  bool exhausted;
} FieldStack;

static bool push_field(FieldStack *stack, FieldFrame frame) {
  if (stack->size == stack->capacity) {
    const size_t capacity = stack->capacity ? 2 * stack->capacity : 8;
    FieldFrame *frames = stack->capacity > SIZE_MAX / (2 * sizeof(frame))
      ? NULL
      : ts_realloc(stack->frames, capacity * sizeof(frame));
    stack->exhausted = !frames;
    if (stack->exhausted) return false;
    stack->frames = frames;
    stack->capacity = capacity;
  }
  stack->frames[stack->size++] = frame;
  return true;
}

static FieldStack open_field(Literal literal) {
  FieldStack stack = {0};
  const FieldFrame field = {
    .part = FIELD_EXPRESSION,
    .literal = literal,
    .depth = 1,
  };
  push_field(&stack, field);
  return stack;
}

static bool read_field_text(FieldStack *stack, TSLexer *lexer) {
  FieldFrame *frame = &stack->frames[stack->size - 1];
  Literal *literal = &frame->literal;
  const int32_t c = lexer->lookahead;
  if (!literal->triple && newline(c)) return false;
  bool closed = false;
  if (c == '\\') {
    const enum Token escape = read_escape(literal, lexer, FIELD_ESCAPE, NULL);
    closed = escape == STRING_END;
    if (closed || escape == INVALID_ESCAPE || escape == INVALID_UNICODE_ESCAPE)
      stack->invalid = true;
  } else if (c == literal->quote) {
    closed = consume_closing(lexer, literal);
  } else {
    advance(lexer);
  }
  if (closed) {
    if (frame->part == FIELD_SPEC) {
      stack->invalid = true;
      return false;
    }
    stack->size--;
    return true;
  }
  if ((c != '{' && c != '}') || closes_cut_name(literal, c)) return true;
  const bool doubles =
    frame->part == FIELD_STRING || (c == '{' && frame->has_nested);
  if (doubles && lexer->lookahead == c) {
    advance(lexer);
  } else if (c == '{') {
    const FieldFrame field = {
      .part = FIELD_EXPRESSION,
      .literal = *literal,
      .depth = frame->depth + 1,
    };
    frame->has_nested = true;
    if (field.depth > FIELD_NESTING) stack->invalid = true;
    return push_field(stack, field);
  } else if (frame->part == FIELD_SPEC) {
    stack->size--;
  } else if (!lexer->eof(lexer)) {
    stack->invalid = true;
  }
  return true;
}

static bool read_field_word(FieldStack *stack, TSLexer *lexer) {
  Word word = {0};
  while (word_start(lexer->lookahead) || digit(lexer->lookahead)) {
    if (word.count < 2 && lexer->lookahead < 128)
      word.text[word.count] = (char)lexer->lookahead;
    word.count++;
    advance(lexer);
  }
  const uint8_t mode = prefix_mode(&word);
  if (!(mode & STRING_FORMAT) || !quote(lexer->lookahead)) return true;
  const int32_t delimiter = lexer->lookahead;
  const unsigned width = consume_quotes(lexer, delimiter, 3);
  const FieldFrame string = {
    .part = FIELD_STRING,
    .literal = {
      .quote = (uint8_t)delimiter,
      .triple = width == 3,
      .mode = mode,
    },
  };
  return width == 2 || push_field(stack, string);
}

static bool read_field_code(FieldStack *stack, TSLexer *lexer) {
  FieldFrame *frame = &stack->frames[stack->size - 1];
  const int32_t c = lexer->lookahead;
  if (word_start(c) || quote(c)) {
    if (frame->converted) stack->invalid = true;
    frame->has_expression = true;
    if (word_start(c)) return read_field_word(stack, lexer);
    const unsigned width = consume_quotes(lexer, c, 3);
    const Literal *literal = &stack->frames->literal;
    const bool closing =
      c == literal->quote && (width == 3 || !literal->triple);
    if (closing && frame->converted) return false;
    if (width == 2 || skip_field_string(lexer, c, width)) return true;
    if (lexer->eof(lexer) && (!closing || !stack->invalid))
      lexer->mark_end(lexer);
    return false;
  }
  advance(lexer);
  if (space(c)) return true;
  if (c == '#') {
    skip_extra(lexer, c);
    return true;
  }
  if (
    c == '\\' && (newline(lexer->lookahead) || bad_character(lexer->lookahead))
  )
    return true;
  if (frame->part == FIELD_EXPRESSION && (c == '}' || c == ':')) {
    if (!frame->has_expression) stack->invalid = true;
    if (c == ':') frame->part = FIELD_SPEC;
    else stack->size--;
    return true;
  }
  if (frame->part == FIELD_EXPRESSION && (c == '=' || c == '!')) {
    const bool interrupted = bad_character(lexer->lookahead);
    skip_bad_characters(lexer);
    if (lexer->lookahead != '=') {
      if (!frame->has_expression && !lexer->eof(lexer)) stack->invalid = true;
      if (c == '!') {
        if (frame->converted) stack->invalid = true;
        frame->converted = true;
        if (
          lexer->lookahead == 'a' ||
          lexer->lookahead == 'r' ||
          lexer->lookahead == 's'
        )
          advance(lexer);
        else if (!interrupted) stack->invalid = true;
        return true;
      }
    }
  }
  if (frame->converted) stack->invalid = true;
  frame->has_expression = true;
  if (c == '(' || c == '[' || c == '{') {
    const FieldFrame group = {
      .part = FIELD_GROUP,
      .closing = c == '(' ? ')'
        : c == '['        ? ']'
                          : '}',
    };
    return push_field(stack, group);
  } else if (c == ')' || c == ']' || c == '}') {
    if (c != frame->closing) stack->invalid = true;
    if (frame->part == FIELD_GROUP) stack->size--;
  }
  return true;
}

// Count only marked input because quote probes can overshoot the literal.
typedef struct {
  TSLexer lexer;
  TSLexer *source;
  uint32_t offset;
  uint32_t remaining;
  bool damaged;
  bool split;
  bool eof;
} FieldInput;

static void field_next(FieldInput *input) {
  input->eof = input->source->eof(input->source);
  input->lexer.lookahead = input->eof ? 0 : take_scalar(input->source);
}

static void field_advance(TSLexer *lexer, bool skip) {
  (void)skip;
  FieldInput *input = (FieldInput *)lexer;
  if (bad_character(lexer->lookahead)) input->damaged = true;
  input->offset++;
  field_next(input);
}

static bool field_eof(const TSLexer *lexer) {
  return ((const FieldInput *)lexer)->eof;
}

static void field_mark(TSLexer *lexer) {
  FieldInput *input = (FieldInput *)lexer;
  input->remaining = input->offset;
  input->split = input->damaged;
}

static enum Token read_field_body(FieldStack *stack, TSLexer *lexer) {
  while (stack->size && !lexer->eof(lexer)) {
    FieldFrame *frame = &stack->frames[stack->size - 1];
    if (bad_character(lexer->lookahead)) {
      frame->has_expression = true;
      skip_bad_characters(lexer);
    } else {
      const bool text =
        frame->part == FIELD_SPEC || frame->part == FIELD_STRING;
      if (!(text ? read_field_text(stack, lexer)
                 : read_field_code(stack, lexer)))
        break;
    }
    lexer->mark_end(lexer);
  }
  if (stack->exhausted) return ERROR_SENTINEL;
  if (stack->invalid) return INVALID_FORMAT_FIELD;
  if (!stack->size) return FIELD_OPEN;
  return lexer->eof(lexer) ? INCOMPLETE_FORMAT_FIELD : INVALID_FORMAT_FIELD;
}

static enum Token read_format_brace(Scanner *scanner, TSLexer *lexer) {
  const int32_t opening = lexer->lookahead;
  advance(lexer);
  lexer->mark_end(lexer);
  if (lexer->lookahead == opening) {
    advance(lexer);
    lexer->mark_end(lexer);
    return STRING_CONTENT;
  }
  if (opening == '}')
    return lexer->eof(lexer) ? INCOMPLETE_FORMAT_FIELD : INVALID_FORMAT_FIELD;

  FieldStack stack = open_field(scanner->literal);
  FieldInput input = {
    .lexer =
      {.advance = field_advance, .mark_end = field_mark, .eof = field_eof},
    .source = lexer,
  };
  field_next(&input);
  const enum Token result = read_field_body(&stack, &input.lexer);
  ts_free(stack.frames);
  if (result == ERROR_SENTINEL || (!input.split && result == FIELD_OPEN))
    return result;
  scanner->field_remaining = input.remaining;
  if (!input.split) return result;
  if (result == FIELD_OPEN) return SPLIT_FIELD;
  return result == INCOMPLETE_FORMAT_FIELD ? INCOMPLETE_SPLIT_FIELD
                                           : INVALID_SPLIT_FIELD;
}

static bool
scan_field_part(Scanner *scanner, TSLexer *lexer, const bool *valid) {
  enum Token part = FIELD_TEXT;
  uint32_t length = 0;
  while (length < scanner->field_remaining && !lexer->eof(lexer)) {
    int32_t c = take_scalar(lexer);
    enum Token token = bad_character(c) ? bad_character_token(c) : FIELD_TEXT;
    if (length && token != part) break;
    part = token;
    length++;
    lexer->mark_end(lexer);
  }
  if (!length) return false;
  scanner->field_remaining -= length;
  return emit(lexer, valid, part);
}

// Whether only layout separates a `=` from the conversion, spec or close.
static bool debug_specifier(TSLexer *lexer) {
  for (;;) {
    while (space(lexer->lookahead)) advance(lexer);
    const int32_t c = lexer->lookahead;
    if (c == ':' || c == '}') return true;
    if (c != '!' && !extra_start(c)) return false;
    advance(lexer);
    if (c == '!') {
      if (lexer->lookahead != '=') return true;
      advance(lexer);
      return false;
    }
    if (c == '\\' && !newline(lexer->lookahead)) return false;
    skip_extra(lexer, c);
  }
}

static bool scan_field_expression(TSLexer *lexer, Literal literal) {
  FieldStack stack = open_field(literal);
  bool content = false;
  while (stack.size && !lexer->eof(lexer)) {
    const int32_t c = lexer->lookahead;
    if (stack.size == 1) {
      if (c == ':' || c == '}') break;
      if (c == '!' || c == '=' || c == '<' || c == '>') {
        advance(lexer);
        if (lexer->lookahead == '=') advance(lexer);
        else if (c == '!') break;
        else if (c == '=' && content && debug_specifier(lexer)) break;
        lexer->mark_end(lexer);
        content = true;
        continue;
      }
    }
    enum FieldPart part = stack.frames[stack.size - 1].part;
    bool text = part == FIELD_SPEC || part == FIELD_STRING;
    if (!(text ? read_field_text(&stack, lexer)
               : read_field_code(&stack, lexer)))
      break;
    if (stack.size > 1 || !space(c)) {
      lexer->mark_end(lexer);
      content = true;
    }
  }
  ts_free(stack.frames);
  return content && !stack.exhausted;
}

static bool
scan_extra_start(Scanner *scanner, TSLexer *lexer, const bool *valid) {
  int32_t first = lexer->lookahead;
  const enum Token token =
    first == '#' ? COMMENT_START : LINE_CONTINUATION_START;
  advance(lexer);
  lexer->mark_end(lexer);
  if (!scanner->extra_examined) {
    for (;;) {
      skip_extra(lexer, first);
      first = lexer->lookahead;
      if (!extra_start(first)) break;
      advance(lexer);
    }
    while (space(lexer->lookahead)) advance(lexer);
  }
  scanner->extra_examined = false;
  return emit(lexer, valid, token);
}

static bool
scan_valid_field(Scanner *scanner, TSLexer *lexer, const bool *valid) {
  const int32_t c = lexer->lookahead;
  if (valid[FORMAT_TEXT]) {
    if (c == '}') return emit_character(lexer, valid, FIELD_CLOSE);
    if (c == '{') {
      advance(lexer);
      lexer->mark_end(lexer);
      if (valid[FIELD_ESCAPED_BRACE] && lexer->lookahead == '{')
        return emit_character(lexer, valid, FIELD_ESCAPED_BRACE);
      return emit(lexer, valid, FIELD_OPEN);
    }
    if (c == '\\') {
      enum Token token =
        read_escape(&scanner->literal, lexer, STRING_ESCAPE, NULL);
      return emit(lexer, valid, token == STRING_CONTENT ? FORMAT_TEXT : token);
    }
    do advance(lexer);
    while (
      !lexer->eof(lexer) &&
      lexer->lookahead != '{' &&
      lexer->lookahead != '}' &&
      lexer->lookahead != '\\'
    );
    lexer->mark_end(lexer);
    return emit(lexer, valid, FORMAT_TEXT);
  }
  if (space(c)) {
    mark_spaces(lexer);
    return emit(lexer, valid, LAYOUT);
  }
  if (valid[FORMAT_EXPRESSION])
    return scan_field_expression(lexer, scanner->literal) &&
      emit(lexer, valid, FORMAT_EXPRESSION);
  if (valid[CONVERSION_NAME])
    return emit_character(lexer, valid, CONVERSION_NAME);
  if (c == '=') return emit_character(lexer, valid, FIELD_DEBUG);
  if (c == '!') return emit_character(lexer, valid, FIELD_CONVERSION);
  if (c == ':') return emit_character(lexer, valid, FIELD_COLON);
  if (c == '}') return emit_character(lexer, valid, FIELD_CLOSE);
  return extra_start(c) && scan_extra_start(scanner, lexer, valid);
}

static enum Token read_opening(TSLexer *lexer) {
  const int32_t first = lexer->lookahead;
  advance(lexer);
  lexer->mark_end(lexer);
  if (lexer->lookahead == '!') advance(lexer);
  if (lexer->lookahead == '@') advance(lexer);
  if (lexer->lookahead != '(') return STRING_CONTENT;
  advance(lexer);
  return first == '<' ? EARLY : first == '>' ? LATE : LATELATE;
}

static void consume_open(Scanner *scanner) {
  if (scanner->line_opens) scanner->line_opens--;
  if (
    scanner->gap_count && --scanner->unmatched_gaps[scanner->gap_count - 1] == 0
  )
    scanner->gap_count--;
}

static unsigned depth_level(uint32_t depth) {
  unsigned level = 0;
  while (depth >>= 1) level++;
  return level;
}

static bool complete_expansion(Scanner *scanner, TSLexer *lexer, bool in_body) {
  if (scanner->line_opens) return !scanner->line_rejected;
  Literal literal = scanner->literal;
  enum ExpansionLine line = LEADING;
  uint32_t checked = 0;
  uint32_t depth = 1;
  uint32_t opened = 1;
  uint32_t checkpoints[DEPTH_LEVELS];
  const uint32_t limit =
    scanner->gap_count ? scanner->unmatched_gaps[scanner->gap_count - 1] : 0;
  if (limit == 1) return false;
  while (!bad_character(lexer->lookahead) || high_surrogate(lexer->lookahead)) {
    const int32_t c = lexer->lookahead;
    int32_t value = c == '\r' ? '\n' : c;
    if (format_brace(&literal, c)) {
      advance(lexer);
      if (!closes_cut_name(&literal, c)) {
        if (lexer->lookahead != c) break;
        advance(lexer);
      }
    } else if (c == literal.quote) {
      if (consume_closing(lexer, &literal)) break;
    } else if (c == '\\') {
      const enum Token escape =
        read_escape(&literal, lexer, DECODE_ESCAPE, &value);
      if (escape == RAW_ESCAPE) line = CONTENT;
      if (
        escape != SIMPLE_ESCAPE &&
        escape != RAW_ESCAPE &&
        escape != STRING_CONTENT
      )
        break;
    } else {
      if (!literal.triple && newline(c)) break;
      if (take_scalar(lexer) < 0) break;
      if (c == '(') {
        if (++opened == limit) break;
        depth++;
        if ((depth & (depth - 1)) == 0)
          checkpoints[depth_level(depth)] = opened;
      }
    }
    if (!checked) {
      line = expansion_line(line, value);
      if (line == REJECTED) {
        scanner->line_opens = opened - 1;
        scanner->line_rejected = true;
        return false;
      }
      if (line == PASSED) checked = opened;
    }
    if ((in_body && checked) || (c == ')' && --depth == 0)) {
      scanner->line_opens = checked;
      scanner->line_rejected = false;
      return true;
    }
  }
  // Power-of-two checkpoints halve the depth of subsequent probes.
  if (depth >= 2 && scanner->gap_count < DEPTH_LEVELS) {
    const uint32_t gap = checkpoints[depth_level(depth)];
    if (limit) scanner->unmatched_gaps[scanner->gap_count - 1] -= gap;
    scanner->unmatched_gaps[scanner->gap_count++] = gap;
  }
  return false;
}

static bool non_ascii_start(int32_t c) {
  return c > 0x7f && (!invalid_encoding(c) || high_surrogate(c));
}

static bool scan_string(Scanner *scanner, TSLexer *lexer, const bool *valid) {
  Literal *literal = &scanner->literal;
  if (valid[UNICODE_CHARACTER_NAME]) {
    if (lexer->eof(lexer) || lexer->lookahead == '}') return false;
    do advance(lexer);
    while (!lexer->eof(lexer) && lexer->lookahead != '}');
    lexer->mark_end(lexer);
    return emit(lexer, valid, UNICODE_CHARACTER_NAME);
  }
  if (scanner->field_remaining) return scan_field_part(scanner, lexer, valid);
  if (
    valid[FORMAT_EXPRESSION] ||
    valid[FIELD_CLOSE] ||
    valid[CONVERSION_NAME] ||
    valid[FIELD_COLON] ||
    valid[FIELD_CONVERSION] ||
    valid[FIELD_DEBUG] ||
    valid[FORMAT_TEXT]
  )
    return !lexer->eof(lexer) && scan_valid_field(scanner, lexer, valid);
  if (valid[FIELD_END]) {
    lexer->mark_end(lexer);
    return emit(lexer, valid, FIELD_END);
  }
  if (lexer->eof(lexer))
    return end_string(scanner, lexer, valid, EOF_STRING_CLOSE);
  if (!literal->triple && newline(lexer->lookahead))
    return end_string(scanner, lexer, valid, MISSING_STRING_CLOSE);
  const bool name = valid[NAME_TEXT];
  const enum Token text = name ? NAME_TEXT : STRING_CONTENT;
  const bool bytes = literal->mode & STRING_BYTES;
  if (
    invalid_encoding(lexer->lookahead) ||
    (bytes && non_ascii_start(lexer->lookahead))
  ) {
    bool marked = false;
    do {
      if (take_scalar(lexer) < 0) {
        if (marked) break;
        return emit_decode_failures(lexer, valid);
      }
      lexer->mark_end(lexer);
      marked = true;
    } while (bytes && non_ascii_start(lexer->lookahead));
    return emit(lexer, valid, bytes ? NON_ASCII_IN_BYTES : text);
  }
  if (scan_bad_character(scanner, lexer, valid, false)) return true;
  if (lexer->lookahead == '\\' && literal->mode != STRING_OPAQUE) {
    const enum Token escape = read_escape(
      literal,
      lexer,
      valid[STRING_NAMED_ESCAPE] || valid[STRING_X] || valid[STRING_OCTAL]
        ? STRING_ESCAPE
        : FIELD_ESCAPE,
      NULL
    );
    return emit(
      lexer,
      valid,
      escape == STRING_CONTENT ? text
        : escape == STRING_END ? INVALID_ESCAPE
                               : escape
    );
  }

  const bool expansions = valid[EARLY];
  const bool in_body = valid[BODY_PAREN];
  const int32_t first = lexer->lookahead;
  if (format_brace(literal, first)) {
    if (closes_cut_name(literal, first))
      return emit_character(lexer, valid, text);
    const enum Token part = read_format_brace(scanner, lexer);
    return emit(lexer, valid, part == STRING_CONTENT ? text : part);
  }
  if (first == ')' && (valid[INNER_CLOSE] || valid[EXPANSION_CLOSE]))
    return emit_character(
      lexer,
      valid,
      valid[INNER_CLOSE] ? INNER_CLOSE : EXPANSION_CLOSE
    );
  if (first == '!' && valid[COMMAND_MARKER])
    return emit_character(lexer, valid, COMMAND_MARKER);
  if (first == '@' && valid[LIST_MARKER])
    return emit_character(lexer, valid, LIST_MARKER);
  if (first == '(' && (valid[EXPANSION_OPEN] || in_body)) {
    consume_open(scanner);
    return emit_character(
      lexer,
      valid,
      valid[EXPANSION_OPEN] ? EXPANSION_OPEN : BODY_PAREN
    );
  }
  if (expansions && expansion_marker(first)) {
    enum Token opening = read_opening(lexer);
    if (
      opening != STRING_CONTENT && !complete_expansion(scanner, lexer, in_body)
    )
      opening = STRING_CONTENT;
    return emit(lexer, valid, opening);
  }
  if ((name || valid[TRAILING_SPACE]) && space(first)) {
    mark_spaces(lexer);
    if (valid[LEADING_SPACE]) return emit(lexer, valid, LEADING_SPACE);
    return emit(
      lexer,
      valid,
      valid[TRAILING_SPACE] && lexer->lookahead == ')' ? TRAILING_SPACE : text
    );
  }
  if (lexer->lookahead == literal->quote) {
    if (consume_closing(lexer, literal))
      return end_string(scanner, lexer, valid, STRING_END);
  } else {
    while (
      !bad_character(lexer->lookahead) &&
      lexer->lookahead != literal->quote &&
      (!bytes || lexer->lookahead <= 0x7f) &&
      (lexer->lookahead != '\\' || literal->mode == STRING_OPAQUE) &&
      (literal->triple || !newline(lexer->lookahead)) &&
      !(expansions && expansion_marker(lexer->lookahead)) &&
      !format_brace(literal, lexer->lookahead) &&
      !(in_body && (lexer->lookahead == '(' || lexer->lookahead == ')')) &&
      !(name && space(lexer->lookahead))
    ) {
      if (lexer->lookahead == '(') consume_open(scanner);
      const bool protects_next = lexer->lookahead == '\\';
      advance(lexer);
      if (protects_next && !bad_character(lexer->lookahead))
        consume_character(lexer);
    }
  }
  lexer->mark_end(lexer);
  return emit(lexer, valid, text);
}

static bool scan_comment(Scanner *scanner, TSLexer *lexer, const bool *valid) {
  if (lexer->eof(lexer) || newline(lexer->lookahead))
    return emit(lexer, valid, COMMENT_END);
  if (!lexer->lookahead && scan_bad_character(scanner, lexer, valid, false))
    return true;
  bool content = false;
  while (!newline(lexer->lookahead) && lexer->lookahead) {
    if (content && invalid_encoding(lexer->lookahead)) lexer->mark_end(lexer);
    if (take_scalar(lexer) < 0)
      return content ? emit(lexer, valid, COMMENT_CONTENT)
                     : emit_decode_failures(lexer, valid);
    content = true;
  }
  lexer->mark_end(lexer);
  return emit(lexer, valid, COMMENT_CONTENT);
}

static bool scan_line_continuation_end(
  Scanner *scanner,
  TSLexer *lexer,
  const bool *valid
) {
  if (scan_bad_character(scanner, lexer, valid, false)) return true;
  const bool joined = newline(lexer->lookahead);
  if (joined) {
    consume_character(lexer);
    if (scanner->line_tail == LINE_FIRST) scanner->line_tail = LINE_UNKNOWN;
  }
  lexer->mark_end(lexer);
  scanner->extra_examined = extra_start(lexer->lookahead);
  if (joined)
    return emit(
      lexer,
      valid,
      lexer->eof(lexer) ? TERMINAL_CONTINUATION_NEWLINE : LINE_CONTINUATION_END
    );
  scanner->line_tail = LINE_FREE;
  if (valid[LINE_CONTINUATION_RECOVERY_END])
    return emit(lexer, valid, LINE_CONTINUATION_RECOVERY_END);
  return emit(
    lexer,
    valid,
    lexer->eof(lexer) ? EOF_LINE_CONTINUATION_NEWLINE
                      : MISSING_LINE_CONTINUATION_NEWLINE
  );
}

static enum LineTail scan_line_tail(TSLexer *lexer) {
  while (lexer->lookahead == '\\') {
    advance(lexer);
    skip_bad_characters(lexer);
    if (!newline(lexer->lookahead))
      return lexer->eof(lexer) ? LINE_INCOMPLETE : LINE_CONTENT;
    consume_character(lexer);
    while (horizontal_space(lexer->lookahead)) advance(lexer);
  }
  if (lexer->eof(lexer)) return LINE_INCOMPLETE;
  return newline(lexer->lookahead) || lexer->lookahead == '#' ? LINE_FREE
                                                              : LINE_CONTENT;
}

static bool scan_layout(Scanner *scanner, TSLexer *lexer, const bool *valid) {
  if (!space(lexer->lookahead)) return false;
  if (scanner->implicit_join) {
    mark_spaces(lexer);
    return emit(lexer, valid, LAYOUT);
  }
  if (newline(lexer->lookahead)) {
    consume_character(lexer);
    lexer->mark_end(lexer);
    scanner->line_tail = LINE_UNKNOWN;
    return emit(lexer, valid, LAYOUT);
  }
  bool indented = false;
  bool initial_run = scanner->line_tail == LINE_FIRST;
  while (horizontal_space(lexer->lookahead)) {
    if (lexer->lookahead == '\f') {
      initial_run = false;
      indented = false;
    } else if (!initial_run) {
      indented = true;
    }
    advance(lexer);
  }
  lexer->mark_end(lexer);
  if (indented && valid[INVALID_INDENTATION]) {
    if (scanner->line_tail <= LINE_UNKNOWN)
      scanner->line_tail = scan_line_tail(lexer);
    if (scanner->line_tail == LINE_INCOMPLETE)
      return emit(lexer, valid, INCOMPLETE_INDENTATION);
    if (scanner->line_tail == LINE_CONTENT)
      return emit(lexer, valid, INVALID_INDENTATION);
  }
  return emit(lexer, valid, LAYOUT);
}

static bool root_value_continues(
  const Scanner *scanner,
  const TSLexer *lexer,
  const bool *valid
) {
  const int32_t first = lexer->lookahead;
  if (horizontal_space(first) || first == '\\') return true;
  if (valid[ADD] && first == '+') return true;
  if (valid[STRING_START] && scanner->next == NEXT_LITERAL) return true;
  if (valid[INTEGER_START] && scanner->next == NEXT_SIGNED_PART) return true;
  return valid[JOIN_DICTIONARY] &&
    (value_start(first, digit(first)) || unexpected_character(first));
}

static bool
scan_unexpected_token(Scanner *scanner, TSLexer *lexer, const bool *valid) {
  for (;;) {
    lexer->mark_end(lexer);
    const int32_t c = lexer->lookahead;
    if (!unexpected_character(c)) break;
    advance(lexer);
    if (number_start(c, lexer->lookahead)) break;
  }
  return emit_examining_next(scanner, lexer, valid, UNEXPECTED_TOKEN);
}

static bool scan_string_start(
  Scanner *scanner,
  TSLexer *lexer,
  const bool *valid,
  int32_t first
) {
  Literal *literal = &scanner->literal;
  advance(lexer);
  lexer->mark_end(lexer);
  literal->quote = (uint8_t)first;
  const unsigned width = 1 + consume_quotes(lexer, first, 2);
  literal->triple = width == 3;
  scanner->next = NEXT_OTHER;
  if (literal->triple) lexer->mark_end(lexer);
  if (valid[PATTERN_START]) {
    scanner->in_pattern = true;
    if (!pattern_extent(
          lexer,
          first,
          width,
          literal->mode == STRING_RAW,
          &scanner->pattern.remaining
        ))
      return false;
    return emit(lexer, valid, PATTERN_START);
  }
  if (
    valid[SOURCES_START] &&
    (literal->mode == STRING_ESCAPED || literal->mode == STRING_RAW) &&
    literal_word(lexer, first, width, "sources/")
  ) {
    skip_layout(lexer, true);
    if (lexer->lookahead == ':') {
      advance(lexer);
      skip_layout(lexer, true);
      if (lexer->lookahead == '[') return emit(lexer, valid, SOURCES_START);
    }
  }
  return emit(lexer, valid, STRING_START);
}

static enum Token bare_word_token(const Word *word, bool eof) {
  if (!word->ascii || word->count >= sizeof(word->text)) return INVALID_VALUE;
  if (strcmp(word->text, "True") == 0 || strcmp(word->text, "False") == 0)
    return BOOLEAN;
  if (
    eof &&
    (strncmp(word->text, "True", word->count) == 0 ||
      strncmp(word->text, "False", word->count) == 0)
  )
    return INCOMPLETE_VALUE;
  return INVALID_VALUE;
}

static bool scan_word(Scanner *scanner, TSLexer *lexer, const bool *valid) {
  const Word word = read_word(lexer);
  const uint8_t mode = prefix_mode(&word);
  enum Token prefix = STRING_PREFIX;
  if (mode == STRING_OPAQUE) prefix = INVALID_PREFIX;
  else if (mode & STRING_BYTES) prefix = BYTES_PREFIX;
  else if (mode & STRING_TEMPLATE) prefix = TEMPLATE_PREFIX;
  else if (mode == STRING_RAW && lexer->eof(lexer)) prefix = PENDING_RAW_PREFIX;
  const bool literal = starts_literal(&word, lexer);
  const enum Token token =
    literal ? prefix : bare_word_token(&word, lexer->eof(lexer));
  if (!valid[token]) {
    if (literal && lexer->eof(lexer)) scanner->next = NEXT_EOF_JOIN;
    return false;
  }
  if (literal) {
    scanner->literal.mode = mode;
    scanner->next = NEXT_OTHER;
  }
  lexer->mark_end(lexer);
  return emit(lexer, valid, token);
}

static bool scan_number(TSLexer *lexer, const bool *valid, bool plain) {
  const bool leading_zero = plain && lexer->lookahead == '0';
  int base = 10;
  bool has_digit = leading_zero;
  if (leading_zero) {
    advance(lexer);
    switch (lexer->lookahead) {
      case 'b':
      case 'B':
        base = 2;
        break;
      case 'o':
      case 'O':
        base = 8;
        break;
      case 'x':
      case 'X':
        base = 16;
        break;
    }
    if (base != 10) {
      has_digit = false;
      advance(lexer);
    }
  }
  bool separator = false;
  int32_t previous = 0;
  while (
    !literal_boundary(lexer->lookahead) ||
    (base == 10 &&
      (previous == 'e' || previous == 'E') &&
      (lexer->lookahead == '+' || lexer->lookahead == '-'))
  ) {
    previous = lexer->lookahead;
    if (previous == '_') {
      plain = plain && !separator;
      separator = true;
    } else {
      const int value = hex(previous);
      plain = plain &&
        value >= 0 &&
        value < base &&
        !(base == 10 && leading_zero && value != 0);
      has_digit = true;
      separator = false;
    }
    advance(lexer);
  }
  if (plain && has_digit && !separator)
    return emit(lexer, valid, INTEGER_START);
  lexer->mark_end(lexer);
  return emit(
    lexer,
    valid,
    plain && lexer->eof(lexer) ? INCOMPLETE_INTEGER : INVALID_INTEGER
  );
}

static enum Token stray_token(int32_t c) {
  switch (c) {
    case '}':
      return STRAY_DICTIONARY_CLOSE;
    case ']':
      return STRAY_LIST_CLOSE;
    case ')':
      return STRAY_PARENTHESIS_CLOSE;
    case ',':
      return STRAY_COMMA;
    case ':':
      return STRAY_COLON;
    default:
      return ERROR_SENTINEL;
  }
}

static bool scan_missing(
  const Scanner *scanner,
  TSLexer *lexer,
  const bool *valid,
  int32_t first,
  bool eof,
  bool number
) {
  // Reusing the string can change the valid tokens at the join.
  const bool join = scanner->next == NEXT_EOF_JOIN;
  const bool starts_value = value_start(first, number);
  const bool operand = valid[INVALID_VALUE] &&
    (first == '(' || (starts_value && valid[STRING_START]));
  const enum Token colon = eof || join ? EOF_COLON : MISSING_COLON;
  if (valid[colon] && !operand) return emit(lexer, valid, colon);
  const enum Token digits = eof || join ? EOF_DIGITS : MISSING_DIGITS;
  if (valid[digits] && first != '+' && first != '-' && first != '(')
    return emit(lexer, valid, digits);
  if (eof) {
    const enum Token candidates[] = {
      EOF_STRING_OPEN,
      ITEMS_END,
      EOF_DICTIONARY,
      EOF_VALUE,
      EOF_DICTIONARY_CLOSE,
      EOF_LIST_CLOSE,
      EOF_PARENTHESIS_CLOSE,
    };
    for (unsigned i = 0; i < sizeof(candidates) / sizeof(candidates[0]); i++)
      if (emit(lexer, valid, candidates[i])) return true;
    return false;
  }
  const enum Token stray = stray_token(first);
  if (valid[stray]) return emit_character(lexer, valid, stray);
  const bool closes = first == '}' || first == ']' || first == ')';
  return (stray != ERROR_SENTINEL && emit(lexer, valid, MISSING_VALUE)) ||
    (closes && emit(lexer, valid, ITEMS_END)) ||
    (first == ':' && emit(lexer, valid, MISSING_KEY)) ||
    (closes && first != '}' && emit(lexer, valid, MISSING_DICTIONARY_CLOSE)) ||
    (closes && first != ']' && emit(lexer, valid, MISSING_LIST_CLOSE)) ||
    (first != ')' &&
      !operand &&
      emit(
        lexer,
        valid,
        join ? EOF_PARENTHESIS_CLOSE : MISSING_PARENTHESIS_CLOSE
      )) ||
    ((first == ':' || (starts_value && !operand)) &&
      emit(lexer, valid, join ? EOF_COMMA : MISSING_COMMA));
}

enum StateFlags {
  IN_PATTERN = 1,
  CHECKED_OPENS = 2,
  REJECTED_OPENS = 4,
  IN_SPLIT_FIELD = 8
};
enum { STATE_HEADER = 9 };

void *tree_sitter_gyp_external_scanner_create(void) {
  return ts_calloc(1, sizeof(Scanner));
}
void tree_sitter_gyp_external_scanner_destroy(void *payload) {
  ts_free(payload);
}
unsigned
tree_sitter_gyp_external_scanner_serialize(void *payload, char *buffer) {
  const Scanner *scanner = payload;
  if (!scanner) return 0;
  memcpy(buffer, &scanner->literal, sizeof(Literal));
  buffer[4] = 0;
  buffer[5] = (char)scanner->extra_examined;
  buffer[6] = (char)scanner->implicit_join;
  buffer[7] = (char)scanner->line_tail;
  buffer[8] = (char)scanner->next;
  unsigned offset = STATE_HEADER;
  if (scanner->in_pattern) {
    buffer[4] = IN_PATTERN;
    memcpy(buffer + offset, &scanner->pattern, sizeof(PatternState));
    offset += sizeof(PatternState);
  } else if (scanner->line_opens) {
    buffer[4] = CHECKED_OPENS;
    if (scanner->line_rejected) buffer[4] |= REJECTED_OPENS;
    memcpy(buffer + offset, &scanner->line_opens, sizeof(uint32_t));
    offset += sizeof(uint32_t);
  } else if (scanner->field_remaining) {
    buffer[4] = IN_SPLIT_FIELD;
    memcpy(buffer + offset, &scanner->field_remaining, sizeof(uint32_t));
    offset += sizeof(uint32_t);
  }
  const unsigned gaps = scanner->gap_count * sizeof(uint32_t);
  memcpy(buffer + offset, scanner->unmatched_gaps, gaps);
  return offset + gaps;
}
void tree_sitter_gyp_external_scanner_deserialize(
  void *payload,
  const char *buffer,
  unsigned length
) {
  Scanner *scanner = payload;
  if (!scanner) return;
  *scanner = (Scanner){0};
  if (!length) return;
  memcpy(&scanner->literal, buffer, sizeof(Literal));
  scanner->extra_examined = buffer[5] != 0;
  scanner->implicit_join = buffer[6] != 0;
  scanner->line_tail = (enum LineTail)buffer[7];
  scanner->next = (enum Next)buffer[8];
  unsigned offset = STATE_HEADER;
  if (buffer[4] & IN_PATTERN) {
    scanner->in_pattern = true;
    memcpy(&scanner->pattern, buffer + offset, sizeof(PatternState));
    offset += sizeof(PatternState);
  } else if (buffer[4] & CHECKED_OPENS) {
    scanner->line_rejected = (buffer[4] & REJECTED_OPENS) != 0;
    memcpy(&scanner->line_opens, buffer + offset, sizeof(uint32_t));
    offset += sizeof(uint32_t);
  } else if (buffer[4] & IN_SPLIT_FIELD) {
    memcpy(&scanner->field_remaining, buffer + offset, sizeof(uint32_t));
    offset += sizeof(uint32_t);
  }
  scanner->gap_count = (length - offset) / sizeof(uint32_t);
  memcpy(scanner->unmatched_gaps, buffer + offset, length - offset);
}

bool tree_sitter_gyp_external_scanner_scan(
  void *payload,
  TSLexer *lexer,
  const bool *valid
) {
  Scanner *scanner = payload;
  if (!scanner || valid[ERROR_SENTINEL]) return false;
  if (scanner->in_pattern) {
    if (scanner->pattern.remaining)
      return scan_pattern(
        &scanner->pattern,
        lexer,
        valid,
        scanner->literal.mode == STRING_RAW
      );
    if (pattern_missing_close(lexer, valid)) return true;
  }
  if (valid[COMMENT_CONTENT] || valid[COMMENT_END])
    return scan_comment(scanner, lexer, valid);
  if (valid[LINE_CONTINUATION_END])
    return scan_line_continuation_end(scanner, lexer, valid);
  if (scanner->literal.quote) return scan_string(scanner, lexer, valid);
  lexer->mark_end(lexer);
  if (valid[INTEGER_END])
    return lexer->lookahead != '_' && emit(lexer, valid, INTEGER_END);
  if (valid[JOIN_END]) {
    scanner->implicit_join = false;
    return emit(lexer, valid, JOIN_END);
  }
  if (valid[FILTERS_END] || valid[ROOT_GROUP_END] || valid[OPERAND_GROUP_END]) {
    skip_layout(lexer, scanner->implicit_join);
    const bool operand = lexer->lookahead == '+';
    return (!operand && emit(lexer, valid, FILTERS_END)) ||
      (!operand && emit(lexer, valid, ROOT_GROUP_END)) ||
      emit(lexer, valid, OPERAND_GROUP_END);
  }
  if (valid[EOF_LINE_CONTINUATION_CONTENT])
    return emit(lexer, valid, EOF_LINE_CONTINUATION_CONTENT);
  if (valid[ROOT_END] && !root_value_continues(scanner, lexer, valid))
    return emit(lexer, valid, ROOT_END);
  if (
    !scanner->implicit_join &&
    (newline(lexer->lookahead) || lexer->lookahead == '#')
  ) {
    if (valid[MISSING_DIGITS]) return emit(lexer, valid, MISSING_DIGITS);
    if (valid[MISSING_VALUE]) return emit(lexer, valid, MISSING_VALUE);
    if (valid[ADD]) return false;
  }
  if (scan_layout(scanner, lexer, valid)) return true;
  const int32_t first = lexer->lookahead;
  const bool eof = lexer->eof(lexer);
  if (scan_bad_character(scanner, lexer, valid, true)) return true;
  if (first == '.') advance(lexer);
  const bool number = number_start(first, lexer->lookahead);
  const bool unexpected = unexpected_character(first) && !number;
  if (unexpected && valid[UNEXPECTED_TOKEN])
    return scan_unexpected_token(scanner, lexer, valid);
  if (
    (valid[DICTIONARY_BAD_RUN] || valid[KEY_BAD_RUN]) &&
    (unexpected || (!eof && bad_character(first)))
  ) {
    const enum RunEnd end = bad_run_end(lexer);
    if (valid[KEY_BAD_RUN])
      return emit(
        lexer,
        valid,
        end == RUN_COLON ? KEY_BAD_RUN
                         : (end == RUN_EOF ? EOF_COLON : MISSING_COLON)
      );
    return emit(
      lexer,
      valid,
      end == RUN_COLON ? MISSING_COMMA : DICTIONARY_BAD_RUN
    );
  }
  if (valid[ROOT_BEGIN] && value_start(first, number)) {
    scanner->line_tail = LINE_FREE;
    return emit(lexer, valid, ROOT_BEGIN);
  }
  const enum Token join = first == '{' ? JOIN_DICTIONARY
    : first == '['                     ? JOIN_LIST
                                       : JOIN_PARENTHESIS;
  if ((first == '{' || first == '[' || first == '(') && valid[join]) {
    scanner->implicit_join = true;
    return emit(lexer, valid, join);
  }
  if (first == ':' && valid[COLON]) {
    advance(lexer);
    lexer->mark_end(lexer);
    return emit_examining_next(scanner, lexer, valid, COLON);
  }
  if (first == '+' && valid[ADD]) return emit_character(lexer, valid, ADD);
  if (extra_start(first)) return scan_extra_start(scanner, lexer, valid);
  if (first == '[' && valid[LIST_OPEN]) {
    advance(lexer);
    lexer->mark_end(lexer);
    const bool filter = valid[FILTER_OPEN] && filter_pair(lexer);
    return emit(lexer, valid, filter ? FILTER_OPEN : LIST_OPEN);
  }
  if (quote(first) && (valid[STRING_START] || valid[PATTERN_START]))
    return scan_string_start(scanner, lexer, valid, first);
  if (
    word_start(first) &&
    (valid[STRING_PREFIX] ||
      valid[BYTES_PREFIX] ||
      valid[TEMPLATE_PREFIX] ||
      valid[INVALID_PREFIX] ||
      valid[INVALID_VALUE]) &&
    scan_word(scanner, lexer, valid)
  )
    return true;
  if (number && valid[INTEGER_START])
    return scan_number(lexer, valid, first != '.');
  return scan_missing(scanner, lexer, valid, first, eof, number);
}
