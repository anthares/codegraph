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

/** Keys that make a list of hosts a play; `order`, `serial` and the like are other tools' words too. */
const PLAY_ONLY_KEYWORDS: ReadonlySet<string> = new Set([
  'force_handlers', 'gather_facts', 'gather_subset', 'gather_timeout', 'handlers', 'max_fail_percentage',
  'post_tasks', 'pre_tasks', 'roles', 'tasks', 'validate_argspec', 'vars_files', 'vars_prompt',
]);

/** Task keywords that lists of other tools are not known to have. */
const TELLING_TASK_KEYWORDS: ReadonlySet<string> = new Set([
  'any_errors_fatal', 'become', 'become_method', 'become_user', 'changed_when', 'check_mode', 'delegate_facts',
  'delegate_to', 'failed_when', 'ignore_errors', 'ignore_unreachable', 'local_action', 'loop', 'loop_control',
  'module_defaults', 'no_log', 'notify', 'register', 'run_once', 'until',
]);

/** Those a list needs no `tasks/` folder to be known by. */
const CERTAIN_TASK_KEYWORDS: ReadonlySet<string> = new Set([
  'become', 'become_user', 'changed_when', 'delegate_to', 'failed_when', 'ignore_errors', 'local_action',
  'loop_control', 'register',
]);

/** The same for modules: names that are no common word and no other tool's key. */
const CERTAIN_MODULES: ReadonlySet<string> = new Set([
  'add_host', 'apt', 'apt_key', 'apt_repository', 'blockinfile', 'debconf', 'dnf', 'get_url', 'group_by',
  'import_role', 'import_tasks', 'include_role', 'include_tasks', 'include_vars', 'lineinfile', 'package_facts',
  'service_facts', 'set_fact', 'set_stats', 'wait_for', 'wait_for_connection', 'yum', 'yum_repository',
]);

/** Modules commonly written by their short name: Ansible's own, then those of well-known collections. */
const KNOWN_MODULES: ReadonlySet<string> = new Set([
  ...CERTAIN_MODULES,
  'assemble', 'assert', 'async_status', 'command', 'copy', 'cron', 'deb822_repository', 'debug', 'dnf5',
  'dpkg_selections', 'expect', 'fail', 'fetch', 'file', 'find', 'gather_facts', 'getent', 'git', 'group',
  'hostname', 'include', 'iptables', 'known_hosts', 'meta', 'mount_facts', 'package', 'pause', 'ping', 'pip', 'raw',
  'reboot', 'replace', 'rpm_key', 'script', 'service', 'setup', 'shell', 'slurp', 'stat', 'subversion', 'systemd',
  'systemd_service', 'sysvinit', 'tempfile', 'template', 'unarchive', 'uri', 'user', 'validate_argument_spec',

  'authorized_key', 'firewalld', 'firewalld_info', 'mount', 'seboolean', 'selinux',
  'synchronize', 'sysctl',

  'alternatives', 'apache2_mod_proxy', 'apache2_module', 'apk', 'archive', 'bower', 'bundler', 'capabilities',
  'composer', 'cpanm', 'cronvar', 'dconf', 'django_manage', 'filesystem', 'flatpak', 'gem', 'git_config',
  'github_release', 'gitlab_runner', 'gluster_volume', 'haproxy', 'homebrew', 'homebrew_cask', 'htpasswd', 'ini_file',
  'interfaces_file', 'ipa_user', 'iptables_state', 'java_cert', 'java_keystore', 'jenkins_job', 'jenkins_plugin',
  'kernel_blacklist', 'ldap_attrs', 'ldap_entry', 'locale_gen', 'logrotate', 'lvg', 'lvol', 'lxc_container',
  'lxd_container', 'macports', 'modprobe', 'nmcli', 'npm', 'open_iscsi', 'openbsd_pkg', 'opkg',
  'osx_defaults', 'pacman', 'pam_limits', 'pamd', 'parted', 'pear', 'pipx', 'pkgin', 'pkgng', 'pnpm', 'portage',
  'proxmox', 'proxmox_kvm', 'redhat_subscription', 'rhsm_repository', 'runit', 'sefcontext', 'selinux_permissive',
  'seport', 'snap', 'snap_alias', 'ssh_config', 'sudoers', 'supervisorctl', 'swupd', 'syspatch',
  'terraform', 'timezone', 'ufw', 'xattr', 'xfs_quota', 'yarn', 'zfs', 'zypper', 'zypper_repository',

  'mongodb_db', 'mongodb_user', 'mysql_db', 'mysql_info', 'mysql_query', 'mysql_replication', 'mysql_user',
  'mysql_variables', 'postgresql_db', 'postgresql_ext', 'postgresql_pg_hba', 'postgresql_ping', 'postgresql_privs',
  'postgresql_query', 'postgresql_schema', 'postgresql_set', 'postgresql_user', 'proxysql_backend_servers',
  'rabbitmq_plugin', 'rabbitmq_policy', 'rabbitmq_user', 'rabbitmq_vhost', 'influxdb_database', 'grafana_dashboard',
  'grafana_datasource', 'zabbix_host',

  'docker_compose', 'docker_compose_v2', 'docker_container', 'docker_container_exec', 'docker_container_info',
  'docker_host_info', 'docker_image', 'docker_login', 'docker_network', 'docker_node', 'docker_prune',
  'docker_secret', 'docker_stack', 'docker_swarm', 'docker_swarm_service', 'docker_volume', 'podman_container',
  'podman_image', 'podman_network', 'podman_volume', 'helm_repository', 'k8s', 'k8s_exec', 'k8s_info', 'k8s_scale',

  'acme_certificate', 'get_certificate', 'openssh_keypair', 'openssl_certificate', 'openssl_csr', 'openssl_dhparam',
  'openssl_pkcs12', 'openssl_privatekey', 'x509_certificate',

  'aws_s3', 'cloudformation', 'ec2', 'ec2_instance', 'ec2_key', 'ec2_vol', 'iam_role', 'iam_user', 'route53',
  's3_bucket', 's3_object', 'azure_rm_resourcegroup', 'azure_rm_virtualmachine', 'gcp_compute_instance', 'os_server',
  'hcloud_server', 'cloudflare_dns', 'vmware_guest',

  'win_acl', 'win_chocolatey', 'win_command', 'win_copy', 'win_feature', 'win_file', 'win_firewall_rule',
  'win_get_url', 'win_lineinfile', 'win_package', 'win_ping', 'win_reboot', 'win_regedit', 'win_scheduled_task',
  'win_service', 'win_shell', 'win_stat', 'win_template', 'win_unzip', 'win_updates', 'win_user',
]);

