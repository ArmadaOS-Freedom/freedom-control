export type ConfigPatch = { path: string[]; value: unknown } | { path: string[]; remove: true };

const isRecord = (value: unknown): value is Record<string, unknown> => !!value && typeof value === "object" && !Array.isArray(value);

export function configChanges(before: unknown, after: unknown, path: string[] = []): ConfigPatch[] {
  if (JSON.stringify(before) === JSON.stringify(after)) return [];
  if (before === undefined && isRecord(after) && Object.keys(after).length) before = {};
  if (!isRecord(before) || !isRecord(after)) return [{ path, value: after }];
  return [...new Set([...Object.keys(before), ...Object.keys(after)])].flatMap((key) => {
    const nextPath = [...path, key];
    if (!Object.prototype.hasOwnProperty.call(after, key) || after[key] === undefined) return [{ path: nextPath, remove: true }];
    return configChanges(Object.prototype.hasOwnProperty.call(before, key) ? before[key] : undefined, after[key], nextPath);
  });
}

function applyChange(value: unknown, change: ConfigPatch, depth: number): unknown {
  if (depth === change.path.length) return "value" in change ? change.value : undefined;
  if (!isRecord(value) && "remove" in change) return value;
  const record = isRecord(value) ? value : {};
  const key = change.path[depth];
  const hasKey = Object.prototype.hasOwnProperty.call(record, key);
  if ("remove" in change) {
    if (!hasKey) return record;
    if (depth + 1 === change.path.length) {
      const next = { ...record };
      delete next[key];
      return next;
    }
  }
  return { ...record, [key]: applyChange(hasKey ? record[key] : undefined, change, depth + 1) };
}

export function applyConfigChanges<T>(value: T, changes: ConfigPatch[]): T {
  return changes.reduce<unknown>((next, change) => applyChange(next, change, 0), value) as T;
}
