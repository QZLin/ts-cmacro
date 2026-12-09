# Changelog

## Unreleased (1.1.2)

### Breaking changes

- Use TypeScript `~6.0.3` as a runtime dependency and require Node.js 22+.
  This release replaces the earlier published compiler implementation; the repository's
  interim TypeScript 7 implementation is no longer used.

### Improvements

- Skip module validation walks for declaration files and ambient subtrees.
- Declare ES2020 library types explicitly for the tool while retaining ES2018 syntax output.

- Normalize virtual and emitted file paths for Windows compiler hosts.
- Enforce script semantics during output validation, including ESM projects.
- Document suppression of TypeScript 6 option-deprecation diagnostics.
- Use explicit test paths and resolve the CLI relative to test files.
- Generate inline and external source maps with original source contents and AST origins.

- Reuse compatible checked programs for runtime and declaration emit; initialize
  checkers lazily, reuse printers, and reserve globals without walking library ASTs.
- Add a reproducible large-project benchmark (`pnpm benchmark`).
- Reuse compiler source trees between input checking, emit, and output validation;
  remove an unnecessary extra program from type-only declaration generation.
- Skip library declaration checking by default without an explicit project.
- Omit entirely unused erased imports while retaining TypeScript's type-only semantics.
- Create CLI output directories and report failures without internal exception stacks.
- Keep strict defaults and document a runnable, explicitly typed first example.
- Include declaration maps and original sources in the npm package.
- Provide working ESLint and Prettier scripts; replace legacy rimraf with Node's fs.rmSync.
- Match Node API types to the minimum runtime and gate releases on Node 22/24/26 tests on Linux and Windows.
- Retain Commander 9 for the existing CLI API; upgrading its major version is unnecessary.

- Use stable short hash prefixes for conflicting symbols, with collision retries.

- Load explicit tsconfig settings and add CLI `--project`.
- Resolve side-effect imports and re-exports, including default and star exports.
- Preserve original module symbol names when safe; rename only conflicts or captured import references.
- Preserve live imports and default export snapshots.
- Erase type-only runtime dependencies according to TypeScript emit rules.
- Preserve literal whitespace in compact output and validate the generated script.
- Diagnose runtime cycles and unsupported module constructs explicitly.
- Add execution comparison tests and a Node.js 22/24/26 CI matrix on Linux and Windows.
- Correct the scoped package name in documentation and require Node.js 22+.

## [1.1.1] - 2026-12-07

- Update the npm publishing workflow. The tagged package still declared
  version 1.1.0; the upcoming 1.1.2 release uses matching package metadata.

## [1.1.0] - 2026-12-07

- Preserve module semantics while flattening imports and exports.
- Preserve original symbol names when safe and use stable hash prefixes for conflicts.

## [1.0.1] - 2026-05-16

- Publish the 1.0.1 maintenance release.

## [1.0.0] - 2026-04-07

### Added

- Initial release
- TypeScript to flat JavaScript compilation
- CLI tool with basic options
- Import/export statement stripping
- Topological sorting of dependencies
