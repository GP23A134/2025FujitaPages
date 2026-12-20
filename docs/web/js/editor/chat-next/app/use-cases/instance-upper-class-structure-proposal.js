const MAX_INPUT_BYTES = 100000;
const MAX_LABEL_LENGTH = 500;
const MOVE_BATCH_SIZE = 100;
const MOVE_REQUEST_CONCURRENCY = 4;

const CLASS_STRUCTURE_SCHEMA = Object.freeze({
  type: 'object',
  additionalProperties: false,
  properties: {
    upperClasses: {
      type: 'array', minItems: 1,
      items: {
        type: 'object', additionalProperties: false,
        properties: {
          name: { type: 'string', minLength: 1, maxLength: 100 },
          criteria: { type: 'string', minLength: 1, maxLength: 300 },
          terminalClasses: {
            type: 'array', minItems: 1,
            items: {
              type: 'object', additionalProperties: false,
              properties: {
                name: { type: 'string', minLength: 1, maxLength: 100 },
                criteria: { type: 'string', minLength: 1, maxLength: 300 }
              },
              required: ['name', 'criteria']
            }
          }
        },
        required: ['name', 'criteria', 'terminalClasses']
      }
    }
  },
  required: ['upperClasses']
});

const INSTANCE_MOVE_SCHEMA = Object.freeze({
  type: 'object', additionalProperties: false,
  properties: {
    assignments: { type: 'array', minItems: 1, maxItems: MOVE_BATCH_SIZE, items: {
      type: 'object', additionalProperties: false,
      properties: {
        instanceKey: { type: 'string', maxLength: 20 },
        decision: { type: 'string', enum: ['move', 'hold'] },
        terminalClassKey: { type: ['string', 'null'], maxLength: 20 },
        reason: { type: 'string', maxLength: 240 }
      },
      required: ['instanceKey', 'decision', 'terminalClassKey', 'reason']
    } }
  },
  required: ['assignments']
});

const INSTANCE_MOVE_SYSTEM_PROMPT = [
  '選択中インスタンスのラベルを、利用者が決定した上位クラス・末端クラス構造に分類します。',
  '入力の各instanceKeyについて必ず一件ずつ判定し、同じキーを重複させたり省略したりしません。',
  'ラベルの意味とクラスの分類基準を照合し、移動先の末端クラスを一つ選びます。十分な根拠がない場合はholdにして、理由を簡潔に示します。',
  '出力の末端クラスキーは入力されたstructure内のterminalClassKeyだけを使います。上位クラスや末端クラスを追加・改名・変更しません。',
  '入力のinstanceKeyは一時参照キーです。ID、URI、入力外のキーを作らず、上位クラス名と末端クラス名を使った親子関係を変えません。',
  '返答は指定JSONスキーマに一致するJSONだけにしてください。'
].join('\n');

const STRUCTURE_SYSTEM_PROMPT = [
  '選択中の全インスタンスラベルを比較し、その集合を説明できる上位クラスと末端クラスの構造を設計します。',
  'まずラベルを意味と分類軸に沿って末端クラスへ整理し、次に末端クラス同士を比較します。複数の末端クラスに共通する分類概念が明確な場合だけ、その概念を上位クラスにします。共通概念のない末端クラスは無理にまとめず、別の上位クラスにします。',
  '出力は上位クラス→末端クラス→インスタンスの三層です。各上位クラスに末端クラスを一つ以上置きます。末端クラスを入れ子にしたり、上位クラスの下に別の上位クラスを置いたりしません。',
  '全ラベルを検討対象にし、少数派や他と異なるラベルも黙って省略しません。分類できないラベルは、意味が読み取れる範囲で独立した分類として扱います。対象ラベルから判断できない背景や属性は補いません。',
  '上位クラス名と末端クラス名は、概念を簡潔に表す自然な日本語の名詞句にします。英語ラベルは意味を読み取って日本語にし、英語表記をそのまま分類名にしません。分類基準は各クラスに含める範囲が分かる短い説明にします。',
  '既存階層は読み取り専用の参考情報です。既存ノードを親として出力したり、既存ノードの名前や構造を変更したりしません。既存階層の情報がない場合は、存在すると仮定しません。未分類クラスを提案構造に含めません。',
  '入力にIDはありません。ID、URI、グループ識別子、親ID、インスタンスごとの移動先を出力しません。親子関係はupperClasses配列の入れ子だけで表現します。',
  '返答は指定JSONスキーマに一致するJSONだけにしてください。'
].join('\n');

