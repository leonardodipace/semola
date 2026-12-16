// Finds state rules that compile but never change anything: the worst bug in six design
// reviews in a row (a hover that set the resting colour, a token equal to --text, a blur
// the minifier dropped). Adapted from the design reviews' deadstates.ts and classstates.ts.
//
// 1. Pseudo-class states (:hover, :focus-visible, :focus, :active, :focus-within): for each
//    rule, find visible elements that match its selector without the state, force the state
//    through the DevTools protocol, and compare the computed values the rule declares.
// 2. Class and attribute states (.is-*, [aria-*], [open], [hidden], ...): flip the token on
//    the element or the nearest ancestor that makes the selector match, and compare the same way.
//
// A rule that matches visible elements and changes none of its declared properties on any
// of them is reported, unless it is in ALLOWED.
import type { Browser } from "playwright";

export const PAGES = ["/", "/modules", "/modules/api", "/modules/queue", "/modules/workflow", "/modules/orm", "/why", "/manifesto", "/changelog", "/docs", "/docs/getting-started", "/docs/queue", "/docs/workflow", "/docs/api", "/nope-xyz"];

// Rules that are meant to change nothing in some contexts.
const ALLOWED: RegExp[] = [
  /:focus:not\(:focus-visible\)/, // removes the outline a pointer focus would draw
  /main(\[[^\]]*\])?:focus/, // the skip-link target
  /\.line\.is-highlighted::before/, // ≤960 hero: sets the gutter back to the code background
  /details-content/, // getComputedStyle cannot read ::details-content
];
const allowed = (key: string) => ALLOWED.some((pattern) => pattern.test(key));

const STATES = ["hover", "focus-visible", "focus", "active", "focus-within"];

export const pseudoStates = async (browser: Browser, base: string, width: number, theme: "dark" | "light") => {
  const context = await browser.newContext({ viewport: { width, height: 900 }, reducedMotion: "reduce" });
  await context.addInitScript((value) => localStorage.setItem("theme", value), theme);
  const page = await context.newPage();
  const cdp = await context.newCDPSession(page);
  await cdp.send("DOM.enable");
  await cdp.send("CSS.enable");
  const tally = new Map<string, { matched: number; changed: number; path: string }>();
  for (const path of PAGES) {
    await page.goto(base + path, { waitUntil: "networkidle" });
    await page.addStyleTag({ content: "*,*::before,*::after{transition:none!important;animation:none!important}" });
    const rules = await page.evaluate((states) => {
      const out: { selector: string; state: string; base: string; props: string[] }[] = [];
      const walk = (list: CSSRuleList) => {
        for (const rule of Array.from(list)) {
          if (rule instanceof CSSMediaRule) {
            if (matchMedia(rule.conditionText).matches) walk(rule.cssRules);
            continue;
          }
          if (!(rule instanceof CSSStyleRule)) {
            if ("cssRules" in rule) walk((rule as CSSGroupingRule).cssRules);
            continue;
          }
          for (const selector of rule.selectorText.split(/,(?![^(]*\))/).map((part) => part.trim())) {
            for (const state of states) {
              const pattern = new RegExp(`:${state}(?![-\\w])`, "g");
              if (!pattern.test(selector)) continue;
              const subject = selector.replace(pattern, "").replace(/::?(before|after|placeholder|marker)$/, "") || "*";
              out.push({ selector, state, base: subject, props: Array.from(rule.style).filter(Boolean) });
            }
          }
        }
      };
      for (const sheet of Array.from(document.styleSheets)) {
        try {
          walk(sheet.cssRules);
        } catch {}
      }
      return out;
    }, STATES);
    const { root } = await cdp.send("DOM.getDocument", { depth: -1 });
    for (const rule of rules) {
      const key = `:${rule.state} ${rule.selector}`;
      const entry = tally.get(key) ?? { matched: 0, changed: 0, path };
      tally.set(key, entry);
      const pseudo = /::(before|after)$/.exec(rule.selector)?.[0] ?? "";
      let ids: string[] = [];
      try {
        ids = await page.evaluate((selector) => {
          const elements = Array.from(document.querySelectorAll(selector)).filter((element) => element.getClientRects().length > 0 || element.tagName === "DIALOG").slice(0, 3);
          return elements.map((element) => {
            const id = `p${String(Math.random()).slice(2, 10)}`;
            element.setAttribute("data-probe", id);
            let ancestor = element.parentElement;
            for (let depth = 0; ancestor && depth < 12; depth++, ancestor = ancestor.parentElement) ancestor.setAttribute(`data-probe-a${id}`, "");
            return id;
          });
        }, rule.base);
      } catch {
        continue;
      }
      for (const id of ids) {
        entry.matched++;
        const read = () =>
          page.evaluate(([probe, props, pseudoElement]) => {
            const style = getComputedStyle(document.querySelector(`[data-probe="${probe}"]`)!, pseudoElement || null);
            return props.map((name) => style.getPropertyValue(name));
          }, [id, rule.props, pseudo] as const);
        const before = await read();
        const { nodeId } = await cdp.send("DOM.querySelector", { nodeId: root.nodeId, selector: `[data-probe="${id}"]` });
        const ancestors = await cdp.send("DOM.querySelectorAll", { nodeId: root.nodeId, selector: `[data-probe-a${id}]` });
        const chain = [nodeId, ...ancestors.nodeIds];
        for (const node of chain) await cdp.send("CSS.forcePseudoState", { nodeId: node, forcedPseudoClasses: [rule.state] }).catch(() => {});
        const after = await read();
        for (const node of chain) await cdp.send("CSS.forcePseudoState", { nodeId: node, forcedPseudoClasses: [] }).catch(() => {});
        if (rule.props.some((_, index) => before[index] !== after[index])) entry.changed++;
      }
    }
  }
  await context.close();
  return [...tally].filter(([key, value]) => value.matched > 0 && value.changed === 0 && !allowed(key)).map(([key, value]) => `${key} (${value.path}, ${width} ${theme})`);
};

