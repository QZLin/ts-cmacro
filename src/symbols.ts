import { createHash } from "node:crypto";
import path from "node:path";
import ts from "typescript";
import { NodeOrigins } from "./origin.js";
import type {
  CompilerProgram,
  CompilerChecker,
  CompilerSymbol,
} from "./program.js";
import { ModuleGraph } from "./graph.js";

export function declarationNames(stmt: ts.Statement): ts.Identifier[] {
  const names: ts.Identifier[] = [];
  const binding = (name: ts.BindingName) => {
    if (ts.isIdentifier(name)) names.push(name);
    else
      for (const element of name.elements)
        if (ts.isBindingElement(element) && element.name) binding(element.name);
  };
  if (ts.isVariableStatement(stmt))
    for (const decl of stmt.declarationList.declarations) binding(decl.name);
  else if (
    (ts.isFunctionDeclaration(stmt) ||
      ts.isClassDeclaration(stmt) ||
      ts.isInterfaceDeclaration(stmt) ||
      ts.isTypeAliasDeclaration(stmt) ||
      ts.isEnumDeclaration(stmt) ||
      ts.isModuleDeclaration(stmt)) &&
    stmt.name &&
    ts.isIdentifier(stmt.name)
  )
    names.push(stmt.name);
  return names;
}

export class SymbolTransformer {
  readonly origins = new NodeOrigins();
  private checker: CompilerChecker;
  private names = new Map<CompilerSymbol, string>();
  private defaults = new Map<ts.Statement, string>();
  private used = new Set<string>();

