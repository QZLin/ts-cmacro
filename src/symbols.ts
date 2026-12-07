import ts from "typescript";
import { ModuleGraph } from "./graph.js";

export function declarationNames(stmt: ts.Statement): ts.Identifier[] {
  const names: ts.Identifier[] = [];
  const binding = (name: ts.BindingName) => {
    if (ts.isIdentifier(name)) names.push(name);
    else
      for (const element of name.elements)
        if (ts.isBindingElement(element)) binding(element.name);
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
  private checker: ts.TypeChecker;
  private names = new Map<ts.Symbol, string>();
  private defaults = new Map<ts.Statement, string>();
  private used = new Set<string>();
  private serial = 0;

  constructor(
    private program: ts.Program,
    private graph: ModuleGraph,
    private entry: ts.SourceFile,
  ) {
    this.checker = program.getTypeChecker();
    // Reserve every authored identifier, including locals and globals, to avoid capture.
    for (const file of program.getSourceFiles()) {
      const reserve = (node: ts.Node) => {
        if (ts.isIdentifier(node)) this.used.add(node.text);
        ts.forEachChild(node, reserve);
      };
      reserve(file);
    }
    for (const file of graph.edges.keys()) {
      for (const symbol of this.checker.getSymbolsInScope(
        file,
        ts.SymbolFlags.Value | ts.SymbolFlags.Type | ts.SymbolFlags.Namespace,
      )) {
        if (
          !(symbol.flags & ts.SymbolFlags.Alias) &&
          symbol.declarations?.some((d) => d.getSourceFile() === file)
        )
          this.names.set(
            symbol,
            file === entry || !ts.isExternalModule(file)
              ? symbol.name
              : this.unique(symbol.name),
          );
      }
      for (const stmt of file.statements) {
        for (const name of declarationNames(stmt)) {
          const symbol = this.checker.getSymbolAtLocation(name);
          if (symbol && !this.names.has(symbol))
            this.names.set(
              symbol,
              file === entry || !ts.isExternalModule(file)
                ? name.text
                : this.unique(name.text),
            );
        }
        if (
          ts.isExportAssignment(stmt) ||
          ((ts.isFunctionDeclaration(stmt) || ts.isClassDeclaration(stmt)) &&
            !stmt.name &&
            ts
              .getModifiers(stmt)
              ?.some((m) => m.kind === ts.SyntaxKind.DefaultKeyword))
        ) {
          const symbol = this.checker.getSymbolAtLocation(file);
          const exported =
            symbol &&
            this.checker
              .getExportsOfModule(symbol)
              .find((s) => s.name === "default");
          const name = this.unique("default");
          this.defaults.set(stmt, name);
          if (exported) this.names.set(exported, name);
        }
      }
    }
  }

  private unique(base: string) {
    let name: string;
    do {
      name = `__cmacro_${++this.serial}_${base}`;
    } while (this.used.has(name));
    this.used.add(name);
    return name;
  }

  private resolveSymbol(
    symbol: ts.Symbol | undefined,
    seen = new Set<ts.Symbol>(),
  ): ts.Symbol | undefined {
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
        moduleSpecifier = decl.parent.moduleSpecifier;
        name = "default";
      }
      if (ts.isImportSpecifier(decl)) {
        moduleSpecifier = decl.parent.parent.parent.moduleSpecifier;
        name = (decl.propertyName ?? decl.name).text;
      }
      if (ts.isExportSpecifier(decl)) {
        moduleSpecifier = decl.parent.parent.moduleSpecifier;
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

  private symbol(node: ts.Node): ts.Symbol | undefined {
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
    const result = ts.transform(file, [
      (context) => {
        const f = context.factory;
        const visit: ts.Visitor = (node) => {
          if (ts.isImportDeclaration(node) || ts.isExportDeclaration(node))
            return undefined;
          if (ts.isExportAssignment(node))
            return f.createVariableStatement(
              undefined,
              f.createVariableDeclarationList(
                [
                  f.createVariableDeclaration(
                    this.defaults.get(node)!,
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
            if (name && name !== node.name.text)
              return f.createPropertyAssignment(
                node.name,
                node.objectAssignmentInitializer
                  ? f.createBinaryExpression(
                      f.createIdentifier(name),
                      ts.SyntaxKind.EqualsToken,
                      ts.visitNode(
                        node.objectAssignmentInitializer,
                        visit,
                      ) as ts.Expression,
                    )
                  : f.createIdentifier(name),
              );
          }
          if (
            ts.isBindingElement(node) &&
            !node.propertyName &&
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
                f.createIdentifier(name),
                ts.visitNode(node.initializer, visit) as
                  | ts.Expression
                  | undefined,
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
        return (root) => ts.visitNode(root, visit) as ts.SourceFile;
      },
    ]);
    const output = result.transformed[0];
    result.dispose();
    return output;
  }
}
