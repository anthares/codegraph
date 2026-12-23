/**
 * Which projects and which files are Ansible's, and the names its references
 * carry. What a file's plays, tasks and roles become is tested elsewhere.
 */

import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { afterEach, describe, expect, it } from 'vitest';
import { CodeGraph } from '../src';
import { getFrameworkResolver } from '../src/resolution/frameworks';
import { ansibleResolver } from '../src/resolution/frameworks/ansible';
import { classify, readAnsibleFile } from '../src/resolution/frameworks/ansible/classify';
import {
  ANSIBLE_REF_PREFIX,
  includeRef,
  moduleRef,
  notifyRef,
  parseAnsibleRef,
  playbookRef,
  roleEntryRef,
  roleRef,
  type AnsibleRef,
} from '../src/resolution/frameworks/ansible/references';
import type { ResolutionContext, UnresolvedRef } from '../src/resolution/types';
import {
  ANSIBLE_PROJECT,
  FOREIGN_PROJECT,
  FOREIGN_YAML,
  writeProject,
  type ProjectFiles,
} from './fixtures/ansible/project';

/**
 * What detection is given on a real index: `getAllFiles` lists only files whose
 * extension is indexed, so never `ansible.cfg`, while `fileExists`, `readFile`
 * and `listDirectories` see the disk.
 */
function detectionContext(files: ProjectFiles, onRead: (file: string) => void = () => {}): ResolutionContext {
  const onDisk = Object.keys(files);
  const known = new Set(onDisk);
  const indexed = onDisk.filter((f) => /\.(ya?ml|py|ts|php|java|xml)$/.test(f));
  return {
    getNodesInFile: () => [],
    getNodesByName: () => [],
    getNodesByQualifiedName: () => [],
    getNodesByKind: () => [],
    getNodesByLowerName: () => [],
    getImportMappings: () => [],
    getProjectRoot: () => '/project',
    getAllFiles: () => indexed,
    fileExists: (f) => known.has(f) || onDisk.some((other) => other.startsWith(`${f}/`)),
    readFile: (f) => {
      onRead(f);
      return files[f] ?? null;
    },
    listDirectories: (dir) => {
      const prefix = dir === '' || dir === '.' ? '' : `${dir}/`;
      const names = onDisk
        .filter((f) => f.startsWith(prefix) && f.slice(prefix.length).includes('/'))
        .map((f) => f.slice(prefix.length).split('/')[0]!);
      return [...new Set(names)];
    },
  };
}

const detects = (files: ProjectFiles): boolean => ansibleResolver.detect(detectionContext(files));

const TASKS = `---
- name: Install a package
  ansible.builtin.package:
    name: curl
`;
const PLAY = `---
- hosts: all
  tasks: []
`;
const VARS = `---
app_port: 8080
`;
const ROLE_META = `---
galaxy_info:
  author: example
dependencies: []
`;
/** YAML that says nothing about Ansible. */
const PLAIN = 'title: Something else\n';

describe('ansible detection', () => {
  it.each<[string, ProjectFiles]>([
    ['ansible.cfg at the root', { 'ansible.cfg': '[defaults]\n', 'docs/notes.yml': PLAIN }],
    ['ansible.cfg in a folder with an indexed YAML file', { 'infra/deploy/ansible.cfg': '[defaults]\n', 'infra/deploy/notes.yaml': PLAIN }],
    ['a collection\'s galaxy.yml', { 'galaxy.yml': 'namespace: acme\nname: web\nversion: 1.0.0\n' }],
    ['a role under roles/', { 'roles/web/tasks/main.yml': TASKS }],
    ['a role under a nested roles/, in .yaml', { 'infra/roles/web/tasks/main.yaml': TASKS }],
    ['a role with only meta', { 'roles/web/meta/main.yml': ROLE_META }],
    ['a role with only defaults', { 'roles/web/defaults/main.yml': VARS }],
    ['a role at the root', { 'tasks/main.yml': TASKS, 'defaults/main.yml': VARS, 'meta/main.yml': ROLE_META }],
    ['a role at the root, without meta, in .yaml', { 'tasks/main.yaml': TASKS, 'defaults/main.yaml': VARS }],
    ['a play whose first key is hosts', { 'site.yml': PLAY }],
    ['a play whose first key is its name, in .yaml', { 'deploy/web.yaml': '# Web\n---\n- name: Web\n  hosts: web\n  tasks: []\n' }],
    ['a play in a file with Windows line endings', { 'site.yml': PLAY.replace(/\n/g, '\r\n') }],
  ])('finds %s', (_what, files) => {
    expect(detects(files)).toBe(true);
  });

  it.each<[string, ProjectFiles]>([
    ['a project with no files', {}],
    ['a file only named like ansible.cfg', { 'ansible.cfg.example': '[defaults]\n', 'docs/my-ansible.cfg': '', 'docs/notes.yml': PLAIN }],
    ['a nested ansible.cfg with no YAML in its folder', { 'vendor/tool/ansible.cfg': '[defaults]\n', 'docs/notes.yml': PLAIN }],
    ['files only named like galaxy.yml', { 'my-galaxy.yml': PLAIN, 'galaxy/config.yml': PLAIN }],
    ['a file directly in roles/', { 'roles/admin.yml': 'permissions:\n  - read\n' }],
    ['a roles/ folder of access rights', { 'roles/admin/permissions.yml': 'permissions:\n  - read\n' }],
    ['a roles/ folder of source code', { 'src/roles/admin/tasks/main.ts': 'export const a = 1;\n' }],
    ['a root tasks/main.yml that is a task runner\'s', { 'tasks/main.yml': "version: '3'\ntasks:\n  build:\n    cmds:\n      - make\n" }],
    ['a root meta/main.yml that is a site\'s', { 'meta/main.yml': 'title: My site\nauthor: example\n' }],
    ['vars/ and tasks/ folders of another tool', { 'vars/colors.yml': 'primary: blue\n', 'tasks/todo.yml': '- id: 1\n  title: Buy milk\n  done: false\n' }],
    ['a nested hosts list', { 'values.yml': 'ingress:\n  tls:\n    - hosts:\n        - www.example.com\n' }],
    ['a nested hosts list whose dash is in the first column', { 'values.yml': 'tls:\n- hosts:\n  - www.example.com\n' }],
    ['a play in a comment', { 'notes.yml': '# - hosts: all\n#   tasks: []\ntitle: Notes\n' }],
    ['a play held as text', { 'notes.yml': 'example: |\n  - hosts: all\n    tasks: []\n' }],
    ['a play in a file that is not YAML', { 'tool.py': '"""\n- hosts: all\n"""\n', 'README.md': '- hosts: all\n' }],
    ['CI, Kubernetes, compose, Helm, Drupal and Spring together', FOREIGN_PROJECT],
  ])('does not take %s for Ansible', (_what, files) => {
    expect(detects(files)).toBe(false);
  });

  it('does not throw when no file can be read', () => {
    const context = { ...detectionContext({ 'site.yml': PLAY }), readFile: () => null };
    expect(ansibleResolver.detect(context)).toBe(false);
  });

  it('reads a bounded number of files, however many YAML files there are', () => {
    const readsAmong = (count: number): number => {
      const files: Record<string, string> = {};
      for (let i = 0; i < count; i++) files[`config/group${i % 50}/item${i}.yml`] = PLAIN;
      const read = new Set<string>();
      expect(ansibleResolver.detect(detectionContext(files, (f) => read.add(f)))).toBe(false);
      return read.size;
    };
    const reads = readsAmong(5_000);
    expect(reads).toBeLessThan(2_500);
    // Twice the project costs no more reads: a limit, not a share.
    expect(readsAmong(10_000)).toBeLessThanOrEqual(reads);
  });
});

