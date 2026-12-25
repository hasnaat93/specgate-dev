// Shared pattern list for the scrubber (record/scrub.mjs) and the scan test (test/scrub.test.mjs). AC-16.
// This file is EXCLUDED from the repo scan: every literal that the scan would flag lives here and nowhere else.
// Nothing in this file is real: planted samples use an invented user ("Jane Roe") and invented ids.

export const PUBLIC_EMAIL = 'hasnaat93@gmail.com';

/** Reserved or documentation domains and fixed addresses that are never personal. */
const ALLOWED_EMAIL_DOMAINS = ['example.com', 'example.org', 'example.net', 'example.invalid', 'users.noreply.github.com'];
const ALLOWED_EMAILS = [PUBLIC_EMAIL, 'noreply@anthropic.com', 'git@github.com'];

/** The TLD must be alphabetic so that `next@16.5.3` or `pkg@1.2.3` is not an email. */
export const EMAIL_RE = /[A-Za-z0-9._%+-]+@[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)*\.[A-Za-z]{2,}/g;

/** @param {string} email @returns {boolean} true when the address may stay in a stored file. */
export function isAllowedEmail(email) {
  const lower = email.toLowerCase();
  if (ALLOWED_EMAILS.includes(lower)) return true;
  const domain = lower.slice(lower.lastIndexOf('@') + 1);
  return ALLOWED_EMAIL_DOMAINS.includes(domain);
}

const UUID = '[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}';

/**
 * Context-free replacements, applied by the scrubber after the context-specific ones (workspace, temp, JDK, home, user name).
 * `replace` gets the regex match arguments and returns the replacement, or null to keep the match unchanged.
 * Order matters: the Spring line goes first because it holds a user name and a path.
 * @type {{ id: string, re: RegExp, replace: (...args: any[]) => string | null }[]}
 */
