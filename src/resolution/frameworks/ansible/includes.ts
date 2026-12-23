/** Task files and playbooks another file includes or imports. */

import type { ResolutionContext, ResolvedRef, UnresolvedRef } from '../../types';
import type { AnsibleRef } from './references';

export function resolveInclude(
  _target: Extract<AnsibleRef, { kind: 'include' | 'playbook' }>,
  _ref: UnresolvedRef,
  _context: ResolutionContext,
): ResolvedRef | null {
  return null;
}
