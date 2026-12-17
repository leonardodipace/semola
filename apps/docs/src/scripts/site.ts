// All of the site's interactivity, in one small module. No framework.

type PlausibleFn = ((event: string, options?: { props?: Record<string, string> }) => void) & { q?: unknown[] };
declare global {
  interface Window {
    plausible?: PlausibleFn;
  }
}

const $ = <T extends Element = HTMLElement>(selector: string, root: ParentNode = document) => root.querySelector<T & Element>(selector) as T | null;
const $$ = <T extends Element = HTMLElement>(selector: string, root: ParentNode = document) => [...root.querySelectorAll(selector)] as T[];

/* Analytics: Plausible-compatible, cookie-free. The script itself only loads on the production host. */
window.plausible =
  window.plausible ??
  Object.assign((...args: unknown[]) => {
    (window.plausible!.q = window.plausible!.q ?? []).push(args);
  }, {});

const track = (event: string, props?: Record<string, string>) => {
  window.plausible?.(event, props ? { props } : undefined);
};

document.addEventListener("click", (event) => {
  const target = (event.target as Element).closest<HTMLElement>("[data-event]");
  if (!target?.dataset.event) return;
  const props = target.dataset.eventProps ? JSON.parse(target.dataset.eventProps) : undefined;
  track(target.dataset.event, props);
});

const pageEvent = document.body.dataset.pageEvent;
if (pageEvent === "404") {
  track("404", { path: location.pathname, referrer: document.referrer || "direct" });
} else if (pageEvent) {
  track(pageEvent);
}

// Storage access can throw (blocked storage, sandboxed iframes, some private
// modes). Reads then return null and writes are skipped.
const readStorage = (storage: Storage, key: string) => {
  try {
    return storage.getItem(key);
  } catch {
    return null;
  }
};

const writeStorage = (storage: Storage, key: string, value: string) => {
  try {
    storage.setItem(key, value);
  } catch {}
};

if (location.pathname.startsWith("/docs") && !location.pathname.startsWith("/docs/getting-started")) {
  if (!readStorage(sessionStorage, "docs-entered")) {
    writeStorage(sessionStorage, "docs-entered", "1");
    track("Docs Entered", { page: location.pathname });
  }
}

/* Toast */
let toastTimer: number | undefined;
// The three-grain mark (Grains.astro) confirms a copy: the grains drop into place.
const grainMark = `<svg class="toast-mark" width="29" height="16" viewBox="0 0 33 18" aria-hidden="true">${[
  [7.5, 12, 5.4, 3.45, -18],
  [18, 11.4, 4.95, 3.3, 12],
  [12.9, 5.1, 4.95, 3.3, -24],
]
  .map(([cx, cy, rx, ry, r]) => `<g class="drop"><g transform="rotate(${r} ${cx} ${cy})"><ellipse class="shade" cx="${cx! + 0.6}" cy="${cy! + 0.6}" rx="${rx}" ry="${ry}"/><ellipse cx="${cx}" cy="${cy}" rx="${rx}" ry="${ry}"/></g></g>`)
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
    writeStorage(localStorage, "theme", next);
    syncThemeLabels();
  });
}
matchMedia("(prefers-color-scheme: light)").addEventListener("change", (event) => {
  if (readStorage(localStorage, "theme")) return;
  document.documentElement.dataset.theme = event.matches ? "light" : "dark";
  syncThemeLabels();
});

/* Modifier key label */
const isMac = /Mac|iPhone|iPad/.test(navigator.platform || navigator.userAgent);
if (!isMac) {
  for (const kbd of $$("[data-mod-key]")) kbd.textContent = "Ctrl K";
}

/* Copy */
// Older browsers and insecure contexts have no clipboard API: copy from an off-screen textarea.
const copyWithSelection = (text: string) => {
  const area = document.createElement("textarea");
  area.value = text;
  area.setAttribute("readonly", "");
  area.style.position = "fixed";
  area.style.top = "-9999px";
  document.body.append(area);
  area.select();
  const copied = document.execCommand("copy");
  area.remove();
  return copied;
};

const copy = async (text: string) => {
  let copied = true;
  try {
    await navigator.clipboard.writeText(text);
  } catch {
    copied = copyWithSelection(text);
  }
  if (!copied) {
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
const savedPm = readStorage(localStorage, "pm");
if (savedPm && PACKAGE_MANAGERS.includes(savedPm)) applyPackageManager(savedPm);
document.addEventListener("click", (event) => {
  const option = (event.target as Element).closest<HTMLElement>("[data-pm]");
  if (!option?.dataset.pm) return;
  writeStorage(localStorage, "pm", option.dataset.pm);
  applyPackageManager(option.dataset.pm);
});

/* Keyboard shortcuts */
const isTyping = (target: EventTarget | null) =>
  target instanceof HTMLElement && (target.isContentEditable || ["INPUT", "TEXTAREA", "SELECT"].includes(target.tagName));

document.addEventListener("keydown", (event) => {
  if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === "k") {
    event.preventDefault();
    openSearch();
    return;
  }
  if (event.metaKey || event.ctrlKey || event.altKey || isTyping(event.target)) return;
  if ($<HTMLDialogElement>("dialog[open]")) return;
  if (event.key === "/") {
    event.preventDefault();
    openSearch();
    return;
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

/* Search */
type Entry = { t: string; u: string; s: string; x: string };
const search = $<HTMLDialogElement>("[data-search]");
const input = $<HTMLInputElement>("[data-search-input]");
const results = $<HTMLUListElement>("[data-search-results]");
const empty = $("[data-search-empty]");
const count = $("[data-search-count]");
let index: Entry[] | undefined;
let selected = 0;
let lastQuery = "";
let noResultTimer: number | undefined;

// A malformed escape such as %E0%A4%A makes decodeURIComponent throw; keep the raw text.
const safeDecode = (text: string) => {
  try {
    return decodeURIComponent(text);
  } catch {
    return text;
  }
};

const escapeHtml = (text: string) => text.replace(/[&<>"']/g, (char) => `&#${char.charCodeAt(0)};`);
const escapeRegExp = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

