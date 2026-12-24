import type { ProjectSnapshot } from '../types.js';
import { redactSnapshotEnv } from '../ui/env.js';

/** Each top-level snapshot field as JSON text, so two snapshots compare without a deep walk. */
export type SnapshotSections = ReadonlyMap<string, string>;

const cache = new WeakMap<ProjectSnapshot, SnapshotSections>();

/** Serialized once per snapshot and shared by every open dashboard. */
export function sectionsOf(snapshot: ProjectSnapshot): SnapshotSections {
  let sections = cache.get(snapshot);
  if (!sections) {
    sections = new Map(Object.entries(redactSnapshotEnv(snapshot))
      .filter(([, value]) => value !== undefined)
      .map(([name, value]) => [name, JSON.stringify(value)]));
    cache.set(snapshot, sections);
  }
  return sections;
}

export function joinSections(sections: SnapshotSections): string {
  return `{${[...sections].map(([name, json]) => `${JSON.stringify(name)}:${json}`).join(',')}}`;
}

/** A `SnapshotPatch` as JSON text. */
export function patchBetween(before: SnapshotSections, after: SnapshotSections): string {
  const changed = new Map([...after].filter(([name, json]) => before.get(name) !== json));
  const removed = [...before.keys()].filter((name) => !after.has(name));
  return `{"set":${joinSections(changed)},"remove":${JSON.stringify(removed)}}`;
}
