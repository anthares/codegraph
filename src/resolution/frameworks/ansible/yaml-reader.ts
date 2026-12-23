/**
 * The parser behind `scanYaml`: one pass down the lines of the text.
 *
 * A line of block YAML has one shape: dashes, then perhaps a key, then perhaps
 * a value, which may run on over the lines below. Such a line is read whole
 * before anything is added to the tree, so one that cannot be read leaves the
 * tree and the open collections as they were.
 *
 * Where YAML's rules and what Ansible accepts differ, this follows PyYAML,
 * which is what Ansible reads its files with.
 *
 * **Cost.** Only a quote or a bracket can read far ahead and then fail, and
 * the lines it read are then read again. If each could do so, a file with one
 * left open on every line would cost the square of its size. So the first may
 * read to the end of the document, and while the reader is still within the
 * lines it read (`rereadUntil`), another may read only the lines indented
 * under it, which are given up with it. No line is read more than a few times.
 */

import type { YamlEntry, YamlMapping, YamlNode, YamlRange, YamlScalar, YamlSequence } from './yaml-scanner';

/** The text cut into lines, without their endings. */
export interface YamlText {
  lines: string[];
  /** Whether the last line has a line ending. */
  terminated: boolean;
}

export interface YamlReading {
  documents: YamlNode[];
  comments: YamlRange[];
  /** The place of each tag and anchor. */
  properties: YamlRange[];
  /** 1 for each line, counted from 0, that was refused. */
  refused: Uint8Array;
}

/**
 * How deep collections may nest, in blocks and in brackets. A pair in a
 * sequence, `[a: b]`, is a mapping of its own, so a bracket can count twice:
 * the tree is at most 90 + 2 * 70 levels and a scalar, below the 256 promised.
 */
const MAX_BLOCK_DEPTH = 90;
const MAX_FLOW_DEPTH = 70;

