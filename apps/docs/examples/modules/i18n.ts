// #region i18n
import { I18n } from "semola/i18n";

export const i18n = new I18n({
  defaultLocale: "en",
  locales: {
    en: { cart: { items: "You have {count:number} items" } },
    it: { cart: { items: "Hai {count:number} articoli" } },
  },
});

// setLocale changes this instance for every caller.
// In a server, create one instance per locale.
i18n.setLocale("it");
const line = i18n.translate("cart.items", { count: 3 });

// @ts-expect-error "cart.itmes" is not a key in the dictionary
i18n.translate("cart.itmes", { count: 3 });
// #endregion
export { line };