  constructor(
    private program: CompilerProgram,
    private graph: ModuleGraph,
    private entry: ts.SourceFile,
  ) {
    this.checker = program.getTypeChecker();
    // Reserve identifiers in flattened files, including locals, to avoid capture.
    for (const file of graph.edges.keys()) {
      const reserve = (node: ts.Node) => {
        if (ts.isIdentifier(node)) this.used.add(node.text);
        ts.forEachChild(node, reserve);
      };
      reserve(file);
    }
    const meaning =
      ts.SymbolFlags.Value | ts.SymbolFlags.Type | ts.SymbolFlags.Namespace;
    type Binding = {
      file: ts.SourceFile;
      base: string;
      symbols: Set<CompilerSymbol>;
      captured: boolean;
      synthetic: boolean;
    };
    const bindings = new Map<CompilerSymbol, Binding>();
    const add = (file: ts.SourceFile, symbol: CompilerSymbol, base: string) => {
      const exported = this.checker.getExportSymbolOfSymbol(symbol);
      let binding = bindings.get(exported);
      if (!binding) {
        binding = {
          file,
          base,
          symbols: new Set(),
          captured: false,
          synthetic: false,
        };
        bindings.set(exported, binding);
      }
      binding.symbols.add(symbol);
      binding.symbols.add(exported);
      return binding;
    };
    for (const file of graph.edges.keys()) {
      for (const symbol of this.checker.getSymbolsInScope(file, meaning)) {
        if (
          !(symbol.flags & ts.SymbolFlags.Alias) &&
          symbol.name !== "default" &&
          symbol.declarations?.some((decl) => decl.getSourceFile() === file)
        )
          add(file, symbol, symbol.name);
      }
      for (const stmt of file.statements) {
        for (const name of declarationNames(stmt)) {
          const symbol = this.checker.getSymbolAtLocation(name);
          if (symbol) add(file, symbol, name.text).base = name.text;
        }
        if (
          ts.isExportAssignment(stmt) ||
          ((ts.isFunctionDeclaration(stmt) || ts.isClassDeclaration(stmt)) &&
            !stmt.name &&
            ts
              .getModifiers(stmt)
              ?.some((mod) => mod.kind === ts.SyntaxKind.DefaultKeyword))
        ) {
          const module = this.checker.getSymbolAtLocation(file);
          const exported =
            module &&
            this.checker
              .getExportsOfModule(module)
              .find((symbol) => symbol.name === "default");
          if (exported) {
            add(file, exported, "defaultExport").synthetic = true;
            // A default expression is a snapshot, so stop alias resolution at its export symbol.
            this.names.set(exported, "defaultExport");
          }
        }
      }
    }
    const owners = new Map<CompilerSymbol, Binding>();
    for (const binding of bindings.values())
      for (const symbol of binding.symbols) owners.set(symbol, binding);
    // Imported aliases may be rewritten to a name shadowed by a parameter or local.
    // Only rename the target when a reference would actually be captured.
    for (const file of graph.edges.keys()) {
      const check = (node: ts.Node) => {
        if (ts.isImportDeclaration(node) || ts.isExportDeclaration(node))
          return;
        if (
          ts.isPropertyAccessExpression(node) ||
          ts.isElementAccessExpression(node)
        ) {
          const member = ts.isPropertyAccessExpression(node)
            ? node.name
            : node.argumentExpression;
          const symbol = this.symbol(member);
          if (
            this.checker.getConstantValue(node) !== undefined &&
            symbol?.declarations?.some(
              (decl) =>
                ts.isEnumMember(decl) &&
                ts
                  .getModifiers(decl.parent)
                  ?.some((mod) => mod.kind === ts.SyntaxKind.ConstKeyword),
            )
          )
            return;
        }
        const symbol = ts.isShorthandPropertyAssignment(node)
          ? this.resolveSymbol(
              this.checker.getShorthandAssignmentValueSymbol(node),
            )
          : ts.isIdentifier(node)
            ? this.symbol(node)
            : undefined;
        const binding = symbol && owners.get(symbol);
        if (binding) {
          let parent = node.parent;
          while (parent && ts.isQualifiedName(parent)) parent = parent.parent;
          const typeReference =
            parent &&
            (ts.isTypeReferenceNode(parent) ||
              (ts.isExpressionWithTypeArguments(parent) &&
                ts.isHeritageClause(parent.parent) &&
                ts.isInterfaceDeclaration(parent.parent.parent)));
          const referenceMeaning =
            (typeReference ? ts.SymbolFlags.Type : ts.SymbolFlags.Value) |
            ts.SymbolFlags.Namespace;
          const visible = this.resolveSymbol(
            this.checker.resolveName(
              binding.base,
              node,
              referenceMeaning,
              false,
            ),
          );
          if (visible && owners.get(visible) !== binding)
            binding.captured = true;
        }
        ts.forEachChild(node, check);
      };
      check(file);
    }
    const occupied = new Set<string>();
    // Query the global scope once rather than walking every lib/@types tree.
    // A script source avoids entry-module imports shadowing ambient globals.
    const globalFile = program
      .getSourceFiles()
      .find((file) => !ts.isExternalModule(file) && !graph.edges.has(file));
    if (globalFile) {
      for (const symbol of this.checker.getVisibleSymbols(globalFile, meaning))
        if (
          symbol.declarations?.some(
            (decl) => !graph.edges.has(decl.getSourceFile()),
          )
        ) {
          occupied.add(symbol.name);
          this.used.add(symbol.name);
        }
    }
    const pinned = (binding: Binding) =>
      !binding.synthetic &&
      (binding.file === entry || !ts.isExternalModule(binding.file));
    const priority = (binding: Binding) =>
      pinned(binding) ? 0 : binding.synthetic ? 2 : 1;
    const ordered = [...bindings.values()].sort(
      (a, b) => priority(a) - priority(b),
    );
    for (const binding of ordered) {
      const name =
        !pinned(binding) && (occupied.has(binding.base) || binding.captured)
          ? this.unique(binding.file, binding.base, binding.synthetic)
          : binding.base;
      occupied.add(name);
      this.used.add(name);
      for (const symbol of binding.symbols) this.names.set(symbol, name);
    }
    for (const file of graph.edges.keys()) {
      for (const stmt of file.statements) {
        if (
          ts.isExportAssignment(stmt) ||
          ((ts.isFunctionDeclaration(stmt) || ts.isClassDeclaration(stmt)) &&
            !stmt.name &&
            ts
              .getModifiers(stmt)
              ?.some((mod) => mod.kind === ts.SyntaxKind.DefaultKeyword))
        ) {
          const module = this.checker.getSymbolAtLocation(file)!;
          const exported = this.checker
            .getExportsOfModule(module)
            .find((symbol) => symbol.name === "default")!;
          this.defaults.set(stmt, this.names.get(exported)!);
        }
      }
    }
  }

  private unique(file: ts.SourceFile, base: string, synthetic: boolean) {
    const modulePath = path
      .relative(path.dirname(this.entry.fileName), file.fileName)
      .split(path.sep)
      .join("/");
    let attempt = 0;
    let name: string;
    do {
      const hash = createHash("sha256")
        .update(JSON.stringify([modulePath, base, synthetic, attempt++]))
        .digest("hex")
        .slice(0, 8);
      name = `__${hash}_${base}`;
    } while (this.used.has(name));
    this.used.add(name);
    return name;
  }