export const classStates = async (browser: Browser, base: string, width: number, theme: "dark" | "light") => {
  // Motion on: reveal and ledger states are switched off on purpose with reduced motion.
  const context = await browser.newContext({ viewport: { width, height: 900 }, reducedMotion: "no-preference" });
  await context.addInitScript((value) => localStorage.setItem("theme", value), theme);
  const page = await context.newPage();
  const tally = new Map<string, { matched: number; changed: number; path: string }>();
  for (const path of PAGES) {
    await page.goto(base + path, { waitUntil: "networkidle" });
    // Finish the play-in animations; infinite ones (the hero popups) cannot finish and are left running.
    await page.evaluate(() =>
      document.getAnimations().forEach((animation) => {
        try {
          animation.finish();
        } catch {}
      }),
    );
    const results = await page.evaluate(() => {
      const TOKEN = /(\.(?:is-[\w-]+|tabs-moved|reveal-armed|has-numbers|capped))|(\[(?:aria-[\w-]+|open|hidden|data-no-results)(?:="?[^\]"]*"?)?\])/g;
      const settle = () => document.getAnimations().forEach((animation) => {
        try {
          animation.finish();
        } catch {}
      });
      const mask = (selector: string) => selector.replace(/:not\([^)]*\)/g, (match) => " ".repeat(match.length));
      const rules: CSSStyleRule[] = [];
      const walk = (list: CSSRuleList) => {
        for (const rule of Array.from(list)) {
          if (rule instanceof CSSMediaRule) {
            if (matchMedia(rule.conditionText).matches) walk(rule.cssRules);
          } else if (rule instanceof CSSStyleRule) rules.push(rule);
          else if ("cssRules" in rule) walk((rule as CSSGroupingRule).cssRules);
        }
      };
      for (const sheet of Array.from(document.styleSheets)) {
        try {
          walk(sheet.cssRules);
        } catch {}
      }
      const out: { key: string; matched: number; changed: number }[] = [];
      for (const rule of rules) {
        for (const full of rule.selectorText.split(/,(?![^(]*\))/).map((part) => part.trim())) {
          if (/data-theme|:hover|:focus|:active/.test(full)) continue;
          const pseudoMatch = full.match(/::?(before|after|details-content)$/);
          const pseudo = pseudoMatch ? `::${pseudoMatch[1]}` : null;
          const selector = pseudoMatch ? full.slice(0, pseudoMatch.index) : full;
          const tokens: [number, string][] = [];
          TOKEN.lastIndex = 0;
          for (let match = TOKEN.exec(mask(selector)); match; match = TOKEN.exec(mask(selector))) tokens.push([match.index, match[0]]);
          for (const [index, token] of tokens) {
            const subject = (selector.slice(0, index) + selector.slice(index + token.length)).replace(/(^|\s|>|\+|~)(?=\s|$|>)/g, "$1*") || "*";
            let subjects: Element[] = [];
            try {
              subjects = Array.from(document.querySelectorAll(subject)).slice(0, 6);
            } catch {
              continue;
            }
            const props = Array.from(rule.style).filter((name) => !name.startsWith("--"));
            if (!props.length || !subjects.length) continue;
            let matched = 0;
            let changed = 0;
            for (const element of subjects) {
              const was = element.matches(selector);
              const flip = (holder: Element) => {
                if (token.startsWith(".")) {
                  holder.classList.toggle(token.slice(1));
                  return () => holder.classList.toggle(token.slice(1));
                }
                const [, name = "", value = ""] = token.match(/\[([\w-]+)(?:="?([^\]"]*)"?)?\]/) ?? [];
                const previous = holder.getAttribute(name);
                if (was) holder.removeAttribute(name);
                else holder.setAttribute(name, value);
                return () => (previous === null ? holder.removeAttribute(name) : holder.setAttribute(name, previous));
              };
              const before = props.map((name) => getComputedStyle(element, pseudo).getPropertyValue(name));
              let undo: (() => void) | null = null;
              let holder: Element | null = element;
              for (let depth = 0; holder && depth < 10; depth++, holder = holder.parentElement) {
                const restore = flip(holder);
                if (element.matches(selector) !== was) {
                  undo = restore;
                  break;
                }
                restore();
              }
              if (!undo) continue;
              matched++;
              settle();
              const after = props.map((name) => getComputedStyle(element, pseudo).getPropertyValue(name));
              undo();
              settle();
              if (props.some((_, i) => before[i] !== after[i])) changed++;
            }
            if (matched) out.push({ key: `${full} [${token}]`, matched, changed });
          }
        }
      }
      return out;
    });
    for (const result of results) {
      const entry = tally.get(result.key) ?? { matched: 0, changed: 0, path };
      entry.matched += result.matched;
      entry.changed += result.changed;
      tally.set(result.key, entry);
    }
  }
  await context.close();
  return [...tally].filter(([key, value]) => value.changed === 0 && !allowed(key)).map(([key, value]) => `${key} (${value.path}, ${width} ${theme})`);
};
