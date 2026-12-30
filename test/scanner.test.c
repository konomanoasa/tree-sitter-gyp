#include <assert.h>
#include <stdbool.h>
#include <stddef.h>
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>

#include "../src/tree_sitter/parser.h"

typedef struct {
  TSLexer lexer;
  const int32_t *input;
  size_t length;
  size_t position;
  size_t end;
} Input;

static void refresh(Input *input) {
  input->lexer.lookahead =
    input->position < input->length ? input->input[input->position] : 0;
}

static void mock_advance(TSLexer *lexer, bool skip) {
  Input *input = (Input *)lexer;
  (void)skip;
  assert(input->position < input->length);
  input->position++;
  refresh(input);
}

static void mock_mark_end(TSLexer *lexer) {
  Input *input = (Input *)lexer;
  input->end = input->position;
}

static bool mock_eof(const TSLexer *lexer) {
  const Input *input = (const Input *)lexer;
  return input->position == input->length;
}

static Input input(const int32_t *source, size_t length) {
  Input result = {
    .lexer =
      {.advance = mock_advance, .mark_end = mock_mark_end, .eof = mock_eof},
    .input = source,
    .length = length
  };
  refresh(&result);
  return result;
}

static size_t allocations_left = SIZE_MAX;
static size_t live_allocations;

static void *limited_realloc(void *pointer, size_t size) {
  if (!allocations_left) return NULL;
  allocations_left--;
  if (!pointer) live_allocations++;
  return realloc(pointer, size);
}

static void *limited_calloc(size_t count, size_t size) {
  void *pointer = limited_realloc(NULL, count * size);
  return pointer ? memset(pointer, 0, count * size) : NULL;
}

static void counted_free(void *pointer) {
  if (pointer) live_allocations--;
  free(pointer);
}

#ifdef TREE_SITTER_REUSE_ALLOCATOR
void *(*ts_current_calloc)(size_t, size_t) = limited_calloc;
void *(*ts_current_realloc)(void *, size_t) = limited_realloc;
void (*ts_current_free)(void *) = counted_free;
#else
#define ts_calloc limited_calloc
#define ts_realloc limited_realloc
#define ts_free counted_free
#endif

#include "../src/scanner.c"

static void
take(Scanner *scanner, Input *source, enum Token expected, size_t end) {
  bool valid[TOKEN_COUNT] = {false};
  valid[expected] = true;
  valid[LAYOUT] = true;
  if (expected == COMMENT_START) valid[LAYOUT_RUN_END] = true;
  if (expected == FIELD_OPEN || expected == SPLIT_FIELD)
    valid[ESCAPED_BRACE] = true;
  if (
    expected == BYTES_PREFIX ||
    expected == TEMPLATE_PREFIX ||
    expected == INVALID_PREFIX
  )
    valid[STRING_PREFIX] = true;
  do {
    source->position = source->end;
    refresh(source);
    assert(
      tree_sitter_gyp_external_scanner_scan(scanner, &source->lexer, valid)
    );
  } while (expected != LAYOUT && source->lexer.result_symbol == LAYOUT);
  assert(source->lexer.result_symbol == expected);
  assert(source->end == end);
  char saved[TREE_SITTER_SERIALIZATION_BUFFER_SIZE] = {0};
  char restored[TREE_SITTER_SERIALIZATION_BUFFER_SIZE] = {0};
  const unsigned length =
    tree_sitter_gyp_external_scanner_serialize(scanner, saved);
  assert(length <= 8 + sizeof(uint32_t));
  tree_sitter_gyp_external_scanner_deserialize(scanner, NULL, 0);
  tree_sitter_gyp_external_scanner_deserialize(scanner, saved, length);
  assert(
    tree_sitter_gyp_external_scanner_serialize(scanner, restored) == length
  );
  assert(memcmp(saved, restored, length) == 0);
}

