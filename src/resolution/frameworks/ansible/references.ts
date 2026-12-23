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

export function roleRef(_name: string): string {
  throw new Error('not implemented');
}

export function roleEntryRef(_role: string, _folder: RoleEntryFolder, _file: string): string {
  throw new Error('not implemented');
}

export function includeRef(_path: string): string {
  throw new Error('not implemented');
}

export function playbookRef(_path: string): string {
  throw new Error('not implemented');
}

export function notifyRef(_name: string): string {
  throw new Error('not implemented');
}

export function moduleRef(_name: string): string {
  throw new Error('not implemented');
}

/** What a reference name says, or null when no builder here wrote it. Never throws. */
export function parseAnsibleRef(_referenceName: string): AnsibleRef | null {
  throw new Error('not implemented');
}
