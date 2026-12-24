import { createMemo, createSignal, For, Show } from 'solid-js';
import type { AppMetadataFile, AssetCategory, AssetInfo, AssetSnapshot, RemotePattern } from '../../types.js';
import { formatBytes } from '../../ui/format.js';
import { Chip, EmptyState, Panel, StatGrid } from '../components/ui';

const KIND_LABEL: Record<AssetCategory, string> = {
  image: 'Image',
  font: 'Font',
  script: 'Script',
  style: 'Style',
  data: 'Data',
  media: 'Media',
  icon: 'Icon',
  other: 'Other',
};

const CATEGORY_LABEL: Record<AssetCategory, string> = {
  image: 'Images',
  font: 'Fonts',
  script: 'Scripts',
  style: 'Styles',
  data: 'Data',
  media: 'Media',
  icon: 'Icons',
  other: 'Other',
};

function hasNoReference(file: AssetInfo): boolean {
  return file.referencedBy.length === 0;
}

function patternText(pattern: RemotePattern): string {
  return [pattern.protocol, pattern.hostname, pattern.pathname].filter((part) => Boolean(part)).join(' ');
}

function MetadataList(props: { files: AppMetadataFile[] }) {
  return (
    <section class="rounded-xl border border-slate-200 bg-white" aria-label="App metadata">
      <h3 class="border-b border-slate-100 px-4 py-3 text-sm font-semibold text-slate-900">App metadata</h3>
      <ul class="flex flex-col">
        <For each={props.files}>
          {(file) => (
            <li class="border-b border-slate-100 px-4 py-3 last:border-0">
              <p class="break-all font-mono text-sm text-slate-900">{file.file}</p>
              <p class="mt-1 flex flex-wrap gap-x-3 gap-y-1 text-xs text-slate-600">
                <span>{file.kind}</span>
                <span>{file.form}</span>
                <span class="font-mono">{file.segment}</span>
                <Show when={file.contentType}>
                  <span>{file.contentType}</span>
                </Show>
                <Show when={file.size}>
                  {(size) => (
                    <span>
                      {size().width}×{size().height}
                    </span>
                  )}
                </Show>
                <Show when={file.alt}>
                  <span>alt {file.alt}</span>
                </Show>
                <Show when={file.generateImageMetadata}>
                  <span>generateImageMetadata</span>
                </Show>
                <Show when={file.generateSitemaps}>
                  <span>generateSitemaps</span>
                </Show>
              </p>
            </li>
          )}
        </For>
      </ul>
    </section>
  );
}

