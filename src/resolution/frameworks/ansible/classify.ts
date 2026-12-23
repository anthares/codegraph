/**
 * What an Ansible YAML file is, from its path and its text alone.
 */

import {
  evidenceOf,
  isMergeKey,
  isModuleName,
  isPlayKeyword,
  isPlayOnlyKeyword,
  isServerWord,
  isTaskKeyword,
  withoutBuiltinPrefix,
  type Evidence,
} from './keywords';
import { isMainFile, isYamlPath, placeOf } from './place';
import { scanYaml, type YamlEntry, type YamlNode, type YamlScan } from './yaml-scanner';

export type AnsibleFileKind = 'playbook' | 'tasks' | 'handlers' | 'vars' | 'meta' | 'none';

/** An Ansible file with its tree, so that extraction does not read it again. */
export interface AnsibleFile {
  path: string;
  content: string;
  kind: Exclude<AnsibleFileKind, 'none'>;
  scan: YamlScan;
}

/**
 * The kind of `filePath`, or `none` for YAML that is not Ansible's.
 *
 * - `playbook`: a top-level list with a play (`hosts`) or an `import_playbook`,
 *   or made of `include`s of YAML files.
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
  return readAnsibleFile(filePath, content)?.kind ?? 'none';
}

/** The file with its `classify()` kind and its tree, or null when that is `none`. */
export function readAnsibleFile(filePath: string, content: string): AnsibleFile | null {
  return read(filePath, content, false)?.file ?? null;
}

/**
 * Whether the file alone shows its project to be Ansible's: a play, or what a
 * role's `tasks/main`, `handlers/main` or `meta/main` says when no other tool
 * would. At the project's root, tasks that only look like Ansible's are enough.
 * A list of `include`s is not, as other tools write one too. With `cut`,
 * `content` is only the file's start.
 */
export function provesAnsible(
  filePath: string,
  content: string,
  cut: boolean,
  isRole: 'root' | 'nested' | null,
): boolean {
  if (isRole === null && !MAY_HAVE_PLAY.test(content)) return false;
  const found = read(filePath, content, cut);
  if (!found) return false;
  const { file: { kind }, certain } = found;
  if (kind === 'playbook') return certain;
  if (isRole === null || kind === 'vars') return false;
  return certain || (isRole === 'root' && kind !== 'meta');
}

