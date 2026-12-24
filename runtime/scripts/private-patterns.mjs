// The patterns of private data, in one place: the history scanner (scan-private-data.mjs) and the tree text gate (check-text,
// ADR 0076 decision 2) read this table, so the two cannot disagree. The long-hex and Vietnamese-letter rules belong to the
// tree gate alone (the scanner looks for personal data, and a commit hash or a translated line is none). Zero dependencies, no file or process access.
// Every expression starts at a fixed boundary and has bounded repetitions, so a very long line is scanned in linear time.

/** Rules whose hits are review items: they fail a run only in strict mode. */
export const REVIEW_RULES = new Set(['uuid-review', 'drive-path-review']);

/** User names that examples and fixtures use. Compared without case; any name that starts with `fixture` passes too. */
const PLACEHOLDER_USERS = new Set(
  (
    'x me u i user users username you yourname name example sample someone somebody some other test tester dev alice bob ' +
    'public default all runner runneradmin node nobody'
  ).split(' '),
);

/** First folders of a drive that say nothing about a person: system folders and placeholder names. */
const PLACEHOLDER_FOLDERS = new Set(
  (
    'windows program programdata users perflogs system32 recovery temp tmp work repo repos project projects workspace ws ' +
    'path dir folder example examples sample test tests tools bin node npm x me user'
  ).split(' '),
);

/** Mail providers: an address there is personal, but it names no employer. */
const PUBLIC_MAIL = new Set(
  'gmail.com googlemail.com outlook.com hotmail.com live.com yahoo.com icloud.com me.com proton.me protonmail.com'.split(
    ' ',
  ),
);

