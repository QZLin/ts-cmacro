import path from "node:path";
import * as ts from "./typescript.js";
import { validateModules } from "./modules.js";
import { NativeProgram, parseSource } from "./program.js";

type Edge = { file: ts.SourceFile; runtime: boolean };

export class ModuleGraph {
  readonly edges = new Map<ts.SourceFile, Edge[]>();
  readonly runtime = new Set<ts.SourceFile>();
  readonly order: ts.SourceFile[] = [];

  private emitted: Map<string, string>;
  private sourceNames: Set<string>;

  constructor(
    private program: NativeProgram,
    private options: ts.CompilerOptions,
  ) {
    this.sourceNames = new Set(program.project.program.getSourceFileNames());
    // Use native emit to decide which imports survive type erasure.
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
    const code = this.emitted.get(name);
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

  /** Script files have no module symbol; resolve only among native-loaded files. */
  private resolveScript(
    file: ts.SourceFile,
    spec: string,
  ): ts.SourceFile | undefined {
    const targets: string[] = [];
    if (spec.startsWith("."))
      targets.push(path.resolve(path.dirname(file.fileName), spec));
    const base =
      (this.options as ts.CompilerOptions & { pathsBasePath?: string })
        .pathsBasePath ?? path.dirname(file.fileName);
    for (const [pattern, replacements] of Object.entries(
      this.options.paths ?? {},
    )) {
      const star = pattern.indexOf("*");
      const matched =
        star < 0
          ? spec === pattern
          : spec.length >= pattern.length - 1 &&
            spec.startsWith(pattern.slice(0, star)) &&
            spec.endsWith(pattern.slice(star + 1));
      if (!matched) continue;
      const capture =
        star < 0
          ? ""
          : spec.slice(star, spec.length - pattern.length + star + 1);
      targets.push(
        ...replacements.map((value) =>
          path.resolve(base, value.replace("*", capture)),
        ),
      );
      // An exact match takes precedence over wildcard patterns.
      if (star < 0) break;
    }
    for (const target of targets) {
      const candidates = [
        target.replace(/\.js$/, ".ts"),
        target.replace(/\.js$/, ".tsx"),
        target.replace(/\.js$/, ".d.ts"),
        target.replace(/\.jsx$/, ".tsx"),
        target.replace(/\.mjs$/, ".mts"),
        target.replace(/\.mjs$/, ".d.mts"),
        target.replace(/\.cjs$/, ".cts"),
        target.replace(/\.cjs$/, ".d.cts"),
        target,
        ...[
          ".ts",
          ".tsx",
          ".mts",
          ".cts",
          ".d.ts",
          ".js",
          "/index.ts",
          "/index.d.ts",
        ].map((suffix) => target + suffix),
      ];
      const resolved = candidates.find((name) => this.sourceNames.has(name));
      if (resolved) return this.program.getSourceFile(resolved);
    }
    return undefined;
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
            node.keyword !== ts.SyntaxKind.NamespaceKeyword))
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
      const dep =
        moduleSymbol?.declarations.find(ts.isSourceFile) ??
        this.resolveScript(file, spec);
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
