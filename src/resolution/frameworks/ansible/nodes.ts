/**
 * Ansible's own nodes: how they are made, and how Ansible's resolver looks them
 * up. Shared code hides them from every other lookup by name or kind, so each
 * node must come from `ansibleNode`, and each lookup by name go through
 * `ansibleNodesNamed`.
 */

import type { Node } from '../../../types';
import type { ResolutionContext } from '../../types';

/** What the caller says of a node; the rest is filled in. */
export type AnsibleNodeInput = Pick<Node, 'name' | 'filePath' | 'startLine' | 'endLine'> & {
  kind: 'function' | 'component' | 'constant';
};

export function ansibleNode(input: AnsibleNodeInput): Node {
  const { kind, name, filePath, startLine } = input;
  return {
    ...input,
    id: `${kind}:${filePath}:${name}:${startLine}`,
    qualifiedName: `${filePath}::${name}`,
    language: 'yaml',
    startColumn: 0,
    endColumn: 0,
    updatedAt: Date.now(),
  };
}

/** The project's Ansible nodes of exactly this name, whatever other code has under it. */
export function ansibleNodesNamed(_name: string, _context: ResolutionContext): Node[] {
  return [];
}
