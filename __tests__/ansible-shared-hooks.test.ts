/**
 * What shared code does for Ansible, and must not do to anything else: other
 * languages never link to an Ansible node by its name, a reference to a target
 * that comes later links on sync, a flow query can hold a name of several words,
 * and a nearer role added later takes the references a farther one had.
 *
 * SCAFFOLDING. The modules that read plays, tasks and roles come in later
 * issues, so here each made-up file states its own nodes and references, and
 * `readStatedFiles` makes the Ansible resolver return them. The nodes come from
 * `ansibleNode` and the lookups go through `ansibleNodesNamed`, as the real
 * modules' will. Once plays, roles, includes and notify are read from the YAML
 * itself, delete `readStatedFiles` and every `states`: the texts are real
 * Ansible and say the same things.
 */

import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { DatabaseSync, StatementSync } from 'node:sqlite';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { CodeGraph } from '../src';
import { getDatabasePath } from '../src/db';
import { referenceNameTail } from '../src/db/reference-tail';
import { resolveNamedSymbolFlow, resolveNamedTokens } from '../src/graph/named-symbol-flow';
import { ToolHandler } from '../src/mcp/tools';
import { ansibleResolver } from '../src/resolution/frameworks/ansible';
import { ansibleNode, ansibleNodesNamed, type AnsibleNodeInput } from '../src/resolution/frameworks/ansible/nodes';
import {
  includeRef,
  moduleRef,
  notifyRef,
  parseAnsibleRef,
  playbookRef,
  roleEntryRef,
  roleRef,
} from '../src/resolution/frameworks/ansible/references';
import { kernelRouteCounts, resetKernelRouteCounts } from '../src/resolution/kernel-route';
import type { ResolutionContext, UnresolvedRef } from '../src/resolution/types';
import type { Node } from '../src/types';

const KERNEL_PATH = path.join(__dirname, '..', 'codegraph-kernel', 'prebuilds', `${process.platform}-${process.arch}`, 'codegraph-kernel.node');
const kernelBuilt = fs.existsSync(KERNEL_PATH);

// ---------------------------------------------------------------------------
// The scaffolding
// ---------------------------------------------------------------------------

interface Stated {
  kind: AnsibleNodeInput['kind'];
  name: string;
  /** What it calls, as the builders of `references.ts` write it. */
  calls?: string[];
}
interface AnsibleFile {
  text: string;
  states: Stated[];
}
/** Project-relative path → a code file's text, or an Ansible file. */
type Files = Record<string, string | AnsibleFile>;

/** The Ansible files of the project under test, by path. */
const statedFiles = new Map<string, AnsibleFile>();
/** The context the resolver was last given to resolve with. */
let lastContext: ResolutionContext | undefined;

/** The stated nodes of a file: a named one on the lines of its item, any other over the whole file. */
function nodesOf(filePath: string, wanted: (s: Stated) => boolean) {
  const file = statedFiles.get(filePath);
  const lines = file?.text.trimEnd().split('\n') ?? [];
  const stated = (file?.states ?? []).filter(wanted);
  const nodes = stated.map(({ kind, name }) => {
    const at = kind === 'function' ? lines.findIndex((l) => l.trim() === `- name: ${name}`) : -1;
    const next = lines.findIndex((l, i) => i > at && /^\s*- name: /.test(l));
    return ansibleNode({
      kind,
      name,
      filePath,
      startLine: at < 0 ? 1 : at + 1,
      endLine: at < 0 || next < 0 ? lines.length : next,
    });
  });
  const references = stated.flatMap(({ calls = [] }, i) =>
    calls.map((referenceName): UnresolvedRef => ({
      fromNodeId: nodes[i]!.id,
      referenceName,
      referenceKind: 'calls',
      line: nodes[i]!.startLine,
      column: 0,
      filePath,
      language: 'yaml',
    })));
  return { nodes, references };
}

const isRole = (s: Stated): boolean => s.kind === 'component';
const stem = (file: string): string => path.posix.basename(file).replace(/\.ya?ml$/, '');

/** The node a reference means, by the plain rules these tests need. */
function targetOf(ref: UnresolvedRef, context: ResolutionContext): Node | undefined {
  const target = parseAnsibleRef(ref.referenceName);
  const named = (name: string, kind: Node['kind']) => ansibleNodesNamed(name, context).filter((n) => n.kind === kind);
  switch (target?.kind) {
    case 'role': {
      // The role under the `roles/` folder nearest above the file.
      const distance = (n: Node): number => {
        const above = n.filePath.slice(0, n.filePath.lastIndexOf('roles/'));
        return ref.filePath.startsWith(above) ? ref.filePath.length - above.length : Infinity;
      };
      return named(path.posix.basename(target.name), 'component')
        .filter((n) => distance(n) < Infinity)
        .sort((a, b) => distance(a) - distance(b))[0];
    }
    case 'role-entry':
      return named(stem(target.file), 'function').find((n) => n.filePath.includes(`roles/${target.role}/${target.folder}/`));
    case 'include':
    case 'playbook':
      return named(stem(target.path), 'function').find((n) => n.filePath.replace(/\.ya?ml$/, '').endsWith(target.path.replace(/\.ya?ml$/, '')));
    case 'notify':
      return named(target.name, 'function')[0];
    case 'module': {
      const file = context.getAllFiles().find((f) => f.endsWith(`/${target.name.split('.').pop()}.py`));
      return file ? context.getNodesInFile(file).find((n) => n.kind === 'file') : undefined;
    }
    default:
      return undefined;
  }
}

