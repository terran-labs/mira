import type { AlienSkyMesh } from './AlienSkyMesh'

/**
 * The dome's painted clouds as an even veil, for the reflection capture (issue 1244).
 *
 * Where the volume clouds are drawn, the sky the player sees has them and the dome's painted clouds are
 * hidden. The capture still needs a cloud's worth of light, so it draws the painted ones, but those stand
 * in other places than the clouds overhead: still dark water showed them as hard grey flecks of a sky that
 * is not there. The veil has the same average cover, so the light stays and the shapes go.
 */

/**
 * Spread of the painted field's noise round one half, its patchiness included. The field itself measures 0.23 to
 * 0.24. Raised to 0.25, which brings averageCloudCover closer to the field's cover: at most 0.03 under it.
 */
const NOISE_SPREAD = 0.25
/** skyCloudField: opacity = 1 - exp(-OPACITY_RATE * density * depth), depth = noise - (1 - coverage). */
const OPACITY_RATE = 12
/** The veil's own depth. skyCloudField's mask is whole from 0.3, so the veil has no bright rim. */
const VEIL_DEPTH = 0.3

/** The share of the sky the painted clouds hide on average, 0 to 1, at this coverage and density. */
export function averageCloudCover(coverage: number, density: number): number {
  const threshold = 1 - Math.min(1, Math.max(0, coverage))
  const steps = 24, step = (1 - threshold) / steps
  let cover = 0
  for (let i = 0; i < steps; i++) {
    const depth = (i + 0.5) * step
    const z = (threshold + depth - 0.5) / NOISE_SPREAD
    cover += step * (1 - Math.exp(-OPACITY_RATE * density * depth)) * Math.exp(-z * z / 2)
  }
  return cover / (NOISE_SPREAD * Math.sqrt(2 * Math.PI))
}

/** Whether the dome's painted clouds are hidden, or mostly hidden, behind the volume clouds. */
export function paintedCloudsHidden(sky: AlienSkyMesh): boolean {
  return !sky.cloudLayerVisible && sky.cloudDomeBlend < 0.5
}

/**
 * Make the painted clouds an even veil until the returned function is called. Uniforms only, so the capture
 * and the screen keep one shader: at scale 0 with no drift every direction reads the noise at its origin,
 * where it is exactly one half. With the painted deck on (sky.paintedDeck) the dome already has the volume's
 * own clouds and is left alone.
 */
export function evenClouds(sky: AlienSkyMesh): () => void {
  const { cloudScale, cloudOffset, cloudSpeed, cloudCoverage, cloudDensity, cloudGlacialSheets } = sky
  if (!(cloudCoverage.value > 0) || Number(sky.paintedDeck.ready.value) > 0.5) return () => {}
  const scale = cloudScale.value, speed = cloudSpeed.value, coverage = cloudCoverage.value
  const density = cloudDensity.value, sheets = cloudGlacialSheets.value
  const { x, y } = cloudOffset.value
  cloudScale.value = cloudSpeed.value = cloudGlacialSheets.value = 0
  cloudOffset.value.set(0, 0)
  cloudCoverage.value = 0.5 + VEIL_DEPTH
  cloudDensity.value = -Math.log(1 - averageCloudCover(coverage, density)) / (OPACITY_RATE * VEIL_DEPTH)
  return () => {
    cloudScale.value = scale
    cloudSpeed.value = speed
    cloudGlacialSheets.value = sheets
    cloudOffset.value.set(x, y)
    cloudCoverage.value = coverage
    cloudDensity.value = density
  }
}
