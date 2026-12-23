import { MenuItem, Navigation, QuickAccessTab, afterPatch, fakeRenderComponent, findModuleChild } from "@decky/ui";
import { t } from "../i18n";
import type { GameRef } from "../types";
import { isManagedType, STEAM_SHORTCUT_APP_TYPE } from "./steamCompat";

const MENU_KEY = "freedom-game-settings";

let showGame: ((game: GameRef) => void) | null = null;
let pendingGame: GameRef | null = null;

export function onGameSettingsRequest(handler: (game: GameRef) => void) {
  showGame = handler;
  if (pendingGame) {
    const game = pendingGame;
    pendingGame = null;
    handler(game);
  }
  return () => {
    if (showGame === handler) showGame = null;
  };
}

export function openGameSettings(game: GameRef) {
  if (showGame) showGame(game);
  else pendingGame = game;
  (window as any).DeckyPluginLoader?.deckyState?.setActivePlugin?.("Freedom Control");
  Navigation.OpenQuickAccessMenu(QuickAccessTab.Decky);
}

function isLibraryMenu(value: any): boolean {
  return typeof value === "function" && typeof value.prototype?.BuildManageSubmenu === "function";
}

function libraryContextMenu() {
  // Decky 4 can inspect Steam's private module scopes; Decky 3 uses the exported wrapper.
  const dfl = (window as any).DFL;
  if (typeof dfl?.findVar === "function") {
    const menu = dfl.findVar(isLibraryMenu);
    if (isLibraryMenu(menu)) return menu;
  }
  const owner = findModuleChild((module: any) => {
    if (!module || typeof module !== "object") return undefined;
    for (const key in module) {
      try {
        if (module[key]?.toString?.().includes("().LibraryContextMenu")) return module;
      } catch {
      }
    }
    return undefined;
  });
  const wrapper = owner && Object.values(owner).find((member: any) => {
    try {
      return typeof member === "function" && member.toString().includes("navigator:");
    } catch {
      return false;
    }
  });
  const menu = wrapper && fakeRenderComponent(wrapper as any)?.type;
  return isLibraryMenu(menu) ? menu : null;
}

// Steam's library menu is internal and unversioned: if any lookup fails, the item is simply missing.
export function registerGameSettingsShortcut(): () => void {
  try {
    // Decky resolves MenuItem from Steam's code at runtime, despite its type. Left unresolved, it
    // would throw while Steam renders its own menu, outside this guard.
    const menuItem: unknown = MenuItem;
    const menu = menuItem && libraryContextMenu();
    if (!menu) return () => {};
    const patch = afterPatch(menu.prototype, "BuildManageSubmenu", function (this: any, _args: any[], ret: any) {
      try {
        const overview = this.props?.overview;
        if (overview?.appid == null || overview.app_type == null) return ret;
        const rawId = Number(overview.appid);
        if (!Number.isInteger(rawId) || rawId < -2147483648 || rawId > 4294967295) return ret;
        const appid = String(rawId >>> 0);
        const nonSteam = overview.app_type === STEAM_SHORTCUT_APP_TYPE;
        if (appid === "0" || (!nonSteam && !isManagedType(overview.app_type))) return ret;
        const game = { appid, nonSteam, name: overview.display_name || t("games.appFallback", { id: appid }) };
        const items = Array.isArray(ret) ? ret : ret?.props?.children;
        if (!Array.isArray(items) || items.some((item: any) => item?.key === MENU_KEY)) return ret;
        items.unshift(<MenuItem key={MENU_KEY} onSelected={() => openGameSettings(game)}>{t("gameLibrary.openFromMenu")}</MenuItem>);
      } catch {
      }
      return ret;
    });
    return () => patch.unpatch();
  } catch {
    return () => {};
  }
}