function readStatedFiles(): void {
  vi.spyOn(ansibleResolver, 'extract').mockImplementation((filePath) => nodesOf(filePath, (s) => !isRole(s)));
  vi.spyOn(ansibleResolver, 'crossFileNodes').mockImplementation((context) => {
    const perFile = context.getAllFiles().map((file) => nodesOf(file, isRole));
    return {
      kind: 'component',
      owns: (n) => n.kind === 'component' && n.language === 'yaml' && /(^|\/)roles\//.test(n.filePath),
      nodes: perFile.flatMap((f) => f.nodes),
      references: perFile.flatMap((f) => f.references),
    };
  });
  vi.spyOn(ansibleResolver, 'resolve').mockImplementation((ref, context) => {
    lastContext = context;
    const target = targetOf(ref, context);
    return target ? { original: ref, targetNodeId: target.id, confidence: 0.95, resolvedBy: 'framework' } : null;
  });
}

// ---------------------------------------------------------------------------
// A project on disk
// ---------------------------------------------------------------------------

const roots: string[] = [];
const open: CodeGraph[] = [];

function write(root: string, files: Files): void {
  for (const [file, content] of Object.entries(files)) {
    const full = path.join(root, ...file.split('/'));
    fs.mkdirSync(path.dirname(full), { recursive: true });
    fs.writeFileSync(full, typeof content === 'string' ? content : content.text);
    if (typeof content !== 'string') statedFiles.set(file, content);
  }
}

async function index(files: Files): Promise<{ root: string; cg: CodeGraph }> {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'codegraph-ansible-hooks-'));
  roots.push(root);
  statedFiles.clear();
  write(root, files);
  const cg = await CodeGraph.init(root, { index: true });
  open.push(cg);
  return { root, cg };
}

function rows<T>(root: string, sql: string): T[] {
  const db = new DatabaseSync(getDatabasePath(root), { readOnly: true });
  try {
    return db.prepare(sql).all() as T[];
  } finally {
    db.close();
  }
}

interface EdgeRow { id: number; sourceFile: string; targetFile: string; text: string }

/** Every edge but `contains`, as `file::name -kind-> file::name`, sorted. */
function edges(root: string): EdgeRow[] {
  return rows<EdgeRow>(root, `
    SELECT e.id AS id, s.file_path AS sourceFile, t.file_path AS targetFile,
           s.file_path || '::' || s.name || ' -' || e.kind || '-> ' || t.file_path || '::' || t.name AS text
    FROM edges e JOIN nodes s ON s.id = e.source JOIN nodes t ON t.id = e.target
    WHERE e.kind != 'contains' ORDER BY text`);
}
const isYaml = (file: string): boolean => /\.ya?ml$/.test(file);
/** The edges between code files only. */
const codeEdges = (root: string): string[] =>
  edges(root).filter((e) => !isYaml(e.sourceFile) && !isYaml(e.targetFile)).map((e) => e.text);
/** The edges Ansible files make. */
const ansibleEdges = (root: string): string[] => edges(root).filter((e) => isYaml(e.sourceFile)).map((e) => e.text);

beforeEach(() => {
  readStatedFiles();
});

afterEach(() => {
  vi.restoreAllMocks();
  statedFiles.clear();
  lastContext = undefined;
  for (const cg of open.splice(0)) cg.close();
  for (const root of roots.splice(0)) fs.rmSync(root, { recursive: true, force: true });
});

const ansibleFile = (text: string, ...states: Stated[]): AnsibleFile => ({ text, states });
const run = (name: string, ...calls: string[]): Stated => ({ kind: 'function', name, calls });
const role = (name: string, ...calls: string[]): Stated => ({ kind: 'component', name, calls });

/** A role of one task. */
const roleTasks = (name: string, task: string): AnsibleFile =>
  ansibleFile(
    `---\n- name: ${task}\n  ansible.builtin.package:\n    name: curl\n`,
    role(name, roleEntryRef(name, 'tasks', 'main')), run('main'), run(task),
  );

// ---------------------------------------------------------------------------
// The three ways references are resolved
// ---------------------------------------------------------------------------

const MODES = [
  { mode: 'by default', env: {} },
  { mode: 'with CODEGRAPH_KERNEL=0', env: { CODEGRAPH_KERNEL: '0' } },
  { mode: 'with CODEGRAPH_KERNEL_RESOLVE=check', env: { CODEGRAPH_KERNEL_RESOLVE: 'check' } },
];

