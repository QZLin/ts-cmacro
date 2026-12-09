import path from "node:path";
import ts from "typescript";
import {
  createSourceMap,
  printMappedNode,
  type MappedChunk,
} from "./source-map.js";
import type { BuildOptions, BuildResult } from "./index.js";
import { diagnostics, load, CompilerProgram, parseSource } from "./program.js";
import { ModuleGraph } from "./graph.js";
import { SymbolTransformer, declarationNames } from "./symbols.js";

function outputProgram(
  code: string,
  options: ts.CompilerOptions,
  entry: string,
  previous: CompilerProgram,
  declarations = false,
) {
  const filename = path.join(path.dirname(entry), "__cmacro_output__.ts");
  const compilerOptions: ts.CompilerOptions = {
    ...options,
    module: ts.ModuleKind.Node16,
    moduleResolution: ts.ModuleResolutionKind.Node16,
    moduleDetection: ts.ModuleDetectionKind.Legacy,
    rootDir: undefined,
    outDir: undefined,
    declarationDir: undefined,
    noEmit: !declarations,
    noEmitOnError: false,
    declaration: declarations,
    emitDeclarationOnly: declarations,
    declarationMap: false,
    isolatedModules: false,
    verbatimModuleSyntax: false,
    incremental: false,
    composite: false,
    allowImportingTsExtensions: false,
  };
  return {
    program: new CompilerProgram(
      filename,
      compilerOptions,
      undefined,
      {
        [filename]: code,
      },
      previous,
    ),
    filename,
  };
}

export function generate(
  loaded: ReturnType<typeof load>,
  graph: ModuleGraph,
  options: BuildOptions,
): string | BuildResult {
  const { program, compilerOptions, file } = loaded;
  const transformer = new SymbolTransformer(program, graph, file);
  const files = [...graph.edges.keys()]
    .filter((f) => !graph.runtime.has(f))
    .concat(graph.order);
  const transformed = files.map((f) => ({
    file: f,
    source: transformer.transform(f),
  }));
  type Chunk = MappedChunk;
  const chunksFor = (source: ts.SourceFile): Chunk[] =>
    Array.from(source.statements, (node) =>
      options.sourceMap
        ? printMappedNode(node, source, transformer.origins, program)
        : { text: program.printNode(node, source), mappings: [] },
    );
  const separator = options.compact ? "\n" : "\n\n";
  let chunks = transformed.flatMap((t) => chunksFor(t.source));
  let code = chunks.map((c) => c.text).join(separator);
  // Type-only modules contribute declarations, never initialization or side effects.
  if (files.some((f) => !graph.runtime.has(f))) {
    const intermediate = outputProgram(
      code,
      compilerOptions,
      file.fileName,
      program,
      true,
    );

    try {
      const declarationFile = parseSource(
        "declarations.ts",
        intermediate.program.declarations(),
      );
      const typeNames = new Set(
        transformed
          .filter((t) => !graph.runtime.has(t.file))
          .flatMap((t) => transformer.namesForFile(t.file)),
      );
      const typeStatements = declarationFile.statements.filter((stmt) =>
        declarationNames(stmt).some((n) => typeNames.has(n.text)),
      );
      // Declaration emit omits vars authored inside top-level control flow. Recover
      // their inferred types from the transformed program's module-scope symbols.
      const declared = new Set(
        typeStatements.flatMap((stmt) =>
          declarationNames(stmt).map((name) => name.text),
        ),
      );
      const checker = intermediate.program.getTypeChecker();
      const source = intermediate.program.getSourceFile(intermediate.filename)!;
      for (const symbol of checker.getSymbolsInScope(
        source,
        ts.SymbolFlags.FunctionScopedVariable,
      )) {
        if (!typeNames.has(symbol.name) || declared.has(symbol.name)) continue;
        const type = checker.typeToString(
          checker.getTypeOfSymbolAtLocation(symbol, source),
          source,
          ts.TypeFormatFlags.NoTruncation,
        );
        if (!type)
          throw new Error(
            `Cannot infer type-only declaration for ${symbol.name}`,
          );
        typeStatements.push(
          ts.factory.createVariableStatement(
            [ts.factory.createModifier(ts.SyntaxKind.DeclareKeyword)],
            ts.factory.createVariableDeclarationList(
              [
                ts.factory.createVariableDeclaration(
                  ts.factory.createIdentifier(symbol.name),
                  undefined,
                  parseSource("type.ts", `type T = ${type};`).statements.filter(
                    ts.isTypeAliasDeclaration,
                  )[0].type,
                ),
              ],
              ts.NodeFlags.None,
            ),
          ),
        );
      }
      chunks = typeStatements
        .map((stmt): Chunk => ({
          text: program.printNode(stmt, declarationFile),
          mappings: [],
        }))
        .concat(
          transformed
            .filter((t) => graph.runtime.has(t.file))
            .flatMap((t) => chunksFor(t.source)),
        );
      code = chunks.map((c) => c.text).join(separator);
    } finally {
      intermediate.program.close();
    }
  }
  code = '"use strict";\n' + code;
  const output = outputProgram(code, compilerOptions, file.fileName, program);
  try {
    diagnostics(output.program);
  } finally {
    output.program.close();
  }
  if (!options.sourceMap) return code;
  const map = createSourceMap(chunks, separator, options.output, file.fileName);
  if (options.sourceMap === "inline")
    return (
      code +
      "\n//# sourceMappingURL=data:application/json;charset=utf-8;base64," +
      Buffer.from(map).toString("base64") +
      "\n"
    );
  const filename = path.basename(options.output ?? "output.ts") + ".map";
  return {
    code:
      code + "\n//# sourceMappingURL=" + encodeURIComponent(filename) + "\n",
    map,
  };
}
