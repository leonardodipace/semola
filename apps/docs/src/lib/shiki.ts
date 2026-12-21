import type { Element, Root } from "hast";
import { createCssVariablesTheme, type ShikiTransformer } from "shiki";

export const cssVariablesTheme = createCssVariablesTheme({
  name: "semola",
  variablePrefix: "--shiki-",
  fontStyle: true,
});

const icon: Element = {
  type: "element",
  tagName: "svg",
  properties: {
    width: "13",
    height: "13",
    viewBox: "0 0 16 16",
    fill: "none",
    stroke: "currentColor",
    strokeWidth: "1.35",
    strokeLinecap: "round",
    strokeLinejoin: "round",
    ariaHidden: "true",
  },
  children: [
    { type: "element", tagName: "rect", properties: { x: "5.5", y: "5.5", width: "8", height: "8", rx: "1.5" }, children: [] },
    { type: "element", tagName: "path", properties: { d: "M10.5 3.5v-.5A1.5 1.5 0 0 0 9 1.5H4A1.5 1.5 0 0 0 2.5 3v5A1.5 1.5 0 0 0 4 9.5h.5" }, children: [] },
  ],
};

const check: Element = {
  type: "element",
  tagName: "svg",
  properties: {
    width: "13",
    height: "13",
    viewBox: "0 0 16 16",
    fill: "none",
    stroke: "currentColor",
    strokeWidth: "1.35",
    strokeLinecap: "round",
    strokeLinejoin: "round",
    ariaHidden: "true",
  },
  children: [{ type: "element", tagName: "path", properties: { d: "m3 8.5 3 3 7-7" }, children: [] }],
};

const span = (className: string, child: Element) =>
  ({ type: "element", tagName: "span", properties: { className: [className] }, children: [child] }) satisfies Element;

// The button copies its block's text on click (scripts/site.ts), so the code is not duplicated into an attribute.
export const copyButton: ShikiTransformer = {
  name: "semola:copy-button",
  root(root: Root) {
    const pre = root.children.find((node) => node.type === "element" && node.tagName === "pre");
    if (pre?.type !== "element") return;

    const button: Element = {
      type: "element",
      tagName: "button",
      properties: { type: "button", className: ["copy-btn", "pre-copy"], ariaLabel: "Copy code", dataCopyBlock: "" },
      children: [span("idle", icon), span("done", check)],
    };

    root.children = [{ type: "element", tagName: "div", properties: { className: ["pre-wrap"] }, children: [pre, button] }];
  },
};
