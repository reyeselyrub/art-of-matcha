/**
 * Structured JSON logging (one line per event — readable in `wrangler tail` and Workers Logs).
 *
 * Rules: never log request/response bodies, headers, query strings or credentials. As a safety
 * net, fields whose names look sensitive are replaced with "[redacted]" and anything that looks
 * like a bearer/Square token inside a string is masked.
 */

export type LogLevel = 'info' | 'warn' | 'error';
export type LogFields = Record<string, unknown>;
export type LogSink = (line: string, level: LogLevel) => void;

export interface Logger {
  info(event: string, fields?: LogFields): void;
  warn(event: string, fields?: LogFields): void;
  error(event: string, fields?: LogFields): void;
  child(fields: LogFields): Logger;
}

const SENSITIVE_KEY = /(token|secret|password|passwd|authorization|cookie|api[-_]?key|access[-_]?key|signature[-_]?key|credential|email|phone|card|cvv|address|customer[-_]?name|display[-_]?name|recipient|buyer|notes?)/i;
// Square tokens start with EAAA; Resend keys start with re_; also mask anything after "Bearer ".
const SENSITIVE_VALUE = /(Bearer\s+)[^\s"']+|EAAA[A-Za-z0-9_-]{8,}|re_[A-Za-z0-9_-]{8,}/g;

export function redact(value: unknown, depth = 0): unknown {
  if (depth > 4) return '[truncated]';
  if (typeof value === 'string') {
    const s = value.replace(SENSITIVE_VALUE, (_m, bearer?: string) => (bearer ? `${bearer}[redacted]` : '[redacted]'));
    return s.length > 500 ? s.slice(0, 500) + '…' : s;
  }
  if (Array.isArray(value)) return value.slice(0, 20).map((v) => redact(v, depth + 1));
  if (value && typeof value === 'object') {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value)) out[k] = SENSITIVE_KEY.test(k) ? '[redacted]' : redact(v, depth + 1);
    return out;
  }
  return value;
}

const defaultSink: LogSink = (line, level) => {
  if (level === 'error') console.error(line);
  else if (level === 'warn') console.warn(line);
  else console.log(line);
};

export function createLogger(base: LogFields = {}, sink: LogSink = defaultSink): Logger {
  const write = (level: LogLevel, event: string, fields: LogFields = {}) => {
    const entry = redact({ level, event, time: new Date().toISOString(), ...base, ...fields }) as LogFields;
    try {
      sink(JSON.stringify(entry), level);
    } catch {
      /* logging must never break a request */
    }
  };
  return {
    info: (e, f) => write('info', e, f),
    warn: (e, f) => write('warn', e, f),
    error: (e, f) => write('error', e, f),
    child: (f) => createLogger({ ...base, ...f }, sink),
  };
}
