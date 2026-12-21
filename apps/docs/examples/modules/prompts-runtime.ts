// #region prompts
import { input, number, type PromptRuntime } from "semola/prompts";

// Types the given text, then presses Enter. No terminal needed.
const typing = (text: string): PromptRuntime => {
  const keys = [...text].map((value) => ({ name: "character" as const, value }));
  return {
    isInteractive: () => true,
    init: () => {},
    readKey: async () => keys.shift() ?? { name: "enter" },
    render: () => {},
    done: () => {},
    close: () => {},
  };
};

const name = await input(
  {
    message: "Service name",
    validate: (value) => {
      if (/^[a-z-]+$/.test(value)) return null;

      return "Use a-z and dashes";
    },
  },
  typing("billing-api"),
);
const port = await number({ message: "Port", min: 1, max: 65535 }, typing("8080"));
// name === "billing-api", port === 8080
// #endregion
export { name, port };