describe('ansible file classification', () => {
  it.each<[string, string, string]>([
    ['playbook', 'site.yml', PLAY],
    ['playbook', 'playbooks/deploy.yaml', '- name: Deploy\n  hosts: web\n  roles: [web]\n'],
    ['playbook', 'all.yml', '---\n- import_playbook: web.yml\n- import_playbook: db.yml\n'],
    ['playbook', 'roles/web/molecule/default/converge.yml', '- name: Converge\n  hosts: all\n  roles:\n    - role: web\n'],
    ['tasks', 'roles/web/tasks/main.yml', TASKS],
    ['tasks', 'roles/web/tasks/debian/install.yaml', TASKS],
    ['tasks', 'infra/roles/linux/web/tasks/main.yml', TASKS],
    ['tasks', 'roles/web/tasks/blocks.yml', '- block:\n    - ansible.builtin.command: "true"\n  rescue: []\n'],
    ['tasks', 'tasks/main.yml', TASKS],
    ['tasks', 'tasks/deploy.yml', TASKS],
    ['tasks', 'playbooks/tasks/deploy.yaml', '- include_tasks: other.yml\n'],
    // No folder says so, but the module names leave no doubt.
    ['tasks', 'playbooks/install-steps.yml', TASKS],
    ['handlers', 'roles/web/handlers/main.yml', '- name: restart web\n  service: name=web state=restarted\n'],
    ['handlers', 'infra/roles/linux/web/handlers/main.yaml', TASKS],
    ['handlers', 'handlers/main.yml', TASKS],
    ['vars', 'roles/web/defaults/main.yml', VARS],
    ['vars', 'roles/web/vars/debian.yaml', VARS],
    ['vars', 'infra/roles/linux/web/defaults/main.yml', VARS],
    ['vars', 'vars/common.yml', VARS],
    ['vars', 'group_vars/all.yml', VARS],
    ['vars', 'inventories/prod/group_vars/web/main.yaml', VARS],
    ['vars', 'host_vars/web1.example.com.yml', VARS],
    ['meta', 'roles/web/meta/main.yml', ROLE_META],
    ['meta', 'infra/roles/linux/web/meta/main.yaml', 'dependencies:\n  - role: common\n'],
    ['meta', 'meta/main.yml', ROLE_META],
  ])('reads as %s: %s', (kind, file, content) => {
    expect(classify(file, content)).toBe(kind);
    expect(classify(file.replace(/\//g, '\\'), content), 'Windows separators').toBe(kind);
    expect(classify(file, content.replace(/\n/g, '\r\n')), 'Windows line endings').toBe(kind);
  });

  it.each<[string, string, string]>([
    ['an inventory', 'inventory/hosts.yml', ANSIBLE_PROJECT['inventory/hosts.yml']!],
    ['a list of roles to install', 'requirements.yml', '- src: example.web\n  version: 1.0.0\n- src: example.db\n  version: 2.0.0\n'],
    ['a molecule scenario\'s settings', 'roles/web/molecule/default/molecule.yml', 'driver:\n  name: docker\nplatforms:\n  - name: web\n    image: debian\n'],
    ['a template of YAML', 'roles/web/templates/site.yml.j2', PLAY],
    ['a file that is not YAML', 'roles/web/tasks/main.md', TASKS],
    ['Play framework routes, which are indexed as yaml', 'conf/routes', 'GET  /  controllers.Home.index\n'],
    ['a task runner\'s mapping in tasks/', 'tasks/build.yml', "version: '3'\ntasks:\n  build:\n    cmds:\n      - make\n"],
    ['CI jobs in tasks/', 'ci/tasks/build.yml', 'build:\n  stage: build\n  script:\n    - make\n'],
    ['a list of words in tasks/', 'tasks/names.yml', '- build\n- test\n'],
    // A task has one key that is not a task keyword: its module.
    ['a to-do list in tasks/', 'tasks/todo.yml', '- id: 1\n  title: Buy milk\n  done: false\n'],
    ['a list in vars/', 'vars/names.yml', '- blue\n- green\n'],
    ['a site\'s metadata in meta/', 'content/meta/site.yml', 'title: My site\n'],
    ['a comment about a play', 'notes.yml', '# - hosts: all\ntitle: Notes\n'],
  ])('reads as none: %s', (_what, file, content) => {
    expect(classify(file, content)).toBe('none');
  });

  it.each(FOREIGN_YAML)('reads as none, and extracts nothing from, %s', (file, content) => {
    const base = file.split('/').pop()!;
    // As it is, and carried by a role that copies it to a host.
    for (const at of [file, `roles/web/files/${base}`, `roles/web/templates/${base}`]) {
      expect(classify(at, content), at).toBe('none');
      expect(classify(at, content.replace(/\n/g, '\r\n')), at).toBe('none');
      expect(ansibleResolver.extract!(at, content), at).toEqual({ nodes: [], references: [] });
    }
  });

  it('reads each file of the fixture project as what it is', () => {
    const kinds = Object.fromEntries(
      Object.entries(ANSIBLE_PROJECT)
        .filter(([file]) => file.endsWith('.yml'))
        .map(([file, content]) => [file, classify(file, content)]),
    );
    expect(kinds).toEqual({
      'site.yml': 'playbook',
      'playbooks/database.yml': 'playbook',
      'tasks/firewall.yml': 'tasks',
      'inventory/hosts.yml': 'none',
      'group_vars/all.yml': 'vars',
      'group_vars/web/vault.yml': 'vars',
      'roles/common/tasks/main.yml': 'tasks',
      'roles/common/handlers/main.yml': 'handlers',
      'roles/common/defaults/main.yml': 'vars',
      'roles/common/meta/main.yml': 'meta',
      'roles/nginx/tasks/main.yml': 'tasks',
      'roles/nginx/tasks/tls.yml': 'tasks',
      'roles/nginx/handlers/main.yml': 'handlers',
      'roles/nginx/defaults/main.yml': 'vars',
      'roles/nginx/meta/main.yml': 'meta',
    });
  });

  it.each<[string, string]>([
    ['an empty file', ''],
    ['only a comment', '# nothing yet\n'],
    ['only a document marker', '---\n'],
    ['an open quote', '- name: "never closed\n  hosts: all\n'],
    ['an open flow collection', '- { hosts: all, tasks: [\n'],
    ['tabs for indentation', '-\thosts: all\n\t\ttasks:\n'],
    ['bytes that are not text', '\u0000\u0001\ufffd- hosts\u0000:\n'],
    ['an encrypted file', '$ANSIBLE_VAULT;1.1;AES256\n30303030303030303030\n'],
    ['very deep nesting', '['.repeat(100_000)],
    ['many dashes on a line', '- '.repeat(100_000)],
    ['a line of two megabytes', `key: ${'x'.repeat(2_000_000)}`],
  ])('does not throw on %s', (_what, content) => {
    for (const file of ['site.yml', 'roles/web/tasks/main.yml', 'group_vars/all.yml', 'roles/web/meta/main.yml', '']) {
      expect(() => classify(file, content), file).not.toThrow();
      expect(() => ansibleResolver.extract!(file, content), file).not.toThrow();
    }
  });

  it('reads a playbook and a tasks file of several megabytes', () => {
    const task = '    - name: Say something\n      ansible.builtin.debug:\n        msg: hello\n';
    expect(classify('site.yml', `- hosts: all\n  tasks:\n${task.repeat(50_000)}`)).toBe('playbook');
    expect(classify('roles/web/tasks/main.yml', task.replace(/^ {4}/gm, '').repeat(50_000))).toBe('tasks');
  });
});

describe('ansible reference names', () => {
  /** Free-form text, some of it chosen to break an encoding. */
  const NAMES = [
    'nginx',
    'restart nginx',
    ' spaces around ',
    'acme.web.nginx',
    'nginx : restart nginx',
    'a:b::c:',
    '../shared/roles/common',
    'sub\\folder\\main.yml',
    'redémarrer le café',
    '再起動 🚀',
    '100% %20 %3A',
    'ansible:role:nginx',
    `"quoted" it's #1 | [x] {y}`,
  ];
  const refsFor = (name: string): Array<[string, AnsibleRef]> => [
    [roleRef(name), { kind: 'role', name }],
    [roleEntryRef(name, 'tasks', 'main'), { kind: 'role-entry', role: name, folder: 'tasks', file: 'main' }],
    [roleEntryRef('web', 'handlers', name), { kind: 'role-entry', role: 'web', folder: 'handlers', file: name }],
    [roleEntryRef(name, 'tasks', name), { kind: 'role-entry', role: name, folder: 'tasks', file: name }],
    [includeRef(name), { kind: 'include', path: name }],
    [playbookRef(name), { kind: 'playbook', path: name }],
    [notifyRef(name), { kind: 'notify', name }],
    [moduleRef(name), { kind: 'module', name }],
  ];
  const asRef = (referenceName: string): UnresolvedRef => ({
    fromNodeId: 'n', referenceName, referenceKind: 'calls', line: 1, column: 0, filePath: 'site.yml', language: 'yaml',
  });

  it.each(NAMES)('gives back what it was given: %s', (name) => {
    for (const [written, meaning] of refsFor(name)) {
      expect(written.startsWith(ANSIBLE_REF_PREFIX), written).toBe(true);
      expect(parseAnsibleRef(written), written).toEqual(meaning);
    }
  });

  it('never writes two references the same way', () => {
    const written = NAMES.flatMap((name) => refsFor(name).map(([ref]) => ref));
    expect(new Set(written).size).toBe(written.length);
    // Where the role ends and the file starts stays known.
    expect(roleEntryRef('a:b', 'tasks', 'c')).not.toBe(roleEntryRef('a', 'tasks', 'b:c'));
    expect(roleEntryRef('a/tasks', 'tasks', 'c')).not.toBe(roleEntryRef('a', 'tasks', 'tasks/c'));
  });

  it('claims and owns every name it writes, and links none in an empty project', () => {
    const context = detectionContext({});
    for (const [written] of NAMES.flatMap(refsFor)) {
      expect(ansibleResolver.claimsReference!(written), written).toBe(true);
      expect(ansibleResolver.ownsReference!(asRef(written), context), written).toBe(true);
      expect(ansibleResolver.resolve(asRef(written), context), written).toBeNull();
    }
  });

  it.each([
    '',
    'nginx',
    'restart nginx',
    'ansible',
    'ansible.builtin.copy',
    'my-ansible:role:nginx',
    'drupal:service:shop.cart',
    'module.network:file',
    '\\Drupal\\shop\\Controller\\CartController::build',
  ])('leaves a name that is not its own: "%s"', (name) => {
    expect(parseAnsibleRef(name)).toBeNull();
    expect(ansibleResolver.claimsReference!(name)).toBe(false);
    expect(ansibleResolver.ownsReference!(asRef(name), detectionContext({}))).toBe(false);
    expect(ansibleResolver.resolve(asRef(name), detectionContext({}))).toBeNull();
  });

  it('reads nothing in a prefixed name it never writes', () => {
    expect(parseAnsibleRef(ANSIBLE_REF_PREFIX)).toBeNull();
    expect(parseAnsibleRef(`${ANSIBLE_REF_PREFIX}no-such-kind:nginx`)).toBeNull();
  });
});

describe('ansible in a real index', () => {
  const open: CodeGraph[] = [];
  const dirs: string[] = [];
  afterEach(() => {
    for (const cg of open.splice(0)) cg.close();
    for (const dir of dirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
  });

  async function index(files: ProjectFiles): Promise<CodeGraph> {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cg-ansible-'));
    dirs.push(dir);
    writeProject(dir, files);
    const cg = CodeGraph.initSync(dir);
    open.push(cg);
    await cg.indexAll();
    return cg;
  }

  /** All the index holds about the foreign YAML files. */
  function foreignGraph(cg: CodeGraph) {
    return FOREIGN_YAML.map(([file]) => {
      const nodes = cg.getNodesInFile(file);
      return {
        file,
        nodes: nodes.map((n) => `${n.kind} ${n.qualifiedName} ${n.startLine}`).sort(),
        edges: nodes.flatMap((n) => cg.getOutgoingEdges(n.id).map((e) => `${e.kind} ${cg.getNode(e.target)?.qualifiedName}`)).sort(),
        references: cg.getUnresolvedReferencesInFile(file).map((r) => r.referenceName).sort(),
      };
    });
  }

  it('is registered', () => {
    expect(getFrameworkResolver('ansible')).toBe(ansibleResolver);
    expect(ansibleResolver.languages).toEqual(['yaml']);
  });

  it('is detected in the fixture project', async () => {
    const cg = await index(ANSIBLE_PROJECT);
    expect(cg.getDetectedFrameworks()).toContain('ansible');
  });

  it('is detected by an ansible.cfg in a folder, though that file is not indexed', async () => {
    const cg = await index({ 'infra/ansible.cfg': '[defaults]\n', 'infra/notes.yml': PLAIN });
    expect(cg.getDetectedFrameworks()).toContain('ansible');
  });

  it('adds nothing to foreign YAML beside it', async () => {
    const alone = await index(FOREIGN_PROJECT);
    const beside = await index({ ...ANSIBLE_PROJECT, ...FOREIGN_PROJECT });
    expect(beside.getDetectedFrameworks()).toEqual(expect.arrayContaining(['ansible', 'drupal', 'spring']));

    const graph = foreignGraph(beside);
    expect(graph).toEqual(foreignGraph(alone));
    expect(graph.flatMap((f) => f.references).filter((r) => r.startsWith(ANSIBLE_REF_PREFIX))).toEqual([]);
    // The comparison is of something: Drupal's route is there in both.
    expect(graph.flatMap((f) => f.nodes).some((n) => n.startsWith('route '))).toBe(true);
  });

  it('is not detected in a project without Ansible', async () => {
    const cg = await index(FOREIGN_PROJECT);
    expect(cg.getDetectedFrameworks()).not.toContain('ansible');
    expect(cg.getDetectedFrameworks()).toEqual(expect.arrayContaining(['drupal', 'spring']));
  });
});

// Each group below is one way a file or a project was misread, with the
// neighbours that were read well and must stay so.

type Reading = [kind: string, file: string, content: string];

function readsAs(rows: Reading[]): void {
  it.each(rows)('reads as %s: %s: %j', (kind, file, content) => {
    expect(classify(file, content)).toBe(kind);
  });
}

describe('ansible items written on one line', () => {
  readsAs([
    ['tasks', 'roles/web/tasks/main.yml', '- { include_tasks: x.yml, tags: [x] }\n'],
    ['handlers', 'roles/web/handlers/main.yml', '- { name: restart web, service: { name: web, state: restarted } }\n'],
    ['playbook', 'site.yml', '- { hosts: all, roles: [web] }\n'],
    ['playbook', 'site.yml', '- { name: "Web, first", hosts: all, roles: [web] }\n'],
    // Another tool's.
    ['none', 'services.yml', '- { name: web, image: example/web, port: 80 }\n'],
    ['none', 'tasks/services.yml', '- { name: web, image: example/web, replicas: 2 }\n'],
    ['none', 'tls.yml', '- { hosts: [www.example.com], secretName: web-tls }\n'],
    ['none', 'services.yml', '- { name: web, image: example/web, config: { hosts: all, tasks: [] } }\n'],
  ]);

  it('finds a project by a play on one line', () => {
    expect(detects({ 'site.yml': '- { hosts: all, roles: [web] }\n' })).toBe(true);
  });

  it('does not find one by another tool\'s list', () => {
    expect(detects({ 'site.yml': '- { hosts: [www.example.com], secretName: web-tls }\n' })).toBe(false);
  });
});

describe('ansible tasks outside a role, with short module names', () => {
  const MODULES = [
    'authorized_key', 'ufw', 'firewalld', 'mysql_db', 'docker_container', 'npm', 'zypper', 'pacman', 'selinux', 'timezone',
  ];
  it.each(MODULES)('knows the module %s', (module) => {
    const text = `- name: Do it\n  ${module}:\n    name: example\n`;
    expect(classify('tasks/setup.yml', text)).toBe('tasks');
    expect(classify('handlers/setup.yml', text)).toBe('handlers');
  });

  // A module of the project's own says nothing by its name. These words do:
  // no other tool's list of steps is known to use them.
  it.each([
    'loop: [a, b]',
    'loop_control: { label: x }',
    'until: result is success',
    'no_log: true',
    'run_once: true',
    'register: result',
    'notify: restart web',
    'changed_when: false',
    'delegate_to: localhost',
    'with_items: [a, b]',
  ])('knows a task by "%s"', (keyword) => {
    const text = `- name: Do it\n  house_module:\n    size: 1\n  ${keyword}\n`;
    expect(classify('tasks/setup.yml', text)).toBe('tasks');
    expect(classify('handlers/setup.yml', text)).toBe('handlers');
  });

  // Words that tasks share with CI steps prove nothing, alone or together.
  const CI_STEPS: Array<[string, string]> = [
    ['an image', '- name: Unit tests\n  image: golang\n'],
    ['an image and when', '- name: Unit tests\n  image: golang\n  when: always\n'],
    ['an image and retries', '- name: Unit tests\n  image: golang\n  retries: 2\n'],
    ['an image and every shared word', '- name: Unit tests\n  image: golang\n  when: always\n  retries: 2\n  timeout: 30\n  tags: [ci]\n  environment:\n    CI: "1"\n'],
    ['an image and a script', '- name: Unit tests\n  image: golang\n  script:\n    - make test\n  when: always\n  retries: 2\n'],
  ];
  it.each(CI_STEPS)('does not take CI steps for tasks: %s', (_what, text) => {
    expect(classify('tasks/test.yml', text)).toBe('none');
    expect(classify('handlers/test.yml', text)).toBe('none');
    expect(detects({ 'tasks/main.yml': text })).toBe(false);
  });

  it.each([
    ['a module', '- name: Allow the key\n  authorized_key:\n    user: web\n    key: example\n'],
    ['a task keyword', '- name: Do it\n  house_module:\n    size: 1\n  loop: [a, b]\n'],
  ])('finds a role at the root by %s alone', (_what, text) => {
    expect(detects({ 'tasks/main.yml': text })).toBe(true);
  });
});

describe('ansible detection in a file too long to read whole', () => {
  // Detection may stop reading anywhere: sliding the list by one character at
  // a time puts that point at every place in an item.
  it.each([
    '- hosts: [a.example.com]\n  secretName: x\n',
    '- hosts: a.example.com\n  secretName: x\n',
  ])('does not take the item it stops in for a play: %j', (item) => {
    const list = item.repeat(Math.ceil(1_000_000 / item.length));
    const detectedAt: number[] = [];
    for (let shift = 0; shift < item.length; shift++) {
      if (detects({ 'site.yml': `#${'x'.repeat(shift)}\n${list}` })) detectedAt.push(shift);
    }
    expect(detectedAt).toEqual([]);
  });

  it.each([
    ['one endless play', '- hosts: all\n  tasks:\n', '    - ansible.builtin.debug:\n        msg: hello\n'],
    ['a named play', '- name: Web\n  hosts: [web, db]\n  become: true\n  tasks:\n', '    - ansible.builtin.debug:\n        msg: hello\n'],
    ['many plays', '- hosts: all\n  roles: [web]\n', '- hosts: db\n  roles: [db]\n'],
  ])('finds %s at the start of it', (_what, start, rest) => {
    expect(detects({ 'site.yml': start + rest.repeat(30_000) })).toBe(true);
  });
});

describe('ansible role folders inside one another', () => {
  readsAs([
    // The first folder of the role decides.
    ['tasks', 'roles/web/tasks/templates/install.yml', TASKS],
    ['tasks', 'roles/web/tasks/files/install.yml', TASKS],
    ['tasks', 'roles/web/tasks/vars/main.yml', TASKS],
    ['tasks', 'roles/web/tasks/defaults/main.yml', TASKS],
    ['handlers', 'roles/web/handlers/templates/main.yml', TASKS],
    // A role named `templates`, in a group of roles.
    ['tasks', 'roles/common/templates/tasks/main.yml', TASKS],
    // What a role copies to its hosts.
    ['none', 'roles/web/files/site.yml', PLAY],
    ['none', 'roles/web/files/install.yml', TASKS],
    ['none', 'roles/web/templates/site.yml', PLAY],
  ]);
});

describe('ansible detection among many files', () => {
  const services = Object.fromEntries(
    Array.from({ length: 200 }, (_, i) => [`services/s${i}/deploy.yml`, PLAIN]),
  );

  it.each<[string, ProjectFiles]>([
    ['a playbook in a folder named ansible', { 'infra/ansible/playbooks/web.yml': PLAY }],
    ['an ansible.cfg in a folder named ansible', { 'infra/ansible/ansible.cfg': '[defaults]\n', 'infra/ansible/notes.yml': PLAIN }],
    ['a playbook at the root', { 'site.yml': PLAY }],
  ])('finds %s behind 200 deploy.yml files', (_what, files) => {
    expect(detects({ ...services, ...files })).toBe(true);
    expect(detects({ ...files, ...services })).toBe(true);
  });

  /** The same project with its files listed in several orders, the same ones on every run. */
  function shuffles(files: ProjectFiles): ProjectFiles[] {
    const entries = Object.entries(files);
    const orders = [entries, [...entries].reverse()];
    let seed = 1;
    for (let n = 0; n < 6; n++) {
      const order = [...entries];
      for (let i = order.length - 1; i > 0; i--) {
        seed = (seed * 48271) % 2147483647;
        const j = seed % (i + 1);
        [order[i], order[j]] = [order[j]!, order[i]!];
      }
      orders.push(order);
    }
    return orders.map((order) => Object.fromEntries(order));
  }

  const manyFolders = Object.fromEntries(
    Array.from({ length: 1_000 }, (_, i) => [`config/group${i}/item.yml`, PLAIN]),
  );
  it.each<[string, ProjectFiles]>([
    ['no play', manyFolders],
    ['one play', { ...manyFolders, 'config/group500/item.yml': PLAY }],
    ['one ansible.cfg', { ...manyFolders, 'config/group500/ansible.cfg': '[defaults]\n' }],
  ])('answers alike, from the same files, in whatever order they are listed: %s', (_what, files) => {
    const outcomes = shuffles(files).map((shuffled) => {
      const read = new Set<string>();
      const detected = ansibleResolver.detect(detectionContext(shuffled, (f) => read.add(f)));
      return JSON.stringify({ detected, read: [...read].sort() });
    });
    expect(new Set(outcomes).size).toBe(1);
  });
});

describe('ansible plays and other lists of hosts', () => {
  const clusters = [
    '- name: eu\n  hosts: [a.example.com]\n  port: 9200\n  timeout: 30\n',
    '- name: eu\n  hosts:\n    - a.example.com\n    - b.example.com\n  port: 9200\n  timeout: 30\n',
  ];
  readsAs([
    ...clusters.map((text): Reading => ['none', 'clusters.yml', text]),
    ['playbook', 'site.yml', '- hosts: [web, db]\n  roles: [web]\n'],
    ['playbook', 'site.yml', '- hosts:\n    - web\n    - db\n  tasks: []\n'],
    ['playbook', 'site.yml', '- name: Facts\n  hosts: [web, db]\n  gather_facts: true\n'],
    ['playbook', 'site.yml', '- hosts: all\n'],
  ]);

  it.each(clusters)('does not find a project by %j', (text) => {
    expect(detects({ 'site.yml': text })).toBe(false);
  });
});

describe('ansible playbooks made of includes', () => {
  const INCLUDES = '- include: web.yml\n- include: db/main.yaml\n';
  readsAs([
    ['playbook', 'site.yml', INCLUDES],
    ['playbook', 'playbooks/all.yaml', '---\n- include: "web.yml"\n'],
    ['tasks', 'tasks/all.yml', INCLUDES],
    ['tasks', 'roles/web/tasks/main.yml', INCLUDES],
    ['handlers', 'handlers/all.yml', INCLUDES],
    ['handlers', 'roles/web/handlers/main.yml', INCLUDES],
    ['none', 'matrix.yml', '- include: ubuntu-latest\n- include: windows-latest\n'],
    ['none', 'sources.yml', '- include: src/**\n'],
    // One path among other things is not a list of playbooks.
    ['none', 'pipeline.yml', '- include: web.yml\n- name: build\n  image: golang\n'],
  ]);
});

describe('ansible module names with dots', () => {
  readsAs([
    ['none', 'hosts.yml', '- 10.0.0.1: web1\n- 10.0.0.2: web2\n'],
    ['none', 'tasks/hosts.yml', '- 10.0.0.1: web1\n- 10.0.0.2: web2\n'],
    ['none', 'properties.yml', '- spring.datasource.url: x\n'],
    ['tasks', 'deploy-steps.yml', '- name: Deploy\n  acme.web.deploy:\n    version: 1\n'],
    ['tasks', 'deploy-steps.yml', '- acme.web.deploy:\n    version: 1\n  register: result\n'],
    ['tasks', 'deploy-steps.yml', '- name: Deploy\n  _acme.web2.deploy_it:\n    version: 1\n'],
    ['tasks', 'tasks/deploy.yml', '- acme.web.deploy:\n    version: 1\n'],
  ]);
});

describe('ansible files that are copied to hosts', () => {
  const COPIED: Array<[string, string]> = [
    ['files/bootstrap/site.yml', PLAY],
    ['files/app/vars/settings.yml', VARS],
    ['files/app/tasks/setup.yml', TASKS],
    ['files/roles/web/tasks/main.yml', TASKS],
    ['playbooks/files/site.yml', PLAY],
    ['templates/site.yml', PLAY],
    ['playbooks/templates/app/site.yml', PLAY],
  ];
  it.each(COPIED)('neither reads %s nor finds a project by it', (file, content) => {
    expect(classify(file, content)).toBe('none');
    expect(detects({ [file]: content })).toBe(false);
  });

  // Only a folder of that very name is one.
  readsAs([
    ['playbook', 'playbooks/files.yml', PLAY],
    ['playbook', 'profiles/site.yml', PLAY],
    ['tasks', 'my-templates/tasks/setup.yml', TASKS],
  ]);
});

describe('a root playbook beside many files under an ansible folder', () => {
  it('is still found', () => {
    const files: Record<string, string> = { 'site.yml': PLAY };
    for (let i = 0; i < 600; i++) files[`ansible/data${i}/notes.yml`] = PLAIN;
    expect(detects(files)).toBe(true);
    delete files['site.yml'];
    expect(detects(files)).toBe(false);
  });
});

// What a second review found misread, in the same way.

const numbered = (count: number, path: (n: string) => string, content: string): ProjectFiles =>
  Object.fromEntries(Array.from({ length: count }, (_, i) => [path(String(i).padStart(4, '0')), content]));

/** CI steps kept in a folder named tasks/. */
const CI_TASKS = '- name: Unit tests\n  image: golang\n  when: always\n';

describe('ansible variable files in detection', () => {
  it.each<[string, ProjectFiles]>([
    ['host_vars/', numbered(400, (n) => `ansible/host_vars/h${n}.yml`, VARS)],
    ['group_vars/', numbered(400, (n) => `ansible/group_vars/g${n}.yml`, VARS)],
    ['vars/', numbered(400, (n) => `ansible/a/vars/v${n}.yml`, VARS)],
  ])('400 files in %s neither hide a play nor stand for one', (_what, variables) => {
    expect(detects(variables)).toBe(false);
    expect(detects({ ...variables, 'ansible/playbooks/web.yml': PLAY, 'ansible/z/play/web.yml': PLAY })).toBe(true);
    expect(detects({ ...variables, 'ansible/z/play/web.yml': PLAY })).toBe(true);
  });
});

describe('ansible folders for tasks and for copied files, outside a role', () => {
  readsAs([
    ['tasks', 'tasks/templates/install.yml', TASKS],
    ['tasks', 'playbooks/tasks/files/install.yml', TASKS],
    ['handlers', 'handlers/templates/restart.yml', TASKS],
    ['none', 'templates/tasks.yml', TASKS],
    ['none', 'files/tasks/main.yml', TASKS],
    ['none', 'templates/handlers/main.yml', TASKS],
    ['none', 'roles/web/files/vars/main.yml', VARS],
  ]);

  it.each<[string, ProjectFiles]>([
    ['variables a role copies', { 'roles/web/files/vars/main.yml': VARS }],
    ['a copied ansible.cfg', { 'files/ansible.cfg': '[defaults]\n', 'files/notes.yml': PLAIN }],
    ['a copied ansible.cfg above YAML', { 'app/templates/ansible.cfg': '[defaults]\n', 'app/templates/conf/notes.yml': PLAIN }],
    ['a copied galaxy.yml', { 'files/galaxy.yml': 'namespace: acme\nname: web\nversion: 1.0.0\n' }],
  ])('does not find a project by %s', (_what, files) => {
    expect(detects(files)).toBe(false);
  });
});

describe('ansible plays and lists of servers', () => {
  const servers = [
    '- name: db1\n  hosts: a.example.com\n  port: 5432\n  user: app\n  timeout: 30\n',
    '- name: db1\n  hosts: a.example.com\n  port: 5432\n',
    '- hosts: a.example.com\n  user: app\n',
    '- { name: db1, hosts: a.example.com, timeout: 30 }\n',
  ];
  readsAs([
    ...servers.map((text): Reading => ['none', 'servers.yml', text]),
    ['playbook', 'site.yml', '- hosts: all\n'],
    ['playbook', 'site.yml', '- name: x\n  hosts: web\n'],
    ['playbook', 'site.yml', '- hosts: web\n  become: true\n'],
    ['playbook', 'site.yml', '- hosts: all\n  user: deploy\n  roles: [web]\n'],
    ['playbook', 'site.yml', '- hosts: all\n  port: 2222\n  timeout: 30\n  tasks: []\n'],
  ]);

  it.each(servers)('does not find a project by %j', (text) => {
    expect(detects({ 'site.yml': text })).toBe(false);
  });
});

describe('ansible roles kept as top-level folders', () => {
  it.each<[string, ProjectFiles]>([
    ['tasks', { 'nginx/tasks/main.yml': TASKS }],
    ['handlers, in .yaml', { 'nginx/handlers/main.yaml': '- name: restart web\n  house_module: web\n  become: true\n' }],
    ['meta', { 'nginx/meta/main.yml': ROLE_META }],
  ])('finds a project by a role\'s %s', (_what, files) => {
    expect(detects(files)).toBe(true);
  });

  it.each<[string, ProjectFiles]>([
    ['CI steps', { 'build/tasks/main.yml': CI_TASKS }],
    ['a task runner\'s mapping', { 'build/tasks/main.yml': "version: '3'\ntasks:\n  build:\n    cmds:\n      - make\n" }],
    // These words are a module's and another tool's: enough in a folder for
    // tasks of a project known to be Ansible's, not to make it one.
    ['steps with a script', { 'build/tasks/main.yml': '- name: Build\n  script: make\n' }],
    ['steps that wait', { 'build/tasks/main.yml': '- name: Database\n  wait_for: 30s\n' }],
    ['metadata without galaxy_info', { 'build/meta/main.yml': 'title: Build\ndependencies: []\n' }],
  ])('does not find one by %s', (_what, files) => {
    expect(detects(files)).toBe(false);
  });
});

describe('ansible modules named like another tool\'s keys', () => {
  const METRICS = '- name: errors\n  group_by: host\n- name: latency\n  group_by: region\n';
  const WAITS = '- name: database\n  wait_for: 30s\n';
  readsAs([
    ['none', 'monitoring/metrics.yml', METRICS],
    ['none', 'monitoring/checks.yml', WAITS],
    ['tasks', 'tasks/metrics.yml', METRICS],
    ['tasks', 'tasks/checks.yml', WAITS],
    ['handlers', 'handlers/checks.yml', WAITS],
  ]);
});

describe('ansible keywords of older versions', () => {
  readsAs([
    ['tasks', 'roles/web/tasks/main.yml', '- name: Look\n  command: uptime\n  always_run: true\n'],
    ['tasks', 'roles/web/tasks/main.yml', '- name: Look\n  command: uptime\n  su: true\n  su_user: root\n'],
    ['playbook', 'site.yml', '- hosts: all\n  su: true\n  su_user: root\n  roles: [web]\n'],
    // A key Ansible never had still makes it another tool's.
    ['none', 'roles/web/tasks/main.yml', '- name: Look\n  command: uptime\n  image: golang\n'],
    ['none', 'site.yml', '- hosts: all\n  image: golang\n  roles: [web]\n'],
  ]);
});

describe('ansible items that merge another', () => {
  const FULL = '- &base\n  name: First\n  command: uptime\n';
  const MERGED = '- <<: *base\n  name: Second\n- <<: *base\n  name: Third\n';
  readsAs([
    ['tasks', 'roles/web/tasks/main.yml', FULL + MERGED],
    ['tasks', 'tasks/look.yml', FULL + MERGED],
    ['tasks', 'roles/web/tasks/main.yml', `${FULL}- { <<: *base, name: Second }\n`],
    ['none', 'roles/web/tasks/main.yml', MERGED],
    ['none', 'tasks/look.yml', MERGED],
    // A module of its own makes the item a task; one that is no task still counts against.
    ['tasks', 'roles/web/tasks/main.yml', '- <<: *base\n  command: uptime\n'],
    ['none', 'tasks/test.yml', CI_TASKS + MERGED],
  ]);
});

describe('an ansible.cfg above the YAML of its project', () => {
  it('is found when all the YAML is in subfolders', () => {
    expect(detects({ 'ansible/ansible.cfg': '[defaults]\n', 'ansible/inventory/hosts.yml': PLAIN })).toBe(true);
    expect(detects({ 'infra/ansible.cfg': '[defaults]\n', 'infra/inventory/prod/hosts.yml': PLAIN })).toBe(true);
  });

  it('is not looked for where there is no YAML below', () => {
    expect(detects({ 'vendor/tool/ansible.cfg': '[defaults]\n', 'vendor/other/notes.yml': PLAIN })).toBe(false);
  });

  /** The paths whose existence detection asks for. */
  function probes(files: ProjectFiles): { detected: boolean; probed: string[] } {
    const probed = new Set<string>();
    const context = detectionContext(files);
    const detected = ansibleResolver.detect({
      ...context,
      fileExists: (f) => {
        probed.add(f);
        return context.fileExists(f);
      },
    });
    return { detected, probed: [...probed].sort() };
  }

  it('costs a bounded number of probes, however many folders there are', () => {
    const among = (count: number) => probes(numbered(count, (n) => `config/g${n}/a/b/item.yml`, PLAIN)).probed.length;
    const few = among(1_000);
    expect(few).toBeLessThan(1_000);
    expect(among(2_000)).toBeLessThanOrEqual(few);
  });

  it('is looked for in the same folders whichever file of a folder is listed first', () => {
    // Every folder has a file named as playbooks often are, and one that is not.
    const likely = Object.entries(numbered(300, (n) => `config/g${n}/deploy.yml`, PLAIN));
    const plain = Object.entries(numbered(300, (n) => `config/g${n}/item.yml`, PLAIN));
    const half = [...likely.slice(150), ...plain, ...likely.slice(0, 150)];
    for (const cfg of [{}, { 'config/g0050/ansible.cfg': '[defaults]\n' }]) {
      const outcomes = [[...likely, ...plain], [...plain, ...likely], half]
        .map((files) => JSON.stringify(probes({ ...Object.fromEntries(files), ...cfg })));
      expect(new Set(outcomes).size).toBe(1);
    }
  });
});

describe('ansible items in less common YAML', () => {
  readsAs([
    // One item over several lines, as JSON is written.
    ['playbook', 'site.yml', '- {\n    "name": "Web",\n    "hosts":"all",\n    "roles":["web"]\n  }\n'],
    ['playbook', 'site.yml', '- {"hosts":"all","roles":["web"]}\n'],
    ['tasks', 'roles/web/tasks/main.yml', '- {\n    "name":"Say it",\n    "debug":{"msg":"a } b"}\n  }\n- {\n    "name":"Again",\n    "debug":{"msg":"c"}\n  }\n'],
    ['none', 'roles/web/tasks/main.yml', '- {\n    "name":"Tests",\n    "image":"golang",\n    "debug":{"msg":"x"}\n  }\n'],
    // The apostrophe opens no quote.
    ['playbook', 'site.yml', "- { name: Don't stop, hosts: all, roles: [web] }\n"],
    ['handlers', 'roles/web/handlers/main.yml', "- { name: restart the site's cache, service: { name: web } }\n"],
    // An anchor alone on the dash's line.
    ['playbook', 'site.yml', '- &web\n  hosts: all\n  roles: [web]\n'],
    ['tasks', 'tasks/setup.yml', '- &first\n  name: Look\n  command: uptime\n'],
  ]);
});

describe('ansible items that do one thing', () => {
  readsAs([
    // No module takes a list; CI steps do.
    ['none', 'tasks/test.yml', '- name: Unit tests\n  script:\n    - make test\n'],
    ['none', 'tasks/test.yml', '- name: Unit tests\n  script:\n  - make test\n'],
    ['none', 'tasks/test.yml', '- name: Unit tests\n  script: [make test]\n'],
    ['tasks', 'tasks/test.yml', '- name: Unit tests\n  script: test.sh\n'],
    // An action or a block beside a module.
    ['none', 'roles/web/tasks/main.yml', '- name: Two\n  action: copy src=a dest=b\n  command: uptime\n'],
    ['none', 'roles/web/tasks/main.yml', '- name: Two\n  block:\n    - command: uptime\n  command: uptime\n'],
    ['tasks', 'roles/web/tasks/main.yml', '- name: One\n  action: copy src=a dest=b\n'],
    // Web servers listen too.
    ['none', 'handlers/sites.yml', '- name: web\n  root: /srv/web\n  listen: 80\n'],
    ['none', 'tasks/sites.yml', '- name: web\n  root: /srv/web\n  listen: 80\n'],
    ['handlers', 'handlers/web.yml', '- name: restart web\n  service: name=web\n  listen: web changed\n'],
  ]);
});

describe('ansible includes with longer names and templated paths', () => {
  readsAs([
    ['playbook', 'site.yml', '- ansible.builtin.include: web.yml\n'],
    ['playbook', 'site.yml', '- include: "{{ env }}/web.yml"\n'],
    ['playbook', 'site.yml', "- include: '{{ env }}.yml'\n- include: db.yml\n"],
    ['tasks', 'tasks/all.yml', '- ansible.builtin.include: web.yml\n'],
    ['none', 'site.yml', '- include: "{{ env }}"\n'],
  ]);
});

describe('ansible detection that stops inside a word', () => {
  // `tasks:count` is one key, and `tasks:` its first half; so is a value's
  // first half another value.
  it.each([
    '- hosts: [a.example.com]\n  tasks:count: 1\n',
    '- { hosts: [a.example.com], tasks:count: 1 }\n',
    '- name: a\n  import_playbook:count: 1\n',
    '- name: a\n  import_playbook: [web.yml]\n',
    // Cut before its value, the key says nothing yet.
    '- name: a\n  import_playbook:\n    - web.yml\n',
  ])('does not take half a key or a value for a whole one: %j', (item) => {
    const list = item.repeat(Math.ceil(1_000_000 / item.length));
    const detectedAt: number[] = [];
    for (let shift = 0; shift < item.length; shift++) {
      if (detects({ 'site.yml': `#${'x'.repeat(shift)}\n${list}` })) detectedAt.push(shift);
    }
    expect(detectedAt).toEqual([]);
  });
});

describe('roles kept in a folder of any name', () => {
  it('are detected below the first level too', () => {
    expect(detects({ 'infra/ansible-roles/nginx/tasks/main.yml': TASKS })).toBe(true);
    expect(detects({ 'shared/nginx/meta/main.yml': ROLE_META })).toBe(true);
    // The same places, held by another tool.
    expect(detects({ 'ci/build/tasks/main.yml': '- name: compile\n  image: golang\n  script: make\n' })).toBe(false);
  });
});

describe('rules that came with the second review', () => {
  it('a merge key is no second sign for a dotted name', () => {
    expect(classify('config/settings.yml', '- <<: *base\n  spring.datasource.url: x\n')).toBe('none');
    expect(classify('config/deploy.yml', '- name: Deploy\n  acme.web.deploy:\n    port: 80\n')).toBe('tasks');
  });

  it.each(['connection: local', 'environment: { A: b }', 'order: sorted', 'serial: 1', 'strategy: free', 'tags: [web]', 'throttle: 2'])(
    'one host with only "%s" is no play, and is one with tasks', (line) => {
      expect(classify('servers.yml', `- hosts: web\n  ${line}\n`)).toBe('none');
      expect(classify('servers.yml', `- hosts: web\n  ${line}\n  tasks: []\n`)).toBe('playbook');
    });

  it('takes the other keywords Ansible has removed', () => {
    expect(classify('site.yml', '- hosts: all\n  accelerate: true\n  sudo_pass: dummy\n  tasks: []\n')).toBe('playbook');
    expect(classify('roles/web/tasks/main.yml', '- name: Check\n  command: "true"\n  only_if: is_set\n')).toBe('tasks');
  });

  it('takes a root ansible.cfg at its word when all the YAML is copied content', () => {
    expect(detects({ 'ansible.cfg': '[defaults]\n', 'templates/app.yml': PLAIN })).toBe(true);
    expect(detects({ 'templates/app.yml': PLAIN })).toBe(false);
  });

  it('wants galaxy_info in a root meta/main.yml, since other tools list dependencies', () => {
    expect(detects({ 'meta/main.yml': 'dependencies:\n  - common\n' })).toBe(false);
    expect(detects({ 'meta/main.yml': ROLE_META })).toBe(true);
  });
});

// What a third review found misread.

describe('ansible items with a key no Ansible key looks like', () => {
  const KEYS = ['tls/secret', 'secret name', '$ref', '@type', 'clé'];

  it.each(KEYS)('"%s" makes the item another tool\'s', (key) => {
    const servers = [
      `- name: eu\n  hosts: a.example.com\n  ${key}: x\n`,
      `- { name: eu, hosts: a.example.com, ${key}: x }\n`,
    ];
    for (const text of servers) {
      expect(classify('servers.yml', text), text).toBe('none');
      expect(detects({ 'site.yml': text }), text).toBe(false);
    }
    // `@` starts no YAML key: reading stops there, and a role's task cut short counts by what was read.
    const inRole = key === '@type' ? 'tasks' : 'none';
    expect(classify('roles/web/tasks/main.yml', `- name: Look\n  command: uptime\n  ${key}: x\n`)).toBe(inRole);
  });

  // The same words where they are no key of the item.
  readsAs([
    ['playbook', 'site.yml', '- name: eu\n  # tls/secret: x\n  hosts: web\n'],
    // No YAML, so Ansible refuses the file.
    ['none', 'site.yml', '- name: eu\n    tls/secret: x\n  hosts: web\n'],
    ['playbook', 'site.yml', '- name: "eu\n  tls/secret: x"\n  hosts: web\n'],
    ['playbook', 'site.yml', '- hosts: web\n  vars:\n    tls/secret: x\n'],
    ['playbook', 'site.yml', '- { hosts: web, vars: { tls/secret: x } }\n'],
  ]);
});

describe('ansible includes and what is beside their path', () => {
  readsAs([
    // Quotes inside a quoted path.
    ['playbook', 'site.yml', `- include: "{{ env | default('prod') }}/web.yml"\n`],
    ['playbook', 'site.yml', `- include: '{{ env | default("prod") }}/web.yml'\n`],
    ['playbook', 'site.yml', '- include: "{{ env | default(\\"prod\\") }}/web.yml"\n'],
    ['playbook', 'site.yml', "- include: '{{ env | default(''prod'') }}/web.yml'\n"],
    ['none', 'site.yml', `- include: "{{ env | default('web.yml') }}"\n`],
    ['none', 'site.yml', `- include: "{{ env | default('prod') }}/web"\n`],
    // A comment, or the next value, is not the path.
    ['none', 'matrix.yml', '- include: ubuntu-latest  # see ci.yml\n'],
    ['none', 'matrix.yml', '- { include: ubuntu, name: ci.yml }\n'],
    ['none', 'matrix.yml', '- include: "ubuntu"  # see "ci.yml"\n'],
    ['playbook', 'site.yml', '- include: web.yml  # the site\n'],
    ['playbook', 'site.yml', '- { include: web.yml, name: Web }\n'],
    ['playbook', 'site.yml', '- include: web.yml tags=web\n'],
  ]);
});

describe('ansible detection by a file called galaxy.yml', () => {
  it.each(['galaxy.yml', 'playbooks/galaxy.yaml'])('finds the play in %s', (file) => {
    expect(detects({ [file]: PLAY })).toBe(true);
  });

  it('still finds a collection, and not a Galaxy server', () => {
    expect(detects({ 'galaxy.yml': 'namespace: acme\nname: web\n' })).toBe(true);
    expect(detects({ 'collections/web/galaxy.yml': 'namespace: acme\nname: web\n' })).toBe(true);
    expect(detects({ 'galaxy.yml': 'gravity:\n  port: 8080\ngalaxy:\n  brand: example\n' })).toBe(false);
  });
});

describe('ansible detection and the files at the root', () => {
  it('finds a play in a root file of any name behind 200 nested deploy.yml files', () => {
    const services = numbered(200, (n) => `services/s${n}/deploy.yml`, PLAIN);
    expect(detects({ ...services, 'web.yml': PLAY })).toBe(true);
    expect(detects(services)).toBe(false);
  });

  it.each(['infra/ansible/web.yml', 'infra/playbooks/web.yml'])('finds %s behind 400 root files', (file) => {
    const root = numbered(400, (n) => `a${n}.yml`, PLAIN);
    expect(detects({ ...root, [file]: PLAY })).toBe(true);
    expect(detects(root)).toBe(false);
  });
});

describe('ansible values that go on in the column of their key', () => {
  readsAs([
    ['playbook', 'site.yml', '- hosts: all\n  vars: {\n  app_port: 80,\n  }\n  roles: [web]\n'],
    ['playbook', 'site.yml', '- hosts: all\n  vars: {\n  note: "a } b",\n  app_port: 80\n  }\n  roles: [web]\n'],
    ['playbook', 'site.yml', '- hosts: all\n  roles: [\n  role: web,\n  role: db\n  ]\n'],
    ['playbook', 'site.yml', '- name: "Web\n  servers: all"\n  hosts: all\n  roles: [web]\n'],
    ['playbook', 'site.yml', "- name: 'Web''s\n  servers: all'\n  hosts: all\n  roles: [web]\n"],
    ['tasks', 'roles/web/tasks/main.yml', '- name: Set\n  set_fact: {\n  app_port: 80,\n  app_name: web\n  }\n'],
    // What follows the value is a key again.
    ['none', 'site.yml', '- hosts: all\n  vars: {\n  app_port: 80\n  }\n  image: golang\n  roles: [web]\n'],
    // A quote inside a word opens nothing.
    ['none', 'site.yml', "- name: The site's servers\n  hosts: all\n  image: golang\n  roles: [web]\n"],
  ]);

  it('are not read as keys where detection stops inside them', () => {
    const item = '- hosts: [a.example.com]\n  vars: {\n  tasks: x,\n  }\n  secretName: x\n';
    const list = item.repeat(Math.ceil(1_000_000 / item.length));
    const detectedAt: number[] = [];
    for (let shift = 0; shift < item.length; shift++) {
      if (detects({ 'site.yml': `#${'x'.repeat(shift)}\n${list}` })) detectedAt.push(shift);
    }
    expect(detectedAt).toEqual([]);
  });

  // Looking for the end of each from its start would take minutes.
  it.each<[string, string]>([
    ['{', '- a: {\n'],
    ['[', '- a: [\n'],
    ['{ in one item', '  a: {\n'],
    ['a list item', '- {\n'],
  ])('cost little and do not throw when they never close: %s', (_what, line) => {
    const text = `- name: x\n${line.repeat(40_000)}`;
    const start = performance.now();
    expect(() => classify('site.yml', text)).not.toThrow();
    expect(performance.now() - start).toBeLessThan(2_000);
  });
});

describe('ansible modules beside a keyword only a task has', () => {
  const CERTAIN: Array<[string, string]> = [
    ['template and notify', '- name: Write the site\n  template:\n    src: a.j2\n    dest: /etc/a\n  notify: restart web\n'],
    ['copy and loop', '- name: Copy them\n  copy:\n    src: "{{ item }}"\n    dest: /etc\n  loop: [a, b]\n'],
    ['command and no_log', '- name: Log in\n  command: login\n  no_log: true\n'],
  ];
  it.each(CERTAIN)('are certain evidence: %s', (_what, text) => {
    expect(detects({ 'nginx/tasks/main.yml': text })).toBe(true);
    expect(detects({ 'nginx/handlers/main.yml': text })).toBe(true);
    expect(classify('deploy-steps.yml', text)).toBe('tasks');
  });

  it.each<[string, string]>([
    ['script with name and when', '- name: Build\n  script: make\n  when: always\n'],
    ['wait_for with name and when', '- name: Database\n  wait_for: 30s\n  when: always\n'],
    ['the two in different items', '- name: Build\n  script: make\n- name: Each\n  house_step: x\n  loop: a\n'],
  ])('are not, when it is %s', (_what, text) => {
    expect(detects({ 'build/tasks/main.yml': text })).toBe(false);
    expect(classify('build-steps.yml', text)).toBe('none');
  });
});

describe('known limits of ansible file classification', () => {
  // `roles/<group>/templates/tasks/x.yml` and a template kept in
  // `roles/<role>/templates/tasks/x.yml` are one path. Only a `main` file is
  // taken for the role's: Ansible loads it by that name.
  it.each(['templates', 'files'])('limit: of a grouped role named %s, only the main task file is read', (role) => {
    expect(classify(`roles/common/${role}/tasks/main.yml`, TASKS)).toBe('tasks');
    expect(classify(`roles/common/${role}/tasks/install.yml`, TASKS)).toBe('none');
  });
});

describe('a root playbook of any name beside many files under an ansible folder', () => {
  it('is found, and so is a play among them beside many root files', () => {
    const files: Record<string, string> = { 'web.yml': PLAY };
    for (let i = 0; i < 600; i++) files[`ansible/data${i}/notes.yml`] = PLAIN;
    expect(detects(files)).toBe(true);
    delete files['web.yml'];
    for (let i = 0; i < 600; i++) files[`note${i}.yml`] = PLAIN;
    expect(detects(files)).toBe(false);
    files['ansible/web.yml'] = PLAY;
    expect(detects(files)).toBe(true);
  });
});

describe('values inside an item that go on in its own column', () => {
  it.each<[string, string]>([
    ['a nested bracket closed there', '- hosts: all\n  vars:\n    a: {\n      b: 1\n  }\n  tasks: []\n'],
    ['a nested quoted text', '- hosts: all\n  vars:\n    a: "x\n  more words"\n  tasks: []\n'],
    ['a value that starts below its key', '- hosts: all\n  vars:\n    {\n  app_port: 80\n  }\n  tasks: []\n'],
  ])('are no keys of the play: %s', (_what, content) => {
    expect(classify('site.yml', content)).toBe('playbook');
  });

  it('an import_playbook beside a key Ansible cannot have is not a playbook', () => {
    expect(classify('all.yml', '- import_playbook: web.yml\n  tls/secret: x\n')).toBe('none');
    expect(classify('all.yml', '- import_playbook: web.yml\n  tags: [web]\n')).toBe('playbook');
  });

  it('an open quote takes the items after it, as it does for Ansible', () => {
    expect(classify('roles/web/tasks/main.yml', `- name: "open\n  command: a\n${TASKS.slice(4)}`)).toBe('none');
  });
});

describe('what the review of the last fixes found', () => {
  it.each<[string, string]>([
    ['users', '- name: bob\n  user: bob\n  sudo: true\n'],
    ['alerts', '- service: web\n  notify: ops\n'],
    ['groups', '- group: admins\n  loop: false\n'],
  ])('a list of %s is no tasks file where no folder says so', (what, content) => {
    expect(classify(`data/${what}.yml`, content)).toBe('none');
    expect(detects({ [`app/tasks/main.yml`]: content })).toBe(false);
    // In a role the same words are a module and a keyword.
    expect(classify('roles/web/tasks/main.yml', content)).toBe('tasks');
  });

  it('an anchor that touches a comma does not take it', () => {
    expect(classify('site.yml', '- {name: &x, hosts: all, roles: [web]}\n')).toBe('playbook');
    expect(classify('site.yml', '- {name: &x, tls/secret: x, hosts: all}\n')).toBe('none');
  });

  // libyaml, which Ansible uses when it is there, reads this; PyYAML's own parser does not.
  it('nor does a tag that touches a comma', () => {
    expect(classify('site.yml', '- {name: !x, hosts: all, roles: [web]}\n')).toBe('playbook');
  });

  it('files at the root and under ansible folders leave reads for the others', () => {
    const files: Record<string, string> = { 'deploy/site.yml': PLAY };
    for (let i = 0; i < 300; i++) files[`note${i}.yml`] = PLAIN;
    for (let i = 0; i < 300; i++) files[`docs/ansible/note${i}.yml`] = PLAIN;
    expect(detects(files)).toBe(true);
  });

  it.each<[string, string]>([
    ['a nested bracket whose entries are in the column of the item', '- hosts: all\n  vars:\n    a: {\n  b: 1\n  }\n  tasks: []\n'],
    ['a nested quoted text, with a comment after it', '- hosts: all\n  vars:\n    a: "x\n  more words" # note: y\n  tasks: []\n'],
    ['a nested quoted text that looks like a key', '- hosts: all\n  vars:\n    a: "x\n  tls/secret: y"\n  tasks: []\n'],
  ])('is still a play: %s', (_what, content) => {
    expect(classify('site.yml', content)).toBe('playbook');
  });
});

describe('a file read through the YAML scanner', () => {
  readsAs([
    ['playbook', 'site.yml', '[{hosts: all, roles: [web]}]\n'],
    ['vars', 'group_vars/all.yml', '{app_port: 80}\n'],
    ['vars', 'group_vars/all.yml', '{}\n'],
    // What stands before a line that cannot be read counts, if it says enough alone.
    ['playbook', 'site.yml', '- hosts: all\n  roles: [web]\n- ] x\n'],
    ['none', 'site.yml', '- hosts: all\n- ] x\n'],
    ['none', 'site.yml', '- {{ x }}\n- hosts: all\n  roles: [web]\n'],
    ['none', 'templates.yml', '{{- if .Values.x }}\n---\n- hosts: all\n  roles: [web]\n'],
    ['none', 'all.yml', '- import_playbook: web.yml\n  foo-bar: x\n'],
  ]);

  it('is given to extraction with its tree', () => {
    const file = readAnsibleFile('site.yml', PLAY);
    expect(file).toMatchObject({ path: 'site.yml', content: PLAY, kind: 'playbook' });
    expect(file?.scan.documents).toHaveLength(1);
    expect(readAnsibleFile('site.yml', PLAIN)).toBeNull();
  });
});

describe('a file that is read in part', () => {
  const BAD = '  ] x\n';

  readsAs([
    // The next marker ends a document, whether or not anything after it can be read.
    ['playbook', 'site.yml', `- hosts: all\n  become: true\n---\n${BAD}`],
    ['playbook', 'site.yml', '- hosts: all\n  become: true\n---\n'],
    ['tasks', 'roles/web/tasks/main.yml', `- name: Look\n  command: uptime\n---\n${BAD}`],
    // In a role, what was read of its one task is enough.
    ['tasks', 'roles/web/tasks/main.yml', '- name: Set\n  set_fact:\n    ? a\n    : b\n'],
    ['handlers', 'roles/web/handlers/main.yml', `- name: Restart\n  service:\n${BAD}`],
    ['none', 'roles/web/tasks/main.yml', `- name: Look\n${BAD}`],
    // A template between its two keys hides no Kubernetes manifest.
    ['none', 'charts/defaults/deploy.yaml', 'apiVersion: apps/v1\n{{- if .Values.x }}\nkind: Deployment\n{{- end }}\n'],
    ['none', 'charts/defaults/deploy.yaml', 'kind: Deployment\n{{- if .Values.x }}\napiVersion: apps/v1\n{{- end }}\n'],
    ['vars', 'group_vars/all.yml', 'kind: small\napp_port: 80\n'],
    ['vars', 'group_vars/all.yml', `app_port: 80\n${BAD}`],
    ['none', 'group_vars/all.yml', 'kind: small\n] x\n'],
    ['playbook', 'site.yml', `- hosts: all\n...\n${BAD}`],
    ['playbook', 'site.yml', `- hosts: all\r\n---\r\n${BAD}`],
    // Includes alone make a playbook only when they are all there is.
    ['none', 'ci/matrix.yml', `- include: common.yml\n- image: golang\n${BAD}`],
    ['none', 'ci/matrix.yml', `- include: common.yml\n${BAD}`],
  ]);

  // Known limits: Ansible reads these.
  it('is missed when a play says too little before a form the scanner refuses', () => {
    expect(classify('site.yml', '- hosts: all\n  environment:\n    ? A\n    : b\n  tasks: []\n')).toBe('none');
  });

  it('is missed by detection when its only play is in braces and longer than what is read', () => {
    const tasks = Array.from({ length: 3000 }, (_, i) => `{"name": "Task ${i}", "command": "true"}`).join(',\n');
    const content = `- {"hosts": "all", "tasks": [\n${tasks}\n]}\n`;
    expect(content.length).toBeGreaterThan(64 * 1024);
    expect(detects({ 'site.yml': content })).toBe(false);
    expect(classify('site.yml', content)).toBe('playbook');
  });
});

describe('modules named by words of ordinary data', () => {
  it.each<[string, string]>([
    ['a mapping of arguments', '- name: Enable site\n  file:\n    src: a\n    state: link\n  notify: restart nginx\n'],
    ['arguments on one line', '- name: Restart\n  service: name=nginx state=restarted\n  notify: reload\n'],
  ])('are certain evidence with %s', (_what, content) => {
    expect(detects({ 'nginx/tasks/main.yml': content })).toBe(true);
    expect(classify('deploy-steps.yml', content)).toBe('tasks');
  });
});

describe('a command that sets a variable', () => {
  it.each(['command', 'shell', 'script', 'raw'])('is no certain evidence under "%s"', (module) => {
    const content = `- name: build\n  ${module}: NODE_ENV=production npm run build\n  notify: ops\n`;
    expect(classify('ci/steps.yml', content)).toBe('none');
    expect(detects({ 'app/tasks/main.yml': content })).toBe(false);
    expect(classify('roles/web/tasks/main.yml', content)).toBe('tasks');
  });

  it('is certain evidence with an option of the module', () => {
    for (const option of ['chdir=/srv/app', 'creates=/srv/app/build', 'removes=/srv/app/old', 'executable=/bin/bash']) {
      expect(classify('ci/steps.yml', `- name: build\n  shell: make ${option}\n  notify: ops\n`), option).toBe('tasks');
    }
  });
});