/** The suite in each mode; `check` needs a built kernel, and must have found the kernel in agreement. */
function inEachMode(name: string, suite: () => void): void {
  for (const { mode, env } of MODES) {
    const checks = 'CODEGRAPH_KERNEL_RESOLVE' in env;
    describe.runIf(kernelBuilt || !checks)(`${name}, ${mode}`, () => {
      const saved = { ...process.env };
      beforeEach(() => {
        delete process.env.CODEGRAPH_KERNEL;
        delete process.env.CODEGRAPH_KERNEL_RESOLVE;
        Object.assign(process.env, env);
        resetKernelRouteCounts();
      });
      afterEach(() => {
        for (const key of ['CODEGRAPH_KERNEL', 'CODEGRAPH_KERNEL_RESOLVE']) {
          if (saved[key] === undefined) delete process.env[key];
          else process.env[key] = saved[key];
        }
        if (checks) {
          const counts = Object.values(kernelRouteCounts());
          expect(counts.reduce((n, c) => n + c.differences, 0), 'answers the kernel gave differently').toBe(0);
        }
      });
      suite();
    });
  }
}

// ---------------------------------------------------------------------------
// 1. Hiding
// ---------------------------------------------------------------------------

/** Ansible nodes with names code uses too: a role `common`, a play `Web`, a handler `restart_nginx`. */
const NAMESAKES: Files = {
  'site.yml': ansibleFile(
    '---\n- name: Web\n  hosts: web\n  roles:\n    - common\n  handlers:\n    - name: restart_nginx\n      ansible.builtin.service:\n        name: nginx\n',
    run('Web', roleRef('common'), notifyRef('restart_nginx')), run('restart_nginx'),
  ),
  'roles/common/tasks/main.yml': roleTasks('common', 'Install curl'),
};

/** Code that uses the three names and defines none of them. */
const CALLERS: Record<string, Files> = {
  'a Python call': {
    'app/deploy.py': 'def deploy(run):\n    common()\n    restart_nginx()\n    Web()\n    run(restart_nginx)\n',
  },
  'a Go call': {
    'app/deploy.go': 'package app\n\nfunc Deploy() {\n\tcommon()\n\trestart_nginx()\n\tgo Web()\n}\n',
  },
  'a Ruby call': {
    'app/deploy.rb': 'def deploy\n  common()\n  restart_nginx\n  Web.new\nend\n',
  },
  'a JavaScript call': {
    'app/deploy.js': 'export function deploy(run) {\n  common();\n  restart_nginx();\n  new Web();\n  run(restart_nginx);\n}\n',
  },
  'a JSX tag': {
    'package.json': '{"dependencies":{"react":"18.0.0"}}',
    'app/page.jsx': 'export function Page() {\n  return <div><Web /></div>;\n}\n',
  },
  'a default import': {
    'app/entry.js': "import Web from './missing/Web';\nimport common from 'common';\n\nexport function start() {\n  common();\n  return Web();\n}\n",
  },
};

/** The same names, each language with definitions of its own, some imported and some found by name. */
const WITH_OWN: Files = {
  'package.json': '{"dependencies":{"react":"18.0.0"}}',
  'py/shared.py': 'def common():\n    pass\n\n\ndef restart_nginx():\n    pass\n',
  'py/deploy.py': 'from shared import common\n\n\ndef deploy():\n    common()\n    restart_nginx()\n',
  'go/shared.go': 'package app\n\nfunc common() {}\n\nfunc restart_nginx() {}\n',
  'go/deploy.go': 'package app\n\nfunc Deploy() {\n\tcommon()\n\trestart_nginx()\n}\n',
  'rb/shared.rb': 'def common\nend\n\nclass Web\nend\n',
  'rb/deploy.rb': 'def deploy\n  common()\n  Web.new\nend\n',
  'js/shared.js': 'export function restart_nginx() {}\nexport default function common() {}\n',
  'js/deploy.js': "import common from './shared';\n\nexport function deploy() {\n  common();\n  restart_nginx();\n}\n",
  'ui/Web.jsx': 'export default function Web() {\n  return <p>web</p>;\n}\n',
  'ui/Page.jsx': "import Web from './Web';\n\nexport function Page() {\n  return <Web />;\n}\n",
  'ui/Loose.jsx': 'export function Loose() {\n  return <div><Web /></div>;\n}\n',
};

/** A Drupal module and a Spring service: YAML nodes other resolvers look up by name and by kind. */
const OTHER_YAML: Files = {
  'shop/composer.json': '{"name":"drupal/shop","type":"drupal-module"}',
  'shop/shop.info.yml': 'name: Shop\ntype: module\n',
  'shop/shop.module': '<?php\n',
  'shop/shop.services.yml':
    "services:\n  shop.cart:\n    class: Drupal\\shop\\Cart\n    arguments: ['@shop.prices']\n  shop.prices:\n    class: Drupal\\shop\\Prices\n",
  'shop/src/Cart.php': '<?php\nnamespace Drupal\\shop;\nclass Cart {}\n',
  'shop/src/Prices.php': '<?php\nnamespace Drupal\\shop;\nclass Prices {}\n',
  'pom.xml': '<project><dependencies><dependency><groupId>org.springframework.boot</groupId></dependency></dependencies></project>\n',
  'src/main/resources/application.yml': 'app:\n  greeting: hello\n',
  'src/main/java/com/example/Greeter.java':
    'package com.example;\n\nimport org.springframework.beans.factory.annotation.Value;\n\npublic class Greeter {\n  @Value("${app.greeting}") private String greeting;\n}\n',
};

