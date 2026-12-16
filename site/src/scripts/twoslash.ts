// Type hovers on code samples. Each `.ts-hover` token names a <template>
// (`data-type`) holding the type the compiler reports for it. One popup,
// fixed to the viewport, shows that template next to the token: on pointer
// hover, on keyboard focus or on tap. Arrow keys move between tokens.

const popup = document.createElement("div");
popup.className = "ts-popup";
popup.id = "ts-popup";
popup.setAttribute("role", "tooltip");
popup.hidden = true;

let current: HTMLElement | undefined;
let hideTimer = 0;
const MARGIN = 8;
const GAP = 6;

const tokenOf = (target: EventTarget | null) => (target instanceof Element ? target.closest<HTMLElement>(".ts-hover") : null);

const place = () => {
  if (!current) return;
  const box = current.getBoundingClientRect();
  const width = document.documentElement.clientWidth;
  const height = innerHeight;
  if (box.bottom < 0 || box.top > height) return hide();
  // Measure at the left edge, so the popup's width is its own, not what is left of the row.
  popup.style.left = "0px";
  popup.style.maxWidth = `${Math.min(576, width - 2 * MARGIN)}px`;
  popup.style.maxHeight = "";
  const above = box.top - GAP - MARGIN;
  const below = height - box.bottom - GAP - MARGIN;
  let size = popup.offsetHeight;
  // Above the token, as an editor shows it, unless only below has room.
  const up = size <= above || (size > below && above > below);
  if (size > (up ? above : below)) {
    popup.style.maxHeight = `${Math.max(up ? above : below, 64)}px`;
    size = popup.offsetHeight;
  }
  popup.style.top = `${up ? box.top - GAP - size : box.bottom + GAP}px`;
  popup.style.left = `${Math.max(MARGIN, Math.min(box.left, width - popup.offsetWidth - MARGIN))}px`;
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
  place();
};

const hide = () => {
  clearTimeout(hideTimer);
  current?.removeAttribute("aria-describedby");
  current = undefined;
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

addEventListener("resize", place);
addEventListener(
  "scroll",
  (event) => {
    if (current && !popup.contains(event.target as Node)) place();
  },
  { capture: true, passive: true },
);

export {};
