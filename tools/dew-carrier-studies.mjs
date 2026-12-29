// Desert dew carriers (#1101). Static body studies for the owner’s choice.
// From the repository root, run node tools/dew-carrier-studies.mjs clay
// for the grey sheet or use preview for the three small colour proofs.
// Queue print on Nexus for the 1600 × 1200 plates. With preview or print,
// append 0, 1 or 2 to render only Bell, Fan or Cascade, respectively.
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import * as T from 'three';
import { MarchingCubes } from 'three/addons/objects/MarchingCubes.js';
import sharp from 'sharp';

const output = process.env.NEXUS_OUT || 'captures/dew-carrier-studies';
mkdirSync(output, { recursive: true });
sharp.concurrency(1);
const V = (...a) => new T.Vector3(...a),
  { sin, cos, PI, abs, sqrt, min, max, floor, pow, exp } = Math,
  tau = 2 * PI;
const clamp = (x, a = 0, b = 1) => max(a, min(b, x));
const lerp = (a, b, t) => a + (b - a) * t;
const ss = (a, b, v) => {
  let t = clamp((v - a) / (b - a));
  return t * t * (3 - 2 * t);
};
const mode = process.argv[2] || 'clay',
  proof = mode === 'clay',
  final = mode === 'print';
if (
  !['clay', 'preview', 'print'].includes(mode) ||
  (process.argv[3] && !['0', '1', '2'].includes(process.argv[3]))
)
  throw new Error('Choose clay, preview or print and an optional body number from 0 to 2.');
