# ts-cmacro

> **Type-checked macro-expanded scripting for hostile JavaScript runtimes**

`ts-cmacro` lets you write large, maintainable scripts in **TypeScript**—with full type checking, IntelliSense, and modular structure—then **compile them into a single, flat, top‑level TypeScript file** that can be further transpiled to JavaScript for environments which **do not support modules, bundlers, IIFE wrappers, or modern JS semantics**.

If your runtime only understands:

```js
function main(config) {
  /* ... */
}
```

…but you want to author your script like a real project, this tool is for you.

---

## Installation

This documentation describes the upcoming 1.1.2 release. Earlier published versions
use the previous compiler implementation; see [CHANGELOG.md](CHANGELOG.md) for migration details.

Requires Node.js 22 or newer. The runtime uses TypeScript 7.1.2's native API. The installed CLI command is `ts-cmacro`.

```bash
# Install globally
pnpm add -g @qzlin/ts-cmacro

# Install as dev dependency
pnpm add -D @qzlin/ts-cmacro
```

## Usage

### CLI

Author TypeScript with explicit parameter types; strict checking is enabled by default:

```typescript
// src/main.ts
export function main(config: Record<string, unknown>) {
  return config;
}
```

Parent directories for `--output` are created automatically. Build and file errors
are reported with a nonzero exit status and no internal exception stack.

The JavaScript signature above illustrates the host runtime interface. Use `-p`
when you want your project's compiler settings (including `strict: false`).

```bash
# Basic usage (outputs TypeScript)
ts-cmacro src/main.ts -o dist/script.ts

# Use fewer separators between statements (literal contents stay intact)
ts-cmacro src/main.ts -o dist/script.ts -c

# Use project compiler settings, including paths and lib
ts-cmacro src/main.ts -p tsconfig.json -o dist/script.ts

# Inline source map (also works with stdout)
ts-cmacro src/main.ts -o dist/script.ts --source-map inline

# External source map: writes dist/script.ts.map
ts-cmacro src/main.ts -o dist/script.ts --source-map external

# Output to stdout
ts-cmacro src/main.ts

# Show help
ts-cmacro --help
```

### Programmatic API

```typescript
import { build } from "@qzlin/ts-cmacro";

const code = build({
  entry: "./src/main.ts",
  tsconfig: "./tsconfig.json",
  compact: true,
});

console.log(code);
```

### Source maps

Source maps are opt-in and describe the generated **TypeScript**, with original
source contents embedded. Mappings track AST node boundaries with line and column
precision, including expressions and identifiers inside multiline statements.
Origin metadata survives renaming and expression rewrites; renamed identifiers
retain their authored locations and names in the map. Synthetic statements
(including type-only ambient declarations), the strict-mode directive, and blank
separators are unmapped. These maps do not describe JavaScript produced by a later transpiler;
that step needs to compose its own map with this one.

`build({ entry, sourceMap: "inline", output: "dist/script.ts" })` returns a string
with a base64 map. External mode returns `{ code, map }`; the caller writes both:

```typescript
import fs from "node:fs";
import { build } from "@qzlin/ts-cmacro";

const output = "dist/script.ts";
const { code, map } = build({
  entry: "src/main.ts",
  output,
  sourceMap: "external",
});
fs.writeFileSync(output, code);
fs.writeFileSync(output + ".map", map);
```

`output` determines relative source paths and the map filename. If omitted by an
API caller, paths are relative to the entry directory and the filename defaults
to `output.ts`. The CLI requires `--output` for external mode. Source-map mode
is controlled by this option, independently of `tsconfig` emit settings.

---

## Why this exists

Many real-world JavaScript runtimes are _hostile_ to modern tooling:

- No `import` / `export`
- No module loader
- No filesystem or network I/O
- No control over the execution context
- Fragile or non-standard global scope handling

Examples include:

- Clash Verge / Clash Meta global scripts (boa engine)
- Surge / Loon / Quantumult X scripts
- Embedded JS engines (routers, IoT, NAS)
- WebView / injection-based environments
- Game scripting engines

In these environments, **bundlers break**, **IIFEs break**, and even `globalThis` may be unreliable.

The only stable contract is:

- A **single script file**
- With **top-level declarations**
- And a known entry function (e.g. `main`)

