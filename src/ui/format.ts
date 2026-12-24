import type { AppLayoutNode } from '../types.js';

export function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes < 1024) {
    const whole = Number.isFinite(bytes) ? Math.max(0, Math.floor(bytes)) : 0;
    return `${whole} B`;
  }
  const units = ['KB', 'MB', 'GB'] as const;
  let size = bytes / 1024;
  let unitIndex = 0;
  while (size >= 1024 && unitIndex < units.length - 1) {
    size /= 1024;
    unitIndex += 1;
  }
  const unit = units[unitIndex] ?? 'KB';
  return `${size.toFixed(size >= 10 ? 0 : 1)} ${unit}`;
}

export function humanize(value: string): string {
  return value
    .split(/[-_\s]+/)
    .filter(Boolean)
    .map((part) => part.slice(0, 1).toUpperCase() + part.slice(1))
    .join(' ');
}

export function normalizePath(filePath: string): string {
  return filePath.replaceAll('\\', '/');
}

export interface LayoutSummary {
  total: number;
  segments: number;
  slots: number;
  groups: number;
  intercepts: number;
}

export function summarizeLayout(root: AppLayoutNode | undefined): LayoutSummary {
  const summary: LayoutSummary = { total: 0, segments: 0, slots: 0, groups: 0, intercepts: 0 };
  if (!root) return summary;

  const visit = (node: AppLayoutNode) => {
    summary.total += 1;
    if (node.type === 'segment') summary.segments += 1;
    else if (node.type === 'slot') summary.slots += 1;
    else if (node.type === 'group') summary.groups += 1;
    else if (node.type === 'intercept') summary.intercepts += 1;
    for (const child of node.children) visit(child);
    for (const slot of node.slots) visit(slot);
  };

  for (const child of root.children) visit(child);
  for (const slot of root.slots) visit(slot);
  return summary;
}

/** True when any field contains the search text, ignoring case. An empty search matches every row. */
export function matchesSearch(query: string, fields: readonly (string | undefined)[]): boolean {
  const text = query.trim().toLowerCase();
  return !text || fields.some((field) => field?.toLowerCase().includes(text));
}
