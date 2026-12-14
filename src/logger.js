import fs from 'node:fs';
import path from 'node:path';
import { LOG_DIR, LOG_KEEP_DAYS } from './config.js';

let lastCleanupDate = '';

function pad2(n) {
  return String(n).padStart(2, '0');
}

function formatLocalDate(d = new Date()) {
  return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`;
}

function formatLocalTimestamp(d = new Date()) {
  return `${formatLocalDate(d)} ${pad2(d.getHours())}:${pad2(d.getMinutes())}:${pad2(d.getSeconds())}`;
}

function cleanupOldLogs(todayStr) {
  if (lastCleanupDate === todayStr) return;
  lastCleanupDate = todayStr;
  try {
    fs.mkdirSync(LOG_DIR, { recursive: true });
    const cutoff = Date.now() - LOG_KEEP_DAYS * 86400 * 1000;
    for (const entry of fs.readdirSync(LOG_DIR)) {
      const m = /^server-(\d{4}-\d{2}-\d{2})\.log$/.exec(entry);
      if (!m) continue;
      const full = path.join(LOG_DIR, entry);
      try {
        const st = fs.statSync(full);
        if (st.mtimeMs < cutoff) {
          fs.unlinkSync(full);
        }
      } catch {
        // ignore individual file errors
      }
    }
  } catch {
    // ignore log dir errors
  }
}

function writeLog(level, message, err) {
  const now = new Date();
  const todayStr = formatLocalDate(now);
  cleanupOldLogs(todayStr);

  const ts = formatLocalTimestamp(now);
  let line = `[${ts}] [${level}] ${message}`;
  if (err) {
    line += err instanceof Error ? `\n${err.stack || err.message}` : ` ${String(err)}`;
  }

  if (level === 'ERROR') {
    console.error(line);
  } else if (level === 'WARN') {
    console.warn(line);
  } else {
    console.log(line);
  }

  try {
    fs.mkdirSync(LOG_DIR, { recursive: true });
    const logFile = path.join(LOG_DIR, `server-${todayStr}.log`);
    fs.appendFileSync(logFile, line + '\n', 'utf8');
  } catch {
    // never crash on log write failure
  }
}

export const logger = {
  info: (msg) => writeLog('INFO', msg),
  warn: (msg, err) => writeLog('WARN', msg, err),
  error: (msg, err) => writeLog('ERROR', msg, err),
};