static void raw_quote_protection_survives_serialization(void) {
  const int32_t text[] = {'r', '\'', '\\', '\'', 'x', '\''};
  Input source = input(text, sizeof(text) / sizeof(text[0]));
  void *scanner = tree_sitter_gyp_external_scanner_create();
  assert(scanner);
  take(scanner, &source, STRING_PREFIX, 1);
  take(scanner, &source, STRING_START, 2);
  take(scanner, &source, STRING_CONTENT, 5);
  take(scanner, &source, STRING_END, 6);
  char state[8];
  assert(tree_sitter_gyp_external_scanner_serialize(scanner, state) == 0);
  tree_sitter_gyp_external_scanner_destroy(scanner);
}

static void string_prefix_modes_survive_serialization_and_reset(void) {
  const struct {
    const char *prefix;
    enum Token prefix_token;
    enum Token body_token;
  } cases[] = {
    {"br", BYTES_PREFIX, STRING_CONTENT},
    {"Rb", BYTES_PREFIX, STRING_CONTENT},
    {"Fr", STRING_PREFIX, STRING_CONTENT},
    {"rF", STRING_PREFIX, STRING_CONTENT},
    {"f", STRING_PREFIX, INVALID_ESCAPE},
    {"b", BYTES_PREFIX, INVALID_ESCAPE},
    {"T", TEMPLATE_PREFIX, INVALID_ESCAPE},
    {"rT", TEMPLATE_PREFIX, STRING_CONTENT},
    {"Tr", TEMPLATE_PREFIX, STRING_CONTENT},
    {"rr", INVALID_PREFIX, STRING_CONTENT},
    {"ur", INVALID_PREFIX, STRING_CONTENT},
    {"brf", INVALID_PREFIX, STRING_CONTENT},
    {"qr", INVALID_PREFIX, STRING_CONTENT},
  };
  for (size_t i = 0; i < sizeof(cases) / sizeof(cases[0]); i++) {
    int32_t text[32];
    const size_t prefix_length = strlen(cases[i].prefix);
    const char *tail = "'\\x1' '\\x1'";
    const size_t length = prefix_length + strlen(tail);
    assert(length <= sizeof(text) / sizeof(text[0]));
    for (size_t j = 0; j < prefix_length; j++) text[j] = cases[i].prefix[j];
    for (size_t j = 0; j < strlen(tail); j++) text[prefix_length + j] = tail[j];
    Input source = input(text, length);
    void *scanner = tree_sitter_gyp_external_scanner_create();
    assert(scanner);
    take(scanner, &source, cases[i].prefix_token, prefix_length);
    take(scanner, &source, STRING_START, prefix_length + 1);
    take(scanner, &source, cases[i].body_token, prefix_length + 4);
    take(scanner, &source, STRING_END, prefix_length + 5);
    take(scanner, &source, STRING_START, prefix_length + 7);
    take(scanner, &source, INVALID_ESCAPE, prefix_length + 10);
    take(scanner, &source, STRING_END, prefix_length + 11);
    tree_sitter_gyp_external_scanner_destroy(scanner);
  }
}

static void format_field_tracks_nested_strings_brackets_and_specs(void) {
  const char literal[] = "f'{((((((((f\"{'}'}\"))))))))!s:>{2}}'";
  int32_t text[sizeof(literal) - 1];
  for (size_t i = 0; i < sizeof(literal) - 1; i++) text[i] = literal[i];
  Input source = input(text, sizeof(text) / sizeof(text[0]));
  Scanner scanner = {0};
  take(&scanner, &source, STRING_PREFIX, 1);
  take(&scanner, &source, STRING_START, 2);
  take(&scanner, &source, FIELD_OPEN, 3);
  size_t conversion = (size_t)(strchr(literal, '!') - literal);
  take(&scanner, &source, FORMAT_EXPRESSION, conversion);
  take(&scanner, &source, FIELD_CONVERSION, conversion + 1);
  take(&scanner, &source, CONVERSION_NAME, conversion + 2);
  take(&scanner, &source, FIELD_COLON, conversion + 3);
  take(&scanner, &source, FORMAT_TEXT, conversion + 4);
  take(&scanner, &source, FIELD_OPEN, conversion + 5);
  take(&scanner, &source, FORMAT_EXPRESSION, conversion + 6);
  take(&scanner, &source, FIELD_CLOSE, conversion + 7);
  take(&scanner, &source, FIELD_CLOSE, conversion + 8);
  take(&scanner, &source, STRING_END, sizeof(literal) - 1);
}

