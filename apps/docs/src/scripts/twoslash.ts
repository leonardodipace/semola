// Type hovers on code samples. Each `.ts-hover` token names a <template>
// (`data-type`) holding the type the compiler reports for it. One popup,
// placed by Floating UI, shows that template next to the token: on pointer
// hover, on keyboard focus or on tap. Arrow keys move between tokens.

import { autoUpdate, computePosition, flip, hide as hideMiddleware, offset, shift, size } from "@floating-ui/dom";

const popup = document.createElement("div");
popup.className = "ts-popup";
popup.id = "ts-popup";
popup.setAttribute("role", "tooltip");
popup.hidden = true;

let current: HTMLElement | undefined;
let stopFollowing: (() => void) | undefined;
let hideTimer = 0;

const tokenOf = (target: EventTarget | null) => (target instanceof Element ? target.closest<HTMLElement>(".ts-hover") : null);

// Above the token, as an editor shows it, unless only below has room; kept inside the
// viewport, and closed once the token scrolls out of view.
const place = async () => {
  if (!current) return;
  const { x, y, middlewareData } = await computePosition(current, popup, {
    strategy: "fixed",
    placement: "top-start",
    middleware: [
      offset(6),
      flip({ padding: 8 }),
      shift({ padding: 8 }),
      size({
        padding: 8,
        apply: ({ availableWidth, availableHeight }) => {
          popup.style.maxWidth = `min(36rem, ${availableWidth}px)`;
          popup.style.maxHeight = `min(20rem, 60vh, ${Math.max(availableHeight, 64)}px)`;
        },
      }),
      hideMiddleware(),
    ],
  });
  if (middlewareData.hide?.referenceHidden) return hide();
  popup.style.left = `${x}px`;
  popup.style.top = `${y}px`;
};

const show = (token: HTMLElement) => {
  clearTimeout(hideTimer);
  if (token === current) return;
  const template = document.querySelector<HTMLTemplateElement>(`template[data-type="${token.dataset.type}"]`);
  if (!template) return;
  current?.removeAttribute("aria-describedby");
  const opening = !current;
  current = token;
  if (!popup.isConnected) document.body.append(popup);
  popup.replaceChildren(template.content.cloneNode(true));
  popup.classList.toggle("is-opening", opening);
  popup.hidden = false;
  popup.scrollTop = 0;
  token.setAttribute("aria-describedby", popup.id);
  stopFollowing?.();
  stopFollowing = autoUpdate(token, popup, place);
};

const hide = () => {
  clearTimeout(hideTimer);
  current?.removeAttribute("aria-describedby");
  current = undefined;
  stopFollowing?.();
  stopFollowing = undefined;
  popup.hidden = true;
};

const hideSoon = () => {
  clearTimeout(hideTimer);
  hideTimer = window.setTimeout(hide, 120);
};

// One tab stop per block: the first token, then the arrow keys.
for (const block of document.querySelectorAll("pre.twoslash")) {
  block.querySelector<HTMLElement>(".ts-hover")?.setAttribute("tabindex", "0");
}

document.addEventListener("pointerover", (event) => {
  if (event.pointerType === "touch") return;
  const token = tokenOf(event.target);
  if (token) show(token);
  else if (current && !popup.contains(event.target as Node)) hideSoon();
});

document.addEventListener("pointerout", (event) => {
  if (event.pointerType !== "touch" && current && tokenOf(event.target) === current) hideSoon();
});

popup.addEventListener("pointerenter", () => clearTimeout(hideTimer));
popup.addEventListener("pointerleave", hideSoon);

// Taps, and clicks for anyone who prefers them.
document.addEventListener("click", (event) => {
  const token = tokenOf(event.target);
  if (token) show(token);
  else if (!popup.contains(event.target as Node)) hide();
});

document.addEventListener("focusin", (event) => {
  const token = tokenOf(event.target);
  if (!token) return;
  const block = token.closest("pre");
  for (const other of block?.querySelectorAll<HTMLElement>(".ts-hover[tabindex='0']") ?? []) other.tabIndex = -1;
  token.tabIndex = 0;
  show(token);
});

document.addEventListener("focusout", (event) => {
  if (tokenOf(event.target) === current && !tokenOf(event.relatedTarget)) hide();
});

document.addEventListener("keydown", (event) => {
  if (event.key === "Escape" && current) {
    hide();
    return;
  }
  const token = tokenOf(event.target);
  const block = token?.closest("pre");
  if (!token || !block) return;
  const tokens = [...block.querySelectorAll<HTMLElement>(".ts-hover")];
  const index = tokens.indexOf(token);
  const next = {
    ArrowRight: tokens[index + 1],
    ArrowDown: tokens[index + 1],
    ArrowLeft: tokens[index - 1],
    ArrowUp: tokens[index - 1],
    Home: tokens[0],
    End: tokens.at(-1),
  }[event.key];
  if (!next) return;
  event.preventDefault();
  next.focus();
  next.scrollIntoView({ block: "nearest", inline: "nearest" });
});

export {};
