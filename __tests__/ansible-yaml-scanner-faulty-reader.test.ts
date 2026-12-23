/**
 * `scanYaml` checks what its parser returns instead of trusting it. No text is
 * known that makes the real parser lose something, so a faulty one stands in
 * for it here: masking rests on this check, and it must hold when a parser bug
 * is found the hard way.
 */

import { afterEach, describe, expect, it, vi } from 'vitest';
import type { YamlReading } from '../src/resolution/frameworks/ansible/yaml-reader';

const fault = vi.hoisted(() => ({ in: (reading: unknown): unknown => reading }));
vi.mock('../src/resolution/frameworks/ansible/yaml-reader', async (importOriginal) => {
  const real = await importOriginal<typeof import('../src/resolution/frameworks/ansible/yaml-reader')>();
  class FaultyReader extends real.YamlReader {
    override read(): YamlReading {
      return fault.in(super.read()) as YamlReading;
    }
  }
  return { ...real, YamlReader: FaultyReader };
});

import { scanYaml } from '../src/resolution/frameworks/ansible/yaml-scanner';

const TEXT = 'a: 1\nb: 2 # dummy-secret\nc: 3\n---\nd: 4\n';

describe('a YAML parser that loses something', () => {
  afterEach(() => {
    fault.in = (reading) => reading;
  });

  it('is not at fault to begin with', () => {
    expect(scanYaml(TEXT).unplacedLines).toEqual([]);
    expect(scanYaml(TEXT).comments).toHaveLength(1);
  });

  it('costs the line it lost something on, and the rest of that document only', () => {
    fault.in = (reading) => ({ ...(reading as YamlReading), comments: [] });
    const scan = scanYaml(TEXT);
    expect(scan.unplacedLines).toEqual([2, 3]);
    expect(scan.comments).toEqual([]);
    expect(JSON.stringify(scan.documents)).not.toMatch(/"text":"[bc23]"/);
    expect(scan.documents).toHaveLength(2);
  });

  it('gives nothing at all when it goes on losing things', () => {
    let reads = 0;
    fault.in = (reading) => {
      reads++;
      return { ...(reading as YamlReading), documents: [], refused: (reading as YamlReading).refused.map(() => 0) };
    };
    expect(scanYaml(TEXT)).toEqual({ documents: [], comments: [], unplacedLines: [1, 2, 3, 4, 5] });
    expect(reads).toBe(2);
  });
});
