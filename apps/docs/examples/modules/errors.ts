// #region errors
import { readFile } from "node:fs/promises";
import { mightThrow, mightThrowSync } from "semola/errors";

export const loadConfig = async (path: string) => {
  const [readError, text] = await mightThrow(readFile(path, "utf8"));

  if (readError) {
    return { port: 3000 };
  }

  const [parseError, config] = mightThrowSync(() => JSON.parse(text));

  if (parseError) {
    throw new Error(`Invalid JSON in ${path}: ${parseError.message}`);
  }

  return config;
};
// #endregion
