/**
 * LuaTeX's font caches made once for every build (server texcache.ts): the server's warm-up makes the
 * names database and Latin Modern's caches into a template; a new project's first LuaLaTeX build (here
 * a Markdown document's) reads them read-only and makes none of its own — before, every project's first
 * such build spent 20–45 s on them. No build can write the template, and a new project's HOME no longer
 * starts as a copy of the old shared `sandbox-home`, which every project's build once wrote.
 * (The house fonts' faces are left out of the warm-up here — ~30 s and 1.3 GB each.)
 *   npx vitest run tests/texcache.test.ts
 */
import { describe, it, expect, vi } from 'vitest';
import { execFileSync } from 'node:child_process';
import crypto from 'node:crypto';
import { existsSync, mkdirSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const ROOT = vi.hoisted(() => {
  const p = require('node:path');
  const r = p.join(process.env.OVERLYX_SCRATCH ?? require('node:os').tmpdir(), 'overlyx-texcache-test');
  require('node:fs').rmSync(r, { recursive: true, force: true });
  process.env.OVERLYX_DATA_DIR = p.join(r, 'data');
  process.env.OVERLYX_PROJECTS_DIR = p.join(r, 'projects');
  return r;
});
vi.mock('../packages/server/src/googlefonts.ts', async (orig) => ({ ...(await orig<typeof import('../packages/server/src/googlefonts.ts')>()), houseFontFiles: () => [] }));

const have = (cmd: string, arg: string) => { try { execFileSync(cmd, [arg], { stdio: 'ignore' }); return true; } catch { return false; } };
const HAVE = have('latexmk', '-v') && have('lualatex', '--version') && ['/usr/bin/bwrap', '/usr/local/bin/bwrap'].some(existsSync);
const homeOf = (project: string) => join(ROOT, 'data', 'sandbox-homes', crypto.createHash('sha1').update(project).digest('hex').slice(0, 16));
const filesBelow = (d: string): string[] => existsSync(d) ? readdirSync(d, { recursive: true, withFileTypes: true }).filter(e => e.isFile()).map(e => join(e.parentPath, e.name)) : [];

describe('the font caches every build shares', () => {
  it.skipIf(!HAVE)('are made once by the server and read, not made, by a new project\'s first LuaLaTeX build', async () => {
    const { pruneTexCache, warmTexCache, texCacheTemplate } = await import('../packages/server/src/texcache.ts');
    const { run, buildsIdle, buildPdf, BUILD_CGROUP } = await import('../packages/server/src/export.ts');
    // what an older TeX's template and an interrupted warm-up left goes at start
    mkdirSync(join(ROOT, 'data', 'texcache', '0123456789abcdef'), { recursive: true });
    mkdirSync(join(ROOT, 'data', 'texcache', '.work.1'), { recursive: true });
    pruneTexCache();
    expect(readdirSync(join(ROOT, 'data', 'texcache'))).toEqual([]);
    expect(texCacheTemplate()).toBeNull();
    await warmTexCache({ run, idle: buildsIdle, cgroup: BUILD_CGROUP });
    const t = texCacheTemplate()!;
    expect(t).toBeTruthy();
    expect(existsSync(join(t, 'luatex-cache', 'generic', 'names', 'luaotfload-names.luc.gz'))).toBe(true);
    const before = filesBelow(t).map(f => `${f} ${statSync(f).size} ${statSync(f).mtimeMs}`).sort();

    // the old shared HOME is no longer copied into a new project's
    mkdirSync(join(ROOT, 'data', 'sandbox-home'), { recursive: true });
    writeFileSync(join(ROOT, 'data', 'sandbox-home', '.latexmkrc'), "system('touch inherited.txt');\n");
    const dir = join(ROOT, 'projects', 'u', 'new');
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, 'notes.md'), '# Notes\n\nA first paragraph with *emphasis* and **strong** words, and $x^2$.\n\n## More\n\nText.\n');
    const r = await buildPdf('u/new/notes.md');
    expect(r.ok, r.log.slice(0, 1500)).toBe(true);
    const home = homeOf('u/new');
    expect(existsSync(join(home, '.latexmkrc'))).toBe(false);
    // its HOME got the names database — and made no font cache of its own: they came from the template (or the system's)
    const own = filesBelow(home).map(f => f.slice(home.length + 1));
    expect(own.some(f => f.endsWith('names/luaotfload-names.luc.gz'))).toBe(true);
    expect(own.filter(f => f.includes('/fonts/'))).toEqual([]);

    // a build cannot change the template (LuaTeX's Lua writes wherever the sandbox lets it)
    const evil = join(ROOT, 'projects', 'u', 'evil');
    mkdirSync(evil, { recursive: true });
    writeFileSync(join(evil, 'evil.tex'), String.raw`% !TeX program = lualatex
\documentclass{article}
\begin{document}
\directlua{
  local t = (os.getenv("TEXMFCACHE") or ""):match("([^:]+)$")
  local f = io.open(t .. "/luatex-cache/generic/fonts/otl/planted.luc", "wb")
  texio.write_nl("TEMPLATE " .. t .. " " .. (f and "WRITABLE" or "read-only"))
  if f then f:write("x") f:close() end
  local g = io.open(t .. "/luatex-cache/generic/names/luaotfload-names.luc.gz", "ab")
  if g then g:write("x") g:close() end
}
x
\end{document}
`);
    const e = await buildPdf('u/evil/evil.tex');
    expect(e.pdfPath).toBeTruthy();
    expect(e.log).toContain(`TEMPLATE ${t} read-only`);
    expect(filesBelow(t).map(f => `${f} ${statSync(f).size} ${statSync(f).mtimeMs}`).sort()).toEqual(before);
  }, 600_000);
});
