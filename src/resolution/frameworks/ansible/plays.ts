/** Plays, tasks, handlers and the entry of the file that holds them. */

import type { FrameworkExtractionResult } from '../../types';
import type { AnsibleFile } from './classify';

export function extractPlaysAndTasks(_file: AnsibleFile): FrameworkExtractionResult {
  return { nodes: [], references: [] };
}
