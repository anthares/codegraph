/**
 * The YAML scanner that Ansible support reads playbooks, roles and variable
 * files with.
 *
 * Three things are held here. What each shape of YAML reads as; where each
 * key, value and comment stands, to the column, because masking shows ranges
 * and nothing else; and what happens to text that cannot be read, which must
 * be reported and never throw. A letter that is neither in a range nor on a
 * reported line would be a way for a secret to be shown, so that is checked
 * over every sample, over each one cut short at every character, and over
 * samples with characters thrown in.
 *
 * Every password here is a dummy.
 */

import { describe, it, expect } from 'vitest';
import { scanYaml } from '../src/resolution/frameworks/ansible/yaml-scanner';
import type {
  YamlMapping,
  YamlNode,
  YamlRange,
  YamlScalar,
  YamlScan,
  YamlSequence,
} from '../src/resolution/frameworks/ansible/yaml-scanner';

/** The lines of a text, written one to an argument, each ended by a newline. */
const lines = (...written: string[]): string => written.map((line) => line + '\n').join('');

/** A value as plain data: an object, an array, a string, `*name` or null. */
function plain(node: YamlNode | null): unknown {
  if (node === null) return null;
  if (node.kind === 'scalar') return node.text;
  if (node.kind === 'alias') return `*${node.name}`;
  if (node.kind === 'sequence') return node.items.map(plain);
  return Object.fromEntries(node.entries.map((entry) => [entry.key.text, plain(entry.value)]));
}

/** The documents of a text that must be read whole, as plain data. */
function readAll(content: string): unknown[] {
  const scan = scanYaml(content);
  expect(scan.unplacedLines).toEqual([]);
  return scan.documents.map(plain);
}

/** The one document of a text that must be read whole, as plain data. */
function read(content: string): unknown {
  const documents = readAll(content);
  expect(documents).toHaveLength(1);
  return documents[0];
}

/** The value at a path of keys and positions in the first document. */
function at(scan: YamlScan, ...path: Array<string | number>): YamlNode {
  let node: YamlNode | null | undefined = scan.documents[0];
  for (const step of path) {
    if (typeof step === 'number') node = (node as YamlSequence).items[step];
    else node = (node as YamlMapping).entries.find((entry) => entry.key.text === step)?.value;
  }
  if (!node) throw new Error(`nothing at ${path.join('.')}`);
  return node;
}

/** The key written at a path that ends with it. */
function keyAt(scan: YamlScan, ...path: Array<string | number>): YamlScalar {
  const name = path[path.length - 1];
  const holder = at(scan, ...path.slice(0, -1)) as YamlMapping;
  return holder.entries.find((entry) => entry.key.text === name)!.key;
}

/** What a range covers, its lines joined by a newline. */
function covered(content: string, range: YamlRange): string {
  const all = content.split(/\r?\n/).slice(range.line - 1, range.endLine);
  all[all.length - 1] = all[all.length - 1]!.slice(0, range.endColumn);
  all[0] = all[0]!.slice(range.column);
  return all.join('\n');
}

/** Visit every value and key without recursing, with how deep each stands. */
function visit(scan: YamlScan, see: (node: YamlNode, depth: number, parent: YamlNode | null) => void): void {
  const waiting: Array<[YamlNode, number, YamlNode | null]> = scan.documents.map((node) => [node, 1, null]);
  for (let next = waiting.pop(); next; next = waiting.pop()) {
    const [node, depth, parent] = next;
    see(node, depth, parent);
    if (node.kind === 'mapping') {
      for (const entry of node.entries) {
        waiting.push([entry.key, depth + 1, node]);
        if (entry.value) waiting.push([entry.value, depth + 1, node]);
      }
    } else if (node.kind === 'sequence') {
      for (const item of node.items) if (item) waiting.push([item, depth + 1, node]);
    }
  }
}

const isBefore = (line: number, column: number, otherLine: number, otherColumn: number): boolean =>
  line < otherLine || (line === otherLine && column <= otherColumn);

/**
 * What the contract promises of any text at all. Returns the first broken
 * promise, or null: thousands of texts go through here, and an `expect` for
 * each step of each would be most of the time.
 */
function brokenPromise(content: string, scan: YamlScan): string | null {
  const text = content.split(/\r?\n/);
  const shown: YamlRange[] = [];
  const blocks = new Map<number, YamlRange>();
  let wrong: string | null = null;
  const inText = (range: YamlRange): boolean =>
    range.line >= 1 &&
    range.column >= 0 &&
    range.endLine <= text.length &&
    isBefore(range.line, range.column, range.endLine, range.endColumn) &&
    range.column <= (text[range.line - 1]?.length ?? -1) &&
    range.endColumn <= (text[range.endLine - 1]?.length ?? -1);

  visit(scan, (node, depth, parent) => {
    const { range } = node;
    if (!inText(range)) wrong ??= `a range outside the text: ${JSON.stringify(range)}`;
    if (depth > 256) wrong ??= 'a tree deeper than 256';
    if (
      parent &&
      !(
        isBefore(parent.range.line, parent.range.column, range.line, range.column) &&
        isBefore(range.endLine, range.endColumn, parent.range.endLine, parent.range.endColumn)
      )
    ) {
      wrong ??= `a value outside what holds it: ${JSON.stringify(range)}`;
    }
    if (node.kind === 'scalar' || node.kind === 'alias') shown.push(range);
    if (node.kind === 'scalar' && (node.style === 'literal' || node.style === 'folded')) blocks.set(range.line, range);
  });
  for (const comment of scan.comments) {
    if (!inText(comment) || comment.line !== comment.endLine || text[comment.line - 1]![comment.column] !== '#') {
      wrong ??= `a comment that is not one: ${JSON.stringify(comment)}`;
    }
    // The one overlap there may be: a comment after the header of a block
    // scalar, whose range goes on over the text below.
    const block = blocks.get(comment.line);
    if (!block || block.endLine === block.line || comment.column <= block.column) shown.push(comment);
  }
  let before = 0;
  for (const line of scan.unplacedLines) {
    if (line <= before || line > text.length) wrong ??= `unplaced lines out of order or range: ${line}`;
    before = line;
  }
  if (wrong) return wrong;

  const spans: Array<Array<[number, number]>> = text.map(() => []);
  for (const range of shown) {
    for (let line = range.line; line <= range.endLine; line++) {
      spans[line - 1]!.push([
        line === range.line ? range.column : 0,
        line === range.endLine ? range.endColumn : text[line - 1]!.length,
      ]);
    }
  }
  const unplaced = new Set(scan.unplacedLines);
  for (let i = 0; i < text.length; i++) {
    if (unplaced.has(i + 1)) continue;
    let end = 0;
    let rest = '';
    for (const [from, to] of spans[i]!.sort((a, b) => a[0] - b[0])) {
      if (from < end) return `two ranges over the same text on line ${i + 1}`;
      rest += text[i]!.slice(end, from) + ' ';
      end = to;
    }
    rest += text[i]!.slice(end);
    if (/[\p{L}\p{N}]/u.test(rest.replace(/[!&]\S*/g, ''))) return `line ${i + 1} is neither read nor reported: ${rest.trim()}`;
  }
  return misplacedUnderRefused(text, scan);
}

/** What PyYAML ends a line at, besides `\n` and `\r\n`. */
const ODD_BREAK = /[\r\u0085\u2028\u2029]/;

/**
 * Whether a line ends by opening something for the lines under it: a key's
 * colon, or the header of a block scalar. This looks at the text alone, and
 * where a hash might be in quotes it says no.
 */
