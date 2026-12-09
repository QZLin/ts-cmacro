import path from "node:path";
import ts from "typescript";
import { validateModules } from "./modules.js";
import type { BuildOptions } from "./index.js";

// TypeScript uses forward slashes even when Node returns Windows paths.
function fileKey(name: string): string {
  const absolute = path.resolve(name.replace(/\\/g, "/"));
  return ts.sys.useCaseSensitiveFileNames ? absolute : absolute.toLowerCase();
}

export type CompilerSymbol = ts.Symbol;

export class CompilerChecker {
  constructor(private raw: ts.TypeChecker) {}
  getSymbolAtLocation(node: ts.Node) {
    return this.raw.getSymbolAtLocation(node);
  }
  getExportSymbolOfSymbol(symbol: ts.Symbol) {
    return this.raw.getExportSymbolOfSymbol(symbol);
  }
  getExportsOfModule(symbol: ts.Symbol) {
    return this.raw.getExportsOfModule(symbol);
  }
  getAliasedSymbol(symbol: ts.Symbol) {
    return this.raw.getAliasedSymbol(symbol);
  }
  getExportSpecifierLocalTargetSymbol(node: ts.ExportSpecifier) {
    return this.raw.getExportSpecifierLocalTargetSymbol(node);
  }
  getShorthandAssignmentValueSymbol(node: ts.ShorthandPropertyAssignment) {
    return this.raw.getShorthandAssignmentValueSymbol(node);
  }
  getConstantValue(
    node:
      ts.EnumMember | ts.PropertyAccessExpression | ts.ElementAccessExpression,
  ) {
    return this.raw.getConstantValue(node);
  }
  resolveName(
    name: string,
    location: ts.Node,
    meaning: ts.SymbolFlags,
    excludeGlobals: boolean,
  ) {
    return this.raw.resolveName(name, location, meaning, excludeGlobals);
  }
  getTypeOfSymbolAtLocation(symbol: ts.Symbol, node: ts.Node) {
    return this.raw.getTypeOfSymbolAtLocation(symbol, node);
  }
  typeToString(...args: Parameters<ts.TypeChecker["typeToString"]>) {
    return this.raw.typeToString(...args);
  }
  getVisibleSymbols(file: ts.SourceFile, meaning: ts.SymbolFlags): ts.Symbol[] {
    return this.raw.getSymbolsInScope(file, meaning);
  }
  getSymbolsInScope(file: ts.SourceFile, meaning: ts.SymbolFlags): ts.Symbol[] {
    const symbols = new Set<ts.Symbol>();
    const binding = (name: ts.BindingName) => {
      if (ts.isIdentifier(name)) {
        const symbol = this.getSymbolAtLocation(name);
        if (symbol && symbol.flags & meaning) symbols.add(symbol);
      } else
        for (const element of name.elements)
          if (ts.isBindingElement(element) && element.name)
            binding(element.name);
    };
    const visit = (node: ts.Node) => {
      if (
        ts.isVariableDeclaration(node) &&
        ts.isVariableDeclarationList(node.parent)
      )
        binding(node.name);
      if (
        ts.isFunctionDeclaration(node) ||
        ts.isClassDeclaration(node) ||
        ts.isInterfaceDeclaration(node) ||
        ts.isTypeAliasDeclaration(node) ||
        ts.isEnumDeclaration(node) ||
        ts.isModuleDeclaration(node)
      ) {
        if (
          ts.isSourceFile(node.parent) &&
          node.name &&
          ts.isIdentifier(node.name)
        )
          binding(node.name);
        return;
      }
      if (ts.isFunctionLike(node) || ts.isClassLike(node)) return;
      // Block-scoped variables do not enter the flattened module scope.
      if (
        ts.isVariableDeclarationList(node) &&
        node.flags & ts.NodeFlags.BlockScoped &&
        !(
          ts.isVariableStatement(node.parent) &&
          ts.isSourceFile(node.parent.parent)
        )
      )
        return;
      ts.forEachChild(node, visit);
    };
    visit(file);
    return [...symbols];
  }
}

