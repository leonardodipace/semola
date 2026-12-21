// All of the site's interactivity, in one small module. No framework.
import { mightThrow, mightThrowSync } from "semola/errors";

const $ = <T extends Element = HTMLElement>(selector: string, root: ParentNode = document) => root.querySelector<T & Element>(selector) as T | null;
const $$ = <T extends Element = HTMLElement>(selector: string, root: ParentNode = document) => [...root.querySelectorAll(selector)] as T[];

// Storage access can throw (blocked storage, sandboxed iframes, some private
// modes). Reads then return null and writes are skipped.
const readStorage = (key: string) => mightThrowSync(() => localStorage.getItem(key))[1] ?? null;
const writeStorage = (key: string, value: string) => mightThrowSync(() => localStorage.setItem(key, value));

/* Toast */
let toastTimer: number | undefined;
// The three-grain mark (Grains.astro) confirms a copy: the grains drop into place.
const grainMark = `<svg class="toast-mark" width="29" height="16" viewBox="0 0 33 18" aria-hidden="true">${[
  [7.5, 12, 5.4, 3.45, -18],
  [18, 11.4, 4.95, 3.3, 12],
  [12.9, 5.1, 4.95, 3.3, -24],
]
  .map(
    ([cx, cy, rx, ry, r]) =>
      `<g class="drop"><g transform="rotate(${r} ${cx} ${cy})"><ellipse class="shade" cx="${cx! + 0.6}" cy="${cy! + 0.6}" rx="${rx}" ry="${ry}"/><ellipse cx="${cx}" cy="${cy}" rx="${rx}" ry="${ry}"/></g></g>`,
  )
  .join("")}</svg>`;

// A short copied value (a command) is shown in mono, as it is everywhere else on the site.
const toast = (message: string, value?: string) => {
  let element = $(".toast");
  if (!element) {
    element = document.createElement("div");
    element.className = "toast";
    element.setAttribute("role", "status");
    element.setAttribute("aria-live", "polite");
    document.body.append(element);
  }
  element.innerHTML = `${grainMark}<span></span>`;
  const label = element.querySelector("span")!;
  label.textContent = value ? `${message} ` : message;
  if (value) label.append(Object.assign(document.createElement("code"), { textContent: value }));
  requestAnimationFrame(() => element!.classList.add("is-shown"));
  window.clearTimeout(toastTimer);
  toastTimer = window.setTimeout(() => element!.classList.remove("is-shown"), 1800);
};

/* Theme */
const themeLabel = () => (document.documentElement.dataset.theme === "light" ? "Switch to dark theme" : "Switch to light theme");
const syncThemeLabels = () => {
  for (const button of $$("[data-theme-toggle]")) {
    if (button.hasAttribute("data-theme-toggle-label")) button.textContent = themeLabel();
    else button.setAttribute("aria-label", themeLabel());
  }
};
syncThemeLabels();
for (const button of $$("[data-theme-toggle]")) {
  button.addEventListener("click", () => {
    const next = document.documentElement.dataset.theme === "light" ? "dark" : "light";
    document.documentElement.dataset.theme = next;
    writeStorage("theme", next);
    syncThemeLabels();
  });
}
matchMedia("(prefers-color-scheme: light)").addEventListener("change", (event) => {
  if (readStorage("theme")) return;
  document.documentElement.dataset.theme = event.matches ? "light" : "dark";
  syncThemeLabels();
});

/* Copy */
const copy = async (text: string) => {
  const [error] = await mightThrow(navigator.clipboard.writeText(text));
  if (error) {
    toast("Copy failed. Select the text to copy it");
    return false;
  }
  if (text.length > 40) toast("Copied code");
  else toast("Copied", text);
  return true;
};

document.addEventListener("click", (event) => {
  const button = (event.target as Element).closest<HTMLElement>("[data-copy], [data-copy-block]");
  if (!button) return;
  // Reference code blocks copy their own text, read at click time.
  const block = button.hasAttribute("data-copy-block") ? button.parentElement?.querySelector("pre")?.textContent?.replace(/\n$/, "") : undefined;
  const text = block ?? button.dataset.copy ?? "";
  // Nothing to copy (a block without its <pre>): do not claim a copy happened.
  if (!text) return;
  void copy(text).then((copied) => {
    if (!copied) return;
    button.classList.add("is-copied");
    window.setTimeout(() => button.classList.remove("is-copied"), 1600);
  });
});