export function AssetsPanel(props: { assets: AssetSnapshot }) {
  const summary = () => props.assets.summary;
  const files = createMemo(() => [...props.assets.files].sort((a, b) => a.path.localeCompare(b.path)));
  const unreferencedCount = createMemo(() => files().filter(hasNoReference).length);
  const [selectedPath, setSelectedPath] = createSignal<string | null>(null);
  const selected = createMemo(() => files().find((file) => file.path === selectedPath()) ?? files()[0]);

  const appMetadata = () => props.assets.appMetadata ?? [];
  const remotePatterns = () => props.assets.remotePatterns ?? [];
  const meta = () => {
    const rows: { label: string; value: string }[] = [
      { label: 'Public files', value: String(summary().totalFiles) },
      { label: 'Total size', value: formatBytes(summary().totalSize) },
      { label: 'No reference found', value: String(unreferencedCount()) },
    ];
    if (summary().favicon) rows.push({ label: 'Favicon', value: summary().favicon ?? '' });
    if (summary().manifest) rows.push({ label: 'Manifest', value: summary().manifest ?? '' });
    if (summary().metadataFiles.length > 0) {
      rows.push({ label: 'Metadata files', value: summary().metadataFiles.join(', ') });
    }
    return rows;
  };

  return (
    <Panel
      title="Assets"
      description="Every file in the public directory, plus app metadata files and literal images.remotePatterns. Select a public file to see the source files that reference it."
      count={summary().totalFiles + appMetadata().length}
    >
      <Show
        when={files().length > 0 || appMetadata().length > 0 || remotePatterns().length > 0}
        fallback={<EmptyState>No files found in the public directory.</EmptyState>}
      >
      <Show when={files().length > 0}>
        <StatGrid label="Asset overview" items={meta().map((row) => ({ label: row.label, value: row.value }))} />
        <div class="grid gap-3 sm:grid-cols-2 xl:grid-cols-4" aria-label="Asset categories">
          <For each={summary().categories}>
            {(category) => (
              <div class="rounded-xl border border-slate-200 bg-white px-4 py-3">
                <Chip>{CATEGORY_LABEL[category.category]}</Chip>
                <strong class="mt-2 block text-xl tabular-nums text-slate-900">{category.count}</strong>
                <span class="text-xs text-slate-500">{formatBytes(category.size)}</span>
              </div>
            )}
          </For>
        </div>
        <div class="grid min-h-80 gap-4 lg:grid-cols-[minmax(0,360px)_1fr]">
          <ul class="max-h-[32rem] overflow-auto rounded-xl border border-slate-200" aria-label="Public files">
            <For each={files()}>
              {(file) => {
                const active = () => selected()?.path === file.path;
                return (
                  <li class="border-b border-slate-100 last:border-0">
                    <button
                      type="button"
                      aria-current={active() ? 'true' : undefined}
                      class={`flex w-full flex-col items-start gap-1 px-3 py-2 text-left ${active() ? 'bg-slate-50' : 'hover:bg-slate-50'}`}
                      onClick={() => setSelectedPath(file.path)}
                    >
                      <span class="break-all text-sm font-medium text-slate-900">{file.path}</span>
                      <span class="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-slate-500">
                        <span>
                          Kind <span class="font-medium text-slate-700">{KIND_LABEL[file.category]}</span>
                        </span>
                        <span>
                          Size <span class="tabular-nums text-slate-700">{formatBytes(file.size)}</span>
                        </span>
                        <Show when={hasNoReference(file)}>
                          <Chip tone="amber">No reference found</Chip>
                        </Show>
                      </span>
                    </button>
                  </li>
                );
              }}
            </For>
          </ul>
          <Show when={selected()}>
            {(file) => (
              <article class="rounded-xl border border-slate-200 bg-white p-4" aria-label="Asset detail">
                <header class="mb-4 flex flex-wrap items-center gap-2">
                  <h3 class="break-all text-sm font-semibold text-slate-900">{file().path}</h3>
                  <Show when={hasNoReference(file())}>
                    <Chip tone="amber">No reference found</Chip>
                  </Show>
                </header>
                <dl class="grid gap-4 sm:grid-cols-2">
                  <div>
                    <dt class="text-[11px] font-semibold uppercase tracking-wider text-slate-500">Kind</dt>
                    <dd class="mt-1 text-sm text-slate-900">{KIND_LABEL[file().category]}</dd>
                  </div>
                  <div>
                    <dt class="text-[11px] font-semibold uppercase tracking-wider text-slate-500">Size</dt>
                    <dd class="mt-1 text-sm tabular-nums text-slate-900">{formatBytes(file().size)}</dd>
                  </div>
                  <div class="min-w-0 sm:col-span-2">
                    <dt class="text-[11px] font-semibold uppercase tracking-wider text-slate-500">Referenced by</dt>
                    <dd class="mt-2">
                      <Show
                        when={file().referencedBy.length > 0}
                        fallback={<p class="text-sm text-slate-600">No scanned source file or stylesheet names this file. It can still be used through a path built at runtime.</p>}
                      >
                        <ul class="flex flex-col gap-1" aria-label="Source files">
                          <For each={file().referencedBy}>
                            {(ref) => (
                              <li class="break-all font-mono text-sm text-slate-900">
                                {ref.file}:{ref.line}
                              </li>
                            )}
                          </For>
                        </ul>
                      </Show>
                    </dd>
                  </div>
                </dl>
                <Show when={file().suggestions.length > 0}>
                  <div class="mt-4 flex flex-wrap gap-1.5" aria-label="Optimization suggestions">
                    <For each={file().suggestions}>
                      {(suggestion) => (
                        <span class="rounded-full border border-slate-200 px-2 py-0.5 text-xs text-slate-600">{suggestion}</span>
                      )}
                    </For>
                  </div>
                </Show>
              </article>
            )}
          </Show>
        </div>
      </Show>
      <Show when={appMetadata().length > 0}>
        <MetadataList files={appMetadata()} />
      </Show>
      <Show when={remotePatterns().length > 0}>
        <section class="rounded-xl border border-slate-200 bg-white" aria-label="Remote image patterns">
          <h3 class="border-b border-slate-100 px-4 py-3 text-sm font-semibold text-slate-900">Remote patterns</h3>
          <ul class="flex flex-col">
            <For each={remotePatterns()}>
              {(pattern) => <li class="border-b border-slate-100 px-4 py-2 font-mono text-sm text-slate-900 last:border-0">{patternText(pattern)}</li>}
            </For>
          </ul>
        </section>
      </Show>
      </Show>
    </Panel>
  );
}
