/**
 * Serves a frozen release copy locally through Wrangler's `unstable_startWorker` API with all
 * file watchers disabled (`dev.watch: false`, #265).
 *
 * Why not `wrangler dev --local`: Wrangler's CLI has no `--no-watch` flag and unconditionally
 * attaches a chokidar watcher to `[assets].directory` (`dist/`). On a busy macOS host, late or
 * repeated FSEvents notifications on unchanged `dist/assets/*.js.map` files trigger a workerd
 * runtime reload that drops every live WebSocket with close code 1006 mid-smoke. A frozen copy
 * never changes, so every watcher (config, esbuild, custom build, and assets) stays off here.
 *
 * Usage:
 *   node tools/dry-run-server.mjs --dir <frozen-dir> --port <port> [--ip 127.0.0.1]
 */
import { existsSync, rmSync, rmdirSync } from 'node:fs'
import { createRequire } from 'node:module'
import { join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

/** Parse CLI flags for the frozen dry-run server. */
export function parseDryRunArgs(argv) {
  let dir = process.cwd()
  let host = '127.0.0.1'
  let port = 8795
  let persistDir
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i]
    const next = argv[i + 1]
    if ((arg === '--dir' || arg === '-d') && next !== undefined) {
      dir = next
      i++
    } else if (arg === '--ip' && next !== undefined) {
      host = next
      i++
    } else if (arg === '--port' && next !== undefined) {
      if (!/^\d+$/.test(next)) throw new Error(`Invalid port: ${next}`)
      port = Number(next)
      i++
    } else if (arg === '--persist-dir' && next !== undefined) {
      persistDir = resolve(next)
      i++
    } else {
      throw new Error(`Unknown or incomplete option: ${arg}`)
    }
  }
  if (!Number.isInteger(port) || port < 0 || port > 65535) {
    throw new Error(`Invalid port: ${port}`)
  }
  return { dir: resolve(dir), host, port, ...(persistDir !== undefined ? { persistDir } : {}) }
}

/**
 * Build `unstable_startWorker` options for a frozen local dry run (#265).
 * Setting `dev.watch = false` disables all four Wrangler watchers: config, custom build,
 * esbuild worker bundling, and `[assets].directory` (`dist/`).
 * Setting `dev.persist = false` by default keeps `.wrangler/state` out of the frozen copy.
 */
export function dryRunWorkerOptions({ configPath, host = '127.0.0.1', port = 8795, persistDir }) {
  return {
    config: configPath,
    dev: {
      remote: false,
      server: { hostname: host, port },
      watch: false,
      liveReload: false,
      inspector: false,
      persist: persistDir ?? false,
    },
  }
}

/** Start the frozen local Worker with watchers disabled and wait until HTTP/WS is ready. */
export async function startDryRunWorker({ dir, host = '127.0.0.1', port = 8795, persistDir }) {
  const require = createRequire(import.meta.url)
  const { unstable_startWorker } = require('wrangler')
  const configPath = resolve(dir, 'wrangler.toml')
  const wranglerDir = join(dir, '.wrangler')
  const hadWranglerDir = existsSync(wranglerDir)
  // Wrangler/Miniflare create ephemeral .wrangler/tmp and .wrangler/cache inside the working
  // project even when persist is false, and Miniflare's exit-hook calls process.exit(143/130)
  // synchronously on SIGTERM/SIGINT before async dispose() completes. Registering a synchronous
  // exit hook cleans those ephemeral subdirs cleanly on both dispose() and signal teardown
  // without ever touching persistent state or pre-existing .wrangler directories.
  let cleaned = false
  const cleanupWranglerDir = () => {
    if (cleaned || hadWranglerDir) return
    cleaned = true
    try { rmSync(join(wranglerDir, 'tmp'), { recursive: true, force: true }) } catch {}
    try { rmSync(join(wranglerDir, 'cache'), { recursive: true, force: true }) } catch {}
    try { rmdirSync(wranglerDir) } catch {}
  }
  process.on('exit', cleanupWranglerDir)
  let worker
  try {
    worker = await unstable_startWorker(dryRunWorkerOptions({ configPath, host, port, persistDir }))
    await worker.ready
  } catch (err) {
    process.off('exit', cleanupWranglerDir)
    cleanupWranglerDir()
    throw err
  }
  const origDispose = worker.dispose.bind(worker)
  return Object.assign(worker, {
    async dispose() {
      try {
        await origDispose()
      } finally {
        process.off('exit', cleanupWranglerDir)
        cleanupWranglerDir()
      }
    },
  })
}

const isMain = process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)
if (isMain) {
  let opts
  try {
    opts = parseDryRunArgs(process.argv.slice(2))
  } catch (err) {
    console.error(`dry-run-server: ${err.message}`)
    process.exit(2)
  }

  let worker = null
  let closing = false
  const shutdown = async () => {
    if (closing) return
    closing = true
    if (worker) {
      try { await worker.dispose() } finally { process.exit(0) }
    }
  }
  process.on('SIGTERM', () => { void shutdown() })
  process.on('SIGINT', () => { void shutdown() })

  const started = await startDryRunWorker(opts)
  if (closing) {
    try { await started.dispose() } finally { process.exit(0) }
  }
  worker = started
  const url = await worker.url
  console.log(`Serving frozen Worker (watch disabled) at ${url.href}`)
}
