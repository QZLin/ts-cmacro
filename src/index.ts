import { load } from "./program.js";
import { closeAPI } from "./typescript.js";
import { ModuleGraph } from "./graph.js";
import { generate } from "./generator.js";

export interface BuildOptions {
  entry: string;
  tsconfig?: string;
  compact?: boolean;
  sourceMap?: false | "inline" | "external";
  /** Output path, used to resolve source paths and the external map URL. */
  output?: string;
}

export interface BuildResult {
  code: string;
  /** JSON-encoded Source Map v3. */
  map: string;
}

/** Flatten local TypeScript modules to a checked script, without runtime wrappers. */
export function build(
  options: BuildOptions & { sourceMap: "external" },
): BuildResult;
export function build(
  options: BuildOptions & { sourceMap?: false | "inline" },
): string;
export function build(options: BuildOptions): string | BuildResult;
export function build(options: BuildOptions): string | BuildResult {
  let loaded: ReturnType<typeof load> | undefined;
  try {
    loaded = load(options);
    const graph = new ModuleGraph(loaded.program, loaded.compilerOptions);
    graph.collect(loaded.file);
    graph.sort(loaded.file);
    return generate(loaded, graph, options);
  } finally {
    loaded?.program.close();
    closeAPI();
  }
}
