/** Variable keys of `defaults/`, `vars/`, `group_vars/` and `host_vars/`. */

import type { FrameworkExtractionResult } from '../../types';
import type { AnsibleFile } from './classify';

export function extractVariables(_file: AnsibleFile): FrameworkExtractionResult {
  return { nodes: [], references: [] };
}
