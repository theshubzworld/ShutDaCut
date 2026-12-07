import type { ClipChromaKey } from '../../shared/types';

/**
 * Full-resolution WebGL2 GPU Chroma Key (Green/Blue Screen + Spill Suppression) & Luma Key shader.
 * Renders at 60fps directly from HTMLVideoElement / HTMLImageElement / HTMLCanvasElement
 * with automatic CPU fallback if WebGL2 is unavailable.
 */

interface KeyGlRuntime {
  canvas: HTMLCanvasElement;
  gl: WebGL2RenderingContext;
  program: WebGLProgram;
  srcTex: WebGLTexture;
  vao: WebGLVertexArrayObject;
  uMode: WebGLUniformLocation | null;
  uKeyRgb: WebGLUniformLocation | null;
  uSim: WebGLUniformLocation | null;
  uSmooth: WebGLUniformLocation | null;
  uSpill: WebGLUniformLocation | null;
}

let runtime: KeyGlRuntime | null = null;
let webglDisabled = false;
let cpuCanvas: HTMLCanvasElement | null = null;

function parseHexRgb(hex: string): [number, number, number] {
  const clean = (hex || '#00D146').replace('#', '').trim();
  if (clean.length === 6) {
    return [
      parseInt(clean.slice(0, 2), 16) / 255,
      parseInt(clean.slice(2, 4), 16) / 255,
      parseInt(clean.slice(4, 6), 16) / 255,
    ];
  }
  return [0, 0.82, 0.27];
}

function getKeyGlRuntime(): KeyGlRuntime | null {
  if (webglDisabled) return null;
  if (runtime) return runtime;
  try {
    const canvas = document.createElement('canvas');
    const gl = canvas.getContext('webgl2', {
      alpha: true,
      premultipliedAlpha: false,
      antialias: false,
      preserveDrawingBuffer: true,
    });
    if (!gl) {
      webglDisabled = true;
      return null;
    }

    const vsSrc = `#version 300 es
      in vec2 aPos;
      out vec2 vUv;
      void main() {
        vUv = vec2(aPos.x * 0.5 + 0.5, 1.0 - (aPos.y * 0.5 + 0.5));
        gl_Position = vec4(aPos, 0.0, 1.0);
      }
    `;

    const fsSrc = `#version 300 es
      precision highp float;
      in vec2 vUv;
      out vec4 fragColor;
      uniform sampler2D uSrc;
      uniform int uMode; // 0 = chroma, 1 = luma_dark, 2 = luma_light
      uniform vec3 uKeyRgb;
      uniform float uSim;
      uniform float uSmooth;
      uniform float uSpill;

      vec2 rgbToCbCr(vec3 c) {
        float cb = -0.168736 * c.r - 0.331264 * c.g + 0.5 * c.b;
        float cr =  0.5 * c.r - 0.418688 * c.g - 0.081312 * c.b;
        return vec2(cb, cr);
      }

      void main() {
        vec4 px = texture(uSrc, vUv);
        vec3 rgb = px.rgb;
        float a = px.a;

        if (uMode == 0) {
          // YCbCr chroma-distance key (matches FFmpeg chromakey closely!)
          float dist = distance(rgbToCbCr(rgb), rgbToCbCr(uKeyRgb));
          float edge0 = max(0.005, uSim * 0.65);
          float edge1 = edge0 + max(0.01, uSmooth * 0.65);
          float mask = smoothstep(edge0, edge1, dist);
          a *= mask;

          // Green / Blue spill suppression on semi-transparent edges
          if (uSpill > 0.01) {
            if (uKeyRgb.g >= uKeyRgb.r && uKeyRgb.g >= uKeyRgb.b) {
              float maxRB = max(rgb.r, rgb.b);
              if (rgb.g > maxRB) {
                rgb.g = mix(rgb.g, maxRB, uSpill * 0.85);
              }
            } else if (uKeyRgb.b >= uKeyRgb.r && uKeyRgb.b >= uKeyRgb.g) {
              float maxRG = max(rgb.r, rgb.g);
              if (rgb.b > maxRG) {
                rgb.b = mix(rgb.b, maxRG, uSpill * 0.85);
              }
            }
          }
        } else if (uMode == 1) {
          // Luma Key Dark (remove black background cleanly)
          float luma = dot(rgb, vec3(0.299, 0.587, 0.114));
          float edge0 = max(0.005, uSim);
          float edge1 = edge0 + max(0.015, uSmooth);
          a *= smoothstep(edge0, edge1, luma);
        } else {
          // Luma Key Light (remove white background cleanly)
          float luma = dot(rgb, vec3(0.299, 0.587, 0.114));
          float inv = 1.0 - luma;
          float edge0 = max(0.005, uSim);
          float edge1 = edge0 + max(0.015, uSmooth);
          a *= smoothstep(edge0, edge1, inv);
        }

        fragColor = vec4(rgb, a);
      }
    `;

    const compile = (type: number, src: string) => {
      const sh = gl.createShader(type)!;
      gl.shaderSource(sh, src);
      gl.compileShader(sh);
      if (!gl.getShaderParameter(sh, gl.COMPILE_STATUS)) {
        throw new Error(gl.getShaderInfoLog(sh) || 'Chroma shader compile failed');
      }
      return sh;
    };

    const vs = compile(gl.VERTEX_SHADER, vsSrc);
    const fs = compile(gl.FRAGMENT_SHADER, fsSrc);
    const program = gl.createProgram()!;
    gl.attachShader(program, vs);
    gl.attachShader(program, fs);
    gl.linkProgram(program);
    if (!gl.getProgramParameter(program, gl.LINK_STATUS)) {
      throw new Error(gl.getProgramInfoLog(program) || 'Chroma program link failed');
    }

    const vao = gl.createVertexArray()!;
    gl.bindVertexArray(vao);
    const buf = gl.createBuffer()!;
    gl.bindBuffer(gl.ARRAY_BUFFER, buf);
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 1, -1, -1, 1, 1, 1]), gl.STATIC_DRAW);
    const loc = gl.getAttribLocation(program, 'aPos');
    gl.enableVertexAttribArray(loc);
    gl.vertexAttribPointer(loc, 2, gl.FLOAT, false, 0, 0);

    const srcTex = gl.createTexture()!;
    gl.bindTexture(gl.TEXTURE_2D, srcTex);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);

    runtime = {
      canvas,
      gl,
      program,
      srcTex,
      vao,
      uMode: gl.getUniformLocation(program, 'uMode'),
      uKeyRgb: gl.getUniformLocation(program, 'uKeyRgb'),
      uSim: gl.getUniformLocation(program, 'uSim'),
      uSmooth: gl.getUniformLocation(program, 'uSmooth'),
      uSpill: gl.getUniformLocation(program, 'uSpill'),
    };
    return runtime;
  } catch {
    webglDisabled = true;
    return null;
  }
}