let parts, body, M, R, kind, seed, eyes, head, focus, span, feet;
const rand = () => (seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0) / 4294967296;
function add(geo, mat) {
  if (!geo.attributes.normal) geo.computeVertexNormals();
  parts.push({ geo, mat });
}
function ball(p, r, m, rot = [0, 0, 0], n = 24) {
  let g = new T.SphereGeometry(1, n, (n * 2) / 3);
  g.scale(...r)
    .rotateX(rot[0])
    .rotateY(rot[1])
    .rotateZ(rot[2])
    .translate(...p);
  add(g, m);
}
function grid(a, b, f, m, wrap = true) {
  let p = [],
    idx = [],
    uv = [],
    w = a + (wrap ? 0 : 1);
  for (let j = 0; j <= b; j++)
    for (let i = 0; i < w; i++) {
      let [x, y, z, u = i / a, v = j / b] = f(i / a, j / b);
      p.push(x, y, z);
      uv.push(u, v);
      if (j < b && i < a) {
        let k = i + j * w,
          l = j * w + ((i + 1) % w);
        idx.push(k, l, k + w, l, l + w, k + w);
      }
    }
  let g = new T.BufferGeometry();
  g.setAttribute('position', new T.Float32BufferAttribute(p, 3));
  g.setAttribute('uv', new T.Float32BufferAttribute(uv, 2));
  g.setIndex(idx);
  add(g, m);
}
function stem(nodes, mat, ratio = 1, n = 24) {
  let curve = new T.CatmullRomCurve3(nodes.map((a) => V(...a.slice(0, 3)))),
    r = new T.CatmullRomCurve3(
      nodes.map((a, i) => V(i, a[3], a[4] || a[3] * ratio)),
      '',
      'catmullrom',
    );
  let u = V(0, 0, 1),
    p,
    t,
    v,
    w;
  grid(
    14,
    n,
    (a, b) => {
      if (!a) {
        p = curve.getPoint(b);
        t = curve.getTangent(b);
        if (abs(t.dot(u)) > 0.97) u = V(0, 1, 0);
        v = V().crossVectors(t, u).normalize();
        u.crossVectors(v, t).normalize();
        w = r.getPoint(b);
      }
      return [
        ...p
          .clone()
          .addScaledVector(u, w.y * cos(tau * a))
          .addScaledVector(v, w.z * sin(tau * a))
          .toArray(),
        b,
        a,
      ];
    },
    mat,
  );
}
// Smooth union of swept volumes sampled into one continuous Three.js isosurface.
function ell([x, y, z], [a, b, c], soft = 0.05) {
  const d = min(a, b, c),
    pad = (soft + 0.035) / d + 1,
    h = R / M;
  const lo = (x, a) => max(1, floor((x - a * pad) / h + M / 2)),
    hi = (x, a) => min(M - 2, Math.ceil((x + a * pad) / h + M / 2));
  let x0 = lo(x, a),
    x1 = hi(x, a),
    y0 = lo(y - 0.45, b),
    y1 = hi(y - 0.45, b),
    z0 = lo(z, c),
    z1 = hi(z, c);
  for (let k = z0; k <= z1; k++)
    for (let j = y0; j <= y1; j++) {
      let yz = (((j - M / 2) * h + 0.45 - y) / b) ** 2 + (((k - M / 2) * h - z) / c) ** 2;
      for (let i = x0; i <= x1; i++) {
        let D = d * (1 - sqrt(yz + (((i - M / 2) * h - x) / a) ** 2)),
          ix = i + (j + k * M) * M,
          s = body.field[ix],
          mix = max(0, soft - abs(D - s));
        body.field[ix] = max(D, s) + (mix * mix) / (4 * soft);
      }
    }
}
function limb(points, ratio = 1) {
  let curve = new T.CatmullRomCurve3(points.map((a) => V(...a.slice(0, 3))));
  let r = new T.CatmullRomCurve3(
    points.map((p, i) => V(i, p[3], 0)),
    false,
    'catmullrom',
  );
  let count = Math.ceil(curve.getLength() / 0.018);
  for (let i = 0; i <= count; i++) {
    let t = i / count,
      s = r.getPoint(t).y;
    ell(curve.getPoint(t).toArray(), [s, s * ratio, s], min(0.024, s * 0.48));
  }
}
function shell(fn, nu = 180, nv = 70, density = 1) {
  grid(nu, nv, fn, 1);
  const pts = [];
  if (proof) return;
  for (let i = 0; i < 210 * density; i++) {
    let u = rand(),
      v = 0.12 + 0.84 * rand(),
      p = V(...fn(u, v).slice(0, 3));
    let a = V(...fn(u + 0.0002, v).slice(0, 3)).sub(p),
      b = V(...fn(u, v + 0.0002).slice(0, 3)).sub(p),
      N = a.cross(b).normalize();
    if (N.y < -0.18 || N.z < -0.48) continue;
    let r = (0.003 + 0.028 * pow(rand(), 5)) * min(1, density + 0.45);
    if (pts.some(([q, s]) => q.distanceTo(p) < (r + s) * 1.35)) continue;
    pts.push([p, r]);
    p.addScaledVector(N, 0.36 * r);
    ball(p.toArray(), [r, r, r], 3, [0, 0, 0], r > 0.012 ? 18 : 9);
  }
}
function dome(x, y, A, B, C, tilt, lobes, k, spread = 0) {
  shell(
    (u, v) => {
      let t = tau * u,
        h = v * 1.89,
        l = lobes * (t + 0.088 * cos(h) * sin(t)),
        s = sin(h),
        e = cos(h);
      let wave = pow((1 + cos(l)) * 0.5, 4),
        r = s * (1 - k * wave * s + 0.018 * sin(2 * h) - 0.19 * ss(0.916, 1, v));
      let X = A * r * cos(t),
        Z = C * r * sin(t),
        Y = B * e + tilt * X - 0.035 * s * s * (1 - wave) + spread * Z * Z;
      return [x + X, y + Y + 0.031 * ss(0.94, 1, v), Z, wave * s, v];
    },
    proof ? 108 : 256,
    proof ? 36 : 92,
    lobes === 6 ? 0.43 : 1.25,
  );
}
function shape(i) {
  kind = i;
  parts = [];
  seed = 1310 + i;
  eyes = [];
  feet = [];
  M = final ? 208 : proof ? 132 : 144;
  R = 2.8;
  body = new MarchingCubes(M, new T.MeshBasicMaterial(), false, false, final ? 220000 : 110000);
  body.isolation = 0;
  body.field.fill(-1);
  const A = i === 0,
    B = i === 1,
    C = i === 2;
  if (A) {
    span = 2.7;
    focus = V(-0.066, 0.492, 0);
    ell([0.04, 0.392, 0], [0.71, 0.264, 0.56]);
    dome(0.105, 0.525, 0.735, 0.615, 0.654, 0.065, 12, 0.048);
    head = [-0.662, 0.375, 0, 0.327, 0.24, 0.406];
  } else if (B) {
    span = 2.99;
    focus = V(-0.012, 0.59, 0);
    ell([0.065, 0.474, 0], [0.57, 0.226, 0.343]);
    limb([
      [-0.18, 0.48, 0, 0.187],
      [-0.459, 0.519, 0, 0.157],
      [-0.624, 0.66, 0, 0.158],
    ]);
    head = [-0.736, 0.683, 0, 0.286, 0.185, 0.277];
    // Mantle flares away from the hinge. Edge channels radiate from the foot of the fan.
    shell(
      (u, v) => {
        let t = tau * u,
          h = v * PI,
          Y = 0.5 + 0.49999 * cos(h),
          a = sin(h) * cos(t),
          z = sin(h) * sin(t);
        let l = 28 * Math.atan2(a * (0.43 + 0.57 * Y), Y + 0.106);
        let wave = pow((1 + cos(l)) * 0.5, 2.6),
          W = wave * ss(0.04, 0.66, Y);
        let x = 0.032 + 0.309 * Y + 0.87 * a * (0.46 + 0.54 * Y);
        return [
          x,
          0.423 + 0.96 * Y - 0.051 * Y * W + 0.085 * a * Y,
          z * (0.325 + 0.096 * (1 - Y)) * (1 - 0.19 * W),
          W,
          0.93 - 0.92 * Y + 0.22 * abs(a),
        ];
      },
      proof ? 140 : 252,
      proof ? 72 : 160,
      1.6,
    );
  } else {
    span = 3.68;
    focus = V(-0.306, 0.47, 0);
    ell([0.116, 0.396, 0], [1.01, 0.238, 0.498]);
    for (let j = 0; j < 4; j++) {
      let s = [0.98, 1, 0.895, 0.71][j];
      dome(-0.405 + 0.386 * j, 0.482 - j * 0.016, 0.435 * s, 0.49 * s, 0.629 * s, -0.17, 6, 0.058, 0.058);
    }
    head = [-0.921, 0.315, 0, 0.315, 0.193, 0.438];
  }
  let [X, Y, Z, a, b, c] = head;
  ell([X, Y, Z], [a, b, c], 0.112);
  ell([X - 0.112, Y - 0.07, 0], [a * 0.769, b * 0.631, c * 0.892], 0.079);
  for (let s of [-1, 1]) {
    let xs = A ? [-0.159, 0.143, 0.474] : B ? [-0.092, 0.353] : [-0.389, -0.038, 0.29, 0.624];
    xs.forEach((x, j) => {
      let v = j / (xs.length - 1) - 0.5,
        t = v * (B ? 0.65 : 0.426),
        h = B ? 0.48 : C ? 0.324 : 0.395;
      let z = B ? 0.272 : C ? 0.391 : 0.419;
      let dx =
          x +
          t +
          (B ? (j === 1 ? (s > 0 ? 0.103 : 0.191) : s > 0 ? 0.135 : -0.03) : 0.058 * s * (j % 2 ? 1 : -1)),
        dz = B ? 0.638 : (C ? 0.672 : 0.724) - 0.342 * v * v;
      let r = B ? 0.083 : C ? 0.093 : 0.099;
      limb([
        [x, h, s * z * 0.53, r * 1.3],
        [x + t * 0.31 + (B && j === 0 ? 0.057 : 0), h - 0.035, s * z, r],
        [
          x + t * 0.67 + (B ? (j === 0 ? 0.083 : s > 0 ? -0.022 : 0.155) : 0),
          h + (B ? 0.001 : -0.087),
          s * dz * 0.86,
          r * 1.01,
        ],
        [dx + 0.028, 0.169, s * dz * 0.964, r * 0.753],
        [dx, 0.077, s * dz, r * 0.626],
      ]);
      ell([dx - 0.02, 0.052, s * dz], [r * 1.23, 0.063, r * 0.92], 0.03);
      for (let k of [-1, 1])
        ell([dx - 0.095, 0.036, s * dz + k * 0.046], [r * 0.82, 0.042, r * 0.422], 0.014);
      feet.push([dx, s * dz]);
    });
    let ex = X - a * 0.628,
      ey = Y + b * 0.258,
      ez = s * c * 0.715,
      rad = B ? 0.094 : C ? 0.091 : 0.117;
    ell([ex + 0.024, ey, ez * 0.96], [rad * 1.28, rad * 1.29, rad * 1.24], 0.052);
    eyes.push([ex, ey, ez, rad, s]);
    let arm = A
      ? [
          [-0.508, 0.309, 0.258, 0.086],
          [-0.668, 0.235, 0.481, 0.067],
          [-0.71, 0.317, 0.609, 0.043],
          [-0.599, 0.525, 0.57, 0.065],
        ]
      : B
        ? [
            [-0.185, 0.476, 0.202, 0.079],
            [-0.486, 0.359, 0.381, 0.062],
            [-0.405, 0.511, 0.474, 0.045],
            [-0.208, 0.709, 0.496, 0.063],
          ]
        : [
            [-0.704, 0.239, 0.267, 0.078],
            [-0.842, 0.18, 0.51, 0.062],
            [-0.88, 0.24, 0.621, 0.04],
            [-0.788, 0.453, 0.553, 0.06],
          ];
    let lift = s < 0 ? -0.164 : 0.023;
    arm[3][1] += lift;
    limb(arm.map(([x, y, z, r]) => [x, y, z * s, r]));
    let [x, y, z] = arm[3];
    for (let j = -1; j <= 1; j++) {
      let t = j * 0.083;
      limb([
        [x, y, z * s, 0.03],
        [x + 0.043 + t * 0.61, y + 0.061 - j * j * 0.017 - j * 0.019, s * (z + t * 0.043), 0.021],
        [
          x + 0.106 + t * 0.96,
          y + 0.141 + lift * 0.3 - 0.044 * j * j - j * 0.038,
          s * (z - (B ? 0.172 : 0.062) + t * 0.13),
          0.026,
        ],
      ]);
    }
    if (B) {
      for (let j = 0; j < 2; j++)
        stem(
          [
            [X + 0.03, Y + 0.07, 0.152 * s, 0.05],
            [X + 0.19, Y + 0.199 - j * 0.1, 0.255 * s, 0.035, 0.076],
            [X + 0.365, Y + 0.281 - j * 0.148, 0.318 * s, 0.025, 0.059],
            [X + 0.487, Y + 0.333 - j * 0.186, 0.314 * s, 0.001],
          ],
          4,
        );
    } else {
      let x = X - 0.14,
        y = Y + b * 0.788;
      if (C)
        stem(
          [
            [X - 0.191, Y - 0.036, s * 0.209, 0.046],
            [X - 0.38, Y - 0.124, s * 0.372, 0.036],
            [X - 0.657, Y - (s > 0 ? 0.069 : -0.062), s * 0.514, 0.021],
            [X - 0.845, Y + (s > 0 ? 0.077 : 0.171), s * 0.543, 0.034, 0.056],
            [X - 0.884, Y + (s > 0 ? 0.174 : 0.242), s * 0.519, 0.002],
          ],
          4,
        );
      else
        stem(
          [
            [x, y, 0.131 * s, 0.038],
            [x - 0.05, y + 0.113, 0.202 * s, 0.019],
            [x - 0.13, y + 0.272, 0.271 * s, 0.013],
            [x - (s > 0 ? 0.326 : 0.297), y + 0.361 + (s > 0 ? 0.055 : 0), 0.337 * s, 0.023, 0.038],
            [x - (s > 0 ? 0.447 : 0.391), y + (s > 0 ? 0.418 : 0.412), 0.39 * s, 0.001],
          ],
          4,
        );
    }
  }
  body.update();
  let geo = body.geometry;
  let count = geo.drawRange.count;
  for (let k of ['position', 'normal'])
    geo.setAttribute(k, new T.BufferAttribute(geo.attributes[k].array.slice(0, count * 3), 3));
  geo.scale(R / 2, R / 2, R / 2).translate(0, 0.45, 0);
  geo.normalizeNormals();
  add(geo, 0);
  for (let [x, y, z, r, s] of eyes) {
    ball([x - 0.023, y + 0.008, z + 0.022 * s], [r * 0.95, r, r * 0.953], 2, [0, 0, 0], 42);
  }
  console.log('Body', kind, 'skin', count / 3, 'triangles');
}

