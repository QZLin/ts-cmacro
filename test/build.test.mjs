import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { execFileSync, spawnSync } from "node:child_process";
import * as ts from "@typescript/native/ast";
import { build } from "../dist/index.js";

import { cliPath, fixture, executeFlat, differential } from "./helpers.mjs";

test("named imports, live aliases, conflicting private symbols, shadows and object keys", () => {
  differential({
    "a.ts":
      "export let state = 1; const helper = 2; export function increment(){ state += helper; }",
    "b.ts":
      "const helper = 8; export const state = helper; export const { value } = {value: 7};",
    "main.ts": `import {state as stateA, increment} from './a'; import {state as stateB, value} from './b';
        export function main(){ increment(); const obj = {stateA, value}; const shadow = (stateA: number) => stateA; return [stateA, stateB, obj.stateA, obj.value, shadow(9)]; }`,
  });
});

test("default expressions, identifiers, named and anonymous declarations", () => {
  differential({
    "a.ts": "let value = 2; export default value; value = 9;",
    "b.ts": "export default function(){ return 3; }",
    "c.ts": "export default class { value = 4; }",
    "d.ts": "export default function named(){ return 5; }",
    "main.ts": `import a from './a'; import b from './b'; import C from './c'; import d from './d'; export function main(){ return [a,b(),new C().value,d()]; }`,
  });
});

test("side effects execute once and before importer statements, including late imports", () => {
  differential({
    "init.ts":
      'const g = globalThis as any; g.events = [...(g.events ?? []), "init"];',
    "a.ts":
      'import "./init"; (globalThis as any).events.push("a"); export const a = 1;',
    "main.ts":
      '(globalThis as any).events ??= []; import "./init"; import {a} from "./a"; export function main(){ return [(globalThis as any).events, a]; }',
  });
});

test("barrels, export star, re-export aliases and live re-exported defaults", () => {
  differential({
    "a.ts": "export let value = 1; export function inc(){value++}",
    "barrel.ts":
      'export * from "./a"; export {value as default, value as renamed} from "./a";',
    "main.ts":
      'import value, {renamed, inc} from "./barrel"; export function main(){inc();return [value, renamed]}',
  });
});

test("static namespace members, namespace types and namespace re-exports", () => {
  differential({
    "a.ts": "export const value = 3; export interface Shape { value: number }",
    "barrel.ts": 'export * as utils from "./a";',
    "main.ts":
      'import {utils} from "./barrel"; export function main(){const obj: utils.Shape = {value: utils.value}; return obj.value;}',
  });
});

test("type-only and inline type imports retain types without running initialization", () => {
  differential({
    "types.ts":
      "export interface Shape {value: number}; export const base = 3; (globalThis as any).effect = true;",
    "main.ts":
      'import type {Shape} from "./types"; import {type base} from "./types"; export function main(){const obj: Shape = {value: 2}; const x: typeof base = 3; return [obj.value, x, !!(globalThis as any).effect];}',
  });
});

test("a module reached by both value and type imports initializes once", () => {
  differential({
    "a.ts":
      "export interface Shape {value: number}; export const value = 3; (globalThis as any).count = ((globalThis as any).count ?? 0) + 1;",
    "main.ts":
      'import type {Shape} from "./a"; import {value} from "./a"; export function main(){const x: Shape = {value};return [x.value,(globalThis as any).count]}',
  });
});

test("compact preserves template literal whitespace exactly", () => {
  const files = {
    "main.ts":
      "export function main(){ return `first\n\n\n   \nsecond   \n`; }",
  };
  differential(files, { compact: true });
  differential(files, { compact: false });
});

test("tsconfig extends, paths, lib and strict are honored", () => {
  const f = fixture(
    {
      "base.json":
        '{"compilerOptions":{"strict":false,"lib":["ES2020"],"types":[]}}',
      "lib/a.ts": "export const value = 3;",
      "main.ts":
        'import {value} from "@lib/a"; export function main(x){return value + (x ?? 0)}',
    },
    { paths: { "@lib/*": ["./lib/*"] }, strict: false },
  );
  try {
    const config = JSON.parse(fs.readFileSync(f.tsconfig, "utf8"));
    config.extends = "./base.json";
    delete config.compilerOptions.strict;
    fs.writeFileSync(f.tsconfig, JSON.stringify(config));
    assert.equal(executeFlat(build(f)), 3);
  } finally {
    fs.rmSync(f.dir, { recursive: true, force: true });
  }
});

