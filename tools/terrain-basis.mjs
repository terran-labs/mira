import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'

const BASIS_FILES = ['basis_transcoder.js', 'basis_transcoder.wasm']
const BASIS_BIN_RE = /new URL\(\s*['"]\.\.\/libs\/basis\/basis_transcoder\.wasm['"]\s*,\s*import\.meta\.url\s*\)\.toString\(\)/g
const BASIS_JS_RE = /new URL\(\s*['"]\.\.\/libs\/basis\/basis_transcoder\.js['"]\s*,\s*import\.meta\.url\s*\)\.toString\(\)/g

/**
 * Lazy-loaded Basis Universal transcoder for biome KTX2 PBR terrain packs (#762).
 *
 * Served at `/assets/terrain/basis/` in dev and emitted ONCE to `dist/assets/terrain/basis/`
 * by the main build (`emit: true`). In BOTH game and Lab builds, `transform` rewrites Three.js
 * `KTX2Loader.js`'s default `new URL('../libs/basis/basis_transcoder.{wasm,js}', import.meta.url)`
 * fallbacks to the single canonical `/assets/terrain/basis/` URL so Vite/Rolldown never emits
 * duplicate hashed `assets/basis_transcoder-*.{wasm,js}` copies (~585 KiB raw).
 *
 * @param {{ emit?: boolean }} [options]
 * @returns {import('vite').Plugin}
 */
export function terrainBasisTranscoder(options = {}) {
  const { emit = true } = options
  const basisDir = resolve('node_modules/three/examples/jsm/libs/basis')
  return {
    name: 'mira-terrain-basis-transcoder',
    configureServer(server) {
      server.middlewares.use((req, res, next) => {
        if (!req.url || (req.method !== 'GET' && req.method !== 'HEAD')) return next()
        const pathname = req.url.split('?')[0]
        if (!pathname.startsWith('/assets/terrain/basis/')) return next()
        const file = pathname.slice('/assets/terrain/basis/'.length)
        if (!BASIS_FILES.includes(file)) return next()
        res.setHeader('Content-Type', file.endsWith('.wasm') ? 'application/wasm' : 'application/javascript; charset=utf-8')
        res.setHeader('Cache-Control', 'public, max-age=3600')
        res.end(readFileSync(resolve(basisDir, file)))
      })
    },
    transform(code, id) {
      if (!/node_modules\/three\/examples\/jsm\/loaders\/KTX2Loader\.js$/.test(id.replaceAll('\\', '/'))) return
      const binHits = code.match(BASIS_BIN_RE)?.length ?? 0
      const jsHits = code.match(BASIS_JS_RE)?.length ?? 0
      if (binHits !== 1 || jsHits !== 1) {
        throw new Error(`KTX2Loader.js changed: expected 1 basis wasm URL and 1 basis js URL, found ${binHits}/${jsHits}. Review tools/terrain-basis.mjs before shipping.`)
      }
      const nextCode = code
        .replace(BASIS_BIN_RE, `'/assets/terrain/basis/basis_transcoder.wasm'`)
        .replace(BASIS_JS_RE, `'/assets/terrain/basis/basis_transcoder.js'`)
      return { code: nextCode, map: null }
    },
    generateBundle() {
      if (!emit) return
      for (const file of BASIS_FILES) {
        this.emitFile({
          type: 'asset',
          fileName: `assets/terrain/basis/${file}`,
          source: readFileSync(resolve(basisDir, file)),
        })
      }
    },
  }
}
