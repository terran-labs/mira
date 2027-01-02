import './tools/lib/legacy-env.mjs' // legacy environment names, see docs/NAMES.md
import { createHash } from 'node:crypto'
import { execFileSync, execSync, spawn, type ChildProcess } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { cpus } from 'node:os'
import { resolve } from 'node:path'
import { type Plugin } from 'vite'
import { defineConfig } from 'vitest/config'
import { manualReload } from './tools/manual-reload.mjs'
import { releaseFeed } from './tools/release-feed.mjs'
import { rapierWasmAsset } from './tools/rapier-wasm.mjs'
import { terrainBasisTranscoder } from './tools/terrain-basis.mjs'
import { bootBytes } from './tools/boot-bytes.mjs'
import { devLabel } from './tools/build-label.mjs'
import { installIcons } from './tools/brand/install-icons'
import { archipelagoInviteAsset } from './tools/brand/archipelago-invite.mjs'
import { shareCardAsset } from './tools/brand/share-card.mjs'
import { isVanityAliasPath } from './shared/vanityAliases'

// When launched by the preview broker, PASEO_PREVIEW_ORIGIN is the HTTPS origin the owner
// opens. Hot reload has to connect back through it over WSS.
const origin = process.env.PASEO_PREVIEW_ORIGIN ? new URL(process.env.PASEO_PREVIEW_ORIGIN) : null

function forgeEntry(): Plugin {
  const middleware = (forgeDoc: string) => (req: { url?: string; method?: string }, _res: unknown, next: () => void) => {
    if (req.url && (req.method === 'GET' || req.method === 'HEAD')) {
      const { pathname, search, searchParams } = new URL(req.url, 'http://vite.local')
      const legacy = (pathname === '/' || pathname === '/index.html') && searchParams.has('forge')
      if (legacy || pathname === '/forge' || pathname === '/forge/' || pathname === '/forge.html') {
        req.url = forgeDoc + search
      } else if (isVanityAliasPath(pathname)) {
        req.url = '/index.html' + search
      }
    }
    next()
  }
  return {
    name: 'mira-forge-entry',
    configureServer(server) {
      server.middlewares.use(middleware('/lab.html'))
    },
    configurePreviewServer(server) {
      server.middlewares.use(middleware('/forge.html'))
    },
  }
}

/**
 * Starts the multiplayer room server beside the dev server, so one command gives a working
 * multiplayer game. Skipped when MIRA_NO_ROOM_SERVER is set (tests that run their own).
 */
const roomPort = process.env.MIRA_ROOM_PORT ?? '8787'

function roomServer(): Plugin {
  let child: ChildProcess | null = null
  return {
    name: 'mira-room-server',
    apply: 'serve',
    configureServer(server) {
      // Vitest starts a Vite server too; tests must not spawn (and fight over) a room server.
      if (process.env.MIRA_NO_ROOM_SERVER || process.env.VITEST) return
      child = spawn('npx', ['tsx', 'server/dev.ts'], { stdio: 'inherit', env: { ...process.env, PORT: roomPort } })
      const stop = () => child?.kill()
      server.httpServer?.once('close', stop)
      process.once('exit', stop)
    },
  }
}

/**
 * Tweakpane's stylesheet carries one bitmap: a 126 byte PNG, inlined as a data URL, for the
 * colour picker's hue strip. The owner's rule is that the running game loads no bitmaps, and a
 * hue strip is six colour stops, so the production build swaps it for the gradient it depicts.
 * Fails the build if the library changes shape, so a new inlined image cannot slip through.
 * Dev servers pre-bundle dependencies and keep the PNG; the release gate runs on the build.
 */
