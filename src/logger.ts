import { Writable } from 'node:stream';
import pino from 'pino';
import { config } from './config.js';

export interface LogEntry {
  time: number;
  level: number;
  levelName: string;
  message: string;
  fields: Record<string, unknown>;
}

const LEVEL_NAMES: Record<number, string> = {
  10: 'trace',
  20: 'debug',
  30: 'info',
  40: 'warn',
  50: 'error',
  60: 'fatal',
};

/** Buffer circular en memoria para la pagina de logs del dashboard. */
export class LogBuffer {
  private readonly entries: LogEntry[] = [];

  constructor(private readonly capacity = 500) {}

  push(entry: LogEntry): void {
    this.entries.push(entry);
    if (this.entries.length > this.capacity) {
      this.entries.splice(0, this.entries.length - this.capacity);
    }
  }

  recent(limit = 100, minLevel = 0): LogEntry[] {
    return this.entries
      .filter((entry) => entry.level >= minLevel)
      .slice(-Math.max(1, Math.min(limit, this.capacity)));
  }

  clear(): void {
    this.entries.length = 0;
  }
}

export const logBuffer = new LogBuffer(500);

function prettyLine(entry: LogEntry): string {
  const time = new Date(entry.time).toISOString().slice(11, 19);
  const extra = Object.keys(entry.fields).length > 0 ? ' ' + JSON.stringify(entry.fields) : '';
  return `${time} ${entry.levelName.toUpperCase().padEnd(5)} ${entry.message}${extra}\n`;
}

class DashboardStream extends Writable {
  override _write(
    chunk: Buffer | string,
    _encoding: BufferEncoding,
    callback: (error?: Error | null) => void,
  ): void {
    const text = chunk.toString().trim();
    if (text) {
      try {
        const parsed = JSON.parse(text) as Record<string, unknown>;
        const level = typeof parsed.level === 'number' ? parsed.level : 30;
        const { level: _level, time, msg, pid: _pid, hostname: _hostname, ...fields } = parsed;
        const entry: LogEntry = {
          time: typeof time === 'number' ? time : Date.now(),
          level,
          levelName: LEVEL_NAMES[level] ?? String(level),
          message: typeof msg === 'string' ? msg : '',
          fields,
        };
        logBuffer.push(entry);
        if (config.logPretty) {
          process.stdout.write(prettyLine(entry));
        } else {
          process.stdout.write(text + '\n');
        }
      } catch {
        process.stdout.write(text + '\n');
      }
    }
    callback();
  }
}

export const logger = pino(
  {
    level: config.logLevel,
    base: { service: 'karakord' },
    timestamp: pino.stdTimeFunctions.epochTime,
  },
  new DashboardStream(),
);

export type Logger = pino.Logger;
