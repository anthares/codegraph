/**
 * What one line of YAML says by itself, whatever stands around it: where a
 * scalar on it stops, and what it opens for the lines below. Nothing here
 * keeps any state, and each function reads the line at most once.
 */

const FLOW_MARKS = ',[]{}';
/** What no plain scalar starts with. */
const NOT_PLAIN = ',[]{}#&*!|>\'"%@`';
/** The header of a block scalar: `|` or `>`, how its end is kept and how far it is indented. */
export const BLOCK_HEADER = /^[|>](?:[+-][1-9]?|[1-9][+-]?)?$/;

/**
 * The line breaks that PyYAML sees and an editor does not. A line with one is
 * two lines to Ansible, so what it holds is not what it seems to.
 */
export const HIDDEN_BREAK = /[\r\u0085\u2028\u2029]/;

export const isWhite = (text: string, column: number): boolean => text[column] === ' ' || text[column] === '\t';
export const isWhiteOrEnd = (text: string, column: number): boolean => column >= text.length || isWhite(text, column);
const isFlowMark = (text: string, column: number): boolean => column < text.length && FLOW_MARKS.includes(text[column]!);
export const isDash = (text: string, column: number): boolean => text[column] === '-' && isWhiteOrEnd(text, column + 1);
export const isQuote = (text: string, column: number): boolean => text[column] === '"' || text[column] === "'";

/**
 * Whether the word of a tag, an anchor or an alias is one. With a quote, an odd
 * space or a last colon, a value or a key's colon has run into it. A bare `!` is
 * a tag; a bare `&` or `*` names nothing.
 */
export const isName = (word: string): boolean => word !== '&' && word !== '*' && !/["'\s]|:$/.test(word);

/** Whether a colon here ends a key, rather than being a letter like any other. */
export function isKeyColon(text: string, column: number, inFlow: boolean): boolean {
  return text[column] === ':' && (isWhiteOrEnd(text, column + 1) || (inFlow && isFlowMark(text, column + 1)));
}

export function startsPlain(text: string, column: number, inFlow: boolean): boolean {
  const first = text[column]!;
  if (first === '-' || first === '?' || first === ':') {
    return !isWhiteOrEnd(text, column + 1) && !(inFlow && isFlowMark(text, column + 1));
  }
  return !NOT_PLAIN.includes(first);
}

/** Where a plain scalar stops on its line: at a key's colon, a comment, a bracket or a comma, or the end. */
export function plainStop(text: string, from: number, inFlow: boolean): number {
  let column = from;
  for (; column < text.length; column++) {
    const char = text[column]!;
    if (char === ':' && isKeyColon(text, column, inFlow)) break;
    if (char === '#' && column > from && isWhite(text, column - 1)) break;
    if (inFlow && FLOW_MARKS.includes(char)) break;
  }
  return column;
}

/** Where a word stops: at white space or, in brackets, at one of their marks. */
export function wordEnd(text: string, from: number, inFlow: boolean): number {
  let column = from;
  while (!isWhiteOrEnd(text, column) && !(inFlow && isFlowMark(text, column))) column++;
  return column;
}

/** `end`, moved back over the white space before it. */
export function trimmedEnd(text: string, from: number, end: number): number {
  while (end > from && isWhite(text, end - 1)) end--;
  return end;
}

/**
 * Look for the closing quote on one line. `close` is -1 when it is not there;
 * then `solid` is where the text ends once the white space after it is dropped,
 * and `joined` says that a backslash ends the line, so the next one follows on.
 */
export function scanQuoted(text: string, from: number, quote: string): { close: number; solid: number; joined: boolean } {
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

/**
 * What a line leaves open at its end: nothing, a value that the lines indented
 * under it are part of, or a key, whose value may also be items beside it.
 */
export type Opening = 'nothing' | 'value' | 'key';

/**
 * What a line opens, read from its text alone from `from` on. The reader stops
 * at the first thing it cannot read; this goes on to the end of the line, so
 * that what is opened after that point is seen too.
 */
export function openingOf(text: string, from: number): Opening {
  // Items beside a line that starts with a dash belong with it, not under it.
  const ofKey: Opening = isDash(text, from) ? 'value' : 'key';
  let opening: Opening = 'nothing';
  let column = from;
  for (;;) {
    while (isWhite(text, column)) column++;
    const char = text[column];
    if (char === undefined || char === '#') return opening;
    if ('-?:'.includes(char) && isWhiteOrEnd(text, column + 1)) {
      opening = 'value';
      column++;
      continue;
    }
    if (char === '!' || char === '&') {
      const end = wordEnd(text, column, false);
      if (/["']/.test(text.slice(column, end))) return 'value';
      // `&name:` is refused as an anchor, but was meant as a key.
      if (text[end - 1] === ':') opening = ofKey;
      column = end;
      continue;
    }
    if (char === '|' || char === '>') return 'value';
    if (isQuote(text, column) || char === '[' || char === '{') {
      column = isQuote(text, column) ? scanQuoted(text, column + 1, char).close + 1 : bracketEnd(text, column);
      if (column === 0) return 'value';
    }
    column = plainStop(text, column, false);
    if (text[column] !== ':') return endsWithHeader(text, from, column) ? 'value' : 'nothing';
    opening = ofKey;
    column++;
  }
}

/**
 * Whether the last word before `end` is the header of a block scalar. In a line
 * that can be read it would be text, but one that is refused may have been
 * meant otherwise: `{{ name }} |`.
 */
function endsWithHeader(text: string, from: number, end: number): boolean {
  const last = trimmedEnd(text, from, end);
  let start = last;
  while (start > from && !isWhite(text, start - 1)) start--;
  return BLOCK_HEADER.test(text.slice(start, last));
}

/** Just past the bracket that closes the one here, or 0 when none on the line does. */
function bracketEnd(text: string, from: number): number {
  const closers: string[] = [];
  let column = from;
  while (column < text.length) {
    const char = text[column]!;
    if (char === '#') return 0;
    if (char === '[' || char === '{') {
      closers.push(char === '[' ? ']' : '}');
    } else if (char === ']' || char === '}') {
      if (closers.pop() !== char) return 0;
      if (closers.length === 0) return column + 1;
    } else if (isQuote(text, column)) {
      column = scanQuoted(text, column + 1, char).close;
      if (column < 0) return 0;
    } else if ('!&*'.includes(char)) {
      column = wordEnd(text, column, true);
      continue;
    } else if (!isWhite(text, column) && char !== ',' && char !== ':') {
      column = plainStop(text, column, true);
      continue;
    }
    column++;
  }
  return 0;
}