  private resolveSymbol(
    symbol: CompilerSymbol | undefined,
    seen = new Set<CompilerSymbol>(),
  ): CompilerSymbol | undefined {
    if (
      !symbol ||
      seen.has(symbol) ||
      this.names.has(symbol) ||
      !(symbol.flags & ts.SymbolFlags.Alias)
    )
      return symbol;
    seen.add(symbol);
    for (const decl of symbol.declarations ?? []) {
      let moduleSpecifier: ts.Expression | undefined;
      let name: string | undefined;
      if (ts.isImportClause(decl)) {
        moduleSpecifier = (decl.parent as ts.ImportDeclaration).moduleSpecifier;
        name = "default";
      }
      if (ts.isImportSpecifier(decl)) {
        moduleSpecifier = (decl.parent.parent.parent as ts.ImportDeclaration)
          .moduleSpecifier;
        name = (decl.propertyName ?? decl.name).text;
      }
      if (ts.isExportSpecifier(decl)) {
        moduleSpecifier = (decl.parent.parent as ts.ExportDeclaration)
          .moduleSpecifier;
        name = (decl.propertyName ?? decl.name).text;
        if (!moduleSpecifier)
          return this.resolveSymbol(
            this.checker.getExportSpecifierLocalTargetSymbol(decl),
            seen,
          );
      }
      if (moduleSpecifier && name) {
        const module = this.checker.getSymbolAtLocation(moduleSpecifier);
        const exported =
          module &&
          this.checker.getExportsOfModule(module).find((s) => s.name === name);
        if (exported) return this.resolveSymbol(exported, seen);
      }
    }
    return this.resolveSymbol(this.checker.getAliasedSymbol(symbol), seen);
  }

  private symbol(node: ts.Node): CompilerSymbol | undefined {
    return this.resolveSymbol(this.checker.getSymbolAtLocation(node));
  }

  namesForFile(file: ts.SourceFile): string[] {
    const names = [...this.names]
      .filter(([symbol]) =>
        symbol.declarations?.some((decl) => decl.getSourceFile() === file),
      )
      .map(([, name]) => name);
    for (const stmt of file.statements) {
      const name = this.defaults.get(stmt);
      if (name) names.push(name);
    }
    return names;
  }

