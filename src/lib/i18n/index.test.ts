import { describe, expect, test } from "bun:test";
import { I18n } from "./index.js";

describe("I18n", () => {
  describe("Basic translation", () => {
    test("should translate simple string", () => {
      const i18n = new I18n({
        defaultLocale: "en",
        locales: {
          en: { greeting: "Hello" },
          es: { greeting: "Hola" },
        },
      });

      expect(i18n.translate("greeting")).toBe("Hello");

      i18n.setLocale("es");
      expect(i18n.translate("greeting")).toBe("Hola");
    });

    test("should translate nested keys", () => {
      const i18n = new I18n({
        defaultLocale: "en",
        locales: {
          en: {
            messages: {
              welcome: "Welcome",
              goodbye: "Goodbye",
            },
          },
          es: {
            messages: {
              welcome: "Bienvenido",
              goodbye: "Adiós",
            },
          },
        },
      });

      expect(i18n.translate("messages.welcome")).toBe("Welcome");
      expect(i18n.translate("messages.goodbye")).toBe("Goodbye");

      i18n.setLocale("es");
      expect(i18n.translate("messages.welcome")).toBe("Bienvenido");
      expect(i18n.translate("messages.goodbye")).toBe("Adiós");
    });
  });

  describe("Fallback behavior", () => {
    test("should fallback to default locale when key not found in current locale", () => {
      const i18n = new I18n({
        defaultLocale: "en",
        locales: {
          en: {
            greeting: "Hello",
            farewell: "Goodbye",
          },
          es: {
            greeting: "Hola",
            // farewell is missing
          },
        },
      });

      i18n.setLocale("es");
      expect(i18n.translate("greeting")).toBe("Hola");
      expect(i18n.translate("farewell")).toBe("Goodbye"); // Falls back to English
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

    test("should return key when translation is an empty string", () => {
      const i18n = new I18n({
        defaultLocale: "en",
        locales: {
          en: { empty: "" },
        },
      });

      expect(i18n.translate("empty")).toBe("empty");
    });
  });

  describe("Parameter substitution", () => {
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
  });
});
