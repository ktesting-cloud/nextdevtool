import type { AppLayoutNode, RouteInfo } from '../../types.js';
import { RouteTree } from '../components/RouteTree';

export function RoutesPanel(props: { routes: RouteInfo[]; layout: AppLayoutNode | undefined }) {
  return (
    <RouteTree
      title="Routes"
      description="App Router segments in the order Next matches them. Route groups, parallel slots, and intercepting routes stay nested."
      routes={props.routes}
      layout={props.layout}
    />
  );
}
