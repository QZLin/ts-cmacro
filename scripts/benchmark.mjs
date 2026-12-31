import fs from "node:fs";
import { createHash } from "node:crypto";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { performance } from "node:perf_hooks";
import { build } from "../dist/index.js";
import { getProgramCount, resetProgramCount } from "../dist/program.js";

const root = fileURLToPath(new URL("../", import.meta.url));
const dir = fs.mkdtempSync(path.join(os.tmpdir(), "ts-cmacro-benchmark-"));
const timingDir = path.join(dir, "timings");
const previousTimingDir = process.env.TS_API_TIMING_DIR;
const count = Number(process.argv[2] ?? 100);
const runs = Number(process.argv[3] ?? 3);
if (![count, runs].every((value) => Number.isSafeInteger(value) && value > 0)) {
  fs.rmSync(dir, { recursive: true, force: true });
  throw new Error("Module and run counts must be positive integers");
}
try {
  const imports = [];
  const values = [];
  for (let i = 0; i < count; i++) {
    fs.writeFileSync(
      path.join(dir, `module${i}.ts`),
      Array.from(
        { length: 20 },
        (_, j) => `export interface Model${j} { value: number; label: string }`,
      ).join("\n") + `\nexport const value = ${i};\n`,
    );
    imports.push(`import {value as value${i}} from "./module${i}";`);
    values.push(`value${i}`);
  }
  fs.writeFileSync(
    path.join(dir, "types.ts"),
    "export interface Shape {value: number}; if (true) {var item: Shape = {value: 1};} export {item};",
  );
  fs.writeFileSync(
    path.join(dir, "main.ts"),
    imports.join("\n") +
      '\nimport type {item} from "./types";\nexport function main(){const result: typeof item = {value: ' +
      values.join(" + ") +
      "}; return result.value}\n",
  );
  const entry = path.join(dir, "main.ts");
  fs.mkdirSync(timingDir);
  process.env.TS_API_TIMING_DIR = timingDir;
  const tsconfig = path.join(dir, "tsconfig.json");
  fs.writeFileSync(
    tsconfig,
    JSON.stringify({
      compilerOptions: {
        target: "ES2020",
        module: "ESNext",
        strict: true,
        skipLibCheck: true,
        types: ["node"],
        typeRoots: [path.join(root, "node_modules/@types")],
      },
    }),
  );
  for (const typeOnly of [false, true]) {
    const original = fs.readFileSync(entry, "utf8");
    if (!typeOnly)
      fs.writeFileSync(
        entry,
        original
          .replace(
            'import type {item} from "./types";',
            "type item = {value: number};",
          )
          .replace("typeof item", "item"),
      );
    for (let run = 0; run < runs; run++) {
      const previousTimingFiles = new Set(fs.readdirSync(timingDir));
      resetProgramCount();
      const start = performance.now();
      const code = build({ entry, tsconfig });
      const timingFile = fs
        .readdirSync(timingDir)
        .find((name) => !previousTimingFiles.has(name));
      if (!timingFile) throw new Error("Missing TypeScript API timing data");
      const measurements = JSON.parse(
        fs.readFileSync(path.join(timingDir, timingFile), "utf8"),
      ).timing;
      console.log(
        JSON.stringify({
          typeOnly,
          run: run + 1,
          modules: count,
          ms: Math.round(performance.now() - start),
          programs: getProgramCount(),
          bytes: code.length,
          outputSha256: createHash("sha256").update(code).digest("hex"),
          nativeCompiler: {
            serverMs: Math.round(measurements.totals.serverTimeMs),
            requests: measurements.totals.requestCount,
            nodesFetched: measurements.totals.nodesFetched,
            bytesSent: measurements.totals.bytesSent,
            bytesReceived: measurements.totals.bytesReceived,
          },
        }),
      );
    }
    fs.writeFileSync(entry, original);
  }
} finally {
  if (previousTimingDir === undefined) delete process.env.TS_API_TIMING_DIR;
  else process.env.TS_API_TIMING_DIR = previousTimingDir;
  fs.rmSync(dir, { recursive: true, force: true });
}
