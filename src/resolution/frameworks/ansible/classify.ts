/**
 * What an Ansible YAML file is, from its path and its text alone.
 */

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
export function classify(_filePath: string, _content: string): AnsibleFileKind {
  throw new Error('not implemented');
}
