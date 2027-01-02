import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  ALL_VANITY_SLUGS,
  RESERVED_VANITY_SLUGS,
  VANITY_ALIASES,
  VANITY_GROUPS,
  isVanityAliasPath,
  resolveVanityAlias,
  stripVanityPath,
  vanityAliasUrl,
} from '../../shared/vanityAliases'
import { MEET_LINKS } from '../../src/world/meetLinks'
import { readLinkStart } from '../../src/world/linkStart'
import { readFlashSwitches } from '../../src/core/flashSwitches'
import { inviteAddress, LobbyAddress, visiblePlayURL } from '../../src/ui/LobbyAddress'
import { mountShareableLinks } from '../../src/dev/theLab/shareableLinks'
import { forgeRoute } from '../../src/dev/theLab/forgeRoute'
import { sectionFromQuery } from '../../src/dev/theLab/routes'
import worker, { forgetOwnVersion } from '../../server/worker'

const SAMPLE_INDEX_HTML = `<!doctype html>
<html lang="en"><head>
<title>Mira | Your galaxy awaits</title>
<meta name="description" content="Drive, fly and explore alien worlds together in your browser." />
<meta property="og:title" content="Mira | Your galaxy awaits" />
<meta property="og:description" content="Drive, fly and explore alien worlds together." />
<meta property="og:url" content="https://mira.cc/" />
<meta property="og:image" content="https://mira.cc/brand/share-card.png" />
<meta property="og:image:width" content="1200" />
<meta property="og:image:height" content="630" />
<meta property="og:image:alt" content="The Mira logo" />
<meta name="twitter:title" content="Mira | Your galaxy awaits" />
<meta name="twitter:description" content="Drive, fly and explore alien worlds together." />
<meta name="twitter:image" content="https://mira.cc/brand/share-card.png" />
<meta name="twitter:image:alt" content="The Mira logo" />
<link rel="canonical" href="https://mira.cc/" />
</head><body></body></html>`

function makeWorkerEnv() {
  const assets = {
    async fetch(req: Request) {
      const path = new URL(req.url).pathname
      if (path === '/' || path === '/index.html') {
        return new Response(SAMPLE_INDEX_HTML, {
          status: 200,
          headers: { 'content-type': 'text/html; charset=utf-8' },
        })
      }
      if (path === '/build.json') {
        return new Response(JSON.stringify({ version: 'v26.12.3100' }), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        })
      }
      if (path === '/assets/index-12345678.js') {
        return new Response('console.log(1)', {
          status: 200,
          headers: { 'content-type': 'text/javascript; charset=utf-8' },
        })
      }
      return new Response('not found', { status: 404 })
    },
  }
  const rooms = {
    idFromName: (name: string) => ({ name }),
    get: () => ({
      async fetch(req: Request) {
        const path = new URL(req.url).pathname
        if (path === '/totals') return Response.json({ rooms: 0, players: 0 })
        if (path === '/presence') return Response.json({ version: 1, byRecipe: [] })
        return new Response('not found', { status: 404 })
      },
    }),
  }
  return { ASSETS: assets, ROOMS: rooms } as unknown as Parameters<typeof worker.fetch>[1]
}

