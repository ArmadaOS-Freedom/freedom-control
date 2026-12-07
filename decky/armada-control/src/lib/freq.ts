export function indexAtMost(list: number[], mhz: number): number {
  let index = 0;
  list.forEach((value, i) => {
    if (value <= mhz) index = i;
  });
  return index;
}

const UNDERCLOCK_OFF = new Set(["", "none", "stock", "custom"]);

export function isOverclocked(mhz: number, stock: number): boolean {
  return stock > 0 && mhz > stock;
}

export function parseCpuList(list: string): number[] {
  return list.split(",").flatMap((part) => {
    const [start, end = start] = part.trim().split("-").map(Number);
    if (!part.trim() || !Number.isInteger(start) || !Number.isInteger(end) || end < start) return [];
    return Array.from({ length: end - start + 1 }, (_, i) => start + i);
  });
}

// Roles come from the device topology cpulists when set; frequency order is
// only a fallback, since SM8650 reports its prime core below the top big cluster.
// BIG includes the prime cores, so PRIME wins where both match. Clusters a
// cpulist covers are never relabelled by the fallback.
export function clusterRoles(
  policies: { id: number; cpus?: string; khz: number[] }[],
  topology: { big?: string; prime?: string; little?: string; middle?: string } = {},
): string[] {
  const tops = policies.map((policy) => Math.max(...policy.khz));
  const roles = tops.map(() => "big");
  if (tops.length < 2) return roles;
  const highest = Math.max(...tops);
  const lowest = Math.min(...tops);
  const within = (list: string | undefined) => {
    const set = new Set(parseCpuList(list ?? ""));
    return policies.map((policy) => {
      const cpus = parseCpuList(policy.cpus ?? String(policy.id));
      return set.size > 0 && cpus.length > 0 && cpus.every((cpu) => set.has(cpu));
    });
  };
  const prime = within(topology.prime);
  const big = within(topology.big);
  const little = within(topology.little);
  const middle = within(topology.middle);
  const known = policies.map((_, i) => prime[i] || middle[i] || big[i] || little[i]);
  policies.forEach((_, i) => {
    if (prime[i]) roles[i] = "prime";
    else if (middle[i]) roles[i] = "middle";
    else if (little[i] && !big[i]) roles[i] = "little";
  });
  const top = tops.indexOf(highest);
  if (!prime.some(Boolean) && !known[top] && tops.filter((t) => t === highest).length === 1) roles[top] = "prime";
  const bottom = tops.indexOf(lowest);
  if (!little.some(Boolean) && !known[bottom] && tops.length >= 3 && lowest < highest && roles[bottom] === "big") roles[bottom] = "little";
  const bigs = roles.flatMap((role, i) => (role === "big" ? [i] : [])).sort((a, b) => tops[a] - tops[b]);
  if (bigs.length >= 2) bigs.forEach((i, rank) => (roles[i] = `big${rank + 1}`));
  return roles;
}

type CpuCaps = { [key: `cpu_max_policy${number}`]: string | number | null };

function matchingCap(caps: CpuCaps | undefined, policy: { id: number; cpus: string }): number | undefined {
  for (const id of [policy.id, ...parseCpuList(policy.cpus)]) {
    const cap = Number(caps?.[`cpu_max_policy${id}`]);
    if (cap > 0) return cap;
  }
  return undefined;
}

// Legacy profiles retain their applied caps until the user selects a frequency.
export function cpuProfileCap(
  profile: CpuCaps & { cpu_underclock: string; cpu_max: string },
  policy: { id: number; cpus: string; khz: number[] },
  deviceClass: string,
  presets?: Record<string, CpuCaps>,
): number {
  const level = profile.cpu_underclock.trim().toLowerCase();
  const explicit = matchingCap(profile, policy);
  if (level === "custom" && explicit !== undefined) return policy.khz[indexAtMost(policy.khz, explicit)];

  const top = policy.khz[policy.khz.length - 1];
  const hasExplicit = Object.entries(profile).some(([key, value]) => /^cpu_max_policy\d+$/.test(key) && Number(value) > 0);
  const tier = (hasExplicit ? explicit : matchingCap(UNDERCLOCK_OFF.has(level) ? undefined : presets?.[level], policy)) ?? top;
  const ratioLimit = Math.floor(top * Number(profile.cpu_max));
  const target = deviceClass === "SM8850" ? Math.min(tier, ratioLimit) : (presets ? tier : ratioLimit);
  return policy.khz[indexAtMost(policy.khz, target)];
}

export function gpuProfileLimits(
  profile: { gpu_min: string; gpu_max: string; gpu_min_mhz?: number | null; gpu_max_mhz?: number | null },
  hz: number[],
): { minMhz: number; maxMhz: number } {
  if (!hz.length) return { minMhz: 0, maxMhz: 0 };

  const top = hz[hz.length - 1];
  const legacyMin = Math.floor(top * Number(profile.gpu_min));
  const maxTarget = profile.gpu_max_mhz == null
    ? Math.floor(top * Number(profile.gpu_max))
    : profile.gpu_max_mhz * 1_000_000 + 999_999;
  const max = hz[indexAtMost(hz, maxTarget)];
  const min = profile.gpu_min_mhz == null
    ? hz.find((value) => value >= legacyMin) ?? hz[hz.length - 1]
    : hz[indexAtMost(hz, profile.gpu_min_mhz * 1_000_000 + 999_999)];
  return { minMhz: Math.floor(Math.min(min, max) / 1_000_000), maxMhz: Math.floor(max / 1_000_000) };
}
