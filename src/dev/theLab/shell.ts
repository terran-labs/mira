import { disposeLabDocument, disposeLabFrame, labLifetime, waitForLabRelease } from './lifetime'
import { CARD_CLOSE, trackFocusModality } from '../../ui/cardClose'
import { mountScrollBoundaryFades } from '../../ui/scrollBoundaryFade'
import { wordmarkSvg } from '../../ui/brand/logo'
import { sections, sectionFromQuery, sectionLink } from './routes'
import { forgeGalaxyURL, forgeVehicleURL, isStandaloneForgeEntry, standaloneForgeURL } from './standaloneRoute'

async function mount() {
  let entry = new URL(location.href)
  const standalone = isStandaloneForgeEntry(entry)
  if (standalone) {
    let legacy: URLSearchParams | undefined
    const slug = entry.searchParams.get('forge')?.trim().toLowerCase()
    if (slug !== undefined) {
      // These links open the same showcase as /forge and need no exhibit selector code.
      legacy = ['', '1', 'showcase', 'in this build'].includes(slug) ? new URLSearchParams()
        : (await import('./forgeRoute')).forgeRoute(entry.searchParams)
    }
    entry = standaloneForgeURL(entry, legacy, import.meta.env.DEV)
    if (entry.href !== location.href) history.replaceState(history.state, '', entry.href)
  }
  const query = entry.searchParams
  const portal = !standalone && query.get('portal') === '1' && parent !== window
  const signal = labLifetime()
  const main = document.querySelector('main')!
  const close = document.querySelector<HTMLButtonElement>('.card-close')!
  document.querySelector('.forge-logo')!.innerHTML = wordmarkSvg('forge-wordmark')
  function navigate(href: string) {
    document.body.inert = true
    const pending = disposeLabDocument(document)
    const go = () => portal ? location.replace(href) : location.assign(href)
    if (pending) void pending.then(go)
    else go()
  }
  const finish = () => {
    if (portal) {
      parent.postMessage({ type: 'mira-lab-close' }, location.origin)
    } else navigate(standalone ? forgeGalaxyURL(entry).href : '/')
  }
  trackFocusModality(signal)
  mountScrollBoundaryFades(document.body, signal)
  close.innerHTML = CARD_CLOSE
  close.addEventListener('click', finish, { signal })
  window.addEventListener('keydown', event => {
    if (event.key === 'Escape' && !event.defaultPrevented) finish()
  }, { signal })

  let section = sectionFromQuery(query)
  if (!section && query.has('item')) {
    const category = (await import('./catalog')).exhibits.find((e) => e.id === query.get('item'))?.category
    section = category === 'FX' ? 'Effects' : category
  }
  if (!section && query.has('archetype')) section = 'Space Bases'
  if (!section && query.has('atmosphere')) section = 'Atmosphere'
  if (!section && (query.has('planet') || query.has('volcano') || query.has('style'))) section = 'Planets'
  if (!section && (query.has('world') || query.has('variation') || query.has('state'))) section = 'Audio'
  section ??= 'In This Build'
  const nav = document.querySelector('nav')!
  let here: HTMLElement | undefined
  for (const name of sections) {
    const link = document.createElement('a')
    link.href = sectionLink(name, query)
    link.textContent = name
    if (section === name) {
      link.setAttribute('aria-current', 'page')
      here = link
    }
    nav.append(link)
  }
  // On a phone the row is longer than the screen. Go straight to where you are, and again once the letters have
  // their own widths.
  const showHere = () => {
    if (here) nav.scrollLeft = here.offsetLeft - nav.offsetLeft - (nav.clientWidth - here.offsetWidth) / 2
  }
  showHere()
  void document.fonts?.ready.then(showHere)
  document.addEventListener('click', event => {
    const link = (event.target as Element).closest<HTMLAnchorElement>('a[data-specimen], .mast nav a')
    if (!link || event.defaultPrevented || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return
    event.preventDefault()
    navigate(link.href)
  }, { signal })
  if (section === 'In This Build') {
    document.getElementById('showcase')!.hidden = false
    const { mountShowcase } = await import('./showcaseView')
    if (signal.aborted) return
    mountShowcase(query, portal, signal)
  } else if (section === 'Hidden Gems') {
    const { mountHiddenGems } = await import('./hiddenGems')
    if (signal.aborted) return
    mountHiddenGems(main, signal)
  } else if (section === 'Shareable Links') {
    const { mountShareableLinks } = await import('./shareableLinks')
    if (signal.aborted) return
    mountShareableLinks(main, signal)
  } else if (section === 'Scenes') {
    const panel = document.createElement('section')
    panel.id = 'scene-panel'
    panel.setAttribute('aria-labelledby', 'scene-title')
    main.prepend(panel)
    const { mountScene } = await import('./sceneView')
    if (signal.aborted) return
    await mountScene(panel, query, signal)
  } else if (section === 'Planets') {
    const panel = document.querySelector<HTMLElement>('#planet-panel')!
    panel.hidden = false
    const { mountPlanet } = await import('./planetWorkbench')
    if (signal.aborted) return
    await mountPlanet(panel, query, signal)
  } else if (section === 'Alpine') {
    const panel = document.createElement('div')
    panel.id = 'alpine-panel'
    main.prepend(panel)
    const { mountAlpine } = await import('./alpine')
    if (signal.aborted) return
    mountAlpine(panel, signal)
  } else if (section === 'Atmosphere') {
    const panel = document.querySelector<HTMLElement>('#atmosphere-panel')!
    panel.hidden = false
    const { mountAtmosphere } = await import('./atmosphereWorkbench')
    if (signal.aborted) return
    await mountAtmosphere(panel, query, signal)
  } else if (section === 'Space Bases') {
    const panel = document.querySelector<HTMLElement>('#space-bases-panel')!
    panel.hidden = false
    const { mountSpaceBases } = await import('./spaceBasesWorkbench')
    if (signal.aborted) return
    await mountSpaceBases(panel, query, signal, portal)
  } else if (section === 'Audio') {
    const panel = document.querySelector<HTMLElement>('#audio-panel')!
    panel.hidden = false
    const { mountAudio } = await import('./audioWorkbench')
    if (signal.aborted) return
    await mountAudio(panel, query, signal, portal)
  } else if (section === 'Vehicles') {
    const panel = document.querySelector<HTMLElement>('#showroom')!
    panel.hidden = false
    const vehicleQuery = new URLSearchParams(query)
    if (!vehicleQuery.has('vehicle')) vehicleQuery.set('vehicle', vehicleQuery.get('item') ?? 'hover-sub-morph')
    vehicleQuery.delete('section')
    vehicleQuery.set('studio', 'creation')
    const frame = document.createElement('iframe')
    frame.title = 'Vehicle designs and showroom controls'
    const creationDirectory = standalone
      ? document.querySelector<HTMLMetaElement>('meta[name="mira-forge-creation"]')?.content
      : undefined
    frame.src = forgeVehicleURL(entry, vehicleQuery, creationDirectory).href
    window.addEventListener('message', (event) => {
      if (event.origin !== location.origin || event.source !== frame.contentWindow) return
      if (event.data?.type === 'mira-lab-close') return finish()
      if (typeof event.data?.vehicleSearch !== 'string') return
      const state = new URLSearchParams(event.data.vehicleSearch)
      state.delete('studio')
      state.set('section', 'vehicles')
      if (portal) state.set('portal', '1')
      history.replaceState(null, '', '?' + state)
    }, { signal })
    signal.addEventListener('abort', () => waitForLabRelease(signal, disposeLabFrame(frame)), { once: true })
    panel.append(frame)
  } else if (section === 'UFO Studies') {
    // The page is built in code so lab.html stays as it is (#630).
    const panel = document.createElement('section')
    panel.id = 'ufo-panel'
    panel.setAttribute('aria-label', 'UFO Studies')
    main.prepend(panel)
    const { mountUfoStudies } = await import('./ufoStudies')
    if (signal.aborted) return
    await mountUfoStudies(panel, query, signal, portal)
  } else if (section === 'Effects' && query.get('item') === 'water-splashes') {
    const panel = document.querySelector<HTMLElement>('#splash-panel')!
    panel.hidden = false
    const { mountWaterSplashes } = await import('./waterSplashesWorkbench')
    if (signal.aborted) return
    await mountWaterSplashes(panel, query, signal)
  } else {
    document.getElementById('collection')!.hidden = false
    const { mountCollection } = await import('./page')
    if (signal.aborted) return
    mountCollection(section === 'Effects' ? 'FX' : section, signal)
  }
  main.dataset.ready = 'true'
  if (portal && !signal.aborted) parent.postMessage({ type: 'mira-lab-ready' }, location.origin)
}
void mount().catch((error) => {
  document.querySelector('#state')!.textContent = 'The exhibit could not open. ' + String(error)
  console.error(error)
})
