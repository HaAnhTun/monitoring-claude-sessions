/// <reference types="node" />
import { readFileSync, readdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

import { describe, expect, it } from 'vitest';

// The contracts of the layout system, the panel registry and the data sources are read in one file each (ADR 0128), so a
// change there is a change of one file here.
const folder = fileURLToPath(new URL('./', import.meta.url));
const PORTS = ['layout-port.ts', 'registry-port.ts', 'sources-port.ts'];

describe('the ports of the customization code', () => {
  it('are the only files that import the layout folder', () => {
    const offenders = readdirSync(folder)
      .filter((name) => name.endsWith('.ts') && !name.endsWith('.test.ts') && !PORTS.includes(name))
      .filter((name) => readFileSync(`${folder}${name}`, 'utf8').includes("from '../layout/"));
    expect(offenders).toEqual([]);
  });
});
