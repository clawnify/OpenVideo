// Draws a 360 preview's flat view, or the panorama of everything around the
// camera, on the graphics card, so the preview can play while it is aimed.
// Every ray goes through the lens model in src/shared/camera360.ts, which
// frames what the render will; where both lenses see a point, the two
// pictures are blended across the seam instead of meeting at a hard edge.
// Without WebGL, drawView there draws one frame instead.

import { LENS_MODEL, drawPanorama, drawView, viewMatrix, type Layout, type Pixels, type View } from "../shared/camera360";

export interface Painter {
  /**
   * Draw `source` into the canvas at its current size: the flat `view`, or
   * the whole panorama when `view` is null. False when the source can't be
   * drawn yet, or at all (a video from another origin).
   */
  draw(source: HTMLVideoElement | HTMLImageElement, layout: Layout, view: View | null): boolean;
  destroy(): void;
  /** Pixels per CSS pixel to draw at: the card draws a full screen, the fallback a small picture. */
  density: number;
  /** What the last draw put on the canvas, RGBA, bottom row first. Read it before the page paints. */
  read?(): Uint8Array;
  /**
   * Whether the graphics card took the canvas's context back (its process
   * restarted, or the browser needed the memory). It never comes back to the
   * same canvas, and the browser paints the canvas as broken: draw on a new one.
   */
  lost?(): boolean;
}

// Each lens's picture fades into the other's over this many degrees either side of the seam.
const SEAM_BLEND = 4;

const num = (n: number) => (Number.isInteger(n) ? n.toFixed(1) : String(n));

/** One lens's projection, as camera360.ts's onLens has it: (x, y, angle off its axis, 1) or zeros. */
function lensFunction(i: 0 | 1): string {
  const L = LENS_MODEL.lenses[i];
  const R = L.R.map((row) => row.map(num));
  const [k1, k2, k3, k4] = L.k.map(num), [p1, p2] = L.p.map(num), [s1, s2, s3, s4] = L.s.map(num);
  return `
vec4 lens${i}(vec3 d) {
  vec3 q = normalize(vec3(
    ${R[0][0]} * d.x + ${R[1][0]} * d.y + ${R[2][0]} * d.z,
    ${R[0][1]} * d.x + ${R[1][1]} * d.y + ${R[2][1]} * d.z,
    ${R[0][2]} * d.x + ${R[1][2]} * d.y + ${R[2][2]} * d.z));
  float theta = degrees(acos(clamp(q.z, -1.0, 1.0)));
  float den = q.z + ${num(L.xi)};
  if (den <= 0.00001 || theta >= ${num(LENS_MODEL.maxTheta)}) return vec4(0.0);
  vec2 m = q.xy / den;
  float r2 = dot(m, m);
  float r4 = r2 * r2;
  float radial = 1.0 + ${k1} * r2 + ${k2} * r4 + ${k3} * r2 * r4 + ${k4} * r4 * r4;
  float xd = m.x * radial + 2.0 * ${p1} * m.x * m.y + ${p2} * (r2 + 2.0 * m.x * m.x) + ${s1} * r2 + ${s2} * r4;
  float yd = m.y * radial + ${p1} * (r2 + 2.0 * m.y * m.y) + ${p2} * m.x * m.y + ${s3} * r2 + ${s4} * r4;
  vec2 c = vec2(${num(L.c[0])}, ${num(L.c[1])});
  vec2 uv = vec2(${num(L.f[0])} * xd, ${num(L.f[1])} * yd) + c;
  if (uv.x < 0.0 || uv.x >= 1.0 || uv.y < 0.0 || uv.y >= 1.0 || distance(uv, c) >= ${num(LENS_MODEL.maxRadius)}) return vec4(0.0);
  return vec4(uv, theta, 1.0);
}`;
}

const VERTEX = `
attribute vec2 corner;
void main() { gl_Position = vec4(corner, 0.0, 1.0); }`;

const FRAGMENT = `
precision highp float;
uniform sampler2D frame;
uniform mat3 turn;
uniform vec2 size;
uniform float focal;
uniform float panorama;
uniform float frontOnly;
${lensFunction(0)}
${lensFunction(1)}
// Where a spot on a lens is on the frame: side by side, the front lens (0) is the right half.
vec3 colour(vec4 spot, float lens) {
  vec2 p = frontOnly > 0.5 ? spot.xy : vec2((1.0 - lens + spot.x) * 0.5, spot.y);
  return texture2D(frame, p).rgb;
}
void main() {
  vec3 d;
  if (panorama > 0.5) {
    float yaw = radians(gl_FragCoord.x / size.x * 360.0 - 180.0);
    float pitch = radians(gl_FragCoord.y / size.y * 180.0 - 90.0);
    d = vec3(cos(pitch) * sin(yaw), -sin(pitch), cos(pitch) * cos(yaw));
  } else {
    d = turn * vec3(gl_FragCoord.x - size.x * 0.5, size.y * 0.5 - gl_FragCoord.y, focal);
  }
  vec4 a = lens0(d);
  vec4 b = frontOnly > 0.5 ? vec4(0.0) : lens1(d);
  vec3 c = vec3(24.0 / 255.0);
  if (a.w > 0.5 && b.w > 0.5) c = mix(colour(b, 1.0), colour(a, 0.0), smoothstep(-${num(SEAM_BLEND)}, ${num(SEAM_BLEND)}, b.z - a.z));
  else if (a.w > 0.5) c = colour(a, 0.0);
  else if (b.w > 0.5) c = colour(b, 1.0);
  gl_FragColor = vec4(c, 1.0);
}`;

