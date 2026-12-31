import * as ts from "./typescript.js";
import path from "node:path";
import { validateModules } from "./modules.js";
import { CompilerProgram, parseSource } from "./program.js";

type Edge = { file: ts.SourceFile; runtime: boolean };

export class ModuleGraph {
  readonly edges = new Map<ts.SourceFile, Edge[]>();
  readonly runtime = new Set<ts.SourceFile>();
  readonly order: ts.SourceFile[] = [];

  private emitted: Map<string, string>;

  constructor(
    private program: CompilerProgram,
    private options: ts.CompilerOptions,
  ) {
    // Use TypeScript emit to decide which imports survive type erasure.
    this.emitted = program.emit({
      module: ts.ModuleKind.ESNext,
      noEmit: false,
      noEmitOnError: false,
      emitDeclarationOnly: false,
      declaration: false,
      declarationMap: false,
      sourceMap: false,
      inlineSourceMap: false,
    });
  }

  private runtimeSpecifiers(file: ts.SourceFile): Set<string> {
    const specs = new Set<string>();
    const name = file.fileName.replace(/\.(?:[cm]?ts|tsx)$/, (extension) =>
      extension === ".mts" ? ".mjs" : extension === ".cts" ? ".cjs" : ".js",
    );
    const code = this.emitted.get(path.resolve(name));
    if (!code) return specs;
    const output = parseSource(name, code);
    for (const stmt of output.statements) {
      if (
        (ts.isImportDeclaration(stmt) || ts.isExportDeclaration(stmt)) &&
        stmt.moduleSpecifier &&
        ts.isStringLiteral(stmt.moduleSpecifier)
      )
        specs.add(stmt.moduleSpecifier.text);
    }
    return specs;
  }

  /** Script files have no module symbol; resolve only among compiler-loaded files. */
  private resolveScript(
    file: ts.SourceFile,
    spec: string,
  ): ts.SourceFile | undefined {
    const resolved = this.program.resolveModuleName(spec, file.fileName);
    if (!resolved) return undefined;
    return this.program.getSourceFile(resolved);
  }

  error(node: ts.Node, message: string): never {
    const file = node.getSourceFile();
    const pos = file.getLineAndCharacterOfPosition(node.getStart(file));
    throw new Error(
      `${file.fileName}:${pos.line + 1}:${pos.character + 1} - ${message}`,
    );
  }

  collect(file: ts.SourceFile) {
    if (this.edges.has(file)) return;
    const edges: Edge[] = [];
    this.edges.set(file, edges);
    validateModules(file);
    const check = (node: ts.Node) => {
      if (
        ts.isImportEqualsDeclaration(node) ||
        (ts.isExportAssignment(node) && node.isExportEquals)
      )
        this.error(node, "import = and export = are not supported");
      if (
        ts.isImportTypeNode(node) ||
        (ts.isCallExpression(node) &&
          node.expression.kind === ts.SyntaxKind.ImportKeyword)
      )
        this.error(
          node,
          "import() types and dynamic imports are not supported",
        );
      if (
        ts.isMetaProperty(node) &&
        node.keywordToken === ts.SyntaxKind.ImportKeyword
      )
        this.error(node, "import.meta is not supported");
      if (
        ts.isModuleDeclaration(node) &&
        (ts.isStringLiteral(node.name) ||
          (ts.isIdentifier(node.name) &&
            node.name.text === "global" &&
            !(node.flags & ts.NodeFlags.NestedNamespace)))
      )
        this.error(node, "module and global augmentations are not supported");
      if (ts.isAwaitExpression(node)) {
        let parent: ts.Node | undefined = node.parent;
        while (parent && !ts.isFunctionLike(parent)) parent = parent.parent;
        if (!parent) this.error(node, "top-level await is not supported");
      }
      ts.forEachChild(node, check);
    };
    check(file);
    const runtimeSpecs = this.runtimeSpecifiers(file);
    for (const stmt of file.statements) {
      if (!ts.isImportDeclaration(stmt) && !ts.isExportDeclaration(stmt))
        continue;
      if (!stmt.moduleSpecifier) continue;
      if (!ts.isStringLiteral(stmt.moduleSpecifier))
        this.error(stmt, "Expected a string module specifier");
      if (
        ts.isImportDeclaration(stmt) &&
        stmt.importClause?.phaseModifier === ts.SyntaxKind.DeferKeyword
      )
        this.error(stmt, "deferred imports are not supported");
      const spec = stmt.moduleSpecifier.text;
      const moduleSymbol = this.program
        .getTypeChecker()
        .getSymbolAtLocation(stmt.moduleSpecifier);
      const declaration =
        moduleSymbol &&
        this.program
          .getTypeChecker()
          .getDeclarations(moduleSymbol)
          .find(ts.isSourceFile);
      const dep =
        (declaration && ts.isSourceFile(declaration)
          ? declaration
          : undefined) ?? this.resolveScript(file, spec);
      if (!dep) this.error(stmt, `Cannot resolve source module ${spec}`);
      const normalize = (value: string) =>
        this.options.rewriteRelativeImportExtensions && value.startsWith(".")
          ? value.replace(/\.(?:[cm]?ts|tsx|[cm]?js|jsx)$/, "")
          : value;
      const runtime = [...runtimeSpecs].some(
        (value) => normalize(value) === normalize(spec),
      );
      if (dep.isDeclarationFile && runtime)
        this.error(
          stmt,
          `Cannot flatten declaration-only module ${spec}; runtime/external modules are not supported`,
        );
      // Erased imports with no referenced bindings contribute neither runtime
      // code nor types. Keep erased imports that are actually used as types.
      if (!runtime && ts.isImportDeclaration(stmt) && stmt.importClause) {
        const checker = this.program.getTypeChecker();
        const bindings = [
          stmt.importClause.name,
          ...(stmt.importClause.namedBindings
            ? ts.isNamespaceImport(stmt.importClause.namedBindings)
              ? [stmt.importClause.namedBindings.name]
              : stmt.importClause.namedBindings.elements.map((e) => e.name)
            : []),
        ].filter((name): name is ts.Identifier => !!name);
        const symbols = new Set(
          bindings.flatMap((name) => {
            const symbol = checker.getSymbolAtLocation(name);
            return symbol ? [symbol] : [];
          }),
        );
        let used = false;
        const visit = (node: ts.Node) => {
          if (ts.isImportDeclaration(node)) return;
          const symbol = ts.isShorthandPropertyAssignment(node)
            ? checker.getShorthandAssignmentValueSymbol(node)
            : ts.isExportSpecifier(node)
              ? checker.getExportSpecifierLocalTargetSymbol(node)
              : ts.isIdentifier(node)
                ? checker.getSymbolAtLocation(node)
                : undefined;
          if (symbol && symbols.has(symbol)) used = true;
          if (!used) ts.forEachChild(node, visit);
        };
        visit(file);
        if (!used) continue;
      }
      edges.push({ file: dep, runtime });
      this.collect(dep);
    }
  }

  sort(entry: ts.SourceFile) {
    const stack: ts.SourceFile[] = [];
    const visit = (file: ts.SourceFile) => {
      if (stack.includes(file))
        throw new Error(
          `Circular runtime dependency: ${[...stack.slice(stack.indexOf(file)), file].map((f) => f.fileName).join(" -> ")}`,
        );
      if (this.runtime.has(file)) return;
      this.runtime.add(file);
      stack.push(file);
      for (const edge of this.edges.get(file)!)
        if (edge.runtime) visit(edge.file);
      stack.pop();
      this.order.push(file);
    };
    visit(entry);
  }
}