export function renderDrawableWithChromaKey(
  source: CanvasImageSource,
  srcW: number,
  srcH: number,
  ck: ClipChromaKey
): HTMLCanvasElement | null {
  if (!ck.enabled || srcW <= 0 || srcH <= 0) return null;

  const maxDim = 1920;
  const scale = Math.min(1, maxDim / Math.max(srcW, srcH));
  const rw = Math.max(2, Math.round(srcW * scale));
  const rh = Math.max(2, Math.round(srcH * scale));
  const [kr, kg, kb] = parseHexRgb(ck.keyColor);
  const modeInt = ck.mode === 'luma_dark' ? 1 : ck.mode === 'luma_light' ? 2 : 0;

  const rt = getKeyGlRuntime();
  if (rt) {
    const { gl, canvas, program, srcTex, vao } = rt;
    if (canvas.width !== rw || canvas.height !== rh) {
      canvas.width = rw;
      canvas.height = rh;
    }
    gl.viewport(0, 0, rw, rh);
    gl.clearColor(0, 0, 0, 0);
    gl.clear(gl.COLOR_BUFFER_BIT);
    gl.useProgram(program);
    gl.bindVertexArray(vao);

    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, srcTex);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, source as TexImageSource);

    gl.uniform1i(rt.uMode, modeInt);
    gl.uniform3f(rt.uKeyRgb, kr, kg, kb);
    gl.uniform1f(rt.uSim, ck.similarity);
    gl.uniform1f(rt.uSmooth, ck.smoothness);
    gl.uniform1f(rt.uSpill, ck.spillSuppress);

    gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
    return canvas;
  }

  // Automatic CPU fallback
  if (!cpuCanvas) cpuCanvas = document.createElement('canvas');
  const cw = Math.min(640, rw);
  const ch = Math.max(2, Math.round((cw / rw) * rh));
  if (cpuCanvas.width !== cw || cpuCanvas.height !== ch) {
    cpuCanvas.width = cw;
    cpuCanvas.height = ch;
  }
  const cctx = cpuCanvas.getContext('2d', { willReadFrequently: true });
  if (!cctx) return null;
  cctx.clearRect(0, 0, cw, ch);
  cctx.drawImage(source, 0, 0, cw, ch);
  const img = cctx.getImageData(0, 0, cw, ch);
  const d = img.data;
  const kCb = -0.168736 * kr - 0.331264 * kg + 0.5 * kb;
  const kCr = 0.5 * kr - 0.418688 * kg - 0.081312 * kb;
  const e0 = Math.max(0.005, ck.similarity * (modeInt === 0 ? 0.65 : 1));
  const e1 = e0 + Math.max(0.01, ck.smoothness * (modeInt === 0 ? 0.65 : 1));

  for (let i = 0; i < d.length; i += 4) {
    const r = d[i] / 255;
    const g = d[i + 1] / 255;
    const b = d[i + 2] / 255;
    let metric = 1;
    if (modeInt === 0) {
      const cb = -0.168736 * r - 0.331264 * g + 0.5 * b;
      const cr = 0.5 * r - 0.418688 * g - 0.081312 * b;
      metric = Math.hypot(cb - kCb, cr - kCr);
    } else {
      const luma = 0.299 * r + 0.587 * g + 0.114 * b;
      metric = modeInt === 1 ? luma : 1 - luma;
    }
    const t = Math.max(0, Math.min(1, (metric - e0) / Math.max(0.001, e1 - e0)));
    const smooth = t * t * (3 - 2 * t);
    d[i + 3] = Math.round(d[i + 3] * smooth);
  }
  cctx.putImageData(img, 0, 0);
  return cpuCanvas;
}
