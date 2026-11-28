// Schema-validated argument repair for MCP tool calls, adapting the connector-arguments
// coercion rules (stringified JSON, numbers/booleans as strings, single value -> array,
// dropping unknown nulls). Repaired arguments are kept ONLY if they validate against the
// tool's input schema; otherwise the original arguments are sent unchanged.
import type { ValidateFunction } from "ajv";
import { compileServerToolSchema, lenientToolValidator } from "./mcp-schema-validator.ts";

type Json = Record<string, unknown>;

const isObject = (value: unknown): value is Json => typeof value === "object" && value !== null && !Array.isArray(value);

function resolved(node: unknown, root: Json, hops = 0): Json | null {
  if (!isObject(node)) return null;
  if (typeof node.$ref !== "string" || hops > 8 || !node.$ref.startsWith("#/")) return node;
  let current: unknown = root;
  for (const part of node.$ref.slice(2).split("/")) {
    current = isObject(current) ? current[part.replaceAll("~1", "/").replaceAll("~0", "~")] : undefined;
  }
  return resolved(current, root, hops + 1);
}

function typeOf(node: Json | null): string | undefined {
  if (!node) return undefined;
  const type = Array.isArray(node.type) ? node.type.find((entry) => entry !== "null") : node.type;
  if (typeof type === "string") return type;
  if (isObject(node.properties)) return "object";
  if ("items" in node) return "array";
  return undefined;
}

function soleStringField(node: Json | null, root: Json): string | null {
  if (typeOf(node) !== "object" || !isObject(node!.properties)) return null;
  const required = Array.isArray(node!.required) ? node!.required.filter((key): key is string => typeof key === "string") : [];
  const keys = required.length ? required : Object.keys(node!.properties);
  if (keys.length !== 1) return null;
  return typeOf(resolved(node!.properties[keys[0]!], root)) === "string" ? keys[0]! : null;
}

function parsedJson(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
}

function coerceValue(value: unknown, node: Json | null, root: Json, path: string, changed: string[]): unknown {
  const type = typeOf(node);
  if (type === "array") {
    const items = resolved(node!.items, root);
    const field = soleStringField(items, root);
    if (typeof value === "string") {
      const parsed = parsedJson(value);
      if (Array.isArray(parsed)) {
        changed.push(`${path} from text to a list`);
        return parsed.map((item, index) => coerceValue(item, items, root, `${path}[${index}]`, []));
      }
      if (field) {
        changed.push(`${path} as [{"${field}": …}]`);
        return [{ [field]: value }];
      }
      changed.push(`${path} as a list of one`);
      return [coerceValue(value, items, root, `${path}[0]`, [])];
    }
    if (Array.isArray(value)) {
      return value.map((item, index) => {
        if (field && typeof item === "string") {
          changed.push(`${path}[${index}] as {"${field}": …}`);
          return { [field]: item };
        }
        return coerceValue(item, items, root, `${path}[${index}]`, changed);
      });
    }
    if (value !== undefined && value !== null) {
      changed.push(`${path} as a list of one`);
      return [coerceValue(value, items, root, `${path}[0]`, [])];
    }
    return value;
  }

  if (type === "object") {
    const parsed = typeof value === "string" ? parsedJson(value) : undefined;
    if (isObject(parsed)) changed.push(`${path} from text to an object`);
    const obj = isObject(parsed) ? parsed : value;
    if (!isObject(obj) || !isObject(node!.properties)) return obj;
    const properties = node!.properties;
    const out: Json = {};
    for (const [key, item] of Object.entries(obj)) {
      if (!(key in properties)) {
        if (item === null) {
          changed.push(`dropped unknown null ${path ? `${path}.${key}` : key}`);
          continue;
        }
        out[key] = item;
        continue;
      }
      const childPath = path ? `${path}.${key}` : key;
      out[key] = coerceValue(item, resolved(properties[key], root), root, childPath, changed);
    }
    return out;
  }

  if (type === "integer" && typeof value === "string" && /^-?\d+$/.test(value.trim())) {
    changed.push(`${path} as an integer`);
    return Number(value.trim());
  }
  if (type === "number" && typeof value === "string" && /^-?\d+(?:\.\d+)?$/.test(value.trim())) {
    changed.push(`${path} as a number`);
    return Number(value.trim());
  }
  if (type === "boolean" && typeof value === "string") {
    const lower = value.trim().toLowerCase();
    if (lower === "true" || lower === "false") {
      changed.push(`${path} as ${lower}`);
      return lower === "true";
    }
  }
  return value;
}

export function compileMcpValidator(schema: unknown): ValidateFunction | null {
  if (!isObject(schema)) return null;
  try {
    return compileServerToolSchema(schema);
  } catch {
    return lenientToolValidator(schema);
  }
}

export interface McpRepairResult {
  args: unknown;
  repaired: boolean;
  changed: string[];
}

/**
 * Repairs MCP tool arguments against `schema` (stringified JSON, numbers/booleans as strings,
 * single value -> array, dropping unknown nulls). Keeps the repaired arguments ONLY if they
 * validate against the schema; otherwise returns the original `args`.
 */
export function repairMcpArguments(
  args: unknown,
  schema: unknown,
  validator?: ValidateFunction | null,
): McpRepairResult {
  const root = resolved(schema, isObject(schema) ? schema : {});
  if (!root || typeOf(root) !== "object" || !isObject(root.properties)) {
    return { args, repaired: false, changed: [] };
  }
  const validate = validator === undefined ? compileMcpValidator(schema) : validator;
  if (!validate) return { args, repaired: false, changed: [] };

  const changed: string[] = [];
  const parsed = typeof args === "string" ? parsedJson(args) : args;
  if (typeof args === "string" && isObject(parsed)) changed.push("arguments from text to an object");
  if (!isObject(parsed)) return { args, repaired: false, changed: [] };

  const candidate = coerceValue(parsed, root, root, "", changed);
  if (!changed.length) return { args, repaired: false, changed: [] };

  let valid = false;
  try {
    valid = Boolean(validate(candidate));
  } catch {
    valid = false;
  }
  return valid ? { args: candidate, repaired: true, changed } : { args, repaired: false, changed: [] };
}
