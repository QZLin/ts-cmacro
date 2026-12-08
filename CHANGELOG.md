# Changelog

## Unreleased (1.1.2)

### Breaking changes

- Use TypeScript `~6.0.3` as a runtime dependency and require Node.js 20.19+.
  This release replaces the earlier published compiler implementation; the repository's
  interim TypeScript 7 implementation is no longer used.

### Improvements

- Reuse compiler source trees between input checking, emit, and output validation;
  remove an unnecessary extra program from type-only declaration generation.
- Skip library declaration checking by default without an explicit project.
- Omit entirely unused erased imports while retaining TypeScript's type-only semantics.
- Create CLI output directories and report failures without internal exception stacks.
- Keep strict defaults and document a runnable, explicitly typed first example.
- Include declaration maps and original sources in the npm package.
- Provide working ESLint and Prettier scripts; replace legacy rimraf with Node's fs.rmSync.
- Match Node API types to the minimum runtime and gate releases on Node 20/22/24 tests.
- Retain Commander 9 for the existing CLI API; upgrading its major version is unnecessary.

- Use stable short hash prefixes for conflicting symbols, with collision retries.

- Load explicit tsconfig settings and add CLI `--project`.
- Resolve side-effect imports and re-exports, including default and star exports.
- Preserve original module symbol names when safe; rename only conflicts or captured import references.
- Preserve live imports and default export snapshots.
- Erase type-only runtime dependencies according to TypeScript emit rules.
- Preserve literal whitespace in compact output and validate the generated script.
- Diagnose runtime cycles and unsupported module constructs explicitly.
- Add execution comparison tests and a Node.js 20/22/24 CI matrix.
- Correct the scoped package name in documentation and require Node.js 20.19+.

## [1.0.0] - 2026-04-07

### Added

- Initial release
- TypeScript to flat JavaScript compilation
- CLI tool with basic options
- Import/export statement stripping
- Topological sorting of dependencies
