/** Roles: their nodes, what their `meta/main` says, and references to them. */

import type {
  CrossFileNodes,
  FrameworkExtractionResult,
  ResolutionContext,
  ResolvedRef,
  UnresolvedRef,
} from '../../types';
import type { AnsibleRef } from './references';

export function extractRoleMeta(_filePath: string, _content: string): FrameworkExtractionResult {
  return { nodes: [], references: [] };
}

/** A role is a folder, so its node is decided from the project's files together. */
export function roleNodes(_context: ResolutionContext): CrossFileNodes {
  return { kind: 'component', owns: () => false, nodes: [], references: [] };
}

export function resolveRole(
  _target: Extract<AnsibleRef, { kind: 'role' | 'role-entry' }>,
  _ref: UnresolvedRef,
  _context: ResolutionContext,
): ResolvedRef | null {
  return null;
}
