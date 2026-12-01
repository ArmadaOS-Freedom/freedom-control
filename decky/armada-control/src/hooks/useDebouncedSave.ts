import { useCallback, useEffect, useRef } from "react";
import type { MutableRefObject, Dispatch, SetStateAction } from "react";
import type { Config, PanelConfig } from "../types";
import { queueConfigSave, registerPendingConfigSave } from "../lib/configSaveQueue";
import { reconcileSavedConfig } from "../lib/configReconcile";

type SaveField = "power" | "tweaks";

interface SaveJob<T> {
  submitted: T;
  origin: T;
  committed: boolean;
}

interface DebouncedSaveOptions<K extends SaveField> {
  config: PanelConfig | null;
  field: K;
  snapshot: MutableRefObject<string>;
  save: (value: Config[K], baseline: Config[K]) => Promise<Pick<Config, K>>;
  setConfig: Dispatch<SetStateAction<PanelConfig | null>>;
  onError?: (error: unknown) => void;
  delay?: number;
}

export function useDebouncedSave<K extends SaveField>(options: DebouncedSaveOptions<K>): () => Promise<void> {
  const latest = useRef(options);
  latest.current = options;
  const owner = useRef({});
  const mounted = useRef(true);
  const queued = useRef<SaveJob<Config[K]> | undefined>(undefined);
  const timer = useRef<number | undefined>(undefined);
  const clearTimer = () => {
    window.clearTimeout(timer.current);
    timer.current = undefined;
    registerPendingConfigSave(owner.current, null);
  };

  const flush = useCallback(async () => {
    clearTimer();
    const { config, field, snapshot, save, setConfig } = latest.current;
    if (!config || !snapshot.current) return;

    const fields: Partial<Config> = config;
    const submitted = fields[field];
    if (submitted === undefined) return;
    const predecessor = queued.current;
    const job: SaveJob<Config[K]> = { submitted, origin: JSON.parse(snapshot.current), committed: false };
    queued.current = job;
    try {
      await queueConfigSave(async () => {
        const baseline: Config[K] = JSON.parse(snapshot.current);
        // Acknowledged writes are part of the local base. After a failed
        // write, preserve unsaved intent by using its earlier origin instead.
        if (predecessor) job.origin = predecessor.committed ? predecessor.submitted : predecessor.origin;
        const value = reconcileSavedConfig(job.origin, baseline, submitted);
        const saved = JSON.stringify(value) === snapshot.current
          ? baseline
          : (await save(value, baseline))[field];
        snapshot.current = JSON.stringify(saved);
        job.committed = true;
        if (mounted.current) {
          setConfig((current) => {
            if (current?.[field] === undefined) return current;
            return { ...current, [field]: reconcileSavedConfig(submitted, saved, current[field]) };
          });
        }
      });
    } finally {
      if (queued.current === job) queued.current = undefined;
    }
  }, []);
  const saveAutomatically = () => {
    void flush().catch((error) => latest.current.onError?.(error));
  };

  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      saveAutomatically();
    };
  }, []);

  const value = options.config?.[options.field];
  // A value equal to the current on-disk snapshot can still supersede a
  // queued write. Schedule it too; flush compares again inside the queue.
  useEffect(() => {
    if (!value || !latest.current.snapshot.current) return;
    registerPendingConfigSave(owner.current, saveAutomatically);
    timer.current = window.setTimeout(saveAutomatically, latest.current.delay ?? 900);
    return clearTimer;
  }, [value]);

  return flush;
}