const CONSOLIDATION_SYSTEM_PROMPT = [
  '分割入力から得た候補構造を、選択中の全インスタンスに対応する一つの構造案にまとめます。',
  '候補にある末端クラスを横断して比較し、明確な共通概念があれば、その末端クラスを一つの上位クラスの下にまとめます。共通概念のない分類や異なる分類軸は統合しません。重複する上位クラス・末端クラスだけを統合し、分類基準と粒度をそろえます。',
  '候補構造だけを根拠にし、新しい対象や候補にない分類概念を作りません。ラベルの少ない候補も、別の候補と統合できる根拠がなければ残します。',
  '出力は上位クラス→末端クラスの二段だけです。各上位クラスに末端クラスを一つ以上置き、末端クラスを入れ子にしません。親子関係はJSONの入れ子だけで表現します。',
  '参照階層は読み取り専用で、候補構造を書き換える根拠にしません。ID、URI、グループ識別子、親ID、個別インスタンスの移動先を出力しません。',
  '返答は指定JSONスキーマに一致するJSONだけにしてください。'
].join('\n');

const REVISION_SYSTEM_PROMPT = [
  'previousStructureは直前に提示した上位クラス構造案です。latestInstructionに書かれた修正をこの案へ反映します。',
  '利用者が指定した追加、削除、分割、統合、名称変更を反映し、指定されていない部分は維持して、修正後の案全体を返します。',
  'excludedStructureは利用者が構造案から除外した項目です。latestInstructionで復元を明示しない限り、修正案にも含めません。',
  'previousStructureが空の場合は、instanceLabelsをもとにlatestInstructionを反映した新しい構造案を設計します。',
  '修正後も上位クラス→末端クラスの二段構造を守り、末端クラスの入れ子や空の上位クラスを作りません。既存インスタンスの移動やデータ変更は提案しません。',
  '上位クラス名と末端クラス名は自然な日本語にし、英語ラベルは意味を読み取って日本語にまとめます。',
  '返答は指定JSONスキーマに一致するJSONだけにしてください。'
].join('\n');

function outputText(response) {
  const text = response?.output?.flatMap((item) => item.content || [])
    .find((item) => item.type === 'output_text')?.text;
  if (typeof text !== 'string') throw new Error('構造設計AIからJSON応答を取得できませんでした。');
  return text;
}

function parseStructure(response) {
  let parsed;
  try { parsed = JSON.parse(outputText(response)); }
  catch (error) {
    if (error instanceof SyntaxError) throw new Error('構造設計AIの応答をJSONとして読み取れませんでした。');
    throw error;
  }
  const upperClasses = parsed?.upperClasses;
  if (!Array.isArray(upperClasses) || !upperClasses.length) {
    throw new Error('構造設計AIが上位クラスを返しませんでした。');
  }
  const normalized = upperClasses.map((upper) => ({
    name: String(upper?.name || '').trim(),
    criteria: String(upper?.criteria || '').trim(),
    terminalClasses: Array.isArray(upper?.terminalClasses) ? upper.terminalClasses.map((terminal) => ({
      name: String(terminal?.name || '').trim(),
      criteria: String(terminal?.criteria || '').trim()
    })) : []
  }));
  if (normalized.some((upper) => !upper.name || !upper.criteria || !upper.terminalClasses.length
    || upper.terminalClasses.some((terminal) => !terminal.name || !terminal.criteria))) {
    throw new Error('構造設計AIの応答に、名称・分類基準または末端クラスが不足しています。');
  }
  return normalized;
}

function collectReferenceHierarchy(snapshot) {
  const items = (snapshot?.context?.classes || []).filter((item) =>
    ['top', 'middle'].includes(item?.type) && item.access !== 'editable'
      && String(item.label || '').trim() && String(item.label || '').trim() !== '未分類');
  return items.filter((item) => item.type === 'top').map((top) => ({
    upperClass: String(top.label).trim(),
    terminalClasses: items.filter((item) => item.type === 'middle' && item.parentId === top.id)
      .map((item) => String(item.label).trim())
  }));
}

function utf8Bytes(value) {
  return new TextEncoder().encode(JSON.stringify(value)).byteLength;
}

