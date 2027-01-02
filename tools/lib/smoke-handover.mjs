// Use the known join order, independently of whom the server picked. Older rollback
// builds have no snapshot. On those we can only accept the original first guest.
function expectedHost(ids, handover) {
  if (handover === undefined) return ids[0]
  const { guests, respondingMs } = handover
  if (guests.length !== ids.length || !ids.every(id => guests.some(g => g.id === id))) return null
  return ids.find(id => {
    const g = guests.find(g => g.id === id)
    return !g.held && !g.inLobby && !g.paused && Number.isFinite(g.ageMs) && g.ageMs <= respondingMs
  }) ?? null
}

const visibility = hidden => {
  Object.defineProperty(document, 'hidden', { configurable: true, get: () => hidden })
  document.dispatchEvent(new Event('visibilitychange'))
}

export async function checkHandover({ alice, guests, check, settle, distance }) {
  const pages = [alice, ...guests]
  await Promise.all(pages.map(({ page }) => page.evaluate(() => {
    window.__hostChanges = []
    window.miraNet.conn.ws.addEventListener('message', ({ data }) => {
      if (typeof data !== 'string') return
      const m = JSON.parse(data)
      if (m.type === 'game' && m.event === 'host') {
        window.__hostChanges.push({ from: m.from, reason: m.reason, host: m.game.host, handover: m.handover })
      }
    })
  })))

  const hiddenAt = Date.now()
  await alice.page.evaluate(visibility, true)
  // A stalled guest must not hold up the winner's five-second check.
  const winner = await Promise.any(guests.map(async guest => {
    await guest.page.waitForFunction(id => window.miraNet.id === id && window.miraNet.isHost &&
      window.miraNet.game.host === id && window.__hostChanges.length > 0,
    guest.id, { timeout: Math.max(1, 5000 - (Date.now() - hiddenAt)), polling: 50 })
    return guest
  })).catch(error => {
    if (error.errors.some(e => e.name !== 'TimeoutError')) throw error
    return null
  })
  const tookMs = Date.now() - hiddenAt
  const change = await (winner ?? alice).page.evaluate(() => window.__hostChanges[0])
  const expected = change && expectedHost(guests.map(g => g.id), change.handover)
  check('the first eligible guest takes host within 5 s', winner && tookMs <= 5000 &&
    change?.from === alice.id && change.reason === 'away' && change.host === winner.id && winner.id === expected,
  { tookMs, winner: winner?.name, expected, change })

  // Keep the same vehicle throughout. A remote replica or a replacement at a new
  // spawn point cannot establish that this host simulated a moving bot.
  if (winner) {
    const where = () => winner.page.evaluate(() => {
      const bots = window.mira.bots
      if (!window.miraNet.isHost || bots.remote || !bots.vehicles.length) return null
      const bot = window.__handoverBot ??= bots.vehicles[0]
      if (!bots.vehicles.includes(bot)) return null
      const t = bot.body.translation()
      return [t.x, t.y, t.z]
    })
    const { value: p0 } = await settle(where, Boolean, 8000)
    const moved = p => p && distance(p0, p) > 1
    const drove = p0 && await settle(where, moved, 10000)
    check('the new host simulates a moving bot', drove && moved(drove.value),
      { host: winner.name, p0, p1: drove?.value, waitedMs: drove?.waitedMs })
  }

  await alice.page.evaluate(visibility, false)
  if (!winner) return
  const read = () => Promise.all(pages.map(({ page }) => page.evaluate(() => ({
    id: window.miraNet.id, connected: window.miraNet.connected, host: window.miraNet.game.host,
    isHost: window.miraNet.isHost, remote: window.mira.bots.remote, changes: window.__hostChanges.length,
    paused: window.miraNet.heartbeat?.paused,
  }))))
  const stable = views => views[0].paused !== true && views.every((v, i) =>
    v.connected && v.id === pages[i].id && v.changes === 1 && v.host === winner.id &&
    v.isHost === (v.id === winner.id) && v.remote === (v.id !== winner.id))
  const back = await settle(read, stable)
  check('Alice returns as a guest and the same host stays in charge', stable(back.value),
    { winner: winner.name, views: back.value, waitedMs: back.waitedMs })
  await winner.page.evaluate(() => window.mira.params.set('bots.count', 0))
}
