import { cp, mkdir, readFile, readdir, rm, writeFile } from "node:fs/promises";

const outputDir = process.argv[2] || "_site";
const defaultSiteURL = "https://alfred-pennyworth-ai.github.io/quantumclock/";
const url = new URL(process.env.SITE_URL || defaultSiteURL);
if (
  !["https:", "http:"].includes(url.protocol) ||
  url.search ||
  url.hash ||
  url.username ||
  url.password
) {
  throw new Error(
    "SITE_URL must be an HTTP(S) base URL without credentials, query or fragment",
  );
}
if (!url.pathname.endsWith("/")) url.pathname += "/";
const siteURL = url.href;
await rm(outputDir, { recursive: true, force: true });
await mkdir(`${outputDir}/data`, { recursive: true });
for (const file of [
  "index.html",
  "methodology.html",
  "p2pk.html",
  "404.html",
]) {
  const html = await readFile(file, "utf8");
  const escaped = siteURL.replaceAll("&", "&amp;").replaceAll('"', "&quot;");
  await writeFile(
    `${outputDir}/${file}`,
    html.replaceAll("%%SITE_URL%%", escaped),
  );
}
await cp("assets", `${outputDir}/assets`, { recursive: true });
for (const file of await readdir("data")) {
  if (file.endsWith(".json"))
    await cp(`data/${file}`, `${outputDir}/data/${file}`);
}
try {
  await cp("CNAME", `${outputDir}/CNAME`);
} catch (error) {
  if (error.code !== "ENOENT") throw error;
}
console.log(`Built ${outputDir} for ${siteURL}`);