/** No play is without one of these: its key and a colon, or an escape that could spell the key. */
const MAY_HAVE_PLAY = /(?:hosts|import_playbook)["']?[ \t]*:|\\[xuU]/;

/**
 * In order, the first that applies:
 *
 * 1. Not YAML, or copied to a host: `none`.
 * 2. A mapping: what its folder says, `vars` or `meta`, else `none`.
 * 3. A list with a play: `playbook`, in any folder.
 * 4. A list in a folder for variables or meta: `none`.
 * 5. Outside a folder for tasks, a list of only `include`s: `playbook`.
 * 6. A list mostly of tasks: what its folder says. In a role the shape of a
 *    task is enough; elsewhere one must also look like Ansible's, and more so
 *    where no folder says anything.
 *
 * Only the first document counts. Null stands for `none`.
 */
function read(filePath: string, content: string, cut: boolean): { file: AnsibleFile; certain: boolean } | null {
  const { folder, inRole } = placeOf(filePath);
  if (!isYamlPath(filePath) || folder === 'copied') return null;
  // Most YAML of other tools is a mapping: its first line says so, for no scan.
  const start = findStart(content);
  const takesMapping = folder === 'vars' || folder === 'meta';
  if (!start || !(start.mayBeList || takesMapping)) return null;

  const scan = scanYaml(content);
  const top = scan.documents[0];
  if (!top || scan.unplacedLines.includes(start.line)) return null;
  const as = (kind: AnsibleFile['kind'], certain = false) => ({ file: { path: filePath, content, kind, scan }, certain });

  if (top.kind === 'mapping') {
    const has = (key: string) => top.entries.some((entry) => entry.key.text === key);
    if (folder === 'vars') return has('apiVersion') && has('kind') ? null : as('vars');
    if (folder !== 'meta' || !isMainFile(filePath) || !ROLE_META_KEYS.some(has)) return null;
    return as('meta', has('galaxy_info'));
  }
  if (top.kind !== 'sequence') return null;

  const following = scan.documents[1]?.range.line ?? Infinity;
  const stopped = scan.unplacedLines.some((line) => line > start.line && line < following);
  const items = countItems(top.items, !stopped && !(cut && following === Infinity));
  if (items.hasPlay) return as('playbook', true);
  if (takesMapping) return null;
  if (folder === null && items.includes > 0 && items.includes === items.total) return as('playbook');
  if (items.tasks <= items.others) return null;
  const certain = items.evidence === 'certain';
  const enough = folder === null ? certain : inRole || items.evidence !== 'none';
  return enough ? as(folder ?? 'tasks', certain) : null;
}

const ROLE_META_KEYS = ['galaxy_info', 'dependencies', 'allow_duplicates', 'argument_specs'];

/**
 * The line, from 1, where the first value starts, past comments, directives
 * and markers, and whether that value may be a list: only a `-`, a `[`, or a
 * tag or an anchor before them can start one. Null when there is no value.
 */
function findStart(text: string): { line: number; mayBeList: boolean } | null {
  let line = 0;
  let next = 0;
  for (let start = text.charCodeAt(0) === 0xfeff ? 1 : 0; start < text.length; start = next) {
    line++;
    const newline = text.indexOf('\n', start);
    next = newline < 0 ? text.length : newline + 1;
    let at = start;
    if (/^(?:---|\.\.\.)(?!\S)/.test(text.slice(at, at + 4))) at += 3;
    else if (text[at] === '%') continue;
    while (text[at] === ' ' || text[at] === '\t' || text[at] === '\r') at++;
    if (at >= next || text[at] === '\n' || text[at] === '#') continue;
    return { line, mayBeList: '-[&!'.includes(text[at]!) };
  }
  return null;
}

interface ItemCount {
  /** Whether one is a play; those after it are not counted. */
  hasPlay: boolean;
  total: number;
  tasks: number;
  /** Tasks that only include a YAML file. */
  includes: number;
  /** Items that are no task. An alias, or an item that merges one, may be. */
  others: number;
  evidence: Evidence;
}

/** Counts a list's items by what they are. `complete` is false when the last one may go on past what was read. */
function countItems(items: ReadonlyArray<YamlNode | null>, complete: boolean): ItemCount {
  const count: ItemCount = { hasPlay: false, total: 0, tasks: 0, includes: 0, others: 0, evidence: 'none' };
  for (let i = 0; i < items.length; i++) {
    const item = items[i];
    const entries = item?.kind === 'mapping' ? item.entries : [];
    const finished = complete || i < items.length - 1;
    if (isPlay(entries, finished)) {
      count.hasPlay = true;
      break;
    }
    // The rest of an unfinished item could make it anything.
    if (!finished) break;
    count.total++;
    if (item?.kind === 'alias') continue;
    const actions = actionsOf(entries);
    if (actions !== 1) {
      if (actions !== 0 || !entries.some((entry) => isMergeKey(entry.key.text))) count.others++;
      continue;
    }
    count.tasks++;
    if (entries.some(includesYaml)) count.includes++;
    if (count.evidence !== 'certain') {
      const evidence = evidenceOf(entries.map((entry) => entry.key.text));
      if (evidence !== 'none') count.evidence = evidence;
    }
  }
  return count;
}

/**
 * Ansible refuses a play with a key it does not know; other tools' lists of
 * hosts mostly have one. A key only a play has settles the rest. Without one,
 * hosts that are a list, or are beside a port, a user or the like, are another
 * tool's.
 */
function isPlay(entries: readonly YamlEntry[], finished: boolean): boolean {
  let hosts: YamlEntry | null = null;
  let imported: YamlEntry | null = null;
  let playOnly = false;
  let known = true;
  let servers = false;
  for (const entry of entries) {
    const key = entry.key.text;
    if (withoutBuiltinPrefix(key) === 'import_playbook') imported = entry;
    // No key of Ansible's is written so.
    else if (!isModuleName(key) && !isMergeKey(key)) return false;
    if (key === 'hosts') hosts = entry;
    playOnly ||= isPlayOnlyKeyword(key);
    known &&= isPlayKeyword(key);
    servers ||= isServerWord(key);
  }
  if (imported) return isSingle(imported.value);
  return hosts !== null && known && (playOnly || (finished && isSingle(hosts.value) && !servers));
}

/** Whether a value is one text, or an alias that may stand for one. */
function isSingle(value: YamlNode | null): boolean {
  return value?.kind === 'scalar' || value?.kind === 'alias';
}

/**
 * How many things an item does, a task doing one: a module, an `action` or a
 * block. Null when a key can't be a task's. No module takes a list.
 */
function actionsOf(entries: readonly YamlEntry[]): number | null {
  let actions = 0;
  for (const { key: { text: key }, value } of entries) {
    if (!isTaskKeyword(key)) {
      if (value?.kind === 'sequence' || !isModuleName(key)) return null;
      actions++;
    } else if (key === 'block' || key === 'action' || key === 'local_action') {
      actions++;
    }
  }
  return actions;
}

/** Whether this is an `include` of a path to a YAML file, alone or before `key=value` arguments. */
function includesYaml({ key, value }: YamlEntry): boolean {
  if (withoutBuiltinPrefix(key.text) !== 'include' || value?.kind !== 'scalar') return false;
  // The names and spaces inside a template are no part of the path.
  return /^[^\s*]*\.ya?ml(?:\s|$)/.test(value.text.replace(/\{\{[^{}]*\}\}/g, ''));
}
