import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import vm from "node:vm";
import { fileURLToPath } from "node:url";
import { API, ModuleKind, ScriptTarget } from "@typescript/native/sync";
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
  const api = new API({ cwd: process.cwd() });
  try {
    const { outputText } = api.transpileModule(
      code + "\n globalThis.result = main();",
      {
        compilerOptions: {
          target: ScriptTarget.ES2020,
          module: ModuleKind.None,
        },
      },
    );
    const context = vm.createContext({});
    vm.runInContext(outputText, context);
    return JSON.parse(JSON.stringify(context.result));
  } finally {
    api.close();
  }
}

export function executeModules(dir) {
  const cache = new Map();
  const context = vm.createContext({});
  const api = new API({ cwd: dir });
  const program = api.createProgram([path.join(dir, "main.ts")], {
    target: ScriptTarget.ES2020,
    module: ModuleKind.CommonJS,
    types: [],
    strict: true,
  });
  const emitted = new Map(
    [...program.emitToString().outputFiles].map(([filename, file]) => [
      path.resolve(filename),
      file.text,
    ]),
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
  try {
    return JSON.parse(JSON.stringify(load(path.join(dir, "main.ts")).main()));
  } finally {
    program.dispose();
    api.close();
  }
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
