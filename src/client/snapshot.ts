import { createSignal, onCleanup, onMount } from 'solid-js';
import type { LiveLogEvent, LiveMcpSnapshot, ProjectSnapshot } from '../types.js';
import { redactSnapshotEnv } from '../ui/env.js';

interface ServerErrorPayload {
  message?: string;
}

export function createProjectSnapshot() {
  const [snapshot, setSnapshot] = createSignal<ProjectSnapshot | null>(null);
  const [loading, setLoading] = createSignal(true);
  const [error, setError] = createSignal<string | null>(null);
  const [live, setLive] = createSignal<LiveMcpSnapshot | null>(null);
  const [logs, setLogs] = createSignal<string[]>([]);

  onMount(() => {
    let cancelled = false;
    const origin = window.location.origin;

    void (async () => {
      try {
        const response = await fetch(`${origin}/api/snapshot`);
        if (!response.ok) {
          throw new Error(`Failed to fetch snapshot: ${response.status}`);
        }
        const data = (await response.json()) as ProjectSnapshot;
        if (cancelled) return;
        setSnapshot(redactSnapshotEnv(data));
        setError(null);
      } catch (err) {
        if (!cancelled) setError(err instanceof Error ? err.message : String(err));
      } finally {
        if (!cancelled) setLoading(false);
      }
    })();

    const source = new EventSource(`${origin}/api/events`);

    source.addEventListener('snapshot', (event) => {
      if (cancelled) return;
      try {
        const data = JSON.parse((event as MessageEvent<string>).data) as ProjectSnapshot;
        setSnapshot(redactSnapshotEnv(data));
        setError(null);
        setLoading(false);
      } catch (parseError) {
        setError(parseError instanceof Error ? parseError.message : String(parseError));
        setLoading(false);
      }
    });

    source.addEventListener('mcp', (event) => {
      if (cancelled) return;
      try {
        const data = JSON.parse((event as MessageEvent<string>).data) as LiveMcpSnapshot;
        setLive(data);
      } catch {
        // A bad live payload leaves the static snapshot in place.
      }
    });

    source.addEventListener('log', (event) => {
      if (cancelled) return;
      try {
        const data = JSON.parse((event as MessageEvent<string>).data) as LiveLogEvent;
        const incoming = Array.isArray(data.lines) ? data.lines.filter((line) => typeof line === 'string') : [];
        setLogs((existing) => {
          const base = data.reset ? [] : existing;
          const next = base.concat(incoming);
          return next.length > 200 ? next.slice(next.length - 200) : next;
        });
      } catch {
        // Ignore a malformed log payload.
      }
    });

    source.addEventListener('server-error', (event) => {
      if (cancelled) return;
      try {
        const payload = JSON.parse((event as MessageEvent<string>).data) as ServerErrorPayload;
        setError(payload.message ?? 'Live update failed');
      } catch {
        setError('Live update failed');
      }
    });

    source.onerror = () => {
      if (cancelled || source.readyState !== EventSource.CLOSED) return;
      setError('Live updates disconnected');
      setLoading(false);
    };

    onCleanup(() => {
      cancelled = true;
      source.close();
    });
  });

  return { snapshot, loading, error, live, logs };
}
