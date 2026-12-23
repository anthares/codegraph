/**
 * Whether a project uses Ansible. Asked of every project at every index, so
 * paths are looked at before the disk is, and what is read or probed there is
 * capped: each such path is also checked again on every later sync.
 */

import type { ResolutionContext } from '../../types';
import { classify, isYamlPath } from './classify';

const MAX_FILES_READ = 150;
const MAX_FOLDERS_PROBED = 100;
/** Enough for a file's first play, after any licence header. */
const MAX_TEXT_READ = 64 * 1024;

export function isAnsibleProject(context: ResolutionContext): boolean {
  const files = new Shortlist(MAX_FILES_READ);
  const folders = new Shortlist(MAX_FOLDERS_PROBED);
  const seenFolders = new Set<string>();
  for (const file of context.getAllFiles()) {
    if (!isYamlPath(file)) continue;
    if (isRoleFile(file)) return true;
    const rank = rankOf(file);
    files.add(file, rank);
    const folder = file.slice(0, Math.max(file.lastIndexOf('/'), 0));
    if (!seenFolders.has(folder)) {
      seenFolders.add(folder);
      folders.add(folder, rank);
    }
  }
  if (seenFolders.size === 0) return false;

  if (context.fileExists('ansible.cfg')) return true;
  for (const folder of folders.best()) {
    if (folder && context.fileExists(`${folder}/ansible.cfg`)) return true;
  }
  return files.best().some((file) => {
    const text = context.readFile(file)?.slice(0, MAX_TEXT_READ);
    return text !== undefined && saysAnsible(file, text);
  });
}

const ROLE_FOLDERS: ReadonlySet<string> = new Set(['tasks', 'handlers', 'defaults', 'vars', 'meta']);

/** `roles/<name>/tasks/main.yml` and its like, a name's folders included: a path no other tool writes. */
function isRoleFile(file: string): boolean {
  if (!/\/main\.ya?ml$/.test(file)) return false;
  const parts = file.split('/');
  const roles = parts.indexOf('roles');
  return roles >= 0 && roles <= parts.length - 4 && ROLE_FOLDERS.has(parts[parts.length - 2]!);
}

const ROOT_ROLE_FILE = /^(?:tasks|handlers|meta)\/main\.ya?ml$/;
const COLLECTION_FILE = /(?:^|\/)galaxy\.ya?ml$/;

/** What a file's text says, where its path alone could be another tool's. */
function saysAnsible(file: string, text: string): boolean {
  // The Galaxy workflow server also has a `galaxy.yml`, without these.
  if (COLLECTION_FILE.test(file)) return /^namespace[ \t]*:/m.test(text) && /^name[ \t]*:/m.test(text);
  const kind = classify(file, text);
  return kind === 'playbook' || (kind !== 'none' && ROOT_ROLE_FILE.test(file));
}

const LIKELY_PATH = /ansible|playbook|provision|(?:^|\/)(?:site|main|deploy|setup|local)\.ya?ml$/i;
const DEPTHS = 12;

/** Lower is read first: telling names, then likely ones, then the rest; shallow before deep, dot folders last. */
function rankOf(file: string): number {
  if (COLLECTION_FILE.test(file) || ROOT_ROLE_FILE.test(file)) return 0;
  let depth = 0;
  for (let at = file.indexOf('/'); at >= 0; at = file.indexOf('/', at + 1)) depth++;
  const group = LIKELY_PATH.test(file) ? 0 : file.startsWith('.') || file.includes('/.') ? 2 : 1;
  return 1 + group * DEPTHS + Math.min(depth, DEPTHS - 1);
}

/** The `limit` best-ranked of any number of paths, without sorting them all. */
class Shortlist {
  private readonly byRank: string[][] = [];

  constructor(private readonly limit: number) {}

  add(path: string, rank: number): void {
    const same = (this.byRank[rank] ??= []);
    if (same.length < this.limit) same.push(path);
  }

  best(): string[] {
    return this.byRank.flat().slice(0, this.limit);
  }
}
