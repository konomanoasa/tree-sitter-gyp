package tree_sitter_gyp_test

import (
	"testing"

	grammar "github.com/konomanoasa/tree-sitter-gyp/bindings/go"
	sitter "github.com/tree-sitter/go-tree-sitter"
)

func TestParsesGYPListProperty(t *testing.T) {
	source := []byte(`{"a":[1,"x"]}`)
	language := sitter.NewLanguage(grammar.Language())
	parser := sitter.NewParser()
	defer parser.Close()
	if err := parser.SetLanguage(language); err != nil {
		t.Fatal(err)
	}
	tree := parser.Parse(source, nil)
	if tree == nil {
		t.Fatal("parser returned no tree")
	}
	defer tree.Close()
	root := tree.RootNode()
	if root.Kind() != "source_file" || root.HasError() || root.Utf8Text(source) != string(source) {
		t.Fatalf("expected a complete source_file, got %s", root.ToSexp())
	}
}
