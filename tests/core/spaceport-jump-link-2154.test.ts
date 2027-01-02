import { afterEach, describe, expect, it, vi } from 'vitest'
import { params, worldSeed } from '../../shared/params'
import { resolveVanityAlias, stripVanityPath } from '../../shared/vanityAliases'
import { wrapDelta, wrapDistance } from '../../shared/wrap'
import worker, { forgetOwnVersion, hasUnsafePath } from '../../server/worker'
import { createWorld, initPhysics, RAPIER } from '../../src/core/physics'
import { joinRoom } from '../../src/core/publicWorlds'
import { parseResume, prepareResume, ResumeSession, type ResumeSnapshot } from '../../src/core/resume'
import { applyStartWorld } from '../../src/core/startWorld'
import { roomWsUrl } from '../../src/net'
import { mayHold } from '../../src/ui/TapToBegin'
import { resolveInitialVehicleConfig, type VehicleChoice, withSavedVehicleConfig } from '../../src/ui/VehicleChoice'
import { resolveVehicleConfig } from '../../src/vehicles/configs'
import { cyberBuildFor } from '../../src/vehicles/cyber/Cyber'
import { CYBER_CONFIG } from '../../src/vehicles/cyber/params'
import { readLinkStart } from '../../src/world/linkStart'
import { directMeet, expandDirectMeetQuery, SPACEPORT_MEET } from '../../src/world/meetLinks'
import { currentPlanet } from '../../src/world/planets'
import { portCollision } from '../../src/world/spaceport/collision'
import { accessArmDeploy, qdArmDeploy } from '../../src/world/spaceport/elevator'
import { STAND } from '../../src/world/spaceport/flight'
import {
  clearPendingSpaceportReveal,
  cueSpaceportJump,
  isClearOfSpaceportCauseway,
  isSafeSpaceportViewingSpot,
  reanchorSpaceportJump,
  SPACEPORT_APRON_RADIUS,
  SPACEPORT_CAMERA_ARM,
  SPACEPORT_CAMERA_TIP,
  SPACEPORT_CAUSEWAY_CLEAR,
  SPACEPORT_HLS_LOCAL,
  SPACEPORT_OTHER_MOUNT_CLEAR,
  SPACEPORT_PAD_CLEAR,
  SPACEPORT_PROPELLANT_FARMS,
  SPACEPORT_VIEW_CAR_GAP,
  SPACEPORT_VIEW_MAX_DIST,
  SPACEPORT_VIEW_MIN_DIST,
  spaceportJumpStart,
  spaceportSiteFromPlan,
} from '../../src/world/spaceport/jumpSpawn'
import {
  clearSpaceportClockOffset,
  effectivePortTime,
  flightAt,
  hopperAt,
  IGNITION_AGE,
  isQuietSyncClock,
  LAUNCH_AGE,
  LAUNCH_CLEAR_AFTER_S,
  launchCueOffset,
  nearestLaunchTower,
  parkedHeight,
  parkedPad,
  PERIOD,
  portTime,
  SPACEPORT_JUMP_COUNTDOWN_S,
  spaceportClockOffset,
  spaceportResyncSchedule,
  timeToNextLaunch,
  type Tower,
} from '../../src/world/spaceport/schedule'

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

function makeWorkerEnv(ownVersion = 'v27.1.105') {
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
        return new Response(JSON.stringify({ version: ownVersion }), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        })
      }
      if (path === '/v/versions.json') {
        return new Response(JSON.stringify({ versions: [ownVersion.replace(/^v/, '')] }), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        })
      }
      return new Response('not found', { status: 404 })
    },
  }
  const rooms = {
    idFromName: (name: string) => ({ name }),
    get: () => ({
      fetch: async () => new Response('not found', { status: 404 }),
    }),
  }
  return { ASSETS: assets, ROOMS: rooms } as unknown as Parameters<typeof worker.fetch>[1]
}

