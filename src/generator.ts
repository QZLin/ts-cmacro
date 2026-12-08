import path from "node:path";
import ts from "typescript";
import { createSourceMap } from "./source-map.js";
import type { BuildOptions, BuildResult } from "./index.js";
import { diagnostics, load } from "./program.js";
import { ModuleGraph } from "./graph.js";
import { SymbolTransformer, declarationNames } from "./symbols.js";

function outputProgram(
  code: string,
  options: ts.CompilerOptions,
  entry: string,
) {
  const filename = path.join(path.dirname(entry), "__cmacro_output__.ts");
  const compilerOptions: ts.CompilerOptions = {
    ...options,
    module: ts.ModuleKind.None,
    moduleResolution: ts.ModuleResolutionKind.Node10,
    moduleDetection: ts.ModuleDetectionKind.Legacy,
    rootDir: undefined,
    outDir: undefined,
    outFile: undefined,
    declarationDir: undefined,
    noEmit: false,
    declaration: true,
    emitDeclarationOnly: true,
    declarationMap: false,
    isolatedModules: false,
    verbatimModuleSyntax: false,
    incremental: false,
    composite: false,
    tsBuildInfoFile: undefined,
    allowImportingTsExtensions: false,
  };
  const host = ts.createCompilerHost(compilerOptions);
  const getSourceFile = host.getSourceFile.bind(host);
  host.getSourceFile = (name, version, onError, fresh) =>
    path.resolve(name) === filename
      ? ts.createSourceFile(filename, code, version, true)
      : getSourceFile(name, version, onError, fresh);
  return {
    program: ts.createProgram([filename], compilerOptions, host),
    host,
    filename,
  };
}

export function generate(
  loaded: ReturnType<typeof load>,
  graph: ModuleGraph,
  options: BuildOptions,
): string | BuildResult {
  const { program, host, compilerOptions, file } = loaded;
  const transformer = new SymbolTransformer(program, graph, file);
  const printer = ts.createPrinter({
    removeComments: false,
    newLine: ts.NewLineKind.LineFeed,
  });
  const files = [...graph.edges.keys()]
    .filter((f) => !graph.runtime.has(f))
    .concat(graph.order);
  const transformed = files.map((f) => ({
    file: f,
    source: transformer.transform(f),
  }));
  type Chunk = { text: string; source?: ts.SourceFile; node?: ts.Node };
  const chunksFor = (source: ts.SourceFile, original: ts.SourceFile): Chunk[] =>
    Array.from(source.statements, (node) => ({
      text: printer.printNode(ts.EmitHint.Unspecified, node, source),
      source: original,
      node: ts.getOriginalNode(node),
    }));
  const separator = options.compact ? "\n" : "\n\n";
  let chunks = transformed.flatMap((t) => chunksFor(t.source, t.file));
  let code = chunks.map((c) => c.text).join(separator);
  // Type-only modules contribute declarations, never initialization or side effects.
  if (files.some((f) => !graph.runtime.has(f))) {
    const intermediate = outputProgram(code, compilerOptions, file.fileName);

    // Initializers in type-only modules are not executed; only their inferred declarations matter.
    intermediate.program.getCompilerOptions().noEmitOnError = false;
    let declarations = "";
    const emitted = intermediate.program.emit(
      undefined,
      (name, text) => {
        if (name.endsWith(".d.ts")) declarations = text;
      },
      undefined,
      true,
    );
    if (emitted.emitSkipped || emitted.diagnostics.length)
      throw new Error(
        ts.formatDiagnosticsWithColorAndContext(emitted.diagnostics, host) ||
          "Cannot generate type-only declarations",
      );
    const declarationFile = ts.createSourceFile(
      "declarations.ts",
      declarations,
      ts.ScriptTarget.Latest,
      true,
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
      const type = checker.typeToTypeNode(
        checker.getTypeOfSymbolAtLocation(symbol, source),
        source,
        ts.NodeBuilderFlags.NoTruncation,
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
                symbol.name,
                undefined,
                type,
              ),
            ],
            ts.NodeFlags.None,
          ),
        ),
      );
    }
    chunks = typeStatements
      .map((stmt): Chunk => ({
        text: printer.printNode(ts.EmitHint.Unspecified, stmt, declarationFile),
      }))
      .concat(transformed.filter((t) => graph.runtime.has(t.file))
        .flatMap((t) => chunksFor(t.source, t.file)));
    code = chunks.map((c) => c.text).join(separator);
  }
  code = '"use strict";\n' + code;
  const output = outputProgram(code, compilerOptions, file.fileName);
  diagnostics(output.program, output.host);
  if (!options.sourceMap) return code;
  const map = createSourceMap(chunks, separator, options.output, file.fileName);
  if (options.sourceMap === "inline")
    return code + "\n//# sourceMappingURL=data:application/json;charset=utf-8;base64," +
      Buffer.from(map).toString("base64") + "\n";
  const filename = path.basename(options.output ?? "output.ts") + ".map";
  return { code: code + "\n//# sourceMappingURL=" + encodeURIComponent(filename) + "\n", map };
}
