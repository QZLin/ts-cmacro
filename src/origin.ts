import ts from "typescript";

/** Authored range retained independently of synthetic node positions and parents. */
export interface OriginMetadata {
  source: ts.SourceFile;
  start: number;
  end: number;
  name?: string;
}

export class NodeOrigins {
  private readonly metadata = new WeakMap<ts.Node, OriginMetadata>();

  register(source: ts.SourceFile): void {
    const visit = (node: ts.Node) => {
      this.metadata.set(node, {
        source,
        start: node.getStart(source),
        end: node.end,
        name: ts.isIdentifier(node) ? node.text : undefined,
      });
      ts.forEachChild(node, visit);
    };
    visit(source);
  }

  get(node: ts.Node): OriginMetadata | undefined {
    return this.metadata.get(node) ?? this.metadata.get(ts.getOriginalNode(node));
  }

  /** New replacement children inherit the replaced expression; authored children keep their ranges. */
  inherit(replacement: ts.Node, original: ts.Node): void {
    const origin = this.get(original);
    if (!origin) return;
    const visit = (node: ts.Node) => {
      if (!this.get(node)) this.metadata.set(node, origin);
      ts.forEachChild(node, visit);
    };
    visit(replacement);
  }
}
