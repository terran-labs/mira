import { canonicalSeed } from '../../../shared/publicWorldIdentity'
import { publicRoomFor } from '../../core/publicWorlds'
import { copyLabVisitSwitches } from './visitURL'

/** Canonical entry URL that launches straight into the public Mars world ('ares' recipe). */
export function marsEntryURL(from: URL): URL {
  const url = copyLabVisitSwitches(from, new URL('/', from))
  url.searchParams.set('planet', 'ares')
  url.searchParams.set('seed', String(canonicalSeed('ares')))
  url.searchParams.set('room', publicRoomFor('ares'))
  url.searchParams.set('autoplay', '1')
  return url
}

/** Pure procedural vector vista of Mars (shield caldera, Twin Pylons, two swift moonlets, blue sunset glow). */
function marsHorizonSvg(): string {
  return `<svg viewBox="0 0 640 360" preserveAspectRatio="xMidYMid slice" aria-hidden="true">
    <defs>
      <linearGradient id="mars-sky" x1="0" y1="0" x2="0" y2="1">
        <stop offset="0%" stop-color="#2a1d19"/>
        <stop offset="44%" stop-color="#6b3e28"/>
        <stop offset="76%" stop-color="#c47844"/>
        <stop offset="100%" stop-color="#e3a86e"/>
      </linearGradient>
      <radialGradient id="mars-sunset" cx="72%" cy="66%" r="44%">
        <stop offset="0%" stop-color="#dff3ff" stop-opacity=".95"/>
        <stop offset="22%" stop-color="#9ad0f5" stop-opacity=".68"/>
        <stop offset="56%" stop-color="#c88656" stop-opacity=".22"/>
        <stop offset="100%" stop-color="#c88656" stop-opacity="0"/>
      </radialGradient>
      <linearGradient id="mars-shield" x1="0" y1="0" x2="0" y2="1">
        <stop offset="0%" stop-color="#965031"/>
        <stop offset="100%" stop-color="#4e2618"/>
      </linearGradient>
      <linearGradient id="mars-mesa" x1="0" y1="0" x2="0" y2="1">
        <stop offset="0%" stop-color="#763822"/>
        <stop offset="100%" stop-color="#351911"/>
      </linearGradient>
      <linearGradient id="mars-fore" x1="0" y1="0" x2="0" y2="1">
        <stop offset="0%" stop-color="#532517"/>
        <stop offset="100%" stop-color="#200e09"/>
      </linearGradient>
    </defs>
    <rect width="640" height="360" fill="url(#mars-sky)"/>
    <rect width="640" height="360" fill="url(#mars-sunset)"/>
    <!-- Ultra-faint high Martian water-ice wisps -->
    <path d="M36 92 C148 76, 260 98, 392 84 C470 76, 540 82, 616 74" fill="none" stroke="#f7dfc4" stroke-opacity=".16" stroke-width="2.2" stroke-linecap="round"/>
    <path d="M98 118 C210 108, 326 124, 464 110" fill="none" stroke="#dceeff" stroke-opacity=".14" stroke-width="1.4" stroke-linecap="round"/>
    <!-- Two small captured moonlets -->
    <ellipse cx="162" cy="78" rx="7.5" ry="5.5" transform="rotate(-14 162 78)" fill="#e7d0b8" opacity=".88"/>
    <ellipse cx="268" cy="54" rx="4.2" ry="3.2" transform="rotate(18 268 54)" fill="#d6beaa" opacity=".76"/>
    <!-- Low sun disc in cold ice-blue sunset aureole -->
    <circle cx="462" cy="236" r="14" fill="#f5fbff" opacity=".95"/>
    <!-- Broad shield volcano with wide caldera rim -->
    <path d="M-10 278 L112 228 L216 196 L284 196 L312 204 L356 196 L486 242 L650 272 L650 360 L-10 360 Z" fill="url(#mars-shield)"/>
    <!-- Frost hint along the high caldera crest -->
    <path d="M216 196 L284 196 L312 204 L356 196" fill="none" stroke="#f3ebe4" stroke-opacity=".42" stroke-width="2.5" stroke-linejoin="round"/>
    <!-- Midground rift mesa and Twin Pylons silhouette -->
    <path d="M-10 294 L72 256 L176 256 L224 282 L380 288 L472 260 L578 264 L650 296 L650 360 L-10 360 Z" fill="url(#mars-mesa)"/>
    <polygon points="122,256 130,210 137,256" fill="#2c140e"/>
    <polygon points="145,256 151,226 157,256" fill="#2c140e"/>
    <line x1="130" y1="214" x2="130" y2="250" stroke="#8fd0ff" stroke-opacity=".62" stroke-width="1.3"/>
    <line x1="151" y1="229" x2="151" y2="251" stroke="#8fd0ff" stroke-opacity=".55" stroke-width="1.1"/>
    <!-- Foreground dust ridge and weathered crater rim -->
    <path d="M-10 326 Q135 292 276 318 T542 308 L650 324 L650 360 L-10 360 Z" fill="url(#mars-fore)"/>
    <ellipse cx="386" cy="336" rx="74" ry="12" fill="#170906" opacity=".62"/>
    <path d="M312 336 Q386 324 460 336" fill="none" stroke="#a65b39" stroke-opacity=".45" stroke-width="1.8"/>
  </svg>`
}

/**
 * Large featured Mars world card mounted inside the Central Sun portal (#485).
 * Uses shared smoked-glass card chrome, pure procedural vector art, and zero embedded bitmaps.
 */
export function renderMarsFeaturedCard(entryURL: URL, portal: boolean): HTMLElement {
  const card = document.createElement('article')
  card.className = 'mars-featured-card'
  card.dataset.featuredWorld = 'ares'
  card.setAttribute('aria-labelledby', 'featured-mars-title')

  const stage = document.createElement('div')
  stage.className = 'mars-featured-art'
  stage.innerHTML = marsHorizonSvg()

  const body = document.createElement('div')
  body.className = 'mars-featured-body'

  const meta = document.createElement('div')
  meta.className = 'mars-featured-meta'
  const eyebrow = document.createElement('small')
  eyebrow.textContent = 'Featured World · Central Sun'
  const pill = document.createElement('span')
  pill.className = 'mars-featured-badge'
  pill.textContent = '0.38g · Barren'
  meta.append(eyebrow, pill)

  const title = document.createElement('h3')
  title.id = 'featured-mars-title'
  title.textContent = 'Mars'

  const copy = document.createElement('p')
  copy.className = 'mars-featured-copy'
  copy.textContent = 'Barren rust dust, rift canyons, and a shield caldera you could lose a city in. Thin butterscotch air, two swift moonlets overhead, 0.38g jumps, and cold ice-blue sunsets.'

  const specs = document.createElement('ul')
  specs.className = 'mars-featured-specs'
  for (const label of ['0.38g Gravity', 'Thin Dusty Air', 'Two Moonlets', 'Blue Sunsets']) {
    const item = document.createElement('li')
    item.textContent = label
    specs.append(item)
  }

  const actions = document.createElement('div')
  actions.className = 'mars-featured-actions'
  const cta = document.createElement('a')
  cta.className = 'mars-enter-cta'
  cta.dataset.enterMars = 'ares'
  cta.textContent = 'Enter Mars'
  const destination = marsEntryURL(entryURL)
  cta.href = destination.href
  if (portal) {
    cta.addEventListener('click', event => {
      event.preventDefault()
      parent.postMessage({ type: 'mira-lab-playtest', href: destination.href }, location.origin)
    })
  }
  actions.append(cta)

  body.append(meta, title, copy, specs, actions)
  card.append(stage, body)
  return card
}
