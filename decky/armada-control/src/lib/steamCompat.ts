import {
  defaultWindowsCompatTool,
  type CompatTool,
} from "./protonPolicy";
import { readCompatTools } from "./compatTools";
import { getCompatManagerTools } from "./compatManager";
import { SteamSettingWrites } from "./steamSettingWrites";
import { pluginWrapperRevision, stripPluginLaunchWrappers } from "./pluginLaunchWrappers";
import { isManagedType, localGameById, readLibrary, STEAM_SHORTCUT_APP_TYPE } from "./steamLibrary";
export { isManagedType, STEAM_SHORTCUT_APP_TYPE } from "./steamLibrary";
export {
  defaultWindowsCompatTool,
} from "./protonPolicy";
export type { CompatTool } from "./protonPolicy";

export interface CompatState {
  tool: string;
  priority: number;
}

type CompatRoute = "windows" | "linux";

const apps = () => window.SteamClient?.Apps;

export const USE_DEFAULT_COMPAT = "__armada_default__";
export const FOLLOW_STEAM_COMPAT = "__steam_default__";
let windowsCompatTool = "";
let windowsCompatDefaults: string[] = [];
let autoApplyCompat = true;
let compatHistoryReadable = true;
let compatPolicyRevision = 0;
const gameCompatChoices = new Map<string, string>();
const handledAppids = new Set<string>();
let protonToolsCache: CompatTool[] = [];
let protonToolsCachedAt = 0;
let protonToolsRequest: Promise<CompatTool[]> | null = null;

export function setWindowsCompatTool(toolName: string | undefined): void {
  windowsCompatTool = toolName || "";
  compatPolicyRevision++;
}

export function getCompatPolicyRevision(): number {
  return compatPolicyRevision;
}

// A saved default can name a tool a later release stopped shipping.
async function effectiveWindowsCompatTool(): Promise<string> {
  if (windowsCompatTool === FOLLOW_STEAM_COMPAT) return FOLLOW_STEAM_COMPAT;
  const tools = await getProtonTools();
  if (!tools.length) return "";
  if (windowsCompatTool && tools.some((tool) => tool.id === windowsCompatTool)) return windowsCompatTool;
  return defaultWindowsCompatTool(tools, windowsCompatDefaults);
}

// Steam keeps reporting stale details for an app whose tool went missing, so a write
// to one can never be confirmed; take the call at its word.
async function repinToTool(appid: string, tool: string): Promise<boolean> {
  try {
    await specifyCompatTool(appid, tool);
  } catch (error) {
    return false;
  }
  markCompatHandled(appid);
  return true;
}

export function configureCompatPolicy(
  toolName: string | undefined,
  autoApply: boolean,
  appids: string[],
  defaults: string[] = [],
  games: Record<string, { enabled?: boolean; steamCompatTool?: string }> = {},
  applyGlobalSettings = true,
  historyReadable = true,
): void {
  for (const [appid, game] of Object.entries(games)) {
    if (game.enabled !== false && game.steamCompatTool && !gameCompatChoices.has(appid)) {
      setGameCompatChoice(appid, game.steamCompatTool);
    }
  }
  windowsCompatDefaults = defaults.map(String).filter(Boolean);
  if (applyGlobalSettings) {
    setWindowsCompatTool(toolName);
    autoApplyCompat = autoApply;
  }
  if (!historyReadable) autoApplyCompat = false;
  compatHistoryReadable = historyReadable;
  // The panel can mark a manual choice while startup RPCs are still resolving.
  appids = [...appids, ...handledAppids];
  handledAppids.clear();
  for (const appid of appids) {
    const id = String(appid);
    if (/^\d+$/.test(id)) handledAppids.add(id);
  }
}

export function setAutoApplyCompat(enabled: boolean): void {
  autoApplyCompat = enabled;
  compatPolicyRevision++;
}

export function setGameCompatChoice(appid: string, tool?: string): void {
  // The empty entry records a manual reset during startup, but does not block factory defaults.
  gameCompatChoices.set(appid, tool === USE_DEFAULT_COMPAT ? "" : tool || "");
}

