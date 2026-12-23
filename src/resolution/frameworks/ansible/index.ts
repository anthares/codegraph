/**
 * Ansible Framework Resolver
 *
 * Runs on `yaml`, as Drupal's does. YAML that is not Ansible's yields nothing,
 * even in a project where Ansible is detected.
 */

import type {
  FrameworkExtractionResult,
  FrameworkResolver,
  ResolutionContext,
  ResolvedRef,
  UnresolvedRef,
} from '../../types';

export const ansibleResolver: FrameworkResolver = {
  name: 'ansible',
  languages: ['yaml'],

  /**
   * Any one of: `ansible.cfg` at the root or in the folder of an indexed YAML
   * file (`.cfg` is not indexed, so `getAllFiles()` never lists it), a
   * `galaxy.yml`, a role under a `roles/` folder, a role at the root, or a play
   * found by reading a bounded number of YAML files.
   */
  detect(_context: ResolutionContext): boolean {
    throw new Error('not implemented');
  },

  /** True for the names `references.ts` builds, and for no other framework's. */
  claimsReference(_name: string): boolean {
    throw new Error('not implemented');
  },

  /** True for the same names: an unresolved one is never guessed at by name. */
  ownsReference(_ref: UnresolvedRef, _context: ResolutionContext): boolean {
    throw new Error('not implemented');
  },

  resolve(_ref: UnresolvedRef, _context: ResolutionContext): ResolvedRef | null {
    throw new Error('not implemented');
  },

  /** Dispatches on `classify()`; nothing for a file that is `none`. */
  extract(_filePath: string, _content: string): FrameworkExtractionResult {
    throw new Error('not implemented');
  },
};
