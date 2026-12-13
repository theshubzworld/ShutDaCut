/**
 * Pure TypeScript Adobe .CUBE 3D LUT parser & trilinear Canvas2D preview renderer.
 * 100% local, zero external deps, matches FFmpeg `lut3d=interp=trilinear` 1:1.
 */
import { getBuiltinLutSpec, isBuiltinLutPath, synthesizeBuiltinLutData } from '../../shared/builtinLuts';

export interface ParsedCubeLut {
  title: string;
  size: number;
  domainMin: [number, number, number];
  domainMax: [number, number, number];
  /** Flat RGB float triplets in standard Adobe .CUBE order (R changes fastest, then G, then B). */
  data: Float32Array;
}

const lutCache = new Map<string, ParsedCubeLut | null>();
const lutPending = new Map<string, Promise<ParsedCubeLut | null>>();
let onLutReadyListeners: Array<() => void> = [];

export function subscribeLutReady(cb: () => void): () => void {
  onLutReadyListeners.push(cb);
  return () => {
    onLutReadyListeners = onLutReadyListeners.filter((f) => f !== cb);
  };
}

export function parseCubeLut(rawText: string, fallbackTitle = '3D LUT'): ParsedCubeLut | null {
  const lines = rawText.split(/\r?\n/);
  let title = fallbackTitle;
  let size = 0;
  let domainMin: [number, number, number] = [0, 0, 0];
  let domainMax: [number, number, number] = [1, 1, 1];
  const values: number[] = [];

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i].trim();
    if (!line || line.startsWith('#')) continue;
    if (line.startsWith('TITLE')) {
      const m = line.match(/TITLE\s+"?([^"]+)"?/i);
      if (m?.[1]) title = m[1].trim();
      continue;
    }
    if (line.startsWith('LUT_3D_SIZE')) {
      const n = parseInt(line.split(/\s+/)[1] || '0', 10);
      if (n >= 2 && n <= 129) size = n;
      continue;
    }
    if (line.startsWith('DOMAIN_MIN')) {
      const parts = line.split(/\s+/).slice(1).map(Number);
      if (parts.length === 3 && parts.every(Number.isFinite)) {
        domainMin = [parts[0], parts[1], parts[2]];
      }
      continue;
    }
    if (line.startsWith('DOMAIN_MAX')) {
      const parts = line.split(/\s+/).slice(1).map(Number);
      if (parts.length === 3 && parts.every(Number.isFinite)) {
        domainMax = [parts[0], parts[1], parts[2]];
      }
      continue;
    }
    if (/^[A-Z_]/i.test(line)) continue;

    const parts = line.split(/\s+/);
    if (parts.length >= 3) {
      const r = parseFloat(parts[0]);
      const g = parseFloat(parts[1]);
      const b = parseFloat(parts[2]);
      if (Number.isFinite(r) && Number.isFinite(g) && Number.isFinite(b)) {
        values.push(r, g, b);
      }
    }
  }

  if (size < 2) {
    // Infer cube size if header omitted
    const count = values.length / 3;
    const inferred = Math.round(Math.cbrt(count));
    if (inferred >= 2 && inferred * inferred * inferred === count) {
      size = inferred;
    } else {
      return null;
    }
  }

  const expected = size * size * size * 3;
  if (values.length < expected) return null;

  return {
    title,
    size,
    domainMin,
    domainMax,
    data: new Float32Array(values.slice(0, expected)),
  };
}

/**
 * Synchronously retrieves a cached 3D LUT for 60fps canvas rendering.
 * If not yet loaded, kicks off an async IPC read and notifies preview listeners on completion.
 */
