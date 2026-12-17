let calls = 0;
const fetchRates = async () => {
  calls++;
  if (calls < 3) {
    throw new Error("rate provider 503");
  }
  return { eur: 1, usd: 1.08 };
};

// #region extra
import { createRetry } from "semola/extra";

export const loadRates = createRetry({
  input: fetchRates,
  maxRetries: 4,
});

const outcome = await loadRates();
// #endregion
export { outcome };
