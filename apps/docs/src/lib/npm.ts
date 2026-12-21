// The semola release the site pins and runs its samples against, with its publish
// date and provenance from the npm registry, read once per build. Each try
// times out after 10 s; after three failed tries, 1 s and 3 s apart, the build fails.
import { setTimeout as sleep } from "node:timers/promises";
import { mightThrow } from "semola/errors";
import semola from "../../node_modules/semola/package.json";

const fetchRegistry = async () => {
  let failure: unknown;
  for (const delay of [0, 1_000, 3_000]) {
    await sleep(delay);
    const [error, registry] = await mightThrow(
      fetch("https://registry.npmjs.org/semola", { signal: AbortSignal.timeout(10_000) }).then((response) => {
        if (!response.ok) throw new Error(`HTTP ${response.status}`);
        return response.json();
      }),
    );
    if (registry) return registry;
    failure = error;
  }
  throw new Error(`registry.npmjs.org/semola: ${failure}`);
};

const registry = await fetchRegistry();
const { version } = semola;
if (!registry.time[version]) throw new Error(`semola@${version} is not on the npm registry yet`);

export const npm = {
  version,
  publishedAt: registry.time[version] as string,
  // SLSA provenance published with the tarball; `npm audit signatures` checks it.
  provenance: Boolean(registry.versions[version]?.dist?.attestations?.provenance),
};
