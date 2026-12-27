import type { LobbyPopulationSnapshot } from '../../../shared/lobbyPopulation'
import './lobbyTotals.css'

export function lobbyTotalsText(population: LobbyPopulationSnapshot | null, format = new Intl.NumberFormat()) {
  if (!population) return { online: '', today: '' }
  const players = (count: number) => `${format.format(count)} ${count === 1 ? 'player' : 'players'}`
  return {
    // Absent just after the registry wakes (#759) and hidden at a confirmed zero: no line either way.
    online: population.online !== undefined && population.online > 0 ? `${players(population.online)} online` : '',
    // The day's count is left out while it cannot be read (#759); the live count stands on its own.
    today: population.today === undefined ? '' : `${players(population.today)} today`,
  }
}

export function mountLobbyTotals(host: HTMLElement) {
  const totals = host.ownerDocument.createElement('div')
  totals.className = 'lobby-totals'
  const online = host.ownerDocument.createElement('span')
  const today = host.ownerDocument.createElement('span')
  totals.append(online, today)
  host.append(totals)
  const format = new Intl.NumberFormat()

  const setPopulation = (population: LobbyPopulationSnapshot | null): void => {
    const text = lobbyTotalsText(population, format)
    online.textContent = text.online
    today.textContent = text.today
    host.hidden = !text.online && !text.today
  }
  setPopulation(null)
  return {
    setPopulation,
    dispose: () => {
      totals.remove()
      host.hidden = true
    },
  }
}
