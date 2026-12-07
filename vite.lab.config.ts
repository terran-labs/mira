import { execFileSync } from 'node:child_process'
import { defineConfig } from 'vite'

// Build the two Lab documents separately so their renderer, styles and specimen
// registry can never become dependencies of the game's startup chunks.
const pages = ['lab.html', 'vehicle-lab.html']
const commit = execFileSync('git', ['rev-parse', 'HEAD'], { encoding: 'utf8' }).trim()

export default defineConfig({
  publicDir: false,
  build: {
    emptyOutDir: false,
    target: 'es2022',
    sourcemap: true,
    assetsDir: 'assets/lab',
    rolldownOptions: { input: pages },
  },
  plugins: [{
    name: 'frozen-creation-documents',
    generateBundle: {
      order: 'post',
      handler(_options, bundle) {
        // Frozen versions share the asset host. The HTML wrappers must also
        // have immutable addresses, while identical JS and CSS retain their hashes.
        for (const page of pages) {
          const asset = bundle[page]
          if (asset?.type !== 'asset') this.error(`Missing Creation Void document: ${page}`)
          const path = `assets/creation-${commit}/${page}`
          asset.fileName = path
          bundle[path] = asset
          delete bundle[page]
        }
      },
    },
  }],
})
