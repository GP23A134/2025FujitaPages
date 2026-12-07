export const PROPOSAL_RESPONSE_SCHEMA = Object.freeze({
  type: 'object', additionalProperties: false,
  properties: {
    message: { type: 'string', maxLength: 120 },
    structureAssessment: {
      type: 'object', additionalProperties: false,
      properties: {
        needsRevision: { type: 'boolean' },
        reason: { type: 'string', maxLength: 240 },
        affectedTargetIds: { type: 'array', maxItems: 2000, items: { type: 'string' } }
      },
      required: ['needsRevision', 'reason', 'affectedTargetIds']
    },
    proposals: {
      type: 'array', maxItems: 100, items: {
        type: 'object', additionalProperties: false,
        properties: {
          id: { type: 'string' },
          title: { type: 'string', maxLength: 60 },
          summary: { type: 'string', maxLength: 100 },
          reason: { type: 'string', maxLength: 120 },
          uncertainties: { type: 'array', items: { type: 'string', maxLength: 120 }, maxItems: 8 },
          questions: { type: 'array', items: {
            type: 'object', additionalProperties: false,
            properties: {
              id: { type: 'string' }, text: { type: 'string', maxLength: 400 },
              options: { type: 'array', maxItems: 4, items: {
                type: 'object', additionalProperties: false,
                properties: { id: { type: 'string' }, label: { type: 'string', maxLength: 120 } },
                required: ['id', 'label']
              } }
            },
            required: ['id', 'text', 'options']
          }, maxItems: 5 },
          operations: { type: 'array', maxItems: 100, items: {
            type: 'array', minItems: 2, maxItems: 5, items: { type: 'string' }
          } }
        },
        required: ['id', 'title', 'summary', 'reason', 'uncertainties', 'questions', 'operations']
      }
    },
    alternativeGroups: { type: 'array', maxItems: 100, items: {
      type: 'object', additionalProperties: false,
      properties: { id: { type: 'string' }, proposalIds: { type: 'array', minItems: 2, maxItems: 3, items: { type: 'string' } } },
      required: ['id', 'proposalIds']
    } },
    targetReviews: {
      type: 'object', additionalProperties: false,
      properties: {
        unchangedIds: { type: 'array', items: { type: 'string' } },
        holds: { type: 'array', items: { type: 'array', minItems: 2, maxItems: 2, items: { type: 'string', maxLength: 160 } } }
      },
      required: ['unchangedIds', 'holds']
    }
  },
  required: ['message', 'structureAssessment', 'proposals', 'alternativeGroups', 'targetReviews']
});