afterEach(() => {
  clearPendingSpaceportReveal()
  clearSpaceportClockOffset()
  forgetOwnVersion()
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

describe('/spaceport server routing & Open Graph metadata (#2154)', () => {
  it('matches /spaceport case-insensitively with optional trailing slash and /v/<ver>/ prefix', () => {
    for (const candidate of [
      '/spaceport',
      '/spaceport/',
      '/SPACEPORT',
      '/Spaceport/',
      '/v/27.1.105/spaceport',
      '/v/27.1.105/Spaceport/',
    ]) {
      const resolved = resolveVanityAlias(candidate)
      expect(resolved, candidate).not.toBeNull()
      expect(resolved!.slug).toBe('spaceport')
      expect(resolved!.canonicalPath).toBe('/spaceport')
      expect(resolved!.planet).toBe('ares')
      expect(resolved!.meet).toBe('spaceport')
      expect(resolved!.direct).toBe(true)
      expect(resolved!.vehicle).toBe('cyber')
      expect(resolved!.vehicleConfig).toBe(CYBER_CONFIG.knobby)
      for (const field of [resolved!.title, resolved!.description, resolved!.guestLine, resolved!.ctaLabel ?? '', resolved!.ogTitle, resolved!.ogDescription]) {
        expect(field, field).not.toMatch(/\b(?:starship|spacex|mars)\b/i)
      }
    }
    expect(stripVanityPath('/spaceport')).toBe('/')
    expect(stripVanityPath('/Spaceport/')).toBe('/')
    expect(stripVanityPath('/v/27.1.105/spaceport')).toBe('/v/27.1.105/')
  })

  it('serves 200 HTML with bespoke OG tags on prod and beta while preserving version pins and path security', async () => {
    const env = makeWorkerEnv('v27.1.105')

    for (const path of ['/spaceport', '/spaceport/', '/SPACEPORT']) {
      const human = await worker.fetch(
        new Request(`https://mira.cc${path}`, { headers: { 'user-agent': 'Mozilla/5.0' } }),
        env,
      )
      expect(human.status, path).toBe(200)
      expect(human.headers.get('content-type')).toContain('text/html')
      expect(human.headers.get('cache-control')).toBe('no-store')
      expect(human.headers.get('vary')).toContain('User-Agent')
      expect(human.headers.get('x-content-type-options')).toBe('nosniff')
      expect(human.headers.get('x-frame-options')).toBe('DENY')
    }

    const head = await worker.fetch(new Request('https://mira.cc/spaceport', { method: 'HEAD' }), env)
    expect(head.status).toBe(200)

    const botProd = await worker.fetch(
      new Request('https://mira.cc/Spaceport/', { headers: { 'user-agent': 'Discordbot/2.0' } }),
      env,
    )
    expect(botProd.status).toBe(200)
    const prodHtml = await botProd.text()
    expect(prodHtml).toContain('<title>Mira Spaceport: Drive a Cyber Behemoth beside a launching rocket on Rift</title>')
    expect(prodHtml).toContain('property="og:title" content="Mira Spaceport: Drive a Cyber Behemoth beside a launching rocket on Rift"')
    expect(prodHtml).toContain('property="og:url" content="https://mira.cc/spaceport"')
    expect(prodHtml).toContain('property="og:description" content="Drop straight into a Cyber Behemoth beside a rocket on its launch pad on Rift."')
    expect(prodHtml).toContain('name="twitter:title" content="Mira Spaceport: Drive a Cyber Behemoth beside a launching rocket on Rift"')
    expect(prodHtml).toContain('rel="canonical" href="https://mira.cc/spaceport"')

    const botBeta = await worker.fetch(
      new Request('https://beta.mira.cc/spaceport', { headers: { 'user-agent': 'Slackbot-LinkExpanding 1.0' } }),
      env,
    )
    expect(botBeta.status).toBe(200)
    expect(botBeta.headers.get('x-robots-tag')).toBe('noindex')
    const betaHtml = await botBeta.text()
    expect(betaHtml).toContain('property="og:url" content="https://beta.mira.cc/spaceport"')
    expect(betaHtml).toContain('property="og:title" content="Mira Spaceport: Drive a Cyber Behemoth beside a launching rocket on Rift"')

    const versioned = await worker.fetch(new Request('https://mira.cc/v/27.1.105/spaceport'), env)
    expect(versioned.status).toBe(200)
    expect(versioned.headers.get('x-syn3h-version')).toBe('27.1.105')

    const conflict = await worker.fetch(new Request('https://mira.cc/v/27.1.105/spaceport?v=27.1.104'), env)
    expect(conflict.status).toBe(404)

    expect(hasUnsafePath('/spaceport/..')).toBe(true)
    expect(hasUnsafePath('/spaceport/%2e%2e')).toBe(true)
    for (const unsafe of ['//spaceport', '/%2fspaceport', '/spaceport/..%2fspaceport', '/spaceport/%00']) {
      expect(hasUnsafePath(unsafe), unsafe).toBe(true)
      const res = await worker.fetch(new Request(`https://mira.cc${unsafe}`), env)
      expect(res.status, unsafe).toBe(400)
    }
  })
})

describe('/spaceport instant Rift + Cyber Behemoth client drop (#2154)', () => {
  it('skips the lobby with zero extra clicks and selects Rift (ares) + Cyber Behemoth (config 1)', () => {
    const query = new URLSearchParams()
    const vanity = resolveVanityAlias('/spaceport')
    const link = readLinkStart(query, () => {}, false, undefined, vanity)

    expect(mayHold('', false, '/spaceport')).toBe(false)
    expect(mayHold('', false, '/SPACEPORT/')).toBe(false)
    expect(mayHold('?meet=spaceport', false)).toBe(false)
    expect(link.asks).toBe(true)
    expect(link.card).toBe('ares')
    expect(link.direct).toEqual({
      planet: 'ares',
      vehicle: 'cyber',
      config: CYBER_CONFIG.knobby,
      meet: 'spaceport',
    })
    expect(SPACEPORT_MEET.config).toBe(1)
    expect(resolveVehicleConfig('cyber', link.direct!.config)).toBe(CYBER_CONFIG.knobby)
    expect(cyberBuildFor(link.direct!.config).config).toBe(CYBER_CONFIG.knobby)

    const drawnSeed = 102488
    expect(applyStartWorld(query, null, () => drawnSeed, undefined, false, '/spaceport').source).toBe('link')
    expect(currentPlanet().id).toBe('ares')
    expect(worldSeed.value).toBe(drawnSeed)

    vi.stubGlobal('location', { protocol: 'https:', host: 'mira.cc' })
    const { room } = joinRoom('lobby', currentPlanet().id)
    const ws = new URL(roomWsUrl(room, null, null, link.asks))
    expect(Object.fromEntries(ws.searchParams)).toMatchObject({ room: 'public-ares', assign: '1', meet: '1' })

    // Reloading resumes saved pose instead of re-teleporting the player (Rule 3).
    expect(readLinkStart(query, () => {}, true, undefined, vanity).orSaved(() => true)).toBe(true)

    // Explicit room, world, seed, or other-planet queries are never hijacked.
    for (const q of ['room=friends', 'world=ice.7', 'seed=42', 'planet=ice', 'forge=1']) {
      expect(directMeet(new URLSearchParams(q), '/spaceport'), q).toBeUndefined()
      expect(readLinkStart(new URLSearchParams(q), () => {}, false, undefined, vanity).direct, q).toBeUndefined()
    }
  })
})

describe('/spaceport launch timing & safe viewing-apron spawn (#2154)', () => {
  it('cues an imminent 10 to 15 s T-minus launch countdown when solo without mutating room clock', () => {
    const seed = 102488
    const roomNow = 1_800_000_123
    const rawClock = portTime(roomNow, seed)

    const solo = cueSpaceportJump(seed, roomNow, true)
    expect(solo.secondsToLaunch).toBeGreaterThanOrEqual(10)
    expect(solo.secondsToLaunch).toBeLessThanOrEqual(15)
    expect(solo.secondsToLaunch).toBeCloseTo(SPACEPORT_JUMP_COUNTDOWN_S, 4)

    // Pure room-clock portTime is untouched; effectivePortTime carries the local countdown cue.
    expect(portTime(roomNow, seed)).toBe(rawClock)
    const cuedClock = effectivePortTime(roomNow, seed)
    const atArrival = flightAt(cuedClock, solo.tower)
    expect(atArrival.present).toBe(true)
    expect(atArrival.rest).toBe('standing')
    expect(atArrival.y).toBe(STAND)
    expect(atArrival.age).toBeCloseTo(LAUNCH_AGE - SPACEPORT_JUMP_COUNTDOWN_S, 4)

    // Advancing through ignition (age 294..300) into liftoff (age >= 300) shows thrust and climb right away.
    const atIgnition = flightAt(effectivePortTime(roomNow + (IGNITION_AGE - atArrival.age) + 3, seed), solo.tower)
    expect(atIgnition.thrust).toBeGreaterThan(0.1)

    const atLiftoff = flightAt(effectivePortTime(roomNow + SPACEPORT_JUMP_COUNTDOWN_S + 4, seed), solo.tower)
    expect(atLiftoff.age).toBeGreaterThan(LAUNCH_AGE)
    expect(atLiftoff.y).toBeGreaterThan(STAND + 10)
    expect(atLiftoff.thrust).toBeGreaterThan(0.8)

    // Re-anchoring at cover lift keeps the exact same tower at T-13 s even after a 22 s shader warm-up.
    const plan = { port: { x: 0, y: 12, z: 0 }, solar: { x: 0, z: -200 }, townPad: { x: 30, y: 12, z: 420 } }
    const flatGround = { size: 2048, seed, heightAt: () => 12, liquidHeightAt: () => -50, clear: () => true }
    const lateCoverStart = spaceportJumpStart(plan, flatGround, { now: roomNow + 22 })
    expect(lateCoverStart?.tower).toBe(solo.tower)
    const afterCover = reanchorSpaceportJump(seed, roomNow + 22)
    expect(afterCover).toBeDefined()
    expect(afterCover!.tower).toBe(solo.tower)
    expect(afterCover!.secondsToLaunch).toBeCloseTo(SPACEPORT_JUMP_COUNTDOWN_S, 4)
    expect(reanchorSpaceportJump(seed, roomNow + 30)).toBeUndefined()

    // Joining an occupied multiplayer room clears any local cue and picks whichever pad is nearest liftoff.
    const guest = cueSpaceportJump(seed, roomNow, false)
    expect(guest.offset).toBe(0)
    expect(spaceportClockOffset()).toBe(0)
    expect(reanchorSpaceportJump(seed, roomNow + 5)).toBeUndefined()
    expect(effectivePortTime(roomNow, seed)).toBe(rawClock)
    expect(guest.tower).toBe(nearestLaunchTower(rawClock).tower)

    // Across the entire 1200 s watch cycle, launchCueOffset always lands exactly on T-13 s.
    for (let t = 0; t < PERIOD; t += 37) {
      const nearest = nearestLaunchTower(t)
      const wait0 = timeToNextLaunch(t, 0)
      const wait1 = timeToNextLaunch(t, 1)
      expect(nearest.secondsToLaunch).toBe(Math.min(wait0, wait1))
      const delta = launchCueOffset(t, nearest.tower, SPACEPORT_JUMP_COUNTDOWN_S)
      expect(timeToNextLaunch((t + delta) % PERIOD, nearest.tower)).toBeCloseTo(SPACEPORT_JUMP_COUNTDOWN_S, 6)
    }
  })

  it('spawns grounded at 55 to 75 m facing the active launch mount with zero Rapier collision on #1409 and #2086 aprons', async () => {
    await initPhysics()
    const size = 2048
    const cases = [
      // Standard #1409 flat graded apron, arbitrary yaw and world position.
      {
        name: '#1409 graded apron',
        plan: { port: { x: -656, y: 14, z: 564 }, solar: { x: -656 + 120, z: 564 + 340 }, townPad: { x: -588, y: 10, z: -736 } },
        heightAt: () => 14,
      },
      // Seam-wrapping port with sloped bedrock underneath (#2086 Lane 5 grounded 70 m concrete blast apron).
      {
        name: '#2086 sloped bedrock under grounded 70 m apron',
        plan: { port: { x: 1018, y: 22, z: -1012 }, solar: { x: -990, z: -860 }, townPad: { x: 400, y: 18, z: -900 } },
        heightAt: (x: number, z: number) => 20 + Math.sin(x * 0.015) * 1.6 + Math.cos(z * 0.015) * 1.2,
      },
    ]

    for (const testCase of cases) {
      const seed = 102488
      const now = 1_800_000_000
      cueSpaceportJump(seed, now, true)
      const ground = {
        size,
        seed,
        heightAt: testCase.heightAt,
        liquidHeightAt: () => -50,
        clear: () => true,
      }
      const { site, groundedY } = spaceportSiteFromPlan(testCase.plan, ground)
      const world = createWorld(0)
      const collision = portCollision(world, site, false)
      try {
        collision.update(effectivePortTime(now, seed))
        world.step()

        const placed: Array<{ x: number; z: number }> = []
        for (let slot = 0; slot < 8; slot++) {
          const start = spaceportJumpStart(testCase.plan, ground, { now, others: placed, slot })
          expect(start, `${testCase.name} slot ${slot}`).toBeDefined()
          const s = start!

          // Safe viewing distance band (55..75 m) from active launch mount.
          expect(s.distanceToMount).toBeGreaterThanOrEqual(SPACEPORT_VIEW_MIN_DIST)
          expect(s.distanceToMount).toBeLessThanOrEqual(SPACEPORT_VIEW_MAX_DIST)
          expect(s.secondsToLaunch).toBeGreaterThanOrEqual(10)
          expect(s.secondsToLaunch).toBeLessThanOrEqual(15)

          // Grounded cleanly on or above terrain and grounded concrete apron datum.
          const rawGround = ground.heightAt(s.position.x, s.position.z)
          expect(s.position.y).toBeGreaterThanOrEqual(rawGround - 1e-4)
          expect(s.deckY).toBeCloseTo(Math.max(rawGround, groundedY), 4)

          // Angled directly facing the active launch mount (forward = [-sin(h), -cos(h)]).
          const toMountX = wrapDelta(s.position.x, s.mount.x, size)
          const toMountZ = wrapDelta(s.position.z, s.mount.z, size)
          const len = Math.hypot(toMountX, toMountZ)
          const dot = (-Math.sin(s.heading) * toMountX + -Math.cos(s.heading) * toMountZ) / len
          expect(dot).toBeGreaterThan(0.9999)

          // Upward camera framing holding both Cyber Behemoth and towering Starship.
          expect(s.look).toBeCloseTo(s.heading, 6)
          expect(s.tip).toBe(SPACEPORT_CAMERA_TIP)
          expect(s.arm).toBe(SPACEPORT_CAMERA_ARM)

          // Clear of every other parked player on the viewing apron.
          for (const prev of placed) {
            expect(wrapDistance(s.position.x, s.position.z, prev.x, prev.z, size)).toBeGreaterThanOrEqual(SPACEPORT_VIEW_CAR_GAP)
          }

          // Zero overlap with portCollision.occupied or any fixed Rapier mount/leg/tower/pad collider.
          expect(collision.occupied({ id: slot, x: s.position.x, y: s.position.y + 1, z: s.position.z, radius: 3 })).toBe(false)
          const hit = world.intersectionWithShape(
            { x: s.position.x, y: s.position.y + 1.4, z: s.position.z },
            { x: 0, y: Math.sin(s.heading / 2), z: 0, w: Math.cos(s.heading / 2) },
            new RAPIER.Cuboid(1.5, 1.1, 3.1),
            RAPIER.QueryFilterFlags.ONLY_FIXED,
          )
          expect(hit).toBeNull()

          // Verify local safety clearances against both mounts, shuttle pads, HLS cargo berth, and cryo farms.
          const c = Math.cos(site.yaw), sn = Math.sin(site.yaw)
          const wx = wrapDelta(site.origin.x, s.position.x, size)
          const wz = wrapDelta(site.origin.z, s.position.z, size)
          const lx = c * wx - sn * wz
          const lz = sn * wx + c * wz
          expect(Math.hypot(lx, lz)).toBeLessThanOrEqual(SPACEPORT_APRON_RADIUS)
          expect(isSafeSpaceportViewingSpot(lx, lz, site, s.tower)).toBe(true)
          const inactive = site.mounts[s.tower === 0 ? 1 : 0]
          expect(Math.hypot(lx - inactive.x, lz - inactive.z)).toBeGreaterThanOrEqual(SPACEPORT_OTHER_MOUNT_CLEAR)
          for (const pad of site.pads) {
            expect(Math.hypot(lx - pad.x, lz - pad.z)).toBeGreaterThanOrEqual(SPACEPORT_PAD_CLEAR)
          }
          expect(Math.hypot(lx - SPACEPORT_HLS_LOCAL.x, lz - SPACEPORT_HLS_LOCAL.z)).toBeGreaterThanOrEqual(SPACEPORT_HLS_LOCAL.clearRadius)
          for (const farm of SPACEPORT_PROPELLANT_FARMS) {
            expect(Math.hypot(lx - farm.x, lz - farm.z)).toBeGreaterThanOrEqual(farm.clearRadius)
          }

          placed.push({ x: s.position.x, z: s.position.z })
        }
      } finally {
        collision.dispose()
        world.free()
      }
      clearSpaceportClockOffset()
    }
  })

  it('keeps viewing-apron spawn clear of #2086 Lane 5 Spaceport Causeway touchdown even when town lies directly +Z', () => {
    const size = 2048
    const seed = 102488
    const now = 1_800_000_000
    cueSpaceportJump(seed, now, true)
    // Put Citadel directly along the port's +Z axis so the causeway touches down at local (0, 68.5).
    const plan = {
      port: { x: 0, y: 12, z: 0 },
      solar: { x: 0, z: -200 }, // yaw = atan2(0 - 0, 0 - (-200)) = 0 -> local +Z is world +Z
      town: { x: 0, z: 500 },
      townPad: { x: 30, y: 12, z: 420 },
    }
    const ground = { size, seed, heightAt: () => 12, liquidHeightAt: () => -50, clear: () => true }
    const { site } = spaceportSiteFromPlan(plan, ground)
    const start = spaceportJumpStart(plan, ground, { now })
    expect(start).toBeDefined()
    const s = start!
    expect(s.distanceToMount).toBeGreaterThanOrEqual(SPACEPORT_VIEW_MIN_DIST)
    expect(s.distanceToMount).toBeLessThanOrEqual(SPACEPORT_VIEW_MAX_DIST)
    expect(isClearOfSpaceportCauseway(s.position.x, s.position.z, site, plan.town)).toBe(true)
    expect(Math.hypot(s.position.x, s.position.z - 68.5)).toBeGreaterThanOrEqual(SPACEPORT_CAUSEWAY_CLEAR)
  })
})

describe('/spaceport shared room clock resync after initial launch (#2163)', () => {
  it('completes the opener launch cleanly, hands off with zero visible pop, and stays synced to dayNow() forever', () => {
    const plan = { port: { x: 0, y: 12, z: 0 }, solar: { x: 0, z: -200 }, townPad: { x: 30, y: 12, z: 420 } }
    const seeds = [1, 7, 102488, 494299] as const

    for (const seed of seeds) {
      const ground = { size: 2048, seed, heightAt: () => 12, liquidHeightAt: () => -50, clear: () => true }
      const { site } = spaceportSiteFromPlan(plan, ground)

      for (let step = 0; step < PERIOD; step += 97) {
        clearPendingSpaceportReveal()
        clearSpaceportClockOffset()

        const baseNow = 1_800_000_000 + step
        const solo = cueSpaceportJump(seed, baseNow, true)
        const revealNow = baseNow + 14
        const reanchored = reanchorSpaceportJump(seed, revealNow)
        expect(reanchored?.tower).toBe(solo.tower)
        expect(reanchored?.secondsToLaunch).toBeCloseTo(SPACEPORT_JUMP_COUNTDOWN_S, 4)

        const offset = spaceportClockOffset()
        if (offset === 0) {
          expect(spaceportResyncSchedule()).toBeNull()
          expect(effectivePortTime(revealNow + 50, seed)).toBe(portTime(revealNow + 50, seed))
          continue
        }

        const schedule = spaceportResyncSchedule()
        expect(schedule).not.toBeNull()
        const { holdAt, holdClock, syncAt } = schedule!
        expect(holdAt).toBeGreaterThanOrEqual(revealNow + SPACEPORT_JUMP_COUNTDOWN_S + LAUNCH_CLEAR_AFTER_S)
        expect(syncAt).toBeGreaterThanOrEqual(holdAt)
        expect(syncAt - holdAt).toBeLessThanOrEqual(210)
        expect(isQuietSyncClock(holdClock)).toBe(true)

        // Initial launch plays smoothly at 1x through ignition, liftoff, and departure.
        const atIgnition = flightAt(effectivePortTime(revealNow + (SPACEPORT_JUMP_COUNTDOWN_S - 3), seed), solo.tower)
        expect(atIgnition.thrust).toBeGreaterThan(0.1)
        const atLiftoff = flightAt(effectivePortTime(revealNow + SPACEPORT_JUMP_COUNTDOWN_S + 4, seed), solo.tower)
        expect(atLiftoff.age).toBeGreaterThan(LAUNCH_AGE)
        expect(atLiftoff.y).toBeGreaterThan(STAND + 10)
        expect(spaceportClockOffset()).toBe(offset)

        // Right before handoff (during quiet hold) and at the exact handoff instant, every tower,
        // arm, CAA, QD, collider, and shuttle hopper pose is identical (zero visible pop).
        const beforeHandoff = effectivePortTime(syncAt - 0.016, seed)
        const atHandoff = effectivePortTime(syncAt, seed)
        expect(isQuietSyncClock(beforeHandoff)).toBe(true)
        expect(isQuietSyncClock(atHandoff)).toBe(true)

        for (const t of [0, 1] as readonly Tower[]) {
          const fBefore = flightAt(beforeHandoff, t, site)
          const fAfter = flightAt(atHandoff, t, site)
          expect(fBefore.present).toBe(true)
          expect(fAfter.present).toBe(true)
          expect(fBefore.rest).toBe('standing')
          expect(fAfter.rest).toBe('standing')
          expect(fBefore.y).toBe(STAND)
          expect(fAfter.y).toBe(STAND)
          expect(fBefore.phase).toBe(fAfter.phase)
          expect(fBefore.thrust).toBe(0)
          expect(fAfter.thrust).toBe(0)
          expect(accessArmDeploy(beforeHandoff, t)).toBe(1)
          expect(accessArmDeploy(atHandoff, t)).toBe(1)
          expect(qdArmDeploy(beforeHandoff, t)).toBe(1)
          expect(qdArmDeploy(atHandoff, t)).toBe(1)
          expect(parkedHeight(beforeHandoff, t)).toBe(STAND)
          expect(parkedHeight(atHandoff, t)).toBe(STAND)
        }
        expect(parkedPad(beforeHandoff, site)).toBe(site.town)
        expect(parkedPad(atHandoff, site)).toBe(site.town)
        expect(hopperAt(beforeHandoff, site)).toEqual(hopperAt(atHandoff, site))

        // After handoff, local offset stays 0 and every subsequent cycle matches friends on dayNow().
        expect(spaceportClockOffset()).toBe(0)
        expect(spaceportResyncSchedule()).toBeNull()
        for (const later of [syncAt + 1, syncAt + 45, syncAt + 300, syncAt + PERIOD]) {
          expect(effectivePortTime(later, seed)).toBe(portTime(later, seed))
        }
      }
    }
  })

  it('also resyncs cleanly when time jumps past the sync window (e.g., backgrounded tab)', () => {
    const seed = 102488
    const now = 1_800_000_250
    cueSpaceportJump(seed, now, true)
    const schedule = spaceportResyncSchedule()
    expect(schedule).not.toBeNull()

    // Jump straight past syncAt without stepping through intermediate frames.
    const farFuture = schedule!.syncAt + 180
    expect(effectivePortTime(farFuture, seed)).toBe(portTime(farFuture, seed))
    expect(spaceportClockOffset()).toBe(0)
    expect(spaceportResyncSchedule()).toBeNull()
  })
})

describe('/spaceport Cyber Behemoth config persistence across reload', () => {
  const baseChoice = (): VehicleChoice => ({
    vehicleKind: 'buggy-syn3h',
    bodyColor: '#1768b4',
    accentColor: '#49e6ff',
    vehicleConfigs: { omega: 1 },
  })

  it('persists Cyber Behemoth (config 1) across reload after /spaceport normalizes to /', () => {
    vi.stubGlobal('window', new EventTarget())
    vi.stubGlobal('document', new EventTarget())
    const seed = 451470
    params.set('world.seed', seed)

    // 1. Fresh arrival via /spaceport expands query in memory (setting autoplay=1 & vehicle=cyber)
    // while capturing explicitVehicleQuery BEFORE expansion so Cyber Behemoth (config 1) is applied
    // and persisted without clobbering vehicleKind or other vehicle configs.
    const startChoice = baseChoice()
    const freshQuery = new URLSearchParams()
    const freshVanity = resolveVanityAlias('/spaceport')
    const freshLink = readLinkStart(freshQuery, undefined, false, undefined, freshVanity)
    const freshDirect = freshLink.direct
    const explicitVehicleQuery = expandDirectMeetQuery(freshQuery, freshDirect)
    expect(explicitVehicleQuery).toBe(false)
    expect(freshQuery.get('autoplay')).toBe('1')
    expect(freshQuery.get('vehicle')).toBe('cyber')
    const fresh = resolveInitialVehicleConfig({
      requested: freshQuery.get('vehicle') as 'cyber',
      direct: freshDirect,
      saved: null,
      choice: startChoice,
      explicitVehicleQuery,
    })
    expect(fresh).toEqual({ config: CYBER_CONFIG.knobby, fromDirectLink: true })
    const persistedChoice = withSavedVehicleConfig(startChoice, 'cyber', fresh.config)
    expect(persistedChoice.vehicleKind).toBe('buggy-syn3h')
    expect(persistedChoice.vehicleConfigs).toEqual({ omega: 1, cyber: CYBER_CONFIG.knobby })

    // Explicit ?vehicle=cyber in the incoming URL stays explicit even through expandDirectMeetQuery.
    const explicitQuery = new URLSearchParams('vehicle=cyber')
    expect(expandDirectMeetQuery(explicitQuery, SPACEPORT_MEET)).toBe(true)
    expect(explicitQuery.get('autoplay')).toBe('1')
    expect(explicitQuery.get('vehicle')).toBe('cyber')

    // 2. ResumeSession saves the active vehicle's config (1) into sessionStorage.
    const store = new Map<string, string>()
    const storage = {
      getItem: (key: string) => store.get(key) ?? null,
      setItem: (key: string, value: string) => { store.set(key, value) },
    }
    const player = {
      kind: 'cyber' as const,
      config: CYBER_CONFIG.knobby,
      colors: { body: '#c8cdd2', accent: '#ff521b' },
      wingsOpen: false,
      zorbed: false,
      getState: () => ({ p: [10, 14, 67], q: [0, 0, 0, 1], v: [0, 0, 0], w: [0, 0, 0] }),
    }
    const session = new ResumeSession({
      game: { input: { state: { special: false } } } as any,
      terrain: { ready: true, size: 2048, heightAt: () => 12 } as any,
      player: player as any,
      room: 'public-ares',
      saved: null,
      storage,
      entrySearch: '',
    })
    session.retire()
    session.save()
    session.dispose()

    // 3. After URL normalizes to /, reloading restores saved.config === 1 (Behemoth) even with direct === undefined.
    const resumed = prepareResume(new URLSearchParams(), storage)
    expect(resumed).not.toBeNull()
    expect(resumed!.kind).toBe('cyber')
    expect(resumed!.config).toBe(CYBER_CONFIG.knobby)

    const onReload = resolveInitialVehicleConfig({
      requested: 'cyber',
      direct: undefined,
      saved: resumed,
      choice: persistedChoice,
      explicitVehicleQuery: false,
    })
    expect(onReload).toEqual({ config: CYBER_CONFIG.knobby, fromDirectLink: false })

    // Even if a legacy resume snapshot lacked `config`, persisted choice.vehicleConfigs.cyber still keeps Behemoth.
    const legacySaved: ResumeSnapshot = { ...resumed! }
    delete legacySaved.config
    expect(resolveInitialVehicleConfig({
      requested: 'cyber',
      direct: undefined,
      saved: legacySaved,
      choice: persistedChoice,
      explicitVehicleQuery: false,
    })).toEqual({ config: CYBER_CONFIG.knobby, fromDirectLink: false })
  })

  it('never overrides an explicit reload/saved-pose restore, user config switch, or explicit ?vehicle= query', () => {
    const withBehemoth = withSavedVehicleConfig(baseChoice(), 'cyber', CYBER_CONFIG.knobby)

    // User switched to Cyber Standard (config 0) in play -> reload keeps config 0 (does not force Behemoth back).
    expect(resolveInitialVehicleConfig({
      requested: 'cyber',
      direct: undefined,
      saved: { kind: 'cyber', config: CYBER_CONFIG.standard },
      choice: withBehemoth,
      explicitVehicleQuery: false,
    })).toEqual({ config: CYBER_CONFIG.standard, fromDirectLink: false })

    // User switched to Cyber Leviathan (config 3) -> reload keeps config 3.
    expect(resolveInitialVehicleConfig({
      requested: 'cyber',
      direct: undefined,
      saved: { kind: 'cyber', config: CYBER_CONFIG.leviathan },
      choice: withBehemoth,
      explicitVehicleQuery: false,
    })).toEqual({ config: CYBER_CONFIG.leviathan, fromDirectLink: false })

    // Existing saved session in Standard (config 0) reloading /spaceport -> keeps saved config 0 and does not rewrite storage.
    expect(resolveInitialVehicleConfig({
      requested: 'cyber',
      direct: SPACEPORT_MEET,
      saved: { kind: 'cyber', config: CYBER_CONFIG.standard },
      choice: baseChoice(),
      explicitVehicleQuery: false,
    })).toEqual({ config: CYBER_CONFIG.standard, fromDirectLink: false })

    // Explicit ?vehicle=cyber query -> uses saved choice instead of overwriting via direct link.
    expect(resolveInitialVehicleConfig({
      requested: 'cyber',
      direct: SPACEPORT_MEET,
      saved: null,
      choice: baseChoice(),
      explicitVehicleQuery: true,
    })).toEqual({ config: CYBER_CONFIG.standard, fromDirectLink: false })

    // parseResume accepts valid integer config and safely drops malformed optional config values.
    const validSnap: ResumeSnapshot = {
      version: 1, savedAt: Date.now(), room: 'public-ares', seed: 1, wasHost: true,
      world: {}, kind: 'cyber', config: CYBER_CONFIG.knobby,
      colors: { body: '#123456', accent: '#abcdef' },
      p: [10, 12, 20], q: [0, 0, 0, 1], v: [0, 0, 0], w: [0, 0, 0],
      wingsOpen: false, special: false, cameraMode: 0, timeOfDay: 10,
    }
    expect(parseResume(JSON.stringify(validSnap))?.config).toBe(CYBER_CONFIG.knobby)
    expect(parseResume(JSON.stringify({ ...validSnap, config: 0 }))?.config).toBe(0)
    for (const bad of [-1, 1.5, 999, 'bad']) {
      expect(parseResume(JSON.stringify({ ...validSnap, config: bad }))?.config).toBeUndefined()
    }
  })
})
