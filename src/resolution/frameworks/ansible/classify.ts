/**
 * What an Ansible YAML file is, from its path and its text alone.
 */

import { isPlayKeyword, isTaskKeyword, withoutBuiltinPrefix } from './keywords';

export type AnsibleFileKind = 'playbook' | 'tasks' | 'handlers' | 'vars' | 'meta' | 'none';

/**
 * The kind of `filePath`, or `none` for YAML that is not Ansible's.
 *
 * - `playbook`: a top-level list with a play (`hosts`) or an `import_playbook`.
 * - `tasks` / `handlers`: a list of tasks, in a role or outside any.
 * - `vars`: a mapping under `defaults/`, `vars/`, `group_vars/` or `host_vars/`.
 * - `meta`: a role's `meta/main`.
 *
 * It sees no project, so a plain mapping under a `vars/` folder is `vars`
 * wherever it is: detection keeps a project that is not Ansible's from
 * getting here. Both separators, both line endings, `.yml` and `.yaml` are
 * read alike. It never throws, whatever the text.
 */
export function classify(filePath: string, content: string): AnsibleFileKind {
  if (!isYamlPath(filePath)) return 'none';
  const place = placeOf(filePath);
  if (place.folder === 'carried') return 'none';

  const top = readTopLevel(content);
  if (top.shape === 'mapping') {
    if (place.folder === 'vars') return isKubernetesManifest(top.keys) ? 'none' : 'vars';
    if (place.folder === 'meta') return top.keys.some((key) => ROLE_META_KEYS.has(key)) ? 'meta' : 'none';
    return 'none';
  }
  if (top.shape !== 'list') return 'none';
  if (top.hasPlay) return 'playbook';
  if (place.folder === 'vars' || place.folder === 'meta' || top.tasks <= top.others) return 'none';

  const folder = place.folder ?? 'tasks';
  // A role's own folder needs no more than the shape of a task.
  if (place.inRole && place.folder) return folder;
  if (top.evidence === 'certain') return folder;
  return top.evidence === 'likely' && place.folder ? folder : 'none';
}

export function isYamlPath(filePath: string): boolean {
  return filePath.endsWith('.yml') || filePath.endsWith('.yaml');
}

// ---------------------------------------------------------------------------
// The path
// ---------------------------------------------------------------------------

interface Place {
  /** What the folders say the file holds; `carried` for what a role copies to a host. */
  folder: 'tasks' | 'handlers' | 'vars' | 'meta' | 'carried' | null;
  inRole: boolean;
}

function placeOf(filePath: string): Place {
  const parts = filePath.split(/[\\/]/);
  const file = parts.pop()!;
  const roles = parts.indexOf('roles');
  let folder: Place['folder'] = null;
  let inRole = false;
  for (let i = 0; i < parts.length; i++) {
    const part = parts[i]!;
    // `roles/<name>/<folder>`: the role's own name says nothing, even `files`.
    if (roles >= 0 && i === roles + 1) continue;
    const underRole = roles >= 0 && i > roles;
    if (part === 'group_vars' || part === 'host_vars') return { folder: 'vars', inRole: underRole };
    if (underRole && (part === 'files' || part === 'templates')) return { folder: 'carried', inRole: true };
    if (part === 'tasks' || part === 'handlers') folder = part;
    else if (part === 'defaults' || part === 'vars') folder = 'vars';
    else if (part === 'meta' && i === parts.length - 1 && /^main\.ya?ml$/.test(file)) folder = 'meta';
    else continue;
    inRole = underRole;
  }
  return { folder, inRole };
}

// ---------------------------------------------------------------------------
// The text
// ---------------------------------------------------------------------------

/** How surely a list of tasks is Ansible's, from the keys of one of them. */
type Evidence = 'none' | 'likely' | 'certain';

interface TopLevel {
  shape: 'mapping' | 'list' | 'other';
  /** A mapping's first keys. */
  keys: string[];
  /** Whether a list has a play or an `import_playbook`; reading stops there. */
  hasPlay: boolean;
  /** A list's items that are shaped like a task, and those that are not. */
  tasks: number;
  others: number;
  evidence: Evidence;
}