const EMAIL =
  /(?<![A-Za-z0-9._%+-])([A-Za-z0-9._%+-]{1,64})@((?:[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?\.){1,8}[A-Za-z]{2,24})(?![A-Za-z0-9-])/g;

/** A user name: everything up to a separator, a quote, or a character that starts a placeholder (`<name>`, `$USER`). */
const NAME = '([^\\\\/\\s"\'<>|:*?$%{}()\\[\\]`,;=&#^+]{1,64})';
const HOME_PATHS = [
  // Windows, also with doubled backslashes as written inside JSON.
  new RegExp(`(?<![A-Za-z0-9])[A-Za-z]:(?:\\\\{1,4}|/)[Uu][Ss][Ee][Rr][Ss](?:\\\\{1,4}|/)${NAME}`, 'g'),
  // Git Bash, Cygwin and WSL spellings of a Windows drive.
  new RegExp(`(?<![A-Za-z0-9_.~-])/(?:mnt/|cygdrive/)?[a-z]/[Uu]sers/${NAME}`, 'g'),
  // Linux and macOS.
  new RegExp(`(?<![A-Za-z0-9_.~-])/(?:home|Users)/${NAME}`, 'g'),
  // The folder name Claude Code gives a project under a Windows home (`C--Users-<name>-...`).
  /(?<![A-Za-z0-9])[A-Za-z]--Users-([A-Za-z0-9_.]{1,64})/g,
];

const DRIVE_PATH = /(?<![A-Za-z0-9])([A-Za-z]):(?:\\{1,4}|\/(?!\/))([^\\/\s"'<>|:*?$%{}()[\]`,;=&#^+]{1,64})/g;

const SECRETS = [
  /sk-ant-[A-Za-z0-9_-]{20,}/g,
  /sk-proj-[A-Za-z0-9_-]{20,}/g,
  /gh[pousr]_[A-Za-z0-9]{36}/g,
  /github_pat_[A-Za-z0-9_]{40,}/g,
  /xox[abprs]-[A-Za-z0-9-]{10,}/g,
  /(?<![A-Za-z0-9])AKIA[0-9A-Z]{16}(?![A-Za-z0-9])/g,
  /(?<![A-Za-z0-9])AIza[0-9A-Za-z_-]{35}/g,
  /(?<![A-Za-z0-9])npm_[A-Za-z0-9]{36}/g,
  /-----BEGIN (?:[A-Z]{2,12} ){0,3}PRIVATE KEY-----/g,
];

export const UUID =
  /(?<![0-9A-Fa-f])[0-9A-Fa-f]{8}-[0-9A-Fa-f]{4}-[0-9A-Fa-f]{4}-[0-9A-Fa-f]{4}-[0-9A-Fa-f]{12}(?![0-9A-Fa-f])/g;

/** The shape fixtures use (`xxxxxxxx-0000-4000-8000-xxxxxxxxxxxx`), or every group one repeated digit: not a real id. */
export function isSyntheticUuid(uuid) {
  const value = uuid.toLowerCase();
  if (/^[0-9a-f]{8}-0000-4000-8000-[0-9a-f]{12}$/.test(value)) return true;
  return value.split('-').every((group) => /^(.)\1*$/.test(group));
}

export function isPlaceholderUser(name) {
  const lower = name.toLowerCase();
  return PLACEHOLDER_USERS.has(lower) || lower.startsWith('fixture');
}

/** Addresses that belong to nobody: documentation domains, noreply senders, the SSH user of a git host, asset names. */
function isPlaceholderEmail(local, domain) {
  const host = domain.toLowerCase();
  const user = local.toLowerCase();
  if (/(?:^|\.)example\.(?:com|org|net)$/.test(host) || /\.(?:example|invalid|test|localhost)$/.test(host)) return true;
  if (/\.(?:png|jpe?g|gif|svg|webp)$/.test(host)) return true;
  if (user === 'noreply' || user === 'no-reply' || host === 'users.noreply.github.com') return true;
  return user === 'git';
}

/** A commit identity that is safe to publish. */
export function isNoreplyIdentity(email) {
  const value = email.toLowerCase();
  return (
    value.endsWith('@users.noreply.github.com') || value === 'noreply@anthropic.com' || value === 'noreply@github.com'
  );
}

/** `noreply`, `other` (a public mail provider or a machine name) or `company`. */
export function domainClass(email) {
  const value = email.toLowerCase();
  const at = value.lastIndexOf('@');
  const local = value.slice(0, Math.max(at, 0));
  const host = value.slice(at + 1);
  if (isNoreplyIdentity(value) || local === 'noreply' || local === 'no-reply') return 'noreply';
  if (at < 0 || !host.includes('.') || /\.(?:local|lan|localdomain)$/.test(host)) return 'other';
  return PUBLIC_MAIL.has(host) ? 'other' : 'company';
}

function each(expression, text, visit) {
  expression.lastIndex = 0;
  for (let match = expression.exec(text); match !== null; match = expression.exec(text)) visit(match);
}

/**
 * Every hit of the generic rules in `text`: `{ rule, value, name?, start, end }`. `value` is the normalised form that makes
 * two hits the same finding; `name` is a user name or the local part of an address, which a report must
 * not show anywhere else either.
 */
export function findPrivate(text) {
  const hits = [];
  const add = (rule, value, match, name) =>
    hits.push({ rule, value, name, start: match.index, end: match.index + match[0].length });

  if (text.includes('@')) {
    each(EMAIL, text, (match) => {
      if (!isPlaceholderEmail(match[1], match[2])) add('email', match[0].toLowerCase(), match, match[1]);
    });
  }
  if (/users|home/i.test(text)) {
    for (const expression of HOME_PATHS) {
      each(expression, text, (match) => {
        const name = match[1].replace(/\.+$/, '');
        if (/[\p{L}\p{N}]/u.test(name) && !isPlaceholderUser(name)) add('home-path', name.toLowerCase(), match, name);
      });
    }
  }
  if (text.includes(':')) {
    each(DRIVE_PATH, text, (match) => {
      const folder = match[2].replace(/\.+$/, '');
      const lower = folder.toLowerCase();
      // One letter is an escape in a string (`...:\n`), not a folder anybody names a workspace after.
      if (folder.length < 2 || !/\p{L}/u.test(folder)) return;
      if (PLACEHOLDER_FOLDERS.has(lower) || lower.startsWith('fixture')) return;
      add('drive-path-review', `${match[1].toLowerCase()}:/${lower}`, match);
    });
  }
  for (const expression of SECRETS) each(expression, text, (match) => add('secret', match[0], match));
  if (text.includes('-')) {
    each(UUID, text, (match) => {
      if (!isSyntheticUuid(match[0])) add('uuid-review', match[0].toLowerCase(), match);
    });
  }
  return hits;
}

/** `text` with every span (`{ start, end }`, any order, overlaps allowed) replaced by `[redacted]`. */
export function redact(text, spans) {
  const sorted = [...spans].sort((a, b) => a.start - b.start);
  let out = '';
  let done = 0;
  for (const span of sorted) {
    if (span.end <= done) continue;
    if (span.start >= done) out += `${text.slice(done, span.start)}[redacted]`;
    done = span.end;
  }
  return out + text.slice(done);
}

/** 40 or more hex digits: a commit id, a digest or a key written out. A run of one digit is a placeholder, not one of them. */
const LONG_HEX = /(?<![0-9A-Fa-f])[0-9A-Fa-f]{40,}(?![0-9A-Fa-f])/g;

export function findLongHex(text) {
  const hits = [];
  each(LONG_HEX, text, (match) => {
    if (!/^(.)\1*$/.test(match[0])) {
      hits.push({ rule: 'long-hex', value: match[0], start: match.index, end: match.index + match[0].length });
    }
  });
  return hits;
}

/**
 * Letters that Vietnamese has and the other Latin alphabets in use here lack, as code point ranges: a-breve, d-stroke,
 * i and u with tilde, o and u with horn, and the precomposed block with two marks or a mark below. Written as numbers, so
 * this file holds none of them.
 */
const VIETNAMESE_RANGES = [
  [0x0102, 0x0103],
  [0x0110, 0x0111],
  [0x0128, 0x0129],
  [0x0168, 0x0169],
  [0x01a0, 0x01a1],
  [0x01af, 0x01b0],
  [0x1ea0, 0x1ef9],
];
const VIETNAMESE = new RegExp(
  `[${VIETNAMESE_RANGES.map((range) => range.map((code) => String.fromCodePoint(code)).join('-')).join('')}]`,
  'u',
);
/** The combining marks of the decomposed spelling: from the grave accent to the dot below. */
const COMBINING = new RegExp(`[${String.fromCodePoint(0x0300)}-${String.fromCodePoint(0x0323)}]`, 'u');

/**
 * The first Vietnamese letter of `text`, as a list with at most one hit: one finding per line is enough. A decomposed
 * (NFD) spelling is composed first; its position is then that of the composed text, at or before the letter.
 */
export function findVietnamese(text) {
  const composed = COMBINING.test(text) ? text.normalize('NFC') : text;
  const match = VIETNAMESE.exec(composed);
  return match === null ? [] : [{ rule: 'vietnamese', value: match[0], start: match.index, end: match.index + 1 }];
}
