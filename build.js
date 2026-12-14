// Bundles the renderer (src/main.js and everything it imports — TipTap,
// marked, shared/file-types.json) into a single dist/bundle.js the page can
// load with a plain <script> tag, and styles/ (index.css and the files it
// imports, in order) into dist/styles.css. Run `node build.js --watch` during
// development.
const esbuild = require('esbuild');

const watch = process.argv.includes('--watch');

const builds = [
  {
    entryPoints: ['src/main.js'],
    bundle: true,
    outfile: 'dist/bundle.js',
    format: 'iife',
    platform: 'browser',
    target: 'chrome120',
    logLevel: 'info',
  },
  {
    entryPoints: ['styles/index.css'],
    bundle: true,
    external: ['../assets/*'], // images stay files, loaded from assets/ next to dist/
    outfile: 'dist/styles.css',
    target: 'chrome120',
    logLevel: 'info',
  },
];

// pdf.js draws PDFs in a worker, loaded as its own file next to the bundle.
function copyPdfWorker() {
  const fs = require('node:fs');
  fs.mkdirSync('dist', { recursive: true });
  fs.copyFileSync('node_modules/pdfjs-dist/legacy/build/pdf.worker.min.mjs', 'dist/pdf.worker.min.mjs'); // legacy: see src/cards/pdf.js
}

async function run() {
  copyPdfWorker();
  if (watch) {
    for (const options of builds) await (await esbuild.context(options)).watch();
    console.log('esbuild watching for changes...');
  } else {
    await Promise.all(builds.map((options) => esbuild.build(options)));
  }
}

run().catch((err) => {
  console.error(err);
  process.exit(1);
});
