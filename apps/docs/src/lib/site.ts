import { dependencies } from "../../package.json";

export const REPO = "https://github.com/leonardodipace/semola";
export const VERSION = dependencies.semola;
export const RELEASE_NOTES = `${REPO}/releases/tag/v${VERSION}`;

export const NAV = [
  { href: "/modules", label: "Modules" },
  { href: "/why", label: "Why Semola" },
  { href: "/docs", label: "Docs" },
];
