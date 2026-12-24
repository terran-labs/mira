/**
 * Build plugin: ship Rapier's WebAssembly as its own hashed file.
 *
 * @dimforge/rapier3d-compat carries its 3 MB WebAssembly as a 4.1 MB base64 string inside its
 * JavaScript, so the browser downloads and parses it as text before anything runs. The package
 * also ships the identical binary next to that script. For production builds this plugin
 * removes the string and has the module ask src/core/physicsWasm.ts for the compiled binary,
 * fetched from the package's own .wasm (emitted by Vite as a hashed asset). It also starts
 * that download from index.html, before the main script has arrived, and the loader takes it
 * over. A preload link was tried first: WebKit did not reuse it and fetched the file twice.
 *
 * Build only. The dev server, vitest and Node harnesses keep the stock package, bytes inline.
 *
 * It fails the build unless it finds exactly one inlined binary in exactly the expected
 * call, so a changed package can never ship both copies or none.
 */
import { fileURLToPath } from 'node:url'

/**
 * The base64 decode feeding wasm-bindgen's init: `X.toByteArray("<base64>").buffer`. The
 * lookbehind lets the identifier start only at a boundary, so megabytes of base64 are scanned
 * once and not once per character.
 */
const INLINED = /(?<![\w$])[A-Za-z_$][\w$]*\.toByteArray\("([A-Za-z0-9+/=]{100000,})"\)\.buffer/g
/** Any other long base64 run would be a second inlined binary. */
const LONG_BASE64 = /[A-Za-z0-9+/=]{100000,}/g

/**
 * Rewrite the Rapier module source. `loader` is the import specifier of physicsWasm.ts.
 * Throws when the source is not shaped exactly as expected.
 */
export function externaliseRapierWasm(code, loader) {
  const found = [...code.matchAll(INLINED)]
  if (found.length !== 1) throw new Error(`Rapier changed: expected 1 inlined WebAssembly binary, found ${found.length}. Review tools/rapier-wasm.mjs before shipping.`)
  const replaced = code.replace(INLINED, '__miraPhysicsWasm(__miraPhysicsWasmUrl)')
  const left = replaced.match(LONG_BASE64)?.length ?? 0
  if (left !== 0) throw new Error(`Rapier changed: ${left} more inlined binary run(s) remain after removing the WebAssembly. Review tools/rapier-wasm.mjs before shipping.`)
  return `import __miraPhysicsWasmUrl from './rapier_wasm3d_bg.wasm?url'\nimport { loadPhysicsWasm as __miraPhysicsWasm } from ${JSON.stringify(loader)}\n${replaced}`
}

/**
 * The inline script that starts the download while the page is still being parsed, or throws
 * when the build did not emit exactly one binary. The loader in src/core/physicsWasm.ts uses
 * this response when the address matches, so the file is requested once in every browser.
 * A failed request is kept as its error, never an unhandled rejection.
 */
export function physicsEarlyFetchTag(fileNames, base = '/') {
  const wasm = fileNames.filter(name => /(^|\/)rapier_wasm3d_bg-[\w-]+\.wasm$/.test(name))
  if (wasm.length !== 1) throw new Error(`Expected exactly 1 Rapier .wasm in the build, found ${wasm.length}: ${wasm.join(', ')}`)
  const url = JSON.stringify(base + wasm[0])
  // The body is counted as it arrives, so the loading view can show the bytes
  // (window.__miraPhysicsBytes, read by index.html's veil script): the engine is the largest file
  // of a first visit. It is split in two (tee): one branch is read at once, only to count, and the
  // other goes to the loader unchanged (same status and headers, so compileStreaming still
  // streams it). Counting on the loader's side instead stood still until the game's script ran
  // and started reading, seconds after the bytes had arrived (Slow 4G, 25 November 2026).
  const count = `function(r){if(!r||!r.body||typeof r.body.tee!=='function')return r;window.__miraPhysicsBytes=0;var t=r.body.tee(),d=t[0].getReader();(function n(){d.read().then(function(x){if(x.done)return;window.__miraPhysicsBytes+=x.value.byteLength;n()},function(){})})();return new Response(t[1],{status:r.status,statusText:r.statusText,headers:r.headers})}`
  // abort: the loader ends a stalled first attempt with it (src/core/physicsWasm.ts), so the
  // request stops, both branches of the body are released and the counter stops counting
  // before a retry starts counting afresh.
  return { tag: 'script', children: `window.__miraPhysicsUrl=${url};(function(c){window.__miraPhysicsWasm={url:${url},abort:function(){if(c)c.abort()},response:fetch(${url},c?{signal:c.signal,referrerPolicy:'no-referrer'}:{referrerPolicy:'no-referrer'}).then(${count}).catch(function(e){return e})}})(typeof AbortController==='function'?new AbortController():null)`, injectTo: 'head-prepend' }
}

export function rapierWasmAsset({ preload = true } = {}) {
  const loader = fileURLToPath(new URL('../src/core/physicsWasm.ts', import.meta.url))
  let base = '/', seen = 0
  return {
    name: 'mira-rapier-wasm-asset',
    apply: 'build',
    configResolved(config) { base = config.base },
    buildStart() { seen = 0 },
    transform(code, id) {
      if (!/node_modules\/@dimforge\/rapier3d-compat\/dist\/rapier\.mjs$/.test(id.replaceAll('\\', '/').split('?')[0])) return
      seen++
      return { code: externaliseRapierWasm(code, loader), map: null }
    },
    transformIndexHtml: {
      order: 'post',
      handler(_html, ctx) {
        if (!ctx.bundle) return
        // Only index.html eagerly fetches the physics binary; Lab documents load it lazily on demand.
        if (ctx.filename && !/(?:^|\/)index\.html$/.test(ctx.filename.replaceAll('\\', '/'))) return
        // The game always bundles physics: not having rewritten it means the inlined copy shipped.
        if (seen !== 1) throw new Error(`Rapier's module was rewritten ${seen} times, expected 1. Is the package import path still dist/rapier.mjs?`)
        if (preload) return [physicsEarlyFetchTag(Object.keys(ctx.bundle), base)]
      },
    },
  }
}