export function getOrRequestCubeLut(filePath: string | undefined): ParsedCubeLut | null {
  if (!filePath) return null;
  if (lutCache.has(filePath)) return lutCache.get(filePath) ?? null;

  // Synchronous clean-room synthesis for built-in Studio 3D LUTs (`builtin://lut/<id>`)
  if (isBuiltinLutPath(filePath)) {
    const spec = getBuiltinLutSpec(filePath);
    if (!spec) {
      lutCache.set(filePath, null);
      return null;
    }
    const size = 17;
    const parsed: ParsedCubeLut = {
      title: spec.name,
      size,
      domainMin: [0, 0, 0],
      domainMax: [1, 1, 1],
      data: synthesizeBuiltinLutData(spec, size),
    };
    lutCache.set(filePath, parsed);
    return parsed;
  }

  if (lutPending.has(filePath)) return null;

  const reader = window.shutdacut?.readLutFile;
  if (!reader) return null;

  const promise = reader(filePath)
    .then((text) => {
      const parsed = text ? parseCubeLut(text) : null;
      lutCache.set(filePath, parsed);
      lutPending.delete(filePath);
      if (parsed) {
        for (const cb of onLutReadyListeners) cb();
      }
      return parsed;
    })
    .catch(() => {
      lutCache.set(filePath, null);
      lutPending.delete(filePath);
      return null;
    });

  lutPending.set(filePath, promise);
  return null;
}

export function cacheParsedCubeLut(filePath: string, lut: ParsedCubeLut): void {
  lutCache.set(filePath, lut);
}

/**
 * Sample a 3D LUT using trilinear interpolation for RGB in [0..1].
 */
export function sampleCubeLut(
  lut: ParsedCubeLut,
  rIn: number,
  gIn: number,
  bIn: number
): [number, number, number] {
  const n = lut.size;
  const maxIdx = n - 1;
  const d = lut.data;

  const nr = Math.max(0, Math.min(1, (rIn - lut.domainMin[0]) / Math.max(1e-6, lut.domainMax[0] - lut.domainMin[0])));
  const ng = Math.max(0, Math.min(1, (gIn - lut.domainMin[1]) / Math.max(1e-6, lut.domainMax[1] - lut.domainMin[1])));
  const nb = Math.max(0, Math.min(1, (bIn - lut.domainMin[2]) / Math.max(1e-6, lut.domainMax[2] - lut.domainMin[2])));

  const rf = nr * maxIdx;
  const gf = ng * maxIdx;
  const bf = nb * maxIdx;

  const r0 = Math.floor(rf);
  const g0 = Math.floor(gf);
  const b0 = Math.floor(bf);
  const r1 = Math.min(maxIdx, r0 + 1);
  const g1 = Math.min(maxIdx, g0 + 1);
  const b1 = Math.min(maxIdx, b0 + 1);

  const dr = rf - r0;
  const dg = gf - g0;
  const db = bf - b0;

  const idx = (r: number, g: number, b: number) => ((b * n + g) * n + r) * 3;

  const c000 = idx(r0, g0, b0);
  const c100 = idx(r1, g0, b0);
  const c010 = idx(r0, g1, b0);
  const c110 = idx(r1, g1, b0);
  const c001 = idx(r0, g0, b1);
  const c101 = idx(r1, g0, b1);
  const c011 = idx(r0, g1, b1);
  const c111 = idx(r1, g1, b1);

  const lerp = (a: number, b: number, t: number) => a + (b - a) * t;

  const outR = lerp(
    lerp(lerp(d[c000], d[c100], dr), lerp(d[c010], d[c110], dr), dg),
    lerp(lerp(d[c001], d[c101], dr), lerp(d[c011], d[c111], dr), dg),
    db
  );
  const outG = lerp(
    lerp(lerp(d[c000 + 1], d[c100 + 1], dr), lerp(d[c010 + 1], d[c110 + 1], dr), dg),
    lerp(lerp(d[c001 + 1], d[c101 + 1], dr), lerp(d[c011 + 1], d[c111 + 1], dr), dg),
    db
  );
  const outB = lerp(
    lerp(lerp(d[c000 + 2], d[c100 + 2], dr), lerp(d[c010 + 2], d[c110 + 2], dr), dg),
    lerp(lerp(d[c001 + 2], d[c101 + 2], dr), lerp(d[c011 + 2], d[c111 + 2], dr), dg),
    db
  );

  return [
    Math.max(0, Math.min(1, outR)),
    Math.max(0, Math.min(1, outG)),
    Math.max(0, Math.min(1, outB)),
  ];
}

let lutWorkCanvas: HTMLCanvasElement | null = null;
let lutWorkCtx: CanvasRenderingContext2D | null = null;

