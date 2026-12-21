import { setTimeout as sleep } from "node:timers/promises";
import { mightThrow } from "semola/errors";
import semola from "../../node_modules/semola/package.json";

type Registry = {
  time: Record<string, string>;
  versions: Record<string, { dist?: { attestations?: { provenance?: unknown } } }>;
};

const RETRY_DELAYS_MS = [0, 1_000, 3_000];
const TIMEOUT_MS = 10_000;

const fetchRegistryOnce = async () => {
  const response = await fetch("https://registry.npmjs.org/semola", { signal: AbortSignal.timeout(TIMEOUT_MS) });
  if (!response.ok) throw new Error(`HTTP ${response.status}`);

  const registry: Registry = await response.json();

  return registry;
};

// Read once per build; the build fails if the registry is still unreachable after the retries.
const fetchRegistry = async () => {
  let failure: Error | null = null;

  for (const delay of RETRY_DELAYS_MS) {
    await sleep(delay);

    const [error, registry] = await mightThrow(fetchRegistryOnce());
    if (registry) return registry;

    failure = error;
  }

  throw new Error(`registry.npmjs.org/semola: ${failure}`);
};

const registry = await fetchRegistry();
const { version } = semola;
const publishedAt = registry.time[version];
if (!publishedAt) throw new Error(`semola@${version} is not on the npm registry yet`);

export const npm = {
  version,
  publishedAt,
  // SLSA provenance published with the tarball; `npm audit signatures` checks it.
  provenance: Boolean(registry.versions[version]?.dist?.attestations?.provenance),
};
