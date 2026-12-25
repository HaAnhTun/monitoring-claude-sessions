// What a data panel asks for: the config query, read once more through the allow-list of its source and the query schema of
// the route (`dataQuerySchema`), then in the form it is sent. A refused query is never sent.
import { queryString, routes, toQuery } from '@mcs/shared';
import { dataQuerySchema, type DataSourceId } from '@mcs/shared/layout';

import { ENDPOINT_ROUTE, type EndpointName } from '../../data/endpoints.ts';
import { SOURCE_ENDPOINTS } from './source-endpoints.ts';

export interface SourceRequest {
  readonly endpoint: EndpointName;
  readonly routeId: (typeof ENDPOINT_ROUTE)[(typeof SOURCE_ENDPOINTS)[DataSourceId]];
  readonly path: string;
  /** As sent: keys sorted, a list comma separated, a flag as `1`. */
  readonly query: Readonly<Record<string, string>>;
  /** The same as one string: equal queries have equal text, so two panels share one request. */
  readonly queryText: string;
}

/** `null`: the source or its route refuses the query, and nothing may be asked. */
export function resolveSourceRequest(
  source: DataSourceId,
  query: Readonly<Record<string, unknown>>,
): SourceRequest | null {
  const parsed = dataQuerySchema(source).safeParse(query);
  if (!parsed.success) return null;
  const wire = toQuery(parsed.data);
  const endpoint = SOURCE_ENDPOINTS[source];
  const routeId = ENDPOINT_ROUTE[endpoint];
  return { endpoint, routeId, path: routes[routeId].path, query: wire, queryText: queryString(wire) };
}
