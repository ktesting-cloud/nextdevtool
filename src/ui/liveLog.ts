/** One line of the Next.js dev log. Next.js 16 writes JSON objects, older lines are plain text. */
export interface LogLine {
  time?: string;
  source?: string;
  level?: string;
  message: string;
}

const PLAIN = /^\[([^\]]+)\]\s+(\w+)\s+(LOG|INFO|WARN|ERROR|DEBUG)\s+(.*)$/;

export function parseLogLine(line: string): LogLine {
  if (line.startsWith('{')) {
    try {
      const entry = JSON.parse(line) as Record<string, unknown>;
      if (typeof entry.message === 'string') {
        return {
          message: entry.message,
          ...(typeof entry.timestamp === 'string' ? { time: entry.timestamp } : {}),
          ...(typeof entry.source === 'string' ? { source: entry.source } : {}),
          ...(typeof entry.level === 'string' ? { level: entry.level } : {}),
        };
      }
    } catch {
      // A line cut at the length limit is not valid JSON.
    }
    const level = line.match(/"level":"(\w+)"/)?.[1];
    return { message: line, ...(level ? { level } : {}) };
  }
  const plain = line.match(PLAIN);
  if (!plain) return { message: line };
  return { time: plain[1]!, source: plain[2]!, level: plain[3]!, message: plain[4]! };
}

/** A stack frame, which Next.js can log as an ERROR line of its own. */
const STACK_FRAME = /^\s*at\s/;

export function isLogError(line: LogLine): boolean {
  return line.level?.toUpperCase() === 'ERROR' && !STACK_FRAME.test(line.message);
}

export function countLogErrors(lines: readonly string[]): number {
  return lines.filter((line) => isLogError(parseLogLine(line))).length;
}