// Orthographic triangle rasterizer. The camera pass stores material IDs,
// normals and UVs. The light passes only need depth.
function project(cam, W, H, S, full = false, center = focus) {
  const D = cam.clone().normalize(),
    X = V()
      .crossVectors(V(0, 1, 0), D)
      .normalize(),
    Y = V().crossVectors(D, X),
    F = W / S;
  const U = X.clone().multiplyScalar(F),
    A = Y.clone().multiplyScalar(-F);
  const ox = W / 2 - U.dot(center),
    oy = H / 2 - A.dot(center),
    L = W * H;
  const Z = new Float32Array(L).fill(-20),
    mat = full ? new Uint8Array(L) : null,
    N = full ? new Float32Array(L * 3) : null,
    uv = full ? new Float32Array(L * 2) : null;
  for (let { geo, mat: id } of parts) {
    let { position, normal, uv: tex } = geo.attributes,
      n = position.count,
      p = position.array,
      ns = normal.array;
    let index = geo.index?.array,
      end = index ? index.length : n,
      pts = new Float32Array(n * 3);
    for (let j = 0; j < 3 * n; j += 3) {
      let x = p[j],
        y = p[j + 1],
        z = p[j + 2];
      pts[j] = U.x * x + U.y * y + U.z * z + ox;
      pts[j + 1] = A.x * x + A.y * y + A.z * z + oy;
      pts[j + 2] = D.x * x + D.y * y + D.z * z;
    }
    for (let i = 0; i < end; i += 3) {
      let a = index ? index[i] * 3 : i * 3,
        b = index ? index[i + 1] * 3 : a + 3,
        c = index ? index[i + 2] * 3 : a + 6;
      let x = pts[a],
        y = pts[a + 1],
        bx = pts[b],
        by = pts[b + 1],
        cx = pts[c],
        cy = pts[c + 1];
      let x1 = max(0, Math.ceil(min(x, bx, cx))),
        x2 = min(W - 1, floor(max(x, bx, cx)));
      if (x2 < x1) continue;
      let y1 = max(0, Math.ceil(min(y, by, cy))),
        y2 = min(H - 1, floor(max(y, by, cy)));
      if (y2 < y1) continue;
      bx -= x;
      by -= y;
      cx -= x;
      cy -= y;
      let det = bx * cy - by * cx;
      if (!det) continue;
      bx /= det;
      by /= det;
      cx /= det;
      cy /= det;
      for (let v = y1; v <= y2; v++)
        for (let u = x1; u <= x2; u++) {
          let B = (u - x) * cy - (v - y) * cx,
            C = (v - y) * bx - (u - x) * by,
            H = 1 - B - C;
          if (min(H, B, C) < -0.000001) continue;
          let z = pts[a + 2] * H + pts[b + 2] * B + pts[c + 2] * C,
            k = v * W + u;
          if (z < Z[k]) continue;
          Z[k] = z;
          if (!full) continue;
          mat[k] = id;
          for (let j = 0; j < 3; j++) N[k * 3 + j] = ns[a + j] * H + ns[b + j] * B + ns[c + j] * C;
          if (tex)
            for (let j = 0; j < 2; j++)
              uv[k * 2 + j] =
                tex.array[(a * 2) / 3 + j] * H +
                tex.array[(b * 2) / 3 + j] * B +
                tex.array[(c * 2) / 3 + j] * C;
        }
    }
  }
  return { Z, mat, N, uv, W, H, U, A, D, ox, oy, X, Y, F };
}
const view = V(-0.676, 0.318, 1),
  sun = V(-0.74, 0.73, -0.45).normalize();