  transform(file: ts.SourceFile): ts.SourceFile {
    this.origins.register(file);
    const f = ts.factory;
    const transformation = ts.transform(file, [
      (context) => {
        const identifier = (name: string, original: ts.Node) => {
          const replacement = f.createIdentifier(name);
          this.origins.inherit(replacement, original);
          return replacement;
        };
        const visit: ts.Visitor = (node) => {
          const replacement = rewrite(node);
          if (replacement && !Array.isArray(replacement))
            this.origins.inherit(replacement as ts.Node, node);
          return replacement;
        };
        const rewrite: ts.Visitor = (node) => {
          if (ts.isImportDeclaration(node) || ts.isExportDeclaration(node))
            return undefined;
          if (ts.isExportAssignment(node))
            return f.createVariableStatement(
              undefined,
              f.createVariableDeclarationList(
                [
                  f.createVariableDeclaration(
                    f.createIdentifier(this.defaults.get(node)!),
                    undefined,
                    undefined,
                    ts.visitNode(node.expression, visit) as ts.Expression,
                  ),
                ],
                ts.NodeFlags.Const,
              ),
            );
          if (ts.isShorthandPropertyAssignment(node)) {
            const symbol = this.resolveSymbol(
              this.checker.getShorthandAssignmentValueSymbol(node),
            );
            const name = symbol && this.names.get(symbol);
            if (name && ts.isIdentifier(node.name) && name !== node.name.text)
              return f.createPropertyAssignment(
                node.name,
                node.objectAssignmentInitializer
                  ? f.createBinaryExpression(
                      identifier(name, node.name),
                      ts.SyntaxKind.EqualsToken,
                      ts.visitNode(
                        node.objectAssignmentInitializer,
                        visit,
                      ) as ts.Expression,
                    )
                  : identifier(name, node.name),
              );
          }
          if (
            ts.isBindingElement(node) &&
            !node.propertyName &&
            node.name &&
            ts.isIdentifier(node.name) &&
            ts.isObjectBindingPattern(node.parent) &&
            !node.dotDotDotToken
          ) {
            const symbol = this.symbol(node.name);
            const name = symbol && this.names.get(symbol);
            if (name && name !== node.name.text)
              return f.updateBindingElement(
                node,
                node.dotDotDotToken,
                node.name,
                identifier(name, node.name),
                ts.visitNode(node.initializer, visit) as
                  ts.Expression | undefined,
              );
          }
          // Namespace members resolve to the same exported symbols as named imports.
          if (
            ts.isPropertyAccessExpression(node) ||
            ts.isElementAccessExpression(node)
          ) {
            const member = ts.isPropertyAccessExpression(node)
              ? node.name
              : node.argumentExpression;
            const symbol = this.symbol(member);
            const constant = this.checker.getConstantValue(node);
            if (
              constant !== undefined &&
              symbol?.declarations?.some(
                (decl) =>
                  ts.isEnumMember(decl) &&
                  ts
                    .getModifiers(decl.parent)
                    ?.some((mod) => mod.kind === ts.SyntaxKind.ConstKeyword),
              )
            )
              return typeof constant === "string"
                ? f.createStringLiteral(constant)
                : constant < 0
                  ? f.createPrefixUnaryExpression(
                      ts.SyntaxKind.MinusToken,
                      f.createNumericLiteral(-constant),
                    )
                  : f.createNumericLiteral(constant);
          }
          if (ts.isPropertyAccessExpression(node) || ts.isQualifiedName(node)) {
            const member = ts.isPropertyAccessExpression(node)
              ? node.name
              : node.right;
            const symbol = this.symbol(member);
            const name = symbol && this.names.get(symbol);
            const left = ts.isPropertyAccessExpression(node)
              ? node.expression
              : node.left;
            const leftSymbol = this.symbol(left);
            if (
              name &&
              leftSymbol?.flags &&
              leftSymbol.flags & ts.SymbolFlags.Module
            ) {
              if (
                ts.isPropertyAccessExpression(node) &&
                ((ts.isCallExpression(node.parent) &&
                  node.parent.expression === node) ||
                  (ts.isTaggedTemplateExpression(node.parent) &&
                    node.parent.tag === node))
              )
                this.graph.error(
                  node,
                  "Namespace method calls are not supported; use a named import to make the receiver explicit",
                );
              return f.createIdentifier(name);
            }
          }
          if (
            node.kind === ts.SyntaxKind.ThisKeyword &&
            ts.isExternalModule(file)
          ) {
            let scope: ts.Node | undefined = node.parent;
            while (
              scope &&
              !ts.isSourceFile(scope) &&
              !(ts.isFunctionLike(scope) && !ts.isArrowFunction(scope)) &&
              !ts.isClassLike(scope)
            )
              scope = scope.parent;
            if (scope && ts.isSourceFile(scope)) return f.createVoidZero();
          }
          if (ts.isIdentifier(node)) {
            const symbol = this.symbol(node);
            const name = symbol && this.names.get(symbol);
            if (name) return f.createIdentifier(name);
            if (
              symbol?.flags &&
              symbol.flags & ts.SymbolFlags.Module &&
              symbol.declarations?.some((d) => ts.isSourceFile(d))
            )
              this.graph.error(
                node,
                "Namespace objects are not supported; use static namespace members or named imports",
              );
          }
          let updated = ts.visitEachChild(node, visit, context);
          // A .d.ts namespace loses its implicit ambient context when printed as .ts.
          if (
            file.isDeclarationFile &&
            ts.isModuleDeclaration(updated) &&
            ts.isSourceFile(node.parent) &&
            !ts
              .getModifiers(updated)
              ?.some(
                (modifier) => modifier.kind === ts.SyntaxKind.DeclareKeyword,
              )
          )
            updated = f.updateModuleDeclaration(
              updated,
              [
                ...(updated.modifiers ?? []),
                f.createModifier(ts.SyntaxKind.DeclareKeyword),
              ],
              updated.name,
              updated.body,
            );

          if (
            ts.isFunctionDeclaration(updated) &&
            !updated.name &&
            this.defaults.has(node as ts.Statement)
          )
            updated = f.updateFunctionDeclaration(
              updated,
              updated.modifiers,
              updated.asteriskToken,
              f.createIdentifier(this.defaults.get(node as ts.Statement)!),
              updated.typeParameters,
              updated.parameters,
              updated.type,
              updated.body,
            );
          if (
            ts.isClassDeclaration(updated) &&
            !updated.name &&
            this.defaults.has(node as ts.Statement)
          )
            updated = f.updateClassDeclaration(
              updated,
              updated.modifiers,
              f.createIdentifier(this.defaults.get(node as ts.Statement)!),
              updated.typeParameters,
              updated.heritageClauses,
              updated.members,
            );
          if (
            node.parent &&
            ts.isSourceFile(node.parent) &&
            ts.canHaveModifiers(updated)
          )
            updated = f.replaceModifiers(
              updated,
              ts
                .getModifiers(updated)
                ?.filter(
                  (m) =>
                    m.kind !== ts.SyntaxKind.ExportKeyword &&
                    m.kind !== ts.SyntaxKind.DefaultKeyword,
                ),
            );
          return updated;
        };
        return (source) => ts.visitNode(source, visit) as ts.SourceFile;
      },
    ]);
    try {
      return transformation.transformed[0];
    } finally {
      transformation.dispose();
    }
  }
}