static void split_field_resumes_without_serializing_its_nested_groups(void) {
  enum { DEPTH = 2048 };
  int32_t text[2 * DEPTH + 5] = {'{'};
  for (size_t i = 0; i < DEPTH; i++) {
    text[1 + i] = '(';
    text[DEPTH + 3 + i] = ')';
  }
  text[DEPTH + 1] = -1;
  text[DEPTH + 2] = 0;
  text[2 * DEPTH + 3] = '}';
  text[2 * DEPTH + 4] = '\'';
  Input source = input(text, sizeof(text) / sizeof(*text));
  Scanner scanner = {.literal = {.quote = '\'', .mode = STRING_FORMAT}};
  take(&scanner, &source, SPLIT_FIELD, 1);
  take(&scanner, &source, FIELD_TEXT, DEPTH + 1);
  take(&scanner, &source, INVALID_ENCODING, DEPTH + 2);
  take(&scanner, &source, INVALID_CHARACTER, DEPTH + 3);
  take(&scanner, &source, FIELD_TEXT, 2 * DEPTH + 4);
  take(&scanner, &source, FIELD_END, 2 * DEPTH + 4);
  take(&scanner, &source, STRING_END, 2 * DEPTH + 5);
}

static void quote_lookahead_keeps_empty_literal_boundary(void) {
  const int32_t text[] = {'\'', '\''};
  Input source = input(text, sizeof(text) / sizeof(text[0]));
  void *scanner = tree_sitter_gyp_external_scanner_create();
  assert(scanner);
  take(scanner, &source, STRING_START, 1);
  assert(source.position == 2);
  take(scanner, &source, STRING_END, 2);
  tree_sitter_gyp_external_scanner_destroy(scanner);
}

static void triple_quoted_state_survives_newlines(void) {
  const int32_t text[] = {'"', '"', '"', 'a', '\n', 'b', '"', '"', '"'};
  Input source = input(text, sizeof(text) / sizeof(text[0]));
  void *scanner = tree_sitter_gyp_external_scanner_create();
  assert(scanner);
  take(scanner, &source, STRING_START, 3);
  take(scanner, &source, STRING_CONTENT, 6);
  take(scanner, &source, STRING_END, 9);
  tree_sitter_gyp_external_scanner_destroy(scanner);
}

static void incomplete_escape_and_zero_width_close_clear_state(void) {
  const int32_t text[] = {'\'', '\\', 'x'};
  Input source = input(text, sizeof(text) / sizeof(text[0]));
  void *scanner = tree_sitter_gyp_external_scanner_create();
  assert(scanner);
  take(scanner, &source, STRING_START, 1);
  take(scanner, &source, INCOMPLETE_ESCAPE, 3);
  take(scanner, &source, EOF_STRING_CLOSE, 3);
  char state[8];
  assert(tree_sitter_gyp_external_scanner_serialize(scanner, state) == 0);
  tree_sitter_gyp_external_scanner_destroy(scanner);
}

static void invalid_encoding_does_not_consume_escape_or_quote(void) {
  const int32_t text[] = {'\'', '\\', -1, '\''};
  Input source = input(text, sizeof(text) / sizeof(text[0]));
  void *scanner = tree_sitter_gyp_external_scanner_create();
  assert(scanner);
  take(scanner, &source, STRING_START, 1);
  take(scanner, &source, ESCAPE_FRAGMENT, 2);
  take(scanner, &source, INVALID_ENCODING, 3);
  take(scanner, &source, STRING_END, 4);
  tree_sitter_gyp_external_scanner_destroy(scanner);
}