inEachMode('Ansible nodes are hidden from other languages', () => {
  it.each(Object.entries(CALLERS))('%s of the same name gets no edge to them', async (_what, code) => {
    const { root } = await index({ ...NAMESAKES, ...code });
    expect(rows<{ name: string }>(root, "SELECT name FROM nodes WHERE file_path = 'site.yml' ORDER BY name").map((n) => n.name))
      .toEqual(expect.arrayContaining(['Web', 'restart_nginx']));
    expect(edges(root).filter((e) => !isYaml(e.sourceFile) && isYaml(e.targetFile)).map((e) => e.text)).toEqual([]);
  });

  it('a name the code defines itself links to the code, exactly as without Ansible', async () => {
    const alone = codeEdges((await index(WITH_OWN)).root);
    expect(alone).toEqual(expect.arrayContaining([
      'py/deploy.py::deploy -calls-> py/shared.py::common',
      'py/deploy.py::deploy -calls-> py/shared.py::restart_nginx',
      'go/deploy.go::Deploy -calls-> go/shared.go::common',
      'go/deploy.go::Deploy -calls-> go/shared.go::restart_nginx',
      'rb/deploy.rb::deploy -calls-> rb/shared.rb::common',
      'rb/deploy.rb::deploy -instantiates-> rb/shared.rb::Web',
      'js/deploy.js::deploy -calls-> js/shared.js::common',
      'js/deploy.js::deploy -calls-> js/shared.js::restart_nginx',
      'ui/Page.jsx::Page -calls-> ui/Web.jsx::Web',
      'ui/Loose.jsx::Loose -calls-> ui/Web.jsx::Web',
    ]));
    const { root } = await index({ ...WITH_OWN, ...NAMESAKES });
    expect(codeEdges(root)).toEqual(alone);
    if (process.env.CODEGRAPH_KERNEL_RESOLVE === 'check') {
      const compared = Object.values(kernelRouteCounts()).reduce((n, c) => n + c.answered, 0);
      expect(compared, 'answers the kernel was compared on').toBeGreaterThan(0);
    }
    expect(edges(root).filter((e) => !isYaml(e.sourceFile) && isYaml(e.targetFile)).map((e) => e.text)).toEqual([]);
  });

  it('an Ansible name sends no reference to a resolver it would not have reached', async () => {
    // A crate's own name, called: Cargo's resolver would link it to the crate's file.
    const crate: Files = {
      'Cargo.toml': '[package]\nname = "shop"\nversion = "0.1.0"\n',
      'src/common.rs': 'pub fn helper() {}\n',
      'src/main.rs': 'fn main() {\n    common();\n}\n',
    };
    const alone = codeEdges((await index(crate)).root);
    expect(codeEdges((await index({ ...crate, ...NAMESAKES })).root)).toEqual(alone);
  });

  it('a role or handler a sync adds is not what an unlinked call was waiting for', async () => {
    const { root, cg } = await index({ ...CALLERS['a Python call'], ...CALLERS['a JSX tag'], 'ansible.cfg': '[defaults]\n', 'other.yml': '---\n- hosts: all\n  tasks: []\n' });
    write(root, NAMESAKES);
    await cg.sync();
    expect(ansibleEdges(root).length).toBeGreaterThan(0);
    expect(edges(root).filter((e) => !isYaml(e.sourceFile) && isYaml(e.targetFile)).map((e) => e.text)).toEqual([]);
  });

  it('the YAML nodes of Drupal and Spring stay visible to their resolvers', async () => {
    const { root } = await index({ ...OTHER_YAML, ...NAMESAKES });
    expect(edges(root).map((e) => e.text)).toEqual(expect.arrayContaining([
      'shop/shop.services.yml::service:shop.cart -references-> shop/shop.services.yml::service:shop.prices',
      'shop/shop.services.yml::service:shop.cart -references-> shop/src/Cart.php::Cart',
      'src/main/java/com/example/Greeter.java::app.greeting -references-> src/main/resources/application.yml::greeting',
    ]));
  });

  it('an Ansible reference still finds them by name', async () => {
    const { root } = await index({ ...WITH_OWN, ...NAMESAKES });
    expect(ansibleEdges(root)).toEqual([
      'roles/common/tasks/main.yml::common -calls-> roles/common/tasks/main.yml::main',
      'site.yml::Web -calls-> roles/common/tasks/main.yml::common',
      'site.yml::Web -calls-> site.yml::restart_nginx',
    ]);
  });

  it('the context finds them by file, and not by name, qualified name, lower-case name or kind', async () => {
    const { root } = await index({ ...WITH_OWN, ...OTHER_YAML, ...NAMESAKES });
    const stated = rows<{ id: string; name: string; qualified: string; kind: Node['kind'] }>(root,
      "SELECT id, name, qualified_name AS qualified, kind FROM nodes WHERE file_path IN ('site.yml', 'roles/common/tasks/main.yml') AND kind != 'file'");
    expect(stated.map((n) => n.name).sort()).toEqual(['Install curl', 'Web', 'common', 'main', 'restart_nginx']);
    const ids = new Set(stated.map((n) => n.id));
    const leaked = (nodes: Iterable<Node>): string[] => [...nodes].filter((n) => ids.has(n.id)).map((n) => n.name);

    const context = lastContext!;
    for (const { name, qualified, kind } of stated) {
      expect.soft(leaked(context.getNodesByName(name)), `by name: ${name}`).toEqual([]);
      expect.soft(leaked(context.getNodesByQualifiedName(qualified)), `by qualified name: ${qualified}`).toEqual([]);
      expect.soft(leaked(context.getNodesByLowerName(name.toLowerCase())), `by lower-case name: ${name}`).toEqual([]);
      expect.soft(leaked(context.getNodesByKind(kind)), `by kind: ${kind}`).toEqual([]);
      expect.soft(leaked(context.iterateNodesByKind?.(kind) ?? []), `by kind, one at a time: ${kind}`).toEqual([]);
    }
    // What is not Ansible's is still there, YAML included.
    expect(context.getNodesByName('common').map((n) => n.filePath).sort()).toEqual(['go/shared.go', 'js/shared.js', 'py/shared.py', 'rb/shared.rb']);
    expect(context.getNodesByName('service:shop.cart')).toHaveLength(1);
    expect(context.getNodesByKind('constant').map((n) => n.filePath)).toContain('src/main/resources/application.yml');
    // And a file still lists all it holds.
    expect(context.getNodesInFile('site.yml').map((n) => n.name)).toEqual(expect.arrayContaining(['Web', 'restart_nginx']));
    expect(context.getNodesInFile('roles/common/tasks/main.yml').map((n) => n.name)).toEqual(expect.arrayContaining(['common', 'main', 'Install curl']));
  });
});