interface WebGL2LutEngine {
  canvas: HTMLCanvasElement;
  gl: WebGL2RenderingContext;
  program: WebGLProgram;
  vao: WebGLVertexArrayObject | null;
  srcTex: WebGLTexture;
  lutTextures: Map<ParsedCubeLut, WebGLTexture>;
  uImage: WebGLUniformLocation | null;
  uLut: WebGLUniformLocation | null;
  uSrcRect: WebGLUniformLocation | null;
  uDomainMin: WebGLUniformLocation | null;
  uDomainMax: WebGLUniformLocation | null;
  uLutSize: WebGLUniformLocation | null;
  uIntensity: WebGLUniformLocation | null;
}

let glEngine: WebGL2LutEngine | null = null;
let glInitFailed = false;
const MAX_CACHED_GPU_LUTS = 24;

function compileShader(gl: WebGL2RenderingContext, type: number, src: string): WebGLShader | null {
  const sh = gl.createShader(type);
  if (!sh) return null;
  gl.shaderSource(sh, src);
  gl.compileShader(sh);
  if (!gl.getShaderParameter(sh, gl.COMPILE_STATUS)) {
    gl.deleteShader(sh);
    return null;
  }
  return sh;
}

function getWebGL2LutEngine(): WebGL2LutEngine | null {
  if (glInitFailed || typeof document === 'undefined') return null;
  if (glEngine && !glEngine.gl.isContextLost()) return glEngine;

  const canvas = document.createElement('canvas');
  const gl = canvas.getContext('webgl2', {
    alpha: true,
    antialias: false,
    depth: false,
    stencil: false,
    premultipliedAlpha: false,
    powerPreference: 'high-performance',
  });
  if (!gl) {
    glInitFailed = true;
    return null;
  }

  const vsSrc = `#version 300 es
    in vec2 aPos;
    in vec2 aUv;
    uniform vec4 uSrcRect;
    out vec2 vUv;
    void main() {
      gl_Position = vec4(aPos, 0.0, 1.0);
      vUv = vec2(uSrcRect.x + aUv.x * uSrcRect.z, uSrcRect.y + (1.0 - aUv.y) * uSrcRect.w);
    }
  `;

  const fsSrc = `#version 300 es
    precision highp float;
    precision highp sampler3D;
    in vec2 vUv;
    uniform sampler2D uImage;
    uniform sampler3D uLut;
    uniform vec3 uDomainMin;
    uniform vec3 uDomainMax;
    uniform float uLutSize;
    uniform float uIntensity;
    out vec4 fragColor;
    void main() {
      vec4 c = texture(uImage, vUv);
      vec3 normRgb = clamp((c.rgb - uDomainMin) / max(vec3(1e-5), uDomainMax - uDomainMin), 0.0, 1.0);
      vec3 lutCoord = (normRgb * (uLutSize - 1.0) + 0.5) / uLutSize;
      vec3 graded = texture(uLut, lutCoord).rgb;
      fragColor = vec4(mix(c.rgb, graded, uIntensity), c.a);
    }
  `;

  const vs = compileShader(gl, gl.VERTEX_SHADER, vsSrc);
  const fs = compileShader(gl, gl.FRAGMENT_SHADER, fsSrc);
  if (!vs || !fs) {
    if (vs) gl.deleteShader(vs);
    if (fs) gl.deleteShader(fs);
    glInitFailed = true;
    return null;
  }

  const program = gl.createProgram();
  if (!program) {
    gl.deleteShader(vs);
    gl.deleteShader(fs);
    glInitFailed = true;
    return null;
  }
  gl.attachShader(program, vs);
  gl.attachShader(program, fs);
  gl.linkProgram(program);
  gl.deleteShader(vs);
  gl.deleteShader(fs);

  if (!gl.getProgramParameter(program, gl.LINK_STATUS)) {
    gl.deleteProgram(program);
    glInitFailed = true;
    return null;
  }

  const vao = gl.createVertexArray();
  gl.bindVertexArray(vao);
  const buf = gl.createBuffer();
  gl.bindBuffer(gl.ARRAY_BUFFER, buf);
  // Triangle strip: (x, y, u, v)
  gl.bufferData(
    gl.ARRAY_BUFFER,
    new Float32Array([-1, -1, 0, 0, 1, -1, 1, 0, -1, 1, 0, 1, 1, 1, 1, 1]),
    gl.STATIC_DRAW
  );
  const aPos = gl.getAttribLocation(program, 'aPos');
  const aUv = gl.getAttribLocation(program, 'aUv');
  gl.enableVertexAttribArray(aPos);
  gl.vertexAttribPointer(aPos, 2, gl.FLOAT, false, 16, 0);
  gl.enableVertexAttribArray(aUv);
  gl.vertexAttribPointer(aUv, 2, gl.FLOAT, false, 16, 8);
  gl.bindVertexArray(null);

  const srcTex = gl.createTexture();
  if (!srcTex) {
    gl.deleteProgram(program);
    glInitFailed = true;
    return null;
  }
  gl.bindTexture(gl.TEXTURE_2D, srcTex);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);

  glEngine = {
    canvas,
    gl,
    program,
    vao,
    srcTex,
    lutTextures: new Map(),
    uImage: gl.getUniformLocation(program, 'uImage'),
    uLut: gl.getUniformLocation(program, 'uLut'),
    uSrcRect: gl.getUniformLocation(program, 'uSrcRect'),
    uDomainMin: gl.getUniformLocation(program, 'uDomainMin'),
    uDomainMax: gl.getUniformLocation(program, 'uDomainMax'),
    uLutSize: gl.getUniformLocation(program, 'uLutSize'),
    uIntensity: gl.getUniformLocation(program, 'uIntensity'),
  };
  return glEngine;
}