/** `<<` merges keys from elsewhere, so it is neither a keyword nor a module. */
const MERGE_KEY = '<<';

/** A short name, or `namespace.collection.module`. */
const MODULE_NAME = /^[A-Za-z_]\w*(?:(?:\.[A-Za-z_]\w*){2,})?$/;

export function isPlayKeyword(key: string): boolean {
  return PLAY_KEYWORDS.has(key) || key === MERGE_KEY;
}

export function isPlayOnlyKeyword(key: string): boolean {
  return PLAY_ONLY_KEYWORDS.has(key);
}

export function isTaskKeyword(key: string): boolean {
  return TASK_KEYWORDS.has(key) || key.startsWith('with_') || key === MERGE_KEY;
}

/** Whether a task can run a module of this name; a keyword is not told apart. */
export function isModuleName(key: string): boolean {
  return MODULE_NAME.test(key);
}

/** A module's name without the `ansible.builtin.` it may be written with. */
export function withoutBuiltinPrefix(module: string): string {
  return module.startsWith('ansible.') ? module.replace(/^ansible\.(?:builtin|legacy)\./, '') : module;
}

/**
 * How surely the keys of a task are Ansible's: `certain` anywhere, `likely` in
 * a folder for tasks. `name`, `when`, `retries`, `timeout`, `tags` and
 * `environment` say nothing: CI steps have them too.
 */
export type Evidence = 'none' | 'likely' | 'certain';

export function evidenceOf(keys: readonly string[]): Evidence {
  let evidence: Evidence = 'none';
  for (const key of keys) {
    if (CERTAIN_TASK_KEYWORDS.has(key) || key.startsWith('with_')) return 'certain';
    const module = withoutBuiltinPrefix(key);
    if (module !== key || CERTAIN_MODULES.has(key)) return 'certain';
    if (key.includes('.')) {
      // Another tool's property can be dotted alike; beside a task keyword it is a module.
      if (keys.some(isTaskKeyword)) return 'certain';
      evidence = 'likely';
    } else if (KNOWN_MODULES.has(key) || TELLING_TASK_KEYWORDS.has(key) || key === 'block' || key === 'action') {
      evidence = 'likely';
    }
  }
  return evidence;
}