const raw = (buf, width, height) => sharp(buf, { raw: { width, height, channels: 3 } });
async function clay() {
  let L = 312,
    h = 238,
    buf = Buffer.alloc(L * 4 * h * 3 * 3, 228);
  for (let i = 0; i < 3; i++) {
    shape(i);
    [view, V(-1, 0.03, 0), V(0, 0.07, 1), V(0.001, 1, 0.001)].forEach((d, j) => {
      let { N, Z, D, X, Y } = project(
          d,
          L,
          h,
          j === 3 ? span * 1.48 : span,
          true,
          j === 3 ? V(0, 0.42, 0) : focus,
        ),
        light = D.clone().multiplyScalar(0.43).addScaledVector(Y, 0.7).addScaledVector(X, -0.59);
      for (let k = 0; k < Z.length; k++) {
        if (Z[k] < -10) continue;
        let a = V()
          .fromArray(N, k * 3)
          .normalize();
        let lum = clamp(93 + 122 * a.dot(light) + 13 * a.dot(D), 39, 251);
        for (let b = 0; b < 3; b++) buf[((i * h + floor(k / L)) * L * 4 + j * L + (k % L)) * 3 + b] = lum;
      }
    });
  }
  await raw(buf, L * 4, h * 3)
    .png()
    .toFile(join(output, 'clay.png'));
}
if (proof) await clay();

