# Compiler performance

Run `pnpm benchmark` after installing dependencies. The default fixture contains
100 runtime modules with 20 interfaces each, one optional type-only module with a
module-scope `var` declaration inside a block, and the installed Node types. Both scenarios run
three times. Use `pnpm benchmark 100 5` for five repetitions. Results include wall
time, TypeScript phase timings, Program count, and the output SHA-256.

## Comparison on 2026-12-09

Linux, Node 24.22.2, TypeScript 6.0.3, and `@types/node` 22.20.7. The baseline is
commit `ad4265f`. Both implementations were compiled separately and run with the
same benchmark script, 100 modules, and five repetitions. Times below are the
median of the last four runs for each scenario. Results depend on hardware, GC,
and project settings; these are measurements for this fixture, not CI thresholds.

| Scenario | Programs before → after | Median before | Median after |
| --- | --- | --- | --- |
| Runtime modules | 3 → 2 | 1521 ms | 1195.5 ms |
| With type-only module | 5 → 3 | 1505 ms | 1253 ms |

The two implementations produced identical SHA-256 hashes in each scenario:

- Runtime: `658814d40ab00fc7a6e87591282287669d157e4134478489b21adc0b5d81f0c8`
- Type-only: `f3290bd354d8f37221dbd2723a65275424638b9d6c54eda9deaa349acaea7617`

## What is reused

Input checking prepares an emit-ready Program when doing so preserves option
validity. Runtime emit reuses that Program when its effective compiler options
match. Type-only declaration generation similarly emits directly from its
intermediate Program. Options remain immutable. Different module settings,
output directories, or extension-import requirements can still require a separate
emit Program; these variants reuse source trees and initialize their checker only
when needed.

The input module and the flattened output script still receive separate diagnostic
checks. Type-only builds also need an intermediate Program because their final
ambient declarations change the output source. These stages cannot share a single
semantic model safely.

Each Program reuses its printer. Name reservation walks only the flattened files
and queries ambient globals through the checker once, avoiding recursive walks of
all library and Node type identifiers. Local names in flattened files and ambient
global names remain reserved against generated-name collisions.