const FLOW_MARKS = ',[]{}';
/** What no plain scalar starts with. */
const NOT_PLAIN = ',[]{}#&*!|>\'"%@`';
const TEMPLATE_OPENING = /\{[{%#]/;
const BLOCK_HEADER = /^[|>](?:[+-][1-9]?|[1-9][+-]?)?$/;
const ESCAPE = /\\(?:x[\da-fA-F]{2}|u[\da-fA-F]{4}|U[\da-fA-F]{8}|.)/gsu;
const ESCAPED: Record<string, string> = {
  '0': '\0', a: '\x07', b: '\b', t: '\t', '\t': '\t', n: '\n', v: '\v', f: '\f', r: '\r', e: '\x1b',
  ' ': ' ', '"': '"', '/': '/', '\\': '\\', N: '\x85', _: '\xa0', L: '\u2028', P: '\u2029',
};

/** The tag and the anchor written before a value. */
interface Properties {
  tag?: string;
  anchor?: string;
}

/** A block collection that may still grow, or the document that holds them all. */
interface Open {
  /** `null` for the document. */
  node: YamlMapping | YamlSequence | null;
  /** The indentation of its keys or dashes; -1 for the document. */
  indent: number;
  /** Whether its last key or dash has no value yet, so a line below may give it. */
  awaiting: boolean;
  /** The properties written for that value on a line of their own. */
  pending: Properties;
  /** Where the last thing in it ends. */
  endLine: number;
  endColumn: number;
}

/** Where a line goes: how many collections stay open, and what it is there. */
interface Place {
  depth: number;
  as: 'value' | 'key or item';
}

/** What a line of block YAML holds. */
interface BlockLine {
  line: number;
  /** The columns of its dashes. */
  dashes: number[];
  key: YamlScalar | null;
  /** The indentation its key gives a mapping: that of the key's tag or anchor when it has one. */
  indent: number;
  value: YamlNode | null;
  /** The properties of its value, which may be on a line below. */
  properties: Properties;
}

/** A bracket that is open, and what was read since its last comma. */
interface OpenFlow {
  node: YamlMapping | YamlSequence;
  key: YamlScalar | null;
  value: YamlNode | null;
  properties: Properties;
}

const isWhite = (text: string, column: number): boolean => text[column] === ' ' || text[column] === '\t';
const isWhiteOrEnd = (text: string, column: number): boolean => column >= text.length || isWhite(text, column);
const isFlowMark = (text: string, column: number): boolean => column < text.length && FLOW_MARKS.includes(text[column]!);
const isDash = (text: string, column: number): boolean => text[column] === '-' && isWhiteOrEnd(text, column + 1);
const isQuote = (text: string, column: number): boolean => text[column] === '"' || text[column] === "'";

/**
 * Whether the word of a tag, an anchor or an alias is one. With a quote, an odd
 * space or a last colon, a value or a key's colon has run into it. A bare `!` is
 * a tag; a bare `&` or `*` names nothing.
 */
const isName = (word: string): boolean => word !== '&' && word !== '*' && !/["'\s]|:$/.test(word);

/** Whether a colon here ends a key, rather than being a letter like any other. */
function isKeyColon(text: string, column: number, inFlow: boolean): boolean {
  return text[column] === ':' && (isWhiteOrEnd(text, column + 1) || (inFlow && isFlowMark(text, column + 1)));
}

function startsPlain(text: string, column: number, inFlow: boolean): boolean {
  const first = text[column]!;
  if (first === '-' || first === '?' || first === ':') {
    return !isWhiteOrEnd(text, column + 1) && !(inFlow && isFlowMark(text, column + 1));
  }
  return !NOT_PLAIN.includes(first);
}

/** Where a plain scalar stops on its line: at a key's colon, a comment, a bracket or a comma, or the end. */
function plainStop(text: string, from: number, inFlow: boolean): number {
  let column = from;
  for (; column < text.length; column++) {
    const char = text[column]!;
    if (char === ':' && isKeyColon(text, column, inFlow)) break;
    if (char === '#' && column > from && isWhite(text, column - 1)) break;
    if (inFlow && FLOW_MARKS.includes(char)) break;
  }
  return column;
}

/** `end`, moved back over the white space before it. */
function trimmedEnd(text: string, from: number, end: number): number {
  while (end > from && isWhite(text, end - 1)) end--;
  return end;
}

/** What stands between two lines of a scalar that is folded. */
const foldedBreak = (blankLines: number): string => (blankLines > 0 ? '\n'.repeat(blankLines) : ' ');

function unescaped(raw: string, quote: string): string {
  if (quote === "'") return raw.replace(/''/g, "'");
  if (!raw.includes('\\')) return raw;
  return raw.replace(ESCAPE, (escape) => {
    if (escape.length === 2) return ESCAPED[escape[1]!] ?? escape;
    const code = parseInt(escape.slice(2), 16);
    return code <= 0x10ffff ? String.fromCodePoint(code) : escape;
  });
}

/**
 * Look for the closing quote on one line. `close` is -1 when it is not there;
 * then `solid` is where the text ends once the white space after it is dropped,
 * and `joined` says that a backslash ends the line, so the next one follows on.
 */
function scanQuoted(text: string, from: number, quote: string): { close: number; solid: number; joined: boolean } {
  let solid = from;
  for (let column = from; column < text.length; column++) {
    const char = text[column]!;
    if (char === '\\' && quote === '"') {
      if (column === text.length - 1) return { close: -1, solid: column, joined: true };
      column++;
    } else if (char === quote) {
      if (quote === '"' || text[column + 1] !== "'") return { close: column, solid: column, joined: false };
      column++;
    } else if (char === ' ' || char === '\t') {
      continue;
    }
    solid = column + 1;
  }
  return { close: -1, solid, joined: false };
}

function rangeOf(line: number, column: number, endLine: number, endColumn: number): YamlRange {
  return { line: line + 1, column, endLine: endLine + 1, endColumn };
}

function scalar(style: YamlScalar['style'], text: string, range: YamlRange): YamlScalar {
  return { kind: 'scalar', range, style, text, templated: TEMPLATE_OPENING.test(text) };
}

/** Both sets of properties, or null when they give a value two tags or two anchors. */
function bothOf(a: Properties, b: Properties): Properties | null {
  if ((a.tag !== undefined && b.tag !== undefined) || (a.anchor !== undefined && b.anchor !== undefined)) return null;
  return { ...a, ...b };
}

export class YamlReader {
  private readonly lines: string[];
  /** 1 when a byte order mark stands before the first line. It is no indentation. */
  private readonly mark: number;
  /** For each line, how many spaces it starts with. */
  private readonly indents: Int32Array;
  /** For each line, the column of its first character that is not white; its length when it is blank. */
  private readonly firsts: Int32Array;

  private readonly documents: YamlNode[] = [];
  private readonly comments: YamlRange[] = [];
  private readonly properties: YamlRange[] = [];
  private readonly refused: Uint8Array;

  /** Where the reader stands. A value leaves it just past its end. */
  private line = 0;
  private column = 0;

  /** The document, then each block collection open in it, outermost first. */
  private open: Open[] = [];
  private root: YamlNode | null = null;

  /** The last line that something which then failed has read. See the cost, above. */
  private rereadUntil = -1;
  /** Whether a quote or bracket may read only the lines indented under it. */
  private confined = false;
  /** The indentation that lines under the value being read are deeper than. */
  private under = 0;
  /** Whether what failed goes on over the lines under it. */
  private leftOpen = false;

  constructor(private readonly text: YamlText) {
    this.lines = text.lines;
    this.mark = this.lines[0]?.startsWith('\ufeff') ? 1 : 0;
    this.refused = new Uint8Array(this.lines.length);
    this.indents = new Int32Array(this.lines.length);
    this.firsts = new Int32Array(this.lines.length);
    this.lines.forEach((line, i) => {
      const margin = this.marginOf(i);
      let column = margin;
      while (line[column] === ' ') column++;
      this.indents[i] = column - margin;
      while (isWhite(line, column)) column++;
      this.firsts[i] = column;
    });
    this.startDocument();
  }

  read(): YamlReading {
    while (this.line < this.lines.length) {
      this.column = this.firsts[this.line]!;
      if (this.isBlank(this.line)) this.line++;
      else if (this.isMarker(this.line)) this.readMarker();
      else if (this.lines[this.line]![this.column] === '#') this.endLine();
      else this.readBlockLine();
    }
    this.endDocument();
    return { documents: this.documents, comments: this.comments, properties: this.properties, refused: this.refused };
  }

  // --- Lines -----------------------------------------------------------------

  private marginOf(line: number): number {
    return line === 0 ? this.mark : 0;
  }

  private isBlank(line: number): boolean {
    return this.firsts[line]! >= this.lines[line]!.length;
  }

  /** Whether a line is `---` or `...`, alone or with something after a space. */
  private isMarker(line: number): boolean {
    const text = this.lines[line]!;
    const margin = this.marginOf(line);
    return (text.startsWith('---', margin) || text.startsWith('...', margin)) && isWhiteOrEnd(text, margin + 3);
  }

  /** The next line that is not blank, or the number of lines when there is none. */
  private nextWritten(line: number): number {
    do line++;
    while (line < this.lines.length && this.isBlank(line));
    return line;
  }

  private skipWhite(): void {
    const text = this.lines[this.line]!;
    while (isWhite(text, this.column)) this.column++;
  }

  /** Go to the next line if nothing but a comment is left on this one. */
  private endLine(): boolean {
    this.skipWhite();
    const text = this.lines[this.line]!;
    if (this.column < text.length) {
      if (text[this.column] !== '#') return false;
      this.readComment();
    }
    this.line++;
    return true;
  }

  private readComment(): void {
    const end = this.lines[this.line]!.length;
    this.comments.push(rangeOf(this.line, this.column, this.line, end));
    this.column = end;
  }

  // --- Documents and refused lines ---------------------------------------------

  private startDocument(): void {
    this.root = null;
    this.open = [{ node: null, indent: -1, awaiting: true, pending: {}, endLine: 0, endColumn: 0 }];
  }

  private endDocument(): void {
    this.closeTo(1);
    if (this.root) this.documents.push(this.root);
  }

  /** Read a `---`, which may have a value after it, or a `...`, which may not. */
  private readMarker(): void {
    this.endDocument();
    this.startDocument();
    const isEnd = this.lines[this.line]![this.column] === '.';
    this.column += 3;
    this.attempt(() => {
      if (isEnd) return this.endLine();
      this.skipWhite();
      const properties = this.readProperties(false);
      if (!properties) return false;
      const value = this.readInlineValue(-1, true);
      if (value === undefined || !this.endLine()) return false;
      this.give(value, properties);
      return true;
    });
  }

  private readBlockLine(): void {
    this.attempt(() => {
      const indent = this.indents[this.line]!;
      // YAML forbids a tab in the indentation: how deep it reaches is anyone's guess.
      if (this.marginOf(this.line) + indent !== this.column) return false;
      const place = this.placeFor(indent, isDash(this.lines[this.line]!, this.column));
      const read = this.parseBlockLine(place, indent);
      if (!place || !read || !this.endLine()) return false;
      this.add(read, place);
      return true;
    });
  }

  /**
   * Read from this line on, and refuse it if that fails. What was noted on the
   * way is dropped, since the lines after the first are read again.
   */
  private attempt(read: () => boolean): void {
    const first = this.line;
    const comments = this.comments.length;
    const properties = this.properties.length;
    this.confined = first <= this.rereadUntil;
    this.leftOpen = false;
    this.under = 0;
    if (read()) return;

    this.comments.length = comments;
    this.properties.length = properties;
    this.rereadUntil = Math.max(this.rereadUntil, this.line);
    const goesOn = this.leftOpen || this.line > first;
    this.refused[first] = 1;
    this.line = first + 1;
    if (!goesOn) return;
    // The lines under it are more of the same value, and not keys to be read.
    for (; this.line < this.lines.length && !this.isMarker(this.line); this.line++) {
      if (this.isBlank(this.line)) continue;
      if (this.indents[this.line]! <= this.under) return;
      this.refused[this.line] = 1;
    }
  }

  // --- Block collections -------------------------------------------------------

  /** Where a line with this indentation goes, or null when nothing is open there. */
  private placeFor(indent: number, dash: boolean): Place | null {
    const top = this.open[this.open.length - 1]!;
    if (top.awaiting) {
      // A sequence may stand at the same indentation as the key that holds it.
      const besideItsKey = dash && indent === top.indent && top.node?.kind === 'mapping';
      if (indent > top.indent || besideItsKey) return { depth: this.open.length, as: 'value' };
    }
    for (let i = this.open.length - 1; i > 0; i--) {
      const { node, indent: at } = this.open[i]!;
      if (at > indent) continue;
      if (at < indent) return null;
      if ((node!.kind === 'sequence') === dash) return { depth: i + 1, as: 'key or item' };
      // A key ends the sequence that stands beside the key before it.
      if (dash) return null;
    }
    return null;
  }

  /**
   * Read the dashes, the key and the value of a line, and add nothing. A line
   * with no place is read all the same: if a quote or a bracket is left open on
   * it, the lines below belong to that and must go with it.
   */
  private parseBlockLine(place: Place | null, indent: number): BlockLine | null {
    const text = this.lines[this.line]!;
    const margin = this.marginOf(this.line);
    const line = this.line;
    const dashes: number[] = [];
    let holder = place?.as === 'value' ? this.open[place.depth - 1]!.indent : indent;
    let fits = place !== null;

    while (this.column < text.length && '-?:'.includes(text[this.column]!) && isWhiteOrEnd(text, this.column + 1)) {
      // `? key` and `: value` on lines of their own are not supported.
      if (text[this.column] !== '-') fits = false;
      if (dashes.length === MAX_BLOCK_DEPTH) return null;
      dashes.push(this.column);
      holder = this.column - margin;
      this.column++;
      this.skipWhite();
    }
    this.under = Math.max(holder, 0);

    const keyIndent = this.column - margin;
    const properties = this.readProperties(false);
    if (!properties) return null;
    const start = this.readKeyOrQuoted();
    if (start === undefined) return null;

    const hasKey = start !== null && this.takeKeyColon(start);
    fits &&= hasKey || dashes.length > 0 || place!.as === 'value';
    fits &&= place!.depth + dashes.length + (hasKey ? 1 : 0) <= MAX_BLOCK_DEPTH;
    // Without a key or a dash, the properties join those written above.
    const above = dashes.length || hasKey || !fits ? {} : this.open[place!.depth - 1]!.pending;
    if (!bothOf(above, properties)) return null;

    let ofValue = properties;
    if (hasKey) {
      Object.assign(start!, properties);
      holder = keyIndent;
      this.under = Math.max(holder, 0);
      const afterColon = this.readProperties(false);
      if (!afterColon) return null;
      ofValue = afterColon;
    }
    const value = (hasKey ? null : start) ?? this.readInlineValue(holder, fits);
    if (value === undefined || !fits) return null;
    return { line, dashes, key: hasKey ? start : null, indent: keyIndent, value, properties: ofValue };
  }

  /**
   * Read a quoted scalar, which a key's colon may follow, or a plain one if a
   * colon does. `null` when there is neither, `undefined` when it cannot be read.
   */
  private readKeyOrQuoted(): YamlScalar | null | undefined {
    const text = this.lines[this.line]!;
    const from = this.column;
    if (isQuote(text, from)) return this.readQuoted();
    if (from >= text.length || !startsPlain(text, from, false)) return null;
    const stop = plainStop(text, from, false);
    if (text[stop] !== ':') return null;
    this.column = trimmedEnd(text, from, stop);
    return scalar('plain', text.slice(from, this.column), rangeOf(this.line, from, this.line, this.column));
  }

  /** Step past the colon that makes a key of what was just read, if there is one. */
  private takeKeyColon(key: YamlScalar): boolean {
    const text = this.lines[this.line]!;
    let column = this.column;
    while (isWhite(text, column)) column++;
    // A key stands on one line; the colon after a longer one is an error.
    if (key.range.line !== key.range.endLine || !isKeyColon(text, column, false)) return false;
    this.column = column + 1;
    this.skipWhite();
    return true;
  }

  /** Add a line that was read to the tree. */
  private add(read: BlockLine, place: Place): void {
    const { line, key } = read;
    const margin = this.marginOf(line);
    this.closeTo(place.depth);
    // The first dash, or the key, may be one more of a collection already open.
    let isNext = place.as === 'key or item';
    for (const column of read.dashes) {
      const range = rangeOf(line, column, line, column + 1);
      if (!isNext) this.openBlock({ kind: 'sequence', range, flow: false, items: [] }, column - margin);
      isNext = false;
      const top = this.open[this.open.length - 1]!;
      (top.node as YamlSequence).items.push(null);
      this.awaitValue(top, range);
    }
    if (key) {
      if (!isNext) this.openBlock({ kind: 'mapping', range: { ...key.range }, flow: false, entries: [] }, read.indent);
      const top = this.open[this.open.length - 1]!;
      (top.node as YamlMapping).entries.push({ key, value: null });
      this.awaitValue(top, key.range);
    }
    this.give(read.value, read.properties);
  }

  private openBlock(node: YamlMapping | YamlSequence, indent: number): void {
    this.give(node, {});
    this.open.push({ node, indent, awaiting: true, pending: {}, endLine: 0, endColumn: 0 });
  }

  /** Note that a collection now ends with this key or dash, whose value is not known yet. */
  private awaitValue(holder: Open, { endLine, endColumn }: YamlRange): void {
    Object.assign(holder, { awaiting: true, pending: {}, endLine, endColumn });
  }

  /** Give the innermost collection the value it awaits; without one, keep the properties for it. */
  private give(value: YamlNode | null, properties: Properties): void {
    const top = this.open[this.open.length - 1]!;
    if (!value) {
      top.pending = { ...top.pending, ...properties };
      return;
    }
    Object.assign(value, top.pending, properties);
    top.awaiting = false;
    top.endLine = value.range.endLine;
    top.endColumn = value.range.endColumn;
    if (!top.node) this.root = value;
    else if (top.node.kind === 'sequence') top.node.items[top.node.items.length - 1] = value;
    else top.node.entries[top.node.entries.length - 1]!.value = value;
  }

  /** Close the innermost collections until `depth` are left. Each ends where the last thing in it does. */
  private closeTo(depth: number): void {
    while (this.open.length > depth) {
      const { node, endLine, endColumn } = this.open.pop()!;
      const holder = this.open[this.open.length - 1]!;
      node!.range.endLine = holder.endLine = endLine;
      node!.range.endColumn = holder.endColumn = endColumn;
    }
  }

  // --- Values --------------------------------------------------------------------
  // These leave the reader past what they read, and give `undefined` when they fail.

  /** Read the tags and anchors here, and the white space after them. */
  private readProperties(inFlow: boolean): Properties | undefined {
    const text = this.lines[this.line]!;
    let found: Properties | null = {};
    while (text[this.column] === '!' || text[this.column] === '&') {
      const from = this.column;
      const word = this.readWord(inFlow);
      this.properties.push(rangeOf(this.line, from, this.line, this.column));
      if (!isName(word)) return undefined;
      found = bothOf(found, word[0] === '!' ? { tag: word } : { anchor: word.slice(1) });
      if (!found) return undefined;
      this.skipWhite();
    }
    return found;
  }

  /** Read up to white space or, in brackets, up to one of their marks. */
  private readWord(inFlow: boolean): string {
    const text = this.lines[this.line]!;
    const from = this.column;
    while (!isWhiteOrEnd(text, this.column) && !(inFlow && isFlowMark(text, this.column))) this.column++;
    return text.slice(from, this.column);
  }

  /**
   * Read a value that is not a block collection; `null` when nothing is left on
   * the line. A plain one goes on over the lines deeper than `holder`, the
   * indentation of what holds it, if it `runsOn`.
   */
  private readInlineValue(holder: number, runsOn: boolean): YamlNode | null | undefined {
    const text = this.lines[this.line]!;
    const first = text[this.column];
    if (first === undefined || first === '#') return null;
    if (isQuote(text, this.column)) return this.readQuoted();
    if (first === '[' || first === '{') return this.readFlow();
    if (first === '*') return this.readAlias(false);
    if (first === '|' || first === '>') return this.readBlockScalar(holder);
    return startsPlain(text, this.column, false) ? this.readPlain(holder, runsOn) : undefined;
  }

  private readAlias(inFlow: boolean): YamlNode | undefined {
    const from = this.column;
    const word = this.readWord(inFlow);
    if (!isName(word)) return undefined;
    return { kind: 'alias', range: rangeOf(this.line, from, this.line, this.column), name: word.slice(1) };
  }

  private readPlain(holder: number, runsOn: boolean): YamlScalar {
    const line = this.line;
    const column = this.column;
    const parts = [this.takePlain(column, plainStop(this.lines[line]!, column, false))];
    while (runsOn && this.column === this.contentEnd()) {
      const next = this.nextWritten(this.line);
      if (next >= this.lines.length || this.isMarker(next) || this.indents[next]! <= holder) break;
      const text = this.lines[next]!;
      const from = this.firsts[next]!;
      if (text[from] === '#' || from !== this.marginOf(next) + this.indents[next]!) break;
      const stop = plainStop(text, from, false);
      // A key cannot stand there, so the scalar ends and that line is refused.
      if (text[stop] === ':') break;
      parts.push(foldedBreak(next - this.line - 1));
      this.line = next;
      parts.push(this.takePlain(from, stop));
    }
    return scalar('plain', parts.join(''), rangeOf(line, column, this.line, this.column));
  }

  /** Take part of a plain scalar from this line, without the white space after it. */
  private takePlain(from: number, stop: number): string {
    const text = this.lines[this.line]!;
    this.column = trimmedEnd(text, from, stop);
    return text.slice(from, this.column);
  }

  /** Where this line ends, once the white space after it is dropped. */
  private contentEnd(): number {
    const text = this.lines[this.line]!;
    return trimmedEnd(text, 0, text.length);
  }

  private readQuoted(): YamlScalar | undefined {
    const line = this.line;
    const column = this.column;
    const quote = this.lines[line]![column]!;
    const parts: string[] = [];
    let from = column + 1;
    for (;;) {
      const text = this.lines[this.line]!;
      const { close, solid, joined } = scanQuoted(text, from, quote);
      parts.push(unescaped(text.slice(from, solid), quote));
      if (close >= 0) {
        this.column = close + 1;
        const style = quote === '"' ? 'double' : 'single';
        return scalar(style, parts.join(''), rangeOf(line, column, this.line, this.column));
      }
      const next = this.nextWritten(this.line);
      if (!this.mayReadOn(next)) return this.fail();
      const blankLines = next - this.line - 1;
      if (!joined || blankLines > 0) parts.push(foldedBreak(blankLines));
      this.line = next;
      from = this.firsts[next]!;
    }
  }

  /** Give up on a quote, a bracket or a block scalar that the lines below may belong to. */
  private fail(): undefined {
    this.leftOpen = true;
    return undefined;
  }

  /** Whether an open quote or bracket may read this line. */
  private mayReadOn(line: number): boolean {
    if (line >= this.lines.length || this.isMarker(line)) return false;
    return !this.confined || this.indents[line]! > this.under;
  }

  // --- Block scalars -----------------------------------------------------------

  private readBlockScalar(holder: number): YamlScalar | undefined {
    const line = this.line;
    const column = this.column;
    const header = this.readWord(false);
    const headerEnd = this.column;
    if (!BLOCK_HEADER.test(header)) return this.fail();
    this.skipWhite();
    if (this.column < this.lines[line]!.length) {
      if (this.lines[line]![this.column] !== '#') return this.fail();
      this.readComment();
    }

    const given = /[1-9]/.exec(header);
    const firstWritten = this.nextWritten(line);
    let indent = Math.max(holder, 0) + Number(given?.[0] ?? 0);
    if (!given) indent = firstWritten < this.lines.length ? this.indents[firstWritten]! : 0;
    // The lines up to `end` belong to the scalar, blank ones after its text too.
    let last = line;
    let end = line + 1;
    // Text with no indentation is never read, even at the top: PyYAML does not.
    if (indent > this.under) {
      for (; end < this.lines.length && !this.isMarker(end); end++) {
        if (this.isBlank(end)) continue;
        if (this.indents[end]! < indent) break;
        last = end;
      }
    }
    this.line = last;
    if (last > line) this.column = this.lines[last]!.length;
    const text = this.blockText(line + 1, end, indent, header);
    const range = rangeOf(line, column, last, last > line ? this.column : headerEnd);
    return scalar(header[0] === '|' ? 'literal' : 'folded', text, range);
  }

  /** The string that a block scalar's lines make: unindented, folded for `>`, its end as the header says. */
  private blockText(from: number, end: number, indent: number, header: string): string {
    const folds = header[0] === '>';
    const parts: string[] = [];
    let blankLines = 0;
    let previous: string | null = null;
    for (let line = from; line < end; line++) {
      const content = this.lines[line]!.slice(indent + this.marginOf(line));
      if (content === '') {
        blankLines++;
        continue;
      }
      // Two lines are folded into one unless either is indented further.
      const folded = folds && previous !== null && !isWhite(previous, 0) && !isWhite(content, 0);
      if (folded) parts.push(foldedBreak(blankLines));
      else parts.push('\n'.repeat(blankLines + (previous === null ? 0 : 1)));
      parts.push(content);
      previous = content;
      blankLines = 0;
    }
    if (header.includes('-')) return parts.join('');
    // The last line of the file may have no line ending to keep.
    const endings = blankLines + (previous === null ? 0 : 1) - (end === this.lines.length && !this.text.terminated ? 1 : 0);
    const kept = header.includes('+') ? endings : Math.min(endings, previous === null ? 0 : 1);
    return parts.join('') + '\n'.repeat(Math.max(kept, 0));
  }

  // --- Flow collections ----------------------------------------------------------

  /**
   * Read what is in brackets, over as many lines as it takes. One with
   * something wrong in it is still read to its close if that is on the same
   * line: then the line is all it costs.
   */
  private readFlow(): YamlNode | undefined {
    const line = this.line;
    const open: OpenFlow[] = [];
    let wrong = false;
    for (;;) {
      this.skipWhite();
      const text = this.lines[this.line]!;
      const char = text[this.column];
      if (char === undefined) {
        if (wrong || !this.readFlowOn(line)) return this.fail();
      } else if (char === '#') {
        this.readComment();
      } else if (char === '[' || char === '{') {
        if (open.length === MAX_FLOW_DEPTH) return this.fail();
        open.push(this.openFlow(char));
      } else if (char === ']' || char === '}') {
        const closed = open.pop()!;
        if ((closed.node.kind === 'sequence') !== (char === ']')) return this.fail();
        if (!isEmpty(closed) && !finishPiece(closed)) wrong = true;
        this.column++;
        closed.node.range.endLine = this.line + 1;
        closed.node.range.endColumn = this.column;
        const holder = open[open.length - 1];
        if (!holder) return wrong ? undefined : closed.node;
        if (!setValue(holder, closed.node)) wrong = true;
      } else if (!this.readFlowPiece(open[open.length - 1]!)) {
        // A quote left open in the brackets has already failed for good.
        if (this.leftOpen) return undefined;
        wrong = true;
      }
    }
  }

  private openFlow(bracket: string): OpenFlow {
    const range = rangeOf(this.line, this.column, this.line, this.column + 1);
    this.column++;
    const node: YamlMapping | YamlSequence =
      bracket === '[' ? { kind: 'sequence', range, flow: true, items: [] } : { kind: 'mapping', range, flow: true, entries: [] };
    return { node, key: null, value: null, properties: {} };
  }

  /**
   * Go to the next line inside brackets that `first` opened. When confined, one
   * that is not deeper may only be the last, with the closing bracket.
   */
  private readFlowOn(first: number): boolean {
    const next = this.nextWritten(this.line);
    if (!this.mayReadOn(next)) {
      if (next >= this.lines.length || this.isMarker(next) || !']}'.includes(this.lines[next]![this.firsts[next]!]!)) return false;
    }
    if (this.confined && this.line > first && this.indents[this.line]! <= this.under) return false;
    this.line = next;
    this.column = this.firsts[next]!;
    return true;
  }

  /** Read a comma, a colon, a scalar, an alias, a tag or an anchor. Unless it is a quote left open, some of the line is read. */
  private readFlowPiece(holder: OpenFlow): boolean {
    const text = this.lines[this.line]!;
    const char = text[this.column]!;
    if (char === ',') {
      this.column++;
      return finishPiece(holder);
    }
    // After a quoted key, a colon needs no space: `{"a":1}`.
    if (isKeyColon(text, this.column, true) || (char === ':' && holder.value?.kind === 'scalar' && holder.value.style !== 'plain')) {
      this.column++;
      return takeKey(holder);
    }
    if (char === '!' || char === '&') {
      const properties = this.readProperties(true);
      const both = properties && !holder.value ? bothOf(holder.properties, properties) : null;
      if (both) holder.properties = both;
      return both !== null;
    }
    if (isQuote(text, this.column)) {
      const quoted = this.readQuoted();
      return quoted !== undefined && setValue(holder, quoted);
    }
    if (char === '*') {
      const alias = this.readAlias(true);
      return alias !== undefined && setValue(holder, alias);
    }
    const isPlain = startsPlain(text, this.column, true);
    return setValue(holder, this.readFlowPlain()) && isPlain;
  }

  private readFlowPlain(): YamlScalar {
    const line = this.line;
    const column = this.column;
    const parts = [this.takePlain(column, plainStop(this.lines[line]!, column, true))];
    while (this.column === this.contentEnd()) {
      const next = this.nextWritten(this.line);
      if (!this.mayReadOn(next)) break;
      const text = this.lines[next]!;
      const from = this.firsts[next]!;
      const stop = plainStop(text, from, true);
      if (stop === from || text[from] === '#') break;
      parts.push(foldedBreak(next - this.line - 1));
      this.line = next;
      parts.push(this.takePlain(from, stop));
    }
    return scalar('plain', parts.join(''), rangeOf(line, column, this.line, this.column));
  }
}

// --- What stands between two commas ----------------------------------------------

const isEmpty = ({ key, value, properties }: OpenFlow): boolean =>
  !key && !value && properties.tag === undefined && properties.anchor === undefined;

/** Set the value between two commas. There may be only one. */
function setValue(holder: OpenFlow, value: YamlNode): boolean {
  if (holder.value) return false;
  holder.value = Object.assign(value, holder.properties);
  holder.properties = {};
  return true;
}

/** Make a key of the value just read. Only a scalar on one line can be one. */
function takeKey(holder: OpenFlow): boolean {
  const { key, value } = holder;
  if (key || value?.kind !== 'scalar' || value.range.line !== value.range.endLine) return false;
  holder.key = value;
  holder.value = null;
  return true;
}

/** Add what was read since the last comma to the collection. */
function finishPiece(holder: OpenFlow): boolean {
  if (isEmpty(holder)) return false;
  const { node, key, value } = holder;
  holder.key = null;
  holder.value = null;
  holder.properties = {};
  if (node.kind === 'mapping') {
    // A key may be written without a colon: `{ a, b }`.
    if (!key && value?.kind !== 'scalar') return false;
    node.entries.push(key ? { key, value } : { key: value as YamlScalar, value: null });
  } else {
    node.items.push(key ? pairOf({ key, value }) : value);
  }
  return true;
}

/** `[a: b]` holds a mapping of one key, written without braces. */
function pairOf(entry: YamlEntry): YamlMapping {
  const { line, column } = entry.key.range;
  const { endLine, endColumn } = (entry.value ?? entry.key).range;
  return { kind: 'mapping', range: { line, column, endLine, endColumn }, flow: false, entries: [entry] };
}
