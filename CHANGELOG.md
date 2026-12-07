# Changelog

## Unreleased

- Use stable short hash prefixes for conflicting symbols, with collision retries.

- Load explicit tsconfig settings and add CLI `--project`.
- Resolve side-effect imports and re-exports, including default and star exports.
- Preserve original module symbol names when safe; rename only conflicts or captured import references.
- Preserve live imports and default export snapshots.
- Erase type-only runtime dependencies according to TypeScript emit rules.
- Preserve literal whitespace in compact output and validate the generated script.
- Diagnose runtime cycles and unsupported module constructs explicitly.
- Add execution comparison tests and a Node.js 20/22/24 CI matrix.
- Correct the scoped package name in documentation and require Node.js 20+.

## [1.0.0] - 2026-04-07

### Added

- Initial release
- TypeScript to flat JavaScript compilation
- CLI tool with basic options
- Import/export statement stripping
- Topological sorting of dependencies
