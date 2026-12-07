/* GLSL for the second-generation renderer.

   Atoms are ray-traced sphere impostors: one camera-facing quad per atom, and the
   fragment shader intersects the view ray with the exact sphere, writes its true
   depth and shades the true normal. Bonds are cylinders built on the GPU from their
   two end points. Both share one physically based shading function: GGX specular,
   Lambert diffuse, two lights and image-based lighting from a prefiltered studio
   environment. Lighting is defined in world space, so it stays put in VR. */

/* ---------------------------------------------------------------- shading */
const SHADING = /* glsl */`
uniform vec3 uKeyDir;       // world space, towards the light
uniform vec3 uKeyColor;
uniform vec3 uFillDir;
uniform vec3 uFillColor;
uniform vec3 uSky;
uniform vec3 uGround;
uniform float uEnvIntensity;
uniform float uRim;         // in-shader silhouette darkening, for when there is no post-processing
uniform vec3 uFogColor;
uniform vec2 uFog;          // start, end distance in view units; end <= start disables
uniform float uFogAmount;
#ifdef USE_ENV
uniform sampler2D envMap;
#endif

float D_GGX(float NoH, float a){
  float a2 = a * a;
  float d = NoH * NoH * (a2 - 1.0) + 1.0;
  return a2 / (PI * d * d);
}
float V_SmithCorrelated(float NoV, float NoL, float a){
  float a2 = a * a;
  float gv = NoL * sqrt(NoV * NoV * (1.0 - a2) + a2);
  float gl = NoV * sqrt(NoL * NoL * (1.0 - a2) + a2);
  return 0.5 / max(gv + gl, 1e-5);
}
vec2 envBRDFApprox(float rough, float NoV){
  const vec4 c0 = vec4(-1.0, -0.0275, -0.572, 0.022);
  const vec4 c1 = vec4(1.0, 0.0425, 1.04, -0.04);
  vec4 r = rough * c0 + c1;
  float a004 = min(r.x * r.x, exp2(-9.28 * NoV)) * r.x + r.y;
  return vec2(-1.04, 1.04) * a004 + r.zw;
}
vec3 directLight(vec3 L, vec3 color, vec3 N, vec3 V, vec3 diffuse, vec3 f0, float a){
  float NoL = max(dot(N, L), 0.0);
  if (NoL <= 0.0) return vec3(0.0);
  vec3 H = normalize(L + V);
  float NoH = max(dot(N, H), 0.0), VoH = max(dot(V, H), 0.0), NoV = max(dot(N, V), 1e-4);
  vec3 F = f0 + (1.0 - f0) * pow(1.0 - VoH, 5.0);
  vec3 spec = F * D_GGX(NoH, a) * V_SmithCorrelated(NoV, NoL, a);
  return color * NoL * (diffuse * (1.0 - F) + PI * spec);
}
/* N, V in view space; occlusion 0..1 */
vec3 shade(vec3 albedo, float metal, float rough, vec3 N, vec3 V, float occlusion){
  rough = clamp(rough, 0.05, 1.0);
  float a = rough * rough;
  vec3 f0 = mix(vec3(0.04), albedo, metal);
  vec3 diffuse = albedo * (1.0 - metal);
  mat3 viewRot = mat3(viewMatrix);
  vec3 col = directLight(normalize(viewRot * uKeyDir), uKeyColor, N, V, diffuse, f0, a)
           + directLight(normalize(viewRot * uFillDir), uFillColor, N, V, diffuse, f0, a);
  vec3 Nw = transpose(viewRot) * N;                      // view rotation is orthonormal
  vec3 Rw = transpose(viewRot) * reflect(-V, N);
  float NoV = max(dot(N, V), 1e-4);
  #ifdef USE_ENV
    vec3 irradiance = textureCubeUV(envMap, Nw, 1.0).rgb;
    vec3 radiance = textureCubeUV(envMap, Rw, rough).rgb;
  #else
    vec3 irradiance = mix(uGround, uSky, 0.5 + 0.5 * Nw.y);
    vec3 radiance = mix(uGround, uSky, 0.5 + 0.5 * Rw.y);
  #endif
  vec2 dfg = envBRDFApprox(rough, NoV);
  col += (diffuse * irradiance + radiance * (f0 * dfg.x + dfg.y)) * uEnvIntensity * occlusion;
  col *= mix(1.0, 0.35 + 0.65 * smoothstep(0.0, 0.45, NoV), uRim);
  return col;
}
vec3 fogged(vec3 col, float dist){
  if (uFog.y <= uFog.x) return col;
  return mix(col, uFogColor, uFogAmount * smoothstep(uFog.x, uFog.y, dist));
}
`;

