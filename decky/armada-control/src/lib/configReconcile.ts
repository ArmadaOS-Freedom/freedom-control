const equal = (left: unknown, right: unknown) => JSON.stringify(left) === JSON.stringify(right);
const isRecord = (value: unknown): value is Record<string, unknown> => !!value && typeof value === "object" && !Array.isArray(value);

// Apply saved changes only where a newer local edit has not replaced the baseline.
export function reconcileSavedConfig<T>(before: T, saved: T, current: T, changed: (path: string[]) => boolean = () => false, path: string[] = []): T {
  if (equal(before, saved)) return current;
  if (equal(before, current) && !changed(path)) return saved;
  if (!isRecord(saved) || !isRecord(current) || (!isRecord(before) && before !== undefined)) return current;
  const baseline: Record<string, unknown> = isRecord(before) ? before : {};
  const next: Record<string, unknown> = { ...current };
  for (const key of new Set([...Object.keys(baseline), ...Object.keys(saved)])) {
    const hadBefore = Object.prototype.hasOwnProperty.call(baseline, key);
    const hasSaved = Object.prototype.hasOwnProperty.call(saved, key);
    const hasCurrent = Object.prototype.hasOwnProperty.call(current, key);
    if (!hasSaved) {
      if (hadBefore && hasCurrent && equal(baseline[key], current[key]) && !changed([...path, key])) delete next[key];
    } else if (!hasCurrent) {
      if (!hadBefore && !changed([...path, key])) Object.defineProperty(next, key, { value: saved[key], enumerable: true, writable: true, configurable: true });
    } else {
      Object.defineProperty(next, key, { value: reconcileSavedConfig(baseline[key], saved[key], current[key], changed, [...path, key]), enumerable: true, writable: true, configurable: true });
    }
  }
  return next as T;
}
