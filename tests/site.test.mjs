import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { readdir, readFile } from "node:fs/promises";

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
test("public output supports root/subpath hosting and includes analytics on every page", async () => {
  for (const base of [
    "https://example.org/",
    "https://example.org/quantumclock/",
  ]) {
    execFileSync(process.execPath, ["scripts/build-site.mjs"], {
      env: { ...process.env, SITE_URL: base },
    });
    for (const file of await files("_site")) {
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
        await readFile(`_site/${link.split("#")[0]}`);
      }
    }
    assert.match(
      await readFile("_site/index.html", "utf8"),
      new RegExp(`content="${base}"`),
    );
  }
});
