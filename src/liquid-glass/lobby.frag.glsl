#version 300 es
// Adapted from our Apache-2.0-derived Regular material. See NOTICE.md.
precision highp float;
uniform sampler2D scene, frost;
uniform vec2 pixels, points;
uniform vec4 box, faceTransfer;
uniform vec2 panelTransfer;
uniform vec3 edgeStrength;
uniform float inkResponse;
uniform float radius, dark, panel, opacity, pressed, veil;
out vec4 color;
void main() {
  if (veil > 0.0) {
    color = vec4(vec3(2.0,8.0,14.0)*veil/255.0,veil);
    return;
  }
  vec2 uv = gl_FragCoord.xy / pixels;
  vec2 local = vec2(uv.x, 1.0 - uv.y) * points - box.xy;
  vec2 q = abs(local) - box.zw + radius;
  float maxQ = max(q.x, q.y);
  // Skip length(outer) sqrt() and outer/outerLen divide on interior pixels (~90% of card/button area).
  vec2 outer = vec2(0.0);
  float outerLen = 0.0;
  float dist = maxQ - radius;
  if (maxQ > 0.0) {
    outer = max(q, 0.0);
    outerLen = length(outer);
    dist = outerLen - radius;
  }
  float pxPerPt = pixels.x / points.x;
  float coverage = clamp(.5 - dist * pxPerPt, 0.0, 1.0);
  vec2 n = (outerLen > .001 ? outer / outerLen : (q.x > q.y ? vec2(1,0) : vec2(0,1))) * sign(local);
  // Skip full-res scene fetch, luma, hairline, and halo on fully covered interior pixels (~90% of surface).
  float transmission = 1.0;
  if (coverage < 1.0) {
    float extD = max(dist, 0.0);
    float edge = clamp((.5 - extD) * pxPerPt + .5, 0.0, 1.0);
    float hairTerm = 0.0;
    if (edge > 0.001 && edgeStrength.y > 0.001) {
      vec3 original = texture(scene, uv).rgb;
      float l = dot(original, vec3(.2126,.7152,.0722));
      float lOver = max(l - .5, 0.0);
      float hair = .90 - .59*l + dark * (lOver * lOver) * 1.22 / max(l,.001);
      hairTerm = min(1.0, edge*hair*(1.0-n.y*n.y*mix(.69,1.0,dark))*edgeStrength.y);
    }
    float halo = .014 * max((n.y+.2)*(1.0/1.2),0.0) * clamp(1.0-extD*(1.0/14.0),0.0,1.0);
    transmission = (1.0-halo) * (1.0-hairTerm);
  }
  vec3 surface = vec3(0);
  if (coverage > 0.0) {
    float r = max(1.0, mix(min(box.z, box.w), radius, panel));
    float depth = max(-dist,0.0), small = clamp((30.0-r)*(1.0/6.0),0.0,1.0);
    float reach = r * mix(.767, 1.4, small);
    // Skip refraction pow() and UV offset inside flat card interiors where depth >= reach (shift == 0).
    vec2 detailUv = uv;
    if (depth < reach) {
      float absNy = abs(n.y);
      float shift = r * mix(.743,.832+absNy*.044,small)
        * pow(clamp(1.0-depth/reach,0.0,1.0),mix(4.28,8.75-absNy*.34,small));
      detailUv = uv - vec2(n.x,-n.y)*shift/points;
    }
    vec3 detail = texture(scene, detailUv).rgb;
    vec4 blurred = texture(frost,uv);
    vec3 wide = blurred.rgb, delta = detail-wide;
    vec3 body = wide + delta*.275 + abs(delta)*mix(.22,-.22,dark);
    float y = dot(body,vec3(.2126,.7152,.0722));
    float tone = faceTransfer.x*y*y+faceTransfer.y*y+faceTransfer.z;
    vec3 gain = mix(vec3(.988,.952,.979)+y*vec3(-.076,.028,-.045),
      vec3(1.317,1.256,1.314)+y*vec3(-.427,-.351,-.429),dark);
    // Guard both rim exp() calls and perimeter terms outside the 35 pt border band.
    float rim = 0.0;
    if (depth < 35.0 && edgeStrength.x > 0.001) {
      float pole = n.y*n.y, pole2 = pole*pole;
      if (pole < 0.999) rim += exp(-.2*depth)*(1.0-pole)*mix(.0007-.028*tone,.0031-.0344*tone,dark);
      if (depth < 18.5 && pole2 > 0.001) rim += exp(-.5*depth)*pole2*mix(.101-.0911*tone,.0909-.0779*tone,dark);
      if (depth < 1.2) {
        float narrow = max(1.0-depth*(1.0/1.17),0.0);
        rim += narrow*pole*mix(.1225-.0184*tone,.1478-.069*tone,dark)
          + narrow*(pole2*pole2)*mix(.0442-.087*tone,.019+.0065*tone,dark)
          + max(1.0-depth*(1.0/.48),0.0)*mix(-.1476+.0954*tone,-.0743+.0941*tone,dark);
      }
    }
    vec3 face = clamp(vec3(tone+rim*edgeStrength.x)+(body-y)*gain*faceTransfer.w,0.0,1.0);
    if (pressed > 0.001) face = mix(face, vec3(1), pressed*edgeStrength.z);
    // Match the gameplay white-ink transfer, leaving the outer rim intact.
    // Skip all 9 sRGB pow() calls on perimeter pixels (depth <= 1) or zero inkResponse,
    // and deduplicate EOTF when backdrop brightness is steady (~95% of frames).
    float inkBlend = inkResponse * clamp(depth - 1.0, 0.0, 1.0);
    if (inkBlend > 0.001) {
      float current = dot(wide, vec3(.2126,.7152,.0722));
      float deltaExp = blurred.a - current;
      float limit = .135;
      if (abs(deltaExp) < 1e-4) {
        vec3 linear = mix(pow((face+.055)*(1.0/1.055),vec3(2.4)),face*(1.0/12.92),lessThanEqual(face,vec3(.04045)));
        float luminance = dot(linear, vec3(.2126,.7152,.0722));
        if (luminance > limit) {
          linear *= limit/luminance;
          vec3 safe = mix(1.055*pow(linear,vec3(1./2.4))-.055,12.92*linear,lessThanEqual(linear,vec3(.0031308)));
          face = mix(face,safe,inkBlend);
        }
      } else {
        float slope = (blurred.a+current)*faceTransfer.x+faceTransfer.y;
        vec3 adapted = clamp(face+deltaExp*slope,0.,1.);
        vec3 exposure = mix(pow((adapted+.055)*(1.0/1.055),vec3(2.4)),adapted*(1.0/12.92),lessThanEqual(adapted,vec3(.04045)));
        float luminance = dot(exposure, vec3(.2126,.7152,.0722));
        if (luminance > limit) {
          vec3 linear = mix(pow((face+.055)*(1.0/1.055),vec3(2.4)),face*(1.0/12.92),lessThanEqual(face,vec3(.04045))) * (limit/luminance);
          vec3 safe = mix(1.055*pow(linear,vec3(1./2.4))-.055,12.92*linear,lessThanEqual(linear,vec3(.0031308)));
          face = mix(face,safe,inkBlend);
        }
      }
    }
    surface = face*coverage;
  }
  color = opacity * vec4(surface,1.0-(1.0-coverage)*transmission);
}
