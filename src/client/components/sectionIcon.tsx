import type { SectionId } from '../../ui/sections.js';

const PATHS: Record<SectionId, string> = {
  overview: 'M4 4h6v6H4zM14 4h6v6h-6zM4 14h6v6H4zM14 14h6v6h-6z',
  routes: 'M6 4v16M6 8h7l4-4M6 12h7l4 4M6 16h8',
  pages: 'M7 3h7l5 5v13H7zM14 3v5h5M9 13h6M9 17h4',
  layout: 'M4 4h16v6H4zM4 14h7v6H4zM13 14h7v6h-7z',
  components: 'M12 3l8 4.5v9L12 21l-8-4.5v-9zM12 12l8-4.5M12 12v9M12 12L4 7.5',
  'component-graph': 'M4 8h15m-4-4 4 4-4 4M20 16H5m4-4-4 4 4 4',
  hooks: 'M16 6a4 4 0 0 0-8 0c0 6 8 6 8 12a4 4 0 0 1-8 0',
  'data-fetching': 'M12 4v10M8 10l4 4 4-4M5 18h14',
  network: 'M3 12h4l2-5 4 10 2-5h6',
  api: 'M8 8l-3 4 3 4M16 8l3 4-3 4',
  middleware: 'M4 5h16l-6 7v6l-4 2v-8z',
  packages: 'M3 7l9-4 9 4-9 4zM3 7v10l9 4 9-4V7M12 11v10',
  env: 'M8 14a4 4 0 1 1 0-8 4 4 0 0 1 0 8zM11.5 12H20M16 12v3M13.5 12v2',
  assets: 'M4 5h16v14H4zM8.5 10a1.5 1.5 0 1 0 0-3 1.5 1.5 0 0 0 0 3zM4 16l5-4 4 3 3-2 4 3',
  live: 'M12 3a9 9 0 1 0 0 18 9 9 0 0 0 0-18zM12 12m-2 0a2 2 0 1 0 4 0a2 2 0 1 0-4 0',
};

export function SectionIcon(props: { id: SectionId }) {
  return (
    <svg
      viewBox="0 0 24 24"
      class="h-4 w-4 shrink-0"
      fill="none"
      stroke="currentColor"
      stroke-width="1.75"
      stroke-linecap="round"
      stroke-linejoin="round"
      aria-hidden="true"
    >
      <path d={PATHS[props.id]} />
    </svg>
  );
}