afterEach(() => {
  forgetOwnVersion()
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

describe('vanity alias table & resolver (#1685)', () => {
  const requiredRoster: ReadonlyArray<[string, string, string | undefined]> = [
    // Glacial
    ['yeti', 'ice', 'yeti'],
    ['yetis', 'ice', 'yeti'],
    ['iceharp', 'ice', 'yeti-harp'],
    ['polarbear', 'ice', 'polar-bear'],
    ['beluga', 'ice', 'beluga'],
    // Mire
    ['geckos', 'swamp', 'mire-gecko'],
    ['rave', 'swamp', 'mire-gecko'],
    ['cathedral', 'swamp', 'mire-gecko'],
    ['capybara', 'swamp', 'capybara'],
    ['manatee', 'swamp', 'manatee'],
    // Tropic
    ['whalesharks', 'archipelago', 'whale-shark'],
    ['whales', 'archipelago', 'great-whale'],
    ['dolphins', 'archipelago', 'dolphin'],
    ['reef', 'archipelago', 'octopus'],
    ['booby', 'archipelago', 'booby'],
    ['manta', 'archipelago', 'manta'],
    // Alpine
    ['bigfoot', 'alpine', 'bigfoot'],
    ['goats', 'alpine', 'goat'],
    ['eagles', 'alpine', 'golden-eagle'],
    ['trout', 'alpine', 'golden-trout'],
    ['otters', 'alpine', 'otter'],
    // Desert
    ['flamingos', 'desert', 'flamingos'],
    ['lizards', 'desert', 'desert-lizard'],
    ['surf', 'desert', 'lizard-surf'],
    // Fire
    ['volcano', 'volcanic', undefined],
    ['tortoise', 'volcanic', 'tortoise'],
    ['chime', 'volcanic', 'chime'],
    ['glasswing', 'volcanic', 'glasswing'],
    ['lava', 'volcanic', undefined],
    // Moon
    ['moon', 'moon', undefined],
    ['aliens', 'moon', undefined],
    ['ufo', 'moon', undefined],
    // Rift / Mars
    ['rift', 'ares', undefined],
    ['mars', 'ares', undefined],
    ['cyber', 'ares', 'cyber'],
  ]

  it('resolves every curated alias case-insensitively and with optional trailing slash', () => {
    for (const [slug, planet, meet] of requiredRoster) {
      for (const candidate of [`/${slug}`, `/${slug.toUpperCase()}`, `/${slug}/`, `/${slug[0].toUpperCase()}${slug.slice(1)}/`]) {
        const resolved = resolveVanityAlias(candidate)
        expect(resolved, candidate).not.toBeNull()
        expect(resolved!.planet, candidate).toBe(planet)
        expect(resolved!.meet, candidate).toBe(meet)
        expect(resolved!.matchedSlug, candidate).toBe(slug)
        expect(isVanityAliasPath(candidate), candidate).toBe(true)
      }
    }
    for (const entry of VANITY_ALIASES) {
      if (entry.meet) expect(MEET_LINKS as readonly string[]).toContain(entry.meet)
    }
  })

  it('never collides with reserved Worker, API, Forge, legal, static asset, or unknown paths', () => {
    for (const reserved of RESERVED_VANITY_SLUGS) {
      expect(resolveVanityAlias(`/${reserved}`)).toBeNull()
      expect(resolveVanityAlias(`/${reserved.toUpperCase()}/`)).toBeNull()
    }
    for (const nonAlias of [
      '/',
      '/index.html',
      '/forge',
      '/forge/',
      '/forge.html',
      '/assets/index-12345678.js',
      '/api/health',
      '/v/26.12.3100/assets/index.js',
      '/yeti/extra',
      '/yeti.html',
      '/geckos.png',
      '/robots.txt',
      '/sitemap.xml',
      '/privacy',
      '/terms',
      '/conduct',
      '/does-not-exist',
      '/ws',
      '/status',
      '/presence',
      '/public-rooms',
      '/public-worlds',
      '/e',
      '/overflow',
    ]) {
      expect(resolveVanityAlias(nonAlias), nonAlias).toBeNull()
      expect(isVanityAliasPath(nonAlias), nonAlias).toBe(false)
    }
  })

  it('strips vanity suffixes cleanly while preserving frozen /v/<version>/ prefixes', () => {
    expect(stripVanityPath('/yeti')).toBe('/')
    expect(stripVanityPath('/YETI/')).toBe('/')
    expect(stripVanityPath('/geckos')).toBe('/')
    expect(stripVanityPath('/v/26.12.3100/yeti')).toBe('/v/26.12.3100/')
    expect(stripVanityPath('/v/26.12.3100/')).toBe('/v/26.12.3100/')
    expect(stripVanityPath('/game/')).toBe('/game/')
    expect(vanityAliasUrl('Yeti', 'https://beta.mira.cc')).toBe('https://beta.mira.cc/yeti')
  })
})

describe('lobby-card-first readLinkStart & clean LobbyAddress handling (#1685)', () => {
  it('opens lobby card first for creature meets, planet landmarks, and /cyber without skipping lobby', () => {
    const yeti = readLinkStart(new URLSearchParams(), () => {}, false, undefined, resolveVanityAlias('/Yeti'))
    expect(yeti.asks).toBe(true)
    expect(yeti.direct).toBeUndefined()
    expect(yeti.card).toBe('ice')
    expect(yeti.says('ice')).toBe('A Yeti family lives by the hearth here.')
    expect(yeti.says('swamp')).toBeUndefined()
    expect(yeti.cta('ice')).toBeUndefined()

    const geckos = readLinkStart(new URLSearchParams(), () => {}, false, undefined, resolveVanityAlias('/cathedral'))
    expect(geckos.asks).toBe(true)
    expect(geckos.geckoVisit).toBe(true)
    expect(geckos.card).toBe('swamp')
    expect(geckos.says('swamp')).toContain('Tidal Cathedral')

    const volcano = readLinkStart(new URLSearchParams(), () => {}, false, undefined, resolveVanityAlias('/volcano'))
    expect(volcano.asks).toBe(false)
    expect(volcano.direct).toBeUndefined()
    expect(volcano.card).toBe('volcanic')
    expect(volcano.says('volcanic')).toContain('volcano')
    expect(volcano.cta('volcanic')).toBe('Explore Volcano')

    const cyber = readLinkStart(new URLSearchParams(), () => {}, false, undefined, resolveVanityAlias('/cyber'))
    expect(cyber.asks).toBe(true)
    expect(cyber.direct).toBeUndefined()
    expect(cyber.card).toBe('ares')
    expect(cyber.vehicle).toBe('cyber')
    expect(cyber.cta('ares')).toBe('Start in Cybertruck')

    // Explicit ?room= or ?world= overrides vanity card-opening so invites are never hijacked.
    const explicit = readLinkStart(new URLSearchParams('room=party&world=alpine.42'), () => {}, false, undefined, resolveVanityAlias('/yeti'))
    expect(explicit.asks).toBe(false)
    expect(explicit.card).toBeUndefined()

    // flashSwitches.meet mirrors vanity meets so creature shaders warm under cover (#1685).
    expect(readFlashSwitches('', '/Yeti').meet).toBe('yeti')
    expect(readFlashSwitches('', '/cathedral').meet).toBe('mire-gecko')
    expect(readFlashSwitches('', '/volcano').meet).toBeUndefined()
    expect(readFlashSwitches('?room=party', '/yeti').meet).toBeUndefined()
    expect(readFlashSwitches('?meet=polar-bear', '/yeti').meet).toBe('polar-bear')
  })

  it('keeps vanity URL in bar on lobby arrival, normalizes to / in play and on return, and emits clean invites', () => {
    const location = { href: 'https://mira.cc/yeti' }
    const state = { ok: true }
    const history = {
      state,
      replaceState(_data: unknown, _title: string, next?: string | URL | null) {
        location.href = new URL(String(next), location.href).href
      },
    }
    const address = new LobbyAddress(location, history)
    address.arriveInLobby()
    expect(location.href).toBe('https://mira.cc/yeti')

    // Entering play cleans /yeti back to / so reloads resume cleanly without fake-invite lock (#1668).
    address.showPlay('public-ice')
    expect(location.href).toBe('https://mira.cc/')
    expect(address.playURL().pathname).toBe('/')
    expect(address.inviteURL('lobby', 'ice.1')).toBe('https://mira.cc/?planet=ice')
    expect(address.inviteURL('party', 'ice.1')).toBe('https://mira.cc/?room=party&world=ice.1')

    // Returning to lobby stays clean at /.
    address.showLobby()
    expect(location.href).toBe('https://mira.cc/')

    // Direct helper checks even before showPlay has run.
    expect(visiblePlayURL(new URL('https://mira.cc/geckos?v=26.12.3100')).href).toBe('https://mira.cc/?v=26.12.3100')
    expect(inviteAddress(new URL('https://mira.cc/geckos?v=26.12.3100'), 'lobby', 'swamp.1')).toBe('https://mira.cc/?v=26.12.3100&planet=swamp')
    expect(inviteAddress(new URL('https://mira.cc/v/26.12.3100/yeti'), 'party', 'ice.3')).toBe('https://mira.cc/v/26.12.3100/?room=party&world=ice.3')
  })
})

describe('Lunar Raceway invitations (#1808)', () => {
  it.each(['mira.cc','beta.mira.cc'])('opens Lunar Raceway in a Buggy and shares the %s card', async host => {
    const url = new URL('https://'+host+'/lunar-raceway')
    const alias = resolveVanityAlias(url.pathname)
    const start = readLinkStart(url.searchParams, () => {}, false, undefined, alias)
    expect(start.direct).toEqual({ planet:'moon', vehicle:'buggy', config:0 })
    expect(start.asks).toBe(true)
    for (const override of ['room=party','world=ice.1','planet=ice','forge=1','meet=yeti','seed=123']) {
      expect(readLinkStart(new URLSearchParams(override), () => {}, false, undefined, alias).direct).toBeUndefined()
    }
    const reply = await worker.fetch(new Request(url,{headers:{'user-agent':'Discordbot/2.0'}}),makeWorkerEnv())
    expect(reply.status).toBe(200)
    const html = await reply.text()
    expect(html).toContain('property="og:title" content="Lunar Raceway on the Moon | Mira"')
    expect(html).toContain('property="og:description" content="'+alias!.ogDescription+'"')
    expect(html).toContain('property="og:url" content="'+url.href+'"')
  })
})

describe('Cloudflare Worker vanity routing & Open Graph metadata (#1685)', () => {
  it.each(['/yeti', '/Yeti', '/?meet=yeti', '/yeti?v=26.12.3105'])('offers the signature Behemoth on %s', path => {
    const url = new URL(path, 'https://mira.cc')
    const link = readLinkStart(url.searchParams, undefined, false, undefined, resolveVanityAlias(url.pathname))
    expect(link.yetiVisit).toBe(true)
    expect(link.yetiRide).toMatchObject({ kind: 'omega', config: 1, tint: { body: '#4a6378', accent: '#0c0e11' } })
  })

  it('keeps explicit Yeti vehicle requests distinct from frozen release pins', async () => {
    const env = makeWorkerEnv()
    expect(readLinkStart(new URLSearchParams('meet=yeti-harp')).yetiRide).toBeUndefined()
    expect(readLinkStart(new URLSearchParams('meet=yeti&v=jet')).yetiRide).toBeUndefined()
    for (const path of ['/Yeti?v=jet', '/?meet=yeti&v=jet']) {
      const response = await worker.fetch(new Request('https://mira.cc' + path), env)
      expect(response.status).toBe(302)
      const url = new URL(response.headers.get('location')!)
      expect(url.searchParams.get('vehicle')).toBe('jet')
      const link = readLinkStart(url.searchParams, undefined, false, undefined, resolveVanityAlias(url.pathname))
      expect(link.yetiVisit).toBe(true)
      expect(link.yetiRide).toBeUndefined()
    }
    expect((await worker.fetch(new Request('https://mira.cc/yeti?v=26.12.3100'), env)).status).toBe(200)
  })

  it('serves 200 HTML for vanity aliases, injects bespoke OG tags for crawlers, and rewrites beta origins', async () => {
    const env = makeWorkerEnv()
    const human = await worker.fetch(new Request('https://mira.cc/Yeti', { headers: { 'user-agent': 'Mozilla/5.0' } }), env)
    expect(human.status).toBe(200)
    expect(human.headers.get('content-type')).toContain('text/html')
    expect(human.headers.get('vary')).toContain('User-Agent')

    const botProd = await worker.fetch(new Request('https://mira.cc/Rave', { headers: { 'user-agent': 'Discordbot/2.0' } }), env)
    expect(botProd.status).toBe(200)
    const prodHtml = await botProd.text()
    expect(prodHtml).toContain('<title>Gecko Rave at the Tidal Cathedral on Mire | Mira</title>')
    expect(prodHtml).toContain('property="og:title" content="Gecko Rave at the Tidal Cathedral on Mire | Mira"')
    expect(prodHtml).toContain('property="og:url" content="https://mira.cc/geckos"')
    expect(prodHtml).toContain('name="twitter:title" content="Gecko Rave at the Tidal Cathedral on Mire | Mira"')
    expect(prodHtml).toContain('rel="canonical" href="https://mira.cc/geckos"')

    const botBeta = await worker.fetch(new Request('https://beta.mira.cc/yeti', { headers: { 'user-agent': 'Slackbot-LinkExpanding 1.0' } }), env)
    expect(botBeta.status).toBe(200)
    expect(botBeta.headers.get('x-robots-tag')).toBe('noindex')
    const betaHtml = await botBeta.text()
    expect(betaHtml).toContain('property="og:url" content="https://beta.mira.cc/yeti"')
    expect(betaHtml).toContain('property="og:title" content="Meet the Yeti Family on Glacial | Mira"')

    // Non-alias paths stay untouched (status, static assets, legal pages, 404s).
    expect((await worker.fetch(new Request('https://mira.cc/status'), env)).status).toBe(200)
    expect((await worker.fetch(new Request('https://mira.cc/assets/index-12345678.js'), env)).status).toBe(200)
    expect((await worker.fetch(new Request('https://mira.cc/privacy'), env)).status).toBe(200)
    expect((await worker.fetch(new Request('https://mira.cc/does-not-exist'), env)).status).toBe(404)
  })
})

describe('SolarForge Shareable Links directory (#1685)', () => {
  class StubElement extends EventTarget {
    id = ''
    className = ''
    title = ''
    href = ''
    target = ''
    type = ''
    textContent = ''
    innerHTML = ''
    children: StubElement[] = []
    attributes = new Map<string, string>()
    constructor(readonly tag = '') { super() }
    append(...children: StubElement[]) { this.children.push(...children) }
    prepend(child: StubElement) { this.children.unshift(child) }
    setAttribute(key: string, value: string) { this.attributes.set(key, value) }
  }

  it('groups every curated alias by world with clean active-origin Open and Copy actions', async () => {
    expect(sectionFromQuery(new URLSearchParams('section=shareable-links'))).toBe('Shareable Links')
    expect(sectionFromQuery(new URLSearchParams('section=links'))).toBe('Shareable Links')
    expect(sectionFromQuery(forgeRoute(new URLSearchParams('forge=links')))).toBe('Shareable Links')

    const entry = new URL('https://beta.mira.cc/forge?section=shareable+links&token=secret#frag')
    vi.stubGlobal('location', entry)
    vi.stubGlobal('document', { createElement: (tag: string) => new StubElement(tag) })
    const writeText = vi.fn((_text: string) => Promise.resolve())
    vi.stubGlobal('navigator', { clipboard: { writeText } })

    const main = new StubElement('main')
    const lifetime = new AbortController()
    mountShareableLinks(main as unknown as HTMLElement, lifetime.signal)

    const all = (node: StubElement): StubElement[] => [node, ...node.children.flatMap(all)]
    const panel = main.children[0]
    expect(panel.id).toBe('shareable-links')
    const headings = all(panel).filter(node => node.tag === 'h3')
    expect(headings).toHaveLength(VANITY_GROUPS.length)
    const cards = all(panel).filter(node => node.tag === 'article')
    expect(cards).toHaveLength(VANITY_ALIASES.length)

    // Verify Open and Copy use clean origin without private query/fragment, and secondary alias chips copy their URL.
    const copiedUrls = new Set<string>()
    for (const card of cards) {
      const nodes = all(card)
      const open = nodes.find(node => node.tag === 'a')!
      expect(open.target).toBe('_top')
      expect(open.href.startsWith('https://beta.mira.cc/')).toBe(true)
      expect(new URL(open.href).search).toBe('')
      expect(new URL(open.href).hash).toBe('')
      const copy = nodes.find(node => node.className.includes('gem-copy'))!
      copy.dispatchEvent(new Event('click'))
      await new Promise(resolve => setTimeout(resolve, 0))
      expect(writeText).toHaveBeenLastCalledWith(open.href)
      expect(copy.children[0].textContent).toBe('Copied')
      copiedUrls.add(open.href)

      for (const chip of nodes.filter(node => node.className.includes('share-alias-chip'))) {
        chip.dispatchEvent(new Event('click'))
        await new Promise(resolve => setTimeout(resolve, 0))
        const last = writeText.mock.calls.at(-1)?.[0]
        expect(last?.startsWith('https://beta.mira.cc/')).toBe(true)
        copiedUrls.add(last!)
      }
    }
    expect(copiedUrls.size).toBe(ALL_VANITY_SLUGS.length)
    lifetime.abort()
  })
})
