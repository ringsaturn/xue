/** Generates the shell's validators from the normative JSON Schemas under
 * `docs/schemas/` (draft 2020-12): one module per schema the shell reads in
 * `web/src/schema/generated/` (`SHELL_UNREAD` names the others), each a type and a `check…` function that
 * throws an `Error` naming the refused field, written as calls to the
 * helpers of `web/src/schema/check.ts`. The output is plain TypeScript, so
 * the shell gains no runtime dependency.
 *
 * The generator implements a closed subset of the vocabulary and refuses a
 * schema that uses anything else, so a keyword the shell would silently
 * ignore cannot reach a contract. Unknown object fields are admitted, since
 * a reader ignores what a later revision adds, unless a schema closes the
 * object (`additionalProperties: false`), which the format does only for
 * the blocks it declares closed (bundle metadata's time axis and identity
 * blocks). A `$ref` names a definition of the same schema or another schema
 * by its file name (`bundle-metadata.schema.json`, `…#/$defs/Variable`); the
 * module then imports that one's check.
 *
 *   make schemas      (node web/tooling/schemagen.ts: rewrite the modules)
 *
 * `tests/web/schemagen.test.ts` holds the committed modules to a fresh run. */

import { readdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";

type Schema = { [key: string]: unknown };

const ANNOTATIONS = new Set(["$schema", "$id", "$comment", "title", "description", "examples"]);
const VALIDATION = new Set([
  "type",
  "properties",
  "required",
  "additionalProperties",
  "items",
  "prefixItems",
  "minItems",
  "maxItems",
  "minimum",
  "maximum",
  "exclusiveMinimum",
  "multipleOf",
  "minLength",
  "minProperties",
  "pattern",
  "format",
  "enum",
  "const",
  "$ref",
  "$defs",
  "anyOf",
]);
const TYPES = new Set(["object", "array", "string", "integer", "number", "boolean", "null"]);

export const SCHEMA_SUFFIX = ".schema.json";

/** Schemas the shell never reads, so no module is written for them: the
 * alerts archive (the shell reads the live index and lines alone) and the
 * radar's polar group (the radar reader opens its store without it). A
 * schema the shell does read may not `$ref` one of these. */
export const SHELL_UNREAD: ReadonlySet<string> = new Set([
  "alerts-archive-catalog",
  "alerts-archive-index",
  "alerts-archive-line",
  "polar-group",
]);

/** `fire-index` → `FireIndex`. */
function pascal(name: string): string {
  return name
    .split(/[^A-Za-z0-9]+/)
    .filter(Boolean)
    .map((part) => part[0]!.toUpperCase() + part.slice(1))
    .join("");
}

function literal(value: unknown): string {
  return JSON.stringify(value);
}

/** The root type's name: the schema's title, or its file name. */
function rootName(name: string, schema: Schema): string {
  return typeof schema.title === "string" ? schema.title : pascal(name);
}

const LOCAL_REF = /^#\/\$defs\/([A-Za-z][A-Za-z0-9]*)$/;
const FOREIGN_REF = /^([a-z0-9-]+)\.schema\.json(?:#\/\$defs\/([A-Za-z][A-Za-z0-9]*))?$/;

class Generator {
  private counter = 0;
  private readonly defs: Record<string, Schema>;
  private readonly name: string;
  private readonly root: Schema;
  /** Every schema by name, for a `$ref` into another one. */
  private readonly schemas: ReadonlyMap<string, Schema>;
  /** What the module imports from other generated modules, by module. */
  private readonly imports = new Map<string, Set<string>>();

  /** The other generated modules this one imports, once `module` ran. */
  get importedModules(): string[] {
    return [...this.imports.keys()];
  }

  constructor(name: string, root: Schema, schemas: ReadonlyMap<string, Schema> = new Map()) {
    this.name = name;
    this.root = root;
    this.schemas = schemas;
    this.defs = (root.$defs as Record<string, Schema> | undefined) ?? {};
    this.audit(root, "#");
  }

  /** The definition a `$ref` names, and the module it lives in when that
   * is another schema's; null when it names nothing. */
  private resolve(ref: string): { name: string; module: string | null } | null {
    const local = LOCAL_REF.exec(ref);
    if (local) return this.defs[local[1]!] ? { name: local[1]!, module: null } : null;
    const foreign = FOREIGN_REF.exec(ref);
    if (!foreign || foreign[1] === this.name) return null;
    const target = this.schemas.get(foreign[1]!);
    if (!target) return null;
    if (foreign[2] === undefined) return { name: rootName(foreign[1]!, target), module: foreign[1]! };
    const defs = (target.$defs as Record<string, Schema> | undefined) ?? {};
    return defs[foreign[2]] ? { name: foreign[2], module: foreign[1]! } : null;
  }

  /** The type (and `check…`) name a `$ref` is called by here, imported
   * from its module when it is another schema's. */
  private referenced(ref: string): string {
    const target = this.resolve(ref)!;
    if (target.module !== null) {
      if (this.defs[target.name] || rootName(this.name, this.root) === target.name)
        throw new Error(`${this.name}: ${ref} is named ${target.name}, which this schema defines too`);
      let names = this.imports.get(target.module);
      if (!names) this.imports.set(target.module, (names = new Set()));
      names.add(target.name);
    }
    return target.name;
  }

  /** Refuses what the generator does not implement. */
  private audit(schema: unknown, at: string): void {
    if (typeof schema !== "object" || schema === null || Array.isArray(schema))
      throw new Error(`${this.name}: ${at} must be a schema object`);
    const node = schema as Schema;
    for (const key of Object.keys(node)) {
      if (!ANNOTATIONS.has(key) && !VALIDATION.has(key))
        throw new Error(`${this.name}: ${at} uses ${key}, which schemagen does not implement`);
    }
    if (node.$defs !== undefined && at !== "#") throw new Error(`${this.name}: $defs only at the root`);
    if (node.format !== undefined && node.format !== "date-time")
      throw new Error(`${this.name}: ${at} format ${String(node.format)} is not implemented`);
    if (node.additionalProperties === false && node.properties === undefined)
      throw new Error(`${this.name}: ${at} closes an object without naming its properties`);
    if (node.$ref !== undefined) {
      const ref = String(node.$ref);
      if (!this.resolve(ref)) throw new Error(`${this.name}: ${at} $ref ${ref} names no definition`);
      if (Object.keys(node).some((key) => VALIDATION.has(key) && key !== "$ref"))
        throw new Error(`${this.name}: ${at} mixes $ref with other keywords`);
    }
    const types = this.types(node);
    for (const type of types) if (!TYPES.has(type)) throw new Error(`${this.name}: ${at} type ${type} is unknown`);
    if (types.filter((type) => type !== "null").length > 1)
      throw new Error(`${this.name}: ${at} allows two non-null types; use anyOf`);
    const children: [string, unknown][] = [];
    for (const [key, value] of Object.entries((node.properties as Schema | undefined) ?? {}))
      children.push([`${at}/properties/${key}`, value]);
    for (const [key, value] of Object.entries((node.$defs as Schema | undefined) ?? {}))
      children.push([`${at}/$defs/${key}`, value]);
    if (typeof node.additionalProperties === "object")
      children.push([`${at}/additionalProperties`, node.additionalProperties]);
    if (node.items !== undefined && node.items !== false) children.push([`${at}/items`, node.items]);
    ((node.prefixItems as unknown[] | undefined) ?? []).forEach((value, index) =>
      children.push([`${at}/prefixItems/${index}`, value]),
    );
    ((node.anyOf as unknown[] | undefined) ?? []).forEach((value, index) =>
      children.push([`${at}/anyOf/${index}`, value]),
    );
    for (const [where, child] of children) this.audit(child, where);
  }

  private types(schema: Schema): string[] {
    if (schema.type === undefined) return [];
    return Array.isArray(schema.type) ? (schema.type as string[]) : [schema.type as string];
  }

  private readonly patterns = new Map<string, string>();
  /** The helpers of `web/src/schema/check.ts` the module calls. */
  private readonly used = new Set<string>();

  /** The module-level constant holding a pattern, compiled once. */
  private pattern(source: string): string {
    let name = this.patterns.get(source);
    if (name === undefined) {
      name = `PATTERN_${this.patterns.size + 1}`;
      this.patterns.set(source, name);
    }
    return name;
  }

  /** The label expression `at` followed by the literal `text`, folded
   * into one string literal where `at` ends in one. */
  private label(at: string, text: string): string {
    const tail = /^(.*?)(?: \+ )?"((?:[^"\\]|\\.)*)"$/.exec(at);
    if (tail && !tail[1]!.endsWith("+")) {
      const head = tail[1]!;
      const joined = literal((JSON.parse(`"${tail[2]}"`) as string) + text);
      return head ? `${head} + ${joined}` : joined;
    }
    return `${at} + ${literal(text)}`;
  }

  private fresh(prefix: string): string {
    this.counter += 1;
    return `${prefix}${this.counter}`;
  }

  /** The TypeScript type a value admitted by `schema` has. */
  type(schema: Schema): string {
    if (schema.$ref !== undefined) return this.referenced(String(schema.$ref));
    if (schema.const !== undefined) return literal(schema.const);
    if (Array.isArray(schema.enum)) return schema.enum.map(literal).join(" | ");
    // anyOf narrows a node that has a type of its own; alone, it is a union.
    if (Array.isArray(schema.anyOf) && this.types(schema).length === 0)
      return [...new Set((schema.anyOf as Schema[]).map((branch) => this.type(branch)))]
        .map((branch) => `(${branch})`)
        .join(" | ");
    const types = this.types(schema);
    if (types.length === 0) return "unknown";
    return types.map((type) => this.single(schema, type)).join(" | ");
  }

  private single(schema: Schema, type: string): string {
    switch (type) {
      case "null":
        return "null";
      case "boolean":
        return "boolean";
      case "integer":
      case "number":
        return "number";
      case "string":
        return "string";
      case "array":
        return this.arrayType(schema);
      default:
        return this.objectType(schema);
    }
  }

  private arrayType(schema: Schema): string {
    const prefix = (schema.prefixItems as Schema[] | undefined) ?? [];
    const rest =
      schema.items === undefined ? "unknown" : schema.items === false ? null : this.type(schema.items as Schema);
    if (prefix.length === 0) return `${rest?.includes(" ") ? `(${rest})` : rest}[]`;
    const minimum = typeof schema.minItems === "number" ? schema.minItems : 0;
    const parts = prefix.map((item, index) => `${this.type(item)}${index < minimum ? "" : "?"}`);
    if (rest !== null) parts.push(`...(${rest})[]`);
    return `[${parts.join(", ")}]`;
  }

  private objectType(schema: Schema): string {
    const properties = (schema.properties as Record<string, Schema> | undefined) ?? {};
    const required = new Set((schema.required as string[] | undefined) ?? []);
    const fields = Object.entries(properties).map(
      ([key, value]) =>
        `${/^[A-Za-z_$][A-Za-z0-9_$]*$/.test(key) ? key : literal(key)}${required.has(key) ? "" : "?"}: ${this.type(value)}`,
    );
    const extra =
      typeof schema.additionalProperties === "object" ? this.type(schema.additionalProperties as Schema) : null;
    if (fields.length === 0) return extra === null ? "Record<string, unknown>" : `Record<string, ${extra}>`;
    const known = `{ ${fields.join("; ")} }`;
    return extra === null ? known : `${known} & Record<string, ${extra}>`;
  }

  /** A call with its trailing `undefined` arguments dropped. */
  private call(name: string, args: (string | undefined)[]): string {
    const kept = [...args];
    while (kept.length > 0 && kept[kept.length - 1] === undefined) kept.pop();
    this.used.add(name);
    return `${name}(${kept.map((arg) => arg ?? "undefined").join(", ")})`;
  }

  private number(value: unknown): string | undefined {
    return typeof value === "number" ? String(value) : undefined;
  }

  /** Statements that throw unless the value in the variable `v` is
   * admitted by `schema`; `at` is a TypeScript expression for its label. */
  check(schema: Schema, v: string, at: string, indent: string): string[] {
    const out: string[] = [];
    if (schema.$ref !== undefined) {
      out.push(`${indent}check${this.referenced(String(schema.$ref))}(${v}, ${at});`);
      return out;
    }
    const types = this.types(schema);
    const nullable = types.includes("null");
    const kind = types.find((type) => type !== "null");
    let inner = indent;
    if (nullable && kind !== undefined) {
      out.push(`${indent}if (${v} !== null) {`);
      inner = `${indent}  `;
    } else if (nullable) {
      out.push(`${indent}${this.call("isOneOf", [v, at, "[null]"])};`);
    }
    if (kind !== undefined) out.push(...this.typed(schema, kind, v, at, inner));
    if (schema.const !== undefined) out.push(`${inner}${this.call("isOneOf", [v, at, `[${literal(schema.const)}]`])};`);
    if (Array.isArray(schema.enum)) out.push(`${inner}${this.call("isOneOf", [v, at, literal(schema.enum)])};`);
    if (Array.isArray(schema.anyOf)) {
      const branches = (schema.anyOf as Schema[]).map((branch) => {
        const body = this.check(branch, "x", "a", `${inner}    `);
        return [`${inner}  (x: unknown, a: string): void => {`, ...body, `${inner}  },`].join("\n");
      });
      this.used.add("isAnyOf");
      out.push(`${inner}isAnyOf(${v}, ${at}, [\n${branches.join("\n")}\n${inner}]);`);
    }
    if (nullable && kind !== undefined) out.push(`${indent}}`);
    return out;
  }

  private typed(schema: Schema, kind: string, v: string, at: string, indent: string): string[] {
    const out: string[] = [];
    switch (kind) {
      case "boolean":
        out.push(`${indent}${this.call("isBoolean", [v, at])};`);
        break;
      case "integer":
      case "number":
        out.push(
          `${indent}${this.call(kind === "integer" ? "isInteger" : "isNumber", [v, at, this.number(schema.minimum), this.number(schema.maximum)])};`,
        );
        if (typeof schema.exclusiveMinimum === "number")
          out.push(`${indent}${this.call("isAbove", [v, at, String(schema.exclusiveMinimum)])};`);
        if (typeof schema.multipleOf === "number")
          out.push(`${indent}${this.call("isMultipleOf", [v, at, String(schema.multipleOf)])};`);
        break;
      case "string":
        out.push(
          `${indent}${this.call("isString", [
            v,
            at,
            typeof schema.pattern === "string" ? this.pattern(schema.pattern) : undefined,
            this.number(schema.minLength),
            schema.format === "date-time" ? "true" : undefined,
          ])};`,
        );
        break;
      case "array": {
        out.push(
          `${indent}${this.call("isList", [v, at, this.number(schema.minItems), this.number(schema.maxItems)])};`,
        );
        const prefix = (schema.prefixItems as Schema[] | undefined) ?? [];
        const minimum = typeof schema.minItems === "number" ? schema.minItems : 0;
        prefix.forEach((item, index) => {
          const value = this.fresh("v");
          // Positions the length check already guarantees need no guard.
          const guarded = index >= minimum;
          const inner = guarded ? `${indent}  ` : indent;
          if (guarded) out.push(`${indent}if (${v}.length > ${index}) {`);
          out.push(`${inner}const ${value}: unknown = ${v}[${index}];`);
          out.push(...this.check(item, value, this.label(at, `[${index}]`), inner));
          if (guarded) out.push(`${indent}}`);
        });
        if (schema.items === false) {
          out.push(`${indent}${this.call("isList", [v, at, undefined, String(prefix.length)])};`);
        } else if (schema.items !== undefined) {
          const position = this.fresh("i");
          const value = this.fresh("v");
          out.push(`${indent}for (let ${position} = ${prefix.length}; ${position} < ${v}.length; ${position}++) {`);
          out.push(`${indent}  const ${value}: unknown = ${v}[${position}];`);
          out.push(
            ...this.check(schema.items as Schema, value, `${this.label(at, "[")} + ${position} + "]"`, `${indent}  `),
          );
          out.push(`${indent}}`);
        }
        break;
      }
      case "object": {
        out.push(`${indent}${this.call("isObject", [v, at])};`);
        if (typeof schema.minProperties === "number")
          out.push(`${indent}${this.call("hasProperties", [v, at, String(schema.minProperties)])};`);
        const required = new Set((schema.required as string[] | undefined) ?? []);
        const properties = (schema.properties as Record<string, Schema> | undefined) ?? {};
        for (const key of required)
          if (!(key in properties)) out.push(`${indent}${this.call("field", [v, literal(key), at])};`);
        for (const [key, child] of Object.entries(properties)) {
          const value = this.fresh("v");
          if (required.has(key)) {
            out.push(`${indent}const ${value} = ${this.call("field", [v, literal(key), at])};`);
            out.push(...this.check(child, value, this.label(at, `.${key}`), indent));
          } else {
            // An optional field whose schema checks nothing (an annotation
            // alone) needs no code.
            const body = this.check(child, value, this.label(at, `.${key}`), `${indent}  `);
            if (body.length === 0) continue;
            out.push(`${indent}const ${value} = ${v}[${literal(key)}];`);
            out.push(`${indent}if (${value} !== undefined) {`);
            out.push(...body);
            out.push(`${indent}}`);
          }
        }
        if (schema.additionalProperties === false)
          out.push(`${indent}${this.call("isClosed", [v, at, literal(Object.keys(properties))])};`);
        if (typeof schema.additionalProperties === "object") {
          const key = this.fresh("k");
          const value = this.fresh("v");
          const known = Object.keys(properties);
          out.push(`${indent}for (const [${key}, ${value}] of Object.entries(${v})) {`);
          if (known.length > 0) out.push(`${indent}  if ((${literal(known)} as string[]).includes(${key})) continue;`);
          out.push(
            ...this.check(
              schema.additionalProperties as Schema,
              value,
              `${this.label(at, ".")} + ${key}`,
              `${indent}  `,
            ),
          );
          out.push(`${indent}}`);
        }
        break;
      }
    }
    return out;
  }

  module(source: string): string {
    const title = rootName(this.name, this.root);
    const body: string[] = [];
    const definitions: [string, Schema][] = [...Object.entries(this.defs), [title, { ...this.root, $defs: undefined }]];
    for (const [name, schema] of definitions) {
      const description = typeof schema.description === "string" ? schema.description : null;
      body.push("");
      if (description) body.push(`/** ${description.replace(/\*\//g, "*\\/")} */`);
      body.push(`export type ${name} = ${this.type(schema)};`);
      body.push("");
      body.push(`export function check${name}(v: unknown, at: string): asserts v is ${name} {`);
      body.push(...this.check(schema, "v", "at", "  "));
      body.push("}");
    }
    const out: string[] = [
      `// Generated by web/tooling/schemagen.ts from ${source}. Do not edit:`,
      `// change the schema and run \`make schemas\`.`,
      "",
      `import { ${[...this.used].sort().join(", ")} } from "../check";`,
    ];
    for (const [module, names] of [...this.imports].sort(([a], [b]) => a.localeCompare(b))) {
      const items = [...names].sort().flatMap((name) => [`check${name}`, `type ${name}`]);
      out.push(`import { ${items.join(", ")} } from "./${module}";`);
    }
    if (this.patterns.size > 0) out.push("");
    for (const [patternSource, name] of this.patterns)
      out.push(`const ${name} = new RegExp(${literal(patternSource)}, "u");`);
    out.push(...body);
    return `${out.join("\n")}\n`;
  }
}

