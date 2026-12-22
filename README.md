# tree-sitter-gyp

[![CI](https://github.com/konomanoasa/tree-sitter-gyp/actions/workflows/ci.yaml/badge.svg)](https://github.com/konomanoasa/tree-sitter-gyp/actions/workflows/ci.yaml)
[![crates.io](https://img.shields.io/crates/v/konomanoasa-tree-sitter-gyp?color=ea7233)](https://crates.io/crates/konomanoasa-tree-sitter-gyp)
[![Go](https://img.shields.io/badge/dynamic/json?url=https%3A%2F%2Fpkg.go.dev%2Fv1%2Fmodule%2Fgithub.com%2Fkonomanoasa%2Ftree-sitter-gyp&query=%24.version&label=go&color=ea7233)](https://pkg.go.dev/github.com/konomanoasa/tree-sitter-gyp/bindings/go)
[![npm](https://img.shields.io/npm/v/@konomanoasa/tree-sitter-gyp?color=ea7233)](https://www.npmjs.com/package/@konomanoasa/tree-sitter-gyp)
[![PyPI](https://img.shields.io/pypi/v/konomanoasa-tree-sitter-gyp?color=ea7233)](https://pypi.org/project/konomanoasa-tree-sitter-gyp/)

[Tree-sitter](https://tree-sitter.github.io/tree-sitter/) grammar for
Generate Your Projects.

## Installation

```sh
npm install @konomanoasa/tree-sitter-gyp
```

## Development

```sh
npm ci
npm test
```

## Specifications

- [GYP Input Format Reference](https://chromium.googlesource.com/external/gyp/+/refs/heads/md-pages/docs/InputFormatReference.md)
- [GYP Language Specification](https://chromium.googlesource.com/external/gyp/+/refs/heads/md-pages/docs/LanguageSpecification.md)
- [Python 3.15 regular expression syntax](https://docs.python.org/3.15/library/re.html#regular-expression-syntax) for `sources/` patterns (Python 3.15.3)

## Licenses

- [MIT](LICENSE)
- [Unicode License V3](LICENSE-UNICODE) (Unicode data)
