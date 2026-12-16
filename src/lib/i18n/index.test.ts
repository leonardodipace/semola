import { describe, expect, test } from "bun:test";
import { I18n } from "./index.js";

describe("I18n", () => {
  test("should translate simple string", () => {
    const i18n = new I18n({
      defaultLocale: "en",
      locales: {
        en: { greeting: "Hello" },
        es: { greeting: "Hola" },
      },
    });

    expect(i18n.getLocale()).toBe("en");
    expect(i18n.translate("greeting")).toBe("Hello");

    i18n.setLocale("es");
    expect(i18n.translate("greeting")).toBe("Hola");
    expect(i18n.getLocale()).toBe("es");
  });

  test("should handle lists", () => {
    const i18n = new I18n({
      defaultLocale: "en",
      locales: {
        en: { sports: ["football", "tennis"] },
      },
    });

    expect(i18n.translate("sports.0")).toBe("football");
    expect(i18n.translate("sports.1")).toBe("tennis");
  });

  test("should return key when translation not found in any locale", () => {
    const i18n = new I18n({
      defaultLocale: "en",
      locales: {
        en: { greeting: "Hello" },
        es: { greeting: "Hola" },
      },
    });

    // @ts-expect-error - Testing with non-existent keys to verify fallback behavior
    expect(i18n.translate("nonexistent")).toBe("nonexistent");
    // @ts-expect-error - Testing with non-existent keys to verify fallback behavior
    expect(i18n.translate("missing.key")).toBe("missing.key");
  });

  test("should handle partial translations with fallback", () => {
    const i18n = new I18n({
      defaultLocale: "en",
      locales: {
        en: {
          dashboard: {
            title: "Dashboard",
            welcome: "Welcome to your dashboard",
            stats: {
              users: "Total Users: {count:number}",
              posts: "Total Posts: {count:number}",
            },
          },
        },
        de: {
          dashboard: {
            title: "Übersicht",
            stats: {
              users: "Gesamtbenutzer: {count:number}",
            },
          },
        },
      },
    });

    i18n.setLocale("de");
    expect(i18n.translate("dashboard.title")).toBe("Übersicht");
    expect(i18n.translate("dashboard.welcome")).toBe(
      "Welcome to your dashboard",
    );
    expect(i18n.translate("dashboard.stats.users", { count: 100 })).toBe(
      "Gesamtbenutzer: 100",
    );
    expect(i18n.translate("dashboard.stats.posts", { count: 50 })).toBe(
      "Total Posts: 50",
    );
  });

  test("should return key for an empty translation", () => {
    const i18n = new I18n({
      defaultLocale: "en",
      locales: { en: { empty: "" } },
    });

    expect(i18n.translate("empty")).toBe("empty");
  });

  test("should substitute multiple parameters", () => {
    const i18n = new I18n({
      defaultLocale: "en",
      locales: {
        en: {
          greeting: "Hello {name:string}, you have {count:number} messages",
        },
      },
    });

    expect(i18n.translate("greeting", { name: "Bob", count: 5 })).toBe(
      "Hello Bob, you have 5 messages",
    );
  });

  test("should return template as-is when no parameters provided for parameterized string", () => {
    const i18n = new I18n({
      defaultLocale: "en",
      locales: {
        en: {
          message: "Hello {name:string}",
        },
      },
    });

    // @ts-expect-error - TypeScript would catch this, but testing runtime behavior
    expect(i18n.translate("message")).toBe("Hello {name:string}");
  });
});
