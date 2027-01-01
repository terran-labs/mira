import { buildStraightRampPoints, paletteForLook, type ArchPrimitive, type RampSpec, type SpaceBasePlan } from './grammar'

export const ARRIVAL_COURT_RADIUS = 88

/**
 * What the court can do without where a valley is too narrow for all of it (#542). The two eastern decks share a
 * bridge, so one way up serves both, and they stand without the western pavilion and its lookout.
 */
export type CourtPart = 'north ramp' | 'south ramp' | 'west'

/** The portal arrival keeps the centre and forward vista open. Local -Z follows the pad heading. */
export function buildArrivalCourtPlan(
  look: number,
  seed: number,
  localTerrainY: (lx: number, lz: number) => number,
  without: readonly CourtPart[] = [],
): SpaceBasePlan {
  const has = (part: CourtPart) => !without.includes(part)
  const palette = paletteForLook(look)
  const primitives: ArchPrimitive[] = []
  const deckY = 5.2
  const eastX = 34, eastZ = -16, eastR = 12.4
  const bridgeHalfWidth = 4.6
  const bridgeThickness = 0.9
  // The approved deck height is the floor. Raise the linked decks only where the
  // road under the bridge rises enough to take away the large-vehicle clearance.
  let groundUnderBridge = 0
  for (let x = eastX - bridgeHalfWidth - 3.4; x <= eastX + bridgeHalfWidth + 3.4; x += 2) {
    for (const z of [-3.4, -1.7, 0, 1.7, 3.4]) groundUnderBridge = Math.max(groundUnderBridge, localTerrainY(x, z))
  }
  const eastDeckY = Math.max(deckY, groundUnderBridge + bridgeThickness + 3.55)

  // East conservatory and southeast garden share the same deck height.
  primitives.push({
    // Tuck the retaining skirt away from the ground exit under the bridge.
    kind: 'plinth', x: eastX, y: 0.35, z: eastZ - 3,
    topRadius: eastR + 1.4, bottomRadius: eastR + 6.5, depth: 11.0, sides: 20,
  })
  primitives.push({
    kind: 'deck', x: eastX, y: eastDeckY, z: eastZ,
    radius: eastR, sides: 20, thickness: 1.05, columns: 6, glowRim: true,
    guardRails: true, railHeight: 1.05,
    railOpenings: [
      { angle: Math.PI * 0.5, halfArc: 0.44 },  // South skybridge to SE Pavilion
      ...(has('north ramp') ? [{ angle: -Math.PI * 0.5, halfArc: 0.44 }] : []), // North ramp down to world
    ],
  })
  // Both glasshouses stand in the middle of their decks. Off centre each left a gap that held a truck, and a larger one
  // leaves a lane a truck can turn across, nose on the glass and tail on the rail, and never drive out of (#1115).
  const domeR = 5.8
  primitives.push({
    kind: 'dome',
    x: eastX, y: eastDeckY + 0.08, z: eastZ,
    radius: domeR, subdivisions: 2, haloRing: true,
    biosphere: {
      seed: (seed ^ 0x5671) >>> 0,
      terraces: 3, ferns: 12, succulents: 10, blossoms: 9, butterflies: 22,
      mistColor: palette.mist,
    },
  })

  const seX = 34, seZ = 26, seR = 11.2
  primitives.push({
    kind: 'plinth', x: seX, y: 0.35, z: seZ,
    topRadius: seR + 1.4, bottomRadius: seR + 6.0, depth: 11.0, sides: 18,
  })
  primitives.push({
    kind: 'deck', x: seX, y: eastDeckY, z: seZ,
    radius: seR, sides: 18, thickness: 1.05, columns: 5, glowRim: true,
    guardRails: true, railHeight: 1.05,
    railOpenings: [
      { angle: -Math.PI * 0.5, halfArc: 0.46 }, // North skybridge to East Biosphere
      ...(has('south ramp') ? [{ angle: Math.PI * 0.72, halfArc: 0.46 }] : []), // SW ground access ramp
    ],
  })
  primitives.push({
    kind: 'dome',
    x: seX, y: eastDeckY + 0.08, z: seZ,
    radius: 4.2, subdivisions: 2, haloRing: true,
    biosphere: {
      seed: (seed ^ 0x5672) >>> 0,
      terraces: 2, ferns: 8, succulents: 7, blossoms: 6, butterflies: 14,
      mistColor: palette.mist,
    },
  })

  // Leave the east ground exit open beneath the bridge (flush rim junction, zero coplanar deck Z-fighting).
  primitives.push({
    kind: 'skybridge',
    from: [eastX, eastDeckY + 0.015, seZ - seR + 0.35],
    to: [eastX, eastDeckY + 0.015, eastZ + eastR - 0.35],
    halfWidth: bridgeHalfWidth,
    thickness: bridgeThickness,
    pylons: 0,
    guardRails: true,
    glowRails: true,
  })

  // The west pavilion frames the open forward vista without crossing it.
  const westX = -34, westZ = -16, westR = 12.0
  if (has('west')) {
    primitives.push({
      kind: 'plinth', x: westX, y: 0.35, z: westZ - 3,
      topRadius: westR + 1.4, bottomRadius: westR + 6.5, depth: 11.0, sides: 20,
    })
    primitives.push({
      kind: 'deck', x: westX, y: deckY, z: westZ,
      radius: westR, sides: 20, thickness: 1.05, columns: 6, glowRim: true,
      guardRails: true, railHeight: 1.05,
      railOpenings: [
        { angle: Math.PI * 0.5, halfArc: 0.46 },   // South ramp entry
        { angle: -Math.PI * 0.58, halfArc: 0.50 }, // Lookout spur clears both arch feet
      ],
    })
    primitives.push({
      kind: 'arch', x: westX, y: deckY, z: westZ,
      yaw: Math.PI * 0.25, halfSpan: 8.6, height: 11.5, thickness: 1.45, sweep: 4.0, glowSpine: true,
    })
    primitives.push({
      kind: 'arch', x: westX, y: deckY, z: westZ,
      yaw: -Math.PI * 0.25, halfSpan: 8.6, height: 11.5, thickness: 1.45, sweep: 4.0, glowSpine: true,
    })
    // The spire stands just outside the west deck's rim on the same bearing; inside it, it rose
    // through the deck's driving surface (#542).
    primitives.push({
      kind: 'spire', x: westX - 12.7, y: 0, z: westZ - 9.7,
      baseRadius: 1.9, height: 26, fins: 3, haloRings: 4,
    })
  }

  // Each approach seats in the local terrain across both wheel tracks. The apron starts
  // below the lowest sampled toe, with a skirt deep enough to cover the downslope edge.
  const addRamp = (startX: number, startZ: number, endX: number, endZ: number, deckHeight: number, apronDx: number, apronDz: number, landing: number) => {
    const dx = endX - startX, dz = endZ - startZ
    const run = Math.hypot(dx, dz)
    const rightX = -dz / run, rightZ = dx / run
    const groundAcross = (x: number, z: number) => [
      localTerrainY(x - rightX * 4.6, z - rightZ * 4.6),
      localTerrainY(x, z),
      localTerrainY(x + rightX * 4.6, z + rightZ * 4.6),
    ]
    const entryGround = groundAcross(startX, startZ)
    const yStart = Math.max(...entryGround) + 0.08
    const pts: [number, number, number][] = []
    const steps = 16
    for (let i = 0; i <= steps; i++) {
      const t = i / steps
      const rise = Math.min(1, t / landing)
      const s = rise * rise * (3 - 2 * rise)
      const lx = startX + (endX - startX) * t
      const lz = startZ + (endZ - startZ) * t
      const ly = yStart + (deckHeight - yStart) * (0.88 * rise + 0.12 * s)
      pts.push([lx, ly, lz])
    }
    const approach: RampSpec & { terrainSeated: true } = {
      kind: 'ramp',
      points: pts,
      halfWidth: 4.6,
      thickness: 0.95,
      curbHeight: 0.32,
      supportEvery: 8,
      glowRails: true,
      guardRails: true,
      terrainSeated: true,
    }
    primitives.push(approach)
    const toeX = startX + apronDx, toeZ = startZ + apronDz
    const toeY = Math.min(...groundAcross(toeX, toeZ)) - 0.14
    const apronPts = buildStraightRampPoints({
      x0: toeX, y0: toeY, z0: toeZ,
      x1: startX, y1: yStart, z1: startZ,
      steps: 3,
    })
    const apron: RampSpec & { terrainSeated: true } = {
      kind: 'ramp',
      points: apronPts,
      halfWidth: 5.0,
      thickness: Math.max(2.4, yStart - Math.min(...entryGround) + 0.35),
      curbHeight: 0,
      supportEvery: 0,
      glowRails: false,
      guardRails: false,
      terrainSeated: true,
    }
    primitives.push(apron)
  }
  // Finish the west climb before the ramp crosses the ground exit.
  if (has('west')) addRamp(-30, 42, -34, -5.5, deckY, 0.8, 7.5, 0.82)
  if (has('north ramp')) addRamp(30, -72, 34, -27, eastDeckY, -0.8, -7.5, 1)
  if (has('south ramp')) addRamp(14, 68, 30, 35, eastDeckY, -2.5, 6.5, 1)

  if (has('west')) {
    // The stepped lookout sits outside the arrival court and connects by its own spur.
    const lookX = -48, lookZ = -50, lookY = 3.8, lookR = 10.6
    const spurPts = buildStraightRampPoints({
      x0: westX - 2.0, y0: deckY, z0: westZ - 10.4,
      x1: lookX + 4.2, y1: lookY, z1: lookZ + 8.5,
      steps: 8,
    })
    primitives.push({
      kind: 'ramp',
      points: spurPts,
      halfWidth: 4.4,
      thickness: 0.9,
      curbHeight: 0.3,
      supportEvery: 4,
      glowRails: true,
      guardRails: true,
    })
    primitives.push({
      kind: 'plinth', x: lookX, y: 0.3, z: lookZ,
      topRadius: lookR + 1.2, bottomRadius: lookR + 6.2, depth: 11.0, sides: 16,
    })
    primitives.push({
      kind: 'deck', x: lookX, y: lookY, z: lookZ,
      radius: lookR, sides: 16, thickness: 0.95, columns: 4, glowRim: true,
      guardRails: true, railHeight: 0.85,
      railOpenings: [
        { angle: Math.PI * 0.34, halfArc: 0.45 },  // Spur entry
        { angle: -Math.PI * 0.65, halfArc: 0.72 }, // Wide open panoramic vista edge
      ],
    })
    primitives.push({
      kind: 'deck', x: lookX - 1.6, y: lookY - 1.1, z: lookZ - 1.8,
      radius: lookR + 2.4, sides: 16, thickness: 0.85, glowRim: true,
    })
  }

  return {
    archetype: 'geodesic-overpass',
    title: 'Connected Arrival Base',
    subtitle: 'Linked pavilions around the primary arrival pad',
    seed: (seed ^ 0x5670) >>> 0,
    palette,
    footprintRadius: ARRIVAL_COURT_RADIUS,
    primitives,
    scaleVehiclePose: { x: 0, y: 0.08, z: -6, yaw: 0 },
  }
}
