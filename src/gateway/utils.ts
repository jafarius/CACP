import crypto from "crypto";

export function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

export function computeJsonSizeBytes(value: unknown): number {
  return Buffer.byteLength(JSON.stringify(value));
}

export function computeMaxDepth(value: unknown, depth = 0): number {
  if (value === null || typeof value !== "object") {
    return depth;
  }
  const nextDepth = depth + 1;
  if (Array.isArray(value)) {
    return value.reduce((max, item) => Math.max(max, computeMaxDepth(item, nextDepth)), nextDepth);
  }
  return Object.values(value as Record<string, unknown>).reduce(
    (max, item) => Math.max(max, computeMaxDepth(item, nextDepth)),
    nextDepth
  );
}

export function getByPath(value: unknown, path: string): unknown {
  const parts = path.split(".").filter(Boolean);
  let current: any = value;
  for (const part of parts) {
    if (current == null || typeof current !== "object" || !(part in current)) {
      return undefined;
    }
    current = current[part];
  }
  return current;
}

export function interpolateTemplate(value: unknown, context: Record<string, unknown>): unknown {
  if (typeof value === "string") {
    return value.replace(/\{\{([^}]+)\}\}/g, (_, path) => {
      const resolved = getByPath(context, String(path).trim());
      return resolved == null ? "" : String(resolved);
    });
  }
  if (Array.isArray(value)) {
    return value.map((item) => interpolateTemplate(item, context));
  }
  if (value && typeof value === "object") {
    const result: Record<string, unknown> = {};
    for (const [key, val] of Object.entries(value as Record<string, unknown>)) {
      result[key] = interpolateTemplate(val, context);
    }
    return result;
  }
  return value;
}

export function canonicalizeJson(value: unknown): string {
  return JSON.stringify(sortKeys(value));
}

function sortKeys(value: unknown): unknown {
  if (Array.isArray(value)) {
    return value.map(sortKeys);
  }
  if (value && typeof value === "object") {
    const obj = value as Record<string, unknown>;
    return Object.keys(obj)
      .sort()
      .reduce<Record<string, unknown>>((acc, key) => {
        acc[key] = sortKeys(obj[key]);
        return acc;
      }, {});
  }
  return value;
}

export function sha256Hex(input: string): string {
  return crypto.createHash("sha256").update(input).digest("hex");
}
