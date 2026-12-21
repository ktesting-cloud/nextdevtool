export const DASHBOARD_SECTIONS = [
  { id: 'overview', label: 'Overview' },
  { id: 'routes', label: 'Routes' },
  { id: 'pages', label: 'Pages' },
  { id: 'layout', label: 'Layouts' },
  { id: 'components', label: 'Components' },
  { id: 'component-graph', label: 'Relationships' },
  { id: 'hooks', label: 'Hooks' },
  { id: 'data-fetching', label: 'Data fetching' },
  { id: 'network', label: 'Network' },
  { id: 'api', label: 'API explorer' },
  { id: 'middleware', label: 'Middleware' },
  { id: 'packages', label: 'Packages' },
  { id: 'env', label: 'Env' },
  { id: 'assets', label: 'Assets' },
  { id: 'live', label: 'Live' },
] as const;

export type SectionId = (typeof DASHBOARD_SECTIONS)[number]['id'];
