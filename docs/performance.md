# Compiler performance

Run `pnpm benchmark` after installing dependencies. The default fixture contains
100 runtime modules with 20 interfaces each, one optional type-only module with a
module-scope `var` declaration inside a block, and the installed Node types. Both scenarios run
three times. Use `pnpm benchmark 100 5` for five repetitions. Results include wall
time, TypeScript native-server time and request/transfer counts, Program count, and
the output SHA-256.

## Comparison on 2026-12-09

Linux, Node 24.22.2, TypeScript 6.0.3, and `@types/node` 22.20.7. The baseline is
commit `ad4265f`. Both implementations were compiled separately and run with the
same benchmark script, 100 modules, and five repetitions. Times below are the
median of the last four runs for each scenario. Results depend on hardware, GC,
and project settings; these are measurements for this fixture, not CI thresholds.

| Scenario              | Programs before → after | Median before | Median after |
| --------------------- | ----------------------- | ------------- | ------------ |
| Runtime modules       | 3 → 2                   | 1521 ms       | 1195.5 ms    |
| With type-only module | 5 → 3                   | 1505 ms       | 1253 ms      |

The two implementations produced identical SHA-256 hashes in each scenario:

- Runtime: `658814d40ab00fc7a6e87591282287669d157e4134478489b21adc0b5d81f0c8`
- Type-only: `f3290bd354d8f37221dbd2723a65275424638b9d6c54eda9deaa349acaea7617`

This comparison predates the TypeScript 7 native API migration and documents the
former TypeScript 6 Compiler API implementation. It is not a baseline for the
current runtime; rerun the benchmark before making performance comparisons.

## Current implementation

The benchmark reads request timings from the TypeScript 7 native API transport.
Each build creates and disposes native API programs for input checking, emit, and
output validation. Type-only builds also create an intermediate program for ambient
declaration emit. Program counts therefore include those separate validation and
emit stages.

Name reservation walks flattened source files and queries ambient globals through
the checker once. Local names and ambient globals remain reserved against generated
name collisions.
