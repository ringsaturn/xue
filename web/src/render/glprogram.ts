/** Compiling and linking the custom layers' WebGL programs. */

export type UniformLocations = Record<string, WebGLUniformLocation | null>;

/** A linked program and the locations of the uniforms it was asked for. */
export interface ProgramInfo {
  program: WebGLProgram;
  uniforms: UniformLocations;
}

/** Compiles `vertex` and `fragment`, binds each of `attributes` to its
 * index before linking, and links. A failure throws with the driver's info
 * log, prefixed by `label` (`river`, `radar`, `wind`) when one is given.
 *
 * Only the link status is asked for on the way: each status query waits
 * for the GPU process to finish the work queued before it, so asking after
 * every compile serialises three waits where one does. The shaders' own
 * logs are read only when the link fails. */
export function buildProgram(
  gl: WebGL2RenderingContext,
  vertex: string,
  fragment: string,
  attributes: Readonly<Record<string, number>> = {},
  label?: string,
): WebGLProgram {
  const prefix = label === undefined ? "" : `${label} `;
  const program = gl.createProgram();
  const shaders: WebGLShader[] = [];
  for (const [kind, source] of [
    [gl.VERTEX_SHADER, vertex],
    [gl.FRAGMENT_SHADER, fragment],
  ] as const) {
    const shader = gl.createShader(kind);
    if (!shader) throw new Error(`${prefix}failed to create shader`);
    gl.shaderSource(shader, source);
    gl.compileShader(shader);
    gl.attachShader(program, shader);
    shaders.push(shader);
  }
  for (const [name, location] of Object.entries(attributes)) gl.bindAttribLocation(program, location, name);
  gl.linkProgram(program);
  if (!gl.getProgramParameter(program, gl.LINK_STATUS)) {
    for (const shader of shaders) {
      if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) {
        throw new Error(`${prefix}shader compile failed: ${gl.getShaderInfoLog(shader) ?? "unknown"}`);
      }
    }
    throw new Error(`${prefix}program link failed: ${gl.getProgramInfoLog(program) ?? "unknown"}`);
  }
  return program;
}

/** The location of each of `names` in `program`, null for one the
 * compiler dropped. */
export function uniformLocations(
  gl: WebGL2RenderingContext,
  program: WebGLProgram,
  names: Iterable<string>,
): UniformLocations {
  const uniforms: UniformLocations = {};
  for (const name of names) uniforms[name] = gl.getUniformLocation(program, name);
  return uniforms;
}

/** `buildProgram`, then the locations of `uniformNames`. */
export function buildProgramInfo(
  gl: WebGL2RenderingContext,
  vertex: string,
  fragment: string,
  uniformNames: Iterable<string>,
  attributes: Readonly<Record<string, number>> = {},
  label?: string,
): ProgramInfo {
  const program = buildProgram(gl, vertex, fragment, attributes, label);
  return { program, uniforms: uniformLocations(gl, program, uniformNames) };
}

/** The programs of one context, by everything that went into them. */
const sharedPrograms = new WeakMap<WebGL2RenderingContext, Map<string, ProgramInfo>>();

/** `buildProgramInfo`, compiled once per context and source: every layer
 * that asks for the same sources, attributes and uniforms gets the same
 * program. A page draws several fields with one shader (the fill, the
 * overlays, the derived and mosaic slots), and the first frame in a new
 * projection would otherwise compile it once per layer, on the main thread.
 *
 * A shared program shares its uniform values, so a caller must set every
 * uniform it reads on each draw, or gate it behind one it does set. Nothing
 * here deletes a program: they live as long as the context, and a lost
 * context drops them all. */
export function sharedProgramInfo(
  gl: WebGL2RenderingContext,
  vertex: string,
  fragment: string,
  uniformNames: Iterable<string>,
  attributes: Readonly<Record<string, number>> = {},
  label?: string,
): ProgramInfo {
  let programs = sharedPrograms.get(gl);
  if (!programs) {
    const created = new Map<string, ProgramInfo>();
    (gl.canvas as EventTarget).addEventListener("webglcontextlost", () => created.clear());
    sharedPrograms.set(gl, created);
    programs = created;
  }
  const names = [...uniformNames];
  const key = JSON.stringify([vertex, fragment, attributes, names]);
  const cached = programs.get(key);
  if (cached) return cached;
  const built = buildProgramInfo(gl, vertex, fragment, names, attributes, label);
  programs.set(key, built);
  return built;
}
