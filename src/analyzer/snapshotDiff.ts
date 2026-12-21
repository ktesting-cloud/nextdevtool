function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function rows(snapshot: Record<string, unknown>, field: string): Record<string, unknown>[] {
  const value = snapshot[field];
  if (Array.isArray(value) && value.every(isRecord)) return value;
  throw new Error(`Invalid nextdevtool snapshot: expected a ${field} array.`);
}

function string(row: Record<string, unknown>, field: string): string {
  const value = row[field];
  if (typeof value === 'string') return value;
  throw new Error(`Invalid nextdevtool snapshot: expected a string for ${field}.`);
}

function inventory(value: unknown) {
  if (!isRecord(value)) throw new Error('Invalid nextdevtool snapshot: expected a JSON object.');
  return {
    routes: rows(value, 'routes').map((route) => ({
      router: string(route, 'segmentType'), path: string(route, 'path'),
      kind: string(route, 'kind'), file: string(route, 'file'),
    })),
    handlers: rows(value, 'apiEndpoints').map((handler) => {
      const methods = handler.methods;
      if (!Array.isArray(methods) || !methods.every((method) => typeof method === 'string')) {
        throw new Error('Invalid nextdevtool snapshot: expected an array of HTTP methods.');
      }
      return {
        source: string(handler, 'source'), path: string(handler, 'path'), file: string(handler, 'file'),
        ...(typeof handler.action === 'string' ? { action: handler.action } : {}),
        methods: [...new Set(methods)].sort(),
      };
    }),
    envReads: rows(value, 'envVariables').map((read) => ({
      name: string(read, 'name'), file: string(read, 'file'), side: string(read, 'side'),
    })),
  };
}

function diffRows<Row extends object>(before: Row[], after: Row[]) {
  const counts = new Map<string, { row: Row; count: number }>();
  const tally = (rows: Row[], delta: number) => {
    for (const row of rows) {
      const key = JSON.stringify(row);
      const entry = counts.get(key);
      if (entry) entry.count += delta;
      else counts.set(key, { row, count: delta });
    }
  };
  tally(before, -1);
  tally(after, 1);
  const added: (Row & { count: number })[] = [];
  const removed: (Row & { count: number })[] = [];
  for (const key of [...counts.keys()].sort()) {
    const { row, count } = counts.get(key)!;
    if (!count) continue;
    (count > 0 ? added : removed).push({ ...row, count: Math.abs(count) });
  }
  return { added, removed };
}

/** Compare source identities and occurrences without using machine paths, timestamps, or line offsets. */
export function diffSnapshots(previous: unknown, current: unknown) {
  const before = inventory(previous);
  const after = inventory(current);
  return {
    routes: diffRows(before.routes, after.routes),
    handlers: diffRows(before.handlers, after.handlers),
    envReads: diffRows(before.envReads, after.envReads),
  };
}
