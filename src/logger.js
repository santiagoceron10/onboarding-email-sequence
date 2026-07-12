/**
 * Tiny structured logger. Keeps every line greppable and JSON-parseable so
 * sends can be audited by dedupe key and outcome (see acceptance criteria).
 */
function emit(level, msg, meta = {}) {
  const line = {
    ts: new Date().toISOString(),
    level,
    msg,
    ...meta,
  };
  const out = level === 'error' ? console.error : console.log;
  out(JSON.stringify(line));
}

export const logger = {
  info: (msg, meta) => emit('info', msg, meta),
  warn: (msg, meta) => emit('warn', msg, meta),
  error: (msg, meta) => emit('error', msg, meta),
};