function opensLinesUnder(line: string): boolean {
  const last = line.split(ODD_BREAK).filter((part) => part.trim()).pop() ?? '';
  const written = last.replace(/(^|[ \t])#.*$/, '').trimEnd();
  return /:$/.test(written) || /[:-][ \t]+([!&]\S*[ \t]+)*[|>]([+-][1-9]?|[1-9][+-]?)?$/.test(written);
}

/**
 * Two promises that can be checked without knowing how the text was read: a
 * line with an odd line break is reported, and so are the lines indented under
 * a reported line that opens something.
 */
function misplacedUnderRefused(text: string[], scan: YamlScan): string | null {
  const unplaced = new Set(scan.unplacedLines);
  // A line inside a value that was read opens nothing.
  const inside = new Set<number>();
  visit(scan, ({ kind, range, ...node }) => {
    if (kind === 'scalar' || ('flow' in node && node.flow)) {
      if (range.endLine > range.line) for (let line = range.line; line <= range.endLine; line++) inside.add(line);
    }
  });
  const indentOf = (line: string): number => /^\ufeff?( *)/.exec(line)![1]!.length;
  /** A tab in the indentation makes a line deeper than any other. */
  const isUnder = (line: string, indent: number): boolean => indentOf(line) > indent || /^\ufeff? *\t/.test(line);
  let under = Infinity;
  for (let i = 0; i < text.length; i++) {
    const line = text[i]!;
    const isReported = unplaced.has(i + 1);
    if (ODD_BREAK.test(line) && !isReported) return `line ${i + 1} has an odd line break and is not reported`;
    if (/^[ \t]*$/.test(line)) continue;
    if (under === Infinity) {
      // Nothing refused is open above.
    } else if (/^\ufeff?(---|\.\.\.)([ \t]|$)/.test(line) || !isUnder(line, under)) under = Infinity;
    else if (!isReported) return `line ${i + 1} is under a refused line and is not reported: ${line}`;
    if (under === Infinity && isReported && !inside.has(i + 1) && opensLinesUnder(line)) under = indentOf(line);
  }
  return null;
}

/** A small repeatable generator, so a failure names inputs that can be run again. */
function random(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
    return state / 0x100000000;
  };
}

/** Texts that are read whole. */
const READABLE: Record<string, string> = {
  playbook: lines(
    '---',
    '# Front servers',
    '- name: Configure web',
    '  hosts: web',
    '  become: yes',
    '  vars:',
    '    http_port: 8080 # the open one',
    '    db_password: "dummy#pass: 1"',
    '  roles:',
    '  - common',
    '  - { role: nginx, tags: [web, "front end"] }',
    '',
    '  tasks:',
    '    - name: Install package',
    '      apt: name=nginx state=present',
    '      notify:',
    '        - restart nginx',
    '',
    '    - shell: |',
    '        cat <<END > /etc/motd',
    '        name: not a key',
    '        # not a comment',
    '        END',
    '      when: ansible_os_family == "Debian"',
  ),
  'multi-line scalars': lines(
    'one: first words',
    '  second words',
    'two: "first: words',
    '  # second words"',
    "three: 'it''s",
    '',
    "  fine'",
    'four: >+',
    '  folded',
    '',
    'five: |2-',
    '    kept',
    '',
    'six: end',
  ),
  'multi-line flow': lines(
    'packages: [',
    '  git, # the tool',
    '  { name: curl,',
    '    state: present },',
    ']',
    'after: { a: 1, "b": [x, y] }',
  ),
  'tags and anchors': lines(
    'base: &base',
    '  token: !vault |',
    '    $ANSIBLE_VAULT;1.1;AES256',
    '    61626364',
    '    65666768',
    'raw: !unsafe "{{ not read }}"',
    'site:',
    '  <<: *base',
    '  list: &list',
    '    - *base',
  ),
  'several documents': lines('---', 'a: 1', '...', '---', '- b', '- - c', '  -', '  - d', '--- # last', 'e: f'),
  'byte order mark': '\ufeff' + lines('a: 1', 'b: caf\u00e9 # not\u00e9'),
};

/** Texts with something in them that YAML refuses. */
const BROKEN: Record<string, string> = {
  'an unclosed quote': lines('a: 1', 'b: "dummy secret', '  and more', 'c: 2'),
  'an unclosed bracket': lines('a: 1', 'b: [x, { y: dummy }, z', 'c: 2'),
  'a tab for indentation': lines('a:', '\tb: dummy', 'c: 1'),
  'a mapping in a plain value': lines('a: b: dummy', 'c: 1'),
  'a line of a template': lines('a: 1', '{% if secret %}', 'b: 2', '{% endif %}'),
  'a wrong indentation': lines('a:', '    b: 1', '  c: dummy', 'd: 2'),
  'text after a quote': lines('a: "b" dummy', 'c: 1'),
  'a closing bracket alone': lines('a: 1', '] dummy', 'b: 2'),
  'reserved characters': lines('a: @dummy', 'b: `dummy`', 'c: %dummy', '@d: 1'),
  'a directive and an explicit key': lines('%YAML 1.2', '---', '? dummy', ': value', '? [a, b]', ': c'),
  'a bad block scalar header': lines('a: |x dummy', '  text', 'b: >99', '  text'),
  'odd characters': 'a\r: 1\rb\u2028c: \u0000d\n\u00a0e: \ud83d\ude00f \ud83d\n\t\n \u0085g',
  'a merge conflict': lines('a: 1', '<<<<<<< ours', 'b: 2', '=======', 'b: 3', '>>>>>>> theirs'),
};

const ALL = Object.entries({ ...READABLE, ...BROKEN });

describe('block sequences and mappings', () => {
  it('reads a playbook with its plays, roles and tasks', () => {
    expect(read(READABLE.playbook!)).toEqual([
      {
        name: 'Configure web',
        hosts: 'web',
        become: 'yes',
        vars: { http_port: '8080', db_password: 'dummy#pass: 1' },
        roles: ['common', { role: 'nginx', tags: ['web', 'front end'] }],
        tasks: [
          { name: 'Install package', apt: 'name=nginx state=present', notify: ['restart nginx'] },
          {
            shell: 'cat <<END > /etc/motd\nname: not a key\n# not a comment\nEND\n',
            when: 'ansible_os_family == "Debian"',
          },
        ],
      },
    ]);
  });

  it('takes a sequence at the same indentation as the key that holds it', () => {
    expect(read(lines('- hosts: all', '  tasks:', '  - debug:', '      msg: hi', '  - ping:', '  roles:', '  - web')))
      .toEqual([{ hosts: 'all', tasks: [{ debug: { msg: 'hi' } }, { ping: null }], roles: ['web'] }]);
  });

  it('reads a sequence written on the line of the one that holds it', () => {
    expect(read(lines('- - a', '  - b', '- - - c', '    - d', '- e'))).toEqual([['a', 'b'], [['c', 'd']], 'e']);
  });

  it('reads an item or a value that starts on the next line', () => {
    expect(read(lines('-', '  name: a', '-   name: b', '    apt:', '      x', '- c:', '    "d"')))
      .toEqual([{ name: 'a' }, { name: 'b', apt: 'x' }, { c: 'd' }]);
  });

  it('gives null for a key or an item with nothing after it', () => {
    expect(read(lines('- ping:', '  gather:   # nothing', '-', '- a'))).toEqual([{ ping: null, gather: null }, null, 'a']);
  });

  it('keeps keys in the order written, and one written twice', () => {
    const top = scanYaml(lines('b: 1', '10: 2', 'a: 3', '2: 4', 'b: 5')).documents[0] as YamlMapping;
    expect(top.entries.map((entry) => [entry.key.text, plain(entry.value)])).toEqual([
      ['b', '1'],
      ['10', '2'],
      ['a', '3'],
      ['2', '4'],
      ['b', '5'],
    ]);
  });

  it('steps back over several levels at once', () => {
    expect(read(lines('a:', '  b:', '    c:', '      - d: 1', 'e: 2'))).toEqual({ a: { b: { c: [{ d: '1' }] } }, e: '2' });
  });

  it('reads 64 levels of nesting', () => {
    const depth = 63;
    const nested = Array.from({ length: depth }, (_, i) => `${'  '.repeat(i)}k:`);
    let value = read(lines(...nested, `${'  '.repeat(depth)}end`));
    for (let i = 0; i < depth; i++) value = (value as { k: unknown }).k;
    expect(value).toBe('end');
  });

  it('says which collections are written in brackets', () => {
    const scan = scanYaml(lines('a: { b: [c] }', 'd:', '  - e'));
    expect(at(scan)).toMatchObject({ kind: 'mapping', flow: false });
    expect(at(scan, 'a')).toMatchObject({ kind: 'mapping', flow: true });
    expect(at(scan, 'a', 'b')).toMatchObject({ kind: 'sequence', flow: true });
    expect(at(scan, 'd')).toMatchObject({ kind: 'sequence', flow: false });
  });
});