test("runtime cycles report the full dependency chain", () => {
  const f = fixture({
    "main.ts": 'import "./a";',
    "a.ts": 'import "./b";',
    "b.ts": 'import "./main";',
  });
  try {
    assert.throws(
      () => build(f),
      /Circular runtime dependency:.*main.ts.*a.ts.*b.ts.*main.ts/,
    );
  } finally {
    fs.rmSync(f.dir, { recursive: true, force: true });
  }
});

test("type-only cycles are allowed", () => {
  differential({
    "a.ts": 'import type {B} from "./b"; export interface A {b?: B}',
    "b.ts": 'import type {A} from "./a"; export interface B {a?: A}',
    "main.ts":
      'import type {A} from "./a"; export function main(){ const a: A = {}; return !!a.b; }',
  });
});

test("unsupported namespace objects and external modules fail explicitly", () => {
  for (const files of [
    {
      "a.ts": "export const value = 1;",
      "main.ts":
        'import * as utils from "./a"; export function main(){return Object.keys(utils)}',
    },
    {
      "a.d.ts": "export const value: number;",
      "main.ts":
        'import {value} from "./a"; export function main(){return value}',
    },
  ]) {
    const f = fixture(files);
    try {
      assert.throws(
        () => build(f),
        /Namespace objects|declaration-only module/,
      );
    } finally {
      fs.rmSync(f.dir, { recursive: true, force: true });
    }
  }
});

test("output validation rejects conflicting global declarations in CJS and ESM projects", () => {
  for (const type of ["commonjs", "module"]) {
    const f = fixture({
      "package.json": JSON.stringify({ type }),
      "main.ts": "export const Array = 1; export function main(){return Array}",
    });
    try {
      assert.throws(() => build(f), /TS2451.*Array/, type);
    } finally {
      fs.rmSync(f.dir, { recursive: true, force: true });
    }
  }
});

test("default snapshots survive multiple re-export and local import aliases", () => {
  differential({
    "a.ts": "let x = 2; export default x; x = 5;",
    "b.ts": 'export {default as value} from "./a";',
    "c.ts": 'import {value as local} from "./b"; export {local as result};',
    "main.ts":
      'import {result} from "./c"; export function main(){return result}',
  });
});

test("nested module-scope var declarations are renamed and binding keys are preserved", () => {
  differential({
    "a.ts": "if (true) {var value = 2;} export function read(){return value!}",
    "b.ts": "var value = 3; export function read(){return value}",
    "main.ts":
      'import {read as a} from "./a"; import {read as b} from "./b"; export function main(){return [a(),b()]}',
  });
});

test("local declaration files can be imported as types", () => {
  differential({
    "shape.d.ts": "export interface Shape { value: number }",
    "main.ts":
      'import type {Shape} from "./shape"; export function main(){const x: Shape = {value: 3};return x.value}',
  });
});

test("module functions keep strict receiver semantics", () => {
  differential({
    "a.ts":
      "export function receiver(this: unknown){ return this === undefined; }",
    "main.ts":
      'import {receiver as call} from "./a"; export function main(){return call()}',
  });
});

test("namespace calls fail instead of silently changing this", () => {
  const f = fixture({
    "a.ts": "export function receiver(this: unknown){ return this; }",
    "main.ts":
      'import * as ns from "./a"; export function main(){return ns.receiver()}',
  });
  try {
    assert.throws(() => build(f), /Namespace method calls/);
  } finally {
    fs.rmSync(f.dir, { recursive: true, force: true });
  }
});

test("module-level this, including lexical arrows, becomes undefined", () => {
  const f = fixture({
    "main.ts":
      "const receiver = this; const arrow = () => this; export function main(){return [receiver === undefined, arrow() === undefined]}",
  });
  try {
    assert.deepEqual(executeFlat(build(f)), [true, true]);
  } finally {
    fs.rmSync(f.dir, { recursive: true, force: true });
  }
});