/* ---------------------------------------------------------------- atoms */
export const atomVertex = /* glsl */`
attribute vec3 aCenter;
attribute float aRadius;
attribute vec3 aColor;
attribute vec2 aMat;        // metalness, roughness
attribute float aAO;        // per-atom openness, 1 = fully exposed
uniform float uAtomAO;
varying vec3 vCenter;
varying float vRadius;
varying vec3 vPos;
varying vec3 vColor;
varying vec2 vMat;
varying float vOcc;
void main(){
  vec3 C = (modelViewMatrix * vec4(aCenter, 1.0)).xyz;
  float r = aRadius * length(modelMatrix[0].xyz);
  float d = length(C);
  vec3 dir = C / max(d, 1e-6);
  vec3 up = abs(dir.y) < 0.99 ? vec3(0.0, 1.0, 0.0) : vec3(1.0, 0.0, 0.0);
  vec3 right = normalize(cross(dir, up));                // screen-right when looking along dir
  up = cross(right, dir);                                // so the quad winds counter-clockwise, facing the eye
  // the sphere's silhouette cone cut by the plane through its centre: exact cover
  float k = d > r * 1.02 ? d / sqrt(d * d - r * r) : 6.0;
  vec3 P = C + (right * position.x + up * position.y) * r * k * 1.02;
  vCenter = C; vRadius = r; vPos = P;
  vColor = aColor; vMat = aMat; vOcc = mix(1.0, aAO, uAtomAO);
  gl_Position = projectionMatrix * vec4(P, 1.0);
}
`;

export const atomFragment = /* glsl */`
#include <common>
#include <cube_uv_reflection_fragment>
${SHADING}
uniform mat4 projectionMatrix;                            // three declares it for the vertex stage only
varying vec3 vCenter;
varying float vRadius;
varying vec3 vPos;
varying vec3 vColor;
varying vec2 vMat;
varying float vOcc;
void main(){
  vec3 D = normalize(vPos);
  float b = dot(D, vCenter);
  float disc = b * b - (dot(vCenter, vCenter) - vRadius * vRadius);
  float coverage = clamp(disc / max(fwidth(disc), 1e-20) + 0.5, 0.0, 1.0);   // about one pixel of soft edge
  if (coverage <= 0.0) discard;
  float t = b - sqrt(max(disc, 0.0));
  if (t <= 0.0) discard;                                  // the eye is inside this atom
  vec3 P = D * t;
  vec3 N = normalize(P - vCenter);
  vec4 clip = projectionMatrix * vec4(P, 1.0);
  gl_FragDepth = 0.5 * clip.z / clip.w + 0.5;
  vec3 col = shade(vColor, vMat.x, vMat.y, N, -D, vOcc);
  gl_FragColor = vec4(fogged(col, t), coverage);
  #include <tonemapping_fragment>
  #include <colorspace_fragment>
}
`;

