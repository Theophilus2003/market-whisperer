// src/logger.js — Tagged logger
// Outputs to stdout (consumed by agent log) and an in-memory ring buffer
// that the dashboard can fetch via the proxy /logs endpoint (PRD §9 Signal Log page).

const RING_BUFFER_SIZE = 500;
const ring = [];

const COLORS = {
  reset: '\x1b[0m',
  dim: '\x1b[2m',
  red: '\x1b[31m',
  green: '\x1b[32m',
  yellow: '\x1b[33m',
  blue: '\x1b[34m',
  magenta: '\x1b[35m',
  cyan: '\x1b[36m',
  gray: '\x1b[90m',
};

const TAG_COLORS = {
  INFO: COLORS.cyan,
  OK: COLORS.green,
  WARN: COLORS.yellow,
  ERR: COLORS.red,
  AI: COLORS.magenta,
  SIGNAL: COLORS.blue,
  TRADE: COLORS.green,
  CYCLE: COLORS.cyan,
  FALLBACK: COLORS.yellow,
};

function timestamp() {
  return new Date().toISOString().replace('T', ' ').slice(0, 19);
}

function push(tag, message, data) {
  const entry = {
    ts: Date.now(),
    iso: new Date().toISOString(),
    tag,
    message,
    data: data ?? null,
  };
  ring.push(entry);
  if (ring.length > RING_BUFFER_SIZE) ring.shift();

  const color = TAG_COLORS[tag] || COLORS.reset;
  const tagStr = `${color}[${tag.padEnd(8)}]${COLORS.reset}`;
  const tsStr = `${COLORS.gray}${timestamp()}${COLORS.reset}`;
  let line = `${tsStr} ${tagStr} ${message}`;
  if (data !== undefined && data !== null) {
    try {
      line += ` ${COLORS.dim}${JSON.stringify(data)}${COLORS.reset}`;
    } catch {
      line += ` ${COLORS.dim}[unserializable]${COLORS.reset}`;
    }
  }
  console.log(line);
}

export const log = {
  info: (m, d) => push('INFO', m, d),
  ok: (m, d) => push('OK', m, d),
  warn: (m, d) => push('WARN', m, d),
  err: (m, d) => push('ERR', m, d),
  ai: (m, d) => push('AI', m, d),
  signal: (m, d) => push('SIGNAL', m, d),
  trade: (m, d) => push('TRADE', m, d),
  cycle: (m, d) => push('CYCLE', m, d),
  fallback: (m, d) => push('FALLBACK', m, d),
  getRing: () => [...ring],
  clearRing: () => { ring.length = 0; },
};
