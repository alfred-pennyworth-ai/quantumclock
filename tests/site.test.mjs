import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtemp, readdir, readFile, rm } from "node:fs/promises";

import { tmpdir } from "node:os";
import { join } from "node:path";

async function files(dir) {
  const entries = await readdir(dir, { withFileTypes: true });
  return (
    await Promise.all(
      entries.map((e) =>
        e.isDirectory() ? files(`${dir}/${e.name}`) : `${dir}/${e.name}`,
      ),
    )
  ).flat();
}
test("public output supports root/subpath hosting and includes analytics on every page", async (t) => {
  const outputDir = await mkdtemp(join(tmpdir(), "quantumclock-site-"));
  t.after(() => rm(outputDir, { recursive: true, force: true }));
  for (const base of [
    "https://example.org/",
    "https://example.org/quantumclock/",
  ]) {
    execFileSync(process.execPath, ["scripts/build-site.mjs", outputDir], {
      env: { ...process.env, SITE_URL: base },
    });
    for (const file of await files(outputDir)) {
      if (!/\.(html|js|css|json|xml)$/.test(file)) continue;
      const text = await readFile(file, "utf8");
      assert.ok(!text.includes("alfred-pennyworth-ai.github.io"), file);
      assert.ok(!text.includes("%%SITE_URL%%"), file);
      assert.doesNotMatch(text, /(?:href|src)\s*=\s*["']\//, file);
      assert.doesNotMatch(text, /url\(\s*["']?\/(?!\/)/, file);
      if (!file.endsWith(".html")) continue;
      assert.match(
        text.split("</head>")[0],
        /src="assets\/analytics.js"/,
        file,
      );
      for (const [, link] of text.matchAll(/(?:href|src)="([^"]+)"/g)) {
        if (/^(?:https?:|#)/.test(link)) continue;
        await readFile(`${outputDir}/${link.split("#")[0]}`);
      }
    }
    const index = await readFile(`${outputDir}/index.html`, "utf8");
    assert.ok(index.includes(`<meta property="og:url" content="${base}"`));
    assert.match(index, /<section id="sources">[\s\S]*?PostHog[\s\S]*?<\/section>/);
    const missing = await readFile(`${outputDir}/404.html`, "utf8");
    assert.ok(missing.includes(`<head>\n    <base href="${base}" />`));
    const resolvedBase = new URL(missing.match(/<base href="([^"]+)"/)[1], new URL("missing/nested/page", base));
    for (const [, link] of missing.matchAll(/(?:href|src)="(assets\/[^"']+|index.html)"/g)) {
      assert.equal(new URL(link, resolvedBase).href, `${base}${link}`);
    }
  }
});
