/**
 * Whether a project uses Ansible. Asked of every project at every index, so
 * paths are looked at before the disk is, and what is read or probed there is
 * capped: each such path is also checked again on every later sync.
 *
 * Extraction and resolution each ask, with the files listed in their own
 * order, and must be told the same: the answer depends on which paths there
 * are, never on their order.
 */

import type { ResolutionContext } from '../../types';
import { provesAnsible } from './classify';
import { isMainFile, isYamlPath, placeOf } from './place';

const MAX_FILES_READ = 150;
/** Of these, kept for files at the root, and as many for telling paths: neither hides the other. */
const RESERVED_READS = 50;
const MAX_FOLDERS_PROBED = 100;
/** Enough for a file's first play, after any licence header. */
const MAX_TEXT_READ = 64 * 1024;

export function isAnsibleProject(context: ResolutionContext): boolean {
  const files = new Shortlist(MAX_FILES_READ);
  const rootFiles = new Shortlist(RESERVED_READS);
  const tellingFiles = new Shortlist(RESERVED_READS);
  const folders = new Shortlist(MAX_FOLDERS_PROBED);
  const seenFolders = new Set<string>();
  let hasYaml = false;
  for (const file of context.getAllFiles()) {
    if (!isYamlPath(file)) continue;
    // A role's own folder and `main`: a path no other tool writes.
    if (isMainFile(file)) {
      const { folder, inRole } = placeOf(file);
      if (inRole && folder && folder !== 'copied') return true;
    }
    hasYaml = true;
    const holds = MAY_PROVE_NOTHING.test(file) ? placeOf(file).folder : null;
    if (holds === 'copied') continue;
    if (holds !== 'vars') {
      const rank = rankOf(file);
      files.add(file, rank);
      if (!file.includes('/')) rootFiles.add(file, rank);
      else if (TELLING_PATH.test(file)) tellingFiles.add(file, rank);
    }
    // Its folder and those above it, up to one already seen.
    for (let end = file.lastIndexOf('/'); end > 0; end = file.lastIndexOf('/', end - 1)) {
      const folder = file.slice(0, end + 1);
      if (seenFolders.has(folder)) break;
      seenFolders.add(folder);
      folders.add(folder, rankOf(folder));
    }
  }
  if (!hasYaml) return false;

  // A set: a reserved file is most often among the first of all as well.
  const toRead = [...new Set([...rootFiles.best(), ...tellingFiles.best(), ...files.best()])].slice(0, MAX_FILES_READ);
  return context.fileExists('ansible.cfg')
    || folders.best().some((folder) => context.fileExists(`${folder}ansible.cfg`))
    || toRead.some((file) => saysAnsible(file, context.readFile(file)));
}

/** Copied content is not the project's, and a mapping of variables could be anyone's. */
const MAY_PROVE_NOTHING = /(?:^|\/)(?:files|templates|defaults|(?:group_|host_)?vars)\//;
const ROOT_ROLE_FILE = /^(?:tasks|handlers|meta)\/main\.ya?ml$/;
/** The same in a role kept in a folder of any name. */
const NESTED_ROLE_FILE = /\/(?:tasks|handlers|meta)\/main\.ya?ml$/;
const COLLECTION_FILE = /(?:^|\/)galaxy\.ya?ml$/;

/** What a file's text says, where its path alone could be another tool's. */
function saysAnsible(file: string, content: string | null): boolean {
  if (content === null) return false;
  const cut = content.length > MAX_TEXT_READ;
  // Up to the last whole line: half a key or a value reads as another.
  const text = cut ? content.slice(0, content.lastIndexOf('\n', MAX_TEXT_READ - 1) + 1) : content;
  // The Galaxy workflow server also has a `galaxy.yml`, without these.
  if (COLLECTION_FILE.test(file) && /^namespace[ \t]*:/m.test(text) && /^name[ \t]*:/m.test(text)) return true;
  const isRole = ROOT_ROLE_FILE.test(file) ? 'root' : NESTED_ROLE_FILE.test(file) ? 'nested' : null;
  return provesAnsible(file, text, cut, isRole);
}

const TELLING_PATH = /ansible|playbook|^site\.ya?ml$/i;
/** Names playbooks often have, and other files as often. */
const LIKELY_PATH = /provision|(?:^|\/)(?:site|main|deploy|setup|local)\.ya?ml$/i;
const DEPTHS = 12;

/**
 * Lower is looked at first: files with a name of Ansible's own, then telling
 * paths, roles' files, likely names, the rest, and dot folders; in each, shallow before deep.
 * `path` is a file, or a folder with its last `/`.
 */
function rankOf(path: string): number {
  if (COLLECTION_FILE.test(path) || ROOT_ROLE_FILE.test(path)) return 0;
  let depth = 0;
  for (let at = path.indexOf('/'); at >= 0; at = path.indexOf('/', at + 1)) depth++;
  let group = 3;
  if (TELLING_PATH.test(path)) group = 0;
  else if (NESTED_ROLE_FILE.test(path)) group = 1;
  else if (LIKELY_PATH.test(path)) group = 2;
  else if (path.startsWith('.') || path.includes('/.')) group = 4;
  return 1 + group * DEPTHS + Math.min(depth, DEPTHS - 1);
}

/**
 * The `limit` first of any number of paths, by rank and then by name. It holds
 * at most twice the limit per rank, and sorts only those.
 */
class Shortlist {
  private readonly byRank: string[][] = [];

  constructor(private readonly limit: number) {}

  add(path: string, rank: number): void {
    const same = (this.byRank[rank] ??= []);
    same.push(path);
    if (same.length >= this.limit * 2) this.trim(same);
  }

  best(): string[] {
    for (const same of this.byRank) if (same) this.trim(same);
    return this.byRank.flat().slice(0, this.limit);
  }

  private trim(paths: string[]): void {
    paths.sort();
    if (paths.length > this.limit) paths.length = this.limit;
  }
}
