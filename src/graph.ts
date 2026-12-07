import ts from "typescript";

type Edge = { file: ts.SourceFile; runtime: boolean };

export class ModuleGraph {
  readonly edges = new Map<ts.SourceFile, Edge[]>();
  readonly runtime = new Set<ts.SourceFile>();
  readonly order: ts.SourceFile[] = [];

  private emitProgram: ts.Program;

  constructor(
    private program: ts.Program,
    private options: ts.CompilerOptions,
    private host: ts.CompilerHost,
  ) {
    // Let TypeScript decide which imports survive type erasure, including verbatimModuleSyntax.
    const emitOptions = {
      ...options,
      module: ts.ModuleKind.ESNext,
      noEmit: false,
      noEmitOnError: false,
      emitDeclarationOnly: false,
      declaration: false,
      declarationMap: false,
      outFile: undefined,
    };
    this.emitProgram = ts.createProgram({
      rootNames: program.getRootFileNames(),
      options: emitOptions,
      host,
      oldProgram: program,
    });
  }

  private runtimeSpecifiers(file: ts.SourceFile): Set<string> {
    const specs = new Set<string>();
    const source = this.emitProgram.getSourceFile(file.fileName)!;
    this.emitProgram.emit(source, (name, code) => {
      if (!/\.[cm]?jsx?$/.test(name)) return;
      const output = ts.createSourceFile(
        name,
        code,
        ts.ScriptTarget.Latest,
        true,
        ts.ScriptKind.JS,
      );
      for (const stmt of output.statements) {
        if (
          (ts.isImportDeclaration(stmt) || ts.isExportDeclaration(stmt)) &&
          stmt.moduleSpecifier &&
          ts.isStringLiteral(stmt.moduleSpecifier)
        )
          specs.add(stmt.moduleSpecifier.text);
      }
    });
    return specs;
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
          node.flags & ts.NodeFlags.GlobalAugmentation)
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
      const moduleFile = moduleSymbol?.declarations?.find(ts.isSourceFile);
      const resolved = ts.resolveModuleName(
        spec,
        file.fileName,
        this.options,
        this.host,
      ).resolvedModule;
      const dep =
        moduleFile ??
        (resolved && this.program.getSourceFile(resolved.resolvedFileName));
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
