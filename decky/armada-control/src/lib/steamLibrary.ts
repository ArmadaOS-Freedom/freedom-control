import type { InstalledGame } from "../types";

export const STEAM_SHORTCUT_APP_TYPE = 1073741824;
// Game, application and demo; exclude tools such as Proton and Steam Linux Runtime.
export function isManagedType(type: number | null | undefined): boolean {
  return type === 1 || type === 2 || type === 8;
}

export function steamAppid(value: number): string | null {
  return Number.isInteger(value) && value >= -0x80000000 && value <= 0xffffffff && value !== 0
    ? String(value >>> 0) : null;
}

function localGame(app: any): InstalledGame | null {
  const appid = steamAppid(app?.appid);
  if (!appid) return null;
  const nonSteam = app.app_type === STEAM_SHORTCUT_APP_TYPE;
  if (!nonSteam && !isManagedType(app.app_type)) return null;
  const local = app.GetPerClientData("local");
  if (!local || (!nonSteam && local.installed !== true)) return null;
  return { appid, nonSteam, name: app.display_name || "" };
}

export function localGameById(appid: string): InstalledGame | null {
  try {
    const store = (window as any).appStore;
    if (!store?.m_bIsInitialized) return null;
    const id = Number(appid);
    return localGame(store.GetAppOverviewByAppID(id))
      || (id > 0x7fffffff ? localGame(store.GetAppOverviewByAppID(id | 0)) : null);
  } catch {
    return null;
  }
}

export function readLibrary(): { games: InstalledGame[]; complete: boolean; managed: Set<string> } {
  const store = (window as any).appStore;
  const apps = store?.m_bIsInitialized && store.allApps;
  if (!Array.isArray(apps)) throw new Error("Steam library is unavailable");
  const games = new Map<string, InstalledGame>();
  const managed = new Set<string>();
  let complete = true;
  for (const app of apps) {
    try {
      const id = steamAppid(app?.appid);
      if (id && isManagedType(app.app_type)) managed.add(id);
      const game = localGame(app);
      if (game) games.set(game.appid, game);
    } catch {
      complete = false;
    }
  }
  return { games: [...games.values()], complete, managed };
}

export async function installedGames(): Promise<InstalledGame[]> {
  const { games, complete } = readLibrary();
  if (!complete) throw new Error("Steam library is still loading");
  return games;
}