`ts-cmacro` embraces this reality instead of fighting it.

---

## Core idea

> **Treat TypeScript as a macro language, not a module system.**

- `import` is for **humans and tooling**, not the runtime
- The **global scope is the linker**
- All complexity is resolved at **build time**
- The runtime receives **flat, boring, predictable JavaScript** (after transpilation)

Think:

- C + preprocessor + linker
- Lisp macros
- Old-school embedded scripting

…but with modern TypeScript ergonomics.

---

## What this tool does

Given an entry file like:

```ts
import { buildRules } from "./rules";
import type { ClashConfig } from "./types";

function main(config: ClashConfig) {
  config.rules = buildRules(config.rules ?? []);
  return config;
}
```

`ts-cmacro` will:

1. Parse and type-check the input with the TypeScript 7 native API
2. Resolve imports and re-exports using the supplied project configuration
3. Order runtime dependencies and diagnose cycles
4. Preserve symbol names when safe, rename conflicts, and rewrite imports to preserve live bindings
5. Keep type-only dependencies as ambient declarations, without their side effects
6. Remove top-level module syntax and print the AST
7. Type-check the generated script before returning it

Resulting TypeScript:

```ts
"use strict";

interface ClashConfig {
  rules?: string[];
}

function buildRules(old: string[]) {
  return ["DOMAIN-SUFFIX,baidu.com,DIRECT", ...old];
}

function main(config: ClashConfig) {
  config.rules = buildRules(config.rules ?? []);
  return config;
}
```

Original declaration names are preserved unless they would collide in the flattened
script or capture a rewritten import reference. Only conflicting dependency bindings
receive a stable `__<8-character hex hash>_<name>` name, for example
`__a3f91c2d_state`. The hash uses the module path relative to the entry directory,
the symbol name, and its binding kind; moving the whole project keeps these names
unchanged. If a generated name is already taken, the tool retries with another hash. Anonymous default exports
and default expression snapshots use `defaultExport` when that name is available.

Then transpile to JavaScript using your preferred tool:

```bash
# Using tsc
tsc dist/script.ts --outFile dist/script.js --target ES2018

# Using esbuild
esbuild dist/script.ts --outfile=dist/script.js --target=es2018

# Using swc
swc dist/script.ts -o dist/script.js
```

No wrappers. No modules. No runtime helpers.

---

## Non-goals (by design)

This project intentionally does **not**:

- ❌ Bundle dependencies like Webpack/Rollup
- ❌ Emit IIFE or UMD wrappers
- ❌ Polyfill runtime features
- ❌ Provide a module loader
- ❌ Modify runtime globals
- ❌ Optimize for browsers or Node

If you want a bundler, use a bundler.

This tool exists specifically for environments where bundlers **do not work**.

---

## Design principles

1. **Runtime minimalism**
   The output must be as simple as possible.

2. **Build-time maximalism**
   Complexity is allowed—encouraged—at build time.

3. **Deterministic output**
   The same input always produces the same script.

4. **Explicit over clever**
   No magic globals, no hidden runtime behavior.

5. **Hostile runtime first**
   If it works in a broken engine, it will work anywhere.

---

## Intended workflow

```text
src/
 ├─ rules.ts
 ├─ utils.ts
 └─ main.ts   ← entry

        ↓

ts-cmacro src/main.ts -o dist/script.ts

        ↓

dist/script.ts   ← flat, top-level TypeScript

        ↓

tsc dist/script.ts --outFile dist/script.js

        ↓

dist/script.js   ← flat, top-level JavaScript
```

You keep full IDE support:

- Type checking
- Go-to-definition
- Refactoring
- Code navigation

The runtime gets none of the complexity.

---

## Status

The implementation supports named/default imports and exports, side-effect imports,
re-exports and export stars, local type imports (including `.d.ts` files), symbol
renaming when required, and live import aliases. Entry declarations keep their authored names so
host runtimes can call `main`.

`tsconfig` / `--project` is explicit; without it, the tool uses ES2018 and strict
checking, with `skipLibCheck` enabled to avoid rechecking standard library declarations. Project options are loaded with TypeScript's config parser, including
`extends`, `paths`, `lib`, and `typeRoots`. TypeScript 7 removes `baseUrl`; use
relative `paths` targets such as `"./lib/*"` instead. Removed or unsupported
compiler options are reported as diagnostics. The entry and its dependencies
form the input program; unrelated files from `include` are not bundled. Module
resolution settings are retained for input checking; output is checked as a script.

