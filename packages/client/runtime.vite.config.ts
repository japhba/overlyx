/**
 * The runtime of HTML deliverables (src/deliverable/runtime/) as one classic script,
 * dist/_ol/runtime.js, and the MathJax it loads (TeX input, SVG output, the New Computer Modern
 * font's data) in dist/_ol/mathjax/. Built after the app (`npm run build`), into the same dist —
 * the server serves /_ol/ to the sandboxed frames that show deliverables, and to its renderer.
 */
import { defineConfig, type Plugin } from 'vite';
import path from 'node:path';
import fs from 'node:fs';
import { finalizeOfflineRuntime } from './offline-manifest';
import { buildVersion } from '../build-version';

const NM = path.resolve(__dirname, '../../node_modules');
const OUT = path.resolve(__dirname, process.env.OVERLYX_RUNTIME_OUT ?? 'dist/_ol');

function copyDir(from: string, to: string, filter: (f: string) => boolean = () => true): void {
  if (!fs.existsSync(from)) return;
  fs.mkdirSync(to, { recursive: true });
  for (const e of fs.readdirSync(from, { withFileTypes: true })) {
    const a = path.join(from, e.name), b = path.join(to, e.name);
    if (e.isDirectory()) copyDir(a, b, filter);
    else if (filter(a)) fs.copyFileSync(a, b);
  }
}

function mathjax(): Plugin {
  return {
    name: 'overlyx-runtime-mathjax',
    apply: 'build',
    closeBundle() {
      const mj = path.join(NM, '@mathjax/src/bundle');
      const out = path.join(OUT, 'mathjax');
      fs.mkdirSync(out, { recursive: true });
      fs.copyFileSync(path.join(mj, 'tex-svg.js'), path.join(out, 'tex-svg.js'));
      copyDir(path.join(mj, 'input/tex/extensions'), path.join(out, 'input/tex/extensions'), f => f.endsWith('.js'));
      // the font's per-block data, loaded when a formula needs it (fonts/mathjax-newcm-font/svg/dynamic/*.js)
      const font = path.join(NM, '@mathjax/mathjax-newcm-font');
      copyDir(path.join(font, 'svg'), path.join(out, 'fonts/mathjax-newcm-font/svg'), f => f.endsWith('.js'));
      fs.copyFileSync(path.resolve(__dirname, 'src/deliverable/offline-frame.html'), path.join(OUT, 'offline-frame.html'));
      fs.copyFileSync(path.resolve(__dirname, 'src/deliverable/svg-frame.html'), path.join(OUT, 'svg-frame.html'));
      // The extension uses dist/ol without the web service worker's /_ol cache.
      if (path.basename(OUT) === '_ol') finalizeOfflineRuntime(path.dirname(OUT));
    },
  };
}

/**
 * The whole file in a scope of its own: esbuild puts its helpers before the bundle's function, as
 * globals of the page — whose own script may use the same names (`let W` failed: "already declared").
 */
function enclosed(): Plugin {
  return {
    name: 'overlyx-runtime-enclosed',
    apply: 'build',
    generateBundle(_opts, bundle) {
      for (const c of Object.values(bundle)) if (c.type === 'chunk') c.code = `(function(){${c.code}\n})();\n`;
    },
  };
}

export default defineConfig({
  publicDir: false,
  plugins: [mathjax(), enclosed()],
  // the build the runtime is (its `ready` says it: the editor of a tab older than it asks for the app's update check)
  define: { 'import.meta.env.VITE_BUILD_VERSION': JSON.stringify(buildVersion) },
  resolve: { alias: { '@overlyx/core': path.resolve(__dirname, '../core/src') } },
  build: {
    outDir: OUT,
    emptyOutDir: true,
    sourcemap: false,
    minify: true,
    // (class fields as they are, not through helpers)
    target: 'es2022',
    lib: {
      entry: path.resolve(__dirname, 'src/deliverable/runtime/index.ts'),
      formats: ['iife'],
      name: 'OverLyXRuntime',
      fileName: () => 'runtime.js',
    },
  },
});
