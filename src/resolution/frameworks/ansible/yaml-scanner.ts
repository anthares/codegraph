/**
 * Reads the YAML that Ansible files are written in, and says where everything
 * it read stands in the text.
 *
 * Two kinds of caller share it. Extraction walks the tree: plays, tasks,
 * handlers, roles and variable keys, in the order they are written. Masking
 * needs the exact place of every key, value and comment, and the lines that
 * could not be read, because what cannot be placed must not be shown.
 *
 * Reading never throws, whatever the text. It costs in proportion to the size
 * of the text, whatever its shape (docs/design/large-file-performance.md).
 *
 * The parser is in `yaml-reader.ts`. It need not be trusted with the promise
 * made by `unplacedLines`: that is checked here, on what it returns.
 */

import { YamlReader } from './yaml-reader';

/**
 * A piece of the text. Lines count from 1 and columns from 0, as a graph
 * node's do; `endColumn` is the column just past the last character.
 *
 * A column is an index into the line as it is written (UTF-16 units), so a
 * byte order mark takes column 0 of line 1. A line ends at `\n` or `\r\n`, and
 * the `\r` is not part of it: a file gives the same result with either ending.
 */
export interface YamlRange {
  line: number;
  column: number;
  endLine: number;
  endColumn: number;
}

/** What every value has. */
interface YamlValue {
  /**
   * The value itself: quotes, brackets and a block scalar's `|` or `>` are in
   * it; its tag, its anchor and a comment after it are not. A block mapping
   * starts at its first key and a block sequence at its first `-`. A
   * collection ends where its last key or value does, or after its closing
   * bracket. A block scalar ends at the end of its last line that is not
   * blank, or of its header when it has no such line.
   */
  range: YamlRange;
  /** The tag as written, such as `!vault`, `!unsafe` or `!!str`. */
  tag?: string;
  /** The name an anchor gives the value: `base` for `&base`. */
  anchor?: string;
}

export interface YamlScalar extends YamlValue {
  kind: 'scalar';
  /** `literal` is a `|` block, `folded` a `>` block. */
  style: 'plain' | 'single' | 'double' | 'literal' | 'folded';
  /**
   * The string YAML reads: quotes removed and escapes resolved, the lines of a
   * multi-line scalar folded, a block scalar's indentation removed and its
   * chomping applied. It is never converted: `yes`, `~` and `0644` stay as
   * written.
   */
  text: string;
  /** Whether the text holds a Jinja opening: `{{`, `{%` or `{#`. */
  templated: boolean;
}

/** `*name`. It is not followed. */
export interface YamlAlias extends YamlValue {
  kind: 'alias';
  name: string;
}

export interface YamlEntry {
  /** A merge key is an ordinary key whose text is `<<`. */
  key: YamlScalar;
  /** `null` when nothing is written after the key. */
  value: YamlNode | null;
}

export interface YamlMapping extends YamlValue {
  kind: 'mapping';
  /** Written in braces. */
  flow: boolean;
  /** In the order written. A key written twice is there twice. */
  entries: YamlEntry[];
}

export interface YamlSequence extends YamlValue {
  kind: 'sequence';
  /** Written in brackets. */
  flow: boolean;
  /** In the order written; `null` for a `-` with nothing after it. */
  items: Array<YamlNode | null>;
}

export type YamlNode = YamlScalar | YamlAlias | YamlMapping | YamlSequence;

export interface YamlScan {
  /** The top value of each document, in order. A document with no value is left out. */
  documents: YamlNode[];
  /** Each comment, from its `#` to the end of its line, in order. */
  comments: YamlRange[];
  /**
   * The lines that could not be read, ascending, each once. Blank lines may be
   * left out.
   *
   * Every letter and digit of the text is in the range of a key, a scalar, an
   * alias or a comment, or belongs to a tag or an anchor, or is on one of
   * these lines. So a caller that shows only ranges it chose, and nothing from
   * these lines, shows nothing it did not mean to.
   *
   * What is on such a line may or may not be in the tree as well; the line
   * wins. A line that cannot be read closes no collection, wherever it is
   * indented, so it costs only itself when the next one stands where a key or
   * an item of an open one would. A quote or bracket that is never closed costs
   * at least the lines indented under it, and at most every line up to the next
   * document marker; so may one that closes on a later line with text after it.
   * So does a block scalar whose header cannot be read, or that stands where
   * nothing can: the lines indented under it are its text, never keys.
   *
   * YAML that Ansible files have no use for is reported here instead of being
   * read: directives, and keys that are not scalars. So may be anything
   * nested more than 64 levels deep; the tree is never deeper than 256, so it
   * can be walked by recursion.
   */
  unplacedLines: number[];
}

/** Read a whole YAML file. */
export function scanYaml(content: string): YamlScan {
  const lines = content.split('\n');
  const terminated = lines[lines.length - 1] === '';
  if (terminated) lines.pop();
  const offsets: number[] = [];
  let offset = 0;
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]!;
    offsets.push(offset);
    offset += line.length + 1;
    // The `\r` belongs to the line ending, which the last line may not have.
    if (line.endsWith('\r') && (terminated || i < lines.length - 1)) lines[i] = line.slice(0, -1);
  }

  const { documents, comments, properties, refused } = new YamlReader({ lines, terminated }).read();
  const shown = [...comments, ...properties];
  for (const document of documents) collectScalars(document, shown);

  // The promise of `unplacedLines`, kept whatever the reader did: every
  // character that nothing accounts for costs its line.
  const accounted = new Uint8Array(content.length);
  for (const { line, column, endLine, endColumn } of shown) {
    accounted.fill(1, offsets[line - 1]! + column, offsets[endLine - 1]! + endColumn);
  }
  const unplacedLines: number[] = [];
  lines.forEach((text, i) => {
    if (refused[i] || hasStray(text, accounted, offsets[i]!)) unplacedLines.push(i + 1);
  });
  return { documents, comments, unplacedLines };
}

/** What may stand between values: white space, a byte order mark, and the marks of YAML's structure. */
const STRUCTURE = ' \t\ufeff-:.,[]{}';

/** Whether a line holds a character that is in no range and is not structure. */
function hasStray(text: string, accounted: Uint8Array, offset: number): boolean {
  for (let i = 0; i < text.length; i++) {
    if (!accounted[offset + i] && !STRUCTURE.includes(text[i]!)) return true;
  }
  return false;
}

/** Add the place of every key, scalar and alias under a value. The tree is never too deep for this. */
function collectScalars(node: YamlNode, into: YamlRange[]): void {
  if (node.kind === 'scalar' || node.kind === 'alias') {
    into.push(node.range);
  } else if (node.kind === 'mapping') {
    for (const { key, value } of node.entries) {
      into.push(key.range);
      if (value) collectScalars(value, into);
    }
  } else {
    for (const item of node.items) if (item) collectScalars(item, into);
  }
}
