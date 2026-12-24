// The jitless schema runtime (CAW-153, ADR 0086, TC-SEC-17). zod asks once whether it may compile parsers, by building an empty
// function, and it asks when the FIRST object schema of the process is created, not when one is used. A page whose policy has no
// `unsafe-eval` refuses, zod goes on without, and the browser still reports a violation. `jitless` skips the question.
//
// So this module is a side effect to import before every module that declares a schema: it is the first import of the web
// entry, and `sideEffects` of the package lists it, or a bundler would drop the import. Node processes do not import it: they
// have no such policy and keep the compiled parsers.
import { z } from 'zod';

z.config({ jitless: true });