test("source diagnostics and invalid project files are reported", () => {
  const f = fixture({ "main.ts": 'export const value: number = "bad";' });
  try {
    assert.throws(() => build(f), /not assignable/);
    fs.writeFileSync(f.tsconfig, "{ broken");
    assert.throws(() => build(f), /tsconfig.json/);
    assert.throws(
      () => build({ ...f, tsconfig: path.join(f.dir, "missing.json") }),
      /missing.json/,
    );
  } finally {
    fs.rmSync(f.dir, { recursive: true, force: true });
  }
});

test("implicit type imports and unused value imports follow TypeScript import elision", () => {
  differential({
    "a.ts":
      "export interface Shape {value: number}; export const unused = 3; (globalThis as any).effect = true;",
    "main.ts":
      'import {Shape, unused} from "./a"; export function main(){const x: Shape = {value: 2};return [x.value, !!(globalThis as any).effect]}',
  });
});

test("verbatimModuleSyntax keeps the side effect of an inline-only type import", () => {
  const f = fixture(
    {
      "a.ts":
        "export interface Shape {value: number}; (globalThis as any).effect = true;",
      "main.ts":
        'import {type Shape} from "./a"; export function main(){const x: Shape = {value: 2}; return [x.value, !!(globalThis as any).effect]}',
    },
    { verbatimModuleSyntax: true },
  );
  try {
    assert.deepEqual(executeFlat(build(f)), [2, true]);
  } finally {
    fs.rmSync(f.dir, { recursive: true, force: true });
  }
});

test("rewritten .ts module extensions still contribute runtime dependencies", () => {
  const f = fixture(
    {
      "a.ts": "export const value = 3;",
      "main.ts":
        'import {value} from "./a.ts"; export function main(){return value}',
    },
    { rewriteRelativeImportExtensions: true },
  );
  try {
    assert.equal(executeFlat(build(f)), 3);
  } finally {
    fs.rmSync(f.dir, { recursive: true, force: true });
  }
});

test("named default interfaces support type imports", () => {
  differential({
    "a.ts": "export default interface Shape {value:number}",
    "main.ts":
      'import type Shape from "./a"; export function main(){const x: Shape = {value:3};return x.value}',
  });
});

test("type-only exported vars inside blocks contribute ambient declarations", () => {
  differential({
    "a.ts": "if (true) {var value = 2;} export {value};",
    "main.ts":
      'import type {value} from "./a"; export function main(){const x: typeof value = 3;return x}',
  });
});

test("the README Clash configuration example builds", () => {
  const f = fixture({
    "types.ts": "export interface ClashConfig {rules?: string[]}",
    "rules.ts":
      'export function buildRules(old: string[]){return ["DOMAIN-SUFFIX,baidu.com,DIRECT", ...old]}',
    "main.ts":
      'import {buildRules} from "./rules"; import type {ClashConfig} from "./types"; function main(config: ClashConfig = {}){config.rules = buildRules(config.rules ?? []);return config}',
  });
  try {
    assert.deepEqual(executeFlat(build(f)), {
      rules: ["DOMAIN-SUFFIX,baidu.com,DIRECT"],
    });
  } finally {
    fs.rmSync(f.dir, { recursive: true, force: true });
  }
});

test("CLI project/compact/output options work and failures do not overwrite output", () => {
  const f = fixture({ "main.ts": "export function main(){return 3}" });
  const cli = cliPath;
  const output = path.join(f.dir, "script.ts");
  try {
    execFileSync(process.execPath, [
      cli,
      f.entry,
      "--project",
      f.tsconfig,
      "--compact",
      "--output",
      output,
    ]);
    assert.equal(executeFlat(fs.readFileSync(output, "utf8")), 3);
    assert.match(
      execFileSync(process.execPath, [cli, "--help"], { encoding: "utf8" }),
      /--project/,
    );
    const before = fs.readFileSync(output, "utf8");
    fs.writeFileSync(f.entry, 'export const x: number = "bad"');
    const failed = spawnSync(
      process.execPath,
      [cli, f.entry, "-p", f.tsconfig, "-o", output],
      { encoding: "utf8" },
    );
    assert.notEqual(failed.status, 0);
    assert.match(failed.stderr, /not assignable/);
    assert.equal(fs.readFileSync(output, "utf8"), before);
  } finally {
    fs.rmSync(f.dir, { recursive: true, force: true });
  }
});

