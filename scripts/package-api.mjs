// Prepara apps/api/deploy/: una cartella AUTOSUFFICIENTE da pubblicare su Azure Functions (Flex Consumption).
// Contiene solo: host.json, il codice compilato e le librerie di produzione (versioni identiche a quelle provate).
//   node scripts/package-api.mjs
import { execFileSync } from "node:child_process";
import { cpSync, existsSync, mkdirSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const npm = process.platform === "win32" ? "npm.cmd" : "npm";
const out = join("apps", "api", "deploy");
// Librerie che il codice compilato NON include dentro di sé (vedi "build" di apps/api/package.json).
const EXTERNAL = ["@azure/functions", "@azure/cosmos", "@azure/identity", "jose"];

console.log("1/4 Compilo il backend…");
execFileSync(npm, ["run", "build", "-w", "apps/api"], { stdio: "inherit", shell: process.platform === "win32" });

console.log("2/4 Preparo la cartella", out);
rmSync(out, { recursive: true, force: true });
mkdirSync(join(out, "dist", "functions"), { recursive: true });
cpSync(join("apps", "api", "host.json"), join(out, "host.json"));
for (const f of readdirSync(join("apps", "api", "dist", "functions")).filter((n) => n.endsWith(".js"))) {
  cpSync(join("apps", "api", "dist", "functions", f), join(out, "dist", "functions", f)); // senza file .map
}

const version = (name) => JSON.parse(readFileSync(join("node_modules", ...name.split("/"), "package.json"), "utf8")).version;
const dependencies = Object.fromEntries(EXTERNAL.map((n) => [n, version(n)])); // versioni esatte, già provate
writeFileSync(
  join(out, "package.json"),
  JSON.stringify({ name: "impegni-api-deploy", version: "1.0.0", private: true, main: "dist/functions/*.js", dependencies }, null, 2) + "\n",
);

console.log("3/4 Installo solo le librerie di produzione…");
execFileSync(npm, ["install", "--omit=dev", "--no-audit", "--no-fund", "--loglevel=error"], { cwd: out, stdio: "inherit", shell: process.platform === "win32" });

console.log("4/4 Verifico che ogni funzione si carichi con le sole librerie del pacchetto…");
let bad = 0;
for (const f of readdirSync(join(out, "dist", "functions")).filter((n) => n.endsWith(".js"))) {
  try {
    execFileSync(process.execPath, ["-e", `require("./dist/functions/${f}")`], { cwd: out, stdio: "pipe" });
    console.log("  ok  ", f);
  } catch (e) {
    bad++;
    console.log("  ERRORE", f, String(e.stderr ?? e.message).split("\n").find((l) => /Error|Cannot find/.test(l)) ?? "");
  }
}
const size = (dir) => readdirSync(dir, { withFileTypes: true }).reduce((n, d) => n + (d.isDirectory() ? size(join(dir, d.name)) : statSync(join(dir, d.name)).size), 0);
console.log(`\nPacchetto: ${out} (${(size(out) / 1024 / 1024).toFixed(1)} MB)`);
if (bad) { console.error(`${bad} funzioni non si caricano: NON pubblicare.`); process.exit(1); }
if (!existsSync(join(out, "node_modules", "@azure", "functions"))) { console.error("Manca @azure/functions: NON pubblicare."); process.exit(1); }
console.log("Pronto da pubblicare.");
