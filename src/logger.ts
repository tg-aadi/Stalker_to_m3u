export type LogLevel = "debug" | "info" | "warn" | "error";

export interface LogEntry {
  level: LogLevel;
  event: string;
  requestId?: string;
  [key: string]: unknown;
}

export function log(entry: LogEntry): void {
  const payload = JSON.stringify({
    ts: new Date().toISOString(),
    ...entry,
  });
  if (entry.level === "error") {
    console.error(payload);
  } else if (entry.level === "warn") {
    console.warn(payload);
  } else {
    console.log(payload);
  }
}

export function createRequestLogger(requestId: string) {
  return {
    debug: (event: string, data: Record<string, unknown> = {}) =>
      log({ level: "debug", event, requestId, ...data }),
    info: (event: string, data: Record<string, unknown> = {}) =>
      log({ level: "info", event, requestId, ...data }),
    warn: (event: string, data: Record<string, unknown> = {}) =>
      log({ level: "warn", event, requestId, ...data }),
    error: (event: string, data: Record<string, unknown> = {}) =>
      log({ level: "error", event, requestId, ...data }),
  };
}

export type RequestLogger = ReturnType<typeof createRequestLogger>;
