/** Modules the project writes itself, and the tasks that run them. */

import type { ResolutionContext, ResolvedRef, UnresolvedRef } from '../../types';
import type { AnsibleRef } from './references';

export function resolveModule(
  _target: Extract<AnsibleRef, { kind: 'module' }>,
  _ref: UnresolvedRef,
  _context: ResolutionContext,
): ResolvedRef | null {
  return null;
}