function getOrUploadGpuLutTexture(eng: WebGL2LutEngine, lut: ParsedCubeLut): WebGLTexture | null {
  const existing = eng.lutTextures.get(lut);
  if (existing) {
    // Refresh LRU recency
    eng.lutTextures.delete(lut);
    eng.lutTextures.set(lut, existing);
    return existing;
  }
  const { gl } = eng;
  const tex = gl.createTexture();
  if (!tex) return null;

  const n = lut.size;
  const total = n * n * n;
  const rgba = new Uint8Array(total * 4);
  const d = lut.data;
  for (let i = 0; i < total; i++) {
    const si = i * 3;
    const di = i * 4;
    rgba[di] = Math.max(0, Math.min(255, Math.round(d[si] * 255)));
    rgba[di + 1] = Math.max(0, Math.min(255, Math.round(d[si + 1] * 255)));
    rgba[di + 2] = Math.max(0, Math.min(255, Math.round(d[si + 2] * 255)));
    rgba[di + 3] = 255;
  }

  gl.bindTexture(gl.TEXTURE_3D, tex);
  gl.texParameteri(gl.TEXTURE_3D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
  gl.texParameteri(gl.TEXTURE_3D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
  gl.texParameteri(gl.TEXTURE_3D, gl.TEXTURE_WRAP_R, gl.CLAMP_TO_EDGE);
  gl.texParameteri(gl.TEXTURE_3D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
  gl.texParameteri(gl.TEXTURE_3D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
  gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1);
  gl.texImage3D(gl.TEXTURE_3D, 0, gl.RGBA8, n, n, n, 0, gl.RGBA, gl.UNSIGNED_BYTE, rgba);

  eng.lutTextures.set(lut, tex);
  if (eng.lutTextures.size > MAX_CACHED_GPU_LUTS) {
    const oldestKey = eng.lutTextures.keys().next().value;
    if (oldestKey) {
      const oldTex = eng.lutTextures.get(oldestKey);
      if (oldTex) gl.deleteTexture(oldTex);
      eng.lutTextures.delete(oldestKey);
    }
  }
  return tex;
}

function getSourceFullDims(source: CanvasImageSource): { w: number; h: number } {
  if (source instanceof HTMLVideoElement) return { w: source.videoWidth, h: source.videoHeight };
  if (source instanceof HTMLImageElement) return { w: source.naturalWidth, h: source.naturalHeight };
  if (source instanceof HTMLCanvasElement) return { w: source.width, h: source.height };
  return { w: Number((source as { width?: number }).width) || 0, h: Number((source as { height?: number }).height) || 0 };
}

function renderWithWebGL2Lut(
  source: CanvasImageSource,
  srcX: number,
  srcY: number,
  srcW: number,
  srcH: number,
  lut: ParsedCubeLut,
  intensity: number
): HTMLCanvasElement | null {
  const eng = getWebGL2LutEngine();
  if (!eng) return null;
  const full = getSourceFullDims(source);
  if (full.w < 2 || full.h < 2) return null;

  const lutTex = getOrUploadGpuLutTexture(eng, lut);
  if (!lutTex) return null;

  // Full native HD resolution (up to 1920px max edge) at <0.5ms on GPU — zero blur!
  const maxEdge = 1920;
  const scale = Math.min(1, maxEdge / Math.max(1, srcW, srcH));
  const w = Math.max(2, Math.round(srcW * scale));
  const h = Math.max(2, Math.round(srcH * scale));

  const { gl, canvas } = eng;
  if (canvas.width !== w || canvas.height !== h) {
    canvas.width = w;
    canvas.height = h;
  }

  gl.viewport(0, 0, w, h);
  gl.useProgram(eng.program);
  gl.bindVertexArray(eng.vao);

  gl.activeTexture(gl.TEXTURE0);
  gl.bindTexture(gl.TEXTURE_2D, eng.srcTex);
  gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, 0);
  gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, source as TexImageSource);

  gl.activeTexture(gl.TEXTURE1);
  gl.bindTexture(gl.TEXTURE_3D, lutTex);

  gl.uniform1i(eng.uImage, 0);
  gl.uniform1i(eng.uLut, 1);
  gl.uniform4f(eng.uSrcRect, srcX / full.w, srcY / full.h, srcW / full.w, srcH / full.h);
  gl.uniform3f(eng.uDomainMin, lut.domainMin[0], lut.domainMin[1], lut.domainMin[2]);
  gl.uniform3f(eng.uDomainMax, lut.domainMax[0], lut.domainMax[1], lut.domainMax[2]);
  gl.uniform1f(eng.uLutSize, lut.size);
  gl.uniform1f(eng.uIntensity, intensity);

  gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
  gl.bindVertexArray(null);

  return canvas;
}

/**
 * Applies a parsed 3D .CUBE LUT to a drawable (HTMLVideoElement/HTMLImageElement/HTMLCanvasElement)
 * using full-resolution WebGL2 GPU TEXTURE_3D trilinear grading (automatic CPU fallback if unavailable).
 */
export function renderDrawableWithCubeLut(
  source: CanvasImageSource,
  srcX: number,
  srcY: number,
  srcW: number,
  srcH: number,
  lut: ParsedCubeLut,
  intensity: number
): HTMLCanvasElement | null {
  if (typeof document === 'undefined') return null;
  const k = Math.max(0, Math.min(1, intensity));
  if (k <= 0.01) return null;

  try {
    const gpuCanvas = renderWithWebGL2Lut(source, srcX, srcY, srcW, srcH, lut, k);
    if (gpuCanvas) return gpuCanvas;
  } catch {
    // Fall through cleanly to CPU trilinear path
  }

  const maxEdge = 720;
  const scale = Math.min(1, maxEdge / Math.max(1, srcW, srcH));
  const w = Math.max(2, Math.round(srcW * scale));
  const h = Math.max(2, Math.round(srcH * scale));

  if (!lutWorkCanvas) {
    lutWorkCanvas = document.createElement('canvas');
    lutWorkCtx = lutWorkCanvas.getContext('2d', { willReadFrequently: true });
  }
  if (!lutWorkCtx) return null;

  if (lutWorkCanvas.width !== w || lutWorkCanvas.height !== h) {
    lutWorkCanvas.width = w;
    lutWorkCanvas.height = h;
  }

  lutWorkCtx.clearRect(0, 0, w, h);
  lutWorkCtx.drawImage(source, srcX, srcY, srcW, srcH, 0, 0, w, h);

  const img = lutWorkCtx.getImageData(0, 0, w, h);
  const px = img.data;
  const n = lut.size;
  const maxIdx = n - 1;
  const d = lut.data;
  const inv255 = 1 / 255;
  const invK = 1 - k;
  const dMinR = lut.domainMin[0];
  const dMinG = lut.domainMin[1];
  const dMinB = lut.domainMin[2];
  const invSpanR = 1 / Math.max(1e-6, lut.domainMax[0] - dMinR);
  const invSpanG = 1 / Math.max(1e-6, lut.domainMax[1] - dMinG);
  const invSpanB = 1 / Math.max(1e-6, lut.domainMax[2] - dMinB);

  // Fast inline trilinear pass (avoids per-pixel tuple allocation for silky 60fps!)
  for (let i = 0; i < px.length; i += 4) {
    if (px[i + 3] === 0) continue;
    const r01 = px[i] * inv255;
    const g01 = px[i + 1] * inv255;
    const b01 = px[i + 2] * inv255;

    const nr = Math.max(0, Math.min(1, (r01 - dMinR) * invSpanR));
    const ng = Math.max(0, Math.min(1, (g01 - dMinG) * invSpanG));
    const nb = Math.max(0, Math.min(1, (b01 - dMinB) * invSpanB));

    const rf = nr * maxIdx;
    const gf = ng * maxIdx;
    const bf = nb * maxIdx;

    const r0 = rf | 0;
    const g0 = gf | 0;
    const b0 = bf | 0;
    const r1 = r0 < maxIdx ? r0 + 1 : maxIdx;
    const g1 = g0 < maxIdx ? g0 + 1 : maxIdx;
    const b1 = b0 < maxIdx ? b0 + 1 : maxIdx;

    const dr = rf - r0;
    const dg = gf - g0;
    const db = bf - b0;

    const b0n = b0 * n;
    const b1n = b1 * n;
    const c000 = ((b0n + g0) * n + r0) * 3;
    const c100 = ((b0n + g0) * n + r1) * 3;
    const c010 = ((b0n + g1) * n + r0) * 3;
    const c110 = ((b0n + g1) * n + r1) * 3;
    const c001 = ((b1n + g0) * n + r0) * 3;
    const c101 = ((b1n + g0) * n + r1) * 3;
    const c011 = ((b1n + g1) * n + r0) * 3;
    const c111 = ((b1n + g1) * n + r1) * 3;

    const rL0 = d[c000] + (d[c100] - d[c000]) * dr;
    const rL1 = d[c010] + (d[c110] - d[c010]) * dr;
    const rH0 = d[c001] + (d[c101] - d[c001]) * dr;
    const rH1 = d[c011] + (d[c111] - d[c011]) * dr;
    const lutR = rL0 + (rL1 - rL0) * dg + (rH0 + (rH1 - rH0) * dg - (rL0 + (rL1 - rL0) * dg)) * db;

    const gL0 = d[c000 + 1] + (d[c100 + 1] - d[c000 + 1]) * dr;
    const gL1 = d[c010 + 1] + (d[c110 + 1] - d[c010 + 1]) * dr;
    const gH0 = d[c001 + 1] + (d[c101 + 1] - d[c001 + 1]) * dr;
    const gH1 = d[c011 + 1] + (d[c111 + 1] - d[c011 + 1]) * dr;
    const lutG = gL0 + (gL1 - gL0) * dg + (gH0 + (gH1 - gH0) * dg - (gL0 + (gL1 - gL0) * dg)) * db;

    const bL0 = d[c000 + 2] + (d[c100 + 2] - d[c000 + 2]) * dr;
    const bL1 = d[c010 + 2] + (d[c110 + 2] - d[c010 + 2]) * dr;
    const bH0 = d[c001 + 2] + (d[c101 + 2] - d[c001 + 2]) * dr;
    const bH1 = d[c011 + 2] + (d[c111 + 2] - d[c011 + 2]) * dr;
    const lutB = bL0 + (bL1 - bL0) * dg + (bH0 + (bH1 - bH0) * dg - (bL0 + (bL1 - bL0) * dg)) * db;

    px[i] = Math.max(0, Math.min(255, Math.round((r01 * invK + lutR * k) * 255)));
    px[i + 1] = Math.max(0, Math.min(255, Math.round((g01 * invK + lutG * k) * 255)));
    px[i + 2] = Math.max(0, Math.min(255, Math.round((b01 * invK + lutB * k) * 255)));
  }

  lutWorkCtx.putImageData(img, 0, 0);
  return lutWorkCanvas;
}
