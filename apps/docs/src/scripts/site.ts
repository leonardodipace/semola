import { mightThrow, mightThrowSync } from "semola/errors";

const $ = <T extends Element = HTMLElement>(selector: string, root: ParentNode = document) => root.querySelector<T & Element>(selector) as T | null;
const $$ = <T extends Element = HTMLElement>(selector: string, root: ParentNode = document) => [...root.querySelectorAll(selector)] as T[];

// Storage throws when it is blocked (sandboxed iframes, some private modes).
const readStorage = (key: string) => {
  const [, value] = mightThrowSync(() => localStorage.getItem(key));

  return value ?? null;
};

const writeStorage = (key: string, value: string) => mightThrowSync(() => localStorage.setItem(key, value));

const GRAINS = [
  { cx: 7.5, cy: 12, rx: 5.4, ry: 3.45, rotation: -18 },
  { cx: 18, cy: 11.4, rx: 4.95, ry: 3.3, rotation: 12 },
  { cx: 12.9, cy: 5.1, rx: 4.95, ry: 3.3, rotation: -24 },
];

const grainMark = `<svg class="toast-mark" width="29" height="16" viewBox="0 0 33 18" aria-hidden="true">${GRAINS.map(
  ({ cx, cy, rx, ry, rotation }) =>
    `<g class="drop"><g transform="rotate(${rotation} ${cx} ${cy})"><ellipse class="shade" cx="${cx + 0.6}" cy="${cy + 0.6}" rx="${rx}" ry="${ry}"/><ellipse cx="${cx}" cy="${cy}" rx="${rx}" ry="${ry}"/></g></g>`,
).join("")}</svg>`;

let toastTimer: number | undefined;

const createToast = () => {
  const element = document.createElement("div");
  element.className = "toast";
  element.setAttribute("role", "status");
  element.setAttribute("aria-live", "polite");
  document.body.append(element);

  return element;
};

const toast = (message: string, value?: string) => {
  const element = $(".toast") ?? createToast();
  const label = document.createElement("span");

  if (value) {
    label.append(`${message} `, Object.assign(document.createElement("code"), { textContent: value }));
  } else {
    label.textContent = message;
  }

  element.innerHTML = grainMark;
  element.append(label);
  requestAnimationFrame(() => element.classList.add("is-shown"));

  window.clearTimeout(toastTimer);
  toastTimer = window.setTimeout(() => element.classList.remove("is-shown"), 1800);
};

const isLightTheme = () => document.documentElement.dataset.theme === "light";

const themeLabel = () => {
  if (isLightTheme()) return "Switch to dark theme";

  return "Switch to light theme";
};

const syncThemeLabels = () => {
  for (const button of $$("[data-theme-toggle]")) {
    if (button.hasAttribute("data-theme-toggle-label")) button.textContent = themeLabel();
    else button.setAttribute("aria-label", themeLabel());
  }
};

const setTheme = (theme: string) => {
  document.documentElement.dataset.theme = theme;
  syncThemeLabels();
};

const oppositeTheme = () => {
  if (isLightTheme()) return "dark";

  return "light";
};

syncThemeLabels();

for (const button of $$("[data-theme-toggle]")) {
  button.addEventListener("click", () => {
    const theme = oppositeTheme();
    writeStorage("theme", theme);
    setTheme(theme);
  });
}

matchMedia("(prefers-color-scheme: light)").addEventListener("change", (event) => {
  if (readStorage("theme")) return;

  if (event.matches) setTheme("light");
  else setTheme("dark");
});

const MAX_ECHOED_LENGTH = 40;

const copy = async (text: string) => {
  // navigator.clipboard is undefined outside secure contexts; then() turns that TypeError into a rejection.
  const [error] = await mightThrow(Promise.resolve().then(() => navigator.clipboard.writeText(text)));

  if (error) {
    toast("Copy failed. Select the text to copy it");
    return false;
  }

  if (text.length > MAX_ECHOED_LENGTH) toast("Copied code");
  else toast("Copied", text);

  return true;
};

