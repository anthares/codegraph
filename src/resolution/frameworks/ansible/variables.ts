/** Variable keys of `defaults/`, `vars/`, `group_vars/` and `host_vars/`. */

import type { FrameworkExtractionResult } from '../../types';

export function extractVariables(_filePath: string, _content: string): FrameworkExtractionResult {
  return { nodes: [], references: [] };
}
