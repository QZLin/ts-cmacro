import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { createRequire } from "node:module";
import {
  API,
  type Project,
  type Checker,
  type Symbol as APISymbol,
  type CompilerOptions,
} from "typescript/unstable/sync";
import * as ts from "./typescript.js";
import { validateModules } from "./modules.js";
import type { BuildOptions } from "./index.js";

const require = createRequire(import.meta.url);
// Node 16 cannot load the package's extensionless ESM bin entry.
const compiler = path.join(
  path.dirname(require.resolve("typescript/package.json")),
  "lib/tsc.js",
);

/** Convert API enums and resolved library paths back to tsconfig JSON. */
function jsonOptions(options: CompilerOptions): Record<string, unknown> {
  const result: Record<string, unknown> = { ...options };
  for (const key of [
    "configFilePath",
    "outFile",
    "tsBuildInfoFile",
    "pathsBasePath",
  ])
    delete result[key];
  const basePath = (options as CompilerOptions & { pathsBasePath?: string })
    .pathsBasePath;
  if (basePath && options.paths)
    result.paths = Object.fromEntries(
      Object.entries(options.paths).map(([key, targets]) => [
        key,
        targets.map((target) => path.resolve(basePath, target)),
      ]),
    );
  const enums: Record<string, Record<number, string>> = {
    target: ts.ScriptTarget,
    module: ts.ModuleKind,
    moduleResolution: {
      1: "classic",
      2: "node10",
      3: "node16",
      99: "nodenext",
      100: "bundler",
    },
    moduleDetection: { 1: "auto", 2: "legacy", 3: "force" },
    jsx: {
      1: "preserve",
      2: "react-native",
      3: "react",
      4: "react-jsx",
      5: "react-jsxdev",
    },
    newLine: { 0: "crlf", 1: "lf" },
  };
  for (const [key, values] of Object.entries(enums))
    if (typeof result[key] === "number")
      result[key] = values[result[key] as number];
  if (options.lib)
    result.lib = options.lib.map((lib) =>
      lib.replace(/^lib\./, "").replace(/\.d\.ts$/, ""),
    );
  return result;
}

export class NativeSymbol {
  constructor(readonly raw: APISymbol) {}
  get name() {
    return this.raw.name;
  }
  get flags() {
    return this.raw.flags;
  }
  get declarations(): ts.Node[] {
    return this.raw.declarations.flatMap((handle) => handle.resolve() ?? []);
  }
}

