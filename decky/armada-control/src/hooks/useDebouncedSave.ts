import { useCallback, useEffect, useRef, useState } from "react";
import type { SetStateAction } from "react";
import { applyConfigChanges, configChanges } from "../lib/configPatch";
import type { ConfigPatch } from "../lib/configPatch";
import { queueConfigSave, registerPendingConfigSave } from "../lib/configSaveQueue";

interface DebouncedSaveOptions<T> {
  save: (changes: ConfigPatch[]) => Promise<T>;
  applySaved: (value: T) => void;
  onError?: (error: unknown) => void;
  delay?: number;
}

export function useConfigState<T>() {
  const [config, setRenderedConfig] = useState<T | null>(null);
  const current = useRef<T | null>(null);
  const setConfig = useCallback((action: SetStateAction<T | null>) => {
    const next = typeof action === "function" ? (action as (previous: T | null) => T | null)(current.current) : action;
    current.current = next;
    setRenderedConfig(next);
  }, []);
  return { config, current, setConfig };
}

export function useDebouncedSave<T>(options: DebouncedSaveOptions<T>) {
  const latest = useRef(options);
  latest.current = options;
  const owner = useRef({});
  const mounted = useRef(true);
  const sequence = useRef(0);
  const pending = useRef<{ id: number; changes: ConfigPatch[] }[]>([]);
  const timer = useRef<number | undefined>(undefined);

  const flush = useCallback(async () => {
    window.clearTimeout(timer.current);
    timer.current = undefined;
    registerPendingConfigSave(owner.current, null);
    const through = sequence.current;
    if (!pending.current.length) return;
    await queueConfigSave(async () => {
      // A reply can contain external changes. Queue only explicit edits so a
      // later request never writes an older copy of those fields back to disk.
      const changes = pending.current.filter(({ id }) => id <= through).flatMap((edit) => edit.changes);
      if (!changes.length) return;
      const saved = await latest.current.save(changes);
      pending.current = pending.current.filter(({ id }) => id > through);
      if (mounted.current) {
        const newer = pending.current.flatMap((edit) => edit.changes);
        latest.current.applySaved(applyConfigChanges(saved, newer));
      }
    });
  }, []);
  const saveAutomatically = () => {
    void flush().catch((error) => latest.current.onError?.(error));
  };
  const record = (before: T | undefined, after: T | undefined) => {
    if (before === undefined || after === undefined) return;
    const changes = configChanges(before, after);
    if (!changes.length) return;
    pending.current.push({ id: ++sequence.current, changes });
    window.clearTimeout(timer.current);
    registerPendingConfigSave(owner.current, saveAutomatically);
    timer.current = window.setTimeout(saveAutomatically, latest.current.delay ?? 900);
  };

  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      saveAutomatically();
    };
  }, []);

  return { record, flush };
}