const textToCopy = (button: HTMLElement) => {
  if (!button.hasAttribute("data-copy-block")) return button.dataset.copy ?? "";

  const block = button.parentElement?.querySelector("pre")?.textContent?.replace(/\n$/, "");

  return block ?? button.dataset.copy ?? "";
};

document.addEventListener("click", async (event) => {
  const button = (event.target as Element).closest<HTMLElement>("[data-copy], [data-copy-block]");
  if (!button) return;

  const text = textToCopy(button);
  if (!text) return;

  const copied = await copy(text);
  if (!copied) return;

  button.classList.add("is-copied");
  window.setTimeout(() => button.classList.remove("is-copied"), 1600);
});

const isTransitioning = (element: Element) => element.getAnimations({ subtree: true }).some((animation) => animation instanceof CSSTransition);

document.addEventListener("click", (event) => {
  const button = (event.target as Element).closest<HTMLButtonElement>("[data-expand]");
  if (!button) return;

  const block = button.closest(".code");
  if (!block) return;

  const before = button.getBoundingClientRect().top;
  const expanded = block.classList.toggle("is-expanded");
  button.setAttribute("aria-expanded", String(expanded));

  if (expanded) {
    button.textContent = "Collapse";
    return;
  }

  button.textContent = "Expand";

  // Collapsing shrinks the block above the reader: keep the button under the pointer.
  const keepButtonInPlace = () => {
    const delta = button.getBoundingClientRect().top - before;
    if (Math.abs(delta) > 1) window.scrollBy(0, delta);
    if (isTransitioning(block)) requestAnimationFrame(keepButtonInPlace);
  };

  requestAnimationFrame(keepButtonInPlace);
});

const PACKAGE_MANAGERS = ["bun", "npm", "pnpm", "yarn"];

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

const savedPm = readStorage("pm") ?? "";
if (PACKAGE_MANAGERS.includes(savedPm)) applyPackageManager(savedPm);

document.addEventListener("click", (event) => {
  const pm = (event.target as Element).closest<HTMLElement>("[data-pm]")?.dataset.pm;
  if (!pm) return;

  writeStorage("pm", pm);
  applyPackageManager(pm);
});

const isTyping = (target: EventTarget | null) => {
  if (!(target instanceof HTMLElement)) return false;
  if (target.isContentEditable) return true;

  return ["INPUT", "TEXTAREA", "SELECT"].includes(target.tagName);
};

const isSearchShortcut = (event: KeyboardEvent) => {
  const commandKey = event.metaKey || event.ctrlKey;
  if (commandKey) return event.key?.toLowerCase() === "k";

  if (event.key !== "/") return false;
  if (event.altKey) return false;
  if (isTyping(event.target)) return false;

  return !$("dialog[open]");
};

document.addEventListener("keydown", (event) => {
  if (!isSearchShortcut(event)) return;

  event.preventDefault();
  void openSearch();
});

const menu = $<HTMLDialogElement>("[data-menu]");
$("[data-menu-open]")?.addEventListener("click", () => menu?.showModal());
$("[data-menu-close]")?.addEventListener("click", () => menu?.close());

menu?.addEventListener("click", (event) => {
  if ((event.target as Element).closest("a")) menu.close();
});

matchMedia("(min-width: 861px)").addEventListener("change", (event) => {
  if (event.matches) menu?.close();
});

const PAGEFIND = "/pagefind/pagefind-component-ui";