/* ---------------------------------------------------------------- bonds */
export const bondVertex = /* glsl */`
attribute vec3 aStart;
attribute vec3 aEnd;
attribute vec3 aColor;
attribute float aOcc;
uniform float uBondRadius;
uniform float uAtomAO;
varying vec3 vNormal;
varying vec3 vView;
varying vec3 vColor;
varying float vOcc;
void main(){
  vec3 axis = aEnd - aStart;
  float len = length(axis);
  vec3 ay = axis / max(len, 1e-6);
  vec3 t = abs(ay.y) < 0.99 ? vec3(0.0, 1.0, 0.0) : vec3(1.0, 0.0, 0.0);
  vec3 ax = normalize(cross(t, ay));
  vec3 az = cross(ay, ax);
  vec3 local = aStart + ay * (position.y * len) + (ax * position.x + az * position.z) * uBondRadius;
  vec4 mv = modelViewMatrix * vec4(local, 1.0);
  vNormal = normalize(mat3(modelViewMatrix) * (ax * normal.x + az * normal.z));
  vView = -mv.xyz;
  vColor = aColor;
  vOcc = mix(1.0, aOcc, uAtomAO);
  gl_Position = projectionMatrix * mv;
}
`;

export const bondFragment = /* glsl */`
#include <common>
#include <cube_uv_reflection_fragment>
${SHADING}
uniform vec2 uBondMat;
varying vec3 vNormal;
varying vec3 vView;
varying vec3 vColor;
varying float vOcc;
void main(){
  vec3 V = normalize(vView);
  vec3 N = normalize(vNormal);
  if (dot(N, V) < 0.0) N = -N;
  vec3 col = shade(vColor, uBondMat.x, uBondMat.y, N, V, vOcc);
  gl_FragColor = vec4(fogged(col, length(vView)), 1.0);
  #include <tonemapping_fragment>
  #include <colorspace_fragment>
}
`;

/* ---------------------------------------------------------------- post-processing */
export const fullscreenVertex = /* glsl */`
varying vec2 vUv;
void main(){ vUv = uv; gl_Position = vec4(position.xy, 0.0, 1.0); }
`;

/* screen-space ambient occlusion from the depth buffer alone, so it works on impostors */
export const ssaoFragment = /* glsl */`
uniform sampler2D tDepth;
uniform mat4 uProj;
uniform mat4 uInvProj;
uniform vec2 uTexel;
uniform float uRadius;
uniform float uBias;
uniform float uPower;
uniform vec3 uKernel[KERNEL];
varying vec2 vUv;
vec3 viewPos(vec2 uv){
  float d = texture2D(tDepth, uv).x;
  vec4 p = uInvProj * vec4(vec3(uv, d) * 2.0 - 1.0, 1.0);
  return p.xyz / p.w;
}
void main(){
  float d = texture2D(tDepth, vUv).x;
  if (d >= 1.0) { gl_FragColor = vec4(1.0); return; }
  vec3 P = viewPos(vUv);
  vec3 pr = viewPos(vUv + vec2(uTexel.x, 0.0)), pl = viewPos(vUv - vec2(uTexel.x, 0.0));
  vec3 pu = viewPos(vUv + vec2(0.0, uTexel.y)), pd = viewPos(vUv - vec2(0.0, uTexel.y));
  vec3 dx = abs(pr.z - P.z) < abs(P.z - pl.z) ? pr - P : P - pl;   // the side without an edge
  vec3 dy = abs(pu.z - P.z) < abs(P.z - pd.z) ? pu - P : P - pd;
  vec3 N = normalize(cross(dx, dy));
  float ang = 6.2831853 * fract(52.9829189 * fract(dot(gl_FragCoord.xy, vec2(0.06711056, 0.00583715))));
  vec3 rnd = vec3(cos(ang), sin(ang), 0.0);
  vec3 T = normalize(rnd - N * dot(rnd, N));
  mat3 TBN = mat3(T, cross(N, T), N);
  float occ = 0.0;
  for (int i = 0; i < KERNEL; i++){
    vec3 S = P + TBN * uKernel[i] * uRadius;
    vec4 o = uProj * vec4(S, 1.0);
    vec2 suv = o.xy / o.w * 0.5 + 0.5;
    if (suv.x < 0.0 || suv.y < 0.0 || suv.x > 1.0 || suv.y > 1.0) continue;
    float sz = viewPos(suv).z;
    float range = smoothstep(0.0, 1.0, uRadius / max(abs(P.z - sz), 1e-6));
    occ += (sz >= S.z + uBias ? 1.0 : 0.0) * range;
  }
  gl_FragColor = vec4(vec3(pow(clamp(1.0 - occ / float(KERNEL), 0.0, 1.0), uPower)), 1.0);
}
`;

