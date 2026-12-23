/** Plays, tasks, handlers and the entry of the file that holds them. */

import type { FrameworkExtractionResult } from '../../types';

export function extractPlaysAndTasks(
  _filePath: string,
  _content: string,
  _kind: 'playbook' | 'tasks' | 'handlers',
): FrameworkExtractionResult {
  return { nodes: [], references: [] };
}
