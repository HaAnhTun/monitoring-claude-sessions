;; The section about data panels that `customize --section data` prints (ADR 0128, 0131). Lines that start with ;; are
;; comments and are dropped; a marker in double braces is replaced by a name or by text generated from the source tables,
;; the limits, the examples and the finding actions.
;; After an edit run `npm run customize` in runtime/: it rewrites the committed lines and docs/customization/rendered/.
@@section data
{{version}}
CAW data panels

A data panel, type caw.data, SHOWS data CAW already has: a table, a list or a strip of figures. It runs no code and
has no button. Git state, files and transcripts are not sources: propose nothing and say it is not available.

PATTERN
 1 {{cli}} customize catalog sources        the sources: {{data:sources}}
 2 {{cli}} customize catalog sources ID     its query keys and fields: use only these
 3 add the panel (PowerShell 5.1 and cmd: put the op in a JSON array file and use --ops-file FILE)
   {{cli}} layout propose --op '{"op":"add","use":"caw.data","side":"right","config":CONFIG}' --request "..." --assume "..."
 4 {{cli}} layout wait PID --timeout 90     the person decides
 5 {{cli}} layout verify --wait 15

CONFIG: five keys (the set op replaces a whole key and keeps the others)
 source          an id of step 1
 query           the keys of that source; the route filters and sorts, a view does neither
 refreshSeconds  {{data:refresh}}
 view            table: columns (at most {{data:columns}}), each {field,render,title}
                 list: primary and optionally secondary, meta, badge, each {field,render}
                 stats: tiles (at most {{data:tiles}}), each {label,value:{agg,field}}, optionally render, where:{field,equals}
                 agg: count (no field), sum, max, min, avg, first (of the rows fetched), value (a field of the response)
                 a column or a list part may also take link and maxChars
 empty           the text when there is no row
 "link":{"session":FIELD} opens a session; FIELD is one marked (session link). A title is text or {"en":..,"vi":..}.

EXAMPLE CONFIG: {{data:example-title}}
{{data:example}}

FINDINGS of a config (apply a printed fix and propose again)
{{table:data-findings}}
