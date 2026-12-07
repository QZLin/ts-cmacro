import path from "node:path";
import ts from "typescript";
import type { BuildOptions } from "./index.js";

export function diagnostics(program: ts.Program, host: ts.CompilerHost) {
  const errors = ts.getPreEmitDiagnostics(program);
  if (errors.length)
    throw new Error(ts.formatDiagnosticsWithColorAndContext(errors, host));
}

export function load(options: BuildOptions) {
  const entry = path.resolve(options.entry);
  let compilerOptions: ts.CompilerOptions = {
    target: ts.ScriptTarget.ES2018,
    strict: true,
  };
  if (options.tsconfig) {
    const configPath = path.resolve(options.tsconfig);
    const config = ts.readConfigFile(configPath, ts.sys.readFile);
    const parsed = ts.parseJsonConfigFileContent(
      config.config ?? {},
      ts.sys,
      path.dirname(configPath),
      undefined,
      configPath,
    );
    const errors = config.error ? [config.error] : parsed.errors;
    if (errors.length)
      throw new Error(
        ts.formatDiagnosticsWithColorAndContext(
          errors,
          ts.createCompilerHost(compilerOptions),
        ),
      );
    compilerOptions = { ...compilerOptions, ...parsed.options };
  }
  // Keep the project's module resolution mode (including NodeNext) for input checking.
  compilerOptions = {
    module: ts.ModuleKind.ESNext,
    ...compilerOptions,
    noEmit: true,
    noEmitOnError: true,
  };
  const host = ts.createCompilerHost(compilerOptions);
  const program = ts.createProgram([entry], compilerOptions, host);
  diagnostics(program, host);
  const file = program.getSourceFile(entry);
  if (!file) throw new Error(`Entry file not found: ${entry}`);
  return { program, host, compilerOptions, file };
}