export function handledGameAppids(): string[] {
  return Array.from(handledAppids).sort((a, b) => Number(a) - Number(b));
}

export function markCompatHandled(appid: string): boolean {
  const size = handledAppids.size;
  handledAppids.add(appid);
  return handledAppids.size !== size;
}

export async function getProtonTools(refresh = false): Promise<CompatTool[]> {
  if (!refresh && protonToolsCache.length && Date.now() - protonToolsCachedAt < 5000) return protonToolsCache;
  if (protonToolsRequest) return protonToolsRequest;
  protonToolsRequest = (async () => {
    try {
      // Steam exposes Proton globally; per-app Linux runtimes only appear in available tools.
      const tools = await readCompatTools(window.SteamClient, getCompatManagerTools);
      protonToolsCache = tools;
      protonToolsCachedAt = Date.now();
      return tools;
    } catch (error) {
      protonToolsCache = [];
      return [];
    } finally {
      protonToolsRequest = null;
    }
  })();
  return protonToolsRequest;
}

// A game's supported tools per Steam's OS filtering (Proton, plus SLR for a Linux depot); for the per-game picker.
export async function getAppCompatTools(appid: string): Promise<CompatTool[]> {
  try {
    return await readCompatTools(window.SteamClient, getCompatManagerTools, Number(appid));
  } catch (error) {
    return [];
  }
}

function appDetails(appid: string): any {
  try {
    return window.appDetailsStore?.GetAppDetails?.(Number(appid)) || null;
  } catch (error) {
    return null;
  }
}

// Steam can report its automatic choice after a pin is cleared. Compare the
// explicit mapping rather than the name of the automatically selected tool.
const nativeCompatTool = (details: any): string | undefined => typeof details?.strCompatToolName === "string"
  ? (Number(details.nCompatToolPriority || 0) >= 250 ? details.strCompatToolName : "") : undefined;
const compatWrites = new SteamSettingWrites<string, string>();

export async function resolveCompatState(appid: string): Promise<CompatState | null> {
  let details: any;
  const tool = await compatWrites.readAsync(appid, async () => {
    const cached = appDetails(appid);
    details = nativeCompatTool(cached) !== undefined ? cached : await resolveDetails(appid);
    return nativeCompatTool(details);
  });
  if (tool === undefined) return null;
  const priority = Number(details?.nCompatToolPriority || 0);
  if (tool) return { tool, priority: tool === nativeCompatTool(details) ? priority : 250 };
  return { tool: String(details?.strCompatToolName || ""), priority: priority >= 250 ? 0 : priority };
}

export function compatSelection(state: CompatState | null, defaultTool?: string): string {
  if (!state || !state.tool || state.priority < 250) return FOLLOW_STEAM_COMPAT;
  return state.tool === (defaultTool || windowsCompatTool) ? USE_DEFAULT_COMPAT : state.tool;
}

export async function specifyCompatTool(appid: string, toolName: string): Promise<void> {
  const store = apps();
  if (!store?.SpecifyCompatTool) throw new Error("Steam compatibility settings are unavailable");
  const tool = toolName === FOLLOW_STEAM_COMPAT ? "" : toolName;
  await compatWrites.write(appid, tool, () => nativeCompatTool(appDetails(appid)),
    () => store.SpecifyCompatTool(Number(appid), tool));
}

const delay = (ms: number) => new Promise<void>((resolve) => window.setTimeout(resolve, ms));

function requestAppDetails(appid: string): void {
  // Not in @decky/ui's type defs (incomplete); exists on the runtime store.
  try {
    (window.appDetailsStore as any)?.RequestAppDetails?.(Number(appid));
  } catch (error) {
  }
}

// Absolute path: launch options run via a shell without /usr/libexec on PATH.
const LAUNCH_WRAPPER = "/usr/libexec/armada/armada-game-launch";
const COMMAND_TOKEN = "%command%";
const DEFAULT_LAUNCH_OPTIONS = `${LAUNCH_WRAPPER} ${COMMAND_TOKEN}`;