static void split_pairs_preserve_lookahead_and_word_boundaries(void) {
  const int32_t text[] = {':', 'r', 0xd83d, 0xde00, 0xd83d, 0xd83d, 0xde00};
  Input source = input(text, sizeof(text) / sizeof(text[0]));
  Scanner scanner = {0};
  take(&scanner, &source, COLON, 1);
  assert(scanner.next == NEXT_SIGNED_PART);
  take(&scanner, &source, INVALID_VALUE, 4);
  take(&scanner, &source, INVALID_ENCODING, 5);
  take(&scanner, &source, INVALID_VALUE, 7);
}

static void comment_ends_before_crlf_and_releases_state(void) {
  const int32_t text[] = {'#', 'a', '\r', '\n'};
  Input source = input(text, sizeof(text) / sizeof(text[0]));
  void *scanner = tree_sitter_gyp_external_scanner_create();
  assert(scanner);
  take(scanner, &source, LAYOUT_RUN_START, 0);
  take(scanner, &source, COMMENT_START, 1);
  take(scanner, &source, COMMENT_CONTENT, 2);
  take(scanner, &source, COMMENT_END, 2);
  take(scanner, &source, LAYOUT_RUN_END, 2);
  char state[8];
  tree_sitter_gyp_external_scanner_serialize(scanner, state);
  assert(memcmp(state, "\0\0\0\0", 4) == 0);
  tree_sitter_gyp_external_scanner_destroy(scanner);
}

static void nul_is_distinct_from_eof(void) {
  const int32_t text[] = {0, 0, '}'};
  Input source = input(text, sizeof(text) / sizeof(text[0]));
  void *scanner = tree_sitter_gyp_external_scanner_create();
  assert(scanner);
  take(scanner, &source, INVALID_CHARACTER, 2);
  take(scanner, &source, MISSING_VALUE, 2);
  assert(source.lexer.lookahead == '}');
  tree_sitter_gyp_external_scanner_destroy(scanner);
}

static void line_continuation_recovery_keeps_the_following_token(void) {
  const int32_t text[] = {'x'};
  Input source = input(text, sizeof(text) / sizeof(text[0]));
  bool valid[TOKEN_COUNT] = {false};
  valid[LINE_CONTINUATION_END] = true;
  valid[LINE_CONTINUATION_RECOVERY_END] = true;
  void *scanner = tree_sitter_gyp_external_scanner_create();
  assert(scanner);
  assert(tree_sitter_gyp_external_scanner_scan(scanner, &source.lexer, valid));
  assert(source.lexer.result_symbol == LINE_CONTINUATION_RECOVERY_END);
  assert(source.position == 0);
  assert(source.end == 0);
  assert(source.lexer.lookahead == 'x');
  tree_sitter_gyp_external_scanner_destroy(scanner);
}

static void error_recovery_and_absent_payload_do_not_read_input(void) {
  const int32_t text[] = {'\''};
  Input source = input(text, sizeof(text) / sizeof(text[0]));
  bool valid[TOKEN_COUNT];
  for (size_t i = 0; i < sizeof(valid) / sizeof(valid[0]); i++) valid[i] = true;
  void *scanner = tree_sitter_gyp_external_scanner_create();
  assert(scanner);
  assert(!tree_sitter_gyp_external_scanner_scan(scanner, &source.lexer, valid));
  assert(source.position == 0);
  assert(!tree_sitter_gyp_external_scanner_scan(NULL, &source.lexer, valid));
  char state[8];
  assert(tree_sitter_gyp_external_scanner_serialize(NULL, state) == 0);
  tree_sitter_gyp_external_scanner_deserialize(NULL, NULL, 0);
  tree_sitter_gyp_external_scanner_destroy(NULL);
  tree_sitter_gyp_external_scanner_destroy(scanner);
}

