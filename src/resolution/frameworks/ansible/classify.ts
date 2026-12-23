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
import { readTopLevel, type Entry } from './top-level';

export type AnsibleFileKind = 'playbook' | 'tasks' | 'handlers' | 'vars' | 'meta' | 'none';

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
  return read(filePath, content, false).kind;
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
  const { kind, certain } = read(filePath, content, cut);
  if (kind === 'playbook') return certain;
  if (isRole === null || kind === 'none' || kind === 'vars') return false;
  return certain || (isRole === 'root' && kind !== 'meta');
}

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
 */
function read(filePath: string, content: string, cut: boolean): { kind: AnsibleFileKind; certain: boolean } {
  const as = (kind: AnsibleFileKind, certain = false) => ({ kind, certain });
  const { folder, inRole } = placeOf(filePath);
  if (!isYamlPath(filePath) || folder === 'copied') return as('none');

  const items = new ItemCount();
  const top = readTopLevel(content, cut, items);
  if (top.shape === 'mapping') {
    if (folder === 'vars' && !isKubernetesManifest(top.keys)) return as('vars');
    const isMeta = folder === 'meta' && isMainFile(filePath) && top.keys.some((key) => ROLE_META_KEYS.has(key));
    return as(isMeta ? 'meta' : 'none', top.keys.includes('galaxy_info'));
  }

  if (items.hasPlay) return as('playbook', true);
  if (folder === 'vars' || folder === 'meta') return as('none');
  if (folder === null && items.includes > 0 && items.includes === items.total) return as('playbook');
  if (items.tasks <= items.others) return as('none');
  const enough = folder === null ? items.evidence === 'certain' : inRole || items.evidence !== 'none';
  return as(enough ? folder ?? 'tasks' : 'none', items.evidence === 'certain');
}

/** Counts a list's items by what they are, up to the first play. */
class ItemCount {
  hasPlay = false;
  total = 0;
  tasks = 0;
  /** Tasks that only include a YAML file. */
  includes = 0;
  /** Items that can be read and are no task. */
  others = 0;
  evidence: Evidence = 'none';

  item(entries: readonly Entry[] | null, finished: boolean): boolean {
    if (entries && isPlay(entries, finished)) return (this.hasPlay = true);
    // The rest of an unfinished item could make it anything.
    if (!finished) return false;
    this.total++;
    if (!entries) return false;
    const actions = actionsOf(entries);
    if (actions !== 1) {
      // What it merges may hold its module.
      if (actions !== 0 || !entries.some((entry) => isMergeKey(entry.key))) this.others++;
      return false;
    }
    this.tasks++;
    if (entries.some((entry) => entry.includesYaml)) this.includes++;
    if (this.evidence !== 'certain') {
      const evidence = evidenceOf(entries.map((entry) => entry.key));
      if (evidence !== 'none') this.evidence = evidence;
    }
    return false;
  }
}

/**
 * Ansible refuses a play with a key it does not know; other tools' lists of
 * hosts mostly have one. A key only a play has settles the rest. Without one,
 * hosts that are a list, or are beside a port, a user or the like, are another
 * tool's. So is any item with a key that could not be read.
 */
function isPlay(entries: readonly Entry[], finished: boolean): boolean {
  let hosts: Entry | null = null;
  let imported: Entry | null = null;
  let playOnly = false;
  let known = true;
  let servers = false;
  for (const entry of entries) {
    if (entry.key === '') return false;
    if (withoutBuiltinPrefix(entry.key) === 'import_playbook') imported = entry;
    if (entry.key === 'hosts') hosts = entry;
    playOnly ||= isPlayOnlyKeyword(entry.key);
    known &&= isPlayKeyword(entry.key);
    servers ||= isServerWord(entry.key);
  }
  if (imported) return imported.value === 'scalar';
  return hosts !== null && known && (playOnly || (finished && hosts.value === 'scalar' && !servers));
}

/**
 * How many things an item does, a task doing one: a module, an `action` or a
 * block. Null when a key can't be a task's. No module takes a list.
 */
function actionsOf(entries: readonly Entry[]): number | null {
  let actions = 0;
  for (const { key, value } of entries) {
    if (!isTaskKeyword(key)) {
      if (value === 'list' || !isModuleName(key)) return null;
      actions++;
    } else if (key === 'block' || key === 'action' || key === 'local_action') {
      actions++;
    }
  }
  return actions;
}

const ROLE_META_KEYS: ReadonlySet<string> = new Set(['galaxy_info', 'dependencies', 'allow_duplicates', 'argument_specs']);

function isKubernetesManifest(keys: readonly string[]): boolean {
  return keys.includes('apiVersion') && keys.includes('kind');
}