const mix = (a, b, t) => [lerp(a[0], b[0], t), lerp(a[1], b[1], t), lerp(a[2], b[2], t)];
const mul = (a, t) => [a[0] * t, a[1] * t, a[2] * t];
const plus = (a, b, t = 1) => [a[0] + b[0] * t, a[1] + b[1] * t, a[2] + b[2] * t];
const hash = (x, y, z) => {
  let n = Math.imul(x, 15731) ^ Math.imul(y, 789221) ^ Math.imul(z, 1376312589);
  n = Math.imul(n ^ (n >>> 16), 0x7feb352d);
  n = Math.imul(n ^ (n >>> 15), 0x846ca68b);
  return ((n ^ (n >>> 16)) >>> 0) / 4294967296;
};
function noise(x, y, z) {
  let a = floor(x),
    b = floor(y),
    c = floor(z),
    u = ss(0, 1, x - a),
    v = ss(0, 1, y - b),
    w = ss(0, 1, z - c);
  return lerp(
    lerp(lerp(hash(a, b, c), hash(a + 1, b, c), u), lerp(hash(a, b + 1, c), hash(a + 1, b + 1, c), u), v),
    lerp(
      lerp(hash(a, b, c + 1), hash(a + 1, b, c + 1), u),
      lerp(hash(a, b + 1, c + 1), hash(a + 1, b + 1, c + 1), u),
      v,
    ),
    w,
  );
}
const palette = [
  [
    [5, 12, 47],
    [2, 88, 135],
    [18, 243, 169],
    [107, 227, 255],
  ],
  [
    [22, 6, 61],
    [76, 24, 171],
    [243, 93, 190],
    [107, 177, 255],
  ],
  [
    [48, 5, 31],
    [181, 9, 42],
    [251, 103, 25],
    [244, 103, 140],
  ],
];
const gold = [255, 188, 77],
  ivory = [255, 233, 170];
