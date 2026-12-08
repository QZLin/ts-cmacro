import path from "node:path";
import ts from "typescript";

const alphabet = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
function vlq(value: number): string {
  let bits = value < 0 ? -value * 2 + 1 : value * 2;
  let result = "";
  do {
    const digit = bits % 32;
    bits = Math.floor(bits / 32);
    result += alphabet[digit + (bits ? 32 : 0)];
  } while (bits);
  return result;
}

/** Statement-level mappings; synthetic statements and separators stay unmapped. */
export function createSourceMap(
  chunks: { text: string; source?: ts.SourceFile; node?: ts.Node }[],
  separator: string,
  output: string | undefined,
  entry: string,
): string {
  const directory = output ? path.dirname(path.resolve(output)) : path.dirname(entry);
  const sources: string[] = [];
  const sourcesContent: string[] = [];
  const indices = new Map<string, number>();
  const lines: string[] = [""]; // Generated strict-mode directive.
  let previousSource = 0, previousLine = 0, previousColumn = 0;
  chunks.forEach((chunk, index) => {
    let segment = "";
    if (chunk.source && chunk.node && chunk.node.pos >= 0) {
      const source = chunk.source;
      let sourceIndex = indices.get(source.fileName);
      if (sourceIndex === undefined) {
        sourceIndex = sources.length;
        indices.set(source.fileName, sourceIndex);
        sources.push(path.relative(directory, source.fileName).split(path.sep).join("/"));
        sourcesContent.push(source.text);
      }
      const location = source.getLineAndCharacterOfPosition(chunk.node.getStart(source));
      segment = vlq(0) + vlq(sourceIndex - previousSource) +
        vlq(location.line - previousLine) + vlq(location.character - previousColumn);
      previousSource = sourceIndex;
      previousLine = location.line;
      previousColumn = location.character;
    }
    lines.push(segment);
    // Continuation lines resolve to the same authored statement, at column zero.
    const count = chunk.text.split("\n").length - 1;
    for (let line = 0; line < count; line++) lines.push(segment ? "AAAA" : "");
    if (index < chunks.length - 1)
      for (let line = 1; line < separator.length; line++) lines.push("");
  });
  return JSON.stringify({
    version: 3,
    file: path.basename(output ?? "output.ts"),
    sources,
    sourcesContent,
    names: [],
    mappings: lines.join(";"),
  });
}