// ---------------------------------------------------------------------------
// 2. Targets that come later
// ---------------------------------------------------------------------------

describe('the name a failed reference waits under', () => {
  it.each([
    // Handlers and roles, whose names are free text: the whole name, as written.
    [notifyRef('restart nginx'), 'restart nginx'],
    [notifyRef('Restart nginx.service'), 'Restart nginx.service'],
    [notifyRef('Nginx: reload'), 'Nginx: reload'],
    [notifyRef('reload /etc/nginx/nginx.conf'), 'reload /etc/nginx/nginx.conf'],
    [notifyRef('restart worker/2'), 'restart worker/2'],
    [notifyRef('import:./x#y'), 'import:./x#y'],
    [roleRef('nginx'), 'nginx'],
    [roleRef('geerlingguy.nginx'), 'geerlingguy.nginx'],
    // `role : handler` names a handler of that role.
    [notifyRef('nginx : restart nginx'), 'restart nginx'],
    // A role given by its path is named after its folder.
    [roleRef('../common'), 'common'],
    [roleRef('../common/'), 'common'],
    [roleRef('../shared/geerlingguy.nginx'), 'geerlingguy.nginx'],
    // A path waits for the file's entry, named by the file's stem, with or without the extension.
    [includeRef('firewall.yml'), 'firewall'],
    [includeRef('tasks/open firewall.yaml'), 'open firewall'],
    [includeRef('../common/debian-12.5.yml'), 'debian-12.5'],
    [includeRef('setup'), 'setup'],
    [playbookRef('playbooks/database.yml'), 'database'],
    [roleEntryRef('nginx', 'tasks', 'main'), 'main'],
    [roleEntryRef('nginx', 'tasks', 'debian-12.5'), 'debian-12.5'],
    [roleEntryRef('acme: web', 'handlers', 'sub/reload.yml'), 'reload'],
  ])('%s waits for the node %j', (reference, name) => {
    expect(referenceNameTail(reference, 'calls')).toBe(name);
  });

  // Drawn from the suites of the failed-reference retry: each as it is today.
  it.each([
    ['util.greet', 'calls', 'greet'],
    ['greet', 'calls', 'greet'],
    ['mod::fn', 'calls', 'fn'],
    ['lists::map/2', 'references', 'map'],
    ['LogAPI.getVisitOverview().then', 'calls', 'then'],
    ['café.größe', 'calls', 'größe'],
    ['assert.logfile("logs/error.log").has.line', 'calls', 'line'],
    ['(rss_kb / 1024.0).to_i', 'calls', 'to_i'],
    ['Foo.Bar', 'references', 'Bar'],
    ['snippets/price.liquid', 'references', 'price.liquid'],
    ['snippets/price', 'references', 'snippets/price'],
    ['package:app/b.dart', 'imports', 'b'],
    ['./pages/Team', 'imports', 'Team'],
    ['lazy-import:./pages/Team', 'references', 'module:Team'],
    ['import:@/views/Login#Login', 'calls', 'module:Login'],
    ['layout:import:@/layout/index.vue#index', 'references', 'module:index'],
    ['layout:MainLayout', 'references', 'MainLayout'],
    ['import:./x', 'calls', '/x'],
    ['service:shop.cart', 'references', 'cart'],
    // Not Ansible's: the prefix is reserved only where a name starts with it.
    ['ansible', 'calls', 'ansible'],
    ['ansible.run', 'calls', 'run'],
    ['my-ansible:role:acme.nginx', 'calls', 'nginx'],
  ])('%s (%s) still waits under %j', (reference, kind, tail) => {
    expect(referenceNameTail(reference, kind)).toBe(tail);
  });
});

