// The byte budgets of everything an agent reads about customization (ADR 0128). Bytes of UTF-8 as printed, unless a name
// says otherwise. Changing a number needs a line in the ADR.

export const CUSTOMIZE_BUDGETS = {
  /** Characters of the sentence the skill description gains. */
  descriptionSentenceChars: 220,
  /** The customization section of `SKILL.md`. */
  router: 1_200,
  /** The guide that `customize` prints. */
  guide: 8_000,
  /** The section about data panels, `customize --section data`. */
  guideData: 3_000,
  /** The `customize --json` envelope, indent 2. */
  manifest: 2_000,
  panelList: 4_000,
  panelRow: 165,
  panelOne: 3_000,
  sourceList: 3_600,
  sourceOne: 4_000,
  limits: 1_200,
  examplesList: 2_500,
  exampleOne: 2_000,
  /** One schema as compact JSON on one line. */
  schema: 8_000,
  /** The generated `customize/AGENTS.md`, and `CLAUDE.md`. */
  homeAgents: 2_500,
} as const;