export const GENERIC_REPLACEMENTS = [
  {
    id: 'spring-started-by',
    re: /\(started by [^)\r\n]* in [^)\r\n]*\)/g,
    replace: (m) => (m === '(started by <user> in <dir>)' ? null : '(started by <user> in <dir>)'),
  },
  {
    // JSON-ish `"transcript_path": "<value>"` and friends. The virtual root is already clean and stays.
    id: 'hook-field-value',
    re: /(["']?(?:transcript_path|session_id|sessionId|scratchpad_dir)["']?\s*[:=]\s*["']?)([^"'\s,}\]]+)/g,
    replace: (_m, head, value) => (value.startsWith('<') || value === 'null' ? null : head + '<redacted>'),
  },
  {
    // `cwd` is also an ordinary word, so only a path-like value counts.
    id: 'hook-cwd-value',
    re: /(["']?\bcwd["']?\s*[:=]\s*["']?)((?:[A-Za-z]:[\\/]|\/[A-Za-z])[^"'\s,}\]]*)/g,
    replace: (_m, head, value) => (value.startsWith('/work/toollib') ? null : head + '<redacted>'),
  },
  { id: 'uuid', re: new RegExp(`\\b${UUID}\\b`, 'gi'), replace: () => '<uuid>' },
  {
    // The per-install folder Claude Code makes under the temp dir, and the id of a background agent and of its output file.
    id: 'claude-instance-dir',
    re: /(\bclaude[\\/]+)[0-9a-f]{16}\b/gi,
    replace: (_m, head) => head + '<instance>',
  },
  {
    id: 'agent-id',
    re: /(\bagentId\s*[:=]\s*|[\\/]tasks[\\/]+)a[0-9a-f]{16}\b/g,
    replace: (_m, head) => head + '<agent>',
  },
  { id: 'anthropic-key', re: /sk-ant-[A-Za-z0-9_-]{8,}/g, replace: () => '<token>' },
  { id: 'github-token', re: /gh[pousr]_[A-Za-z0-9]{16,}/g, replace: () => '<token>' },
  { id: 'bearer-token', re: /\b(Bearer\s+)[A-Za-z0-9._~+/=-]{20,}/gi, replace: (_m, head) => head + '<token>' },
  { id: 'email', re: EMAIL_RE, replace: (m) => (isAllowedEmail(m) ? null : '<email>') },
  { id: 'jdk-dir', re: /[^\s"'<>|]*\.jdks[\\/]+[^\\/\s"'<>|]+/g, replace: () => '<jdk>' },
  { id: 'java-home-value', re: /(JAVA_HOME\s*[=:]\s*["']?)(?:[A-Za-z]:[\\/]|\/)[^\s"'<>|;]+/g, replace: (_m, head) => head + '<jdk>' },
  { id: 'windows-temp', re: /[A-Za-z]:[\\/]+(?:[^\s"'<>|]*?[\\/]+)?AppData[\\/]+Local[\\/]+Temp\b/gi, replace: () => '<tmp>' },
  { id: 'windows-system-temp', re: /[A-Za-z]:[\\/]+Windows[\\/]+Temp\b/gi, replace: () => '<tmp>' },
  { id: 'macos-temp', re: /\/(?:private\/)?var\/folders\/[^\s"'<>|]*/g, replace: () => '<tmp>' },
  { id: 'appdata', re: /[\\/]+AppData[\\/]+(?:Local|Roaming|LocalLow)\b/gi, replace: () => '<appdata>' },
  { id: 'users-path', re: /(?:[A-Za-z]:|\/[a-z](?=\/))?[\\/]+(?:Users|home)[\\/]+[^\\/\s"'<>|:*?]+/g, replace: () => '<home>' },
];

/** Keys whose string value is always replaced when scrubbing a structured value (the virtual root is kept). */
export const SENSITIVE_KEYS = ['transcript_path', 'session_id', 'sessionId', 'scratchpad_dir', 'cwd'];

/**
 * What the repo scan flags (AC-16). Each entry has a global regex and a reason.
 * `$` forms are kept explicit so that a placeholder such as `<home>` or `<uuid>` never matches.
 * @type {{ id: string, re: RegExp, why: string }[]}
 */
export const SCAN_PATTERNS = [
  { id: 'windows-users', re: /[A-Za-z]:[\\/]+Users[\\/]/gi, why: 'home directory on Windows' },
  { id: 'posix-users', re: /\/Users\//g, why: 'home directory on macOS' },
  { id: 'posix-home', re: /\/home\//g, why: 'home directory on Linux' },
  { id: 'appdata', re: /AppData/g, why: 'Windows profile data folder' },
  {
    id: 'temp-prefix',
    re: /AppData[\\/]+Local[\\/]+Temp|[A-Za-z]:[\\/]+Windows[\\/]+Temp|\/var\/folders\/|\/private\/var\/|\/tmp\/(?:specgate|claude)|specgate ws [A-Za-z0-9]{4,}/gi,
    why: 'temp directory prefix or recorder workspace name',
  },
  { id: 'uuid', re: new RegExp(`\\b${UUID}\\b`, 'gi'), why: 'UUID shaped id (session, transcript)' },
  {
    id: 'transcript-path',
    re: /transcript_path["']?\s*[:=]\s*["'](?:[A-Za-z]:[\\/]|\/[A-Za-z.]|~)[^"']*["']/g,
    why: 'hook field with a quoted path value',
  },
  { id: 'session-id', re: /session_id["']?\s*[:=]\s*["'](?!<|synthetic)[0-9A-Za-z-]{8,}["']/g, why: 'quoted session id value' },
  {
    id: 'cwd-value',
    re: /\bcwd["']?\s*[:=]\s*["'](?!\/work\/toollib)(?:[A-Za-z]:[\\/]|\/[A-Za-z])[^"']*["']/g,
    why: 'quoted working directory value',
  },
  { id: 'jdk-dir', re: /\.jdks/g, why: 'IDE managed JDK folder' },
  { id: 'claude-instance-dir', re: /\bclaude[\\/]+[0-9a-f]{16}\b/gi, why: 'per-install folder of Claude Code under the temp directory' },
  { id: 'agent-id', re: /(?:\bagentId\s*[:=]\s*|[\\/]tasks[\\/]+)a[0-9a-f]{16}\b/g, why: 'id of a background agent or of its output file' },
  {
    id: 'java-home-value',
    re: /JAVA_HOME\s*[=:]\s*["']?(?:[A-Za-z]:[\\/]+[^\s"']{3,}|\/[A-Za-z][^\s"'/]*\/[^\s"']+)/g,
    why: 'JAVA_HOME with an absolute path',
  },
  { id: 'anthropic-key', re: /sk-ant-[A-Za-z0-9_-]{8,}/g, why: 'API key' },
  { id: 'github-token', re: /gh[pousr]_[A-Za-z0-9]{16,}/g, why: 'GitHub token' },
  { id: 'bearer-token', re: /\bBearer\s+[A-Za-z0-9._~+/=-]{20,}/gi, why: 'bearer token' },
  { id: 'spring-started-by', re: /\(started by (?!<user> in <dir>\))[^)\r\n]*\)/g, why: 'Spring startup line with user and path' },
  {
    id: 'surefire-leaky-property',
    re: /<property\s+name="(?:user\.(?:name|dir|home)|java\.home|java\.io\.tmpdir|basedir|sun\.java\.command|java\.class\.path|env\.[A-Za-z_]+)"/g,
    why: 'surefire <properties> entry that holds a local path or user',
  },
];

/** Extra patterns applied to recordings/ only (junit.mjs stores totals, never the properties block). */
export const RECORDING_ONLY_PATTERNS = [
  { id: 'surefire-properties', re: /<properties>|<property\s/g, why: 'surefire properties block in a recording' },
];

/** Files the repo scan skips: this file holds the planted literals. */
export const SCAN_EXCLUDE = ['test/scrub.patterns.mjs'];

/** Invented identity for planted samples. Never a real person. */
export const FAKE = {
  userName: 'Jane Roe',
  homeWin: 'C:\\Users\\Jane Roe',
  home83: 'C:\\Users\\JANERO~1',
  workspaceWin: 'C:\\Users\\Jane Roe\\AppData\\Local\\Temp\\specgate ws Ab12Cd',
  workspaceMsys: '/c/Users/Jane Roe/AppData/Local/Temp/specgate ws Ab12Cd',
  workspaceMixedCase: 'c:\\users\\JANE ROE\\appdata\\local\\temp\\SPECGATE WS ab12cd',
  workspace83: 'C:\\Users\\JANERO~1\\AppData\\Local\\Temp\\SPECGA~1',
  tempWin: 'C:\\Users\\Jane Roe\\AppData\\Local\\Temp',
  jdkWin: 'C:\\Users\\Jane Roe\\.jdks\\jdk-21.0.0',
  sessionId: 'abc123-session-x',
  otherDir: 'D:\\elsewhere',
  uuidA: '0b9d2f4e-1c3a-4e5f-8a6b-7c8d9e0f1a2b',
  uuidB: 'f1e2d3c4-b5a6-4978-8a9b-0c1d2e3f4a5b',
  privateEmail: 'jane.roe@corp-example.test',
  anthropicKey: 'sk-ant-api03-AbCdEfGhIjKlMnOp',
  githubToken: 'ghp_AbCdEfGhIjKlMnOpQrStUvWx0123',
  bearer: 'Bearer abcdefghijklmnopqrstuvwxyz012345',
};

/**
 * Planted strings for the positive scrub test. `leak` must not survive scrubbing, `keep` (optional) must survive,
 * `expectIn` is a placeholder that must appear. The scrubber under test is created with the FAKE context.
 * @type {{ id: string, text: string, leak: string[], expectIn?: string, keep?: string[] }[]}
 */
export const PLANTED = [
  { id: 'home-backslash', text: `open ${FAKE.homeWin}\\notes.txt now`, leak: [FAKE.homeWin, FAKE.userName], expectIn: '<home>' },
  { id: 'home-forward', text: 'open C:/Users/Jane Roe/notes.txt now', leak: ['C:/Users/Jane Roe', FAKE.userName], expectIn: '<home>' },
  { id: 'home-json-escaped', text: 'path C:\\\\Users\\\\Jane Roe\\\\notes.txt', leak: [FAKE.userName], expectIn: '<home>' },
  { id: 'home-msys', text: 'cd /c/Users/Jane Roe/work', leak: [FAKE.userName], expectIn: '<home>' },
  { id: 'home-lowercase-drive', text: 'c:\\users\\jane roe\\x.txt', leak: ['jane roe'], expectIn: '<home>' },
  { id: 'home-83', text: `dir ${FAKE.home83}\\x`, leak: ['JANERO~1'], expectIn: '<home>' },
  { id: 'user-name-in-other-path', text: 'saved to D:\\Profiles\\Jane Roe\\docs\\a.md', leak: [FAKE.userName], expectIn: '<user>' },
  { id: 'temp-dir', text: `scratch ${FAKE.tempWin}\\run1\\out.txt`, leak: ['AppData', FAKE.userName], expectIn: '<tmp>' },
  { id: 'temp-dir-generic', text: 'scratch D:\\Elsewhere\\AppData\\Local\\Temp\\foo', leak: ['AppData'], expectIn: '<tmp>' },
  { id: 'jdk', text: `java at ${FAKE.jdkWin}\\bin\\java.exe`, leak: ['.jdks', FAKE.userName], expectIn: '<jdk>' },
  { id: 'java-home-assign', text: 'JAVA_HOME=D:\\tools\\jdk-21 mvn test', leak: ['D:\\tools\\jdk-21'], expectIn: 'JAVA_HOME=<jdk>' },
  { id: 'uuid-session', text: `session ${FAKE.uuidA} and ${FAKE.uuidB}`, leak: [FAKE.uuidA, FAKE.uuidB], expectIn: '<uuid>' },
  {
    id: 'hook-fields',
    text: `{"session_id":"abc123-session-x","transcript_path":"/data/t.jsonl","cwd":"/data/ws","tool_name":"Write"}`,
    leak: ['abc123-session-x', '/data/t.jsonl', '/data/ws'],
    expectIn: '"tool_name":"Write"',
  },
  { id: 'private-email', text: `mail ${FAKE.privateEmail} please`, leak: [FAKE.privateEmail], expectIn: '<email>' },
  {
    id: 'public-email-kept',
    text: `contact ${PUBLIC_EMAIL} or ${PUBLIC_EMAIL.toUpperCase()}`,
    leak: [],
    keep: [PUBLIC_EMAIL, PUBLIC_EMAIL.toUpperCase()],
  },
  { id: 'reserved-email-kept', text: 'author recorder@example.invalid', leak: [], keep: ['recorder@example.invalid'] },
  { id: 'version-not-email', text: 'depends on next@16.5.3 and pkg@1.2.3', leak: [], keep: ['next@16.5.3', 'pkg@1.2.3'] },
  { id: 'anthropic-key', text: `key=${FAKE.anthropicKey}`, leak: [FAKE.anthropicKey], expectIn: '<token>' },
  { id: 'github-token', text: `token ${FAKE.githubToken}`, leak: [FAKE.githubToken], expectIn: '<token>' },
  { id: 'bearer', text: `Authorization: ${FAKE.bearer}`, leak: [FAKE.bearer.slice(7)], expectIn: 'Bearer <token>' },
  {
    id: 'spring-started-by',
    text: `Starting DemoTests using Java 21.0.13 with PID 4242 (started by ${FAKE.userName} in ${FAKE.workspaceWin})`,
    leak: [FAKE.userName, 'AppData'],
    expectIn: '(started by <user> in <dir>)',
  },
  { id: 'owner-name-kept', text: 'Portfolio project by Hasnat Ahmed, hasnaat93@gmail.com', leak: [], keep: ['Hasnat Ahmed', 'hasnaat93@gmail.com'] },
  { id: 'plain-sentence-kept', text: 'Overdue means three open days after the due date.', leak: [], keep: ['Overdue means three open days after the due date.'] },
];