describe('keys', () => {
  it('reads quoted keys, with a colon or a hash inside', () => {
    const content = lines('"a: b": 1', "'c # d': 2", '"e" : 3', "'it''s': 4");
    expect(read(content)).toEqual({ 'a: b': '1', 'c # d': '2', e: '3', "it's": '4' });
    expect(keyAt(scanYaml(content), 'a: b').style).toBe('double');
    expect(keyAt(scanYaml(content), 'c # d').style).toBe('single');
  });

  it('reads plain keys with spaces, dots, hyphens and colons in them', () => {
    expect(read(lines('ansible.builtin.apt:', '  a: 1', 'two words: 2', 'with_items : 3', '-x: 4', 'a:b: 5', 'c#d: 6')))
      .toEqual({ 'ansible.builtin.apt': { a: '1' }, 'two words': '2', with_items: '3', '-x': '4', 'a:b': '5', 'c#d': '6' });
  });

  it('reads a merge key as a key named <<', () => {
    expect(read(lines('a: &a', '  x: 1', 'b: &b', '  <<: *a', '  y: 2', 'c:', '  <<: [*a, *b]')))
      .toEqual({ a: { x: '1' }, b: { '<<': '*a', y: '2' }, c: { '<<': ['*a', '*b'] } });
  });
});

describe('scalars on one line', () => {
  it('keeps free-form arguments whole', () => {
    expect(read(lines('- apt: name=nginx state=present', '- command: chdir=/srv creates="/srv/a b" ./run --now', '- include_tasks: a.yml tags=x')))
      .toEqual([
        { apt: 'name=nginx state=present' },
        { command: 'chdir=/srv creates="/srv/a b" ./run --now' },
        { include_tasks: 'a.yml tags=x' },
      ]);
  });

  it('ends a value at a colon or a hash only where YAML does', () => {
    const content = lines(
      'url: https://example.test:8443/a?b=c#frag',
      'port: 127.0.0.1:80:80',
      'time: 10:30',
      'tag: a#b',
      'path: C:\\temp',
      'dash: -1',
      'flags: --force -x',
      'text: a, [b] {c} & d * e ! f | g > h',
    );
    expect(read(content)).toEqual({
      url: 'https://example.test:8443/a?b=c#frag',
      port: '127.0.0.1:80:80',
      time: '10:30',
      tag: 'a#b',
      path: 'C:\\temp',
      dash: '-1',
      flags: '--force -x',
      text: 'a, [b] {c} & d * e ! f | g > h',
    });
    expect(scanYaml(content).comments).toEqual([]);
  });

  it('takes a colon, a hash and brackets inside quotes as text', () => {
    const content = lines('a: "x: y # z"', "b: 'x: y # z'", 'c: "{{ d[\'e\'] | default(\'f: g\') }}"', "d: '[not, a, list'", 'e: "- not an item"');
    expect(read(content)).toEqual({
      a: 'x: y # z',
      b: 'x: y # z',
      c: "{{ d['e'] | default('f: g') }}",
      d: '[not, a, list',
      e: '- not an item',
    });
    expect(scanYaml(content).comments).toEqual([]);
  });

  it('resolves the escapes of each kind of quote and no other', () => {
    expect(read(lines('a: "x\\ty\\n\\"z\\" \\\\ \\x41\\u00e9\\/"', "b: 'it''s \\n'", 'c: x\\ny "z"', 'd: ""', "e: ''")))
      .toEqual({ a: 'x\ty\n"z" \\ A\u00e9/', b: "it's \\n", c: 'x\\ny "z"', d: '', e: '' });
  });

  it('converts nothing', () => {
    expect(read(lines('a: yes', 'b: ~', 'c: null', 'd: 0644', 'e: 1.10', 'f: 2024-01-02')))
      .toEqual({ a: 'yes', b: '~', c: 'null', d: '0644', e: '1.10', f: '2024-01-02' });
  });

  it('takes tabs after the indentation as spaces between tokens', () => {
    const content = lines('a:\tb\t# c', 'e:\td', 'f: g\t');
    expect(read(content)).toEqual({ a: 'b', e: 'd', f: 'g' });
    expect(scanYaml(content).comments).toEqual([{ line: 1, column: 5, endLine: 1, endColumn: 8 }]);
  });

  it('says how each scalar is written', () => {
    const scan = scanYaml(lines('a: x', "b: 'x'", 'c: "x"', 'd: |', '  x', 'e: >', '  x'));
    const styles = (scan.documents[0] as YamlMapping).entries.map((entry) => (entry.value as YamlScalar).style);
    expect(styles).toEqual(['plain', 'single', 'double', 'literal', 'folded']);
  });

  it('says which strings are templated', () => {
    const scan = scanYaml(
      lines(
        'plain: nginx',
        'shell: ${HOME} $(id) %h { { x } }',
        'whole: "{{ item }}"',
        'part: setup-{{ family }}.yml',
        'tight: "{{item}}"',
        'statement: "{% if a %}b{% endif %}"',
        'comment: "a {# b #}"',
        'block: |',
        '  one',
        '  {{ two }}',
        'folded: >-',
        '  one',
        '"{{ key }}": 1',
      ),
    );
    const entries = (scan.documents[0] as YamlMapping).entries;
    expect(entries.map((entry) => (entry.value as YamlScalar).templated)).toEqual(
      [false, false, true, true, true, true, true, true, false, false],
    );
    expect(entries.map((entry) => entry.key.templated)).toEqual([...Array(9).fill(false), true]);
  });
});

describe('scalars over several lines', () => {
  it('folds a plain scalar and ends it at the next key or item', () => {
    expect(read(lines('- name: Install', '    the package', '', '    now', '  when: a', '    and b', '- c', '  d', '- e')))
      .toEqual([{ name: 'Install the package\nnow', when: 'a and b' }, 'c d', 'e']);
  });

  it('takes a dash that starts a further line of a plain scalar as its text', () => {
    expect(read(lines('- a', '  - b', '- c'))).toEqual(['a - b', 'c']);
  });

  it('folds a quoted scalar, whose lines are neither keys nor comments', () => {
    const content = lines('a: "one', '  password: dummy', '  # two', '', '  - three\\', '  four"', "b: 'five", "  six: ''7'''", 'c: 8');
    expect(read(content)).toEqual({ a: 'one password: dummy # two\n- threefour', b: "five six: '7'", c: '8' });
    expect(scanYaml(content).comments).toEqual([]);
  });

  it('covers such a scalar from its first line to its last', () => {
    const content = lines('- a: "one', '    two" # c', '  b: three', '    four', '', '  c: 5');
    const scan = scanYaml(content);
    expect(at(scan, 0, 'a').range).toEqual({ line: 1, column: 5, endLine: 2, endColumn: 8 });
    expect(at(scan, 0, 'b').range).toEqual({ line: 3, column: 5, endLine: 4, endColumn: 8 });
  });
});

