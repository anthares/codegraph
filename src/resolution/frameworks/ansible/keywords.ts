/**
 * The keys Ansible itself gives a meaning to. Any other key of a task is the
 * module it runs, and any other key of a play is an error.
 */

/** Keys a play and a task both take. */
const SHARED_KEYWORDS = [
  'any_errors_fatal', 'become', 'become_exe', 'become_flags', 'become_method', 'become_user',
  'check_mode', 'collections', 'connection', 'debugger', 'diff', 'environment', 'ignore_errors',
  'ignore_unreachable', 'module_defaults', 'name', 'no_log', 'port', 'remote_user', 'run_once',
  'sudo', 'sudo_user', 'tags', 'throttle', 'timeout', 'vars',
];

const PLAY_KEYWORDS: ReadonlySet<string> = new Set([
  ...SHARED_KEYWORDS,
  'fact_path', 'force_handlers', 'gather_facts', 'gather_subset', 'gather_timeout', 'handlers', 'hosts',
  'max_fail_percentage', 'order', 'post_tasks', 'pre_tasks', 'roles', 'serial', 'strategy', 'tasks',
  'user', 'validate_argspec', 'vars_files', 'vars_prompt',
]);

const TASK_KEYWORDS: ReadonlySet<string> = new Set([
  ...SHARED_KEYWORDS,
  'action', 'always', 'args', 'async', 'block', 'changed_when', 'delay', 'delegate_facts', 'delegate_to',
  'failed_when', 'first_available_file', 'listen', 'local_action', 'loop', 'loop_control', 'notify', 'poll',
  'register', 'rescue', 'retries', 'static', 'until', 'when',
]);

export function isPlayKeyword(key: string): boolean {
  return PLAY_KEYWORDS.has(key);
}

export function isTaskKeyword(key: string): boolean {
  return TASK_KEYWORDS.has(key) || key.startsWith('with_');
}

/** A module's name without the `ansible.builtin.` it may be written with. */
export function withoutBuiltinPrefix(module: string): string {
  return module.replace(/^ansible\.(?:builtin|legacy)\./, '');
}
