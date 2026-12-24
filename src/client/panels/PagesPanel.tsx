import type { AppLayoutNode, RouteInfo } from '../../types.js';
import { RouteTree } from '../components/RouteTree';

export function PagesPanel(props: { routes: RouteInfo[]; layout: AppLayoutNode | undefined; count: number }) {
  return (
    <RouteTree
      title="Pages"
      description="The same route tree. Select a route to see the layouts above it."
      routes={props.routes}
      layout={props.layout}
      segmentConfig
      count={props.count}
    />
  );
}