describe('block scalars', () => {
  it('never reads a key, an item, a comment or a marker in the text', () => {
    const content = lines('- shell: |', '    password: dummy', '    - item', '    # remark', '    --- ', '    "open', '    {% if [ %}', '  name: after');
    expect(read(content)).toEqual([
      { shell: 'password: dummy\n- item\n# remark\n--- \n"open\n{% if [ %}\n', name: 'after' },
    ]);
    expect(scanYaml(content).comments).toEqual([]);
  });

  it('keeps the lines of a literal and folds those of a folded one', () => {
    expect(read(lines('a: |', '  one', '    two', '', '  three', 'b: >', '  one', '  two', '', '  three')))
      .toEqual({ a: 'one\n  two\n\nthree\n', b: 'one two\nthree\n' });
  });

  it('ends the text as its header says', () => {
    const body = ['  x', '', ''];
    expect(read(lines('a: |', ...body, 'b: |-', ...body, 'c: |+', ...body, 'd: >', ...body, 'e: >-', ...body, 'f: >+', ...body, 'g: 1')))
      .toEqual({ a: 'x\n', b: 'x', c: 'x\n\n\n', d: 'x\n', e: 'x', f: 'x\n\n\n', g: '1' });
  });

  it('counts an indentation given in the header from the key that holds it', () => {
    expect(read(lines('a: |2', '    x', '  y', 'b:', '  - c: |2-', '        z', '      w', '  - d: |-1', '       v')))
      .toEqual({ a: '  x\ny\n', b: [{ c: '  z\nw' }, { d: '  v' }] });
  });

  it('reads one with no text, one that starts with a blank line and one that is an item', () => {
    expect(read(lines('- a: |', '  b: >-', '- |', '  c', '- >-', '', '  d', '- e')))
      .toEqual([{ a: '', b: '' }, 'c\n', '\nd', 'e']);
  });

  it('takes a comment after the header, and one below the text', () => {
    const content = lines('a: | # first', '  # text', '  x', '# second', 'b: 1');
    expect(read(content)).toEqual({ a: '# text\nx\n', b: '1' });
    expect(scanYaml(content).comments.map((range) => covered(content, range))).toEqual(['# first', '# second']);
  });

  it('covers its header and its text, without the blank lines after', () => {
    const content = lines('- a: |-', '    x', '    yy', '', '  b: >', '  c: 1');
    const scan = scanYaml(content);
    expect(at(scan, 0, 'a').range).toEqual({ line: 1, column: 5, endLine: 3, endColumn: 6 });
    expect(at(scan, 0, 'b').range).toEqual({ line: 5, column: 5, endLine: 5, endColumn: 6 });
  });
});

describe('flow collections', () => {
  it('reads one on a line', () => {
    expect(read(lines('- { role: web, when: "a, b", tags: [x, y z], n: {m: 1}, last }', '- [a,b , "c]", \'d,\',]', '- []', '- {}')))
      .toEqual([
        { role: 'web', when: 'a, b', tags: ['x', 'y z'], n: { m: '1' }, last: null },
        ['a', 'b', 'c]', 'd,'],
        [],
        {},
      ]);
  });

  it('takes a colon in it as a key only where YAML does', () => {
    expect(read(lines('a: { url: http://example.test:80/x#y, "k":1, e: }', 'b: [c:d]')))
      .toEqual({ a: { url: 'http://example.test:80/x#y', k: '1', e: null }, b: ['c:d'] });
  });

  it('reads one over several lines, its close at the indentation of its key', () => {
    const content = READABLE['multi-line flow']!;
    expect(read(content)).toEqual({
      packages: ['git', { name: 'curl', state: 'present' }],
      after: { a: '1', b: ['x', 'y'] },
    });
    const scan = scanYaml(content);
    expect(at(scan, 'packages').range).toEqual({ line: 1, column: 10, endLine: 5, endColumn: 1 });
    expect(at(scan, 'packages', 1).range).toEqual({ line: 3, column: 2, endLine: 4, endColumn: 20 });
    expect(scan.comments.map((range) => covered(content, range))).toEqual(['# the tool']);
  });

  it('reads a file that is one flow collection', () => {
    expect(read('{\n  "a": [1, 2],\n  "b": {"c": "d"}\n}')).toEqual({ a: ['1', '2'], b: { c: 'd' } });
  });
});

describe('comments', () => {
  it('finds each one, alone on its line or after a value', () => {
    const content = lines('# one', 'a: 1 # two', 'b:   # three', '  # four', '  - c #five', '      # six', '#', '  - "d" # seven # still');
    expect(read(content)).toEqual({ a: '1', b: ['c', 'd'] });
    expect(scanYaml(content).comments.map((range) => covered(content, range))).toEqual([
      '# one', '# two', '# three', '# four', '#five', '# six', '#', '# seven # still',
    ]);
  });

  it('starts one at a hash after a space, even between quotes that are part of a plain value', () => {
    const content = lines('- shell: echo "a # b"', '- c');
    expect(read(content)).toEqual([{ shell: 'echo "a' }, 'c']);
    expect(scanYaml(content).comments).toEqual([{ line: 1, column: 17, endLine: 1, endColumn: 21 }]);
  });
});

describe('documents', () => {
  it('reads each one', () => {
    expect(readAll(READABLE['several documents']!)).toEqual([{ a: '1' }, ['b', ['c', null, 'd']], { e: 'f' }]);
  });

  it('ends a block scalar at a marker', () => {
    expect(readAll(lines('a: |', '  x', '---', 'b: |', '  y', '...', '--- z'))).toEqual([{ a: 'x\n' }, { b: 'y\n' }, 'z']);
  });

  it('takes a marker for one only when it stands alone', () => {
    expect(read(lines('---', '---a: 1', 'b: ---', '...c: 2'))).toEqual({ '---a': '1', b: '---', '...c': '2' });
  });

  it('gives none for an empty text, blank lines, comments or markers alone', () => {
    for (const content of ['', '\n', ' \n\t\n', '\ufeff', '---', lines('---', '...'), lines('---', '---')]) {
      expect(scanYaml(content), JSON.stringify(content)).toEqual({ documents: [], comments: [], unplacedLines: [] });
    }
    const content = lines('# one', '', '  # two');
    expect(scanYaml(content)).toEqual({
      documents: [],
      comments: [
        { line: 1, column: 0, endLine: 1, endColumn: 5 },
        { line: 3, column: 2, endLine: 3, endColumn: 7 },
      ],
      unplacedLines: [],
    });
  });

  it('reads the last line without a newline at its end', () => {
    expect(read('a:\n  - b\n  - c: d')).toEqual({ a: ['b', { c: 'd' }] });
  });

  it('reads past a byte order mark, which takes a column', () => {
    const scan = scanYaml('\ufeffa: 1\nb: 2\n');
    expect(scan.documents.map(plain)).toEqual([{ a: '1', b: '2' }]);
    expect(scan.unplacedLines).toEqual([]);
    expect(keyAt(scan, 'a').range).toEqual({ line: 1, column: 1, endLine: 1, endColumn: 2 });
    expect(keyAt(scan, 'b').range).toEqual({ line: 2, column: 0, endLine: 2, endColumn: 1 });
    expect(readAll('\ufeff---\na: 1\n')).toEqual([{ a: '1' }]);
  });

  it('finds no key in a file encrypted whole', () => {
    const scan = scanYaml(lines('$ANSIBLE_VAULT;1.1;AES256', '61626364', '65666768'));
    expect(scan.unplacedLines).toEqual([]);
    expect(scan.documents).toMatchObject([{ kind: 'scalar', text: '$ANSIBLE_VAULT;1.1;AES256 61626364 65666768' }]);
  });
});

