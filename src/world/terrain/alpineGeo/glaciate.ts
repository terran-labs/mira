/**
 * Valley ice for the Alpine range (#1009): the step that turns a river-cut range into a glaciated one.
 *
 * The owner, 24 December 2026: "Think more about how to generate a photorealistic alpine landscape."
 * The landforms he was missing (U-shaped valleys with broad floors, hanging side valleys, cirques
 * with tarns, shoulders above the trough, arêtes) are all the work of ice, so they are grown from a
 * small ice model here instead of being stamped:
 *
 *  1. Snow gathers above an equilibrium line and melts below it. The net balance is routed down the
 *     ice surface as a flux, which dies out where melt has used it up: the glacier's snout.
 *  2. Ice is thick where the flux is large, and its surface lies nearly level across a valley, so
 *     it floods the valley sides up to that level.
 *  3. The bed is worn in proportion to ice thickness and how fast the ice slides (the flux). Deep ice
 *     in the middle of a valley cuts faster than the thin ice at its sides, which turns a V into a U.
 *     A side glacier carries less ice than the trunk and cuts less, so its valley is left hanging.
 *     Wear peaks near the equilibrium line and fades to the snout, which leaves a rock lip below an
 *     overdeepened basin: a tarn's bowl, found later by the lakes pass.
 *  4. Rock that falls onto ice is carried away, so walls above a glacier keep retreating instead of
 *     burying themselves in scree. Where two cirques back into each other the wall thins to an arête.
 *  5. The bed under ice is polished smooth; rock that stood above the ice keeps its sharp edges.
 *
 * Run in stages. A first, thick ice age cuts a wide trough; a later, thinner one cuts a narrower
 * trough inside it, and what is left of the first floor is the shoulder (the alp) above the valley.
 *
 * Deterministic across engines: arithmetic, square roots and fixed iteration orders only. Periodic
 * on the tile. No renderer imports.
 */

export interface IceStage {
  /** Equilibrium line for this stage, metres (absolute). */
  ela: number
  /** Ice thickness, metres, where the flux reaches `fluxRef`. */
  thickness: number
  /** Bed wear per iteration, metres, under full-thickness, full-flux ice. */
  wear: number
  iterations: number
}

export interface IceOptions {
  stages: readonly IceStage[]
  /** Height above the equilibrium line, metres, at which snowfall is at its full rate. */
  balanceSpan: number
  /** Melt below the line, as a multiple of full snowfall. Higher: shorter glaciers. */
  melt: number
  /** Catchment (m^2 at full snowfall) whose ice reaches `thickness`. */
  fluxRef: number
  /** Cross-valley fall of the ice surface, rise over run: how level the ice lies. */
  lateralSlope: number
  /** How many cells the ice floods sideways from its flow line each iteration. */
  lateralReach: number
  /** Share of the wear a fully hard bed resists. */
  hardResist: number
  /** Angle of repose (tangent) for loose rock and for the hardest rock above the ice. */
  screeTan: number
  cliffTan: number
  /** How strongly the bed under ice is smoothed, 0 to 1. */
  polish: number
}

export interface IceResult {
  /** Thickest ice each cell carried, metres. */
  cover: Float64Array
  /** Ice flux of the last stage (m^2 of full snowfall upstream). */
  flux: Float64Array
}

/**
 * Glaciate `bed` (absolute heights on an n x n periodic lattice of spacing `cell`) in place.
 * `floor` is the level the bed is never worn below; `fixed` marks valley-floor cells that stay as
 * they are; `hard` is rock hardness 0 to 1.
 */
