import path from "node:path";
import { fileURLToPath } from "node:url";
import esbuild from "esbuild";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const rootDir = path.resolve(__dirname, "..");
const prod = process.argv[2] !== "dev";

await esbuild.build({
  absWorkingDir: rootDir,
  entryPoints: [path.join(__dirname, "src", "main.ts")],
  bundle: true,
  outfile: path.join(rootDir, "main.js"),
  external: [
    "obsidian",
    "electron",
    "@codemirror/*",
    "@lezer/*",
  ],
  format: "cjs",
  platform: "browser",
  target: "es2022",
  logLevel: "info",
  sourcemap: prod ? false : "inline",
  treeShaking: true,
  minifySyntax: prod,
});
