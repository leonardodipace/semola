// Each `.ts-hover` token names a <template data-type> holding its compiler type, shown in one shared popup.
import { autoUpdate, computePosition, flip, hide as hideMiddleware, offset, shift, size } from "@floating-ui/dom";

const popup = document.createElement("div");
popup.className = "ts-popup";
popup.id = "ts-popup";
popup.setAttribute("role", "tooltip");
// Focusable, so a click inside it (to scroll or select text) keeps it open.
popup.tabIndex = -1;
popup.hidden = true;

let current: HTMLElement | undefined;
let stopFollowing: (() => void) | undefined;
let hideTimer = 0;

const tokenOf = (target: EventTarget | null) => {
  if (!(target instanceof Element)) return null;

  return target.closest<HTMLElement>(".ts-hover");
};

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

  if (middlewareData.hide?.referenceHidden) {
    hide();
    return;
  }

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

  if (token) {
    show(token);
    return;
  }

  if (!current) return;
  if (popup.contains(event.target as Node)) return;

  hideSoon();
});

document.addEventListener("pointerout", (event) => {
  if (event.pointerType === "touch") return;
  if (tokenOf(event.target) !== current) return;

  hideSoon();
});

popup.addEventListener("pointerenter", () => clearTimeout(hideTimer));
popup.addEventListener("pointerleave", hideSoon);

document.addEventListener("click", (event) => {
  const token = tokenOf(event.target);

  if (token) {
    show(token);
    return;
  }

  if (!popup.contains(event.target as Node)) hide();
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
  if (tokenOf(event.target) !== current) return;
  if (tokenOf(event.relatedTarget)) return;
  if (popup.contains(event.relatedTarget as Node | null)) return;

  hide();
});

document.addEventListener("keydown", (event) => {
  if (event.key === "Escape") {
    if (current) hide();
    return;
  }

  const token = tokenOf(event.target);
  if (!token) return;

  const block = token.closest("pre");
  if (!block) return;

  const tokens = [...block.querySelectorAll<HTMLElement>(".ts-hover")];
  const index = tokens.indexOf(token);
  const next = {
    ArrowRight: tokens[index + 1],
    ArrowLeft: tokens[index - 1],
    Home: tokens[0],
    End: tokens.at(-1),
  }[event.key];
  if (!next) return;

  event.preventDefault();
  next.focus();
  next.scrollIntoView({ block: "nearest", inline: "nearest" });
});
