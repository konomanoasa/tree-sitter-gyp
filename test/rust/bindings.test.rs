use konomanoasa_tree_sitter_gyp as grammar;
use std::ops::ControlFlow;
use tree_sitter::{
  ParseOptions, ParseState, Parser, Point, Query, QueryCursor,
  StreamingIterator, Tree,
};

#[test]
fn parses_source_and_exposes_node_types_and_highlights() {
  let source = r#"{"a":[1,"x"]}"#;
  let language = grammar::LANGUAGE.into();
  let mut parser = Parser::new();
  parser.set_language(&language).unwrap();
  assert_eq!(language.name(), Some("gyp"));
  let tree = parser.parse(source, None).unwrap();
  let root = tree.root_node();
  assert_eq!(root.kind(), "source_file");
  assert_eq!(root.byte_range(), 0..source.len());
  assert!(!root.has_error());
  assert!(grammar::NODE_TYPES.contains("\"source_file\""));
  let query = Query::new(&language, grammar::HIGHLIGHTS_QUERY).unwrap();
  let mut cursor = QueryCursor::new();
  let mut captures = cursor.captures(&query, root, source.as_bytes());
  let mut numbers = Vec::new();
  while let Some((matched, index)) = captures.next() {
    let capture = matched.captures()[*index];
    if query.capture_names()[capture.index as usize] == "number" {
      numbers.push(capture.node.utf8_text(source.as_bytes()).unwrap());
    }
  }
  assert_eq!(numbers, ["1"]);
}

fn fields_and_ranges(tree: &Tree) -> Vec<String> {
  let mut nodes = Vec::new();
  let mut cursor = tree.walk();
  loop {
    nodes.push(format!(
      "{} {:?} {:?}",
      cursor.depth(),
      cursor.field_name(),
      cursor.node()
    ));
    if cursor.goto_first_child() {
      continue;
    }
    while !cursor.goto_next_sibling() {
      if !cursor.goto_parent() {
        return nodes;
      }
    }
  }
}

#[test]
fn resumed_parses_keep_the_fields_of_repeated_parts() {
  const REPETITIONS: std::ops::RangeInclusive<usize> = 20..=50;
  let mut parser = Parser::new();
  parser.set_language(&grammar::LANGUAGE.into()).unwrap();
  for (head, part, tail) in [
    ("{'a': 1", "_1", "}"),
    ("{'a': [1", ", 1", "]}"),
    ("{'a': [1,\n", "# c\n", "2]}"),
    ("{'a': 1", ", 'a': 1", "}"),
    ("{'a': f'{1", "\u{0}1", "}'}"),
    ("{'sources/': [['include', r'[a", "\\q-a", "]']]}"),
  ] {
    let mut interrupted = false;
    for count in REPETITIONS {
      let source = format!("{head}{}{tail}", part.repeat(count));
      let mut read = |offset: usize, _: Point| &source.as_bytes()[offset..];
      let uninterrupted =
        fields_and_ranges(&parser.parse(&source, None).unwrap());
      for stop in 1.. {
        let mut calls = 0;
        let mut progress = |_: &ParseState| {
          calls += 1;
          if calls == stop {
            ControlFlow::Break(())
          } else {
            ControlFlow::Continue(())
          }
        };
        let options = ParseOptions::new().progress_callback(&mut progress);
        let stopped = parser.parse_with_options(&mut read, None, Some(options));
        if stopped.is_some() {
          break;
        }
        assert_eq!(calls, stop, "{source:?}");
        interrupted = true;
        let resumed = parser.parse_with_options(&mut read, None, None).unwrap();
        assert_eq!(
          fields_and_ranges(&resumed),
          uninterrupted,
          "{source:?} stopped at progress call {stop}"
        );
      }
    }
    assert!(interrupted, "no interruption for repeated {part:?}");
  }
}
