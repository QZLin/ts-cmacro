import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { build } from "../dist/index.js";
import { cliPath, fixture, executeFlat, differential } from "./helpers.mjs";

test("unused erased cyclic imports produce neither effects nor unused ambient bindings", () => {
  const code = differential({
    "a.ts": 'import {b} from "./b"; export const a = 1;',
    "b.ts":
      'import {a} from "./a"; export const b = 2; (globalThis as any).effect = true;',
    "main.ts":
      'import {a} from "./a"; export function main(){return [a, !!(globalThis as any).effect]}',
  });
  assert.doesNotMatch(code, /\bdeclare\b|\bconst b\b/);
});

test("erased imports referenced in shorthand or re-exports retain their types", () => {
  for (const body of [
    "export function main(){const obj: {value: typeof value} = {value: 3}; return obj.value}",
    "export type {value}; export function main(){return 3}",
  ]) {
    const f = fixture({
      "lib.ts": "export const value = 3;",
      "main.ts": 'import type {value} from "./lib"; ' + body,
    });
    try {
      const code = build(f);
      assert.match(code, /declare const value/);
      assert.equal(executeFlat(code), 3);
    } finally {
      fs.rmSync(f.dir, { recursive: true, force: true });
    }
  }
  differential({
    "lib.ts": "export const value = 3;",
    "main.ts":
      'import {value} from "./lib"; export function main(){return {value}}',
  });
});

test("CLI creates nested output directories and reports errors without stacks", () => {
  const f = fixture({
    "main.ts":
      "export function main(config: Record<string, unknown>){return config}",
  });
  try {
    const output = path.join(f.dir, "new", "nested", "script.ts");
    const run = (args) =>
      spawnSync(process.execPath, [cliPath, ...args], {
        encoding: "utf8",
        cwd: f.dir,
      });
    const good = run([f.entry, "-o", output, "--source-map", "external"]);
    assert.equal(good.status, 0, good.stderr);
    assert.ok(fs.existsSync(output + ".map"));
    const before = fs.readFileSync(output, "utf8");
    fs.writeFileSync(f.entry, "export const broken: number = 'wrong';");
    const bad = run([f.entry, "-o", output]);
    assert.notEqual(bad.status, 0);
    assert.match(bad.stderr, /ts-cmacro: .*main\.ts:1:\d+ - TS2322/);
    assert.doesNotMatch(bad.stderr, /\n\s+at /);
    assert.equal(fs.readFileSync(output, "utf8"), before);
    const missing = run([path.join(f.dir, "missing.ts")]);
    assert.notEqual(missing.status, 0);
    assert.doesNotMatch(missing.stderr, /\n\s+at /);
    const blocked = path.join(f.dir, "blocked");
    fs.writeFileSync(blocked, "file");
    fs.writeFileSync(f.entry, "export const value = 1;");
    const writeError = run([f.entry, "-o", path.join(blocked, "script.ts")]);
    assert.notEqual(writeError.status, 0);
    assert.match(writeError.stderr, /ts-cmacro:/);
    assert.doesNotMatch(writeError.stderr, /\n\s+at /);
  } finally {
    fs.rmSync(f.dir, { recursive: true, force: true });
  }
});

test("default strict checks and explicit project overrides remain effective", () => {
  const f = fixture(
    { "main.ts": "export function main(config){return config}" },
    { strict: false },
  );
  try {
    assert.throws(() => build({ entry: f.entry }), /TS7006/);
    assert.match(build(f), /function main/);
  } finally {
    fs.rmSync(f.dir, { recursive: true, force: true });
  }
});

test("inferred type-only block variables reference renamed types", () => {
  const f = fixture({
    "types.ts":
      "export interface Shape {value: number}; if (true) {var item: Shape = {value: 1};} export {item};",
    "main.ts":
      'import type {item} from "./types"; interface Shape {other: string}; export function main(){const x: typeof item = {value: 1}; return x.value}',
  });
  try {
    const code = build(f);
    const renamed = code.match(/interface (__[a-f0-9]+_Shape)/)?.[1];
    assert.ok(renamed);
    assert.ok(code.includes(`declare var item: ${renamed};`));
    assert.equal(executeFlat(code), 1);
  } finally {
    fs.rmSync(f.dir, { recursive: true, force: true });
  }
});

test("explicit projects retain the documented deprecation compatibility policy", () => {
  const f = fixture(
    { "main.ts": "export function main(){return 1}" },
    {
      baseUrl: ".",
      ignoreDeprecations: "5.0",
    },
  );
  try {
    assert.equal(executeFlat(build(f)), 1);
    fs.writeFileSync(f.entry, "export const value: number = 'wrong';");
    assert.throws(() => build(f), /TS2322/);
  } finally {
    fs.rmSync(f.dir, { recursive: true, force: true });
  }
});

test("virtual compiler files accept either path separator through validation and emit", async () => {
  const { CompilerProgram, diagnostics } = await import("../dist/program.js");
  const entry = path.join(process.cwd(), "__virtual_separator_test__.ts");
  const program = new CompilerProgram(
    entry,
    { noEmit: true, types: [] },
    undefined,
    {
      [entry.replaceAll("/", "\\")]: "const value: number = 1;",
    },
  );
  try {
    diagnostics(program);
    assert.ok(program.getSourceFile(entry));
    assert.match(program.declarations(), /declare const value: number/);
  } finally {
    program.close();
  }
});
