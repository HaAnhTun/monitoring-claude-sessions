// Query rules that several sources share.
import { LIFECYCLE_STATES } from '../../../api/entities.ts';
import { PRESETS } from '../../../api/filters.ts';
import type { QueryRule } from '../source-types.ts';

/** The lifecycle states and the alias `active`. */
export const STATE_RULE: QueryRule = { type: 'list', values: [...LIFECYCLE_STATES, 'active'], max: 10 };
export const DIR_RULE: QueryRule = { type: 'enum', values: ['asc', 'desc'] };
export const RANGE_RULE: QueryRule = { type: 'enum', values: PRESETS };
export const LIMIT_RULE: QueryRule = { type: 'int', min: 1, max: 100, default: 50 };
export const SHORT_LIMIT_RULE: QueryRule = { type: 'int', min: 1, max: 50, default: 50 };
export const SEARCH_RULE: QueryRule = { type: 'text', min: 2, max: 200 };
