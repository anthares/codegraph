/**
 * Ansible Framework Resolver
 *
 * Runs on `yaml`, as Drupal's does. YAML that is not Ansible's yields nothing,
 * even in a project where Ansible is detected.
 *
 * This file only dispatches: a file to the module that reads its kind, a
 * reference to the module that knows its target.
 */

import type {
  CrossFileNodes,
  FrameworkExtractionResult,
  FrameworkResolver,
  ResolutionContext,
  ResolvedRef,
  UnresolvedRef,
} from '../../types';
import { classify } from './classify';
import { isAnsibleProject } from './detect';
import { resolveInclude } from './includes';
import { resolveModule } from './modules';
import { resolveNotify } from './notify';
import { extractPlaysAndTasks } from './plays';
import { isAnsibleRef, parseAnsibleRef } from './references';
import { extractRoleMeta, resolveRole, roleNodes } from './roles';
import { extractVariables } from './variables';

export const ansibleResolver: FrameworkResolver = {
  name: 'ansible',
  languages: ['yaml'],

  /**
   * Any one of: `ansible.cfg` at the root or in the folder of an indexed YAML
   * file (`.cfg` is not indexed, so `getAllFiles()` never lists it), a
   * `galaxy.yml`, a role under a `roles/` folder, a role at the root, or a play
   * found by reading a bounded number of YAML files.
   */
  detect(context: ResolutionContext): boolean {
    return isAnsibleProject(context);
  },

  /** True for the names `references.ts` builds, and for no other framework's. */
  claimsReference(name: string): boolean {
    return isAnsibleRef(name);
  },

  /** True for the same names: an unresolved one is never guessed at by name. */
  ownsReference(ref: UnresolvedRef): boolean {
    return isAnsibleRef(ref.referenceName);
  },

  resolve(ref: UnresolvedRef, context: ResolutionContext): ResolvedRef | null {
    const target = parseAnsibleRef(ref.referenceName);
    switch (target?.kind) {
      case 'role':
      case 'role-entry':
        return resolveRole(target, ref, context);
      case 'include':
      case 'playbook':
        return resolveInclude(target, ref, context);
      case 'notify':
        return resolveNotify(target, ref, context);
      case 'module':
        return resolveModule(target, ref, context);
      default:
        return null;
    }
  },

  /** Dispatches on `classify()`; nothing for a file that is `none`. */
  extract(filePath: string, content: string): FrameworkExtractionResult {
    const kind = classify(filePath, content);
    switch (kind) {
      case 'playbook':
      case 'tasks':
      case 'handlers':
        return extractPlaysAndTasks(filePath, content, kind);
      case 'vars':
        return extractVariables(filePath, content);
      case 'meta':
        return extractRoleMeta(filePath, content);
      case 'none':
        return { nodes: [], references: [] };
    }
  },

  crossFileNodes(context: ResolutionContext): CrossFileNodes {
    return roleNodes(context);
  },
};
