import { createRecordId } from '../ids.js';

const STORAGE_KEY = 'classEditorChatNextConversations-v1';
const MAX_CONVERSATIONS = 100;
const MAX_MESSAGES = 500;
const normalizeConversationMemo = (value) => {
  if (!value || typeof value !== 'object') return null;
  const cleanList = (items, limit, itemLimit) => Array.isArray(items)
    ? items.slice(0, limit).flatMap((item) => typeof item === 'string' && item.trim()
      ? [item.trim().slice(0, itemLimit)] : []) : [];
  const oldNotes = value.structureDesign ? null : value;
  const structureSource = value.structureDesign || (Array.isArray(value.confirmedDecisions) ? {
    groupingRules: value.confirmedDecisions,
    labelRules: value.labelRules,
    maxDepthBelowFixedRoot: value.maxDepthBelowFixedRoot,
    otherConstraints: []
  } : null);
  const maxDepth = Number.isSafeInteger(structureSource?.maxDepthBelowFixedRoot)
    && structureSource.maxDepthBelowFixedRoot >= 1 && structureSource.maxDepthBelowFixedRoot <= 12
    ? structureSource.maxDepthBelowFixedRoot : null;
  return {
    summary: typeof value.summary === 'string' ? value.summary.trim().slice(0, 800) : '',
    confirmedPoints: cleanList(value.confirmedPoints || oldNotes?.confirmedDecisions, 12, 300),
    preferences: cleanList(value.preferences, 8, 240),
    labelRules: cleanList(value.labelRules || oldNotes?.labelRules || structureSource?.labelRules, 8, 240),
    tentativeSuggestions: cleanList(value.tentativeSuggestions, 8, 300),
    openItems: cleanList(value.openItems || oldNotes?.unresolvedQuestions, 8, 240),
    structureDesign: structureSource ? {
      groupingRules: cleanList(structureSource.groupingRules, 12, 300),
      maxDepthBelowFixedRoot: maxDepth,
      otherConstraints: cleanList(structureSource.otherConstraints, 8, 240)
    } : null
  };
};

function normalizeConversation(value) {
  if (!value || typeof value !== 'object' || typeof value.id !== 'string' || !value.id) return null;
  const messages = Array.isArray(value.messages) ? value.messages.slice(-MAX_MESSAGES).flatMap((message) => {
    if (!message || !['user', 'assistant'].includes(message.role) || typeof message.text !== 'string') return [];
    return [{
      id: typeof message.id === 'string' ? message.id : createRecordId('message'),
      role: message.role,
      text: message.text,
      workId: typeof message.workId === 'string' ? message.workId : null,
      createdAt: Number.isFinite(message.createdAt) ? message.createdAt : Date.now()
    }];
  }) : [];
  return {
    id: value.id,
    title: typeof value.title === 'string' && value.title.trim() ? value.title.trim().slice(0, 100) : '新しい相談',
    titleIsCustom: value.titleIsCustom === true,
    status: ['active', 'completed', 'archived'].includes(value.status) ? value.status : 'active',
    conversationMemo: normalizeConversationMemo(value.conversationMemo || (value.structureNotes ? {
      confirmedDecisions: value.structureNotes.confirmedDecisions,
      tentativeSuggestions: value.structureNotes.tentativeSuggestions,
      labelRules: value.structureNotes.labelRules,
      maxDepthBelowFixedRoot: value.structureNotes.maxDepthBelowFixedRoot,
      unresolvedQuestions: value.structureNotes.unresolvedQuestions
    } : null)),
    messages,
    createdAt: Number.isFinite(value.createdAt) ? value.createdAt : Date.now(),
    updatedAt: Number.isFinite(value.updatedAt) ? value.updatedAt : Date.now()
  };
}

export function createConversationRepository({ storage, key = STORAGE_KEY, makeId = () => createRecordId('conversation'), now = () => Date.now() }) {
  if (!storage || typeof storage.get !== 'function' || typeof storage.set !== 'function') {
    throw new TypeError('会話保存アダプターが必要です。');
  }
  function readAll() {
    try {
      const parsed = JSON.parse(storage.get(key) || '[]');
      return Array.isArray(parsed) ? parsed.map(normalizeConversation).filter(Boolean) : [];
    } catch { return []; }
  }
  function writeAll(records) {
    const bounded = records.map(normalizeConversation).filter(Boolean)
      .sort((left, right) => right.updatedAt - left.updatedAt).slice(0, MAX_CONVERSATIONS);
    return storage.set(key, JSON.stringify(bounded));
  }
  return Object.freeze({
    async create({ title = '新しい相談' } = {}) {
      const timestamp = now();
      const conversation = normalizeConversation({ id: makeId(), title, createdAt: timestamp, updatedAt: timestamp, messages: [] });
      if (!writeAll([conversation, ...readAll()])) throw new Error('会話を保存できませんでした。');
      return conversation;
    },
    async get({ conversationId }) {
      return readAll().find((conversation) => conversation.id === conversationId) || null;
    },
    async list() {
      return readAll().sort((left, right) => right.updatedAt - left.updatedAt);
    },
    async appendMessage({ conversationId, role, text, workId = null }) {
      if (!['user', 'assistant'].includes(role) || typeof text !== 'string') throw new TypeError('会話メッセージが不正です。');
      const records = readAll();
      const index = records.findIndex((conversation) => conversation.id === conversationId);
      if (index < 0) throw new Error('会話が見つかりません。');
      const conversation = records[index];
      records[index] = normalizeConversation({
        ...conversation,
        messages: [...conversation.messages, { id: createRecordId('message'), role, text, workId, createdAt: now() }],
        updatedAt: now()
      });
      if (!writeAll(records)) throw new Error('会話メッセージを保存できませんでした。');
      return records[index];
    },
    async rename({ conversationId, title }) {
      if (typeof title !== 'string' || !title.trim()) throw new TypeError('相談名が必要です。');
      const records = readAll();
      const index = records.findIndex((conversation) => conversation.id === conversationId);
      if (index < 0) return null;
      records[index] = normalizeConversation({ ...records[index], title, titleIsCustom: true, updatedAt: now() });
      if (!writeAll(records)) throw new Error('相談名を保存できませんでした。');
      return records[index];
    },
    async updateConversationMemo({ conversationId, memo }) {
      const records = readAll();
      const index = records.findIndex((conversation) => conversation.id === conversationId);
      if (index < 0) return null;
      records[index] = normalizeConversation({
        ...records[index], conversationMemo: normalizeConversationMemo(memo), structureNotes: undefined, updatedAt: now()
      });
      if (!writeAll(records)) throw new Error('会話メモを保存できませんでした。');
      return records[index];
    }
  });
}