function partitionLabels(labels, existingHierarchy) {
  const parts = [];
  let current = [];
  for (const label of labels) {
    const candidate = [...current, label];
    const probe = { instanceLabels: candidate, existingHierarchy };
    if (current.length && utf8Bytes(probe) > MAX_INPUT_BYTES) {
      parts.push(current);
      current = [label];
    } else current = candidate;
    if (utf8Bytes({ instanceLabels: current, existingHierarchy }) > MAX_INPUT_BYTES) {
      throw new Error('選択中のインスタンスラベル一件がAI入力上限を超えています。ラベルを短くしてから再実行してください。');
    }
  }
  if (current.length) parts.push(current);
  return parts;
}

function requestFor(client, config, { systemPrompt, payload, signal, diagnosticTaskLabel }) {
  return client.request({
    apiKey: config.apiKey,
    model: config.model,
    signal,
    diagnosticTaskLabel,
    input: [
      { role: 'system', content: systemPrompt },
      { role: 'user', content: JSON.stringify(payload) }
    ],
    maxOutputTokens: config.maxOutputTokens,
    textFormat: { type: 'json_schema', name: 'upper_class_structure_proposal', strict: true, schema: CLASS_STRUCTURE_SCHEMA }
  });
}

async function consolidateStructures({ client, config, structures, instanceLabelCount, existingHierarchy, signal, onProgress }) {
  let layer = structures.map((upperClasses) => ({ upperClasses }));
  let round = 0;
  while (layer.length > 1) {
    const groups = [];
    let group = [];
    for (const candidate of layer) {
      const next = [...group, candidate];
      if (group.length && utf8Bytes({ candidateStructures: next, instanceLabelCount, existingHierarchy }) > MAX_INPUT_BYTES) {
        groups.push(group);
        group = [candidate];
      } else group = next;
    }
    if (group.length) groups.push(group);
    const nextLayer = [];
    for (let index = 0; index < groups.length; index += 1) {
      if (groups[index].length === 1) {
        nextLayer.push(groups[index][0]);
        continue;
      }
      round += 1;
      onProgress({ stage: 'instance_upper_structure_consolidation', index, total: groups.length, round });
      const response = await requestFor(client, config, {
        systemPrompt: CONSOLIDATION_SYSTEM_PROMPT,
        payload: { candidateStructures: groups[index], instanceLabelCount, existingHierarchy },
        signal,
        diagnosticTaskLabel: '上位クラスの構造案統合'
      });
      nextLayer.push({ upperClasses: parseStructure(response) });
    }
    if (nextLayer.length >= layer.length) throw new Error('分割した構造案を一つにまとめられませんでした。');
    layer = nextLayer;
  }
  return layer[0].upperClasses;
}

