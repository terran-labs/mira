import { publicRecipeOf, publicRoomSlot } from '../shared/publicWorldIdentity'
import { dailyPublicPlanetFor } from '../shared/dailyPublicNames'
import { cleanRecipeId, BIOME_NAMES, RECIPE_IDS, type RecipeId } from '../shared/recipes'
import type { ResolvedVanityAlias } from '../shared/vanityAliases'
import { WELCOME_SHOTS } from '../src/ui/welcome/shots.generated'
import { worldName } from '../src/world/worldName'

export interface PreviewWorld { recipe: RecipeId; name: string }

/** The room may be empty. An invite carries the same world code the client decodes. */
export function linkedWorld(url: URL, now = Date.now()): PreviewWorld | null {
  const rawWorld = url.searchParams.get('world')?.trim() ?? ''
  if (rawWorld.length > 4096) return null
  const code = /^([a-z]+)\.(\d+)(?:~(.*))?$/.exec(rawWorld)
  const recipe = cleanRecipeId(code?.[1] ?? url.searchParams.get('planet') ?? publicRecipeOf(url.searchParams.get('room')))
  if (!recipe) return null
  if (!code && !url.searchParams.has('seed')) {
    const slot = publicRoomSlot(url.searchParams.get('room')) ?? 1
    const daily = dailyPublicPlanetFor(recipe, now, slot)
    return { recipe, name: worldName(daily.nameSeed, daily.seed) }
  }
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
export async function invitePreview(
  response: Response,
  url: URL,
  world: PreviewWorld | null,
  vanity: ResolvedVanityAlias | null = null,
) {
  const origin = url.origin && url.origin !== 'null' ? url.origin : 'https://mira.cc'
  const address = new URL(vanity ? vanity.canonicalPath : '/', origin)
  for (const key of ['room', 'world', 'planet', 'seed', 'v']) {
    const value = url.searchParams.get(key)
    if (value) address.searchParams.set(key, value.slice(0, 2048))
  }
  const tags = new Map<string, string>([['og:url', address.href]])
  const effectiveRecipe = world?.recipe ?? vanity?.planet
  const shotId = effectiveRecipe ? scene[effectiveRecipe] : 'jet-formation-clean'
  const shot = WELCOME_SHOTS.find(item => item.id === shotId)
  const source = await response.text()
  const generated = effectiveRecipe === 'archipelago'
    ? /<meta name="mira:archipelago-image" content="(\/assets\/archipelago-invite-[0-9a-f]{8}\.webp)"/.exec(source)?.[1]
    : undefined
  const image = shot?.files.find(file => file.width === 1280)
  const pageTitle = vanity && !world
    ? (/\bMira\b/.test(vanity.ogTitle) ? vanity.ogTitle : `${vanity.ogTitle} | Mira`)
    : world
      ? `${world.name} | Mira`
      : undefined
  const pageDescription = vanity && !world
    ? vanity.ogDescription
    : world
      ? `Explore ${world.name} together. World type: ${BIOME_NAMES[RECIPE_IDS.indexOf(world.recipe)]}.`
      : undefined
  if (pageDescription) tags.set('description', pageDescription)
  for (const prefix of ['og:', 'twitter:']) {
    if (pageTitle && pageDescription) {
      tags.set(prefix + 'title', pageTitle)
      tags.set(prefix + 'description', pageDescription)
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
  let html = source.replace(/(<meta (?:property|name)="([^"]+)" content=")([^"]*)(")/g,
    (original, start, key, _prior, end) => tags.has(key) ? start + escape(tags.get(key)!) + end : original)
  if (pageTitle) {
    html = html.replace(/<title>[^<]*<\/title>/, `<title>${escape(pageTitle)}</title>`)
  }
  if (vanity) {
    html = html.replace(/(<link rel="canonical" href=")([^"]*)(")/, `$1${escape(address.href)}$3`)
  }
  const headers = new Headers(response.headers)
  headers.delete('content-length')
  headers.delete('etag')
  headers.set('cache-control', 'private, no-store')
  return new Response(html, { status: response.status, headers })
}
