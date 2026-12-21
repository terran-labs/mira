import { execFileSync } from 'node:child_process'
import { defineConfig } from 'vite'
import { rapierWasmAsset } from './tools/rapier-wasm.mjs'
import { terrainBasisTranscoder } from './tools/terrain-basis.mjs'

// Build the two Lab documents separately so their renderer, styles and specimen
// registry can never become dependencies of the game's startup chunks.
const pages = ['lab.html', 'vehicle-lab.html']
const commit = execFileSync('git', ['rev-parse', 'HEAD'], { encoding: 'utf8' }).trim()

const SHARED_WORKERS = new Set(['terrainWorker', 'coniferPrepWorker', 'coniferAtlasWorker'])

export default defineConfig({
  publicDir: false,
  worker: {
    rolldownOptions: {
      output: {
        // The Lab imports shared terrain, planet-map and conifer builders from the game.
        // Give those byte-identical workers the same immutable URL in both builds (#476).
        entryFileNames: chunk => SHARED_WORKERS.has(chunk.name)
          ? 'assets/[name]-[hash].js'
          : 'assets/lab/[name]-[hash].js',
      },
    },
  },
  build: {
    emptyOutDir: false,
    target: 'es2022',
    sourcemap: true,
    assetsDir: 'assets/lab',
    rolldownOptions: {
      input: pages,
      output: {
        // Physics exhibits reuse the game's content-addressed engine. Opening
        // the showcase neither embeds its binary in JavaScript nor preloads it.
        // Option C (#783) meshopt vehicle GLBs and biome KTX2 terrain packs (#762) share hashed URLs across game and Lab.
        assetFileNames: asset => {
          const isCliffKit = asset.originalFileNames?.some(n => n.replaceAll('\\', '/').includes('/terrain/cliffs/'))
            || asset.names.some(n => /-cliff-/.test(n))
          if (asset.names.some(name => name.endsWith('.wasm'))) return 'assets/[name]-[hash][extname]'
          if (isCliffKit && asset.names.some(n => n.endsWith('.glb') || n.endsWith('.ktx2'))) {
            return 'assets/terrain/cliffs/[name].[hash][extname]'
          }
          if (asset.names.some(name => name.endsWith('.glb'))) return 'assets/vehicles/[name].[hash][extname]'
          if (asset.names.some(name => name.endsWith('.ktx2'))) return 'assets/terrain/[name].[hash][extname]'
          return 'assets/lab/[name]-[hash][extname]'
        },
      },
    },
  },
  plugins: [rapierWasmAsset({ preload: false }), terrainBasisTranscoder({ emit: false }), {
    name: 'frozen-creation-documents',
    generateBundle: {
      order: 'post',
      handler(_options, bundle) {
        // Frozen versions share the asset host. The HTML wrappers must also
        // have immutable addresses, while identical JS and CSS retain their hashes.
        for (const page of pages) {
          const asset = bundle[page]
          if (asset?.type !== 'asset') this.error(`Missing Creation Void document: ${page}`)
          const creationDirectory = `assets/creation-${commit}`
          this.emitFile({ type: 'asset', fileName: `${creationDirectory}/${page}`, source: asset.source })
          if (page === 'lab.html') {
            const html = typeof asset.source === 'string' ? asset.source : Buffer.from(asset.source).toString('utf8')
            const meta = `<meta name="mira-forge-creation" content="/${creationDirectory}">`
            this.emitFile({ type: 'asset', fileName: 'forge.html', source: html.replace('</head>', `${meta}\n</head>`) })
          }
          delete bundle[page]
        }
      },
    },
  }],
})
