import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import vm from "node:vm";
import { fileURLToPath } from "node:url";
import ts from "typescript";
import { build } from "../dist/index.js";

export const cliPath = fileURLToPath(
  new URL("../dist/cli.js", import.meta.url),
);

export function fixture(files, config = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "ts-cmacro-"));
  for (const [name, code] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(dir, name)), { recursive: true });
    fs.writeFileSync(path.join(dir, name), code);
  }
  const project = path.join(dir, "tsconfig.json");
  fs.writeFileSync(
    project,
    JSON.stringify({
      compilerOptions: {
        target: "ES2020",
        strict: true,
        types: [],
        lib: ["ES2020"],
        ...config,
      },
    }),
  );
  return { dir, entry: path.join(dir, "main.ts"), tsconfig: project };
}

export function executeFlat(code) {
  const { outputText } = ts.transpileModule(
    code + "\n globalThis.result = main();",
    {
      compilerOptions: {
        target: ts.ScriptTarget.ES2020,
        module: ts.ModuleKind.None,
      },
    },
  );
  const context = vm.createContext({});
  vm.runInContext(outputText, context);
  return JSON.parse(JSON.stringify(context.result));
}

export function executeModules(dir) {
  const cache = new Map();
  const context = vm.createContext({});
  const program = ts.createProgram([path.join(dir, "main.ts")], {
    target: ts.ScriptTarget.ES2020,
    module: ts.ModuleKind.CommonJS,
    types: [],
    strict: true,
  });
  const emitted = new Map();
  program.emit(undefined, (filename, code) =>
    emitted.set(path.resolve(filename), code),
  );
  function load(filename) {
    if (cache.has(filename)) return cache.get(filename).exports;
    const module = { exports: {} };
    cache.set(filename, module);
    const code = emitted.get(filename.replace(/\.ts$/, ".js"));
    assert.ok(code, `Missing compiled module: ${filename}`);
    const fn = vm.runInContext(
      `(function(require,module,exports){${code}\n})`,
      context,
    );
    fn(
      (spec) => load(path.resolve(path.dirname(filename), spec + ".ts")),
      module,
      module.exports,
    );
    return module.exports;
  }
  return JSON.parse(JSON.stringify(load(path.join(dir, "main.ts")).main()));
}

export function differential(files, options = {}) {
  const f = fixture(files);
  try {
    const code = build({ ...f, ...options });
    assert.deepEqual(executeFlat(code), executeModules(f.dir));
    assert.doesNotMatch(code, /\b(?:import|export)\s/);
    return code;
  } finally {
    fs.rmSync(f.dir, { recursive: true, force: true });
  }
}
