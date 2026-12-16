import { describe, expect, it } from "vitest";
import { buildProgram, sharedProgramInfo } from "../../web/src/render/glprogram";

/** A context that records the calls the helpers make and links whatever
 * `fails` does not name. */
function fakeContext(fails: { compile?: boolean; link?: boolean } = {}) {
  const calls: string[] = [];
  const canvas = new EventTarget();
  const gl = {
    canvas,
    VERTEX_SHADER: 1,
    FRAGMENT_SHADER: 2,
    COMPILE_STATUS: 3,
    LINK_STATUS: 4,
    createProgram: () => ({}),
    createShader: (kind: number) => ({ kind }),
    shaderSource: () => {},
    compileShader: () => calls.push("compile"),
    attachShader: () => {},
    bindAttribLocation: () => {},
    linkProgram: () => calls.push("link"),
    getShaderParameter: () => {
      calls.push("shaderStatus");
      return !fails.compile;
    },
    getProgramParameter: () => {
      calls.push("linkStatus");
      return !fails.compile && !fails.link;
    },
    getShaderInfoLog: () => "bad shader",
    getProgramInfoLog: () => "bad link",
    getUniformLocation: (_program: object, name: string) => ({ name }),
  };
  return { gl: gl as unknown as WebGL2RenderingContext, calls, canvas };
}

describe("buildProgram", () => {
  it("asks for the link status alone when the program links", () => {
    const { gl, calls } = fakeContext();
    buildProgram(gl, "v", "f");
    expect(calls).toEqual(["compile", "compile", "link", "linkStatus"]);
  });

  it("reports the shader's log when a compile failed", () => {
    const { gl } = fakeContext({ compile: true });
    expect(() => buildProgram(gl, "v", "f", {}, "wind")).toThrow("wind shader compile failed: bad shader");
  });

  it("reports the program's log when only the link failed", () => {
    const { gl } = fakeContext({ link: true });
    expect(() => buildProgram(gl, "v", "f")).toThrow("program link failed: bad link");
  });
});

describe("sharedProgramInfo", () => {
  it("compiles one program per context and source", () => {
    const { gl, calls } = fakeContext();
    const a = sharedProgramInfo(gl, "v", "f", ["u_a"], { a_position: 0 });
    const b = sharedProgramInfo(gl, "v", "f", ["u_a"], { a_position: 0 });
    expect(b).toBe(a);
    expect(calls.filter((call) => call === "link")).toHaveLength(1);
    expect(sharedProgramInfo(gl, "v2", "f", ["u_a"], { a_position: 0 })).not.toBe(a);
    expect(sharedProgramInfo(gl, "v", "f", ["u_b"], { a_position: 0 })).not.toBe(a);
    expect(sharedProgramInfo(fakeContext().gl, "v", "f", ["u_a"], { a_position: 0 })).not.toBe(a);
  });

  it("compiles anew after the context is lost", () => {
    const { gl, canvas } = fakeContext();
    const a = sharedProgramInfo(gl, "v", "f", ["u_a"]);
    canvas.dispatchEvent(new Event("webglcontextlost"));
    expect(sharedProgramInfo(gl, "v", "f", ["u_a"])).not.toBe(a);
  });
});
