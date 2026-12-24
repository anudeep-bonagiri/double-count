// Runs on Vercel before the build. The site lives at anudeepb.tech/hackathon/<event>, so addresses that start at the root move under that path.
// Local development is untouched: this does nothing unless Vercel (or PREPARE=1 in a throwaway copy) runs it.
import fs from "node:fs";
import path from "node:path";
if (!process.env.VERCEL && !process.env.PREPARE) { console.log("Not on Vercel, nothing to prepare."); process.exit(0); }
const s = JSON.parse(fs.readFileSync(new URL("./site.json", import.meta.url), "utf8")), base = s.path;
const SKIP = new Set(["node_modules", ".git", ".next", ".vercel", "dist", "_out", "deploy", "runtime"]), CODE = /\.(js|jsx|mjs|ts|tsx|css)$/;
const walk = (d) => fs.readdirSync(d, { withFileTypes: true }).flatMap((f) => SKIP.has(f.name) ? [] : f.isDirectory() ? walk(path.join(d, f.name)) : [path.join(d, f.name)]);
const rebase = (t, markup) => {
  t = t.replace(/(fetch\(\s*|EventSource\(\s*|register\(\s*|useJson\(\s*|from\s+)(['"`])\/(?!\/)/g, `$1$2${base}/`).replace(/((?:src|href)=\{`)\/(?!\/)/g, `$1${base}/`)
    .replaceAll("${window.location.origin}/duckdb/", "${window.location.origin}" + base + "/duckdb/");
  if (markup) t = t.replace(/((?:src|href)=)(['"])\/(?!\/)/g, `$1$2${base}/`).replace(/((?:src|href)=)(['"])(?![a-z]+:|\/|#|\2)/g, `$1$2${base}/`).replace(/(url\(['"]?)\/(?!\/)/g, `$1${base}/`);
  return t;
};
const edit = (f, markup) => { const a = fs.readFileSync(f, "utf8"), b = rebase(a, markup); if (a !== b) fs.writeFileSync(f, b); };
for (const f of walk(".")) if (CODE.test(f) && !/\.test\./.test(f)) edit(f, s.kind === "static" && f.endsWith(".css"));

if (s.kind === "next") {
  for (const f of fs.readdirSync(".")) if (/^next\.config\./.test(f)) fs.rmSync(f);
  fs.writeFileSync("next.config.mjs", `export default ${JSON.stringify({ basePath: base, devIndicators: false, outputFileTracingIncludes: { "/**": ["./data/**/*", "./runs/**/*", "./docs/PROOF.md"] } })};\n`);
} else if (s.kind === "vite") {
  const own = fs.readdirSync(".").find((f) => /^vite\.config\./.test(f)), ext = own.split(".").pop();
  fs.renameSync(own, `vite.own.${ext}`);
  fs.writeFileSync("vite.config.mjs", `import { mergeConfig } from "vite";\nimport own from "./vite.own.${ext}";\nexport default mergeConfig(own, { base: "${base}/", build: { outDir: "dist${base}", emptyOutDir: true } });\n`);
} else {
  for (const [from, to] of Object.entries(s.copy ?? {})) { fs.mkdirSync(path.dirname(to), { recursive: true }); fs.copyFileSync(from, to); }
  const out = "_out" + base, from = s.public ?? ".", leave = new Set([...SKIP, "package.json", "package-lock.json", "README.md", "vercel.json"]);
  fs.mkdirSync(out, { recursive: true }); leave.delete("runtime");
  for (const n of fs.readdirSync(from)) if (!leave.has(n)) fs.cpSync(path.join(from, n), path.join(out, n), { recursive: true });
  const all = (d) => fs.readdirSync(d, { withFileTypes: true }).flatMap((f) => f.isDirectory() ? all(path.join(d, f.name)) : [path.join(d, f.name)]);
  for (const f of all(out)) if (f.endsWith(".html")) edit(f, true);
  if (s.events) fs.writeFileSync(out + "/events", `retry: 86400000\ndata: ${JSON.stringify(s.events)}\n\n`);
}
console.log(`Prepared for ${base}`);
