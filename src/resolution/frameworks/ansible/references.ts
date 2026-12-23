/**
 * The names Ansible references carry. Each starts with the reserved
 * `ansible:` prefix, so no other resolver or name strategy answers it. What
 * follows the prefix is this module's own business: write one with a builder,
 * read it with `parseAnsibleRef`.
 *
 * Names and paths are free-form text. Whatever a builder is given, the parser
 * returns unchanged, and two different references never share a string.
 */

export const ANSIBLE_REF_PREFIX = 'ansible:';

/** The role folder an entry file is in. */
export type RoleEntryFolder = 'tasks' | 'handlers';

export type AnsibleRef =
  /** A role, as written: `nginx`, `acme.web.nginx`, `../common`. */
  | { kind: 'role'; name: string }
  /** A file of a role: its `tasks/main`, or what `tasks_from` / `handlers_from` names. */
  | { kind: 'role-entry'; role: string; folder: RoleEntryFolder; file: string }
  /** The path an `include_tasks` / `import_tasks` / `include` gives, as written. */
  | { kind: 'include'; path: string }
  /** The path an `import_playbook` gives, as written. */
  | { kind: 'playbook'; path: string }
  /** The handler name or `listen` topic a `notify` gives, as written (`role : handler` included). */
  | { kind: 'notify'; name: string }
  /** A module a task runs: `my_module`, `acme.web.my_module`. */
  | { kind: 'module'; name: string };

/**
 * The free text always comes last and as written, so what a reference names is
 * a suffix of it, whatever characters it holds. A role entry has two free
 * texts: the first one's length is written before it.
 */
const ROLE = `${ANSIBLE_REF_PREFIX}role:`;
const ROLE_ENTRY = `${ANSIBLE_REF_PREFIX}role-entry:`;
const INCLUDE = `${ANSIBLE_REF_PREFIX}include:`;
const PLAYBOOK = `${ANSIBLE_REF_PREFIX}playbook:`;
const NOTIFY = `${ANSIBLE_REF_PREFIX}notify:`;
const MODULE = `${ANSIBLE_REF_PREFIX}module:`;

export function roleRef(name: string): string {
  return ROLE + name;
}

export function roleEntryRef(role: string, folder: RoleEntryFolder, file: string): string {
  return `${ROLE_ENTRY}${folder}:${role.length}:${role}:${file}`;
}

export function includeRef(path: string): string {
  return INCLUDE + path;
}

export function playbookRef(path: string): string {
  return PLAYBOOK + path;
}

export function notifyRef(name: string): string {
  return NOTIFY + name;
}

export function moduleRef(name: string): string {
  return MODULE + name;
}

/**
 * Whether a builder here wrote the name. The prefix alone is not enough: code
 * can call into a module of its own named `ansible` (`ansible::run`).
 */
export function isAnsibleRef(referenceName: string): boolean {
  return parseAnsibleRef(referenceName) !== null;
}

/** What a reference name says, or null when no builder here wrote it. Never throws. */
export function parseAnsibleRef(referenceName: string): AnsibleRef | null {
  if (!referenceName.startsWith(ANSIBLE_REF_PREFIX)) return null;
  const after = (start: string): string => referenceName.slice(start.length);
  if (referenceName.startsWith(ROLE)) return { kind: 'role', name: after(ROLE) };
  if (referenceName.startsWith(INCLUDE)) return { kind: 'include', path: after(INCLUDE) };
  if (referenceName.startsWith(PLAYBOOK)) return { kind: 'playbook', path: after(PLAYBOOK) };
  if (referenceName.startsWith(NOTIFY)) return { kind: 'notify', name: after(NOTIFY) };
  if (referenceName.startsWith(MODULE)) return { kind: 'module', name: after(MODULE) };
  if (referenceName.startsWith(ROLE_ENTRY)) return parseRoleEntry(after(ROLE_ENTRY));
  return null;
}

/**
 * The name of the node a reference waits for, or null when no builder here
 * wrote it. A path waits for the file's entry, named after its stem, and a
 * module for the Python file that would be it.
 */
export function ansibleTargetName(referenceName: string): string | null {
  const ref = parseAnsibleRef(referenceName);
  switch (ref?.kind) {
    case 'role':
      return lastSegment(ref.name);
    case 'role-entry':
      return fileStem(ref.file);
    case 'include':
    case 'playbook':
      return fileStem(ref.path);
    case 'notify': {
      // `role : handler` names a handler of that role.
      const colon = ref.name.indexOf(' : ');
      return colon < 0 ? ref.name : ref.name.slice(colon + 3);
    }
    case 'module':
      return `${ref.name.slice(ref.name.lastIndexOf('.') + 1)}.py`;
    default:
      return null;
  }
}

function lastSegment(path: string): string {
  const trimmed = path.replace(/\/$/, '');
  return trimmed.slice(trimmed.lastIndexOf('/') + 1);
}

function fileStem(path: string): string {
  return lastSegment(path).replace(/\.ya?ml$/, '');
}

function parseRoleEntry(text: string): AnsibleRef | null {
  const head = /^(tasks|handlers):(0|[1-9]\d{0,8}):/.exec(text);
  if (!head) return null;
  const roleEnd = head[0].length + Number(head[2]);
  if (text[roleEnd] !== ':') return null;
  return {
    kind: 'role-entry',
    role: text.slice(head[0].length, roleEnd),
    folder: head[1] as RoleEntryFolder,
    file: text.slice(roleEnd + 1),
  };
}
