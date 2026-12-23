export interface CompatTool {
  id: string;
  label: string;
}

const LEGACY_WINDOWS_COMPAT_TOOL = "proton-cachyos-11.0-arm64";

export function factoryDefaultTransition(
  explicitTool: string | undefined,
  stateLoaded: boolean,
  previousTool: string,
  defaults: string[],
  tools: CompatTool[],
): { oldTool: string; newTool: string } | "wait" | null {
  // Only an image change should move existing pins; a temporary absence is not an image change.
  const nextTool = defaults[0];
  if (explicitTool || !stateLoaded || !nextTool || previousTool === nextTool) return null;
  if (!tools.some((tool) => tool.id === nextTool)) return "wait";
  return {
    oldTool: previousTool || LEGACY_WINDOWS_COMPAT_TOOL,
    newTool: nextTool,
  };
}

export function defaultWindowsCompatTool(
  tools: CompatTool[],
  defaults: string[],
): string {
  const available = new Set(tools.map((tool) => tool.id));
  return defaults.find((tool) => available.has(tool)) || "";
}
