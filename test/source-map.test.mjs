import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { execFileSync, spawnSync } from "node:child_process";
import { build } from "../dist/index.js";
import { fixture, executeFlat } from "./helpers.mjs";

test("source maps locate dependency and entry statements in both separator modes", async () => {
  const { SourceMap } = await import("node:module");
  const f = fixture({
    "lib.ts":
      "export const value = 7;\nexport function helper() {\n  return value;\n}",
    "main.ts":
      'import { helper } from "./lib";\nexport function main() {\n  return helper();\n}',
  });
  try {
    for (const compact of [false, true]) {
      const output = path.join(f.dir, "dist", "script space.ts");
      const result = build({ ...f, output, compact, sourceMap: "external" });
      const payload = JSON.parse(result.map);
      assert.equal(payload.version, 3);
      assert.equal(payload.file, "script space.ts");
      assert.deepEqual(payload.sources, ["../lib.ts", "../main.ts"]);
      assert.equal(
        payload.sourcesContent[0],
        fs.readFileSync(path.join(f.dir, "lib.ts"), "utf8"),
      );
      const map = new SourceMap(payload);
      for (const name of ["helper", "main"]) {
        const line = result.code
          .split("\n")
          .findIndex((line) => line.startsWith(`function ${name}(`));
        const location = map.findEntry(line, 0);
        assert.equal(
          location.originalSource,
          name === "helper" ? "../lib.ts" : "../main.ts",
        );
        assert.equal(location.originalLine, 1);
      }
      assert.match(result.code, /sourceMappingURL=script%20space.ts.map/);
      const inline = build({ ...f, output, compact, sourceMap: "inline" });
      assert.equal(
        Buffer.from(inline.split("base64,")[1].trim(), "base64").toString(),
        result.map,
      );
      assert.equal(executeFlat(inline), 7);
      assert.doesNotMatch(build(f), /sourceMappingURL/);
    }
  } finally {
    fs.rmSync(f.dir, { recursive: true, force: true });
  }
});

test("CLI writes external maps and supports inline stdout", () => {
  const f = fixture({ "main.ts": "export const value = 1;" });
  try {
    const output = path.join(f.dir, "script.ts");
    execFileSync(process.execPath, [
      "dist/cli.js",
      f.entry,
      "-p",
      f.tsconfig,
      "-o",
      output,
      "--source-map",
      "external",
    ]);
    assert.match(
      fs.readFileSync(output, "utf8"),
      /sourceMappingURL=script.ts.map/,
    );
    assert.equal(
      JSON.parse(fs.readFileSync(output + ".map", "utf8")).version,
      3,
    );
    const inline = execFileSync(
      process.execPath,
      ["dist/cli.js", f.entry, "-p", f.tsconfig, "--source-map", "inline"],
      { encoding: "utf8" },
    );
    assert.match(inline, /sourceMappingURL=data:application\/json/);
    const missingOutput = spawnSync(
      process.execPath,
      ["dist/cli.js", f.entry, "--source-map", "external"],
      { encoding: "utf8" },
    );
    assert.notEqual(missingOutput.status, 0);
    assert.match(missingOutput.stderr, /requires --output/);
  } finally {
    fs.rmSync(f.dir, { recursive: true, force: true });
  }
});

test("source maps preserve renamed statement origins and leave synthetic declarations unmapped", async () => {
  const { SourceMap } = await import("node:module");
  const f = fixture({
    "types.ts": "export const shape = { count: 1 };",
    "lib.ts": "const value = 7;\nexport function helper() { return value; }",
    "main.ts":
      'import type { shape } from "./types";\nimport { helper } from "./lib";\nconst value = 2;\nexport function main(): typeof shape { return { count: helper() + value }; }',
  });
  try {
    const { code, map } = build({ ...f, sourceMap: "external" });
    const consumer = new SourceMap(JSON.parse(map));
    const lines = code.split("\n");
    const renamed = lines.findIndex((line) =>
      /const __[a-f0-9]+_value = 7/.test(line),
    );
    assert.ok(renamed >= 0);
    const location = consumer.findEntry(renamed, 0);
    assert.equal(location.originalSource, "lib.ts");
    assert.equal(location.originalLine, 0);
    assert.equal(consumer.findEntry(0, 0).originalSource, undefined);
    const synthetic = lines.findIndex((line) =>
      line.startsWith("declare const shape"),
    );
    assert.ok(synthetic >= 0);
    assert.equal(consumer.findEntry(synthetic, 0).originalSource, undefined);
    assert.deepEqual(executeFlat(code), { count: 9 });
  } finally {
    fs.rmSync(f.dir, { recursive: true, force: true });
  }
});

test("node mappings retain exact identifier origins inside multiline functions and rewrites", async () => {
  const { SourceMap } = await import("node:module");
  const files = {
    "lib.ts":
      "export const value = 7;\nexport const enum Flag { Negative = -2 }\nexport default value + 1;",
    "main.ts":
      'import snapshot, { value as imported, Flag } from "./lib";\nconst value = 3;\nexport function main() {\n  const object = { imported };\n  return [imported + value, object.imported, Flag.Negative, snapshot];\n}',
  };
  const f = fixture(files);
  try {
    for (const compact of [false, true]) {
      const { code, map } = build({ ...f, compact, sourceMap: "external" });
      assert.equal(
        code.split("\n//# sourceMappingURL=")[0],
        build({ ...f, compact }),
      );
      const payload = JSON.parse(map);
      const consumer = new SourceMap(payload);
      const renamed = code.match(/const (__[a-f0-9]+_value) = 7/)[1];
      const check = (
        generatedText,
        generatedToken,
        source,
        authoredToken,
        authoredLine,
      ) => {
        const lines = code.split("\n");
        const line = lines.findIndex((line) => line.includes(generatedText));
        assert.ok(line >= 0, generatedText);
        const column = lines[line].indexOf(
          generatedToken,
          lines[line].indexOf(generatedText),
        );
        const location = consumer.findEntry(line, column);
        assert.equal(location.originalSource, source);
        assert.equal(location.originalLine, authoredLine);
        assert.equal(
          location.originalColumn,
          files[source].split("\n")[authoredLine].indexOf(authoredToken),
        );
        return location;
      };
      const location = check(
        `return [${renamed}`,
        renamed,
        "main.ts",
        "imported",
        4,
      );
      assert.equal(location.name, "imported");
      check(`imported: ${renamed}`, renamed, "main.ts", "imported", 3);
      check("-2,", "-2", "main.ts", "Flag.Negative", 4);
      check("const defaultExport =", renamed, "lib.ts", "value", 2);
      assert.ok(payload.names.includes("imported"));
      assert.deepEqual(executeFlat(code), [10, 7, -2, 8]);
      const lines = code.split("\n");
      for (let line = 0; line < lines.length; line++) {
        if (!lines[line].trim())
          assert.equal(consumer.findEntry(line, 0).originalSource, undefined);
      }
    }
  } finally {
    fs.rmSync(f.dir, { recursive: true, force: true });
  }
});