export function glaciate(
  bed: Float64Array, floor: Float64Array, fixed: Uint8Array, hard: Float64Array,
  n: number, cell: number, P: IceOptions,
): IceResult {
  const count = n * n
  const nM1 = n - 1
  const cellArea = cell * cell
  const diag = cell * Math.SQRT2
  const invCell = 1 / cell, invDiag = 1 / diag

  const surf = new Float64Array(count)
  const H = new Float64Array(count)
  const Q = new Float64Array(count)
  const rec = new Int32Array(count)
  const donorCount = new Int32Array(count), donorStart = new Int32Array(count + 1)
  const donors = new Int32Array(count), work = new Int32Array(count), stack = new Int32Array(count)
  let level = new Float64Array(count), levelNext = new Float64Array(count)
  let slide = new Float64Array(count), slideNext = new Float64Array(count)
  const cover = new Float64Array(count)
  const scratch = new Float64Array(count)
  const NONE = -1e9
  const dropStraight = P.lateralSlope * cell, dropDiag = P.lateralSlope * diag

  for (let s = 0; s < P.stages.length; s++) {
    const stage = P.stages[s]
    H.fill(0)
    for (let it = 0; it < stage.iterations; it++) {
      // 1. Ice surface, and each cell's steepest way down it.
      for (let k = 0; k < count; k++) surf[k] = bed[k] + H[k]
      donorCount.fill(0)
      for (let j = 0; j < n; j++) {
        const row = j * n
        const up = (j === 0 ? nM1 : j - 1) * n
        const dn = (j === nM1 ? 0 : j + 1) * n
        for (let i = 0; i < n; i++) {
          const k = row + i
          const l = i === 0 ? nM1 : i - 1
          const r = i === nM1 ? 0 : i + 1
          const y = surf[k]
          let best = 0, bestQ = k
          let q = row + r, g = (y - surf[q]) * invCell; if (g > best) { best = g; bestQ = q }
          q = row + l; g = (y - surf[q]) * invCell; if (g > best) { best = g; bestQ = q }
          q = dn + i; g = (y - surf[q]) * invCell; if (g > best) { best = g; bestQ = q }
          q = up + i; g = (y - surf[q]) * invCell; if (g > best) { best = g; bestQ = q }
          q = dn + r; g = (y - surf[q]) * invDiag; if (g > best) { best = g; bestQ = q }
          q = dn + l; g = (y - surf[q]) * invDiag; if (g > best) { best = g; bestQ = q }
          q = up + r; g = (y - surf[q]) * invDiag; if (g > best) { best = g; bestQ = q }
          q = up + l; g = (y - surf[q]) * invDiag; if (g > best) { best = g; bestQ = q }
          rec[k] = bestQ
          if (bestQ !== k) donorCount[bestQ]++
        }
      }
      // 2. The flow tree, receivers before donors.
      let acc = 0
      for (let k = 0; k < count; k++) { donorStart[k] = acc; work[k] = acc; acc += donorCount[k] }
      donorStart[count] = acc
      for (let k = 0; k < count; k++) { const r = rec[k]; if (r !== k) donors[work[r]++] = k }
      let top = 0
      for (let k = 0; k < count; k++) {
        if (rec[k] !== k) continue
        let read = top
        stack[top++] = k
        while (read < top) {
          const c = stack[read++]
          const end = donorStart[c + 1]
          for (let q = donorStart[c]; q < end; q++) stack[top++] = donors[q]
        }
      }
      // 3. Snow in, melt out, from the tips down. The flux never goes negative: that is the snout.
      Q.fill(0)
      const invSpan = 1 / P.balanceSpan
      for (let t = top - 1; t >= 0; t--) {
        const k = stack[t]
        let b = (surf[k] - stage.ela) * invSpan
        if (b > 1) b = 1
        else if (b < 0) { b *= P.melt; if (b < -P.melt) b = -P.melt }
        let q = Q[k] + b * cellArea
        if (q < 0) q = 0
        Q[k] = q
        const r = rec[k]
        if (r !== k) Q[r] += q
      }
      // 4. Thickness on the flow line, then the level ice surface flooding the valley sides.
      const invRef = 1 / P.fluxRef
      for (let k = 0; k < count; k++) {
        const qn = Q[k] * invRef
        // Ice enough to flow: a snow patch on an open slope is not a glacier and wears nothing.
        if (qn > 0.08) {
          const root = Math.sqrt(qn > 1.7 ? 1.7 : qn)
          level[k] = bed[k] + stage.thickness * root
          slide[k] = root > 1 ? 1 : root
        } else {
          level[k] = NONE
          slide[k] = 0
        }
      }
      for (let pass = 0; pass < P.lateralReach; pass++) {
        for (let j = 0; j < n; j++) {
          const row = j * n
          const up = (j === 0 ? nM1 : j - 1) * n
          const dn = (j === nM1 ? 0 : j + 1) * n
          for (let i = 0; i < n; i++) {
            const k = row + i
            const l = i === 0 ? nM1 : i - 1
            const r = i === nM1 ? 0 : i + 1
            let best = level[k], sl = slide[k]
            let q = row + r, c = level[q] - dropStraight; if (c > best) { best = c; sl = slide[q] * 0.9 }
            q = row + l; c = level[q] - dropStraight; if (c > best) { best = c; sl = slide[q] * 0.9 }
            q = dn + i; c = level[q] - dropStraight; if (c > best) { best = c; sl = slide[q] * 0.9 }
            q = up + i; c = level[q] - dropStraight; if (c > best) { best = c; sl = slide[q] * 0.9 }
            q = dn + r; c = level[q] - dropDiag; if (c > best) { best = c; sl = slide[q] * 0.86 }
            q = dn + l; c = level[q] - dropDiag; if (c > best) { best = c; sl = slide[q] * 0.86 }
            q = up + r; c = level[q] - dropDiag; if (c > best) { best = c; sl = slide[q] * 0.86 }
            q = up + l; c = level[q] - dropDiag; if (c > best) { best = c; sl = slide[q] * 0.86 }
            if (best > bed[k]) { levelNext[k] = best; slideNext[k] = sl } else { levelNext[k] = level[k]; slideNext[k] = slide[k] }
          }
        }
        let swap = level; level = levelNext; levelNext = swap
        swap = slide; slide = slideNext; slideNext = swap
      }
      // 5. Wear the bed under the ice.
      const invThick = 1 / stage.thickness
      for (let k = 0; k < count; k++) {
        let h = level[k] - bed[k]
        if (!(h > 0)) h = 0
        h = 0.5 * H[k] + 0.5 * h
        H[k] = h
        if (h > cover[k]) cover[k] = h
        if (h <= 0 || fixed[k]) continue
        // Wear grows faster than depth: the deep middle of a glacier does the cutting, which is
        // what opens a V into a U and leaves thin ice on the valley sides doing little.
        let depth = h * invThick
        if (depth > 1.4) depth = 1.4
        let next = bed[k] - stage.wear * depth * depth * slide[k] * (1 - P.hardResist * hard[k])
        if (next < floor[k]) next = floor[k]
        if (next < bed[k]) bed[k] = next
      }
      // 6. Walls shed rock. On ice it is carried away, so walls over a glacier keep retreating.
      for (let j = 0; j < n; j++) {
        const row = j * n
        const up = (j === 0 ? nM1 : j - 1) * n
        const dn = (j === nM1 ? 0 : j + 1) * n
        for (let i = 0; i < n; i++) {
          const k = row + i
          if (fixed[k]) continue
          const l = i === 0 ? nM1 : i - 1
          const r = i === nM1 ? 0 : i + 1
          const y = bed[k]
          const tan = H[k] > 1 ? P.screeTan : P.screeTan + (P.cliffTan - P.screeTan) * hard[k]
          const limS = tan * cell, limD = tan * diag
          let most = 0, to = k
          let q = row + r, e = y - bed[q] - limS; if (e > most) { most = e; to = q }
          q = row + l; e = y - bed[q] - limS; if (e > most) { most = e; to = q }
          q = dn + i; e = y - bed[q] - limS; if (e > most) { most = e; to = q }
          q = up + i; e = y - bed[q] - limS; if (e > most) { most = e; to = q }
          q = dn + r; e = y - bed[q] - limD; if (e > most) { most = e; to = q }
          q = dn + l; e = y - bed[q] - limD; if (e > most) { most = e; to = q }
          q = up + r; e = y - bed[q] - limD; if (e > most) { most = e; to = q }
          q = up + l; e = y - bed[q] - limD; if (e > most) { most = e; to = q }
          if (to === k) continue
          const shed = 0.4 * most
          bed[k] = y - shed
          if (H[to] <= 1 && !fixed[to]) bed[to] += shed
        }
      }
    }
    // 7. Polish the bed where this stage's ice stood.
    if (P.polish > 0) {
      scratch.set(bed)
      for (let j = 0; j < n; j++) {
        const row = j * n
        const up = (j === 0 ? nM1 : j - 1) * n
        const dn = (j === nM1 ? 0 : j + 1) * n
        for (let i = 0; i < n; i++) {
          const k = row + i
          if (fixed[k] || H[k] <= 0) continue
          const l = i === 0 ? nM1 : i - 1
          const r = i === nM1 ? 0 : i + 1
          const mean = (scratch[k] * 4 + (scratch[row + r] + scratch[row + l] + scratch[dn + i] + scratch[up + i]) * 2
            + scratch[dn + r] + scratch[dn + l] + scratch[up + r] + scratch[up + l]) / 16
          let w = H[k] / 12
          if (w > 1) w = 1
          let next = scratch[k] + (mean - scratch[k]) * P.polish * w
          if (next < floor[k]) next = floor[k]
          bed[k] = next
        }
      }
    }
  }
  return { cover, flux: Q }
}
