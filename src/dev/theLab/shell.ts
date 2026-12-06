import { sections, sectionFromQuery, sectionLink } from './routes'

async function mount() {
  const query = new URLSearchParams(location.search)
  let section = sectionFromQuery(query)
  if (!section && query.has('item')) {
    const category = (await import('./catalog')).exhibits.find((e) => e.id === query.get('item'))?.category
    section = category === 'FX' ? 'Effects' : category
  }
  section ??= 'Planets'
  const nav = document.querySelector('nav')!
  for (const name of sections) {
    const link = document.createElement('a')
    link.href = sectionLink(name, query)
    link.textContent = name
    if (section === name) link.setAttribute('aria-current', 'page')
    nav.append(link)
  }
  if (section === 'Planets') {
    const panel = document.querySelector<HTMLElement>('#planet-panel')!
    panel.hidden = false
    await (await import('./planetWorkbench')).mountPlanet(panel, query)
  } else if (section === 'Vehicles') {
    const panel = document.querySelector<HTMLElement>('#showroom')!
    panel.hidden = false
    if (query.has('item') && !query.has('vehicle')) query.set('vehicle', query.get('item')!)
    query.delete('section')
    const frame = document.createElement('iframe')
    frame.title = 'Vehicle designs and showroom controls'
    frame.src = '/vehicle-lab.html?' + query
    window.addEventListener('message', (event) => {
      if (
        event.origin !== location.origin ||
        event.source !== frame.contentWindow ||
        typeof event.data?.vehicleSearch !== 'string'
      )
        return
      const state = new URLSearchParams(event.data.vehicleSearch)
      state.set('section', 'vehicles')
      history.replaceState(null, '', '?' + state)
    })
    panel.append(frame)
  } else {
    document.getElementById('collection')!.hidden = false
    ;(await import('./page')).mountCollection(section === 'Effects' ? 'FX' : section)
  }
}
void mount().catch((error) => {
  document.querySelector('#state')!.textContent = 'The exhibit could not open. ' + String(error)
  console.error(error)
})
