/**
 * Ansible's own nodes: how they are made, how shared code tells them from
 * others, and how Ansible's resolver looks them up. Shared code hides them from
 * every other lookup by name or kind, so each node must come from
 * `ansibleNode`, and each lookup by name go through `ansibleNodesNamed`.
 *
 * Shared code imports this file, so it must load nothing itself.
 */

import type { Node } from '../../../types';
import type { ResolutionContext } from '../../types';

/** What the caller says of a node; the rest is filled in. */
export type AnsibleNodeInput = Pick<Node, 'name' | 'filePath' | 'startLine' | 'endLine'> & {
  kind: 'function' | 'component' | 'constant';
};

/**
 * What the id of every Ansible node starts with, and of no other node. The
 * language would not do: Drupal's and Spring's nodes are `yaml` too.
 */
const ID_PREFIX = 'ansible:';

export function isAnsibleNode(node: Pick<Node, 'id'>): boolean {
  return node.id.startsWith(ID_PREFIX);
}

/** {@link isAnsibleNode} in SQL: a range of ids (`;` follows `:`), so one index seek finds a project without any. */
export const ANSIBLE_NODE_SQL = "(id >= 'ansible:' AND id < 'ansible;')";

/** `nodes` without Ansible's: the same array when it holds none, as a lookup can keep an index by its array. */
export function withoutAnsibleNodes(nodes: Node[]): Node[] {
  return nodes.some(isAnsibleNode) ? nodes.filter((n) => !isAnsibleNode(n)) : nodes;
}

/** The same over a stream, for a kind too large to hold (#1212). */
export function* iterateWithoutAnsibleNodes(nodes: Iterable<Node>): IterableIterator<Node> {
  for (const node of nodes) if (!isAnsibleNode(node)) yield node;
}

export function ansibleNode(input: AnsibleNodeInput): Node {
  const { kind, name, filePath, startLine } = input;
  return {
    ...input,
    id: `${ID_PREFIX}${kind}:${filePath}:${name}:${startLine}`,
    qualifiedName: `${filePath}::${name}`,
    language: 'yaml',
    startColumn: 0,
    endColumn: 0,
    updatedAt: Date.now(),
  };
}

/** The project's Ansible nodes of exactly this name, whatever other code has under it. */
export function ansibleNodesNamed(name: string, context: ResolutionContext): Node[] {
  return context.getAnsibleNodesByName?.(name) ?? [];
}
