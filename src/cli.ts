#!/usr/bin/env node
import { Command, Option } from "commander";
import fs from "node:fs";
import path from "node:path";
import { build } from "./index.js";

const program = new Command();
const { version } = JSON.parse(
  fs.readFileSync(new URL("../package.json", import.meta.url), "utf8"),
) as { version: string };

program
  .name("ts-cmacro")
  .version(version)
  .argument("<entry>", "Entry TypeScript file")
  .option("-o, --output <file>", "Output file path")
  .option("-c, --compact", "Use fewer separators between statements")
  .option("-p, --project <file>", "Path to tsconfig.json")
  .addOption(
    new Option(
      "--source-map <mode>",
      "Generate inline or external source map",
    ).choices(["inline", "external"]),
  )
  .action(
    (
      entry: string,
      options: {
        output?: string;
        compact?: boolean;
        project?: string;
        sourceMap?: "inline" | "external";
      },
    ) => {
      if (options.sourceMap === "external" && !options.output)
        program.error("--source-map external requires --output");
      try {
        const result = build({
          entry,
          output: options.output,
          sourceMap: options.sourceMap,
          compact: options.compact,
          tsconfig: options.project,
        });

        const code = typeof result === "string" ? result : result.code;
        if (options.output) {
          fs.mkdirSync(path.dirname(options.output), { recursive: true });
          fs.writeFileSync(options.output, code);
          if (typeof result !== "string")
            fs.writeFileSync(options.output + ".map", result.map);
        } else {
          process.stdout.write(code);
        }
      } catch (error) {
        program.error(
          `ts-cmacro: ${error instanceof Error ? error.message : String(error)}`,
        );
      }
    },
  );

program.parse(process.argv);