// null when already wrapped (idempotent); preserves user options around %command%.
export function wrapLaunchOptions(current: string): string | null {
  const opts = current || "";
  const trimmed = opts.trim();
  if (!trimmed || [LAUNCH_WRAPPER, `"${LAUNCH_WRAPPER}"`, `'${LAUNCH_WRAPPER}'`].includes(trimmed)) {
    return DEFAULT_LAUNCH_OPTIONS;
  }
  const command = opts.indexOf(COMMAND_TOKEN);
  if (command === -1) return opts.includes(LAUNCH_WRAPPER) ? null : `${DEFAULT_LAUNCH_OPTIONS} ${opts}`;
  const original = opts.slice(0, command);
  const prefix = stripPluginLaunchWrappers(original);
  if (prefix.includes(LAUNCH_WRAPPER)) return prefix === original ? null : prefix + opts.slice(command);
  if (prefix && !/[\s("';&|]$/.test(prefix)) return null;
  return prefix + DEFAULT_LAUNCH_OPTIONS + opts.slice(command + COMMAND_TOKEN.length);
}

async function resolveDetails(appid: string, attempts = 5): Promise<any> {
  for (let i = 0; i < attempts; i++) {
    const details = await subscribeAppDetails(appid);
    if (details) return details;
    requestAppDetails(appid);
    await delay(250);
  }
  return appDetails(appid);
}

function subscribeAppDetails(appid: string): Promise<any> {
  return waitForAppDetails(appid, () => true).promise;
}

function resolveSettledCompatDetails(appid: string, track?: TrackBinding): Promise<any> {
  return refreshAppDetails(appid, (details) => typeof details.strCompatToolName === "string", track, true);
}

type TrackBinding = (cancel: () => void) => () => void;

async function refreshAppDetails(appid: string, accepts: (details: any) => boolean, track?: TrackBinding, settleEmpty = false): Promise<any> {
  const waiter = waitForAppDetails(appid, accepts, 1500, 250, settleEmpty);
  const release = track?.(waiter.cancel);
  requestAppDetails(appid);
  try {
    return await waiter.promise;
  } finally {
    release?.();
  }
}

function overviewType(appid: string): number | null {
  try {
    return (window as any).appStore?.GetAppOverviewByAppID?.(Number(appid))?.app_type ?? null;
  } catch {
    return null;
  }
}

// Polls because overviews load a beat after plugin init.
async function resolveOverviewType(appid: string): Promise<number | null> {
  for (let i = 0; i < 5; i++) {
    const type = overviewType(appid);
    if (type !== null) return type;
    await delay(1000);
  }
  return null;
}

async function resolveCompatRoute(currentTool: string): Promise<CompatRoute | null> {
  if (!currentTool) return "linux";
  const protonTools = await getProtonTools();
  if (!protonTools.length) return null;
  return protonTools.some((tool) => tool.id === currentTool) ? "windows" : "linux";
}

function waitForAppDetails(
  appid: string,
  accepts: (details: any) => boolean,
  timeoutMs = 1000,
  refreshMs = 0,
  settleEmpty = false,
): { promise: Promise<any>; cancel: () => void } {
  let cancel = () => {};
  const promise = new Promise<any>((resolve) => {
    const store = apps();
    if (!store?.RegisterForAppDetails) {
      resolve(null);
      return;
    }
    let done = false;
    let handle: any;
    let timeout: number | undefined;
    let refresh: number | undefined;
    let emptyTimer: number | undefined;
    let unregisterPending = false;
    const finish = (details: any) => {
      if (done) return;
      done = true;
      if (timeout !== undefined) window.clearTimeout(timeout);
      if (refresh !== undefined) window.clearInterval(refresh);
      if (emptyTimer !== undefined) window.clearTimeout(emptyTimer);
      if (handle) {
        try {
          handle.unregister?.();
        } catch (error) {
        }
      } else {
        unregisterPending = true;
      }
      resolve(details || null);
    };
    cancel = () => finish(null);
    const accept = (details: any) => {
      if (done || !details || !accepts(details)) return;
      if (!settleEmpty || String(details.strCompatToolName || "")) {
        finish(details);
      } else if (emptyTimer === undefined) {
        emptyTimer = window.setTimeout(() => finish(details), 500);
      }
    };
    try {
      handle = store.RegisterForAppDetails(Number(appid), accept);
      if (unregisterPending) handle?.unregister?.();
    } catch (error) {
      finish(null);
      return;
    }
    if (!done) {
      timeout = window.setTimeout(() => finish(null), timeoutMs);
      if (refreshMs > 0) refresh = window.setInterval(() => requestAppDetails(appid), refreshMs);
    }
  });
  return { promise, cancel };
}

async function clearCompatToolAndResolveRoute(appid: string): Promise<CompatRoute | null> {
  const waiter = waitForAppDetails(
    appid,
    (details) => Number(details.nCompatToolPriority || 0) < 250,
    5000,
    250,
    true,
  );
  try {
    await specifyCompatTool(appid, "");
  } catch (error) {
    waiter.cancel();
    return null;
  }
  requestAppDetails(appid);
  const details = await waiter.promise;
  if (!details) return null;
  return resolveCompatRoute(String(details.strCompatToolName || ""));
}

async function applyCompatDefaultForRoute(appid: string, route: CompatRoute | null, active = () => true, track?: TrackBinding): Promise<boolean> {
  if (!active()) return false;
  if (windowsCompatTool === FOLLOW_STEAM_COMPAT) return repinToTool(appid, "");
  if (route === null) return false;
  if (route === "linux") {
    markCompatHandled(appid);
    return true;
  }
  const revision = compatPolicyRevision;
  const tool = await effectiveWindowsCompatTool();
  if (!tool || !active() || revision !== compatPolicyRevision) return false;
  const waiter = waitForAppDetails(
    appid,
    (details) => Number(details.nCompatToolPriority || 0) >= 250
      && String(details.strCompatToolName || "") === tool,
    5000,
    250,
  );
  const release = track?.(waiter.cancel);
  try {
    await specifyCompatTool(appid, tool);
    requestAppDetails(appid);
    if (!(await waiter.promise) || !active()) return false;
    markCompatHandled(appid);
    return true;
  } catch {
    waiter.cancel();
    return false;
  } finally {
    release?.();
  }
}

async function applyLaunchWrapperToGame(appid: string, active: () => boolean, track?: TrackBinding): Promise<boolean> {
  if (!active() || !localGameById(appid)) return false;
  const details = await refreshAppDetails(appid, (entry) => typeof entry.strLaunchOptions === "string", track);
  if (!details || !active() || !localGameById(appid)) return false;
  const next = wrapLaunchOptions(details.strLaunchOptions);
  if (next === null) return true;
  const store = apps();
  if (!store?.SetAppLaunchOptions) return false;
  try {
    await store.SetAppLaunchOptions(Number(appid), next);
    return true;
  } catch (error) {
    return false;
  }
}

export async function resetLaunchOptionsForGame(appid: string, attempts = 3): Promise<boolean> {
  for (let attempt = 0; attempt < attempts; attempt++) {
    const type = await resolveOverviewType(appid);
    if (type !== null) {
      if (!isManagedType(type)) return true;
      const store = apps();
      if (store?.SetAppLaunchOptions) {
        try {
          await store.SetAppLaunchOptions(Number(appid), DEFAULT_LAUNCH_OPTIONS);
          return true;
        } catch (error) {
        }
      }
    }
    if (attempt + 1 < attempts) await delay(500);
  }
  return false;
}

async function applyWindowsCompatDefault(appid: string, active: () => boolean, track?: TrackBinding): Promise<void> {
  if (!active() || handledAppids.has(appid) || gameCompatChoices.get(appid)) return;
  const revision = compatPolicyRevision;
  const details = await resolveSettledCompatDetails(appid, track);
  const eligible = () => active() && revision === compatPolicyRevision && !handledAppids.has(appid)
    && !gameCompatChoices.get(appid) && localGameById(appid)?.nonSteam === false;
  if (!details || !eligible()) return;
  if (!compatHistoryReadable || !autoApplyCompat || windowsCompatTool === FOLLOW_STEAM_COMPAT || Number(details.nCompatToolPriority || 0) >= 250) {
    markCompatHandled(appid);
    return;
  }
  const route = await resolveCompatRoute(details.strCompatToolName);
  await applyCompatDefaultForRoute(appid, route, eligible, track);
}

// Steam reports an unresolvable tool as unset, so oldTool matches nothing; pinnedAppids carries those games.
export async function migrateWindowsCompatTool(
  appids: string[],
  oldTool: string,
  newTool: string,
  pinnedAppids?: string[] | null,
  active = () => true,
  track?: TrackBinding,
): Promise<boolean> {
  if (!oldTool || oldTool === newTool) return true;
  if (!active()) return false;
  if (newTool !== FOLLOW_STEAM_COMPAT) {
    const protonTools = await getProtonTools();
    if (!active() || !protonTools.some((tool) => tool.id === newTool)) return false;
  }
  const revision = compatPolicyRevision;
  const current = () => active() && revision === compatPolicyRevision;
  let complete = true;
  const pinned = new Set(pinnedAppids ?? []);
  await forEachGame(appids, current, async (appid) => {
    if (gameCompatChoices.get(appid)) return;
    const type = track ? overviewType(appid) : await resolveOverviewType(appid);
    if (!current() || !isManagedType(type)) return;
    const details = await resolveSettledCompatDetails(appid, track);
    if (!details) { complete = false; return; }
    const priority = Number(details.nCompatToolPriority || 0);
    const currentTool = details.strCompatToolName;
    // Steam drops a dangling pin from app details but retains it in config.vdf.
    const matches = priority >= 250 ? currentTool === oldTool
      : pinned.has(appid) || (oldTool === FOLLOW_STEAM_COMPAT && await resolveCompatRoute(currentTool) === "windows");
    if (matches && current() && !gameCompatChoices.get(appid) && !(await repinToTool(appid, newTool))) complete = false;
  });
  return current() && complete;
}

export async function resetCompatToolToDefault(appid: string, pinnedAppids?: string[] | null): Promise<string> {
  const type = await resolveOverviewType(appid);
  if (type === STEAM_SHORTCUT_APP_TYPE) {
    // Windows and Android shortcuts can depend on their existing Proton or Lepton pin.
    const state = await resolveCompatState(appid);
    return state && state.priority >= 250 ? state.tool : "";
  }
  if (!isManagedType(type)) return "";
  const tool = await effectiveWindowsCompatTool();
  if (tool === FOLLOW_STEAM_COMPAT) {
    await specifyCompatTool(appid, "");
    markCompatHandled(appid);
    return "";
  }
  // Clearing first needs a default to put back and a known pin state; null is unknown.
  if (!tool || pinnedAppids === null) {
    const state = await resolveCompatState(appid);
    return state && state.priority >= 250 ? state.tool : "";
  }
  // A dangling pin reads as unset, so clearing it first would route the game as Linux.
  if (pinnedAppids?.includes(appid)) return (await repinToTool(appid, tool)) ? tool : "";
  const route = await clearCompatToolAndResolveRoute(appid);
  const applied = await applyCompatDefaultForRoute(appid, route);
  return applied && route === "windows" ? tool : "";
}

export async function resetAllGamePolicies(appids: string[], pinnedAppids?: string[] | null): Promise<void> {
  await getProtonTools(true);
  const tool = await effectiveWindowsCompatTool();
  // null pin state is unknown, so leave mappings alone rather than risk stranding one.
  const canResetCompat = Boolean(tool) && pinnedAppids !== null;
  const pinned = pinnedAppids ? new Set(pinnedAppids.map(String)) : null;
  let next = 0;
  const worker = async () => {
    while (next < appids.length) {
      const appid = appids[next++];
      const type = await resolveOverviewType(appid);
      if (!isManagedType(type)) continue;
      if (tool === FOLLOW_STEAM_COMPAT) {
        await repinToTool(appid, "");
      } else if (canResetCompat && pinned?.has(appid)) {
        await repinToTool(appid, tool);
      } else if (canResetCompat) {
        await applyCompatDefaultForRoute(appid, await clearCompatToolAndResolveRoute(appid));
      }
      await resetLaunchOptionsForGame(appid);
    }
  };
  await Promise.all(Array.from({ length: Math.min(10, appids.length) }, worker));
}

// Unknown app_type (overview not loaded yet) is treated as a game so a real game is never hidden.
export function isGameApp(appid: string): boolean {
  try {
    const type = (window as any).appStore?.GetAppOverviewByAppID?.(Number(appid))?.app_type;
    return type == null || isManagedType(type);
  } catch (error) {
    return true;
  }
}

export function isNonSteamApp(appid: string): boolean {
  try {
    return (window as any).appStore?.GetAppOverviewByAppID?.(Number(appid))?.app_type
      === STEAM_SHORTCUT_APP_TYPE;
  } catch (error) {
    return false;
  }
}

export async function resolveProfileAppids(appids: string[]): Promise<string[]> {
  const games: string[] = [];
  let next = 0;
  const worker = async () => {
    while (next < appids.length) {
      const appid = appids[next++];
      const type = await resolveOverviewType(appid);
      if (isManagedType(type) || type === STEAM_SHORTCUT_APP_TYPE) games.push(appid);
    }
  };
  await Promise.all(Array.from({ length: Math.min(10, appids.length) }, worker));
  return games;
}

async function forEachGame<T>(games: T[], active: () => boolean, apply: (game: T) => Promise<void>) {
  let next = 0;
  const worker = async () => {
    while (active() && next < games.length) await apply(games[next++]);
  };
  await Promise.all(Array.from({ length: Math.min(10, games.length) }, worker));
}

export async function sweepInstalledGames(
  games: Array<{ appid: string; nonSteam?: boolean }>,
  active = () => true,
  wrapped = new Set<string>(),
  applyCompat = (_appid: string) => true,
  track?: TrackBinding,
): Promise<void> {
  await forEachGame(games, active, async ({ appid, nonSteam }) => {
    if (!wrapped.has(appid) && await applyLaunchWrapperToGame(appid, active, track)) wrapped.add(appid);
    if (!nonSteam && applyCompat(appid)) await applyWindowsCompatDefault(appid, active, track);
  });
}

const isNonWindowsTool = (tool: string) => /^(?:steamlinuxruntime|lepton)/i.test(tool);
const selectableWindowsTool = (tool?: string): tool is string => !!tool && tool !== USE_DEFAULT_COMPAT
  && tool !== FOLLOW_STEAM_COMPAT && !isNonWindowsTool(tool);

export async function reconcileToolPins(
  pins: Record<string, string>, tools: CompatTool[], managed: Set<string>, active: () => boolean, track: TrackBinding,
): Promise<boolean> {
  const revision = compatPolicyRevision;
  const current = () => active() && revision === compatPolicyRevision;
  const listed = (tool: string) => tools.some(({ id }) => id === tool);
  const factory = defaultWindowsCompatTool(tools, windowsCompatDefaults);
  const fallback = windowsCompatTool === FOLLOW_STEAM_COMPAT ? "" : listed(windowsCompatTool) ? windowsCompatTool : factory;
  let complete = true;
  const steamDefault = pins["0"];
  const settings = window.SteamClient?.Settings;
  const brokenSteamDefault = !!steamDefault && !isNonWindowsTool(steamDefault) && !listed(steamDefault);
  let steamDefaultRepaired = false;
  if (current() && brokenSteamDefault) {
    if (!factory || !settings?.SpecifyGlobalCompatTool) complete = false;
    else {
      try {
        await settings.SpecifyGlobalCompatTool(factory);
        steamDefaultRepaired = true;
      } catch { complete = false; }
    }
  }
  const candidates = [...managed].filter((appid) => {
    const pin = pins[appid];
    const choice = gameCompatChoices.get(appid);
    return (pin && !listed(pin) && !isNonWindowsTool(pin)) || (selectableWindowsTool(choice) && choice !== pin);
  });
  await forEachGame(candidates, current, async (appid) => {
    const pin = pins[appid];
    const choice = gameCompatChoices.get(appid);
    let available: CompatTool[];
    try {
      available = await readCompatTools(window.SteamClient, getCompatManagerTools, Number(appid));
    } catch {
      complete = false;
      return;
    }
    const hasTool = (id: string) => listed(id) || available.some((tool) => tool.id === id);
    const dangling = !!pin && !isNonWindowsTool(pin) && !hasTool(pin);
    const wanted = selectableWindowsTool(choice) ? choice : "";
    const restore = !!wanted && hasTool(wanted) && (dangling || (!!pin && (pin === fallback || pin === factory)));
      if (!restore && !dangling) return;
      if (!current() || !isManagedType(overviewType(appid))) return;
    const details = await resolveSettledCompatDetails(appid, track);
    if (!details) { complete = false; return; }
    if (!current() || !isManagedType(overviewType(appid)) || choice !== gameCompatChoices.get(appid)) return;
    if (/^lepton/i.test(details.strCompatToolName)) return;
    if (Number(details.nCompatToolPriority || 0) >= 250 && (!restore || dangling || details.strCompatToolName !== pin)) return;
    const followsSteam = choice === FOLLOW_STEAM_COMPAT || (!wanted && windowsCompatTool === FOLLOW_STEAM_COMPAT);
    // Clearing a dangling pin is only safe if Steam's own mapping is healthy or was repaired.
    if (!restore && followsSteam && brokenSteamDefault && !steamDefaultRepaired) { complete = false; return; }
    const replacement = fallback || (wanted ? factory : "");
    if (!restore && !replacement && !followsSteam) return;
    if (!(await repinToTool(appid, restore ? wanted : followsSteam ? "" : replacement))) complete = false;
  });
  return complete && current();
}

type Startup = (managed: Set<string>, active: () => boolean, track: TrackBinding) => Promise<{
  done: boolean;
  pins?: Record<string, string>;
}>;

export function registerLibraryWatcher(onStartup: Startup, onHandledChange: () => void): () => void {
  const wrapped = new Set<string>();
  const bindings = new Set<() => void>();
  let stopped = false;
  let running = false;
  let startupDone = false;
  let pins: Record<string, string> | undefined;
  let previous: Set<string> | undefined;
  let startupLibrary: Set<string> | undefined;
  let wrapperRevision = pluginWrapperRevision();
  const active = () => !stopped;
  const track: TrackBinding = (cancel) => {
    if (stopped) cancel();
    else bindings.add(cancel);
    return () => bindings.delete(cancel);
  };
  const refresh = async () => {
    if (stopped || running) return;
    running = true;
    const before = handledAppids.size;
    try {
      const { games, complete, managed } = readLibrary();
      const nextWrapperRevision = pluginWrapperRevision();
      if (nextWrapperRevision !== wrapperRevision) {
        wrapperRevision = nextWrapperRevision;
        wrapped.clear();
      }
      if (complete) {
        const present = new Set(games.map(({ appid }) => appid));
        for (const id of wrapped) if (!present.has(id)) wrapped.delete(id);
      }
      await sweepInstalledGames(games, active, wrapped, () => false, track);
      if (!active()) return;
      // Even an initialized Steam store can expose an incomplete set across several polls.
      // Revisit startup policy when a previously unseen library overview arrives.
      const stable = complete && previous?.size === managed.size && [...managed].every(id => previous?.has(id));
      if (stable && (!startupDone || [...managed].some(id => !startupLibrary?.has(id)))) {
        try {
          const result = await onStartup(managed, active, track);
          startupDone = result.done;
          if (startupDone) startupLibrary = managed;
          pins = result.pins;
        } catch {
          // A failed config/tool read is unknown, not an empty map. Launch options can still be wrapped.
          pins = undefined;
        }
      }
      previous = complete ? managed : undefined;
      // Never let the initial auto-pin sweep overwrite a persisted mapping that Steam reports as unset.
      await forEachGame(games, active, async ({ appid, nonSteam }) => {
        if (!nonSteam && stable && (pins ? !pins[appid] : startupDone)) await applyWindowsCompatDefault(appid, active, track);
      });
    } catch {
      previous = undefined;
    } finally {
      if (!stopped && handledAppids.size !== before) onHandledChange();
      running = false;
    }
  };
  const timer = window.setInterval(refresh, 2000);
  void refresh();
  return () => {
    stopped = true;
    window.clearInterval(timer);
    for (const cancel of bindings) cancel();
    bindings.clear();
  };
}
