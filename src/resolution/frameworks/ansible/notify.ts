/** `notify`, to the handler it names or the ones that `listen` to it. */

import type { ResolutionContext, ResolvedRef, UnresolvedRef } from '../../types';
import type { AnsibleRef } from './references';

export function resolveNotify(
  _target: Extract<AnsibleRef, { kind: 'notify' }>,
  _ref: UnresolvedRef,
  _context: ResolutionContext,
): ResolvedRef | null {
  return null;
}
