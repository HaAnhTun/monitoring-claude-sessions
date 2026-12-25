import { routes } from '@mcs/shared';
import { DATA_SOURCE_IDS, DATA_SOURCES } from '@mcs/shared/layout';
import { describe, expect, it } from 'vitest';

import { ENDPOINT_ROUTE } from '../../data/endpoints.ts';
import { resolveSourceRequest } from './resolve-query.ts';
import { SOURCE_ENDPOINTS } from './source-endpoints.ts';

describe('source endpoints', () => {
  it('DP-09 map the ten sources to the open GET route of their table, one each', () => {
    expect(Object.keys(SOURCE_ENDPOINTS).sort()).toEqual([...DATA_SOURCE_IDS].sort());
    for (const id of DATA_SOURCE_IDS) {
      const routeId = ENDPOINT_ROUTE[SOURCE_ENDPOINTS[id]];
      expect(routeId, id).toBe(DATA_SOURCES[id].routeId);
      expect(routes[routeId].method, id).toBe('GET');
      expect(routes[routeId].access, id).toBe('open');
    }
    expect(new Set(Object.values(SOURCE_ENDPOINTS)).size).toBe(DATA_SOURCE_IDS.length);
  });
});

describe('resolveSourceRequest', () => {
  it('DP-08 gives the route, its path and the query as it is sent', () => {
    const request = resolveSourceRequest('sessions', {
      state: ['running', 'working'],
      limit: 20,
      hasErrors: true,
      q: 'build',
    });
    expect(request).toEqual({
      endpoint: 'sessions',
      routeId: 'listSessions',
      path: '/api/v3/sessions',
      query: { hasErrors: '1', limit: '20', q: 'build', state: 'running,working' },
      queryText: 'hasErrors=1&limit=20&q=build&state=running%2Cworking',
    });
  });

  it('DP-08 gives equal queries one text whatever the order of their keys, and leaves a false flag out', () => {
    const first = resolveSourceRequest('sessions', { dir: 'asc', limit: 5 });
    const second = resolveSourceRequest('sessions', { limit: 5, dir: 'asc', hasErrors: false });
    expect(second?.queryText).toBe(first?.queryText);
    expect(resolveSourceRequest('health', {})?.queryText).toBe('');
  });

  it('DP-09 gives nothing for a query the source or its route refuses', () => {
    for (const [source, query] of [
      ['sessions', { session: 'x' }],
      ['sessions', { cursor: 'c' }],
      ['sessions', { limit: 1000 }],
      // trimmed by the route before its minimum
      ['sessions', { q: '  a ' }],
      ['events', { range: '30d' }],
      ['usage', { groupBy: 'session' }],
      ['health', { range: '24h' }],
    ] as const) {
      expect(resolveSourceRequest(source, query), `${source} ${JSON.stringify(query)}`).toBeNull();
    }
  });
});
