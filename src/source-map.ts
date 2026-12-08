import path from "node:path";
import ts from "typescript";
import { NodeOrigins, type OriginMetadata } from "./origin.js";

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

export interface NodeMapping {
  offset: number;
  origin?: OriginMetadata;
  end?: boolean;
}

export interface MappedChunk {
  text: string;
  mappings: NodeMapping[];
}

// TypeScript exposes these printer/writer methods at runtime but omits them from
// its public declarations. Keep the adapter here so printing and position tracking
// use the same writer (including indentation, comments and escaped literals).
interface TextWriter {
  getTextPos(): number;
  getText(): string;
}
interface MappingPrinter extends ts.Printer {
  writeNode(hint: ts.EmitHint, node: ts.Node, source: ts.SourceFile, writer: TextWriter): void;
}
const writerAPI = ts as unknown as { createTextWriter(newLine: string): TextWriter };

export function printMappedNode(
  node: ts.Node,
  source: ts.SourceFile,
  origins: NodeOrigins,
): MappedChunk {
  const writer = writerAPI.createTextWriter("\n");
  const mappings: NodeMapping[] = [];
  const printer = ts.createPrinter({
    removeComments: false,
    newLine: ts.NewLineKind.LineFeed,
  }, {
    isEmitNotificationEnabled: () => true,
    onEmitNode(hint, current, emit) {
      const origin = origins.get(current);
      mappings.push({ offset: writer.getTextPos(), origin });
      emit(hint, current);
      mappings.push({ offset: writer.getTextPos(), origin, end: true });
    },
  }) as MappingPrinter;
  printer.writeNode(ts.EmitHint.Unspecified, node, source, writer);
  const text = writer.getText();
  // Notifications precede indentation and leading trivia. Move starts past whitespace.
  for (const mapping of mappings) {
    if (!mapping.end)
      while (mapping.offset < text.length && /\s/.test(text[mapping.offset])) mapping.offset++;
  }
  return { text, mappings };
}

/** Source Map v3 segments at printed AST node boundaries, with UTF-16 columns. */
export function createSourceMap(
  chunks: MappedChunk[],
  separator: string,
  output: string | undefined,
  entry: string,
): string {
  const directory = output ? path.dirname(path.resolve(output)) : path.dirname(entry);
  const sources: string[] = [];
  const sourcesContent: string[] = [];
  const names: string[] = [];
  const indices = new Map<string, number>();
  const nameIndices = new Map<string, number>();
  const code = '"use strict";\n' + chunks.map((chunk) => chunk.text).join(separator) + "\n";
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
  let generatedLine = 0, generatedColumn = 0, cursor = 0;
  let previousSource = 0, previousLine = 0, previousColumn = 0, previousName = 0;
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
        sources.push(path.relative(directory, source.fileName).split(path.sep).join("/"));
        sourcesContent.push(source.text);
      }
      const location = source.getLineAndCharacterOfPosition(mapping.end ? end : start);
      segment += vlq(sourceIndex - previousSource) +
        vlq(location.line - previousLine) + vlq(location.character - previousColumn);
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