export async function createInstanceUpperClassStructureProposal({
  client, getApiRequestConfig, scopeSnapshot, previousProposal = null,
  revisionInstruction = '', signal, onProgress = () => {}
} = {}) {
  if (!client || typeof client.request !== 'function') throw new TypeError('構造設計AIクライアントが接続されていません。');
  if (typeof getApiRequestConfig !== 'function') throw new TypeError('AI設定取得処理が接続されていません。');
  const isRevision = Boolean(previousProposal && Array.isArray(previousProposal.upperClasses));
  const selected = (scopeSnapshot?.selectedClasses || []).filter((item) => item?.type === 'class');
  if (!isRevision && !selected.length) return { status: 'responded', message: '選択中のインスタンスがありません。インスタンスを選択してから依頼してください。' };
  if (!isRevision && selected.length !== (scopeSnapshot?.selectedClasses || []).length) {
    return { status: 'responded', message: '選択範囲にインスタンス以外が含まれています。インスタンスだけを選択して依頼してください。' };
  }
  const instanceLabels = isRevision
    ? (Array.isArray(previousProposal.instanceLabels) ? previousProposal.instanceLabels : [])
    : selected.map((item) => String(item.label || '').trim());
  const instanceRecords = isRevision
    ? (Array.isArray(previousProposal.instanceRecords) ? previousProposal.instanceRecords : [])
    : selected.map((item) => ({ id: item.id, label: String(item.label || '').trim() }));
  if (!isRevision && instanceLabels.some((label) => !label)) {
    return { status: 'responded', message: 'ラベルのないインスタンスが選択されています。ラベルを設定してから依頼してください。' };
  }
  if (!isRevision && instanceLabels.some((label) => label.length > MAX_LABEL_LENGTH)) {
    return { status: 'responded', message: `インスタンスラベルが${MAX_LABEL_LENGTH}文字を超えています。対象ラベルを短くしてから依頼してください。` };
  }
  const existingHierarchy = isRevision && Array.isArray(previousProposal.existingHierarchy)
    ? previousProposal.existingHierarchy : collectReferenceHierarchy(scopeSnapshot);
  const config = getApiRequestConfig();
  const partialStructures = [];
  if (isRevision) {
    const payload = {
      latestInstruction: String(revisionInstruction || '').trim(),
      instanceCount: previousProposal.instanceCount || instanceLabels.length,
      instanceLabels,
      existingHierarchy,
      previousStructure: previousProposal.upperClasses,
      excludedStructure: Array.isArray(previousProposal.excludedStructure) ? previousProposal.excludedStructure : []
    };
    if (utf8Bytes(payload) > MAX_INPUT_BYTES) {
      throw new Error('修正対象の上位クラス構造案がAI入力上限を超えています。対象範囲を小さくしてから再実行してください。');
    }
    onProgress({ stage: 'instance_upper_structure_revision', index: 1, total: 1 });
    const response = await requestFor(client, config, {
      systemPrompt: REVISION_SYSTEM_PROMPT,
      payload,
      signal,
      diagnosticTaskLabel: '上位クラス構造案の修正'
    });
    partialStructures.push(parseStructure(response));
  } else {
    const partitions = partitionLabels(instanceLabels, existingHierarchy);
    for (let index = 0; index < partitions.length; index += 1) {
      onProgress({ stage: 'instance_upper_structure', index: index + 1, total: partitions.length });
      const response = await requestFor(client, config, {
        systemPrompt: STRUCTURE_SYSTEM_PROMPT,
        payload: { instanceLabels: partitions[index], existingHierarchy },
        signal,
        diagnosticTaskLabel: '上位クラスの構造案'
      });
      partialStructures.push(parseStructure(response));
    }
  }
  const upperClasses = partialStructures.length === 1 ? partialStructures[0]
    : await consolidateStructures({
      client, config, structures: partialStructures, instanceLabelCount: instanceLabels.length,
      existingHierarchy, signal, onProgress
    });
  return {
    status: 'completed',
    message: isRevision
      ? `直前の上位クラス構造案を修正しました。対象インスタンス${previousProposal.instanceCount || instanceLabels.length}件の移動や所属変更は行っていません。`
      : `選択中のインスタンス${instanceLabels.length}件から上位クラスの構造案を作成しました。移動や所属変更は行っていません。`,
    instanceUpperClassStructureProposal: {
      instanceCount: isRevision ? previousProposal.instanceCount || instanceLabels.length : instanceLabels.length,
      instanceLabels,
      instanceRecords,
      existingHierarchy,
      excludedStructure: [],
      upperClasses
    }
  };
}