describe('tags, anchors and aliases', () => {
  it('reads a vault value, whose lines are its text', () => {
    const content = lines('- password: !vault |', '          $ANSIBLE_VAULT;1.1;AES256', '          61626364', '  user: x');
    const scan = scanYaml(content);
    expect(scan.unplacedLines).toEqual([]);
    const value = at(scan, 0, 'password');
    expect(value).toMatchObject({ kind: 'scalar', tag: '!vault', style: 'literal', text: '$ANSIBLE_VAULT;1.1;AES256\n61626364\n' });
    expect(value.range).toEqual({ line: 1, column: 19, endLine: 3, endColumn: 18 });
    expect(plain(at(scan, 0, 'user'))).toBe('x');
  });

  it('reads the tag of a scalar and of a collection, in a block and in brackets', () => {
    const content = lines('a: !unsafe "{{ x }}"', 'b: !!str 1', 'c: !mine', '  d: 1', 'e: [!unsafe f, g]', 'h: !unsafe', '  i');
    const scan = scanYaml(content);
    expect(scan.unplacedLines).toEqual([]);
    expect(at(scan, 'a')).toMatchObject({ tag: '!unsafe', text: '{{ x }}', range: { line: 1, column: 11, endLine: 1, endColumn: 20 } });
    expect(at(scan, 'b')).toMatchObject({ tag: '!!str', text: '1' });
    expect(at(scan, 'c')).toMatchObject({ tag: '!mine', kind: 'mapping', range: { line: 4, column: 2, endLine: 4, endColumn: 6 } });
    expect(at(scan, 'e', 0)).toMatchObject({ tag: '!unsafe', text: 'f' });
    expect(at(scan, 'e', 1).tag).toBeUndefined();
    expect(at(scan, 'h')).toMatchObject({ tag: '!unsafe', text: 'i' });
  });

  it('reads anchors and aliases without following them', () => {
    const content = lines('a: &one x', 'b: &two', '  - c', 'd: &three !vault |', '  e', 'f: !unsafe &four g', 'h: *one', 'i:', '  - *two', '  - [*three, j]', 'k: a&b *c');
    const scan = scanYaml(content);
    expect(scan.unplacedLines).toEqual([]);
    expect(at(scan, 'a')).toMatchObject({ anchor: 'one', text: 'x', range: { line: 1, column: 8, endLine: 1, endColumn: 9 } });
    expect(at(scan, 'b')).toMatchObject({ anchor: 'two', kind: 'sequence' });
    expect(at(scan, 'd')).toMatchObject({ anchor: 'three', tag: '!vault', text: 'e\n' });
    expect(at(scan, 'f')).toMatchObject({ anchor: 'four', tag: '!unsafe', text: 'g' });
    expect(at(scan, 'h')).toMatchObject({ kind: 'alias', name: 'one', range: { line: 7, column: 3, endLine: 7, endColumn: 7 } });
    expect(plain(at(scan, 'i'))).toEqual(['*two', ['*three', 'j']]);
    expect(at(scan, 'k')).toMatchObject({ kind: 'scalar', text: 'a&b *c' });
  });
});

describe('ranges', () => {
  it('cover a key and a value to the column', () => {
    const content = lines('tasks:', '  - name:   Install it   # why', "    'when' : \"a\"", '    apt: { name: b }');
    const scan = scanYaml(content);
    expect(keyAt(scan, 'tasks', 0, 'name').range).toEqual({ line: 2, column: 4, endLine: 2, endColumn: 8 });
    expect(at(scan, 'tasks', 0, 'name').range).toEqual({ line: 2, column: 12, endLine: 2, endColumn: 22 });
    expect(keyAt(scan, 'tasks', 0, 'when').range).toEqual({ line: 3, column: 4, endLine: 3, endColumn: 10 });
    expect(at(scan, 'tasks', 0, 'when').range).toEqual({ line: 3, column: 13, endLine: 3, endColumn: 16 });
    expect(covered(content, at(scan, 'tasks', 0, 'apt').range)).toBe('{ name: b }');
    expect(covered(content, at(scan, 'tasks', 0, 'apt', 'name').range)).toBe('b');
    expect(scan.comments).toEqual([{ line: 2, column: 25, endLine: 2, endColumn: 30 }]);
  });

  it('cover a task from its first key to its last value, without the comments and blank lines after', () => {
    const scan = scanYaml(lines('- name: a', '  apt:', '    name: x', '', '  # about b', '', '- name: b', '  ping:', '', '# end'));
    expect(at(scan, 0).range).toEqual({ line: 1, column: 2, endLine: 3, endColumn: 11 });
    expect(at(scan, 1).range).toEqual({ line: 7, column: 2, endLine: 8, endColumn: 6 });
    expect(at(scan).range).toMatchObject({ line: 1, column: 0, endLine: 8 });
  });

  it('count columns in UTF-16 units', () => {
    const content = lines('a: "\ud83d\ude00" # \u00e9', '\u00e9t\u00e9: x');
    const scan = scanYaml(content);
    expect(at(scan, 'a').range).toEqual({ line: 1, column: 3, endLine: 1, endColumn: 7 });
    expect(scan.comments).toEqual([{ line: 1, column: 8, endLine: 1, endColumn: 11 }]);
    expect(at(scan, '\u00e9t\u00e9').range.column).toBe(5);
  });

  it.each(ALL)('are the same with CRLF line endings: %s', (_name, content) => {
    const unix = content.replace(/\r/g, '');
    expect(scanYaml(unix.replace(/\n/g, '\r\n'))).toEqual(scanYaml(unix));
  });
});