/** Enough to know a mapping by: what tells one from another is at its top. */
const MAX_MAPPING_KEYS = 50;

/**
 * A key and its colon, at `lastIndex`. The lengths are bounded so a long line
 * without a colon costs nothing; no key that matters is near them.
 */
const KEY = /(?:"([^"\n]{0,200})"|'([^'\n]{0,200})'|([\w<][\w.<-]{0,200}))[ \t]{0,20}:(?=[ \t\r\n]|$)/y;

/** An anchor or a tag before an item's first key, or alone on its line. */
const NODE_PROPERTY = /[&!]\S{0,200}(?:[ \t]{1,20}|(?=[\r\n]|$))/y;

/** Column of an item whose first key is on a line to come. */
const PENDING = -1;
/** Column of an item that is not a mapping written over several lines. */
const NO_KEYS = -2;

/**
 * The first document's top-level mapping keys or list items, read line by
 * line. Only what is written at the top level counts: a list that is a value,
 * or a play held as text, is deeper or comes after a key.
 */
function readTopLevel(text: string): TopLevel {
  const top: TopLevel = { shape: 'other', keys: [], hasPlay: false, tasks: 0, others: 0, evidence: 'none' };
  let started = false;
  let rootColumn = 0;
  let item: string[] = [];
  let itemColumn = NO_KEYS;

  /** Counts the item just read; true when nothing more needs reading. */
  const endItem = (): boolean => {
    if (item.length === 0) return false;
    if (isPlay(item)) return (top.hasPlay = true);
    if (isTask(item)) {
      top.tasks++;
      if (top.evidence !== 'certain') top.evidence = strongest(top.evidence, evidenceOf(item));
    } else {
      top.others++;
    }
    item = [];
    return false;
  };

  let next = 0;
  for (let start = text.charCodeAt(0) === 0xfeff ? 1 : 0; start < text.length; start = next) {
    const newline = text.indexOf('\n', start);
    const end = newline < 0 ? text.length : newline;
    next = end + 1;

    let at = start;
    while (text[at] === ' ') at++;
    if (isLineEnd(text, at)) continue;
    const column = at - start;

    if (column === 0 && isDocumentMarker(text, at)) {
      if (started) break;
      continue;
    }

    if (!started) {
      if (column === 0 && text[at] === '%') continue;
      started = true;
      rootColumn = column;
      if (isDash(text, at)) top.shape = 'list';
      else if (keyAt(text, at) !== null) top.shape = 'mapping';
      else return top;
    }

    if (top.shape === 'mapping') {
      if (column !== rootColumn) continue;
      const key = keyAt(text, at);
      if (key !== null) top.keys.push(key);
      if (top.keys.length >= MAX_MAPPING_KEYS) return top;
      continue;
    }

    if (column === rootColumn && isDash(text, at)) {
      if (endItem()) return top;
      at++;
      while (text[at] === ' ' || text[at] === '\t') at++;
      NODE_PROPERTY.lastIndex = at;
      const property = NODE_PROPERTY.exec(text);
      const keyStart = property ? at + property[0].length : at;
      if (isLineEnd(text, keyStart)) {
        itemColumn = PENDING;
        continue;
      }
      const key = keyAt(text, keyStart);
      if (key !== null) {
        item.push(key);
        // An anchor on the first key's line does not move the keys under it.
        itemColumn = at - start;
      } else {
        itemColumn = NO_KEYS;
        // An alias, a `{ … }` or a template may be a task; a word or a list is not.
        if (!'*{&!'.includes(text[keyStart]!)) top.others++;
      }
    } else if (itemColumn === PENDING) {
      const key = keyAt(text, at);
      itemColumn = key !== null ? column : NO_KEYS;
      if (key !== null) item.push(key);
      else top.others++;
    } else if (column === itemColumn) {
      const key = keyAt(text, at);
      if (key !== null) item.push(key);
    }
  }
  endItem();
  return top;
}

/** Whether only a comment, or nothing, is left of the line at `at`. */
function isLineEnd(text: string, at: number): boolean {
  const char = text[at];
  return char === undefined || char === '\n' || char === '\r' || char === '#';
}