/* separable blur that stops at depth edges, so occlusion does not leak across atoms */
export const blurFragment = /* glsl */`
#include <packing>
uniform sampler2D tAO;
uniform sampler2D tDepth;
uniform vec2 uDir;
uniform float uNear;
uniform float uFar;
varying vec2 vUv;
float vz(vec2 uv){ return -perspectiveDepthToViewZ(texture2D(tDepth, uv).x, uNear, uFar); }
void main(){
  float zc = vz(vUv);
  float sum = 0.0, wsum = 0.0;
  for (int i = -4; i <= 4; i++){
    vec2 uv = vUv + uDir * float(i);
    float w = exp(-float(i * i) / 8.0) * exp(-abs(vz(uv) - zc) / max(zc * 0.02, 1e-4));
    sum += texture2D(tAO, uv).r * w;
    wsum += w;
  }
  gl_FragColor = vec4(vec3(sum / max(wsum, 1e-6)), 1.0);
}
`;

/* occlusion, depth-edge outlines, then tone mapping and sRGB for the screen */
export const compositeFragment = /* glsl */`
#include <packing>
uniform sampler2D tColor;
uniform sampler2D tDepth;
uniform sampler2D tAO;
uniform vec2 uTexel;
uniform float uNear;
uniform float uFar;
uniform float uAO;
uniform float uOutline;
uniform vec3 uOutlineColor;
varying vec2 vUv;
float vz(vec2 uv){ return -perspectiveDepthToViewZ(texture2D(tDepth, uv).x, uNear, uFar); }
void main(){
  vec3 col = texture2D(tColor, vUv).rgb;
  float d = texture2D(tDepth, vUv).x;
  if (d < 1.0){
    col *= mix(1.0, texture2D(tAO, vUv).r, uAO);
    float zc = vz(vUv), e = 0.0;
    for (int i = 0; i < 4; i++){
      vec2 o = i == 0 ? vec2(1.0, 0.0) : i == 1 ? vec2(-1.0, 0.0) : i == 2 ? vec2(0.0, 1.0) : vec2(0.0, -1.0);
      e = max(e, (vz(vUv + o * uTexel * 1.5) - zc) / zc);
    }
    col = mix(col, uOutlineColor, uOutline * smoothstep(0.015, 0.06, e));
  }
  gl_FragColor = vec4(col, 1.0);
  #include <tonemapping_fragment>
  #include <colorspace_fragment>
}
`;

/* Khronos PBR Neutral: keeps hue and saturation of the material colours, which is what
   a scientific picture needs; installed as three's "custom" tone mapping */
export const neutralToneMapping = /* glsl */`
vec3 CustomToneMapping( vec3 color ) {
  color *= toneMappingExposure;
  const float startCompression = 0.8 - 0.04;
  const float desaturation = 0.15;
  float x = min(color.r, min(color.g, color.b));
  float offset = x < 0.08 ? x - 6.25 * x * x : 0.04;
  color -= offset;
  float peak = max(color.r, max(color.g, color.b));
  if (peak < startCompression) return color;
  float d = 1.0 - startCompression;
  float newPeak = 1.0 - d * d / (peak + d - startCompression);
  color *= newPeak / peak;
  float g = 1.0 - 1.0 / (desaturation * (peak - newPeak) + 1.0);
  return mix(color, vec3(newPeak), g);
}`;