static void failed_allocations_yield_no_token_and_leave_no_memory(void) {
  const char field[] = "{((((((((1))))))))}";
  int32_t text[sizeof(field) - 1];
  const size_t length = sizeof(text) / sizeof(*text);
  for (size_t i = 0; i < length; i++) text[i] = field[i];
  enum { ALLOCATIONS = 3 };
  for (size_t available = 0; available <= ALLOCATIONS; available++) {
    allocations_left = available;
    Scanner *scanner = tree_sitter_gyp_external_scanner_create();
    assert((scanner != NULL) == (available > 0));
    if (scanner)
      scanner->literal = (Literal){.quote = '\'', .mode = STRING_FORMAT};
    Input source = input(text, length);
    const bool valid[TOKEN_COUNT] = {
      [FIELD_OPEN] = true,
      [ESCAPED_BRACE] = true
    };
    assert(
      tree_sitter_gyp_external_scanner_scan(scanner, &source.lexer, valid) ==
      (available == ALLOCATIONS)
    );
    assert(allocations_left == 0);
    tree_sitter_gyp_external_scanner_destroy(scanner);
    assert(live_allocations == 0);
  }
  allocations_left = SIZE_MAX;
}

static void unmatched_expansions_bound_repeated_lookahead(void) {
  enum { COUNT = 2048 };
  const char fragment[] = "<(x()";
  int32_t text[(sizeof(fragment) - 1) * COUNT];
  const size_t length = sizeof(text) / sizeof(*text);
  for (size_t i = 0; i < length; i++)
    text[i] = fragment[i % (sizeof(fragment) - 1)];
  Input source = input(text, length);
  Scanner scanner = {.literal = {.quote = '\''}};
  bool valid[TOKEN_COUNT] = {[EARLY] = true, [STRING_CONTENT] = true};
  size_t scanned = 0;
  while (source.end < length) {
    const size_t start = source.end;
    assert(
      tree_sitter_gyp_external_scanner_scan(&scanner, &source.lexer, valid)
    );
    assert(source.lexer.result_symbol == STRING_CONTENT && source.end > start);
    scanned += source.position - start;
    source.position = source.end;
    refresh(&source);
    char state[TREE_SITTER_SERIALIZATION_BUFFER_SIZE];
    const unsigned bytes =
      tree_sitter_gyp_external_scanner_serialize(&scanner, state);
    tree_sitter_gyp_external_scanner_deserialize(&scanner, state, bytes);
  }
  assert(scanned < 32 * length);
}

static void nested_commands_share_lookahead_to_the_first_close_or_lf(void) {
  enum { COUNT = 2048 };
  int32_t text[4 * COUNT + 1];
  for (size_t i = 0; i < COUNT; i++) {
    text[3 * i] = '<';
    text[3 * i + 1] = '!';
    text[3 * i + 2] = '(';
    text[3 * COUNT + 1 + i] = ')';
  }
  for (unsigned pass = 0; pass < 2; pass++) {
    text[3 * COUNT] = pass ? '\n' : 'x';
    Input source = input(text, sizeof(text) / sizeof(*text));
    Scanner scanner = {.literal = {.quote = '\'', .triple = true}};
    size_t scanned = 0;
    for (size_t i = 0; i < COUNT; i++) {
      source.position = 3 * i;
      refresh(&source);
      assert(read_opening(&source.lexer) == EARLY);
      const bool nested = !pass && i > 0;
      assert(
        complete_expansion(&scanner, &source.lexer, nested) ==
        (!pass || i == COUNT - 1)
      );
      scanned += source.position - 3 * i;
      char state[TREE_SITTER_SERIALIZATION_BUFFER_SIZE];
      const unsigned bytes =
        tree_sitter_gyp_external_scanner_serialize(&scanner, state);
      tree_sitter_gyp_external_scanner_deserialize(&scanner, state, bytes);
      consume_open(&scanner);
    }
    assert(scanned <= 2 * source.length);
  }
}

