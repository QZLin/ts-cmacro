import * as ast from "@typescript/native/ast";
import type {
  API as TypeScriptAPI,
  Checker,
  CompilerOptions,
  Diagnostic,
  Program,
  Symbol,
  NodeHandle,
} from "@typescript/native/sync";
import { API } from "@typescript/native/sync";
import { serverFS } from "@typescript/native/fs";
import path from "node:path";
import * as nativeFactory from "@typescript/native/ast/factory";

export * from "@typescript/native/ast";
export {
  API,
  DiagnosticCategory,
  ModuleDetectionKind,
  ModuleKind,
  ModuleResolutionKind,
  NewLineKind,
  SymbolFlags,
  TypeFormatFlags,
} from "@typescript/native/sync";

export type {
  CompilerOptions,
  Diagnostic,
  Program,
  Program as NativeProgram,
  Checker as TypeChecker,
  Symbol,
  NodeHandle,
};
export type { DeclarationBase } from "@typescript/native/ast";
export type { TypeScriptAPI };

let api: TypeScriptAPI | undefined;
const virtualFiles = new Map<string, string>();
const sourceFileLeases: { dispose(): void }[] = [];

function fileKey(fileName: string): string {
  const absolute = path.resolve(fileName.replace(/\\/g, "/"));
  return process.platform === "win32" ? absolute.toLowerCase() : absolute;
}

export function getAPI(): TypeScriptAPI {
  return (api ??= new API({
    cwd: process.cwd(),
    fs: {
      directoryExists: serverFS.useOS,
      fileExists: (name) => virtualFiles.has(fileKey(name)) || serverFS.useOS,
      getAccessibleEntries: serverFS.useOS,
      readFile: (name) => virtualFiles.get(fileKey(name)) ?? serverFS.useOS,
      realpath: serverFS.useOS,
      stat: serverFS.useOS,
      writeFile: serverFS.noop,
      removeFile: serverFS.noop,
    },
  }));
}

export function registerVirtualFiles(
  files: Record<string, string>,
): () => void {
  const keys = Object.entries(files).map(([name, text]) => {
    const key = fileKey(name);
    virtualFiles.set(key, text);
    return key;
  });
  return () => {
    for (const key of keys) virtualFiles.delete(key);
  };
}

export function createSourceFile(
  fileName: string,
  text: string,
): ast.SourceFile {
  const retained = getAPI().createSourceFile(path.resolve(fileName), text);
  sourceFileLeases.push(retained);
  return retained.sourceFile;
}

export function closeAPI(): void {
  for (const lease of sourceFileLeases.splice(0)) lease.dispose();
  api?.close();
  api = undefined;
}

export function forEachChild<T>(
  node: ast.Node,
  callback: (child: ast.Node) => T | undefined,
): T | undefined {
  return node.forEachChild(callback);
}

export function getModifiers(node: ast.Node) {
  return ast.canHaveModifiers(node) ? node.modifiers : undefined;
}

export const factory = {
  ...ast.factory,
  createPropertyAssignment: (
    name: ast.PropertyName,
    initializer: ast.Expression,
  ) =>
    nativeFactory.createPropertyAssignment(
      undefined,
      name,
      undefined,
      undefined,
      initializer,
    ),
  createBinaryExpression: (
    left: ast.Expression,
    operator: typeof ast.SyntaxKind.EqualsToken,
    right: ast.Expression,
  ) =>
    nativeFactory.createBinaryExpression(
      undefined,
      left,
      undefined,
      nativeFactory.createToken(operator),
      right,
    ),
  createStringLiteral: (text: string) =>
    nativeFactory.createStringLiteral(text, ast.TokenFlags.None),
  createNumericLiteral: (text: string | number) =>
    nativeFactory.createNumericLiteral(String(text), ast.TokenFlags.None),
  createVoidZero: () =>
    nativeFactory.createVoidExpression(
      nativeFactory.createNumericLiteral("0", ast.TokenFlags.None),
    ),
  createModifier: (kind: typeof ast.SyntaxKind.DeclareKeyword) =>
    nativeFactory.createToken(kind),
};

export function isClassLike(node: ast.Node): node is ast.ClassLikeDeclaration {
  return ast.isClassLikeDeclaration(node);
}

export function replaceModifiers(
  node: ast.Node,
  modifiers: readonly ast.ModifierLike[] | undefined,
): ast.Node {
  if (ast.isVariableStatement(node))
    return factory.updateVariableStatement(
      node,
      modifiers,
      node.declarationList,
    );
  if (ast.isFunctionDeclaration(node))
    return factory.updateFunctionDeclaration(
      node,
      modifiers,
      node.asteriskToken,
      node.name,
      node.typeParameters,
      node.parameters,
      node.type,
      node.body,
    );
  if (ast.isClassDeclaration(node))
    return factory.updateClassDeclaration(
      node,
      modifiers,
      node.name,
      node.typeParameters,
      node.heritageClauses,
      node.members,
    );
  if (ast.isInterfaceDeclaration(node))
    return factory.updateInterfaceDeclaration(
      node,
      modifiers,
      node.name,
      node.typeParameters,
      node.heritageClauses,
      node.members,
    );
  if (ast.isTypeAliasDeclaration(node))
    return factory.updateTypeAliasDeclaration(
      node,
      modifiers,
      node.name,
      node.typeParameters,
      node.type,
    );
  if (ast.isEnumDeclaration(node))
    return factory.updateEnumDeclaration(
      node,
      modifiers,
      node.name,
      node.members,
    );
  if (ast.isModuleDeclaration(node))
    return factory.updateModuleDeclaration(
      node,
      modifiers,
      node.name,
      undefined,
      node.body,
    );
  return node;
}