inEachMode('a target added by a sync', () => {
  it('links the Ansible references that were waiting for it', async () => {
    const { root, cg } = await index({
      'ansible.cfg': '[defaults]\n',
      'site.yml': ansibleFile(
        '---\n- name: Configure web servers\n  hosts: web\n  roles:\n    - geerlingguy.nginx\n  tasks:\n    - name: Write the settings\n      firewall_rule:\n        port: 80\n      notify: "Nginx: reload"\n',
        run('Configure web servers', roleRef('geerlingguy.nginx'), includeRef('tasks/debian-12.5.yml'), playbookRef('playbooks/database.yml')),
        run('Write the settings', notifyRef('Nginx: reload'), notifyRef('reload /etc/nginx'), moduleRef('acme.web.firewall_rule')),
      ),
      'handlers.yml': ansibleFile('---\n- name: Reload\n  ansible.builtin.command: "true"\n', run('Reload')),
    });
    expect(ansibleEdges(root)).toEqual([]);

    write(root, {
      'handlers.yml': ansibleFile(
        '---\n- name: Reload\n  ansible.builtin.command: "true"\n- name: "Nginx: reload"\n  ansible.builtin.command: "true"\n- name: reload /etc/nginx\n  ansible.builtin.command: "true"\n',
        run('Reload'), run('Nginx: reload'), run('reload /etc/nginx'),
      ),
      'roles/geerlingguy.nginx/tasks/main.yml': roleTasks('geerlingguy.nginx', 'Install nginx'),
      'tasks/debian-12.5.yml': ansibleFile('---\n- name: Open port 80\n  ansible.builtin.command: "true"\n', run('debian-12.5'), run('Open port 80')),
      'playbooks/database.yml': ansibleFile('---\n- name: Database\n  hosts: db\n  tasks: []\n', run('database'), run('Database')),
      'plugins/modules/firewall_rule.py': 'def main():\n    pass\n',
    });
    await cg.sync();
    expect(ansibleEdges(root)).toEqual([
      'roles/geerlingguy.nginx/tasks/main.yml::geerlingguy.nginx -calls-> roles/geerlingguy.nginx/tasks/main.yml::main',
      'site.yml::Configure web servers -calls-> playbooks/database.yml::database',
      'site.yml::Configure web servers -calls-> roles/geerlingguy.nginx/tasks/main.yml::geerlingguy.nginx',
      'site.yml::Configure web servers -calls-> tasks/debian-12.5.yml::debian-12.5',
      'site.yml::Write the settings -calls-> handlers.yml::Nginx: reload',
      'site.yml::Write the settings -calls-> handlers.yml::reload /etc/nginx',
      'site.yml::Write the settings -calls-> plugins/modules/firewall_rule.py::firewall_rule.py',
    ]);
  });
});

// ---------------------------------------------------------------------------
// 3. Flow
// ---------------------------------------------------------------------------

/** play → role → tasks/main → task → handler, and a role that depends on another. */
const WEB: Files = {
  'site.yml': ansibleFile(
    '---\n- name: Configure web servers\n  hosts: web\n  roles:\n    - nginx\n',
    run('Configure web servers', roleRef('nginx')),
  ),
  'roles/nginx/tasks/main.yml': ansibleFile(
    '---\n- name: Install nginx package\n  ansible.builtin.package:\n    name: nginx\n  notify: restart nginx\n',
    role('nginx', roleEntryRef('nginx', 'tasks', 'main')),
    // A file's entry calls its tasks; written as a `notify`, the one reference that names a task.
    run('main', notifyRef('Install nginx package')),
    run('Install nginx package', notifyRef('restart nginx')),
  ),
  'roles/nginx/handlers/main.yml': ansibleFile(
    '---\n- name: restart nginx\n  ansible.builtin.service:\n    name: nginx\n    state: restarted\n',
    run('restart nginx'),
  ),
  'roles/web-tier/meta/main.yml': ansibleFile('---\ndependencies:\n  - role: node-exporter\n', role('web-tier', roleRef('node-exporter'))),
  'roles/node-exporter/tasks/main.yml': roleTasks('node-exporter', 'Install the exporter'),
};

/** Express routes have names of two words, as `GET /users`: not Ansible's, so not looked up as a run. */
const SERVER: Files = {
  'package.json': '{"dependencies":{"express":"4.0.0"}}',
  'server.js':
    "import express from 'express';\nconst app = express();\nfunction loadUsers() {\n  return readRows();\n}\nfunction readRows() {\n  return [];\n}\nfunction listUsers(req, res) {\n  res.json(loadUsers());\n}\napp.get('/users', listUsers);\n",
};

