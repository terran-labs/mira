import { canonicalNameSeed, canonicalSeed, publicRecipeOf } from '../shared/publicWorldIdentity'
import { cleanRecipeId, BIOME_NAMES, RECIPE_IDS, type RecipeId } from '../shared/recipes'
import { WELCOME_SHOTS } from '../src/ui/welcome/shots.generated'
import { worldName } from '../src/world/worldName'

export interface PreviewWorld { recipe: RecipeId; name: string }

/** The room may be empty. An invite carries the same world code the client decodes. */
export function linkedWorld(url: URL): PreviewWorld | null {
  const rawWorld = url.searchParams.get('world')?.trim() ?? ''
  if (rawWorld.length > 4096) return null
  const code = /^([a-z]+)\.(\d+)(?:~(.*))?$/.exec(rawWorld)
  const recipe = cleanRecipeId(code?.[1] ?? url.searchParams.get('planet') ?? publicRecipeOf(url.searchParams.get('room')))
  if (!recipe) return null
  if (!code && !url.searchParams.has('seed')) return { recipe, name: worldName(canonicalNameSeed(recipe), canonicalSeed(recipe)) }
  const seed = Math.max(1, Math.min(999999, Math.round(Number(code?.[2] ?? url.searchParams.get('seed')))))
  if (!Number.isFinite(seed)) return null
  const overrides = new URLSearchParams((code?.[3] ?? '').replaceAll(',', '&'))
  const nameSeed = Math.max(-999999, Math.min(999999999, Math.round(Number(overrides.get('world.nameSeed')) || 0)))
  return { recipe, name: worldName(nameSeed, seed) }
}

const scene: Partial<Record<RecipeId, string>> = {
  badlands: 'canyon-convoy-v2',
  archipelago: 'lagoon-splash',
  volcanic: 'lava-splash-anim',
}

const escape = (value: string) => value
  .replace(/[\u0000-\u001f\u007f]+/g, ' ')
  .replaceAll('&', '&amp;')
  .replaceAll('"', '&quot;')
  .replaceAll("'", '&#39;')
  .replaceAll('<', '&lt;')
  .replaceAll('>', '&gt;')

/** Change metadata only. Unpictured biomes keep the brand card rather than borrowing another planet. */
export async function invitePreview(response: Response, url: URL, world: PreviewWorld | null) {
  const origin = url.origin && url.origin !== 'null' ? url.origin : 'https://mira.cc'
  const address = new URL('/', origin)
  for (const key of ['room', 'world', 'planet', 'seed', 'v']) {
    const value = url.searchParams.get(key)
    if (value) address.searchParams.set(key, value.slice(0, 2048))
  }
  const tags = new Map<string, string>([['og:url', address.href]])
  const shotId = world ? scene[world.recipe] : 'jet-formation-clean'
  const shot = WELCOME_SHOTS.find(item => item.id === shotId)
  const source = await response.text()
  const generated = world?.recipe === 'archipelago'
    ? /<meta name="mira:archipelago-image" content="(\/assets\/archipelago-invite-[0-9a-f]{8}\.webp)"/.exec(source)?.[1]
    : undefined
  const image = shot?.files.find(file => file.width === 1280)
  for (const prefix of ['og:', 'twitter:']) {
    if (world) {
      const biome = BIOME_NAMES[RECIPE_IDS.indexOf(world.recipe)]
      tags.set(prefix + 'title', world.name + ' | Mira')
      tags.set(prefix + 'description', 'Explore ' + world.name + ' together. World type: ' + biome + '.')
    } else if (url.searchParams.has('room')) {
      tags.set(prefix + 'title', 'Join a room in Mira')
    }
    if (shot && image) {
      tags.set(prefix + 'image', new URL(generated ?? image.url, origin).href)
      tags.set(prefix + 'image:alt', generated ? 'An orange buggy at the edge of an Archipelago lagoon, with a hovercraft offshore' : shot.alt)
      tags.set('og:image:width', String(image.width))
      tags.set('og:image:height', String(Math.round(image.width * shot.height / shot.width)))
    }
  }
  const html = source.replace(/(<meta (?:property|name)="([^"]+)" content=")([^"]*)(")/g,
    (original, start, key, _prior, end) => tags.has(key) ? start + escape(tags.get(key)!) + end : original)
  const headers = new Headers(response.headers)
  headers.delete('content-length')
  headers.delete('etag')
  headers.set('cache-control', 'private, no-store')
  return new Response(html, { status: response.status, headers })
}
