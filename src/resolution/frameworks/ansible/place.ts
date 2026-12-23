/** What a file's path says it holds. */

export type AnsibleFolder = 'tasks' | 'handlers' | 'vars' | 'meta';

export interface Place {
  /** `copied` for what Ansible sends to a host as it is; null when no folder says. */
  folder: AnsibleFolder | 'copied' | null;
  /** Whether that folder is one of a role under a `roles/` folder. */
  inRole: boolean;
  /** The role's name, when `folder` is the role's own. */
  role?: string;
}

const FOLDERS: ReadonlyMap<string, AnsibleFolder> = new Map([
  ['tasks', 'tasks'], ['handlers', 'handlers'], ['defaults', 'vars'], ['vars', 'vars'], ['meta', 'meta'],
]);

export function isYamlPath(filePath: string): boolean {
  return filePath.endsWith('.yml') || filePath.endsWith('.yaml');
}

/** Whether a file is the one Ansible loads from a role's folder by itself. */
export function isMainFile(filePath: string): boolean {
  return /(?:^|[\\/])main\.ya?ml$/.test(filePath);
}

/**
 * The folders are read from the root, and the first of these decides:
 *
 * 1. `group_vars/`, `host_vars/`: variables.
 * 2. `files/`, `templates/`: copied content, whatever is below, except below a
 *    `tasks/` or `handlers/` folder, which then decides.
 * 3. in `roles/<name>/`, the role's first folder; `<name>` itself says nothing.
 *
 * With none of them, it is the first `tasks/`, `handlers/`, ... folder.
 */
export function placeOf(filePath: string): Place {
  const parts = filePath.split(/[\\/]/);
  parts.pop();
  let inRole = false;
  let outside: AnsibleFolder | null = null;
  for (let i = 0; i < parts.length; i++) {
    const part = parts[i]!;
    if (part === 'group_vars' || part === 'host_vars') return { folder: 'vars', inRole: false };
    if (part === 'files' || part === 'templates') {
      // `roles/<group>/templates/tasks/main.yml`: here it is a role's name.
      // Not before a folder of variables, which no text can be checked to be.
      const below = i === parts.length - 2 && isMainFile(filePath) ? FOLDERS.get(parts[i + 1]!) : undefined;
      if (inRole && below && below !== 'vars') continue;
      if (!inRole && (outside === 'tasks' || outside === 'handlers')) return { folder: outside, inRole };
      return { folder: 'copied', inRole };
    }
    if (part === 'roles' && i + 1 < parts.length) {
      inRole = true;
      i++;
      continue;
    }
    const folder = FOLDERS.get(part);
    if (!folder) continue;
    if (inRole) return { folder, inRole, role: parts[i - 1]! };
    outside ??= folder;
  }
  return { folder: inRole ? null : outside, inRole };
}

/**
 * The role a file is in. Outside any role, the nearest folder above it whose
 * name is not Ansible's own: `staging` for `envs/staging/tasks/web.yml`.
 */
export function roleOrFolderOf(filePath: string): string | null {
  const { role } = placeOf(filePath);
  if (role) return role;
  const folders = filePath.split(/[\\/]/).slice(0, -1);
  return folders.reverse().find((folder) => folder !== 'roles' && !FOLDERS.has(folder)) ?? null;
}
