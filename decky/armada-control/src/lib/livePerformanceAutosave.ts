import type { Tweaks } from "../types";
import type { ConfigPatch } from "./configPatch";

// Gamescope settings are refreshed by the tweak write itself. Wine topology
// is set at launch. Only these changes require reapplying the running game.
const liveKeys = ["cores", "nice", "scheduler"] as const;

function touchesLiveSetting({ path }: ConfigPatch, appid: string, key: typeof liveKeys[number]) {
  if (path[0] === "global") return path.length === 1 || (path.length === 2 && path[1] === key);
  if (path[0] !== "games") return false;
  // Resetting a game (or all games) removes an entire profile, not its individual fields.
  return path.length === 1 || (path[1] === appid &&
    (path.length === 2 || (path.length === 3 && (path[2] === key || path[2] === "enabled"))));
}

function effectiveValue(tweaks: Tweaks, appid: string, key: string) {
  const game = tweaks.games[appid];
  const value = game && game.enabled !== false && Object.prototype.hasOwnProperty.call(game, key)
    ? game[key] : tweaks.global[key];
  if (key === "scheduler") return value === "cosmos" || value === "lavd" ? value : null;
  if (key === "cores" && value === "") return null;
  return value ?? (key === "nice" ? 0 : null);
}

export async function saveTweaksWithLivePerformance({ before, changes, save, runningAppid, reapply, onLiveError }: {
  before: Tweaks | undefined;
  changes: ConfigPatch[];
  save: (changes: ConfigPatch[]) => Promise<Tweaks>;
  runningAppid: () => string | undefined;
  reapply: () => Promise<unknown>;
  onLiveError: (error: unknown) => void;
}): Promise<Tweaks> {
  const saved = await save(changes);
  if (!before) return saved;

  try {
    const appid = runningAppid();
    if (appid && liveKeys.some((key) =>
      changes.some((change) => touchesLiveSetting(change, appid, key))
        && !Object.is(effectiveValue(before, appid, key), effectiveValue(saved, appid, key)))) await reapply();
  } catch (error) {
    onLiveError(error);
  }
  return saved;
}