export class CompilerProgram {
  readonly program: ts.Program;
  private checker?: CompilerChecker;
  private printer = ts.createPrinter({ newLine: ts.NewLineKind.LineFeed });
  private configDiagnostics: readonly ts.Diagnostic[] = [];
  constructor(
    readonly entry: string,
    options: ts.CompilerOptions = {},
    config?: string,
    private virtualFiles: Record<string, string> = {},
    previous?: CompilerProgram,
    prepareEmit = false,
  ) {
    if (config) {
      const parsed = ts.getParsedCommandLineOfConfigFile(
        config,
        {},
        {
          ...ts.sys,
          onUnRecoverableConfigFileDiagnostic: (error) => {
            throw new Error(
              ts.flattenDiagnosticMessageText(error.messageText, "\n"),
            );
          },
        },
      );
      if (!parsed) throw new Error(`Cannot load project ${config}`);
      this.configDiagnostics = parsed.errors;
      options = {
        target: ts.ScriptTarget.ES2018,
        module: ts.ModuleKind.ESNext,
        strict: true,
        ...parsed.options,
        ...options,
      };
    }
    // Emission always uses a callback, so an emit-ready input never writes files.
    // Preserve noEmit wherever emission can add option/overwrite diagnostics,
    // or project options already require a separate emit program.
    if (
      prepareEmit &&
      !options.allowImportingTsExtensions &&
      !options.allowJs &&
      !options.declaration &&
      !options.emitDeclarationOnly &&
      !options.composite &&
      !options.incremental &&
      !options.outFile &&
      !options.rootDir &&
      !options.outDir
    )
      options = { ...options, noEmit: false, noEmitOnError: false };
    this.virtualFiles = Object.fromEntries(
      Object.entries(virtualFiles).map(([name, text]) => [fileKey(name), text]),
    );
    const host = ts.createCompilerHost(options, true);
    const readFile = host.readFile.bind(host);
    const fileExists = host.fileExists.bind(host);
    host.readFile = (name) =>
      this.virtualFiles[fileKey(name)] ?? readFile(name);
    host.fileExists = (name) =>
      fileKey(name) in this.virtualFiles || fileExists(name);
    // Reuse unchanged source trees (especially standard libraries) across emit
    // and output validation. Compiler options remain immutable per program.
    const getSourceFile = host.getSourceFile.bind(host);
    host.getSourceFile = (
      name,
      languageVersion,
      onError,
      shouldCreateNewSourceFile,
    ) => {
      const old = previous?.getSourceFile(name);
      if (
        old &&
        !(fileKey(name) in this.virtualFiles) &&
        !(fileKey(name) in previous!.virtualFiles)
      )
        return old;
      return getSourceFile(
        name,
        languageVersion,
        onError,
        shouldCreateNewSourceFile,
      );
    };
    this.program = ts.createProgram({
      rootNames: [entry],
      options,
      host,
      oldProgram: previous?.program,
    });
  }
  close() {}
  getTypeChecker() {
    return (this.checker ??= new CompilerChecker(
      this.program.getTypeChecker(),
    ));
  }
  getCompilerOptions() {
    return this.program.getCompilerOptions();
  }
  getSourceFile(name: string) {
    return this.program.getSourceFile(name);
  }
  getSourceFiles() {
    return this.program.getSourceFiles();
  }
  printNode(
    node: ts.Node,
    source = ts.getOriginalNode(node).getSourceFile() ??
      this.getSourceFile(this.entry)!,
  ) {
    return this.printer.printNode(ts.EmitHint.Unspecified, node, source);
  }
  declarations(): string {
    const files = this.emit({
      noEmit: false,
      noEmitOnError: false,
      declaration: true,
      emitDeclarationOnly: true,
      declarationMap: false,
      declarationDir: undefined,
    });
    const declaration = files.get(this.entry.replace(/\.[cm]?tsx?$/, ".d.ts"));
    if (declaration === undefined)
      throw new Error("Cannot emit type-only declarations");
    return declaration;
  }
  emit(options: ts.CompilerOptions): Map<string, string> {
    const current = this.getCompilerOptions();
    const next = {
      ...current,
      ...options,
      rootDir: undefined,
      outDir: undefined,
      incremental: false,
      composite: false,
    };
    const defaults: ts.CompilerOptions = {
      declaration: !!current.composite,
      incremental: !!current.composite,
      composite: false,
      declarationMap: false,
      emitDeclarationOnly: false,
      sourceMap: false,
      inlineSourceMap: false,
    };
    const sameOptions = Object.keys(next).every(
      (key) =>
        (current[key] ?? defaults[key]) ===
        (next[key as keyof typeof next] ?? defaults[key]),
    );
    // Keep compiler options immutable. Reuse the checked program only when
    // emission uses exactly the same options; project-specific variants get a
    // separate program with shared source trees and a lazy checker.
    const program = sameOptions
      ? this
      : new CompilerProgram(
          this.entry,
          next,
          undefined,
          this.virtualFiles,
          this,
        );
    const files = new Map<string, string>();
    program.program.emit(undefined, (name, text) =>
      files.set(path.resolve(name), text),
    );
    return files;
  }
  getDiagnostics() {
    return [
      ...this.configDiagnostics,
      ...ts.getPreEmitDiagnostics(this.program),
    ];
  }
}

export function diagnostics(program: CompilerProgram) {
  const errors = program.getDiagnostics();
  if (errors.length)
    throw new Error(
      errors
        .map((error) => {
          const location =
            error.file &&
            error.start !== undefined &&
            error.file.getLineAndCharacterOfPosition(error.start);
          return `${error.file?.fileName ?? "tsconfig"}${location ? `:${location.line + 1}:${location.character + 1}` : ""} - TS${error.code}: ${ts.flattenDiagnosticMessageText(error.messageText, "\n")}`;
        })
        .join("\n"),
    );
}
export function load(options: BuildOptions) {
  const entry = path.resolve(options.entry);
  const program = new CompilerProgram(
    entry,
    {
      ...(!options.tsconfig
        ? {
            target: ts.ScriptTarget.ES2018,
            module: ts.ModuleKind.ESNext,
            strict: true,
            skipLibCheck: true,
          }
        : {}),
      noEmit: true,
      noEmitOnError: true,
      ignoreDeprecations: "6.0",
    },
    options.tsconfig && path.resolve(options.tsconfig),
    undefined,
    undefined,
    true,
  );
  try {
    for (const source of program.getSourceFiles()) validateModules(source);
    diagnostics(program);
    const file = program.getSourceFile(entry);
    if (!file) throw new Error(`Entry file not found: ${entry}`);
    return { program, compilerOptions: program.getCompilerOptions(), file };
  } catch (error) {
    program.close();
    throw error;
  }
}

/** Parse a source file with parent links for diagnostics and transformations. */
export function parseSource(filename: string, text: string): ts.SourceFile {
  return ts.createSourceFile(
    path.resolve(filename),
    text,
    ts.ScriptTarget.Latest,
    true,
  );
}
