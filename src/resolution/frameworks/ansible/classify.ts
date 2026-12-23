/**
 * What an Ansible YAML file is, from its path and its text alone.
 */

import {
  evidenceOf,
  isModuleName,
  isPlayKeyword,
  isPlayOnlyKeyword,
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
 * Whether the file alone shows its project to be Ansible's: a play, or with
 * `isRole` a role's tasks, handlers or meta. A list of `include`s does not, as
 * other tools write one too. With `cut`, `content` is only the file's start.
 */
export function provesAnsible(filePath: string, content: string, cut: boolean, isRole: boolean): boolean {
  const { kind, hasPlay } = read(filePath, content, cut);
  return hasPlay || (isRole && (kind === 'tasks' || kind === 'handlers' || kind === 'meta'));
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
function read(filePath: string, content: string, cut: boolean): { kind: AnsibleFileKind; hasPlay: boolean } {
  const as = (kind: AnsibleFileKind, hasPlay = false) => ({ kind, hasPlay });
  const { folder, inRole } = placeOf(filePath);
  if (!isYamlPath(filePath) || folder === 'copied') return as('none');

  const items = new ItemCount();
  const top = readTopLevel(content, cut, items);
  if (top.shape === 'mapping') {
    if (folder === 'vars' && !isKubernetesManifest(top.keys)) return as('vars');
    const isMeta = folder === 'meta' && isMainFile(filePath) && top.keys.some((key) => ROLE_META_KEYS.has(key));
    return as(isMeta ? 'meta' : 'none');
  }

  if (items.hasPlay) return as('playbook', true);
  if (folder === 'vars' || folder === 'meta') return as('none');
  if (folder === null && items.includes > 0 && items.includes === items.total) return as('playbook');
  if (items.tasks <= items.others) return as('none');
  const enough = folder === null ? items.evidence === 'certain' : inRole || items.evidence !== 'none';
  return as(enough ? folder ?? 'tasks' : 'none');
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
    if (!isTask(entries)) {
      this.others++;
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
 * hosts mostly have one. Those that do not are told apart by their hosts being
 * a list, which a play has too, but then along with tasks, roles or the like.
 */
function isPlay(entries: readonly Entry[], finished: boolean): boolean {
  let hosts: Entry | null = null;
  let playOnly = false;
  let known = true;
  for (const entry of entries) {
    if (withoutBuiltinPrefix(entry.key) === 'import_playbook') return entry.value === 'scalar';
    if (entry.key === 'hosts') hosts = entry;
    playOnly ||= isPlayOnlyKeyword(entry.key);
    known &&= isPlayKeyword(entry.key);
  }
  return hosts !== null && known && (playOnly || (finished && hosts.value === 'scalar'));
}

/** A task does one thing: a module, an `action` or a block. No module takes a list. */
function isTask(entries: readonly Entry[]): boolean {
  let actions = 0;
  for (const { key, value } of entries) {
    if (!isTaskKeyword(key)) {
      if (value === 'list' || !isModuleName(key)) return false;
      actions++;
    } else if (key === 'block' || key === 'action' || key === 'local_action') {
      actions++;
    }
  }
  return actions === 1;
}

const ROLE_META_KEYS: ReadonlySet<string> = new Set(['galaxy_info', 'dependencies', 'allow_duplicates', 'argument_specs']);

function isKubernetesManifest(keys: readonly string[]): boolean {
  return keys.includes('apiVersion') && keys.includes('kind');
}
