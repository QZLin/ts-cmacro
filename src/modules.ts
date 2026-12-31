import * as ts from "./typescript.js";

/** Ambient context is inherited, including dotted namespaces and .d.ts files. */
export function validateModules(source: ts.SourceFile): void {
  if (source.isDeclarationFile) return;
  const visit = (node: ts.Node) => {
    if (
      ts.canHaveModifiers(node) &&
      ts
        .getModifiers(node)
        ?.some((modifier) => modifier.kind === ts.SyntaxKind.DeclareKeyword)
    )
      return;
    if (ts.isModuleDeclaration(node)) {
      const location = source.getLineAndCharacterOfPosition(
        node.getStart(source),
      );
      throw new Error(
        `${source.fileName}:${location.line + 1}:${location.character + 1} - non-ambient namespace and module declarations are not supported`,
      );
    }
    ts.forEachChild(node, visit);
  };
  visit(source);
}