const mark = (text: string, terms: string[]) => {
  const words = terms.filter(Boolean).sort((a, b) => b.length - a.length);
  if (words.length === 0) return escapeHtml(text);
  const pattern = new RegExp(words.map(escapeRegExp).join("|"), "gi");
  let html = "";
  let last = 0;
  for (const match of text.matchAll(pattern)) {
    const start = match.index ?? 0;
    html += `${escapeHtml(text.slice(last, start))}<mark>${escapeHtml(match[0])}</mark>`;
    last = start + match[0].length;
  }
  return html + escapeHtml(text.slice(last));
};
// Matches start at a word: "orm" finds "ORM reference", not "formatters".
const atWord = (haystack: string, term: string) => new RegExp(`(^|[^a-z0-9])${escapeRegExp(term)}`).test(haystack);

const score = (entry: Entry, terms: string[]) => {
  let total = 0;
  // A module's title is its import path; score "semola/workflow" as "workflow".
  const title = entry.t.toLowerCase().replace(/^semola\//, "");
  const where = entry.s.toLowerCase();
  const text = entry.x.toLowerCase();
  for (const term of terms) {
    if (title === term) total += 12;
    else if (title.startsWith(term)) total += 8;
    else if (atWord(title, term)) total += 5;
    else if (atWord(where, term)) total += 3;
    else if (atWord(text, term)) total += 1;
    else return 0;
  }
  // Pages and modules before the reference, the reference before its sections.
  const kind = kindOf(entry.u);
  if (kind === "page" || kind === "module") return total + 4;
  if (kind === "doc") return total + 2;
  return total;
};

const KINDS = {
  page: { label: "Pages", icon: '<circle cx="8" cy="8" r="5.75"/><path d="M2.5 8h11M8 2.25c1.6 1.6 2.4 3.5 2.4 5.75S9.6 12.15 8 13.75C6.4 12.15 5.6 10.25 5.6 8S6.4 3.85 8 2.25Z"/>' },
  module: { label: "Modules", icon: '<path d="m8 1.75 5.75 3.1v6.3L8 14.25l-5.75-3.1v-6.3z"/><path d="M2.4 4.9 8 8l5.6-3.1M8 8v6.1"/>' },
  doc: { label: "Docs", icon: '<path d="M4 1.75h5l3 3v9.5H4z"/><path d="M9 1.75v3h3"/>' },
  section: { label: "Sections", icon: '<path d="M6.25 2.5 5 13.5M11 2.5 9.75 13.5M2.75 5.75h11M2.25 10.25h11"/>' },
} as const;
type Kind = keyof typeof KINDS;
const kindOf = (url: string): Kind => {
  if (url.includes("#")) return "section";
  if (url.startsWith("/docs")) return "doc";
  if (url.startsWith("/modules/")) return "module";
  return "page";
};
const icon = (kind: Kind) =>
  `<svg class="kind" width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.35" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${KINDS[kind].icon}</svg>`;

const render = () => {
  if (!results || !input || !index) return;
  const query = input.value.trim().toLowerCase();
  const terms = query.split(/\s+/).filter(Boolean);
  let matches: Entry[];
  if (terms.length === 0) {
    // A few of each kind, so the empty dialog shows pages, modules and docs.
    const browse = index.filter((entry) => !entry.u.includes("#"));
    matches = (["page", "module", "doc"] as const).flatMap((kind) => browse.filter((entry) => kindOf(entry.u) === kind).slice(0, 3));
  } else {
    matches = index
      .map((entry) => ({ entry, value: score(entry, terms) }))
      .filter((item) => item.value > 0)
      .sort((a, b) => b.value - a.value)
      .map((item) => item.entry);
    // At most three sections from any one page, so a long reference page cannot fill the list.
    const perPage = new Map<string, number>();
    matches = matches
      .filter((entry) => {
        if (!entry.u.includes("#")) return true;
        const page = entry.u.split("#")[0]!;
        perPage.set(page, (perPage.get(page) ?? 0) + 1);
        return perPage.get(page)! <= 3;
      })
      .slice(0, 12);
  }
  selected = 0;
  // Group by kind. With no query the groups come in a fixed order; with one,
  // in the order of each group's best match, keeping relevance inside a group.
  const fixed: Kind[] = ["page", "module", "doc", "section"];
  const order = terms.length ? [...new Set(matches.map((entry) => kindOf(entry.u)))] : fixed;
  matches.sort((a, b) => order.indexOf(kindOf(a.u)) - order.indexOf(kindOf(b.u)));
  let html = "";
  let group: Kind | undefined;
  matches.forEach((entry, position) => {
    const kind = kindOf(entry.u);
    if (kind !== group) {
      group = kind;
      html += `<li role="presentation" class="group">${KINDS[kind].label}</li>`;
    }
    // A heading shows the page it sits on: "Workflow reference › Import".
    const parent = kind === "section" ? `<span class="parent">${mark(entry.s, terms)} ›</span> ` : "";
    const where = kind === "section" || entry.s === "Semola" || entry.s === KINDS[kind].label ? "" : escapeHtml(entry.s);
    html += `<li role="option" id="search-option-${position}" aria-selected="${position === 0}"><a href="${entry.u}" tabindex="-1">${icon(kind)}<span class="title">${parent}${mark(entry.t, terms)}</span><span class="where">${where}</span></a></li>`;
  });
  results.innerHTML = html;
  input.setAttribute("aria-activedescendant", matches.length ? "search-option-0" : "");
  input.setAttribute("aria-expanded", String(matches.length > 0));
  if (empty) empty.hidden = matches.length > 0;
  search?.toggleAttribute("data-no-results", matches.length === 0);
  if (count) count.textContent = terms.length ? `${matches.length} result${matches.length === 1 ? "" : "s"}` : "";

  window.clearTimeout(noResultTimer);
  if (terms.length && matches.length === 0 && query !== lastQuery) {
    noResultTimer = window.setTimeout(() => track("Search No Results"), 800);
  }
  lastQuery = query;
};

const move = (delta: number, scroll = true) => {
  if (!results || !input) return;
  const options = $$("[role=option]", results);
  if (!options.length) return;
  options[selected]?.setAttribute("aria-selected", "false");
  selected = (selected + delta + options.length) % options.length;
  const option = options[selected]!;
  option.setAttribute("aria-selected", "true");
  if (scroll) option.scrollIntoView({ block: "nearest" });
  input.setAttribute("aria-activedescendant", option.id);
};

// The pointer moves the same highlight as the arrow keys. pointermove, not pointerover,
// so a list that scrolls under a still pointer keeps the keyboard's choice.
results?.addEventListener("pointermove", (event) => {
  const option = (event.target as Element).closest<HTMLElement>("[role=option]");
  const index = option ? $$("[role=option]", results).indexOf(option) : -1;
  if (index >= 0 && index !== selected) move(index - selected, false);
});

const openSearch = async () => {
  if (!search || search.open) return;
  menu?.close();
  search.showModal();
  input?.focus();
  input?.select();
  track("Search Opened");
  if (!index) {
    try {
      const response = await fetch("/search.json");
      if (!response.ok) throw new Error(`HTTP ${response.status}`);
      index = (await response.json()) as Entry[];
    } catch {
      // Leave index unset so the next open tries again.
      if (count) count.textContent = "Search could not load. Close it and try again.";
      return;
    }
  }
  render();
};

for (const trigger of $$("[data-search-open]")) trigger.addEventListener("click", () => void openSearch());
input?.addEventListener("input", render);
input?.addEventListener("keydown", (event) => {
  if (event.isComposing) return;
  if (event.key === "Escape") {
    // A search input clears itself on the first Escape; the dialog says Esc closes it.
    event.preventDefault();
    search?.close();
  } else if (event.key === "ArrowDown") {
    event.preventDefault();
    move(1);
  } else if (event.key === "ArrowUp") {
    event.preventDefault();
    move(-1);
  } else if (event.key === "Enter") {
    const link = $<HTMLAnchorElement>(`#search-option-${selected} a`);
    if (link) {
      event.preventDefault();
      location.href = link.href;
      search?.close();
    }
  }
});
search?.addEventListener("click", (event) => {
  if (event.target === search) search.close();
  // "No matches" suggests a query; clicking it runs that query.
  const fill = (event.target as Element).closest<HTMLElement>("[data-search-fill]");
  if (fill && input) {
    input.value = fill.dataset.searchFill ?? "";
    render();
    input.focus();
  }
});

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
if (revealables.length && "IntersectionObserver" in window) {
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
} else {
  for (const element of revealables) element.classList.add("is-visible");
}

export {};