/* Capped code blocks: Expand shows the whole block in place. */
document.addEventListener("click", (event) => {
  const button = (event.target as Element).closest<HTMLButtonElement>("[data-expand]");
  const block = button?.closest(".code");
  if (!button || !block) return;
  const before = button.getBoundingClientRect().top;
  const open = block.classList.toggle("is-expanded");
  button.setAttribute("aria-expanded", String(open));
  button.textContent = open ? "Collapse" : "Expand";
  // Collapsing shrinks the block above the reader: keep the button under the pointer.
  if (!open) {
    const keep = () => {
      const delta = button.getBoundingClientRect().top - before;
      if (Math.abs(delta) > 1) window.scrollBy(0, delta);
      if (block.getAnimations({ subtree: true }).some((animation) => animation instanceof CSSTransition)) requestAnimationFrame(keep);
    };
    requestAnimationFrame(keep);
  }
});

/* Package manager switcher */
const applyPackageManager = (pm: string) => {
  for (const group of $$("[data-install]")) {
    const option = $<HTMLButtonElement>(`[data-pm="${pm}"]`, group);
    if (!option) continue;
    for (const other of $$<HTMLButtonElement>("[data-pm]", group)) other.setAttribute("aria-pressed", String(other === option));
    const command = option.dataset.command ?? "";
    const text = $("[data-install-text]", group);
    if (text) text.textContent = command;
    const copyButton = $("[data-copy]", group);
    if (copyButton) copyButton.dataset.copy = command;
  }
};
const PACKAGE_MANAGERS = ["bun", "npm", "pnpm", "yarn"];
const savedPm = readStorage("pm");
if (savedPm && PACKAGE_MANAGERS.includes(savedPm)) applyPackageManager(savedPm);
document.addEventListener("click", (event) => {
  const option = (event.target as Element).closest<HTMLElement>("[data-pm]");
  if (!option?.dataset.pm) return;
  writeStorage("pm", option.dataset.pm);
  applyPackageManager(option.dataset.pm);
});

/* Keyboard shortcuts */
const isTyping = (target: EventTarget | null) =>
  target instanceof HTMLElement && (target.isContentEditable || ["INPUT", "TEXTAREA", "SELECT"].includes(target.tagName));

// ⌘K or Ctrl+K anywhere, and / when not typing, open search.
document.addEventListener("keydown", (event) => {
  const modifier = event.metaKey || event.ctrlKey;
  const slash = event.key === "/" && !modifier && !event.altKey && !isTyping(event.target) && !$("dialog[open]");
  if ((modifier && event.key.toLowerCase() === "k") || slash) {
    event.preventDefault();
    void openSearch();
  }
});

/* Mobile menu */
const menu = $<HTMLDialogElement>("[data-menu]");
$("[data-menu-open]")?.addEventListener("click", () => menu?.showModal());
$("[data-menu-close]")?.addEventListener("click", () => menu?.close());
menu?.addEventListener("click", (event) => {
  if ((event.target as Element).closest("a")) menu.close();
});
matchMedia("(min-width: 861px)").addEventListener("change", (event) => {
  if (event.matches) menu?.close();
});

/* Search: Pagefind's modal over the index scripts/search-index.ts writes after the build.
   Its script and styles load on first use. */
const PAGEFIND = "/pagefind/pagefind-component-ui";
const loadSearch = async () => {
  const styles = Object.assign(document.createElement("link"), { rel: "stylesheet", href: `${PAGEFIND}.css` });
  const styled = new Promise((resolve, reject) => {
    styles.onload = resolve;
    styles.onerror = reject;
  });
  document.head.append(styles);
  const [error, loaded] = await mightThrow(Promise.all([styled, import(/* @vite-ignore */ `${PAGEFIND}.js`)]));
  if (!error) return loaded;
  // A failed load takes its stylesheet with it, so a retry does not add a second one.
  styles.remove();
  throw error;
};
let searchUi: ReturnType<typeof loadSearch> | undefined;
const openSearch = async () => {
  menu?.close();
  searchUi ??= loadSearch();
  const [error] = await mightThrow(searchUi);
  if (error) {
    // Not built yet (astro dev) or offline: the next open tries again.
    searchUi = undefined;
    toast("Search could not load");
    return;
  }
  document.querySelector<HTMLElement & { open(): void }>("pagefind-modal")?.open();
};
for (const trigger of $$("[data-search-open]")) trigger.addEventListener("click", () => void openSearch());

