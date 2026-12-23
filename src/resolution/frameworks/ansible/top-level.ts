/**
 * The top level of a YAML text, read without a parser: a mapping's keys, or a
 * list's items one after the other. Only what is written at that level counts:
 * a list that is a value, or a play held as text, is not at it. The cost is
 * linear in the text, and it never throws.
 */

import { withoutBuiltinPrefix } from './keywords';

export interface Entry {
  /** Empty for a key that is not read: none of Ansible's is written like it. */
  key: string;
  /** `empty` for no value, or none before the text ends. */
  value: 'scalar' | 'list' | 'mapping' | 'empty';
  /** Whether this is an `include` of a path to a YAML file. */
  includesYaml: boolean;
}

export interface TopLevelReader {
  /**
   * A list item. `entries` is empty for one that is no mapping, null for one
   * that can't be read here (an alias, a template). `finished` is false when
   * the text ends inside it. Return true to stop reading.
   */
  item(entries: readonly Entry[] | null, finished: boolean): boolean;
}

export type TopLevel = { shape: 'mapping'; keys: string[] } | { shape: 'list' | 'other' };

/** Enough to know a mapping by: what tells one from another is at its top. */
const MAX_MAPPING_KEYS = 50;

// Lengths are bounded so a long line that holds no key costs nothing; no key
// or path that matters is near them.
/** A key and its colon. */
const KEY = /(?:"([^"\n]{0,200})"|'([^'\n]{0,200})'|([\w<][\w.<-]{0,200}))[ \t]{0,20}:(?=[ \t\r\n]|$)/y;
/** The same inside `{ … }`, where a quoted key needs no blank after its colon. */
const FLOW_KEY = /(?:"([^"\n]{0,200})"[ \t]{0,20}:|'([^'\n]{0,200})'[ \t]{0,20}:|([\w<][\w.<-]{0,200})[ \t]{0,20}:(?=[\s,}]|$))/y;
/** An anchor or a tag before a value or an item's first key, or alone on its line. */
const PROPERTY = /[&!]\S{0,200}(?:[ \t]{1,20}|(?=[\r\n]|$))/y;
const MAX_PATH = 1000;

/** Column of an item whose first key is on a line to come. */
const PENDING = -1;
/** Column of an item none of whose keys are on lines to come. */
const NO_KEYS = -2;

/**
 * Reads the first document of `text`. With `cut`, more text followed, so its
 * last item is unfinished.
 */
