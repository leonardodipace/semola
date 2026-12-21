// Runs after `astro build`: indexes dist/ with Pagefind for the site's search. Pages are
// indexed at their served URL (/docs/queue), not at their file (/docs/queue.html).
import { Glob } from "bun";
import { createIndex } from "pagefind";

const { index } = await createIndex();
if (!index) throw new Error("pagefind: could not create an index");
for (const file of new Glob("**/*.html").scanSync("dist")) {
  const url = `/${file
    .replace(/\\/g, "/")
    .replace(/\.html$/, "")
    .replace(/(^|\/)index$/, "")}`;
  await index.addHTMLFile({ url, content: await Bun.file(`dist/${file}`).text() });
}
const { errors } = await index.writeFiles({ outputPath: "dist/pagefind" });
if (errors.length) throw new Error(`pagefind: ${errors.join("\n")}`);
