import * as ts from "./typescript.js";

/** Ambient context is inherited, including dotted namespaces and .d.ts files. */
export function validateModules(source: ts.SourceFile): void {
  const visit = (node: ts.Node, ambient: boolean) => {
    ambient =
      ambient ||
      !!(node.flags & ts.NodeFlags.Ambient) ||
      !!ts
        .getModifiers(node)
        ?.some((modifier) => modifier.kind === ts.SyntaxKind.DeclareKeyword);
    if (ts.isModuleDeclaration(node) && !ambient) {
      const location = source.getLineAndCharacterOfPosition(
        node.getStart(source),
      );
      throw new Error(
        `${source.fileName}:${location.line + 1}:${location.character + 1} - non-ambient namespace and module declarations are not supported`,
      );
    }
    ts.forEachChild(node, (child) => visit(child, ambient));
  };
  visit(source, source.isDeclarationFile);
}
