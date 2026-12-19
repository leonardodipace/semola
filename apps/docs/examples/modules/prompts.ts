// #region prompts
import { confirm, select } from "semola/prompts";

export const askDeploy = async () => {
  const target = await select({
    message: "Deploy to",
    choices: [
      { value: "staging", label: "Staging" },
      { value: "production", label: "Production", hint: "needs approval" },
    ],
  });

  const sure = await confirm({
    message: `Deploy to ${target}?`,
    defaultValue: false,
  });

  return { target, sure };
};
// #endregion
