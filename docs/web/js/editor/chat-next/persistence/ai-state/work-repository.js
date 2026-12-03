import { CHANGE_OPERATIONS } from '../../conversation/turn-plan.js';
import { createRecordId } from '../ids.js';

const STORAGE_KEY = 'classEditorChatNextWorkState-v1';
const STATUSES = new Set(['running', 'awaiting_user', 'proposal_review', 'unsupported', 'completed', 'interrupted', 'stale', 'failed']);
const safeText = (value, limit) => typeof value === 'string' ? value.trim().slice(0, limit) : '';
const safeIds = (value) => Array.isArray(value)
  ? [...new Set(value.filter((id) => typeof id === 'string' && id.length <= 256))] : [];

function normalizeWork(record) {
  if (!record || typeof record !== 'object' || typeof record.id !== 'string' || !record.id
    || typeof record.conversationId !== 'string' || !record.conversationId) return null;
  const status = STATUSES.has(record.status) ? record.status : 'interrupted';
  return {
    id: record.id,
    conversationId: record.conversationId,
    objective: safeText(record.objective, 1200),
    policy: safeText(record.policy, 2400),
    requestedOperations: Array.isArray(record.requestedOperations)
      ? [...new Set(record.requestedOperations.filter((item) => CHANGE_OPERATIONS.includes(item)))] : [],
    effectiveOperations: Array.isArray(record.effectiveOperations)
      ? [...new Set(record.effectiveOperations.filter((item) => CHANGE_OPERATIONS.includes(item)))] : [],
    scope: record.scope && typeof record.scope === 'object' ? {
      rootIds: safeIds(record.scope.rootIds),
      editableIds: safeIds(record.scope.editableIds),
      referenceIds: safeIds(record.scope.referenceIds),
      referenceHierarchy: typeof record.scope.referenceHierarchy === 'boolean' ? record.scope.referenceHierarchy : null,
      dataVersion: safeText(record.scope.dataVersion, 256),
      stateSignature: safeText(record.scope.stateSignature, 64)
    } : null,
    checkpoint: record.checkpoint && typeof record.checkpoint === 'object' ? {
      stage: safeText(record.checkpoint.stage, 100),
      cursor: Number.isSafeInteger(record.checkpoint.cursor) && record.checkpoint.cursor >= 0 ? record.checkpoint.cursor : 0,
      completedIds: safeIds(record.checkpoint.completedIds),
      remainingIds: safeIds(record.checkpoint.remainingIds),
      dataVersion: safeText(record.checkpoint.dataVersion, 256),
      proposals: (() => {
        if (!Array.isArray(record.checkpoint.proposals)) return [];
        try {
          const serialized = JSON.stringify(record.checkpoint.proposals);
          const parsed = JSON.parse(serialized);
          return Array.isArray(parsed)
            ? parsed.filter((item) => item && typeof item === 'object' && item.proposal && typeof item.proposal === 'object')
            : [];
        } catch { return []; }
      })()
    } : null,
    pendingInteraction: record.pendingInteraction && typeof record.pendingInteraction === 'object'
      && typeof record.pendingInteraction.question === 'string' ? {
        id: safeText(record.pendingInteraction.id, 160),
        question: safeText(record.pendingInteraction.question, 1200),
        options: Array.isArray(record.pendingInteraction.options)
          ? record.pendingInteraction.options.slice(0, 4).map((option) => safeText(option, 300)) : []
      } : null,
    status,
    errorCode: safeText(record.errorCode, 100),
    createdAt: Number.isFinite(record.createdAt) ? record.createdAt : Date.now(),
    updatedAt: Number.isFinite(record.updatedAt) ? record.updatedAt : Date.now()
  };
}

export function createWorkRepository({ storage, key = STORAGE_KEY, makeId = () => createRecordId('work'), now = () => Date.now() }) {
  if (!storage || typeof storage.get !== 'function' || typeof storage.set !== 'function') {
    throw new TypeError('作業保存アダプターが必要です。');
  }
  function readAll() {
    try {
      const parsed = JSON.parse(storage.get(key) || '[]');
      return Array.isArray(parsed) ? parsed.map(normalizeWork).filter(Boolean) : [];
    } catch { return []; }
  }
  function writeAll(records) {
    return storage.set(key, JSON.stringify(records.map(normalizeWork).filter(Boolean)));
  }
  return Object.freeze({
    async create(input) {
      const record = normalizeWork({ ...input, id: makeId(), createdAt: now(), updatedAt: now() });
      if (!record) throw new TypeError('作業記録に会話IDが必要です。');
      const records = readAll();
      if (!writeAll([record, ...records])) throw new Error('作業状態を保存できませんでした。');
      return record;
    },
    async get({ conversationId, workId }) {
      return readAll().find((record) => record.id === workId && record.conversationId === conversationId) || null;
    },
    async list({ conversationId }) {
      return readAll().filter((record) => record.conversationId === conversationId)
        .sort((left, right) => right.updatedAt - left.updatedAt);
    },
    async update({ id, patch }) {
      const records = readAll();
      const index = records.findIndex((record) => record.id === id);
      if (index < 0) return false;
      records[index] = normalizeWork({ ...records[index], ...patch, id, updatedAt: now() });
      return writeAll(records);
    }
  });
}