/** A painter on the graphics card, or null where the browser has no WebGL. */
export function glPainter(canvas: HTMLCanvasElement): Painter | null {
  const gl = canvas.getContext("webgl", { antialias: false, depth: false, stencil: false, alpha: false });
  if (!gl) return null;
  const shader = (type: number, source: string) => {
    const s = gl.createShader(type)!;
    gl.shaderSource(s, source);
    gl.compileShader(s);
    if (!gl.getShaderParameter(s, gl.COMPILE_STATUS)) throw new Error(gl.getShaderInfoLog(s) ?? "shader");
    return s;
  };
  const program = gl.createProgram()!;
  gl.attachShader(program, shader(gl.VERTEX_SHADER, VERTEX));
  gl.attachShader(program, shader(gl.FRAGMENT_SHADER, FRAGMENT));
  gl.linkProgram(program);
  if (!gl.getProgramParameter(program, gl.LINK_STATUS)) throw new Error(gl.getProgramInfoLog(program) ?? "program");
  gl.useProgram(program);

  // One triangle over the whole canvas.
  gl.bindBuffer(gl.ARRAY_BUFFER, gl.createBuffer());
  gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 3, -1, -1, 3]), gl.STATIC_DRAW);
  const corner = gl.getAttribLocation(program, "corner");
  gl.enableVertexAttribArray(corner);
  gl.vertexAttribPointer(corner, 2, gl.FLOAT, false, 0, 0);

  gl.bindTexture(gl.TEXTURE_2D, gl.createTexture());
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
  const where = (name: string) => gl.getUniformLocation(program, name);
  const u = { turn: where("turn"), size: where("size"), focal: where("focal"), panorama: where("panorama"), frontOnly: where("frontOnly") };

  let uploaded: HTMLImageElement | null = null;
  return {
    density: Math.min(2, window.devicePixelRatio || 1),
    draw(source, layout, view) {
      try {
        if (source instanceof HTMLVideoElement) {
          if (source.readyState < 2) return false;
          gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGB, gl.RGB, gl.UNSIGNED_BYTE, source);
          uploaded = null;
        } else if (source !== uploaded) {
          gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGB, gl.RGB, gl.UNSIGNED_BYTE, source);
          uploaded = source;
        }
      } catch {
        // A frame the page may not read: its host didn't allow this origin.
        return false;
      }
      const { width, height } = canvas;
      gl.viewport(0, 0, width, height);
      gl.uniform2f(u.size, width, height);
      gl.uniform1f(u.panorama, view ? 0 : 1);
      gl.uniform1f(u.frontOnly, layout === "front_only" ? 1 : 0);
      if (view) {
        const M = viewMatrix(view.yaw, view.pitch, view.roll);
        // WebGL takes a matrix column by column.
        gl.uniformMatrix3fv(u.turn, false, [M[0], M[3], M[6], M[1], M[4], M[7], M[2], M[5], M[8]]);
        gl.uniform1f(u.focal, width / 2 / Math.tan((view.fov * Math.PI) / 360));
      }
      gl.drawArrays(gl.TRIANGLES, 0, 3);
      return true;
    },
    read() {
      const px = new Uint8Array(canvas.width * canvas.height * 4);
      gl.readPixels(0, 0, canvas.width, canvas.height, gl.RGBA, gl.UNSIGNED_BYTE, px);
      return px;
    },
    destroy() {
      if (!gl.isContextLost()) gl.getExtension("WEBGL_lose_context")?.loseContext();
    },
    lost: () => gl.isContextLost(),
  };
}

/** Without WebGL: one frame, drawn by the same lens model on the processor, at a size it can keep up with. */
export function stillPainter(canvas: HTMLCanvasElement, frame: Pixels): Painter | null {
  const g = canvas.getContext("2d");
  if (!g) return null;
  return {
    density: 0.5,
    draw(_source, layout, view) {
      const out = g.createImageData(canvas.width, canvas.height);
      const target = { data: out.data, width: out.width, height: out.height };
      if (view) drawView(frame, layout, view, target);
      else drawPanorama(frame, layout, target);
      g.putImageData(out, 0, 0);
      return true;
    },
    destroy() {},
  };
}