/** Whether what is at `at` ends a `-` or a marker: a blank or the line's end. */
function isBreak(text: string, at: number): boolean {
  const char = text[at];
  return char === undefined || char === ' ' || char === '\t' || char === '\n' || char === '\r';
}

function isDash(text: string, at: number): boolean {
  return text[at] === '-' && isBreak(text, at + 1);
}

function isDocumentMarker(text: string, at: number): boolean {
  return (text.startsWith('---', at) || text.startsWith('...', at)) && isBreak(text, at + 3);
}

function keyAt(text: string, at: number): string | null {
  KEY.lastIndex = at;
  const match = KEY.exec(text);
  return match ? match[1] ?? match[2] ?? match[3]! : null;
}

// ---------------------------------------------------------------------------
// What the keys say
// ---------------------------------------------------------------------------

const ROLE_META_KEYS: ReadonlySet<string> = new Set(['galaxy_info', 'dependencies', 'allow_duplicates', 'argument_specs']);

function isKubernetesManifest(keys: readonly string[]): boolean {
  return keys.includes('apiVersion') && keys.includes('kind');
}

/** `<<` merges keys from elsewhere, so it is neither a keyword nor a module. */
const MERGE_KEY = '<<';

function isPlay(keys: readonly string[]): boolean {
  if (keys.some((key) => withoutBuiltinPrefix(key) === 'import_playbook')) return true;
  // Ansible refuses a play with any other key; another tool's list has some.
  return keys.includes('hosts') && keys.every((key) => isPlayKeyword(key) || key === MERGE_KEY);
}

/** A task runs one module, or is a block. */
function isTask(keys: readonly string[]): boolean {
  const modules = keys.reduce((count, key) => (isTaskKeyword(key) || key === MERGE_KEY ? count : count + 1), 0);
  if (modules > 0) return modules === 1;
  return keys.includes('block') || keys.includes('action') || keys.includes('local_action');
}

/** Keys and modules no other tool's list is likely to have. */
const CERTAIN: ReadonlySet<string> = new Set([
  'become', 'become_user', 'changed_when', 'delegate_to', 'failed_when', 'ignore_errors', 'local_action', 'register',
  'add_host', 'apt', 'apt_key', 'apt_repository', 'blockinfile', 'debconf', 'dnf', 'get_url', 'group_by',
  'import_role', 'import_tasks', 'include_role', 'include_tasks', 'include_vars', 'lineinfile', 'package_facts',
  'service_facts', 'set_fact', 'set_stats', 'wait_for', 'wait_for_connection', 'yum', 'yum_repository',
]);

/** Keys and modules that are common words: enough only in a folder for tasks. */
const LIKELY: ReadonlySet<string> = new Set([
  'action', 'block', 'listen', 'notify', 'when',
  'assemble', 'assert', 'command', 'copy', 'cron', 'debug', 'expect', 'fail', 'fetch', 'file', 'find', 'getent',
  'git', 'group', 'hostname', 'include', 'iptables', 'known_hosts', 'meta', 'mount', 'package', 'pause', 'ping',
  'pip', 'raw', 'reboot', 'replace', 'script', 'service', 'setup', 'shell', 'slurp', 'stat', 'subversion',
  'synchronize', 'sysctl', 'systemd', 'systemd_service', 'sysvinit', 'tempfile', 'template', 'unarchive', 'uri',
  'user',
]);

/** `namespace.collection.module`. */
const COLLECTION_MODULE = /^\w+\.\w+\.\w+(?:\.\w+)*$/;

function evidenceOf(keys: readonly string[]): Evidence {
  let evidence: Evidence = 'none';
  for (const key of keys) {
    if (CERTAIN.has(key) || key.startsWith('with_') || COLLECTION_MODULE.test(key)) return 'certain';
    if (LIKELY.has(key)) evidence = 'likely';
  }
  return evidence;
}

function strongest(a: Evidence, b: Evidence): Evidence {
  return a === 'none' || b === 'certain' ? b : a;
}
