// The latest semola release, read from the npm registry once per build. A failed
// request fails the build.
const response = await fetch("https://registry.npmjs.org/semola");
if (!response.ok) throw new Error(`registry.npmjs.org/semola: HTTP ${response.status}`);
const registry = await response.json();
const latest: string = registry["dist-tags"].latest;

export const npm = {
  latest,
  publishedAt: registry.time[latest] as string,
  // SLSA provenance published with the tarball; `npm audit signatures` checks it.
  provenance: Boolean(registry.versions[latest]?.dist?.attestations?.provenance),
};
