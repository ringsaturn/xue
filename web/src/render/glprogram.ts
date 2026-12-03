/** Compiling and linking the custom layers' WebGL programs. */

export type UniformLocations = Record<string, WebGLUniformLocation | null>;

/** A linked program and the locations of the uniforms it was asked for. */
export interface ProgramInfo {
  program: WebGLProgram;
  uniforms: UniformLocations;
}

/** Compiles `vertex` and `fragment`, binds each of `attributes` to its
 * index before linking, and links. A failure throws with the driver's info
 * log, prefixed by `label` (`river`, `radar`, `wind`) when one is given. */
export function buildProgram(
  gl: WebGL2RenderingContext,
  vertex: string,
  fragment: string,
  attributes: Readonly<Record<string, number>> = {},
  label?: string,
): WebGLProgram {
  const prefix = label === undefined ? "" : `${label} `;
  const program = gl.createProgram();
  for (const [kind, source] of [
    [gl.VERTEX_SHADER, vertex],
    [gl.FRAGMENT_SHADER, fragment],
  ] as const) {
    const shader = gl.createShader(kind);
    if (!shader) throw new Error(`${prefix}failed to create shader`);
    gl.shaderSource(shader, source);
    gl.compileShader(shader);
    if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) {
      throw new Error(`${prefix}shader compile failed: ${gl.getShaderInfoLog(shader) ?? "unknown"}`);
    }
    gl.attachShader(program, shader);
  }
  for (const [name, location] of Object.entries(attributes)) gl.bindAttribLocation(program, location, name);
  gl.linkProgram(program);
  if (!gl.getProgramParameter(program, gl.LINK_STATUS)) {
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
