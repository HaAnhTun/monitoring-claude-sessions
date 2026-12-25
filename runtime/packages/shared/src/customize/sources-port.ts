// The one place where the customization code reads the data sources of the data panels (ADR 0128). No source exists in this
// version: the port answers that, and the ticket that builds the sources replaces it.

export interface SourceCatalogEntry {
  readonly id: string;
  readonly summary: string;
}

export interface DataSourcesPort {
  readonly installed: boolean;
  list(): readonly SourceCatalogEntry[];
}

export const DATA_SOURCES: DataSourcesPort = { installed: false, list: () => [] };
