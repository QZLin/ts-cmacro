import path from "node:path";
import * as ts from "./typescript.js";
import { getAPI, registerVirtualFiles } from "./typescript.js";
import { validateModules } from "./modules.js";
import type { BuildOptions } from "./index.js";

let programCount = 0;

export function resetProgramCount() {
  programCount = 0;
}

export function getProgramCount() {
  return programCount;
}

export type CompilerSymbol = ts.Symbol;

export class CompilerChecker {
  constructor(private raw: ts.TypeChecker) {}
  getDeclarations(symbol: ts.Symbol) {
    return (symbol.declarations ?? [])
      .map((declaration) => declaration.resolve())
      .filter(
        (declaration): declaration is ts.DeclarationBase => !!declaration,
      );
  }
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
  getConstantValue(node: ts.Node) {
    return this.raw.getConstantValue(node);
  }
  resolveName(
    name: string,
    location: ts.Node,
    meaning: ts.SymbolFlags,
    excludeGlobals: boolean,
  ) {
    return this.raw.resolveName(name, meaning, location, excludeGlobals);
  }
  getTypeOfSymbolAtLocation(symbol: ts.Symbol, node: ts.Node) {
    return this.raw.getTypeOfSymbolAtLocation(symbol, node);
  }
  typeToString(...args: Parameters<ts.TypeChecker["typeToString"]>) {
    return this.raw.typeToString(...args);
  }
  getVisibleSymbols(file: ts.SourceFile, meaning: ts.SymbolFlags) {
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
  readonly program: ts.NativeProgram;
  private checker?: CompilerChecker;
  private configDiagnostics: readonly ts.Diagnostic[] = [];
  private disposeVirtualFiles: () => void;
  private virtualFiles: Record<string, string>;

  constructor(
    readonly entry: string,
    options: ts.CompilerOptions = {},
    config?: string,
    virtualFiles: Record<string, string> = {},
    prepareEmit = false,
  ) {
    const api = getAPI();
    if (config) {
      const parsed = api.parseConfigFile(path.resolve(config));
      this.configDiagnostics = parsed.errors;
      options = {
        target: ts.ScriptTarget.ES2018,
        module: ts.ModuleKind.ESNext,
        strict: true,
        ...parsed.options,
        ...options,
      };
    }
    if (
      prepareEmit &&
      !options.allowImportingTsExtensions &&
      !options.allowJs &&
      !options.declaration &&
      !options.emitDeclarationOnly &&
      !options.composite &&
      !options.incremental &&
      !options.rootDir &&
      !options.outDir
    )
      options = { ...options, noEmit: false, noEmitOnError: false };

    this.disposeVirtualFiles = registerVirtualFiles(virtualFiles);
    this.virtualFiles = virtualFiles;
    this.program = api.createProgram([path.resolve(entry)], options);
    programCount++;
  }

  close() {
    this.program.dispose();
    this.disposeVirtualFiles();
  }

  getTypeChecker() {
    return (this.checker ??= new CompilerChecker(
      this.program.getProject().checker,
    ));
  }

  getCompilerOptions() {
    return this.program.getCompilerOptions();
  }

  getSourceFile(name: string) {
    return this.program.getSourceFile(path.resolve(name));
  }

  getSourceFiles() {
    return this.program
      .getSourceFileNames()
      .map((name) => this.program.getSourceFile(name))
      .filter((file): file is ts.SourceFile => !!file);
  }

  resolveModuleName(specifier: string, containingFile: string) {
    const source = this.getSourceFile(containingFile);
    if (!source) return undefined;
    const declaration = source.statements.find((statement) => {
      if (
        !ts.isImportDeclaration(statement) &&
        !ts.isExportDeclaration(statement)
      )
        return false;
      return (
        !!statement.moduleSpecifier &&
        ts.isStringLiteral(statement.moduleSpecifier) &&
        statement.moduleSpecifier.text === specifier
      );
    });
    if (
      !declaration ||
      (!ts.isImportDeclaration(declaration) &&
        !ts.isExportDeclaration(declaration)) ||
      !declaration.moduleSpecifier ||
      !ts.isStringLiteral(declaration.moduleSpecifier)
    )
      return undefined;
    return this.program.getResolvedModuleFromModuleSpecifier(
      declaration.moduleSpecifier,
      source.fileName,
    )?.resolvedFileName;
  }

  printNode(node: ts.Node) {
    return getAPI().printer.printNode(node);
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
    const declaration = files.get(
      path.resolve(this.entry.replace(/\.[cm]?tsx?$/, ".d.ts")),
    );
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
    const sameOptions = Object.keys(next).every(
      (key) =>
        current[key as keyof typeof current] === next[key as keyof typeof next],
    );
    const program = sameOptions
      ? undefined
      : new CompilerProgram(this.entry, next, undefined, this.virtualFiles);
    try {
      const output = (program ?? this).program.emitToString();
      if (output.diagnostics.length)
        throw new Error(
          output.diagnostics.map((diagnostic) => diagnostic.text).join("\n"),
        );
      return new Map(
        [...output.outputFiles].map(([name, file]) => [
          path.resolve(name),
          file.text,
        ]),
      );
    } finally {
      program?.close();
    }
  }

  getDiagnostics() {
    return [
      ...this.configDiagnostics,
      ...this.program.getSyntacticDiagnostics(),
      ...this.program.getBindDiagnostics(),
      ...this.program.getSemanticDiagnostics(),
      ...this.program.getProgramDiagnostics(),
    ];
  }
}

export function diagnostics(program: CompilerProgram) {
  const errors = program.getDiagnostics();
  if (errors.length)
    throw new Error(
      errors
        .map((error) => {
          const location = error.startPosition;
          return `${error.fileName ?? "tsconfig"}${location ? `:${location.line + 1}:${location.character + 1}` : ""} - TS${error.code}: ${error.text}`;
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
            moduleResolution: ts.ModuleResolutionKind.Bundler,
            strict: true,
            skipLibCheck: true,
          }
        : {}),
      noEmit: true,
      noEmitOnError: true,
    },
    options.tsconfig && path.resolve(options.tsconfig),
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
  return ts.createSourceFile(path.resolve(filename), text);
}
