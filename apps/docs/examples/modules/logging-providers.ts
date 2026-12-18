// #region logging
import {
  ConsoleProvider,
  JSONFormatter,
  type LogDataType,
  Logger,
  LoggerProvider,
  LogLevel,
} from "semola/logging";

// A provider is a class with execute(). This one keeps errors for an alert digest.
class AlertProvider extends LoggerProvider {
  public alerts: string[] = [];

  public execute(data: LogDataType) {
    // Each provider applies its own level.
    if (LogLevel[data.level] < this.getLogLevel()) return;
    this.alerts.push(`${data.level}: ${String(data.msg)}`);
  }
}

export const alerts = new AlertProvider({ level: "error" });

export const log = new Logger("payments", [
  // JSON lines from warning up, for the log collector.
  new ConsoleProvider({ level: "warning", formatter: new JSONFormatter() }),
  alerts,
]);

log.debug("card tokenized"); // below both thresholds: dropped
log.warning("retrying charge");
log.error("charge failed after 3 attempts");
// alerts.alerts: ["error: charge failed after 3 attempts"]
// #endregion
