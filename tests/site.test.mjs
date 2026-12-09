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
      env: { ...process.env, SITE_URL: base, PROD_URL: base },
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

test('shared design assets are local, licensed and linked on every page', async () => {
  const root = new URL('../', import.meta.url);
  const pages = (await readdir(root, { recursive: true })).filter(name => name.endsWith('.html') && !name.startsWith('_site/') && !name.startsWith('node_modules/') && !name.startsWith('.'));
  assert.ok(pages.length > 0);
  for (const name of pages) {
    const html = await readFile(new URL(name, root), 'utf8');
    assert.match(html, /href\s*=\s*["']assets\/ds\.css["']/);
    assert.match(html, /src\s*=\s*["']assets\/ds\.js["']/);
    assert.match(html, /<link\s+rel="preload"\s+href="assets\/fonts\/manrope-latin-wght-normal\.woff2"\s+as="font"\s+type="font\/woff2"\s+crossorigin/);
    assert.match(html, /assets\/analytics\.js/);
    assert.match(html, /class="ds-skip"/);
    for (const component of ['ds-topbar', 'ds-header', 'ds-footer']) {
      assert.match(html, new RegExp('class="[^"]*\\b' + component + '\\b'), name);
    }
    assert.ok(html.indexOf('href="assets/ds.css"') < html.indexOf('href="assets/style.css"'), name);
    assert.match(html, /<script\s+defer\s+src="assets\/ds\.js"><\/script>/, name);
    for (const table of html.matchAll(/<table\b[^>]*>/g)) {
      assert.match(table[0], /class="[^"]*\bds-table\b/, name);
    }
  }
  assert.ok((await readFile(new URL('assets/fonts/manrope-latin-wght-normal.woff2', root))).length > 1000);
  assert.match(await readFile(new URL('assets/fonts/OFL-Manrope.txt', root), 'utf8'), /SIL OPEN FONT LICENSE/);
  const css = await readFile(new URL('assets/ds.css', root), 'utf8');
  assert.match(css, /prefers-reduced-motion\s*:\s*reduce/);
  assert.match(css, /@font-face\s*\{[^}]*src\s*:\s*url\(\s*['"]?fonts\/manrope-latin-wght-normal\.woff2['"]?\s*\)/s);
  assert.ok(Buffer.byteLength(css) < 14000);
  assert.ok((await readFile(new URL('assets/ds.js', root))).length < 3000);
  async function inspect(dir) {
    for (const entry of await readdir(dir, { withFileTypes: true })) {
      if (entry.name.startsWith('.') || ['node_modules', '_site'].includes(entry.name)) continue;
      const file = new URL(entry.name + (entry.isDirectory() ? '/' : ''), dir);
      if (entry.isDirectory()) { await inspect(file); continue; }
      if (!/\.(html|css|js|mjs|json|md|txt)$/.test(entry.name)) continue;
      const source = await readFile(file, 'utf8');
      for (const forbidden of ['ap' + 'yx', 'gp' + 'usd']) assert.ok(!source.toLowerCase().includes(forbidden), `${file}: reference branding`);

    }
  }
  await inspect(root);
});

test('chart marks, inline tooltips and dark-band muted text preserve presentation', async () => {
  const shared = await readFile(new URL('../assets/ds.css', import.meta.url), 'utf8');
  const local = await readFile(new URL('../assets/style.css', import.meta.url), 'utf8');
  assert.match(local, /\.ds-chart \.chart-bar\s*\{[^}]*fill:\s*var\(--ds-chart-7\);[^}]*stroke:\s*none;/);
  const tooltipRules = [...(shared + local).matchAll(/([^{}]*tooltip[^{}]*)\{([^{}]*)\}/g)];
  assert.ok(tooltipRules.length);
  for (const [, , declarations] of tooltipRules) {
    assert.doesNotMatch(declarations, /position:\s*absolute|display:\s*none|visibility:\s*hidden|opacity:\s*0(?:\s|;|$)/);
  }
  assert.match(local, /\.key-band \.muted, \.key-band \.ds-muted\s*\{\s*color:\s*var\(--ds-on-dark-muted\)/);
  const token = name => shared.match(new RegExp(name + ':\\s*(#[a-f0-9]{6})', 'i'))[1];
  const luminance = hex => {
    const rgb = hex.slice(1).match(/../g).map(v => parseInt(v, 16) / 255)
      .map(v => v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4);
    return rgb[0] * 0.2126 + rgb[1] * 0.7152 + rgb[2] * 0.0722;
  };
  const fg = luminance(token('--ds-on-dark-muted'));
  const bg = luminance(token('--ds-dark'));
  assert.ok((Math.max(fg, bg) + 0.05) / (Math.min(fg, bg) + 0.05) >= 4.5);
});
