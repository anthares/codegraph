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

import { HIDDEN_BREAK } from './yaml-line';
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

/**
 * Reading stops at the first line that cannot be read, and starts again at the
 * next document marker: a line that starts with `---` or `...`, with nothing or
 * white space after it. A guess at what the lines below belong to could show a
 * secret or link the wrong task.
 */
export interface YamlScan {
  /**
   * The top value of each document, in order. A document with no value is left
   * out. One with a line that cannot be read holds exactly what it would if the
   * text ended just before that line, and nothing of the line itself.
   */
  documents: YamlNode[];
  /**
   * Each comment, from its `#` to the end of its line, in order; none from an
   * unplaced line. One after the header of a block scalar that has text is
   * inside that scalar's range too. No other two of the keys, scalars, aliases
   * and comments overlap.
   */
  comments: YamlRange[];
  /**
   * In each document, the first line that cannot be read and every line after
   * it, up to the next marker or the end. Ascending, each once; blank lines may
   * be left out.
   *
   * Every letter and digit of the text is in the range of a key, a scalar, an
   * alias or a comment, or belongs to a tag or an anchor, or is on one of these
   * lines.
   *
   * - A quote or a bracket that cannot be read to its close, or has text after
   *   it, is refused from the line that opens it (the outermost one, when they
   *   nest); a block scalar with a bad header, from its header.
   * - A lone `\r`, U+0085, U+2028 or U+2029 ends a line for Ansible and not
   *   here, so a line holding one is refused, wherever it is. A plain or a
   *   block scalar ends before such a line.
   * - Directives, keys that are not scalars, and a marker's line with something
   *   unreadable after the marker are refused. So may be anything nested more
   *   than 64 levels deep; the tree is never deeper than 256, so it can be
   *   walked by recursion.
   *
   * Ansible refuses most such files whole. Known limit: it does read a few valid
   * forms that are refused here, which are a directive, an explicit `? key`, an
   * alias or a collection as a key, a value on the line below its key and no
   * deeper (a sequence aside), one of those odd line breaks inside quotes or the
   * text of a block scalar, and very deep nesting.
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

  const unreadable = Uint8Array.from(lines, (line) => (HIDDEN_BREAK.test(line) ? 1 : 0));

  // The promise of `unplacedLines` is checked, not trusted. No text is known
  // that breaks it; if one does, the lines at fault are declared unreadable and
  // the text is read again, so that the tree and the comments stop there too.
  for (let attempt = 0; attempt < 2; attempt++) {
    const { documents, comments, properties, refused } = new YamlReader({ lines, terminated, unreadable }).read();
    const shown = [...comments, ...properties];
    for (const document of documents) collectScalars(document, shown);
    const accounted = new Uint8Array(content.length);
    for (const { line, column, endLine, endColumn } of shown) {
      accounted.fill(1, offsets[line - 1]! + column, offsets[endLine - 1]! + endColumn);
    }
    const unplacedLines: number[] = [];
    let isKept = true;
    lines.forEach((text, i) => {
      if (refused[i]) unplacedLines.push(i + 1);
      else if (hasStray(text, accounted, offsets[i]!)) {
        unreadable[i] = 1;
        isKept = false;
      }
    });
    if (isKept) return { documents, comments, unplacedLines };
  }
  return { documents: [], comments: [], unplacedLines: lines.map((_, i) => i + 1) };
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