describe('text that cannot be read', () => {
  /** Scan a text with a line that is refused, and check the promises hold. */
  function broken(content: string): YamlScan {
    const scan = scanYaml(content);
    expect(brokenPromise(content, scan)).toBeNull();
    return scan;
  }

  it.each([
    ['a second colon in a plain value', '  msg: echo foo: bar'],
    ['a colon in quotes that are part of a plain value', "  shell: echo 'a: b'"],
    ['a colon that ends a plain value', '  msg: careful:'],
    ['an item on the line of its key', '  notify: - restart'],
    ['a template with no quotes around it', '  msg: {{ dummy }}'],
    ['text after a template with no quotes', '  path: {{ dir }}/dummy'],
    ['text after a closing quote', '  msg: "a" dummy'],
    ['text with no key', '  dummy'],
    ['a key with no space after its colon', '  msg:dummy'],
    ['a tab for indentation', '\tmsg: dummy'],
    ['a statement of a template', '{% if dummy %}'],
    ['an indentation of no open collection', ' msg: dummy'],
  ])('costs only its own line: %s', (_name, line) => {
    const scan = broken(lines('- hosts:', '    a', '  ping:', line, '  after: 1', '- next: 2'));
    expect(scan.unplacedLines).toEqual([4]);
    expect(plain(at(scan, 0, 'after'))).toBe('1');
    expect(plain(at(scan, 1))).toEqual({ next: '2' });
  });

  it('reports a key or a line below a plain value that already ended', () => {
    expect(broken(lines('a: b', '  c: dummy', 'd: 1')).unplacedLines).toContain(2);
    expect(broken(lines('a: b # c', '  dummy', 'd: 1')).unplacedLines).toEqual([2]);
    expect(broken(lines('a: 1', '- dummy', 'd: 1')).unplacedLines).toEqual([2]);
  });

  it.each([
    ['a sequence', ['b: [x,', '  dummy, { y: 1 }']],
    ['a mapping', ['b: { x: 1,', '  y: dummy']],
    ['a mapping that stops inside a quote', ['b: { x: 1,', '  y: "dummy }']],
    ['a double quote', ['b: "x', '  dummy']],
    ['a single quote', ["b: 'x", "  it''s dummy"]],
  ])('reports every line of one that never closes, and reads what is around it: %s', (_name, open) => {
    const scan = broken(lines('---', 'a: 1', ...open, '---', 'c: 2'));
    expect(scan.unplacedLines).toEqual([3, 4]);
    expect(scan.documents).toHaveLength(2);
    expect(plain(at(scan, 'a'))).toBe('1');
    expect(plain(scan.documents[1]!)).toEqual({ c: '2' });
  });

  it('reports a directive and a key that is a collection', () => {
    const scan = broken(lines('%YAML 1.2', '---', 'a: 1', '? [b, c]', ': dummy'));
    expect(scan.unplacedLines).toEqual(expect.arrayContaining([1, 4, 5]));
    expect(plain(at(scan, 'a'))).toBe('1');
  });

  it.each(ALL)('leaves no letter unaccounted for: %s', (name, content) => {
    const scan = scanYaml(content);
    expect(brokenPromise(content, scan)).toBeNull();
    if (name in READABLE) expect(scan.unplacedLines).toEqual([]);
  });

  it.each(ALL)('nor when it is cut short at any character: %s', (_name, content) => {
    for (let end = 0; end < content.length; end++) {
      const cut = content.slice(0, end);
      const wrong = brokenPromise(cut, scanYaml(cut));
      if (wrong) expect.fail(`${wrong}\nin ${JSON.stringify(cut)}`);
    }
  });

  it.each(ALL)('nor when characters are thrown into it: %s', (_name, content) => {
    const next = random(11);
    const odd = ['"', "'", '[', ']', '{', '}', ':', ': ', ' #', '- ', '|', '>', '\n', '\n  ', '\t', '!', '&', '*', ',', '?', '%', '\r', '\\', '---\n', 'x'];
    for (let round = 0; round < 300; round++) {
      let mixed = content;
      for (let i = 0; i < 1 + round % 3; i++) {
        const place = Math.floor(next() * (mixed.length + 1));
        const dropped = Math.floor(next() * 3);
        mixed = mixed.slice(0, place) + odd[Math.floor(next() * odd.length)]! + mixed.slice(place + dropped);
      }
      const wrong = brokenPromise(mixed, scanYaml(mixed));
      if (wrong) expect.fail(`${wrong}\nin ${JSON.stringify(mixed)}`);
    }
  });

  it('nor when a line that is refused opens something, wherever it stands', () => {
    const next = random(23);
    const pick = <T>(from: T[]): T => from[Math.floor(next() * from.length)]!;
    /** What stands before the refused line, and the indentation of a key there. */
    const before: Array<[string, number]> = [
      ['- name: x', 2], ['- vars:', 2], ['a: 1', 0], ['a:\n  b: 1', 2], ['a:\n  b:', 2], ['a:\n  b:', 0], ['a:\n- b\n- c:', 2],
    ];
    const refusals = ['{{ x }}_y: ', 'msg: a: ', '"a" b: ', '@a: ', '? a: '];
    const openers = ['', '# note', '|', '>-', '|2 # note', '!vault |', '&a >+', '"start', "'start", '[a,', '{ a: 1,'];
    const under = ['# token dummy', 'password: dummy', '- item: dummy', 'dummy words', '- dummy', 'k: |', ''];
    for (let round = 0; round < 1500; round++) {
      const [start, indent] = pick(before);
      const opener = pick(openers);
      const refused = ' '.repeat(indent) + pick(refusals) + opener;
      const body = Array.from({ length: 1 + Math.floor(next() * 4) }, () => ' '.repeat(indent + 1 + Math.floor(next() * 5)) + pick(under));
      const after = ' '.repeat(indent) + 'after: 1';
      const content = lines(start, refused, ...body, after);
      const scan = scanYaml(content);
      const said = JSON.stringify(content);
      expect(brokenPromise(content, scan), said).toBeNull();
      const first = start.split('\n').length + 1;
      const isBlank = (line: number): boolean => line > first && !body[line - first - 1]!.trim();
      const lost = [refused, ...body].map((_, i) => first + i).filter((line) => !isBlank(line));
      expect(scan.unplacedLines, said).toEqual(expect.arrayContaining(lost));
      expect(scan.comments, said).toEqual([]);
      // What a quote or a bracket left open costs further down is not promised.
      if (/^["'[{]/.test(opener)) continue;
      expect(scan.unplacedLines.filter((line) => !isBlank(line) || line > first + body.length), said).toEqual(lost);
      expect(scan.documents.map(plain), said).toEqual(readAll(lines(start, after)));
    }
  });

  it('never makes a tree too deep to walk', () => {
    for (const opening of ['[', '{a: ', '- ', '? ', '[{a: ']) {
      const content = opening.repeat(50_000) + 'dummy\n';
      expect(brokenPromise(content, scanYaml(content)), opening).toBeNull();
    }
    const closed = '['.repeat(50_000) + 'dummy' + ']'.repeat(50_000);
    expect(brokenPromise(closed, scanYaml(closed))).toBeNull();
  });
});

describe('what a refused line opens', () => {
  /** The lines reported, the comments and the documents, once the promises are checked. */
  function outcome(content: string): { unplaced: number[]; comments: string[]; documents: unknown[] } {
    const scan = scanYaml(content);
    expect(brokenPromise(content, scan)).toBeNull();
    return {
      unplaced: scan.unplacedLines,
      comments: scan.comments.map((range) => covered(content, range)),
      documents: scan.documents.map(plain),
    };
  }

  it.each([
    ['a templated key', '{{ app }}.conf: |'],
    ['a second colon', 'shell: echo foo: |'],
    ['a folded one', 'shell: echo foo: >-'],
    ['an indentation and a comment in the header', 'shell: echo foo: |2- # why'],
    ['a vault value', '{{ app }}_password: !vault |'],
  ])('takes the text of a block scalar with it: %s', (_name, refused) => {
    expect(outcome(lines('- name: x', `  ${refused}`, '    # token dummy', '    a b', '    password: dummy', '  after: 1')))
      .toEqual({ unplaced: [2, 3, 4, 5], comments: [], documents: [[{ name: 'x', after: '1' }]] });
  });

  it.each([
    ['a double quote', '{{ app }}: "start', '    password: dummy"'],
    ['a single quote', "msg: a: 'start", "    password: dummy'"],
    ['a bracket', 'msg: a: [x,', '    password: dummy ]'],
    ['a brace', '{{ app }}: { x: 1,', '    password: dummy }'],
  ])('takes the lines under an open quote or bracket with it: %s', (_name, refused, last) => {
    const { unplaced, comments, documents } = outcome(lines('- name: x', `  ${refused}`, '    # token dummy', last, '---', 'b: 1'));
    expect({ unplaced, comments, documents }).toEqual({ unplaced: [2, 3, 4], comments: [], documents: [[{ name: 'x' }], { b: '1' }] });
  });

  it('takes nothing when it only looks as if it opened something', () => {
    // A pipe that ends a plain value, a quote inside a word, a header in a comment.
    expect(read(lines('- shell: echo foo |', '    grep b', '  after: 1'))).toEqual([{ shell: 'echo foo | grep b', after: '1' }]);
    for (const refused of ["msg: note: don't", 'msg: a: b # c: |', 'msg: a: "b"', 'msg: a: [b]']) {
      expect(outcome(lines('- name: x', `  ${refused}`, '  after: 1', '  # note')), refused)
        .toMatchObject({ unplaced: [2], documents: [[{ name: 'x', after: '1' }]] });
    }
  });

  it('takes the lines under it with it when a tab indents it', () => {
    for (const opener of ['shell: |', 'shell: !vault >-', 'settings:']) {
      expect(outcome(lines('- name: x', `\t${opener}`, '    # token dummy', '\t  # another', '    password: dummy', '- next: 1')), opener)
        .toEqual({ unplaced: [2, 3, 4, 5], comments: [], documents: [[{ name: 'x' }, { next: '1' }]] });
    }
    expect(outcome(lines('- name: x', '\tmsg: "start', '    # token dummy', '    password: dummy"', '---', 'b: 1')))
      .toEqual({ unplaced: [2, 3, 4], comments: [], documents: [[{ name: 'x' }], { b: '1' }] });
  });

  it('takes only the line itself when a tab indents it and it opens nothing', () => {
    expect(outcome(lines('- name: x', '\tshell: y', '  # note', '  after: 1')))
      .toEqual({ unplaced: [2], comments: ['# note'], documents: [[{ name: 'x', after: '1' }]] });
  });

  it('takes the children of a key with it, and gives them to no other key', () => {
    for (const key of ['{{ env }}_settings:', '{{ env }}_settings: # note', 'msg: careful:']) {
      expect(outcome(lines('- vars:', `  ${key}`, '    password: x', '    deep:', '      - y', '  after: 1')), key)
        .toEqual({ unplaced: [2, 3, 4, 5], comments: [], documents: [[{ vars: null, after: '1' }]] });
    }
  });

  it('takes the items beside a key with it too', () => {
    expect(outcome(lines('- vars:', '  {{ env }}_list:', '  - password: x', '    user: y', '  after: 1')))
      .toEqual({ unplaced: [2, 3, 4], comments: [], documents: [[{ vars: null, after: '1' }]] });
    expect(outcome(lines('a:', '- b', '{{ c }}:', '- dummy', '- dummy', 'd: 1')))
      .toEqual({ unplaced: [3, 4, 5], comments: [], documents: [{ a: ['b'], d: '1' }] });
  });

  it('leaves a value to its key past the statement of a template', () => {
    expect(outcome(lines('- vars:', '  {% if x %}', '    password: x', '{% endif %}', '  after: 1')))
      .toEqual({ unplaced: [2, 4], comments: [], documents: [[{ vars: { password: 'x' }, after: '1' }]] });
    expect(outcome(lines('a:', '{% if x %}', '- b', '{% endif %}', '- c')))
      .toEqual({ unplaced: [2, 4], comments: [], documents: [{ a: ['b', 'c'] }] });
  });

  it('takes the text of a block scalar in a place where no key can be', () => {
    expect(outcome(lines('- a: 1', ' k: |', '    secret: x', '    # dummy', '- b: 2')))
      .toEqual({ unplaced: [2, 3, 4], comments: [], documents: [[{ a: '1' }, { b: '2' }]] });
  });
});

describe('a refused line that starts with a dash', () => {
  function outcome(content: string): { unplaced: number[]; documents: unknown[] } {
    const scan = scanYaml(content);
    expect(brokenPromise(content, scan)).toBeNull();
    return { unplaced: scan.unplacedLines, documents: scan.documents.map(plain) };
  }

  it('ends the item before it, and holds nothing', () => {
    expect(outcome(lines('- name: one', '  shell: y', '- name: a: b', '  shell: x', '  vars:', '    c: 1', '- name: two')))
      .toEqual({ unplaced: [3, 4, 5, 6], documents: [[{ name: 'one', shell: 'y' }, null, { name: 'two' }]] });
  });

  it('does so beside the key that holds the sequence, and in one inside another', () => {
    expect(outcome(lines('tasks:', '- name: one', '- {{ name }}: b', '  shell: x', 'roles:', '- c')))
      .toEqual({ unplaced: [3, 4], documents: [{ tasks: [{ name: 'one' }, null], roles: ['c'] }] });
    expect(outcome(lines('- name: one', '  loop:', '    - a', '    - b: c: d', '      e: 1', '    - f', '  shell: y', '- g')))
      .toEqual({ unplaced: [4, 5], documents: [[{ name: 'one', loop: ['a', null, 'f'], shell: 'y' }, 'g']] });
  });

  it('does so as the first item, whose keys are not given to the key above', () => {
    expect(outcome(lines('- name: a: b', '  shell: x', '- name: two')))
      .toEqual({ unplaced: [1, 2], documents: [[null, { name: 'two' }]] });
    expect(outcome(lines('- hosts: all', '  tasks:', '    - name: a: b', '      shell: x', '    - name: two', '  roles:', '    - c')))
      .toEqual({ unplaced: [3, 4], documents: [[{ hosts: 'all', tasks: [null, { name: 'two' }], roles: ['c'] }]] });
  });

  it('is no item where none can stand', () => {
    expect(outcome(lines('a: 1', '- b: c: d', 'e: 1'))).toEqual({ unplaced: [2], documents: [{ a: '1', e: '1' }] });
  });

  it('is not what a quoted colon makes', () => {
    expect(outcome(lines('- name: one', '- name: "a: b"', '  shell: x')))
      .toEqual({ unplaced: [], documents: [[{ name: 'one' }, { name: 'a: b', shell: 'x' }]] });
  });
});

describe('a line break that only Ansible sees', () => {
  const BREAKS: Array<[string, string]> = [['a lone CR', '\r'], ['U+0085', '\u0085'], ['U+2028', '\u2028'], ['U+2029', '\u2029']];

  it.each(BREAKS)('costs its line, whatever it is in: %s', (_name, end) => {
    for (const line of [
      `# rotate monthly${end}db_password: dummy`,
      `x: 1 # note${end}db_password: dummy`,
      `x: 1${end}db_password: dummy`,
      `x: "a${end}db_password: dummy"`,
      `x: [a, b${end}]`,
      `x${end}y: 1`,
      `x: &a${end}b 1`,
    ]) {
      const content = lines('a: 1', line, 'b: 2');
      const scan = scanYaml(content);
      expect(scan.unplacedLines, JSON.stringify(line)).toEqual([2]);
      expect(scan.comments.filter((range) => ODD_BREAK.test(covered(content, range))), JSON.stringify(line)).toEqual([]);
      expect(plain(at(scan, 'a'))).toBe('1');
      expect(plain(at(scan, 'b'))).toBe('2');
    }
  });

  it.each(BREAKS)('costs a line of a block scalar: %s', (_name, end) => {
    const scan = scanYaml(lines('a: |', `  x${end}db_password: dummy`, 'b: 2'));
    expect(scan.unplacedLines).toContain(2);
    expect(plain(at(scan, 'b'))).toBe('2');
  });

  it.each(BREAKS)('takes with its line what the text after it opens: %s', (_name, end) => {
    for (const line of [`# rotate monthly${end}db_password: |`, `x: 1${end}settings:`]) {
      const scan = scanYaml(lines('a:', line, '  # token dummy', '  password: dummy', 'b: 2'));
      expect(scan.unplacedLines, JSON.stringify(line)).toEqual([2, 3, 4]);
      expect(scan.comments).toEqual([]);
      expect(scan.documents.map(plain)).toEqual([{ a: null, b: '2' }]);
    }
  });

  it('is not the CR of a CRLF', () => {
    expect(readAll('# one\r\na: 1 # two\r\nb: "c\r\n  d"\r\n')).toEqual([{ a: '1', b: 'c d' }]);
  });

  it('is a CR before a CRLF', () => {
    expect(scanYaml('a: 1\r\r\nb: 2\r\n').unplacedLines).toEqual([1]);
  });
});

describe('text that broke the scanner once', () => {
  it('stops at a quote left open in a bracket', () => {
    expect(scanYaml('a: ["x').unplacedLines).toEqual([1]);
    expect(scanYaml(lines("a: {b: 'x", '  c', '---', 'd: 1')).unplacedLines).toEqual([1, 2]);
  });

  it('refuses a tag, an anchor or an alias that something has run into', () => {
    for (const line of ['a: &b\rase', 'a: &1\u2028b', 'a: !vault"x"', "a: !vault'x'", '{ &name: curl }', 'a: [!unsafe:, g]', '- *ping:']) {
      const content = lines(line);
      const scan = scanYaml(content);
      expect(scan.unplacedLines, JSON.stringify(line)).toEqual([1]);
      expect(brokenPromise(content, scan), JSON.stringify(line)).toBeNull();
    }
    expect(read(lines('- { &name k: curl }', '- [!unsafe x, g]', '- *ping'))).toEqual([{ k: 'curl' }, ['x', 'g'], '*ping']);
  });

  it('reads what follows a document marker on its line', () => {
    const content = lines('--- z', '--- # last', 'a: 1');
    expect(readAll(content)).toEqual(['z', { a: '1' }]);
    expect(scanYaml(content).comments).toEqual([{ line: 2, column: 4, endLine: 2, endColumn: 10 }]);
  });

  it('gives the anchor before a key to the key, and its column to the mapping', () => {
    const inItem = lines('- &x a: 1', '  b: 2');
    expect(read(inItem)).toEqual([{ a: '1', b: '2' }]);
    expect(keyAt(scanYaml(inItem), 0, 'a')).toMatchObject({ anchor: 'x', range: { line: 1, column: 5, endLine: 1, endColumn: 6 } });
    const below = lines('a:', ' &a b:', '    c: 1', ' d: 2');
    expect(read(below)).toEqual({ a: { b: { c: '1' }, d: '2' } });
    expect(keyAt(scanYaml(below), 'a', 'b').anchor).toBe('a');
  });

  it('takes no text without indentation into a block scalar at the top', () => {
    const content = lines('>-', '# two');
    const scan = scanYaml(content);
    expect(scan.unplacedLines).toEqual([]);
    expect(scan.documents).toMatchObject([{ style: 'folded', text: '' }]);
    expect(scan.comments).toEqual([{ line: 2, column: 0, endLine: 2, endColumn: 5 }]);
    expect(read(lines('>-', '  # two'))).toBe('# two');
  });

  it('reads a pair in a sequence in brackets as a mapping', () => {
    const scan = scanYaml(lines('[a: b, c]'));
    expect(scan.unplacedLines).toEqual([]);
    expect(scan.documents.map(plain)).toEqual([[{ a: 'b' }, 'c']]);
    expect(at(scan, 0)).toMatchObject({ kind: 'mapping', range: { line: 1, column: 1, endLine: 1, endColumn: 5 } });
  });

  it('puts a comment after the header of a block scalar inside its range', () => {
    const content = lines('a: | # c', '  x');
    const scan = scanYaml(content);
    expect(at(scan, 'a').range).toEqual({ line: 1, column: 3, endLine: 2, endColumn: 3 });
    expect(scan.comments).toEqual([{ line: 1, column: 5, endLine: 1, endColumn: 8 }]);
    expect(brokenPromise(content, scan)).toBeNull();
    // The check lets nothing else overlap: not a comment inside the text, nor one on another scalar.
    const lying = (line: number, column: number, endColumn: number): YamlScan =>
      ({ ...scan, comments: [...scan.comments, { line, column, endLine: line, endColumn }] });
    const hashed = lines('a: | # c', '  # x');
    expect(brokenPromise(hashed, { ...scanYaml(hashed), comments: lying(2, 2, 5).comments })).toMatch('two ranges');
    const quoted = lines('a: "b # c"');
    expect(brokenPromise(quoted, { ...scanYaml(quoted), comments: [{ line: 1, column: 6, endLine: 1, endColumn: 10 }] })).toMatch('two ranges');
  });
});

describe('the time a large file takes', () => {
  const SMALL = 60_000;
  const TIMES = 8;

  /** A unit repeated to about a size. */
  const fill = (unit: string, size: number): string => unit.repeat(Math.ceil(size / unit.length));
  /** Levels of keys, each deeper than the last, over and over. */
  const stairs = lines(...Array.from({ length: 40 }, (_, i) => `${' '.repeat(i)}k${i}:`)).trimEnd() + ' end\n';

  /** The same text on each line, indented one space more than on the last. */
  const deeper = (text: string, size: number): string =>
    lines(...Array.from({ length: Math.floor(Math.sqrt(2 * size)) }, (_, i) => ' '.repeat(i) + text));

  const SHAPES: Record<string, (size: number) => string> = {
    'tasks one after another': (size) =>
      fill(lines('- name: Install a package # why', '  apt: { name: "{{ item }}", state: present }', '  loop: [a, b]', '  shell: |', '    echo: 1', ''), size),
    'one long plain value': (size) => 'a: ' + fill('word x:y#', size) + '\nb: 1\n',
    'one long quoted value': (size) => 'a: "' + fill("it's \\\" # [x]: ", size) + '"\nb: 1\n',
    'one long line in brackets': (size) => 'a: [' + fill('{ b: "c", d: [e] }, ', size) + ']\nb: 1\n',
    'one long run of spaces': (size) => 'a: b' + ' '.repeat(size) + 'c' + ' '.repeat(size) + '\nb: 1\n',
    'one long line of colons': (size) => fill('a: ', size) + '\n',
    'one value over many lines': (size) => 'a: b\n' + fill('  more words\n', size) + 'c: 1\n',
    'one quoted value over many lines': (size) => 'a: "b\n' + fill('  key: word # x\n\n', size) + '"\nc: 1\n',
    'one block scalar': (size) => 'a: |\n' + fill('  key: "word\n\n', size) + 'c: 1\n',
    'one flow collection over many lines': (size) => 'a: [\n' + fill('  { b: c }, # d\n', size) + ']\nc: 1\n',
    'keys nested and closed again': (size) => fill(stairs, size),
    'dashes nested on one line': (size) => fill('- ', size) + 'a\n',
    'brackets nested on one line': (size) => fill('[', size) + 'a\n',
    'a quote left open on each line': (size) => fill('- "word\n', size),
    'both quotes left open in turn': (size) => fill('- "word\n- \'word\n- a\n', size),
    'a bracket left open on each line': (size) => fill('- [word, { a: b\n', size),
    'a quote left open in a bracket on each line': (size) => fill('- [word, "a\n- b\n', size),
    'empty lines': (size) => 'a:\n' + fill('\n  \n', size) + '  b: 1\n',
    // The next three are smaller: at full size, one that is quadratic takes minutes.
    'spaces after a long line in brackets': (size) => 'a: [' + fill('x,', size / 20) + ' '.repeat(size / 20) + '\n]\n',
    'spaces after quotes in brackets': (size) => 'a: [' + fill('"x",', size / 20) + ' '.repeat(size / 20) + '\n]\n',
    'spaces after a long line in braces': (size) => 'a: {' + fill('x: y,', size / 20) + ' '.repeat(size / 20) + '\n}\n',
    'spaces after keys and comments': (size) => fill(`a: b${' '.repeat(200)}\n"c": 'd' # e${' '.repeat(200)}\n`, size),
    'a bracket left open after each key': (size) => fill('k: [a,\n', size),
    'brackets left open and closed in turn': (size) => 'a: [[[\n' + fill(']\n  b: [[[\n', size),
    'lines each one space deeper': (size) => deeper('k:', size),
    'refused lines each one space deeper': (size) => deeper('{{ k }}: |', size),
    'refused keys each one space deeper': (size) => deeper('{{ k }}:', size),
    'quotes left open each one space deeper': (size) => deeper('{{ k }}: "x', size),
    'refused lines that open something': (size) => fill('{{ k }}: |\n  a: b\n{{ k }}:\n- c\n- d: e: f\n  g: 1\n', size),
    'comments and markers': (size) => fill('# word\n---\n&a !b\n', size),
  };

  it.each(Object.entries(SHAPES))('grows with its size and no faster: %s', { timeout: 60_000 }, (_name, make) => {
    const best = (content: string): number => {
      let fastest = Infinity;
      for (let run = 0; run < 3; run++) {
        const started = performance.now();
        scanYaml(content);
        fastest = Math.min(fastest, performance.now() - started);
      }
      return fastest;
    };
    const small = make(SMALL);
    const large = make(SMALL * TIMES);
    expect(brokenPromise(small, scanYaml(small))).toBeNull();
    // Eight times the size costs eight times the time, and a pass over the
    // file for each line sixty-four. Three times over what it should be leaves
    // room for a busy machine; under 5 ms the smaller time is mostly noise.
    const least = Math.max(best(small), 5);
    expect(best(large)).toBeLessThan(least * TIMES * 3);
  });
});
