import { load } from "./program.js";
import { ModuleGraph } from "./graph.js";
import { generate } from "./generator.js";

export interface BuildOptions {
  entry: string;
  tsconfig?: string;
  compact?: boolean;
}

/** Flatten local TypeScript modules to a checked script, without runtime wrappers. */
export function build(options: BuildOptions): string {
  const loaded = load(options);
  const graph = new ModuleGraph(
    loaded.program,
    loaded.compilerOptions,
    loaded.host,
  );
  graph.collect(loaded.file);
  graph.sort(loaded.file);
  return generate(loaded, graph, options);
}
