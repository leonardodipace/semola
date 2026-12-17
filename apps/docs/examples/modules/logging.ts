// #region logging
import { ConsoleProvider, Logger } from "semola/logging";

export const log = new Logger("billing", [new ConsoleProvider()]);

log.info("invoice sent");
log.warning("payment retry scheduled");
// #endregion
