import { Glob } from "bun";
import { createIndex } from "pagefind";

// Pages are indexed at their served URL (/docs/queue), not at their file (/docs/queue.html).
const urlOf = (file: string) => {
  const path = file
    .replace(/\\/g, "/")
    .replace(/\.html$/, "")
    .replace(/(^|\/)index$/, "");

  return `/${path}`;
};

const { index } = await createIndex();
if (!index) throw new Error("pagefind: could not create an index");

for (const file of new Glob("**/*.html").scanSync("dist")) {
  const { errors } = await index.addHTMLFile({ url: urlOf(file), content: await Bun.file(`dist/${file}`).text() });
  if (errors.length > 0) throw new Error(`pagefind: dist/${file}: ${errors.join("\n")}`);
}

const { errors } = await index.writeFiles({ outputPath: "dist/pagefind" });
if (errors.length > 0) throw new Error(`pagefind: ${errors.join("\n")}`);