test("const enum imports inline constants without executing a type-only dependency", () => {
  differential({
    "a.ts":
      'export const enum E { A = -2, B = "b" }; (globalThis as any).effect = true;',
    "main.ts":
      'import {E} from "./a"; export function main(){return [E.A,E["B"],!!(globalThis as any).effect]}',
  });
});

test("noEmit projects with allowImportingTsExtensions are accepted", () => {
  const f = fixture(
    {
      "a.ts": "export const value = 3;",
      "main.ts":
        'import {value} from "./a.ts"; export function main(){return value}',
    },
    { noEmit: true, allowImportingTsExtensions: true },
  );
  try {
    assert.equal(executeFlat(build(f)), 3);
  } finally {
    fs.rmSync(f.dir, { recursive: true, force: true });
  }
});

test("unique module declarations retain their names without generated prefixes", () => {
  const code = differential({
    "types.ts": "export interface Shape {value: number}",
    "a.ts":
      "export let counter = 1; const helper = 2; export function increment(){counter += helper}",
    "b.ts": "export class Model {value = 4}",
    "main.ts":
      'import type {Shape} from "./types"; import {counter as value, increment} from "./a"; import {Model} from "./b"; export function main(){increment();const obj: Shape = {value};return [obj.value,new Model().value]}',
  });
  assert.doesNotMatch(code, /__[0-9a-f]{8}_/);
  for (const name of [
    "Shape",
    "counter",
    "helper",
    "increment",
    "Model",
    "main",
  ])
    assert.match(code, new RegExp(`\\b${name}\\b`));
});

test("only conflicting declarations are prefixed, with entry names taking priority", () => {
  const code = differential({
    "a.ts": "export const state = 1; export function first(){return state}",
    "b.ts": "export const state = 2; export function second(){return state}",
    "main.ts":
      'import {first} from "./a"; import {second} from "./b"; const state = 3; export function main(){return [first(),second(),state]}',
  });
  assert.match(code, /const state = 3/);
  assert.equal((code.match(/const __[0-9a-f]{8}_state/g) ?? []).length, 2);
  assert.doesNotMatch(code, /__[0-9a-f]{8}_(first|second|main)/);
});

test("import aliases cannot be captured by parameters or object shorthand locals", () => {
  const code = differential({
    "a.ts": "export let value = 1; export function increment(){value++}",
    "main.ts":
      'import {value as current, increment} from "./a"; function read(value: number){increment();return {current,value}} export function main(){return read(9)}',
  });
  assert.match(code, /let __[0-9a-f]{8}_value = 1/);
  assert.doesNotMatch(code, /__[0-9a-f]{8}_increment/);
});

test("unrelated nested locals do not force declaration prefixes", () => {
  const code = differential({
    "a.ts": "export const value = 3; export function read(){return value}",
    "main.ts":
      'import {read} from "./a"; function other(value: number){return value} export function main(){return [read(),other(9)]}',
  });
  assert.doesNotMatch(code, /__[0-9a-f]{8}_/);
});

