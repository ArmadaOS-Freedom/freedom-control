const PLUGIN_IMPORT = "loader/import_plugin";
type PluginEvents = {
  addEventListener(event: string, listener: () => void): unknown;
  removeEventListener(event: string, listener: () => void): void;
};

let wrappers = new Set<string>();
let revision = 0;

export function setPluginLaunchWrappers(paths: string[]): void {
  const next = new Set(paths.flatMap((path) => [path, `"${path}"`, `'${path}'`]));
  if ([...next].some((token) => !wrappers.has(token))) revision++;
  wrappers = next;
}

export function pluginWrapperRevision(): number {
  return revision;
}

export function watchPluginLaunchWrappers(read: () => Promise<string[]>, events?: PluginEvents): () => void {
  let generation = 0;
  let stopped = false;
  const refresh = () => {
    const requested = ++generation;
    void read().then((tokens) => {
      if (!stopped && requested === generation) setPluginLaunchWrappers(tokens);
    }).catch(() => {});
  };
  // An older Loader without an event still gets the declarations at startup.
  const supportsEvents = typeof events?.addEventListener === "function" && typeof events?.removeEventListener === "function";
  if (supportsEvents) events.addEventListener(PLUGIN_IMPORT, refresh);
  refresh();
  return () => {
    stopped = true;
    if (supportsEvents) events.removeEventListener(PLUGIN_IMPORT, refresh);
  };
}

/** Remove only exact wrapper words before %command%, not option values or preceding shell commands. */
export function stripPluginLaunchWrappers(prefix: string): string {
  if (!wrappers.size) return prefix;
  const words = /[;&|\n]|(?:[^\s"'\\;&|]|\\.|"(?:[^"\\]|\\.)*"|'[^']*')+/g;
  let cleaned = "";
  let offset = 0;
  for (const match of prefix.matchAll(words)) {
    const token = match[0];
    if (/^[;&|\n]$/.test(token)) {
      // Keep all commands before the last shell separator untouched.
      cleaned = "";
      offset = 0;
    } else if (wrappers.has(token)) {
      cleaned += prefix.slice(offset, match.index);
      offset = match.index + token.length;
      while (prefix[offset] === " " || prefix[offset] === "\t") offset++;
    }
  }
  return cleaned + prefix.slice(offset);
}