const namesIn = (nodes: Iterable<Node>): string[] => [...nodes].map((n) => n.name).sort();
const chainOf = (cg: CodeGraph, query: string): string[] | undefined =>
  resolveNamedSymbolFlow(cg, query).chains[0]?.steps.map((s) => s.node.name);
const explore = async (cg: CodeGraph, query: string): Promise<string> =>
  (await new ToolHandler(cg).execute('codegraph_explore', { query })).content[0]!.text;

/** The database reads `work` makes: each execution, by the values it binds, so one read of many names counts as many. */
function readsOf(work: () => void): number {
  let reads = 0;
  const spies = (['all', 'get', 'iterate'] as const).map((method) => {
    const real = StatementSync.prototype[method] as (...args: unknown[]) => unknown;
    return vi.spyOn(StatementSync.prototype, method).mockImplementation(function (this: unknown, ...args: unknown[]) {
      reads += Math.max(1, args.length);
      return real.apply(this, args) as never;
    });
  });
  try {
    work();
  } finally {
    for (const spy of spies) spy.mockRestore();
  }
  return reads;
}

describe('a flow query holding Ansible names of several words', () => {
  const QUERY = 'Configure web servers nginx Install nginx package restart nginx';

  it('finds each name in the run of words, and the path through them', async () => {
    const { cg } = await index({ ...WEB, ...SERVER });
    expect(namesIn(resolveNamedTokens(cg, QUERY).named.values()))
      .toEqual(['Configure web servers', 'Install nginx package', 'nginx', 'restart nginx']);
    expect(chainOf(cg, QUERY)).toEqual(['Configure web servers', 'nginx', 'main', 'Install nginx package', 'restart nginx']);
  });

  it('shows the path in the answer of codegraph_explore', async () => {
    const { cg } = await index({ ...WEB, ...SERVER });
    const text = await explore(cg, QUERY);
    const flow = text.slice(text.indexOf('**Flow'));
    const at = ['Configure web servers', 'nginx', 'main', 'Install nginx package', 'restart nginx']
      .map((name, i) => flow.search(new RegExp(`^${i + 1}\\. ${name}\\b`, 'm')));
    expect(text).toContain('**Flow');
    expect(at.every((position, i) => position >= 0 && (i === 0 || position > at[i - 1]!)), flow.slice(0, 1200)).toBe(true);
  });

  it('finds names of one word that no other language could write', async () => {
    const { cg } = await index({ ...WEB, ...SERVER });
    expect(namesIn(resolveNamedTokens(cg, 'web-tier node-exporter').named.values())).toEqual(['node-exporter', 'web-tier']);
    expect(chainOf(cg, 'how does web-tier reach node-exporter')).toEqual(['web-tier', 'node-exporter']);
  });

  it('finds a name of eight words', async () => {
    const name = 'Copy the site settings to every web server';
    const { cg } = await index({
      ...WEB,
      'extra.yml': ansibleFile(`---\n- name: ${name}\n  ansible.builtin.command: "true"\n`, run(name)),
    });
    expect(namesIn(resolveNamedTokens(cg, `${name} restart nginx`).named.values())).toContain(name);
  });

  it('finds names written with quotes and punctuation around them', async () => {
    const { cg } = await index({ ...WEB, ...SERVER });
    const query = 'Does "Configure web servers", through nginx, reach `Install nginx package` (restart nginx)?';
    expect(namesIn(resolveNamedTokens(cg, query).named.values()))
      .toEqual(['Configure web servers', 'Install nginx package', 'nginx', 'restart nginx']);
  });

  it('takes the longer of two names where one is part of the other', async () => {
    const file = (name: string): AnsibleFile =>
      ansibleFile(`---\n- name: ${name}\n  ansible.builtin.command: "true"\n`, run(name));
    const { cg } = await index({ ...WEB, 'a.yml': file('nginx package'), 'b.yml': file('Install nginx package now') });
    const named = (query: string): string[] => namesIn(resolveNamedTokens(cg, query).named.values());
    // `nginx` is a word of the query by itself, and a role.
    expect(named('Install nginx package now restart nginx')).toEqual(['Install nginx package now', 'nginx', 'restart nginx']);
    expect(named('nginx package restart nginx')).toEqual(['nginx', 'nginx package', 'restart nginx']);
  });

  // Known limit, for a bounded cost.
  it('looks for names in the first hundred words of a query', async () => {
    const { cg } = await index({ ...WEB, ...SERVER });
    const query = `Install nginx package ${'word '.repeat(100)}restart nginx Configure web servers`;
    expect(namesIn(resolveNamedTokens(cg, query).named.values())).not.toContain('Configure web servers');
  });

  it('makes no more lookups for a query of ten thousand words than for one of a thousand', async () => {
    const { cg } = await index({ ...WEB, ...SERVER });
    const words = (count: number): string => Array.from({ length: count }, (_, i) => `word${i}`).join(' ');
    const reads = (count: number): number => {
      let named: string[] = [];
      const made = readsOf(() => {
        named = namesIn(resolveNamedTokens(cg, `Install nginx package restart nginx ${words(count)}`).named.values());
      });
      expect(named).toEqual(expect.arrayContaining(['Install nginx package', 'restart nginx']));
      return made;
    };
    const thousand = reads(1_000);
    expect(thousand).toBeLessThan(4_000);
    expect(reads(10_000)).toBeLessThanOrEqual(thousand * 1.1);
  });
});