export function readTopLevel(text: string, cut: boolean, reader: TopLevelReader): TopLevel {
  let keys: string[] | null = null;
  let started = false;
  let rootColumn = 0;
  /** The item being read, null between items. */
  let item: Entry[] | null = null;
  let itemColumn = NO_KEYS;
  let next = 0;
  /** Goes past the value at `at`, on whatever lines it is; false when the text ends in it. */
  const passValue = (at: number): boolean => {
    const end = valueEnd(text, at);
    if (end !== null) next = Math.max(next, lineAfter(text, end));
    return end !== null;
  };
  const endItem = (finished: boolean): boolean => {
    const ended = item;
    item = null;
    return ended !== null && reader.item(ended, finished);
  };

  for (let start = text.charCodeAt(0) === 0xfeff ? 1 : 0; start < text.length; start = next) {
    next = lineAfter(text, start);
    let at = start;
    while (text[at] === ' ') at++;
    if (isLineEnd(text, at)) continue;
    const column = at - start;
    let value = 0;

    if (column === 0 && isDocumentMarker(text, at)) {
      if (!started) continue;
      cut = false;
      break;
    }

    if (!started) {
      if (column === 0 && text[at] === '%') continue;
      started = true;
      rootColumn = column;
      if (!isDash(text, at)) {
        if (readKey(KEY, text, at) === null) return { shape: 'other' };
        keys = [];
      }
    }

    if (keys) {
      if (column !== rootColumn) continue;
      const key = readKey(KEY, text, at);
      if (key !== null) keys.push(key);
      if (keys.length >= MAX_MAPPING_KEYS) break;
      continue;
    }

    if (column === rootColumn && isDash(text, at)) {
      if (endItem(true)) return { shape: 'list' };
      item = [];
      at = skipBlanks(text, at + 1);
      const first = skipProperty(text, at);
      if (isLineEnd(text, first)) {
        itemColumn = PENDING;
      } else if ((value = readEntry(text, first, item)) > 0) {
        // An anchor on the first key's line does not move the keys under it.
        itemColumn = at - start;
      } else {
        itemColumn = NO_KEYS;
        if (text[first] === '{' && text[first + 1] !== '{') {
          const end = flowEnd(text, first, item);
          if (end === null) {
            cut = true;
            break;
          }
          if (endItem(true)) return { shape: 'list' };
          next = lineAfter(text, end);
        } else if ('*{&!'.includes(text[first]!)) {
          item = null;
          if (reader.item(null, true)) return { shape: 'list' };
        }
      }
    } else if (item) {
      if (itemColumn === PENDING) {
        value = readEntry(text, at, item);
        itemColumn = value > 0 ? column : NO_KEYS;
      } else if (itemColumn !== NO_KEYS) {
        const last: Entry = item[item.length - 1]!;
        // A list may be written in the column of the key it is the value of.
        const isListItem = isDash(text, at);
        if (last.value === 'empty' && (column > itemColumn || (column === itemColumn && isListItem))) {
          if (isListItem) last.value = 'list';
          else if (readKey(KEY, text, at) !== null) last.value = 'mapping';
          else last.value = valueAt(text, (value = at));
        } else if (column === itemColumn && !isListItem) {
          value = readEntry(text, at, item);
          if (value === 0 && hasKey(text, at)) item.push(UNREAD);
        }
      }
    }
    if (value > 0 && !passValue(value)) {
      cut = true;
      break;
    }
  }
  if (keys) return { shape: 'mapping', keys };
  endItem(!cut);
  return { shape: started ? 'list' : 'other' };
}

const UNREAD: Entry = { key: '', value: 'scalar', includesYaml: false };

/**
 * Adds the key at `at`, with the kind of its value.
 * Returns the offset of the value, or 0 when there is no key.
 */
function readEntry(text: string, at: number, into: Entry[], pattern = KEY): number {
  const key = readKey(pattern, text, at);
  if (key === null) return 0;
  const colonEnd = pattern.lastIndex;
  const valueStart = skipProperty(text, pattern === FLOW_KEY ? skipSpace(text, colonEnd) : skipBlanks(text, colonEnd));
  const includesYaml = withoutBuiltinPrefix(key) === 'include' && isYamlFile(text, valueStart, pattern === FLOW_KEY);
  into.push({ key, value: valueAt(text, valueStart), includesYaml });
  return valueStart;
}

