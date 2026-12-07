import { buildShowcase, playtestURL } from './buildShowcase'
import { specimenPrint } from './specimenPrint'
import { sectionLink } from './routes'

export function mountShowcase(query: URLSearchParams, portal: boolean) {
  const cards = document.querySelector<HTMLElement>('.build-cards')!
  for (const feature of buildShowcase) {
    const link = document.createElement('a')
    link.className = 'feature-card'
    link.dataset.feature = feature.id
    const art = document.createElement('div')
    art.className = 'specimen-print'
    art.setAttribute('aria-hidden', 'true')
    art.innerHTML = specimenPrint(feature.id)
    const info = document.createElement('div')
    info.className = 'feature-info'
    const category = document.createElement('small')
    category.textContent = feature.category
    const title = document.createElement('h3')
    title.textContent = feature.title
    const summary = document.createElement('p')
    summary.textContent = feature.summary
    const action = document.createElement('span')
    action.className = 'feature-action'
    if (feature.target.kind === 'lab') {
      action.textContent = 'Inspect specimen'
      link.href = sectionLink(feature.target.section, query, feature.target.query)
      link.dataset.specimen = feature.id
    } else {
      action.textContent = 'Playtest in World'
      const url = playtestURL(feature.target, new URL(location.href))
      link.href = url.href
      if (portal) link.onclick = event => {
        event.preventDefault()
        parent.postMessage({ type: 'mira-lab-playtest', href: url.href }, location.origin)
      }
    }
    info.append(category, title, summary, action)
    link.append(art, info)
    cards.append(link)
  }
}
