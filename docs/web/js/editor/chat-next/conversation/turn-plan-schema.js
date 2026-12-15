import { CHANGE_OPERATIONS, TURN_DISPOSITIONS } from './turn-plan.js?v=20261204-explicit-routing-v1';

const questionSchema = {
  type: 'object', additionalProperties: false,
  properties: {
    id: { type: 'string' }, text: { type: 'string' },
    options: { type: 'array', maxItems: 4, items: {
      type: 'object', additionalProperties: false,
      properties: { id: { type: 'string' }, label: { type: 'string' } },
      required: ['id', 'label']
    } }
  },
  required: ['id', 'text', 'options']
};

const unsupportedPartSchema = {
  type: 'object', additionalProperties: false,
  properties: { description: { type: 'string' }, reason: { type: 'string' } },
  required: ['description', 'reason']
};

const progressCommentsSchema = {
  type: 'object', additionalProperties: false,
  properties: {
    scope: { type: 'string' },
    hierarchy: { type: 'string' },
    organization: { type: 'string' },
    answer: { type: 'string' },
    proposal: { type: 'string' },
    research: { type: 'string' },
    validation: { type: 'string' },
    repair: { type: 'string' }
  },
  required: ['scope', 'hierarchy', 'organization', 'answer', 'proposal', 'research', 'validation', 'repair']
};

export const TURN_PLAN_SCHEMA = Object.freeze({
  type: 'object', additionalProperties: false,
  properties: {
    turnDisposition: { type: 'string', enum: [...TURN_DISPOSITIONS] },
    status: { type: 'string', enum: ['ready', 'needs_clarification', 'partially_supported', 'unsupported'] },
    taskType: { type: 'string', enum: ['read_only', 'change', 'mixed'] },
    structureMode: { type: 'string', enum: ['existing', 'design'] },
    reorganizationStyle: { type: 'string', enum: ['not_applicable', 'undetermined', 'targeted_adjustment', 'rebuild_subclasses'] },
    targetTypes: { type: 'array', minItems: 1, maxItems: 3, items: { type: 'string', enum: ['top', 'middle', 'class'] } },
    summary: { type: 'string' },
    reply: { type: 'string' },
    progressComments: progressCommentsSchema,
    executionBrief: {
      type: 'object', additionalProperties: false,
      properties: {
        objective: { type: 'string' },
        successCriteria: { type: 'array', items: { type: 'string' } },
        expectedResult: { type: 'string' }
      },
      required: ['objective', 'successCriteria', 'expectedResult']
    },
    conversationMemo: { type: ['object', 'null'], additionalProperties: false,
      properties: {
        summary: { type: 'string', maxLength: 800 },
        confirmedPoints: { type: 'array', maxItems: 12, items: { type: 'string', maxLength: 300 } },
        preferences: { type: 'array', maxItems: 8, items: { type: 'string', maxLength: 240 } },
        labelRules: { type: 'array', maxItems: 8, items: { type: 'string', maxLength: 240 } },
        tentativeSuggestions: { type: 'array', maxItems: 8, items: { type: 'string', maxLength: 300 } },
        openItems: { type: 'array', maxItems: 8, items: { type: 'string', maxLength: 240 } },
        structureDesign: { type: ['object', 'null'], additionalProperties: false, properties: {
          groupingRules: { type: 'array', maxItems: 12, items: { type: 'string', maxLength: 300 } },
          maxDepthBelowFixedRoot: { type: ['integer', 'null'], minimum: 1, maximum: 12 },
          otherConstraints: { type: 'array', maxItems: 8, items: { type: 'string', maxLength: 240 } }
        }, required: ['groupingRules', 'maxDepthBelowFixedRoot', 'otherConstraints'] }
      },
      required: ['summary', 'confirmedPoints', 'preferences', 'labelRules', 'tentativeSuggestions', 'openItems', 'structureDesign']
    },
    steps: { type: 'array', items: { type: 'string' } },
    dataNeeds: {
      type: 'object', additionalProperties: false,
      properties: {
        hierarchyIndex: { type: 'boolean' },
        selectedClassDetails: { type: 'boolean' },
        parentContext: { type: 'string', enum: ['none', 'direct_parent', 'ancestor_chain'] },
        instanceContext: { type: 'string', enum: ['none', 'membership_summary', 'instance_content'] }
      },
      required: ['hierarchyIndex', 'selectedClassDetails', 'parentContext', 'instanceContext']
    },
    scopeNeeds: {
      type: 'object', additionalProperties: false,
      properties: {
        referenceBeyondSelection: { type: 'boolean' },
        changeBeyondSelection: { type: 'boolean' }
      },
      required: ['referenceBeyondSelection', 'changeBeyondSelection']
    },
    changeOperations: { type: 'array', items: { type: 'string', enum: [...CHANGE_OPERATIONS] } },
    questions: { type: 'array', items: questionSchema },
    unsupportedParts: { type: 'array', items: unsupportedPartSchema }
  },
  required: [
    'turnDisposition', 'status', 'taskType', 'structureMode', 'reorganizationStyle', 'targetTypes', 'summary', 'reply', 'progressComments',
    'executionBrief', 'conversationMemo', 'steps', 'dataNeeds', 'scopeNeeds', 'changeOperations', 'questions', 'unsupportedParts'
  ]
});