function tweakpaneWithoutBitmap(): Plugin {
  const image = /url\(data:image\/png;base64,[A-Za-z0-9+/=]+\)/g
  const hue = 'linear-gradient(to right,#f00,#ff0,#0f0,#0ff,#00f,#f0f,#f00)'
  return {
    name: 'mira-tweakpane-without-bitmap',
    apply: 'build',
    transform(code, id) {
      if (!/node_modules\/tweakpane\/dist\/tweakpane\.js/.test(id.replaceAll('\\', '/'))) return
      const found = code.match(image)?.length ?? 0
      if (found !== 1) throw new Error(`Tweakpane changed: expected 1 inlined image, found ${found}. Review vite.config.ts before shipping.`)
      return { code: code.replace(image, hue), map: null }
    },
  }
}

/** three-mesh-bvh ships a second script per worker for its Blob retry. Vite already
 * bundles each worker as a standalone IIFE. Reuse that output for the retry too.
 * Dev still needs the package fallback because it serves unbundled ES modules. */
function reuseBvhWorkers(): Plugin {
  return {
    name: 'mira-reuse-bvh-workers',
    apply: 'build',
    enforce: 'pre',
    transform(code, id) {
      if (!/\/three-mesh-bvh\/src\/workers\/(Generate|Parallel)MeshBVHWorker\.js$/.test(id.replaceAll('\\', '/'))) return
      const fallback = /new URL\(\s*'\.\/(\w+MeshBVH)\.bundled\.worker\.js',\s*import\.meta\.url\s*\)/
      const name = code.match(fallback)?.[1]
      if (!name) this.error('Review the three-mesh-bvh worker fallback after the dependency change.')
      const url = `import workerUrl from './${name}.worker.js?worker&url'\n`
      return { code: url + code.replace(fallback, 'new URL(workerUrl, import.meta.url)'), map: null }
    },
  }
}

/** Shown in the lobby as the build version: the nearest tag and commit, read at build time. */
function buildLabel(): string {
  if (process.env.MIRA_RELEASE_VERSION) return process.env.MIRA_RELEASE_VERSION
  // Development: "dev · <short commit>" (tools/build-label.mjs), never a long describe string.
  try { return devLabel(execSync("git describe --tags --always --exclude 'archive/*'", { encoding: 'utf8' })) } catch { return 'dev' }
}