test("a generated default binding uses a readable name when unambiguous", () => {
  const code = differential({
    "a.ts": "export default function(){return 3}",
    "main.ts": 'import run from "./a"; export function main(){return run()}',
  });
  assert.match(code, /function defaultExport\(/);
  assert.doesNotMatch(code, /__[0-9a-f]{8}_/);
});

test("global declarations that would collide are still avoided", () => {
  const code = differential({
    "a.ts": "export const Array = 3;",
    "main.ts":
      'import {Array as value} from "./a"; export function main(){return [value,Array.isArray([])]}',
  });
  assert.match(code, /const __[0-9a-f]{8}_Array = 3/);
});

test("erased type parameters do not capture imported constructor calls", () => {
  const code = differential({
    "a.ts": "export class Model {value = 3}",
    "main.ts":
      'import {Model as Constructor} from "./a"; function create<Model>(){return new Constructor().value} export function main(){return create<number>()}',
  });
  assert.doesNotMatch(code, /__[0-9a-f]{8}_/);
});

test("inlined const enum accesses do not require renaming for local shadows", () => {
  const code = differential({
    "a.ts": "export const enum E {Value = 3}",
    "main.ts":
      'import {E as Constants} from "./a"; function read(E: number){return [Constants.Value,E]} export function main(){return read(9)}',
  });
  assert.doesNotMatch(code, /__[0-9a-f]{8}_/);
});

test("synthetic default bindings give priority to authored names, including in the entry", () => {
  for (const files of [
    {
      "a.ts": "const defaultExport = 3; export default defaultExport;",
      "main.ts":
        'import value from "./a"; export function main(){return value}',
    },
    {
      "main.ts":
        "const defaultExport = 3; export default defaultExport; export function main(){return defaultExport}",
    },
  ]) {
    const code = differential(files);
    assert.match(code, /const defaultExport = 3/);
    assert.match(code, /const __[0-9a-f]{8}_defaultExport = defaultExport/);
  }
});

test("conflicting symbol hashes remain stable across rebuilds, relocation and unrelated imports", () => {
  const files = {
    "a.ts": "export const state = 1;",
    "main.ts":
      'import {state as value} from "./a"; const state = 3; export function main(){return [value,state]}',
  };
  const first = fixture(files);
  const relocated = fixture(files);
  try {
    const code = build(first);
    assert.equal(build(first), code);
    assert.equal(build(relocated), code);
    const name = code.match(/const (__[0-9a-f]{8}_state) = 1/)[1];
    assert.deepEqual(executeFlat(code), [1, 3]);
    fs.writeFileSync(
      path.join(first.dir, "other.ts"),
      "export const other = 4;",
    );
    fs.writeFileSync(
      first.entry,
      'import {other} from "./other"; ' +
        files["main.ts"].replace(
          "return [value,state]",
          "return [value,state,other]",
        ),
    );
    const extended = build(first);
    assert.ok(extended.includes(`const ${name} = 1`));
    assert.deepEqual(executeFlat(extended), [1, 3, 4]);
  } finally {
    fs.rmSync(first.dir, { recursive: true, force: true });
    fs.rmSync(relocated.dir, { recursive: true, force: true });
  }
});

test("hash naming retries when an authored identifier already occupies the generated name", () => {
  const f = fixture({
    "a.ts": "export const state = 1;",
    "main.ts":
      'import {state as value} from "./a"; const state = 3; export function main(){return [value,state]}',
  });
  try {
    const original = build(f).match(/const (__[0-9a-f]{8}_state) = 1/)[1];
    fs.writeFileSync(
      f.entry,
      `import {state as value} from "./a"; const state = 3; const ${original} = 9; export function main(){return [value,state,${original}]}`,
    );
    const code = build(f);
    const replacement = code.match(/const (__[0-9a-f]{8}_state) = 1/)[1];
    assert.notEqual(replacement, original);
    assert.ok(code.includes(`const ${original} = 9`));
    assert.deepEqual(executeFlat(code), [1, 3, 9]);
  } finally {
    fs.rmSync(f.dir, { recursive: true, force: true });
  }
});

test("all non-ambient module declarations are rejected before generation", () => {
  for (const declaration of [
    "namespace Utils { export const value = 1; export function getValue(){return value} }",
    "module Utils { export const value = 1; }",
    "namespace Outer.Inner { export const value = 1; }",
    "namespace Outer { export namespace Inner { export const value = 1; } }",
    "declare namespace Utils { interface Shape {} } namespace Utils { export const value = 1; }",
  ]) {
    const f = fixture({
      "main.ts": declaration + " export function main(){return 1}",
    });
    try {
      assert.throws(
        () => build(f),
        /main\.ts:\d+:\d+ - non-ambient namespace and module declarations/,
      );
    } finally {
      fs.rmSync(f.dir, { recursive: true, force: true });
    }
  }
  const f = fixture({
    "lib.ts": "export namespace Utils { export const value = 1; }",
    "main.ts":
      'import type {Utils} from "./lib"; export function main(){return 1}',
  });
  try {
    assert.throws(() => build(f), /lib\.ts:\d+:\d+ - non-ambient/);
  } finally {
    fs.rmSync(f.dir, { recursive: true, force: true });
  }
});

test("ambient namespaces preserve nested and declaration-file ambient contexts", () => {
  for (const files of [
    {
      "main.ts":
        "declare namespace Outer.Inner { interface Shape {value: number} } export function main(){const x: Outer.Inner.Shape = {value: 1}; return x.value}",
    },
    {
      "main.ts":
        "declare namespace Outer { namespace Inner { interface Shape {value: number} } } export function main(){const x: Outer.Inner.Shape = {value: 1}; return x.value}",
    },
    {
      "types.d.ts":
        "export namespace Outer { namespace Inner { interface Shape {value: number} } }",
      "main.ts":
        'import type {Outer} from "./types"; export function main(){const x: Outer.Inner.Shape = {value: 1}; return x.value}',
    },
  ]) {
    const f = fixture(files);
    try {
      assert.equal(executeFlat(build(f)), 1);
    } finally {
      fs.rmSync(f.dir, { recursive: true, force: true });
    }
  }
});

test("replacement origins do not spread into synthetic descendants", async () => {
  const { NodeOrigins } = await import("../dist/origin.js");
  const { parseSource } = await import("../dist/program.js");
  const source = parseSource("origins.ts", "const value = 2; value;");
  const original = source.statements[1].expression;
  const origins = new NodeOrigins();
  origins.register(source);
  const literal = ts.factory.createNumericLiteral("2", ts.TokenFlags.None);
  const replacement = ts.factory.createPrefixUnaryExpression(
    undefined,
    ts.SyntaxKind.MinusToken,
    literal,
  );
  origins.inherit(replacement, original);
  assert.equal(origins.get(replacement), origins.get(original));
  assert.equal(origins.get(literal), undefined);
  assert.equal(origins.get(original).name, "value");
});

test("compiler-loaded side-effect scripts resolve paths and JavaScript extension substitution", () => {
  for (const specifier of ["./init.js", "@scripts/init"]) {
    const f = fixture(
      {
        "init.ts": "(globalThis as any).initialized = 9;",
        "main.ts": `import "${specifier}"; export function main(){return (globalThis as any).initialized}`,
      },
      { paths: { "@scripts/*": ["./*"] } },
    );
    try {
      assert.equal(executeFlat(build(f)), 9);
    } finally {
      fs.rmSync(f.dir, { recursive: true, force: true });
    }
  }
});

test("node maps use UTF-16 columns with comments and repeated identifier text", async () => {
  const { SourceMap } = await import("node:module");
  const source =
    'export function main(){\n  const value = 7;\n  /* value */ const text = "😀 value"; return [text, value, value + 1];\n}';
  const f = fixture({ "main.ts": source });
  try {
    for (const compact of [false, true]) {
      const { code, map } = build({ ...f, compact, sourceMap: "external" });
      const consumer = new SourceMap(JSON.parse(map));
      const lines = code.split("\n");
      const line = lines.findIndex((line) => line.includes("return ["));
      const start = lines[line].indexOf("return [");
      const authored = source.split("\n")[2];
      const authoredStart = authored.indexOf("return [");
      for (const token of ["text", "value,", "value +"]) {
        const location = consumer.findEntry(
          line,
          lines[line].indexOf(token, start),
        );
        assert.equal(location.originalLine, 2);
        assert.equal(
          location.originalColumn,
          authored.indexOf(token, authoredStart),
        );
        assert.equal(
          location.name,
          token.startsWith("value") ? "value" : "text",
        );
      }
    }
  } finally {
    fs.rmSync(f.dir, { recursive: true, force: true });
  }
});