/** Whether the value at `at` is a path to a YAML file, alone or before `key=value` arguments. */
function isYamlFile(text: string, at: number, inFlow: boolean): boolean {
  let value = text.slice(at, at + MAX_PATH);
  if (value[0] === '"' || value[0] === "'") {
    const close = closingQuote(value, 0);
    if (close < 0) return false;
    value = value.slice(1, close);
  } else {
    value = value.split(inFlow ? /\s#|[\n,}\]]/ : /\s#|\n/, 1)[0]!;
  }
  // The names and spaces inside a template are no part of the path.
  return /^[^\s*]*\.ya?ml(?:\s|$)/.test(value.replace(/\{\{[^{}]*\}\}/g, ''));
}

/**
 * Whether the line at `at` has a key of any spelling. The end of a value begun
 * deeper, a bracket or the rest of a quoted text, can be in this column too.
 */
function hasKey(text: string, at: number): boolean {
  if (text[at] === '}' || text[at] === ']') return false;
  for (let i = at; i < text.length && text[i] !== '\n'; i++) {
    if (text[i] === ':' && isBreak(text, i + 1)) return true;
  }
  return false;
}

function valueAt(text: string, at: number): Entry['value'] {
  if (isLineEnd(text, at) || text[at] === ',' || text[at] === '}') return 'empty';
  if (text[at] === '[') return 'list';
  return text[at] === '{' && text[at + 1] !== '{' ? 'mapping' : 'scalar';
}

/** Where the value at `at` ends if it is quoted or in brackets, else `at`; null when the text ends first. */
function valueEnd(text: string, at: number): number | null {
  const char = text[at];
  if (char === '"' || char === "'") {
    const close = closingQuote(text, at);
    return close < 0 ? null : close + 1;
  }
  const isFlow = char === '[' || (char === '{' && text[at + 1] !== '{');
  return isFlow ? flowEnd(text, at, null) : at;
}

/**
 * Where the `{ … }` or `[ … ]` at `open` ends, over as many lines as it takes:
 * null when the text ends first. The keys of a `{ … }` are added to `entries`.
 */
function flowEnd(text: string, open: number, entries: Entry[] | null): number | null {
  let depth = 0;
  // Whether a value or key may start here. Elsewhere a quote is a character.
  let tokenStart = false;
  let keyStart = false;
  let value = 0;
  for (let i = open; i < text.length; i++) {
    const char = text[i]!;
    if (char === '{' || char === '[') {
      if (keyStart) entries!.push(UNREAD);
      depth++;
      tokenStart = true;
      keyStart = entries !== null && depth === 1;
    } else if (char === '}' || char === ']') {
      if (--depth === 0) return i + 1;
      tokenStart = keyStart = false;
    } else if (char === ',') {
      tokenStart = true;
      keyStart = entries !== null && depth === 1;
    } else if (char === ' ' || char === '\t' || char === '\r' || char === '\n') {
      continue;
    } else if (char === '#' && /\s/.test(text[i - 1]!)) {
      i = lineAfter(text, i) - 1;
    } else if (keyStart && (value = readEntry(text, i, entries!, FLOW_KEY)) > 0) {
      i = value - 1;
      keyStart = false;
      tokenStart = true;
    } else if (tokenStart && (char === '"' || char === "'")) {
      if (keyStart) entries!.push(UNREAD);
      const close = closingQuote(text, i);
      if (close < 0) break;
      i = close;
      tokenStart = keyStart = false;
    } else {
      if (keyStart) entries!.push(UNREAD);
      tokenStart = char === ':' && /[\s"'[{]/.test(text[i + 1] ?? ' ');
      keyStart = false;
    }
  }
  return null;
}

function closingQuote(text: string, open: number): number {
  const quote = text[open]!;
  for (let i = open + 1; i < text.length; i++) {
    if (quote === '"' && text[i] === '\\') i++;
    else if (text[i] !== quote) continue;
    else if (quote === "'" && text[i + 1] === "'") i++;
    else return i;
  }
  return -1;
}

function readKey(pattern: RegExp, text: string, at: number): string | null {
  pattern.lastIndex = at;
  const match = pattern.exec(text);
  return match ? match[1] ?? match[2] ?? match[3]! : null;
}

function lineAfter(text: string, at: number): number {
  const newline = text.indexOf('\n', at);
  return newline < 0 ? text.length : newline + 1;
}

function skipBlanks(text: string, at: number): number {
  while (text[at] === ' ' || text[at] === '\t') at++;
  return at;
}

function skipSpace(text: string, at: number): number {
  while (text[at] === ' ' || text[at] === '\t' || text[at] === '\r' || text[at] === '\n') at++;
  return at;
}

function skipProperty(text: string, at: number): number {
  PROPERTY.lastIndex = at;
  return PROPERTY.test(text) ? PROPERTY.lastIndex : at;
}

/** Whether only a comment, or nothing, is left of the line at `at`. */
function isLineEnd(text: string, at: number): boolean {
  const char = text[at];
  return char === undefined || char === '\n' || char === '\r' || char === '#';
}

/** Whether what is at `at` ends a `-` or a marker: a blank or the line's end. */
function isBreak(text: string, at: number): boolean {
  const char = text[at];
  return char === undefined || char === ' ' || char === '\t' || char === '\n' || char === '\r';
}

function isDash(text: string, at: number): boolean {
  return text[at] === '-' && isBreak(text, at + 1);
}

function isDocumentMarker(text: string, at: number): boolean {
  return (text.startsWith('---', at) || text.startsWith('...', at)) && isBreak(text, at + 3);
}
