const banks = [
  { side: -1, edge: 2, reach: 16, center: 13, run: 21, height: 17 },
  { side: 1, edge: 3, reach: 19, center: 4, run: 19, height: 16 },
] as const

function smoothstep(a: number, b: number, value: number) {
  const t = Math.min(1, Math.max(0, (value - a) / (b - a)))
  return t * t * (3 - 2 * t)
}

// Positive on the banks. The terrain generator and lake shader use the same inlet parameters.
export function lakeDistance(x: number, z: number) {
  const bend = -5 * Math.sin(z * 0.035) + 2.3 * Math.sin(z * 0.101)
  const body = Math.hypot((x - bend) / 48, (z + 70) / 106)
  let shore = (body - 1) * 42 + 2.1 * Math.sin(z * 0.16 + x * 0.12) + 0.7 * Math.sin(x * 0.39 - z * 0.24)
  for (const bank of banks) {
    const bulge = (z - bank.center) / bank.run
    shore += bank.height * Math.exp(-bulge * bulge) * smoothstep(bank.edge, bank.reach, bank.side * x)
  }
  return shore
}

export const inletGLSL = /* glsl */ `
  float shelf(vec2 p) {
    float bend = -5.0 * sin(p.y * .035) + 2.3 * sin(p.y * .101);
    float body = length(vec2((p.x - bend)/48.0,(p.y + 70.0)/106.0));
    float shore = (body - 1.0) * 42.0 + 2.1 * sin(p.y*.16 + p.x*.12) + .7 * sin(p.x*.39 - p.y*.24);
    ${banks.map(bank => `{
      float bulge = (p.y - ${bank.center}.0) / ${bank.run}.0;
      shore += ${bank.height}.0 * exp(-bulge * bulge) * smoothstep(${bank.edge}.0,${bank.reach}.0,${bank.side}.0 * p.x);
    }`).join('\n')}
    return shore;
  }
`
