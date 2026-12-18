// #region i18n
import { I18n } from "semola/i18n";

const locales = {
  en: {
    welcome: "Welcome back, {name:string}",
    billing: { due: "{count:number} invoices are due" },
  },
  it: {
    welcome: "Bentornato, {name:string}",
  },
} as const;

// One instance per request, so switching locale never leaks across users.
const forLocale = (locale: "en" | "it") => {
  const i18n = new I18n({ defaultLocale: "en", locales });
  i18n.setLocale(locale);
  return i18n;
};

const it = forLocale("it");
const welcome = it.translate("welcome", { name: "Ada" });
// "Bentornato, Ada"
const due = it.translate("billing.due", { count: 2 });
// Italian has no billing.due yet, so English fills in: "2 invoices are due"
// #endregion
export { due, welcome };
