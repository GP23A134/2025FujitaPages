import { createReorganizationStructureSystemPrompt } from '../prompts/reorganization/structure-design-prompt.js?v=20261221-instance-prompt-isolation-v1';
import { createInstanceStructurePlanPrompt } from './instance-reorganization/structure-plan-prompt.js?v=20261221-no-g-v1';

export const REORGANIZATION_STRUCTURE_INPUT_PROFILES = Object.freeze([
  Object.freeze({ labelLength: 160 }),
  Object.freeze({ labelLength: 100 }),
  Object.freeze({ labelLength: 60 }),
  Object.freeze({ labelLength: 32 }),
  Object.freeze({ labelLength: 16 })
]);

export function createReorganizationStructureInputCandidates({
  objective, latestInstruction, targetTypes, summarizeTargets, previousStructure,
  conversationMemo = null,
  fixedRoots = [],
  existingStructureContext = null,
  revisionScope = 'initial', selectedStructureNodes = [],
  profiles = REORGANIZATION_STRUCTURE_INPUT_PROFILES
}) {
  const isInstanceStructurePlan = globalThis.window?.appMode === 'instance' && targetTypes?.includes('class');
  const isUnclassifiedInstanceParent = (item) => {
    if (!isInstanceStructurePlan || !item) return false;
    const id = String(item.id || '').split(/[/?#]/u).filter(Boolean).at(-1);
    const label = String(item.label || '').trim();
    return item.isUnclassified === true || label === '未分類'
      || (item.type === 'top' && id === 't_0')
      || (item.type === 'middle' && id === 'm_0');
  };
  const unclassifiedGroupKeys = new Set((fixedRoots || [])
    .filter(isUnclassifiedInstanceParent).map((item) => item.key).filter(Boolean));
  const excludedUnclassifiedParentIds = new Set([
    ...(fixedRoots || []), ...(existingStructureContext?.fixedRoots || []),
    ...(existingStructureContext?.referenceHierarchy || [])
  ].filter(isUnclassifiedInstanceParent).map((item) => item.id).filter(Boolean));
  return profiles.map((profile, index) => {
    const targetSummary = summarizeTargets({ maxLabelLength: profile.labelLength });
    const selectedTargets = {
      ...targetSummary,
      targetGroups: (targetSummary?.targetGroups || []).map((group) => ({
        ...group,
        ...(unclassifiedGroupKeys.has(group.key) ? { classificationSource: 'unclassified' } : {}),
        clusters: (group.clusters || []).map((cluster) => ({
          ...cluster,
          members: (cluster.members || []).map((member) => {
            const copy = { ...member };
            delete copy.id;
            return copy;
          })
        }))
      }))
    };
    const existingContext = existingStructureContext ? {
      fixedRoots: (existingStructureContext.fixedRoots || []).filter((item) => !isUnclassifiedInstanceParent(item)).map((item) => ({
        ...item, label: String(item.label || '').slice(0, profile.labelLength)
      })),
      referenceHierarchy: (existingStructureContext.referenceHierarchy || [])
        .filter((item) => !isUnclassifiedInstanceParent(item)).map((item) => ({
          ...item,
          ...(excludedUnclassifiedParentIds.has(item.parentId) ? { parentId: null } : {}),
          label: String(item.label || '').slice(0, profile.labelLength)
        })),
      oldMiddleClasses: (existingStructureContext.oldMiddleClasses || []).filter((item) => !isUnclassifiedInstanceParent(item)).map((item) => ({
        ...item, label: String(item.label || '').slice(0, profile.labelLength),
        examples: (item.examples || []).map((example) => ({
          type: example.type, label: String(example.label || '').slice(0, profile.labelLength)
        }))
      })),
      omittedOldMiddleClassCount: 0,
      eligibleParents: (existingStructureContext.eligibleParents || []).filter((item) => !isUnclassifiedInstanceParent(item)).map((item) => ({
        ...item, label: String(item.label || '').slice(0, profile.labelLength)
      })),
      eligibleDestinations: (existingStructureContext.eligibleDestinations || []).filter((item) => !isUnclassifiedInstanceParent(item)).map((item) => ({
        id: item.id, type: item.type, parentId: item.parentId, selected: item.selected,
        label: String(item.label || '').slice(0, profile.labelLength)
      }))
    } : null;
    const userPayload = {
      objective, latestInstruction, conversationMemo, targetTypes, revisionScope,
      fixedRoots: isInstanceStructurePlan
        ? (fixedRoots || []).filter((item) => !isUnclassifiedInstanceParent(item)) : fixedRoots,
      selectedStructureNodes: Array.isArray(selectedStructureNodes) ? selectedStructureNodes : [],
      selectedTargets,
      ...(existingContext ? { existingStructureContext: existingContext } : {}),
      ...(Array.isArray(previousStructure) ? { previousStructure: previousStructure.map((item) => ({
        k: item.kind, c: item.classId || null, i: item.key || null,
        selectionKey: item.selectionKey || null,
        n: String(item.label || '').slice(0, profile.labelLength),
        p: item.kind === 'new_top' ? item.groupKey || item.parentId || null : item.parentId || null,
        q: item.parentKey || null, r: String(item.criteria || '').slice(0, profile.labelLength)
      })) } : {})
    };
    const systemPrompt = isInstanceStructurePlan
      ? createInstanceStructurePlanPrompt({
        profileIndex: index,
        hasExistingStructure: Boolean(existingContext && [
          existingContext.referenceHierarchy,
          existingContext.oldMiddleClasses,
          existingContext.eligibleParents,
          existingContext.eligibleDestinations
        ].some((items) => Array.isArray(items) && items.length)),
        hasPreviousStructure: Array.isArray(previousStructure) && previousStructure.length > 0
      })
      : createReorganizationStructureSystemPrompt({
        profileIndex: index,
        hasExistingStructure: Boolean(existingStructureContext),
        hasPreviousStructure: Array.isArray(previousStructure) && previousStructure.length > 0
      });
    return Object.freeze({ profileIndex: index, input: Object.freeze([
      { role: 'system', content: systemPrompt },
      { role: 'user', content: JSON.stringify(userPayload) }
    ]) });
  });
}

export function selectReorganizationStructureInput(candidates, { maxBytes, measureBytes = (input) => new TextEncoder().encode(JSON.stringify(input)).byteLength }) {
  for (const candidate of candidates) {
    const requestBytes = measureBytes(candidate.input);
    if (requestBytes <= maxBytes) return Object.freeze({ ...candidate, requestBytes });
  }
  return null;
}
