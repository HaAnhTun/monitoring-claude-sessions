// The guard of the routes of an agent (design 6.2, ADR 0116): everything under `/api/v3/control/`, and nothing else. A program
// on this machine calls them with the bearer of a grant that a person created; a web page never does. In this order, after the
// guards of every request (`Host`, `Origin`, URL length) and the csrf guard of a write:
//   1. any `Origin` header, the app's own included, is `403 origin_not_allowed` (a browser sends one on every write);
//   2. any `Sec-Fetch-Site` header is `403 cross_site_request` (a browser sends one on every request);
//   3. the switch: anything but `on` is `403 control_disabled`;
//   4. the bearer: `401 grant_required` (challenge `CAW-Grant`), `429 access_rate_limited` after too many wrong ones,
//      `429 control_budget` past the request limit of the grant.
// Only then are the parameters and the body read. No cookie and no control token is looked at. A refused write closes the
// connection, so its body is never read; a refusal repeats nothing the client sent and writes no log line.
import type { RequestHandler } from 'express';

import type { GrantVerifier } from '../control/ports.ts';
import { sendError } from '../errors.ts';
import type { AccessContext } from './access-guard.ts';
import { headerText } from './guards.ts';

const SAFE_METHODS: ReadonlySet<string> = new Set(['GET', 'HEAD']);

export function grantGuard(verifier: GrantVerifier): RequestHandler {
  return (req, res, next) => {
    const refusal = SAFE_METHODS.has(req.method) ? {} : { closeConnection: true };
    if (req.headers.origin !== undefined) {
      sendError(res, 'origin_not_allowed', refusal);
      return;
    }
    if (req.headers['sec-fetch-site'] !== undefined) {
      sendError(res, 'cross_site_request', refusal);
      return;
    }
    if (verifier.mode() !== 'on') {
      sendError(res, 'control_disabled', refusal);
      return;
    }
    const verdict = verifier.verify(headerText(req.headers.authorization));
    if (!verdict.ok) {
      if (verdict.reason === 'rate_limited') {
        sendError(res, 'access_rate_limited', { ...refusal, retryAfterSeconds: verdict.retryAfterMs / 1000 });
      } else if (verdict.reason === 'budget') {
        sendError(res, 'control_budget', { ...refusal, details: [{ path: 'budget', issue: 'requests' }] });
      } else {
        sendError(res, 'grant_required', refusal);
      }
      return;
    }
    const { grantId, kind, label, subject } = verdict.principal;
    res.locals['access'] = { via: 'grant', grantId, kind, label, subject } satisfies AccessContext;
    next();
  };
}
