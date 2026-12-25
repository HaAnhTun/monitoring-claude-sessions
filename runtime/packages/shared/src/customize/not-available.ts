// What a person asks for that CAW refuses and no panel type stands for, with the reason an agent repeats to the person.

export interface NotAvailable {
  readonly id: string;
  /** At most `NOT_AVAILABLE_WHY_MAX` characters. */
  readonly why: string;
}

export const NOT_AVAILABLE_WHY_MAX = 80;

export const NOT_AVAILABLE: readonly NotAvailable[] = [
  { id: 'panel.git', why: 'no folder-scoped git source in the user instance' },
  { id: 'mods.code', why: "code panels need the person's decision; not built" },
  { id: 'theme', why: 'themes as data are not built; Settings has theme and density' },
];
