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
import { classify } from '../src/resolution/frameworks/ansible/classify';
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