static void inner_parentheses_are_saved_and_restored_around_an_expansion(void) {
  const char body[] = "((<(x)y))z)";
  int32_t text[sizeof(body) - 1];
  for (size_t i = 0; i < sizeof(body) - 1; i++) text[i] = body[i];
  const struct {
    enum Token expected;
    enum Token alternative;
    size_t end;
    uint32_t open_parens;
  } steps[] = {
    {STRING_CONTENT, EXPANSION_CLOSE, 2, 2},
    {EARLY, EXPANSION_CLOSE, 3, 2},
    {EXPANSION_OPEN, LIST_MARKER, 4, 2},
    {SAVE_ZERO, SAVE_ONE, 4, 1},
    {SAVE_ONE, SAVE_ZERO, 4, 0},
    {NAME_TEXT, RESTORE_ONE, 5, 0},
    {RESTORE_ONE, NAME_TEXT, 5, 1},
    {RESTORE_ZERO, RESTORE_ZERO, 5, 2},
    {EXPANSION_CLOSE, EXPANSION_CLOSE, 6, 2},
    {STRING_CONTENT, EXPANSION_CLOSE, 10, 0},
    {EXPANSION_CLOSE, STRING_CONTENT, 11, 0},
  };
  Input source = input(text, sizeof(text) / sizeof(*text));
  Scanner scanner = {.literal = {.quote = '\''}};
  for (size_t i = 0; i < sizeof(steps) / sizeof(*steps); i++) {
    bool valid[TOKEN_COUNT] = {[EARLY] = true};
    valid[steps[i].expected] = valid[steps[i].alternative] = true;
    assert(
      tree_sitter_gyp_external_scanner_scan(&scanner, &source.lexer, valid)
    );
    assert(source.lexer.result_symbol == steps[i].expected);
    assert(source.end == steps[i].end);
    source.position = source.end;
    refresh(&source);
    char state[TREE_SITTER_SERIALIZATION_BUFFER_SIZE];
    const unsigned bytes =
      tree_sitter_gyp_external_scanner_serialize(&scanner, state);
    scanner = (Scanner){0};
    tree_sitter_gyp_external_scanner_deserialize(&scanner, state, bytes);
    assert(scanner.open_parens == steps[i].open_parens);
  }
}

static void adjacent_continuations_bound_repeated_lookahead(void) {
  enum { COUNT = 2048 };
  int32_t text[2 * COUNT];
  for (size_t i = 0; i < COUNT; i++) {
    text[2 * i] = '\\';
    text[2 * i + 1] = '\n';
  }
  Input source = input(text, 2 * COUNT);
  Scanner scanner = {.implicit_join = true};
  size_t scanned = 0;
  for (size_t i = 0; i < 2 * COUNT; i++) {
    const enum Token expected = i % 2 == 0 ? LINE_CONTINUATION_START
      : i + 1 < 2 * COUNT                  ? LINE_CONTINUATION_END
                                           : TERMINAL_CONTINUATION_NEWLINE;
    bool valid[TOKEN_COUNT] = {false};
    valid[expected] = true;
    valid[i % 2 == 0 ? LAYOUT_RUN_END : LINE_CONTINUATION_END] = true;
    assert(
      tree_sitter_gyp_external_scanner_scan(&scanner, &source.lexer, valid)
    );
    assert(source.lexer.result_symbol == expected && source.end == i + 1);
    scanned += source.position - i;
    source.position = source.end;
    refresh(&source);
  }
  assert(scanned <= 4 * COUNT);
}