// A malformed escape such as %E0%A4%A makes decodeURIComponent throw; keep the raw text.
const safeDecode = (text: string) => mightThrowSync(() => decodeURIComponent(text))[1] ?? text;

/* Tabs (WAI-ARIA tabs pattern, manual activation on click, automatic on arrows) */
for (const list of $$("[role=tablist]")) {
  const tabs = $$<HTMLButtonElement>("[role=tab]", list);
  // The sliding underline is measured on first use, never at load: measuring
  // forces a layout of the whole page while it is still loading.
  const indicator = list.querySelector<HTMLElement>(".indicator");
  const place = (tab: HTMLButtonElement) => {
    indicator?.style.setProperty("--x", `${tab.offsetLeft}px`);
    indicator?.style.setProperty("--w", `${tab.offsetWidth}px`);
  };
  const activate = (tab: HTMLButtonElement, focus = false) => {
    if (indicator) {
      if (!list.classList.contains("tabs-moved")) {
        const current = tabs.find((other) => other.getAttribute("aria-selected") === "true");
        if (current) place(current);
        list.classList.add("tabs-moved");
        indicator.getBoundingClientRect();
        list.classList.add("tabs-ready");
      }
      place(tab);
    }
    for (const other of tabs) {
      const active = other === tab;
      other.setAttribute("aria-selected", String(active));
      other.tabIndex = active ? 0 : -1;
      const panel = document.getElementById(other.getAttribute("aria-controls") ?? "");
      if (panel) panel.hidden = !active;
    }
    if (focus) tab.focus();
  };
  addEventListener("resize", () => {
    const current = tabs.find((tab) => tab.getAttribute("aria-selected") === "true");
    if (current && list.classList.contains("tabs-moved")) place(current);
  });
  for (const tab of tabs) {
    tab.addEventListener("click", () => activate(tab));
    tab.addEventListener("keydown", (event) => {
      const position = tabs.indexOf(tab);
      let next: HTMLButtonElement | undefined;
      if (event.key === "ArrowRight") next = tabs[(position + 1) % tabs.length];
      if (event.key === "ArrowLeft") next = tabs[(position - 1 + tabs.length) % tabs.length];
      if (event.key === "Home") next = tabs[0];
      if (event.key === "End") next = tabs[tabs.length - 1];
      if (next) {
        event.preventDefault();
        activate(next, true);
      }
    });
  }
}

/* An in-page link shows its target before the jump, so an element still waiting to be
   revealed lands where every anchor lands, fully visible. */
document.addEventListener("click", (event) => {
  const link = (event.target as Element).closest?.<HTMLAnchorElement>("a[href*='#']");
  if (!link || link.pathname !== location.pathname || !link.hash) return;
  const target = document.getElementById(safeDecode(link.hash.slice(1)));
  if (!target) return;
  const hidden = [target.closest<HTMLElement>("[data-reveal]"), ...target.querySelectorAll<HTMLElement>("[data-reveal]")];
  for (const element of hidden) {
    if (!element || element.classList.contains("is-visible")) continue;
    element.style.transition = "none";
    element.classList.add("is-visible");
    requestAnimationFrame(() => requestAnimationFrame(() => element.style.removeProperty("transition")));
  }
});

/* Reveal on scroll. Anything already on screen is shown at once. */
const revealables = $$("[data-reveal]");
if (revealables.length) {
  let armed = false;
  const observer = new IntersectionObserver(
    (entries) => {
      for (const entry of entries) {
        if (!entry.isIntersecting) continue;
        entry.target.classList.add("is-visible");
        observer.unobserve(entry.target);
      }
      if (!armed) {
        armed = true;
        document.documentElement.classList.add("reveal-armed");
      }
    },
    { rootMargin: "0px 0px -8% 0px" },
  );
  // The observer reports elements already on screen in its first callback,
  // without forcing a synchronous layout per element here.
  for (const element of revealables) observer.observe(element);
}