// Material IDs in the depth buffer are skin (0), shell (1), eye (2),
// dew (3) and feeler (4). Shell UVs carry flute depth and growth distance.
function finish(P, N, D, id, u, v, occ, lit, grain) {
  const { x, y, z } = P,
    nd = clamp(N.dot(D)),
    nl = clamp(N.dot(sun)),
    r = D.clone().negate().reflect(N);
  const [dark, mid, bright, ice] = palette[kind],
    fres = pow(1 - nd, 3.6);
  let gloss = 0,
    col,
    shadow = ss(0, 0.85, lit);
  let f =
    noise(x * 7, y * 7, z * 7) * 0.63 +
    noise(x * 17, y * 17, z * 17) * 0.27 +
    0.1 * noise(x * 52, y * 52, z * 52);
  let fine = noise(x * 88, y * 88, z * 88);
  let reflected = ss(-0.15, 0.29, r.y + 0.06 * sin(8 * r.x));
  const key = r.dot(sun),
    shine = pow(clamp(key), 170),
    spec = pow(clamp(key), 24);
  if (id === 1) {
    let m = 9 * v + 3.7 * f + 0.16 * sin(x * 31 + f * 7) + 0.24 * u;
    let vein = pow(0.5 + 0.5 * cos(m * 13), 8);
    let glow = ss(0.06, 0.88, 0.57 + 0.31 * sin(m * 2.35) + 0.13 * sin(m * 5.67) + 0.15 * (fine - 0.5));
    let T = clamp(0.36 + 0.32 * N.y + 0.21 * f + 0.025 * grain - 0.29 * u + 0.28 * (glow - 0.5));
    col = mix(mix(dark, mid, ss(0.08, 0.59, T)), bright, ss(0.51, 1, T));
    col = mix(col, ice, 0.215 * vein + 0.12 * fres + 0.012 * grain + 0.08 * glow * (1 - u));
    let line = kind === 1 ? u : v;
    let borde = kind === 1 ? ss(0.87, 0.984, line) : ss(0.863, 0.882, line) * (1 - ss(0.93, 0.96, line));
    col = mix(col, dark, kind === 1 ? 0.64 * ss(0.57, 0.87, line) : ss(0.819, 0.869, line) * 0.86);
    col = mix(col, gold, borde * (0.66 + f * 0.32));
    if (kind !== 1) {
      let h = abs(v - 0.778 - 0.025 * sin(u * 3) - 0.018 * (f - 0.5));
      col = mix(col, ivory, (1 - ss(0.002, 0.005, h)) * 0.7);
      let dots = ss(0.76, 0.865, noise(37 * x, 38 * y, 37 * z));
      col = mix(col, ivory, dots * (1 - ss(0.013, 0.046, h)));
    }
    col = mul(col, 1 + 0.29 * nl * lit);
    gloss = 0.8;
  } else if (id === 2) {
    let s = z > 0 ? 1 : -1,
      axis = V(-0.78, 0.145, 0.73 * s).normalize();
    let eye = clamp(axis.dot(N)),
      iris = ss(0.21, 0.37, eye) * (1 - ss(0.568, 0.626, eye));
    let spoke = sin(70 * Math.atan2(N.y, N.x * 0.72 + N.z * s * 0.78));
    col = mix([14, 8, 26], mix([101, 40, 16], gold, clamp(0.49 - 0.69 * N.y + 0.18 * spoke)), iris);
    gloss = 1;
  } else if (id === 3) {
    col = mix(mix(dark, mid, 0.68), ice, ss(-0.38, -0.84, N.y) * 0.9);
    col = mix(col, [238, 253, 255], 0.48 * reflected + pow(1 - nd, 2) * 0.54);
    gloss = 1.3;
  } else if (id === 4) {
    col = mix([118, 42, 26], gold, ss(0.15, 0.72, u));
    col = mix(col, mid, ss(0.56, 0.75, u));
    col = mix(col, bright, ss(0.77, 0.94, u));
    gloss = 0.26;
  } else {
    let [X, Y, Z, a, b, c] = head;
    let face = ss(X + a + 0.02, X + 0.05, x),
      hat = ss(Y - 0.042, Y + 0.066, y + 0.018 * sin(16 * z) + 0.05 * (f - 0.5));
    let tone = clamp(0.25 + 0.53 * f + 0.083 * fine + 0.024 * grain);
    col = mix([99, 22, 27], [253, 143, 63], tone);
    let chin = face * (1 - hat);
    col = mix(col, [255, 219, 156], 0.85 * chin);
    let wave = y + 0.019 * sin(x * 14 + z * 7) + 0.064 * (f - 0.5);
    if (face < 0.9) {
      col = mix(col, [95, 31, 34], 0.58 * (1 - ss(0.059, 0.165, wave)) * (1 - face));
      col = mix(col, ivory, (1 - ss(0.001, 0.022, abs(wave - 0.144))) * 0.36 * (1 - face));
    }
    let marks = noise(x * 43, y * 43, z * 43);
    let freckles = ss(0.72, 0.8, marks) * (0.236 + 0.44 * face);
    col = mix(col, ivory, freckles);
    for (let [ex, ey, ez, rad, s] of eyes) {
      let d = sqrt((x - ex) ** 2 + (y - ey) ** 2 + (z - ez) ** 2) / rad;
      col = mix(col, [80, 22, 25], 1 - ss(1.14, 1.41, d));
      col = mix(col, [252, 190, 77], (1 - ss(0.018, 0.094, abs(d - 1.37))) * 0.82);
      for (let j = 0; j < 3; j++) {
        let d2 = sqrt((x - ex - 0.058 * j - 0.023) ** 2 + (y - ey + rad * 1.23 - j * 0.012) ** 2);
        col = mix(col, ivory, 1 - ss(0.009 - j * 0.002, 0.018 - j * 0.002, d2));
      }
    }
    let hand =
      ss(0.369, 0.5, abs(z)) *
      ss(X + (kind === 1 ? 0.81 : 0.433), X + (kind === 1 ? 0.605 : 0.26), x) *
      ss(Y - 0.16, Y + 0.051, y);
    col = mix(col, mix([125, 41, 28], [255, 179, 53], ss(Y + 0.052, Y + 0.272, y)), hand * 0.94);
    let muzzle = ss(X - a * 0.52, X - a * 0.77, x);
    let lip = Y - b * 0.388 + 0.081 * (z / c) ** 2;
    col = mix(
      col,
      [81, 28, 30],
      muzzle * (1 - ss(0.001, 0.008, abs(y - lip))) * (1 - ss(0.41, 0.55, abs(z / c))),
    );
    let nostril = ((abs(z) - c * 0.239) / 0.011) ** 2 + ((y - Y + 0.009) / 0.007) ** 2;
    col = mix(col, [94, 39, 24], muzzle * (1 - ss(0.73, 1.64, nostril)));
    col = mul(col, 1 + 0.16 * nl * lit + 0.025 * grain);
    gloss = 0.14;
  }
  let wrap = 0.68 + 0.25 * N.y + 0.34 * lit * nl + 0.12 * clamp(N.z - N.x * 0.4);
  let ao = 0.29 + 0.71 * pow(occ, 0.95);
  col = mul(col, wrap);
  col = plus(col, [63, 31, 14], clamp(-N.y) * 0.72);
  col = plus(col, [255, 194, 92], 0.47 * pow(1 - nd, 2.1) * lit * ss(-0.22, 0.68, N.dot(sun)));
  let sky = mix([51, 23, 18], [91, 142, 194], reflected);
  let horizon = 1 - ss(0.01, 0.22, abs(r.y - 0.09));
  col = plus(col, sky, gloss * (0.19 + 0.69 * fres) * (0.4 + 0.6 * occ));
  col = plus(col, [255, 225, 180], gloss * horizon * (0.054 + 0.24 * fres));
  col = plus(col, [255, 205, 137], gloss * (2.15 * shine + 0.48 * spec) * shadow);
  // Single high window for the glint in the eyes and the reflected sky in each bead.
  let win = clamp(r.dot(V(-0.63, 0.685, 0.367).normalize()));
  col = plus(
    col,
    [235, 247, 255],
    gloss * (pow(win, 35) * 0.17 + pow(win, id === 2 ? 285 : 165) * (id === 2 ? 2.8 : 1.35)),
  );
  if (id === 3) col = plus(col, ivory, 1.1 * pow(clamp(-N.y), 6));
  return mul(col, id === 3 ? 0.73 + 0.27 * occ : ao);
}
function ground(x, y, P, occ, lit, grain) {
  let v = y - 0.106 * sin(4 * x + 0.4);
  let sky = mix([99, 143, 171], [255, 226, 181], ss(-0.16, 0.316, v));
  let ridge = 0.301 + 0.057 * sin(5 * x + 0.72) + 0.038 * sin(12 * x);
  sky = mix(sky, [208, 129, 95], ss(ridge - 0.042, ridge + 0.042, y));
  let near = 0.425 + 0.08 * sin(6 * x - 1) + 0.027 * sin(x * 15 + 0.65);
  let sand = mix([254, 196, 135], [222, 140, 92], ss(0.36, 1, y));
  let taper = ss(0.4, 0.72, y),
    ripple = sin(107 * y + 9 * x + 5 * sin(7 * x + 5 * y));
  let grit = pow(clamp(grain), 7);
  sand = plus(sand, [1, 0.88, 0.72], (ripple * 5 + grain * 8 + 19 * grit) * taper);
  let shade = (1 - lit) * 0.34 + (1 - occ) * 0.74;
  for (let [px, pz] of feet) shade += 0.59 * exp(-44 * ((P.x - px) ** 2 + (P.z - pz) ** 2));
  sand = mix(sand, [69, 34, 48], clamp(shade, 0, 0.93));
  if (y > 0.525) {
    let cell = floor(x * 127),
      row = floor(y * 158),
      p = hash(cell, row, 28);
    if (p > 0.919) {
      let u = x * 127 - cell - 0.5,
        v = y * 158 - row - 0.5,
        r = 0.042 + 0.248 * pow(hash(cell, row, 36), 4),
        d = u * u + v * v;
      let h = ss(0.575, 0.77, y);
      if (d < r * r) sand = mix(sand, p > 0.96 ? ivory : [89, 32, 22], 0.52 * h);
      else if ((u - r) ** 2 + (v - r * 0.33) ** 2 < r * r * 1.09) sand = mul(sand, 1 - 0.26 * h);
    }
  }
  let c = mix(sky, sand, ss(near - 0.022, near + 0.022, y));
  return mul(c, 1 - 0.1 * ((x - 0.3) ** 2 + (y - 0.4) ** 2));
}
function shadowMap(d, n) {
  return project(d, n, n, 3.95);
}
function sample(map, x, y, z, bias) {
  const { U, A, ox, oy, D, W, Z } = map;
  let i = floor(U.x * x + U.y * y + U.z * z + ox + 0.5),
    j = floor(A.x * x + A.y * y + A.z * z + oy + 0.5);
  if (i < 0 || j < 0 || i >= W || j >= W) return -10;
  return Z[j * W + i] - D.x * x - D.y * y - D.z * z - bias;
}
const name = ['Bell', 'Fan', 'Cascade'];
async function draw(i) {
  shape(i);
  let W = final ? 3200 : 720,
    H = W * 0.75;
  let cam = i === 2 ? V(-0.361, 0.298, 1) : i === 0 ? V(-0.759, 0.356, 1) : V(-0.593, 0.286, 1);
  focus.y += i === 2 ? 0.081 : 0.108;
  focus.x -= i === 2 ? 0.048 : 0.032;
  let { Z, N, mat, uv, D, X, Y, F } = project(cam, W, H, span, true);
  let buf = Buffer.alloc(W * H * 3);
  const maps = [],
    m = final ? 32 : 7;
  for (let j = 0; j < m; j++) {
    let y = (j + 0.5) / m,
      r = sqrt(1 - y * y);
    maps.push(shadowMap(V(cos(2.4 * j) * r, y, sin(2.4 * j) * r), final ? 576 : 240));
  }
  const key = shadowMap(sun, final ? 1712 : 584),
    K = final ? 14 : 5;
  const P = V(),
    n = V();
  for (let k = 0; k < Z.length; k++) {
    let a = k % W,
      b = floor(k / W),
      x = a / W,
      y = b / H,
      g = rand() * 2 - 1;
    P.copy(focus)
      .addScaledVector(X, (a - W / 2) / F)
      .addScaledVector(Y, (H / 2 - b) / F);
    let floorZ = -P.y / D.y;
    let air = Z[k] < floorZ + D.dot(P);
    if (air) {
      P.addScaledVector(D, floorZ);
      n.set(0, 1, 0);
    } else {
      P.addScaledVector(D, Z[k] - D.dot(P));
      n.fromArray(N, 3 * k).normalize();
      if (n.dot(D) < 0) n.negate();
    }
    let occ = 0,
      w = 0,
      lit = air && y <= 0.4 ? K : 0;
    if (!air || y > 0.4) {
      for (let map of maps) {
        let weight = clamp(0.39 + 0.61 * n.dot(map.D));
        if (weight <= 0) continue;
        w += weight;
        let s = sample(map, P.x, P.y, P.z, final ? 0.006 : 0.012);
        if (s > 0) occ += weight * (1 - ss(0.19, 1.16, s)) * ss(0, 0.027, s);
      }
      let rad = air ? 0.087 : 0.016;
      for (let j = 0; j < K; j++) {
        let t = 6.283 * rand(),
          r = rad * sqrt(rand());
        let h = sample(key, P.x + r * cos(t), P.y, P.z + r * sin(t), air ? 0.021 : 0.008);
        if (h <= 0) lit++;
      }
    }
    let ao = clamp(1 - occ / (w + 0.056 * m), 0.08, 1);
    let c = air
      ? ground(x, y, P, ao, lit / K, g)
      : finish(P, n, D, mat[k], uv[2 * k], uv[2 * k + 1], ao, lit / K, g);
    for (let j = 0; j < 3; j++) {
      let l = c[j];
      buf[k * 3 + j] = clamp((l > 222 ? 222 + 33 * (1 - exp((222 - l) / 33)) : l) + g * 1.55, 0, 255);
    }
  }
  let w = final ? 1600 : W,
    h = w * 0.75;
  const svg =
    '<svg xmlns="http://www.w3.org/2000/svg" width="' +
    w +
    '" height="' +
    h +
    '" viewBox="0 0 1600 1200"><g fill="#202539"><text x="74" y="83" font-size="26" font-family="Arial" font-weight="bold" letter-spacing="5">DESERT  /  DEW CARRIER</text><text x="70" y="185" font-size="94" font-family="Baskerville, Georgia, serif">' +
    'ABC'[i] +
    '  ·  ' +
    name[i] +
    '</text></g><text x="1520" y="85" text-anchor="end" font-family="Arial" font-size="24" font-weight="bold" fill="#31313b" letter-spacing="4">KNEE HEIGHT</text></svg>';
  let file = join(output, 'ABC'[i] + '-' + name[i] + '.png');
  await raw(buf, W, H)
    .resize(w, h)
    .composite([{ input: Buffer.from(svg) }])
    .png()
    .toFile(file);
  console.log(file);
}
if (!proof) for (let i of process.argv[3] ? [Number(process.argv[3])] : [0, 1, 2]) await draw(i);