describe('a flow query that holds no Ansible name', () => {
  it.each([
    ['a project without Ansible', SERVER],
    ['a project with Ansible beside the code', { ...SERVER, ...WEB }],
  ])('is answered as it was, in %s', async (_where, files) => {
    const { cg } = await index(files as Files);
    const flow = resolveNamedTokens(cg, 'how does GET /users listUsers reach readRows');
    expect({
      tokens: flow.tokens,
      named: namesIn(flow.named.values()),
      unique: [...flow.uniqueNamedNodeIds].map((id) => cg.getNode(id)!.name).sort(),
      precise: [...flow.preciseNamedIds].map((id) => cg.getNode(id)!.name).sort(),
    }).toEqual({
      tokens: ['how', 'does', 'GET', 'listUsers', 'reach', 'readRows'],
      named: ['listUsers', 'readRows'],
      unique: ['listUsers', 'readRows'],
      precise: ['listUsers', 'readRows'],
    });
    expect(chainOf(cg, 'how does GET /users listUsers reach readRows')).toEqual(['listUsers', 'loadUsers', 'readRows']);
  });
});

// ---------------------------------------------------------------------------
// 4. A nearer role
// ---------------------------------------------------------------------------

/** One playbook deep in the project, and the role it finds at the top. */
const FAR_ROLE: Files = {
  'apps/web/site.yml': ansibleFile('---\n- name: Web tier\n  hosts: web\n  roles:\n    - common\n', run('Web tier', roleRef('common'))),
  'roles/common/tasks/main.yml': roleTasks('common', 'Install curl'),
};
const roleOf = (root: string): string[] => ansibleEdges(root).filter((e) => e.startsWith('apps/web/site.yml'));
const FAR = ['apps/web/site.yml::Web tier -calls-> roles/common/tasks/main.yml::common'];
const NEAR = ['apps/web/site.yml::Web tier -calls-> apps/web/roles/common/tasks/main.yml::common'];

/** Two components of one name, one of them edited: what a hook taking any `component` would re-open. */
const VUE: Files = {
  'package.json': '{"dependencies":{"vue":"3.0.0"}}',
  'a/Card.vue': '<template><p>one</p></template>\n<script setup>\nconst size = 1\n</script>\n',
  'b/Card.vue': '<template><p>two</p></template>\n<script setup>\nconst size = 1\n</script>\n',
  'b/Page.vue': "<template><Card /></template>\n<script setup>\nimport Card from './Card.vue'\n</script>\n",
};

inEachMode('a role that a sync adds nearer', () => {
  it('takes the reference that had resolved to a farther role of the same name', async () => {
    const { root, cg } = await index(FAR_ROLE);
    expect(roleOf(root)).toEqual(FAR);
    write(root, { 'apps/web/roles/common/tasks/main.yml': roleTasks('common', 'Install vim') });
    await cg.sync();
    expect(roleOf(root)).toEqual(NEAR);
  });

  it('gives the reference back when it is removed', async () => {
    const { root, cg } = await index({ ...FAR_ROLE, 'apps/web/roles/common/tasks/main.yml': roleTasks('common', 'Install vim') });
    expect(roleOf(root)).toEqual(NEAR);
    fs.rmSync(path.join(root, 'apps/web/roles'), { recursive: true });
    statedFiles.delete('apps/web/roles/common/tasks/main.yml');
    await cg.sync();
    expect(roleOf(root)).toEqual(FAR);
  });

  it('keeps the reference when the role it has is only edited', async () => {
    const { root, cg } = await index(FAR_ROLE);
    write(root, { 'roles/common/tasks/main.yml': roleTasks('common', 'Install wget') });
    await cg.sync();
    expect(roleOf(root)).toEqual(FAR);
  });

  it.each([
    ['a project without Ansible', VUE],
    ['a project with Ansible beside the code', { ...VUE, ...FAR_ROLE }],
  ])('has no part in an edit to a component of another framework, in %s', async (_where, files) => {
    const { root, cg } = await index(files as Files);
    const toCard = () => edges(root).filter((e) => e.sourceFile === 'b/Page.vue' && e.targetFile === 'b/Card.vue').map((e) => [e.id, e.text]);
    const before = toCard();
    expect(before.length).toBeGreaterThan(0);
    write(root, { 'a/Card.vue': '<template><p>one, edited</p></template>\n<script setup>\nconst size = 1\n</script>\n' });
    await cg.sync();
    // The same rows: an edge that is resolved again is deleted and inserted with a new id.
    expect(toCard()).toEqual(before);
  });
});