/** Every module the shell reads (each schema's but `unread`), keyed by its
 * file name under `generated/`. */
export function generate(schemaDirectory: string, unread: ReadonlySet<string> = SHELL_UNREAD): Map<string, string> {
  const modules = new Map<string, string>();
  const names = readdirSync(schemaDirectory)
    .filter((name) => name.endsWith(SCHEMA_SUFFIX))
    .sort();
  const schemas = new Map<string, Schema>(
    names.map((file) => [
      file.slice(0, -SCHEMA_SUFFIX.length),
      JSON.parse(readFileSync(join(schemaDirectory, file), "utf8")) as Schema,
    ]),
  );
  for (const [name, schema] of schemas) {
    if (unread.has(name)) continue;
    const generator = new Generator(name, schema, schemas);
    modules.set(`${name}.ts`, generator.module(`docs/schemas/${name}${SCHEMA_SUFFIX}`));
    for (const module of generator.importedModules)
      if (unread.has(module)) throw new Error(`${name}: imports ${module}, which is in SHELL_UNREAD`);
  }
  return modules;
}

/** The schemas and the modules, under the repository root. */
export const SCHEMA_DIRECTORY = "docs/schemas";
export const GENERATED_DIRECTORY = "web/src/schema/generated";

/** Rewrites every module from the schemas, both under `root`. */
export function write(root: string): void {
  for (const [file, text] of generate(join(root, SCHEMA_DIRECTORY)))
    writeFileSync(join(root, GENERATED_DIRECTORY, file), text);
}

// Run as a script (`node web/tooling/schemagen.ts`), not when imported.
const script = process.argv[1];
if (script && /(^|[/\\])schemagen\.ts$/.test(script)) write(resolve(dirname(script), "../.."));
