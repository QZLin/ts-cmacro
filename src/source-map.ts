import path from "node:path";
import * as ts from "./typescript.js";
import { CompilerProgram, parseSource } from "./program.js";
import { NodeOrigins, type OriginMetadata } from "./origin.js";

const alphabet =
  "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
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

export interface NodeMapping {
  offset: number;
  origin?: OriginMetadata;
  end?: boolean;
}

export interface MappedChunk {
  text: string;
  mappings: NodeMapping[];
}

/** Match the transformed tree to the TypeScript printer's parsed output tree. */
export function printMappedNode(
  node: ts.Node,
  source: ts.SourceFile,
  origins: NodeOrigins,
  program: CompilerProgram,
): MappedChunk {
  const text = program.printNode(node);
  const printed = parseSource("__cmacro_mapping__.ts", text);
  const mappings: NodeMapping[] = [];
  const children = (node: ts.Node) => {
    const result: ts.Node[] = [];
    ts.forEachChild(node, (child) => {
      result.push(child);
    });
    return result;
  };
  const match = (authored: ts.Node, generated: ts.Node, depth = 0) => {
    if (generated.kind !== authored.kind) {
      // The printer inserts parentheses to preserve expression precedence.
      if (ts.isParenthesizedExpression(generated))
        match(authored, generated.expression, depth);
      return;
    }
    const origin = origins.get(authored);
    if (origin || depth === 0)
      mappings.push({ offset: generated.getStart(printed), origin });
    const from = children(authored),
      to = children(generated);
    let cursor = 0;
    for (const child of from) {
      while (
        cursor < to.length &&
        to[cursor].kind !== child.kind &&
        !ts.isParenthesizedExpression(to[cursor])
      )
        cursor++;
      if (cursor < to.length) match(child, to[cursor++], depth + 1);
    }
    if (origin || depth === 0)
      mappings.push({ offset: generated.end, origin, end: true });
  };
  if (printed.statements[0]) match(node, printed.statements[0]);
  return { text, mappings };
}

/** Source Map v3 segments at printed AST node boundaries, with UTF-16 columns. */
export function createSourceMap(
  chunks: MappedChunk[],
  separator: string,
  output: string | undefined,
  entry: string,
): string {
  const directory = output
    ? path.dirname(path.resolve(output))
    : path.dirname(entry);
  const sources: string[] = [];
  const sourcesContent: string[] = [];
  const names: string[] = [];
  const indices = new Map<string, number>();
  const nameIndices = new Map<string, number>();
  const code =
    '"use strict";\n' +
    chunks.map((chunk) => chunk.text).join(separator) +
    "\n";
  const positions = new Map<number, NodeMapping>();
  // Explicit segments prevent lookups on blank lines from borrowing an earlier node.
  let lineStart = 0;
  for (const line of code.split("\n")) {
    if (!line.trim()) positions.set(lineStart, { offset: 0 });
    lineStart += line.length + 1;
  }
  let offset = '"use strict";\n'.length;
  for (const chunk of chunks) {
    for (const mapping of chunk.mappings) {
      if (mapping.offset < chunk.text.length)
        positions.set(offset + mapping.offset, mapping);
    }
    positions.set(offset + chunk.text.length, { offset: 0 });
    offset += chunk.text.length + separator.length;
  }
  const lines: string[][] = [[]];
  let generatedLine = 0,
    generatedColumn = 0,
    cursor = 0;
  let previousSource = 0,
    previousLine = 0,
    previousColumn = 0,
    previousName = 0;
  let previousGeneratedColumn = 0;
  for (const [position, mapping] of [...positions].sort(([a], [b]) => a - b)) {
    while (cursor < position) {
      if (code[cursor++] === "\n") {
        generatedLine++;
        generatedColumn = 0;
        previousGeneratedColumn = 0;
        lines.push([]);
      } else generatedColumn++;
    }
    let segment = vlq(generatedColumn - previousGeneratedColumn);
    previousGeneratedColumn = generatedColumn;
    if (mapping.origin) {
      const { source, start, end, name } = mapping.origin;
      let sourceIndex = indices.get(source.fileName);
      if (sourceIndex === undefined) {
        sourceIndex = sources.length;
        indices.set(source.fileName, sourceIndex);
        sources.push(
          path.relative(directory, source.fileName).split(path.sep).join("/"),
        );
        sourcesContent.push(source.text);
      }
      const location = source.getLineAndCharacterOfPosition(
        mapping.end ? end : start,
      );
      segment +=
        vlq(sourceIndex - previousSource) +
        vlq(location.line - previousLine) +
        vlq(location.character - previousColumn);
      previousSource = sourceIndex;
      previousLine = location.line;
      previousColumn = location.character;
      if (name && !mapping.end) {
        let nameIndex = nameIndices.get(name);
        if (nameIndex === undefined) {
          nameIndex = names.length;
          names.push(name);
          nameIndices.set(name, nameIndex);
        }
        segment += vlq(nameIndex - previousName);
        previousName = nameIndex;
      }
    }
    lines[generatedLine].push(segment);
  }
  return JSON.stringify({
    version: 3,
    file: path.basename(output ?? "output.ts"),
    sources,
    sourcesContent,
    names,
    // Terminate the last segment so Node also decodes a final unmapped segment.
    mappings: lines.map((line) => line.join(",")).join(";") + ";",
  });
}