export async function createInstanceUpperClassMoveProposal({
  client, getApiRequestConfig, decidedProposal, signal, onProgress = () => {}
} = {}) {
  if (!client || typeof client.request !== 'function') throw new TypeError('移動案AIクライアントが接続されていません。');
  if (typeof getApiRequestConfig !== 'function') throw new TypeError('AI設定取得処理が接続されていません。');
  const records = Array.isArray(decidedProposal?.instanceRecords) ? decidedProposal.instanceRecords : [];
  const upperClasses = Array.isArray(decidedProposal?.upperClasses) ? decidedProposal.upperClasses : [];
  if (!records.length || !upperClasses.length) {
    return { status: 'responded', message: '移動案を作成するためのインスタンスまたは決定済みクラス構造がありません。' };
  }
  if (records.some((item) => typeof item.id !== 'string' || !item.id || !String(item.label || '').trim())) {
    return { status: 'responded', message: '移動案に必要なインスタンス参照またはラベルが不足しています。構造案を作り直してください。' };
  }
  const structure = upperClasses.flatMap((upper, upperIndex) => upper.terminalClasses.map((terminal, terminalIndex) => ({
    terminalClassKey: `T${upperIndex + 1}_${terminalIndex + 1}`,
    upperClass: upper.name,
    upperClassCriteria: upper.criteria,
    terminalClass: terminal.name,
    terminalClassCriteria: terminal.criteria
  })));
  if (!structure.length) return { status: 'responded', message: '決定済み構造に末端クラスがありません。構造案を修正してください。' };
  const config = getApiRequestConfig();
  const seenIds = new Set();
  for (const item of records) {
    if (seenIds.has(item.id)) {
      return { status: 'responded', message: '選択中インスタンスに重複した識別子があります。選択範囲を確認してください。' };
    }
    seenIds.add(item.id);
  }
  const batches = [];
  for (let start = 0; start < records.length; start += MOVE_BATCH_SIZE) {
    const batch = records.slice(start, start + MOVE_BATCH_SIZE).map((item, offset) => ({
      instanceKey: `I${start + offset + 1}`,
      id: item.id,
      label: String(item.label).trim()
    }));
    const inputItems = batch.map(({ instanceKey, label }) => ({ instanceKey, label }));
    const payload = { structure, instances: inputItems };
    if (utf8Bytes(payload) > MAX_INPUT_BYTES) {
      return { status: 'responded', message: '移動案の入力が上限を超えました。対象インスタンスを分けて依頼してください。' };
    }
    batches.push({ batch, payload, index: Math.floor(start / MOVE_BATCH_SIZE) + 1 });
  }
  const structureByKey = new Map(structure.map((item) => [item.terminalClassKey, item]));
  const classifyBatch = async ({ batch, payload, index }) => {
    onProgress({ stage: 'instance_upper_structure_move_proposal', index, total: batches.length });
    const response = await client.request({
      apiKey: config.apiKey,
      model: config.model,
      signal,
      diagnosticTaskLabel: '上位クラス構造案からのインスタンス移動案',
      input: [
        { role: 'system', content: INSTANCE_MOVE_SYSTEM_PROMPT },
        { role: 'user', content: JSON.stringify(payload) }
      ],
      maxOutputTokens: config.maxOutputTokens,
      textFormat: { type: 'json_schema', name: 'instance_move_proposal', strict: true, schema: INSTANCE_MOVE_SCHEMA }
    });
    let parsed;
    try { parsed = JSON.parse(outputText(response)); }
    catch (error) {
      if (error instanceof SyntaxError) throw new Error('移動案AIの応答をJSONとして読み取れませんでした。');
      throw error;
    }
    const returned = parsed?.assignments;
    if (!Array.isArray(returned)) throw new Error('移動案AIからインスタンスの判定結果を取得できませんでした。');
    const batchByKey = new Map(batch.map((item) => [item.instanceKey, item]));
    const returnedKeys = new Set();
    const assignments = [];
    for (const item of returned) {
      const source = batchByKey.get(item?.instanceKey);
      if (!source || returnedKeys.has(item.instanceKey)) throw new Error('移動案AIが対象外または重複したインスタンスキーを返しました。');
      returnedKeys.add(item.instanceKey);
      if (item.decision === 'move') {
        const target = structureByKey.get(item.terminalClassKey);
        if (!target) throw new Error('移動案AIが決定済み構造にない末端クラスを指定しました。');
        assignments.push({ instanceId: source.id, instanceLabel: source.label,
          upperClass: target.upperClass, terminalClass: target.terminalClass, decision: 'move', reason: item.reason || '' });
      } else if (item.decision === 'hold' && item.terminalClassKey === null && String(item.reason || '').trim()) {
        assignments.push({ instanceId: source.id, instanceLabel: source.label,
          upperClass: null, terminalClass: null, decision: 'hold', reason: String(item.reason).trim() });
      } else throw new Error('移動案AIが不正な移動先または保留理由を返しました。');
    }
    if (returnedKeys.size !== batch.length) throw new Error('移動案AIの結果に判定されていないインスタンスがあります。');
    return assignments;
  };
  const assignments = [];
  for (let offset = 0; offset < batches.length; offset += MOVE_REQUEST_CONCURRENCY) {
    const batchResults = await Promise.all(batches.slice(offset, offset + MOVE_REQUEST_CONCURRENCY).map(classifyBatch));
    assignments.push(...batchResults.flat());
  }
  const moveCount = assignments.filter((item) => item.decision === 'move').length;
  const holdCount = assignments.length - moveCount;
  return {
    status: 'completed',
    message: `決定済みの上位クラス構造に基づき、インスタンス${records.length}件の移動案を作成しました（移動候補${moveCount}件・保留${holdCount}件）。データには適用していません。`,
    instanceUpperClassMoveProposal: { instanceCount: records.length, moveCount, holdCount, assignments }
  };
}