TypeScript emit determines which imports survive type erasure, including
`verbatimModuleSyntax`. Entirely unused erased imports contribute no output;
erased bindings used as types still contribute ambient declarations. Literal
initializers in ambient const declarations describe literal types, not runtime values.
Const enum references are inlined during transformation.

Runtime dependency cycles are rejected with the dependency chain. Type-only cycles
are supported. Namespace imports and namespace re-exports support static member
and qualified type references (`utils.value`, `utils.Shape`). Namespace objects,
computed namespace access, and namespace method/tag calls are rejected because
flattening them would require a runtime object or change the call receiver. Use
named imports for function calls.

Declaration-only modules cannot supply runtime values. Dynamic imports, `import()`
types, `import.meta`, deferred imports, `import =`, `export =`, top-level await,
non-ambient namespace/module declarations, and module/global augmentations produce explicit errors.
Ambient namespaces (including nested declarations and declaration files) are preserved. This is a local source
flattener, not a bundler for Node built-ins or runtime packages.

`compact` only changes separators between AST statements. String and template
literal contents are preserved. The output includes a strict-mode directive to
preserve module function behavior.

The project uses TypeScript 7.1.2's native synchronous API and AST API for source
checking, symbol resolution, transformations, printing, and declaration emit. The
native compiler runs through the API transport; compiler programs and parsed source
leases are disposed after each build. Runtime imports are identified from native
compiler emit, and output scripts are validated in a separate program. TypeScript 6
is retained as a development-only dependency because the current typescript-eslint
parser still requires its legacy compiler API.

A 100-module benchmark with 2,000 interfaces and Node types measured the following
changes against commit `ad4265f` on Linux with Node 24.22.2 and TypeScript 6.0.3:

| Scenario                | Programs before → after | Median before | Median after |
| ----------------------- | ----------------------- | ------------- | ------------ |
| Runtime modules         | 3 → 2                   | 1521 ms       | 1195.5 ms    |
| With a type-only module | 5 → 3                   | 1505 ms       | 1253 ms      |

Both scenarios produced identical output SHA-256 hashes before and after optimization.
The times are medians of the last four of five runs; results vary with hardware and
project settings. See [performance measurements](docs/performance.md) for the setup,
output hashes, and reuse limits.

Run `pnpm benchmark` for the default 100-module fixture with three repetitions, or
`pnpm benchmark 500 5` to change the module and repetition counts. The script reports
wall time, native compiler server time/request counts, Program count, and output SHA-256.

The comparison above is a historical TypeScript 6 measurement and does not represent
the current TypeScript 7 native API implementation. Use the benchmark script for
measurements of the current runtime.

The runtime API dependency is pinned to 7.1.2. CI checks that version and runs
regression tests on Node.js 22, 24, and 26 on Linux and Windows. The release workflow
requires this same matrix before publishing.

Node-level source maps match the transformed AST to the parsed TypeScript printer
output. Original nodes retain precise ranges and identifier names; replacement
roots inherit the replaced node's range. Synthetic descendants have no authored
range and fall back to their nearest mapped ancestor. Entire synthetic declarations
remain unmapped.

Automated tests live in `test/*.test.mjs` and create temporary fixtures that
are removed after each test. They cover flattening behavior, diagnostics, source
maps, CLI output, and execution comparisons with TypeScript module emit.

Add focused regression files using the `.test.mjs` suffix and register them in the `test` script; shared fixture and execution helpers live in `test/helpers.mjs`.

Run them with:

```bash
pnpm install --frozen-lockfile
pnpm test
pnpm lint
pnpm format:check
```

---

## Who this is for

You may want this tool if:

- You write JS for constrained or embedded environments
- You maintain large configuration scripts
- You are tired of "just copy-paste everything into one file"
- You want TypeScript ergonomics without runtime cost

If your runtime supports modern ESM—**you probably don’t need this**.

---

## Philosophy summary

> **Use modern tools to generate primitive code.**

That’s it.

---

## License

GPLV3
