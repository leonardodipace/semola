import { chromium } from "playwright";

const browser = await chromium.launch();
const page = await browser.newPage({ viewport: { width: 1400, height: 900 }, deviceScaleFactor: 1 });
await page.goto(new URL("../design/wireframes/wireframes.html", import.meta.url).href);
for (const id of ["home", "home-mobile", "modules", "module", "why", "quickstart", "docs", "changelog", "manifesto", "notfound"]) {
  await page.locator(`#${id}`).screenshot({ path: `design/wireframes/${id}.png` });
}
await browser.close();