function sourceCommit(): string | null {
  try { return execFileSync('git', ['rev-parse', '--verify', 'HEAD'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim() }
  catch { return null }
}

const CREATION_PAGES = ['lab.html', 'vehicle-lab.html'] as const
const LAB_ONLY_MODULE = /\/src\/(?:dev\/(?:theLab|vehicleLab)\/|ui\/galaxy\/(?:creationPortal|solarCorona)\.)/
const INDEX_ENTRY_MODULE = /(?:^|\/)(?:index\.html|src\/main\.ts)$/

function createStartupReachability() {
  const cache = new Map<string, boolean>()
  const visiting = new Set<string>()
  const reset = () => { cache.clear(); visiting.clear() }
  const isStaticallyInIndex = (moduleId: string, getModuleInfo: (id: string) => { importers?: readonly string[] } | null): boolean => {
    const cached = cache.get(moduleId)
    if (cached !== undefined) return cached
    const norm = moduleId.replaceAll('\\', '/')
    if (INDEX_ENTRY_MODULE.test(norm)) {
      cache.set(moduleId, true)
      return true
    }
    if (visiting.has(moduleId)) return false
    visiting.add(moduleId)
    const info = getModuleInfo(moduleId)
    let reachable = false
    if (info?.importers) {
      for (const importer of info.importers) {
        if (isStaticallyInIndex(importer, getModuleInfo)) {
          reachable = true
          break
        }
      }
    }
    visiting.delete(moduleId)
    // Only cache negative results when not blocked by an active cycle frame above us.
    if (reachable || visiting.size === 0) cache.set(moduleId, reachable)
    return reachable
  }
  return { reset, isStaticallyInIndex }
}

const startupReachability = createStartupReachability()

// Vite normally bundles workers in isolation. Emit this module worker in the page build
// so its generator, map and cave code can use the same hashed URLs as the game. Leave
// the native new Worker(new URL(...)) sites alone in dev and in command line tools.
const terrainModules = new Set<string>()
function sharedTerrainWorker(): Plugin {
  const entry = resolve('src/world/terrain/terrainWorker.ts')
  const url = /new URL\(\s*['"][^'"]*\/terrainWorker\.ts['"],\s*import\.meta\.url\s*\)/g
  let ref: string
  return {
    name: 'mira-shared-terrain-worker',
    apply: 'build',
    enforce: 'pre',
    buildStart() {
      terrainModules.clear()
      ref = this.emitFile({ type: 'chunk', id: entry, name: 'terrainWorker' })
    },
    transform(code, id) {
      if (!id.endsWith('.ts') || !code.includes('terrainWorker.ts')) return
      const replaced = code.replace(url, 'import.meta.ROLLUP_FILE_URL_' + ref)
      if (replaced !== code) return { code: replaced, map: null }
    },
    buildEnd(error) {
      if (error) return
      // Only modules shared with startup enter terrain-shared. The two optional jobs
      // stay lazy, and the worker must never import the page's DOM initialization.
      const visit = (id: string) => {
        if (terrainModules.has(id)) return
        terrainModules.add(id)
        const info = this.getModuleInfo(id)
        if (!info) return
        for (const child of info.importedIds) visit(child)
        for (const child of info.dynamicallyImportedIds) visit(child)
      }
      visit(entry)
    },
    generateBundle: {
      order: 'post',
      handler(_options, bundle) {
        const workers = Object.keys(bundle).filter(name => /\/terrainWorker-[^/]+\.js$/.test(name))
        if (workers.length !== 1 || workers[0] !== this.getFileName(ref)) {
          this.error('Expected one shared terrain worker. Check the terrain worker URLs.')
        }
      },
    },
  }
}

// Emit conifer and BVH module workers inside the main build graph so they share
// terrain-shared / three.core / ddgi-bvh instead of bundling isolated duplicate copies.
function sharedModuleWorkers(): Plugin {
  const prepEntry = resolve('src/world/terrain/conifers/coniferPrepWorker.ts')
  const atlasEntry = resolve('src/world/terrain/conifers/coniferAtlasWorker.ts')
  const bvhEntry = resolve('node_modules/three-mesh-bvh/src/workers/generateMeshBVH.worker.js')
  const prepUrl = /new URL\(\s*['"][^'"]*\/coniferPrepWorker\.ts['"],\s*import\.meta\.url\s*\)/g
  const atlasUrl = /new URL\(\s*['"][^'"]*\/coniferAtlasWorker\.ts['"],\s*import\.meta\.url\s*\)/g
  const bvhWorkerUrl = /new URL\(\s*['"]\.\/generateMeshBVH\.worker\.js['"],\s*import\.meta\.url\s*\)/g
  const bvhReuseImport = /import workerUrl from '\.\/generateMeshBVH\.worker\.js\?worker&url'\n?/g
  let prepRef = '', atlasRef = '', bvhRef = ''
  return {
    name: 'mira-shared-module-workers',
    apply: 'build',
    enforce: 'pre',
    buildStart() {
      prepRef = this.emitFile({ type: 'chunk', id: prepEntry, name: 'coniferPrepWorker' })
      atlasRef = this.emitFile({ type: 'chunk', id: atlasEntry, name: 'coniferAtlasWorker' })
      bvhRef = this.emitFile({ type: 'chunk', id: bvhEntry, name: 'generateMeshBVHWorker' })
    },
    transform(code, id) {
      const norm = id.replaceAll('\\', '/')
      let next = code
      if (norm.endsWith('.ts') && next.includes('coniferPrepWorker.ts')) {
        next = next.replace(prepUrl, 'import.meta.ROLLUP_FILE_URL_' + prepRef)
      }
      if (norm.endsWith('.ts') && next.includes('coniferAtlasWorker.ts')) {
        next = next.replace(atlasUrl, 'import.meta.ROLLUP_FILE_URL_' + atlasRef)
      }
      if (norm.endsWith('/three-mesh-bvh/src/workers/GenerateMeshBVHWorker.js')) {
        next = next
          .replace(bvhReuseImport, `const workerUrl = import.meta.ROLLUP_FILE_URL_${bvhRef}\n`)
          .replace(bvhWorkerUrl, 'import.meta.ROLLUP_FILE_URL_' + bvhRef)
      }
      if (next !== code) return { code: next, map: null }
    },
    buildEnd(error) {
      if (error) return
      const visit = (id: string) => {
        if (terrainModules.has(id)) return
        terrainModules.add(id)
        const info = this.getModuleInfo(id)
        if (!info) return
        for (const child of info.importedIds) visit(child)
        for (const child of info.dynamicallyImportedIds) visit(child)
      }
      visit(prepEntry)
      visit(atlasEntry)
    },
    generateBundle: {
      order: 'post',
      handler(_options, bundle) {
        const checks: readonly [string, RegExp, string][] = [
          ['coniferPrepWorker', /\/coniferPrepWorker-[^/]+\.js$/, prepRef],
          ['coniferAtlasWorker', /\/coniferAtlasWorker-[^/]+\.js$/, atlasRef],
          ['generateMeshBVHWorker', /\/generateMeshBVHWorker-[^/]+\.js$/, bvhRef],
        ]
        for (const [label, pattern, ref] of checks) {
          const found = Object.keys(bundle).filter(name => pattern.test(name))
          if (found.length !== 1 || found[0] !== this.getFileName(ref)) {
            this.error(`Expected one shared ${label} chunk. Found: ${found.join(', ') || 'none'}`)
          }
        }
      },
    },
  }
}

function frozenCreationDocuments(): Plugin {
  return {
    name: 'frozen-creation-documents',
    apply: 'build',
    buildStart() {
      startupReachability.reset()
    },
    generateBundle: {
      order: 'post',
      handler(_options, bundle) {
        const commit = sourceCommit()
        if (!commit) this.error('Missing git commit for Creation Void documents')
        // Frozen versions share the asset host. The HTML wrappers must also
        // have immutable addresses, while identical JS and CSS retain their hashes.
        const creationDirectory = `assets/creation-${commit}`
        for (const page of CREATION_PAGES) {
          const asset = bundle[page]
          if (asset?.type !== 'asset') this.error(`Missing Creation Void document: ${page}`)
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
  }
}

// Frozen releases also distribute the optional shader. Keep its notices beside
// the built assets without making the page fetch them on entry.
function glassNotices(): Plugin {
  // The original fixed-address NOTICE stays in public for archived releases.
  const notice = readFileSync(new URL('./src/liquid-glass/NOTICE.md', import.meta.url))
  const digest = createHash('sha256').update(notice).digest('hex')
  const noticePath = `liquid-glass/NOTICE-${digest}.md`
  const credit = `\n/*! Adapted from liquidglass, Copyright 2026 Shayan, Apache-2.0. See ${noticePath} and liquid-glass/licenses/ beside this file. */\n`
  const hasGlass = (ids: readonly string[]) => ids.some(id =>
    id.endsWith('/liquid-glass/regular.ts') || id.split('?')[0].endsWith('/liquid-glass/lobby.frag.glsl'))
  return {
    name: 'glass-distribution-notices',
    augmentChunkHash(chunk) {
      return hasGlass(chunk.moduleIds) ? credit : undefined
    },
    generateBundle(_options, bundle) {
      for (const chunk of Object.values(bundle)) {
        if (chunk.type === 'chunk' && hasGlass(chunk.moduleIds)) chunk.code += credit
      }
      this.emitFile({ type: 'asset', fileName: 'assets/' + noticePath, source: notice })
      for (const path of ['licenses/Apache-2.0.txt', 'licenses/Shayan-NOTICE.txt']) {
        this.emitFile({ type: 'asset', fileName: 'assets/liquid-glass/' + path,
          source: readFileSync(new URL('./src/liquid-glass/' + path, import.meta.url)) })
      }
    },
  }
}

const envWorkers = Number(process.env.VITEST_MAX_WORKERS)
const defaultWorkers = Number.isFinite(envWorkers) && envWorkers > 0
  ? Math.floor(envWorkers)
  : Math.min(6, Math.max(2, Math.floor(cpus().length / 2)))

export default defineConfig({
  // Dependency pre-bundles. node_modules is one symlink every worktree shares, so its default
  // .vite cache is shared too, and another lane's dev server re-optimizing it stalls or 404s a
  // check mid-run (touch-stick and performance-check on 25 Nov). The check runners give each run
  // a private one through MIRA_VITE_CACHE; anything else keeps Vite's default.
  cacheDir: process.env.MIRA_VITE_CACHE || undefined,
  define: {
    __MIRA_BUILD__: JSON.stringify(buildLabel()),
    __MIRA_FREEZE_ID__: JSON.stringify(process.env.MIRA_FREEZE_ID || null),
    __MIRA_COMMIT__: JSON.stringify(sourceCommit()),
  },
  // manualReload: a merge shows a "new build available" notice instead of resetting the page.
  // rapierWasmAsset: the physics engine's WebAssembly ships as its own hashed file, preloaded.
  // bootBytes: the startup set's byte total, written into index.html for the veil's progress bar.
  // Last: it measures the page as written, after every other plugin has changed it.
  plugins: [glassNotices(), forgeEntry(), roomServer(), manualReload(), releaseFeed(), tweakpaneWithoutBitmap(), reuseBvhWorkers(), sharedTerrainWorker(), sharedModuleWorkers(), terrainBasisTranscoder(), rapierWasmAsset(), shareCardAsset(), archipelagoInviteAsset(), installIcons(), frozenCreationDocuments(), bootBytes()],
  server: {
    host: '127.0.0.1',
    port: 5173,
    allowedHosts: origin ? [origin.hostname] : true,
    // Same-origin /ws keeps HTTPS previews working: a secure page cannot open ws://.
    proxy: { '/presence': { target: `http://127.0.0.1:${roomPort}` }, '/public-worlds': { target: `http://127.0.0.1:${roomPort}` }, '/public-rooms': { target: `http://127.0.0.1:${roomPort}` }, '^/e(\\?|$)': { target: `http://127.0.0.1:${roomPort}` }, '/ws': { target: `ws://127.0.0.1:${roomPort}`, ws: true } },
    hmr: origin ? { protocol: 'wss', host: origin.hostname, clientPort: Number(origin.port || 443) } : undefined,
  },
  // Keep worker URLs relative to their package, including the range worker's nested workers.
  optimizeDeps: { exclude: ['three-mesh-bvh'] },
  worker: { format: 'es' },
  build: {
    // Module workers can import the arch and lab jobs, but cannot preload via document.
    modulePreload: {
      resolveDependencies: (_url, deps, { hostId }) =>
        /(?:terrainWorker|coniferPrepWorker|coniferAtlasWorker|generateMeshBVHWorker)-/.test(hostId) ? [] : deps,
    },
    target: 'es2022', sourcemap: true,
    // The loading bar counts files as they finish. Split libraries by size but keep
    // the game's circular imports together within each entry and its shared groups.
    // Unified multi-page build (#476): index.html, lab.html, and vehicle-lab.html share
    // compiled Three.js and game chunks once instead of shipping duplicate copies under assets/lab/.
    // tools/boot-bytes.mjs enforces that zero Lab modules ever enter index.html's startup chunk set.
    rolldownOptions: {
      input: {
        index: 'index.html',
        lab: 'lab.html',
        'vehicle-lab': 'vehicle-lab.html',
      },
      output: {
        entryFileNames: chunk => (chunk.name === 'lab' || chunk.name === 'vehicle-lab')
          ? 'assets/lab/[name]-[hash].js'
          : 'assets/[name]-[hash].js',
        chunkFileNames: chunk => chunk.moduleIds.length > 0
          && chunk.moduleIds.every(id => id.replaceAll('\\', '/').includes('/src/dev/'))
          ? 'assets/lab/[name]-[hash].js'
          : 'assets/[name]-[hash].js',
        // Option C (#783) meshopt vehicle GLBs -> assets/vehicles/; biome KTX2 PBR terrain packs (#762)
        // -> assets/terrain/.
        assetFileNames: asset => {
          if (asset.names.some(name => name.endsWith('.glb'))) return 'assets/vehicles/[name].[hash][extname]'
          if (asset.names.some(name => name.endsWith('.ktx2'))) return 'assets/terrain/[name].[hash][extname]'
          return 'assets/[name]-[hash][extname]'
        },
        codeSplitting: { groups: [
          // Share Three.js core/webgpu/tsl builds across game and SolarForge without pulling Lab-only jsm (Reflector, OrbitControls) into game startup.
          { name: 'three', test: /node_modules[\\/]three[\\/]build[\\/]/, maxSize: 480_000, priority: 30 },
          // Keep only index.html's static three/examples/jsm imports in a shared jsm chunk; Lab-only jsm stays lazy with Lab.
          {
            debugName: 'three-jsm',
            name: (moduleId, ctx) => startupReachability.isStaticallyInIndex(moduleId, id => ctx.getModuleInfo(id)) ? 'three-jsm' : null,
            test: /node_modules[\\/]three[\\/]examples[\\/]jsm[\\/]/,
            includeDependenciesRecursively: false,
            priority: 25,
          },
          { name: 'ddgi-bvh', test: /node_modules[\\/]three-mesh-bvh[\\/]/, includeDependenciesRecursively: false, priority: 26 },
          { name: 'vendor', test: /node_modules[\\/](?!three[\\/])/, maxSize: 480_000, priority: 20 },
          // Coalesce game startup modules that SolarForge also imports into one shared chunk so index.html stays at ~15 startup requests instead of 100+ fragments.
          {
            debugName: 'game-shared',
            name: (moduleId, ctx) => {
              const norm = moduleId.replaceAll('\\', '/')
              if (norm.includes('/node_modules/') || LAB_ONLY_MODULE.test(norm)) return null
              if (!startupReachability.isStaticallyInIndex(moduleId, id => ctx.getModuleInfo(id))) return null
              return terrainModules.has(moduleId) ? 'terrain-shared' : 'game-shared'
            },
            minShareCount: 2,
            includeDependenciesRecursively: false,
            priority: 10,
          },
        ] },
      },
    },
  },
  // tools/*.test.mjs and .github/scripts/*.test.mjs use node:test and run with `npm run test:tools`, not vitest; `npm test` runs both.
  test: {
    // .claude/: agent worktrees nested in the checkout carry their own copies of every test.
    exclude: ['**/node_modules/**', '**/dist/**', 'tools/**', '.claude/**', '.github/**'],
    // Keep default concurrency on the M2's performance cores (6 workers on 12-core M2) rather than
    // oversubscribing E-cores; tools/heavy.sh still caps ordinary builder slots at 2 (#706).
    maxWorkers: defaultWorkers,
    // Keep full per-file isolation (zero cross-file singleton/material-cache flakes) while keeping
    // source-hashed read-only terrain fixtures across runs (#706). Vite's transform cache stays off:
    // it is kept per worktree and never cleared, had grown to 88 GB, and a full run was no faster with it (#1063).
    fsModuleCache: false,
    globalSetup: ['./tests/global-setup-terrain-cache.ts'],
    // A timeout is there to stop a hung test, not to time one: vitest's 5 s default failed
    // world generation tests at a machine load of 45 with nothing wrong (AGENTS.md, testing:
    // a timing limit that fails on load must not block a release). A test that needs a real
    // time limit sets its own.
    testTimeout: 60_000,
    hookTimeout: 60_000,
  },
})
