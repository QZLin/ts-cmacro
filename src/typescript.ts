/** The TypeScript 7 experimental API is isolated here to contain API changes. */
export * from "typescript/unstable/ast";
export {
  SymbolFlags,
  ModuleKind,
  NodeBuilderFlags,
} from "typescript/unstable/sync";
export type { CompilerOptions } from "typescript/unstable/sync";
import * as ast from "typescript/unstable/ast";
import * as factoryAPI from "typescript/unstable/ast/factory";

export const forEachChild = <T>(
  node: ast.Node,
  visitor: (node: ast.Node) => T,
) => node.forEachChild(visitor);
export const isExternalModule = (node: ast.SourceFile) =>
  !!node.externalModuleIndicator;
export const isFunctionLike = ast.isFunctionLikeDeclaration;
export const isClassLike = ast.isClassLikeDeclaration;
export function canHaveModifiers(
  node: ast.Node,
): node is ast.Node & { modifiers?: readonly ast.ModifierLike[] } {
  return "modifiers" in node;
}
export const getModifiers = (
  node: ast.Node,
): readonly ast.ModifierLike[] | undefined =>
  canHaveModifiers(node) ? node.modifiers : undefined;
export const factory = {
  ...factoryAPI,
  createIdentifier: factoryAPI.createIdentifier,
  createNumericLiteral: (value: number) =>
    factoryAPI.createNumericLiteral(String(value), ast.TokenFlags.None),
  createStringLiteral: (value: string) =>
    factoryAPI.createStringLiteral(value, ast.TokenFlags.None),
  createPropertyAssignment: (
    name: ast.PropertyName,
    initializer: ast.Expression,
  ) =>
    factoryAPI.createPropertyAssignment(
      undefined,
      name,
      undefined,
      undefined as unknown as ast.TypeNode,
      initializer,
    ),
  createModifier: factoryAPI.createToken,
  createVoidZero: () =>
    factoryAPI.createVoidExpression(
      factoryAPI.createNumericLiteral("0", ast.TokenFlags.None),
    ),
  createBinaryExpression: (
    left: ast.Expression,
    operator: ast.BinaryOperator,
    right: ast.Expression,
  ) =>
    factoryAPI.createBinaryExpression(
      undefined,
      left,
      undefined,
      factoryAPI.createToken(operator),
      right,
    ),
  replaceModifiers<T extends ast.Node>(
    node: T,
    modifiers: readonly ast.ModifierLike[] | undefined,
  ): T {
    const existing = new Set<ast.Node>(getModifiers(node));
    const kept = new Set<ast.Node>(modifiers);
    return ast.visitEachChild(node, (child) =>
      existing.has(child) && !kept.has(child) ? undefined : child,
    );
  },
};
