import { readFileSync } from 'node:fs'
import sharp from 'sharp'
import type { Plugin } from 'vite'
import { BRAND_SET, iconSvg } from '../../src/ui/brand/LogoMark'

// Installers can revisit these URLs without a referring document. A change of
// artwork or encoding needs a new set name, as enforced by frozen-versions.
const set = BRAND_SET + '-install1'
const oldManifest = JSON.parse(readFileSync(new URL('../../public/brand/mira3-manifest.webmanifest', import.meta.url), 'utf8'))
const icons = [
  { suffix: 'icon-192', size: 192, purpose: 'any' },
  { suffix: 'icon-512', size: 512, purpose: 'any' },
  { suffix: 'icon-maskable-512', size: 512, purpose: 'maskable' },
  { suffix: 'apple-touch-icon', size: 180 },
] as const
const manifestName = set + '.webmanifest'
const pngName = (suffix: string) => set + '-' + suffix + '.png'
const maskName = set + '-maskable.svg'
const manifest = JSON.stringify({ ...oldManifest, icons: [
  ...icons.flatMap(icon => 'purpose' in icon ? [{
    src: '/brand/' + pngName(icon.suffix), sizes: icon.size + 'x' + icon.size, type: 'image/png', purpose: icon.purpose,
  }] : []),
  // For equally suitable icons the last entry wins. Keep the raster sizes for
  // clients that skip SVG, and distinguish normal from safe-zone artwork.
  { src: '/brand/' + BRAND_SET + '-favicon.svg', sizes: 'any', type: 'image/svg+xml', purpose: 'any' },
  { src: '/brand/' + maskName, sizes: 'any', type: 'image/svg+xml', purpose: 'maskable' },
] }, null, 2) + '\n'

function original(suffix: string) {
  return readFileSync(new URL('./originals/' + BRAND_SET + '-' + suffix + '.png', import.meta.url))
}

// These source pixels are the canonical Chrome render, including its gradient
// and antialiasing. Encoding them during the build keeps browsers off the build path.
function compact(suffix: string) {
  return sharp(original(suffix)).removeAlpha().png({ palette: true, quality: 100, effort: 10, dither: 0, compressionLevel: 9 }).toBuffer()
}

export function installIcons(): Plugin {
  const vectors = new Map([[manifestName, manifest], [maskName, iconSvg(512, 512, true)]])
  return {
    name: 'mira-install-icons',
    configureServer(server) {
      server.middlewares.use('/brand', (req, res, next) => {
        const name = (req.url ?? '').split('?')[0].slice(1)
        const vector = vectors.get(name)
        if (vector) {
          res.setHeader('Content-Type', name === maskName ? 'image/svg+xml' : 'application/manifest+json')
          res.end(vector)
          return
        }
        const raster = icons.find(({ suffix }) => name === pngName(suffix) || name === BRAND_SET + '-' + suffix + '.png')
        if (!raster) return next()
        res.setHeader('Content-Type', 'image/png')
        if (name === pngName(raster.suffix)) compact(raster.suffix).then(bytes => res.end(bytes), next)
        else res.end(original(raster.suffix))
      })
    },
    async generateBundle() {
      for (const [name, source] of vectors) this.emitFile({ type: 'asset', fileName: 'brand/' + name, source })
      for (const { suffix } of icons) {
        this.emitFile({ type: 'asset', fileName: 'brand/' + pngName(suffix), source: await compact(suffix) })
      }
    },
  }
}