export class NativeChecker {
  private symbols = new Map<APISymbol, NativeSymbol>();
  constructor(private raw: Checker) {}
  private wrap(symbol: APISymbol | undefined): NativeSymbol | undefined {
    if (!symbol) return undefined;
    let wrapped = this.symbols.get(symbol);
    if (!wrapped)
      this.symbols.set(symbol, (wrapped = new NativeSymbol(symbol)));
    return wrapped;
  }
  getSymbolAtLocation(node: ts.Node) {
    return this.wrap(this.raw.getSymbolAtLocation(node));
  }
  getExportSymbolOfSymbol(symbol: NativeSymbol) {
    return this.wrap(symbol.raw.getExportSymbol())!;
  }
  getExportsOfModule(symbol: NativeSymbol) {
    return this.raw.getExportsOfModule(symbol.raw).map((s) => this.wrap(s)!);
  }
  getAliasedSymbol(symbol: NativeSymbol) {
    return this.wrap(this.raw.getAliasedSymbol(symbol.raw))!;
  }
  getExportSpecifierLocalTargetSymbol(node: ts.Node) {
    return this.wrap(this.raw.getExportSpecifierLocalTargetSymbol(node));
  }
  getShorthandAssignmentValueSymbol(node: ts.Node) {
    return this.wrap(this.raw.getShorthandAssignmentValueSymbol(node));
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
    return this.wrap(
      this.raw.resolveName(name, meaning, location, excludeGlobals),
    );
  }
  getTypeOfSymbolAtLocation(symbol: NativeSymbol, node: ts.Node) {
    return this.raw.getTypeOfSymbolAtLocation(symbol.raw, node);
  }
  typeToString(...args: Parameters<Checker["typeToString"]>) {
    return this.raw.typeToString(...args);
  }
  getSymbolsInScope(
    file: ts.SourceFile,
    meaning: ts.SymbolFlags,
  ): NativeSymbol[] {
    const symbols = new Set<NativeSymbol>();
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

export class NativeProgram {
  readonly api: API;
  readonly project: Project;
  private snapshot: ReturnType<API["updateSnapshot"]>;
  private checker: NativeChecker;
  readonly entry: string;
  constructor(
    entry: string,
    options: CompilerOptions = {},
    config?: string,
    virtualFiles: Record<string, string> = {},
  ) {
    this.entry = entry;
    const configPath = path.join(
      path.dirname(entry),
      `__cmacro_${Math.random().toString(36).slice(2)}.json`,
    );
    virtualFiles = {
      ...virtualFiles,
      [configPath]: JSON.stringify({
        ...(config ? { extends: config } : {}),
        compilerOptions: jsonOptions(options),
        files: [entry],
        include: [],
        exclude: [],
      }),
    };
    this.api = new API({
      fs: {
        readFile: (name) => virtualFiles[name],
        fileExists: (name) => (name in virtualFiles ? true : undefined),
        directoryExists: (name) =>
          Object.keys(virtualFiles).some((file) => path.dirname(file) === name)
            ? true
            : undefined,
      },
    });
    try {
      if (config) {
        const parsed = this.api.parseConfigFile(config).options;
        virtualFiles[configPath] = JSON.stringify({
          extends: config,
          compilerOptions: jsonOptions({
            target:
              (parsed.target as CompilerOptions["target"]) ??
              ts.ScriptTarget.ES2018,
            module:
              (parsed.module as CompilerOptions["module"]) ??
              ts.ModuleKind.ESNext,
            strict: (parsed.strict as boolean | undefined) ?? true,
            ...options,
          }),
          files: [entry],
          include: [],
          exclude: [],
        });
      }
      this.snapshot = this.api.updateSnapshot({ openProjects: [configPath] });
      const project = this.snapshot.getProject(configPath);
      if (!project) throw new Error(`Cannot load project ${config ?? entry}`);
      this.project = project;
      this.checker = new NativeChecker(project.checker);
    } catch (error) {
      this.api.close();
      throw error;
    }
  }
  close() {
    this.snapshot.dispose();
    this.api.close();
  }
  getTypeChecker() {
    return this.checker;
  }
  getCompilerOptions() {
    return this.project.program.getCompilerOptions();
  }
  getSourceFile(name: string) {
    return this.project.program.getSourceFile(name);
  }
  getSourceFiles() {
    return this.project.program
      .getSourceFileNames()
      .flatMap((name) => this.getSourceFile(name) ?? []);
  }
  printNode(node: ts.Node) {
    return this.project.emitter.printNode(node, {
      preserveSourceNewlines: true,
    });
  }
  declarations(code: string): string {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "cmacro-declarations-"));
    try {
      const entry = path.join(dir, "output.ts");
      const config = path.join(dir, "tsconfig.json");
      fs.writeFileSync(entry, code);
      fs.writeFileSync(
        config,
        JSON.stringify({
          compilerOptions: jsonOptions({
            ...this.getCompilerOptions(),
            noEmit: false,
            noEmitOnError: false,
            declaration: true,
            emitDeclarationOnly: true,
            declarationMap: false,
            rootDir: undefined,
            outDir: undefined,
            declarationDir: undefined,
          }),
          files: [entry],
        }),
      );
      try {
        execFileSync(process.execPath, [compiler, "-p", config], {
          stdio: "pipe",
        });
      } catch (error) {
        if (!fs.existsSync(path.join(dir, "output.d.ts"))) throw error;
      }
      return fs.readFileSync(path.join(dir, "output.d.ts"), "utf8");
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  }
  emit(options: CompilerOptions): Map<string, string> {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "cmacro-emit-"));
    try {
      const output = path.join(dir, "output");
      const config = path.join(dir, "tsconfig.json");
      fs.writeFileSync(
        config,
        JSON.stringify({
          compilerOptions: jsonOptions({
            ...this.getCompilerOptions(),
            ...options,
            rootDir: path.parse(this.entry).root,
            outDir: output,
            incremental: false,
            composite: false,
          }),
          files: [this.entry],
        }),
      );
      try {
        execFileSync(process.execPath, [compiler, "-p", config], {
          encoding: "utf8",
          stdio: "pipe",
        });
      } catch (error) {
        if (!fs.existsSync(output))
          throw new Error(
            String((error as { stdout?: string }).stdout ?? error),
          );
      }
      const files = new Map<string, string>();
      const visit = (directory: string) => {
        for (const item of fs.readdirSync(directory, { withFileTypes: true })) {
          const name = path.join(directory, item.name);
          if (item.isDirectory()) visit(name);
          else
            files.set(
              path.join(
                path.parse(this.entry).root,
                path.relative(output, name),
              ),
              fs.readFileSync(name, "utf8"),
            );
        }
      };
      visit(output);
      return files;
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  }
}

export function diagnostics(program: NativeProgram) {
  const native = program.project.program;
  const errors = [
    ...native.getConfigFileParsingDiagnostics(),
    ...native.getProgramDiagnostics(),
    ...native.getSyntacticDiagnostics(),
    ...native.getBindDiagnostics(),
    ...native.getSemanticDiagnostics(),
  ];
  if (errors.length)
    throw new Error(
      errors
        .map((error) => {
          const source =
            error.fileName && program.getSourceFile(error.fileName);
          const location =
            source && source.getLineAndCharacterOfPosition(error.pos);
          return `${error.fileName ?? "tsconfig"}${location ? `:${location.line + 1}:${location.character + 1}` : ""} - TS${error.code}: ${error.text}`;
        })
        .join("\n"),
    );
}

export function load(options: BuildOptions) {
  const entry = path.resolve(options.entry);
  const program = new NativeProgram(
    entry,
    {
      ...(!options.tsconfig
        ? {
            target: ts.ScriptTarget.ES2018,
            module: ts.ModuleKind.ESNext,
            strict: true,
          }
        : {}),
      noEmit: true,
      noEmitOnError: true,
      ignoreDeprecations: "6.0",
    },
    options.tsconfig && path.resolve(options.tsconfig),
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

/** Parse with the native compiler; the decoded AST remains valid after the session closes. */
export function parseSource(filename: string, text: string): ts.SourceFile {
  filename = path.resolve(filename);
  const program = new NativeProgram(
    filename,
    { noResolve: true, noLib: true, allowJs: true },
    undefined,
    { [filename]: text },
  );
  try {
    return program.getSourceFile(filename)!;
  } finally {
    program.close();
  }
}