static void characters_of_grammar_tokens_are_not_looked_past(void) {
  const struct {
    const char *text;
    Literal literal;
  } cases[] = {
    {"{(}\\N{(}'", {.quote = '\'', .mode = STRING_FORMAT}},
    {"a_b_c", {0}},
  };
  for (size_t i = 0; i < sizeof(cases) / sizeof(*cases); i++) {
    int32_t text[16];
    const size_t length = strlen(cases[i].text);
    assert(length <= sizeof(text) / sizeof(*text));
    for (size_t j = 0; j < length; j++) text[j] = cases[i].text[j];
    Input source = input(text, length);
    Scanner scanner = {.literal = cases[i].literal};
    bool valid[TOKEN_COUNT] = {false};
    valid[LAYOUT] = valid[LAYOUT_RUN_START] = true;
    assert(
      !tree_sitter_gyp_external_scanner_scan(&scanner, &source.lexer, valid)
    );
    assert(source.position == 0);
  }
}

static void
regex_range_endpoint_kind_and_host_extent_survive_serialization(void) {
  const int32_t text[] = {'-', '\\', 'x', '6', '1', ']', '\''};
  Input source = input(text, sizeof(text) / sizeof(*text));
  Scanner scanner = {
    .in_pattern = true,
    .pattern = {.remaining = 6, .class_member = CHARACTER_CLASS_ESCAPE},
    .literal = {.quote = '\''}
  };
  char saved[TREE_SITTER_SERIALIZATION_BUFFER_SIZE];
  unsigned length = tree_sitter_gyp_external_scanner_serialize(&scanner, saved);
  Scanner restored = {0};
  tree_sitter_gyp_external_scanner_deserialize(&restored, saved, length);
  bool valid[TOKEN_COUNT] = {false};
  valid[CLASS_CHARACTER] = valid[RX_RANGE] = valid[INVALID_REGEX_RANGE] = true;
  assert(
    tree_sitter_gyp_external_scanner_scan(&restored, &source.lexer, valid)
  );
  assert(source.lexer.result_symbol == INVALID_REGEX_RANGE);
  assert(source.end == 1 && restored.pattern.remaining == 5);
}

static void string_hex_prefix_stops_before_the_argument(void) {
  const int32_t text[] = {'\'', '\\', 'x', '4', '1', '\''};
  Input source = input(text, sizeof(text) / sizeof(text[0]));
  Scanner *scanner = tree_sitter_gyp_external_scanner_create();
  take(scanner, &source, STRING_START, 1);
  take(scanner, &source, STRING_X, 3);
  assert(source.position == 5);
  tree_sitter_gyp_external_scanner_destroy(scanner);
}

int main(void) {
  string_hex_prefix_stops_before_the_argument();
  raw_quote_protection_survives_serialization();
  string_prefix_modes_survive_serialization_and_reset();
  format_field_tracks_nested_strings_brackets_and_specs();
  split_field_resumes_without_serializing_its_nested_groups();
  quote_lookahead_keeps_empty_literal_boundary();
  triple_quoted_state_survives_newlines();
  incomplete_escape_and_zero_width_close_clear_state();
  invalid_encoding_does_not_consume_escape_or_quote();
  split_pairs_preserve_lookahead_and_word_boundaries();
  comment_ends_before_crlf_and_releases_state();
  nul_is_distinct_from_eof();
  line_continuation_recovery_keeps_the_following_token();
  error_recovery_and_absent_payload_do_not_read_input();
  failed_allocations_yield_no_token_and_leave_no_memory();
  unmatched_expansions_bound_repeated_lookahead();
  nested_commands_share_lookahead_to_the_first_close_or_lf();
  inner_parentheses_are_saved_and_restored_around_an_expansion();
  adjacent_continuations_bound_repeated_lookahead();
  characters_of_grammar_tokens_are_not_looked_past();
  regex_range_endpoint_kind_and_host_extent_survive_serialization();
  puts("21 scanner tests passed");
  return 0;
}