const loadSearch = async () => {
  const styles = Object.assign(document.createElement("link"), { rel: "stylesheet", href: `${PAGEFIND}.css` });
  const styled = new Promise((resolve, reject) => {
    styles.onload = resolve;
    styles.onerror = reject;
  });
  document.head.append(styles);

  const [error, loaded] = await mightThrow(Promise.all([styled, import(/* @vite-ignore */ `${PAGEFIND}.js`)]));

  if (error) {
    // So a retry does not add a second stylesheet.
    styles.remove();
    throw error;
  }

  return loaded;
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

const isSelected = (tab: HTMLButtonElement) => tab.getAttribute("aria-selected") === "true";

for (const list of $$("[role=tablist]")) {
  const tabs = $$<HTMLButtonElement>("[role=tab]", list);
  const indicator = list.querySelector<HTMLElement>(".indicator");

  const place = (tab: HTMLButtonElement) => {
    indicator?.style.setProperty("--x", `${tab.offsetLeft}px`);
    indicator?.style.setProperty("--w", `${tab.offsetWidth}px`);
  };

  // Measured on first use, never at load, where it would force a layout of the loading page.
  const slideIndicator = (tab: HTMLButtonElement) => {
    if (!indicator) return;

    if (!list.classList.contains("tabs-moved")) {
      const current = tabs.find(isSelected);
      if (current) place(current);

      list.classList.add("tabs-moved");
      // Force a layout so the first slide starts from the static underline.
      indicator.getBoundingClientRect();
      list.classList.add("tabs-ready");
    }

    place(tab);
  };

  const activate = (tab: HTMLButtonElement) => {
    slideIndicator(tab);

    for (const other of tabs) {
      const active = other === tab;
      other.setAttribute("aria-selected", String(active));

      if (active) other.tabIndex = 0;
      else other.tabIndex = -1;

      const panel = document.getElementById(other.getAttribute("aria-controls") ?? "");
      if (panel) panel.hidden = !active;
    }
  };

  addEventListener("resize", () => {
    if (!list.classList.contains("tabs-moved")) return;

    const current = tabs.find(isSelected);
    if (current) place(current);
  });

  for (const tab of tabs) {
    tab.addEventListener("click", () => activate(tab));

    tab.addEventListener("keydown", (event) => {
      const position = tabs.indexOf(tab);
      const next = {
        ArrowRight: tabs[(position + 1) % tabs.length],
        ArrowLeft: tabs[(position - 1 + tabs.length) % tabs.length],
        Home: tabs[0],
        End: tabs.at(-1),
      }[event.key];
      if (!next) return;

      event.preventDefault();
      activate(next);
      next.focus();
    });
  }
}

const safeDecode = (text: string) => {
  const [, decoded] = mightThrowSync(() => decodeURIComponent(text));

  return decoded ?? text;
};

const revealAtOnce = (element: HTMLElement) => {
  element.style.transition = "none";
  element.classList.add("is-visible");
  requestAnimationFrame(() => requestAnimationFrame(() => element.style.removeProperty("transition")));
};

// An in-page link reveals its target before the jump, so it lands fully visible.
document.addEventListener("click", (event) => {
  const link = (event.target as Element).closest?.<HTMLAnchorElement>("a[href*='#']");
  if (!link) return;
  if (link.pathname !== location.pathname) return;
  if (!link.hash) return;

  const target = document.getElementById(safeDecode(link.hash.slice(1)));
  if (!target) return;

  const hidden = [target.closest<HTMLElement>("[data-reveal]"), ...target.querySelectorAll<HTMLElement>("[data-reveal]")];

  for (const element of hidden) {
    if (!element) continue;
    if (element.classList.contains("is-visible")) continue;

    revealAtOnce(element);
  }
});

const revealables = $$("[data-reveal]");

if (revealables.length > 0) {
  let armed = false;

  const observer = new IntersectionObserver(
    (entries) => {
      for (const entry of entries) {
        if (!entry.isIntersecting) continue;

        entry.target.classList.add("is-visible");
        observer.unobserve(entry.target);
      }

      if (armed) return;

      armed = true;
      document.documentElement.classList.add("reveal-armed");
    },
    { rootMargin: "0px 0px -8% 0px" },
  );

  // The first callback reports what is already on screen, with no forced layout per element.
  for (const element of revealables) observer.observe(element);
}
