(() => {
  const fileInput = document.getElementById('file-input');
  const dropZone = document.getElementById('drop-zone');
  const fileCount = document.getElementById('file-count');
  const fileList = document.getElementById('file-list');
  const conversionSettings = document.getElementById('conversion-settings');
  const convertButton = document.getElementById('convert-button');
  const status = document.getElementById('status');
  const resultPanel = document.getElementById('result-panel');
  const sourceSummary = document.getElementById('source-summary');
  const notices = document.getElementById('notices');
  const idSuggestions = document.getElementById('id-suggestions');
  const settingIds = ['instance-id-var', 'instance-label-var', 'class-id-var', 'class-label-var', 'membership-instance-var', 'membership-class-var', 'hierarchy-child-var', 'hierarchy-parent-var', 'instance-id-prefix', 'class-id-prefix', 'top-class-id-prefix', 'middle-class-id-prefix', 'normalize-hierarchy-ids'];
  const settingsStorageKey = 'fujita.web-input.sparql-converter.settings.v1';
  const editorButton = document.getElementById('open-editor');
  const handoffStatus = document.getElementById('handoff-status');
  const requestedNextPage = new URLSearchParams(window.location.search).get('next');
  const nextPage = ['browse.html', 'edit.html?mode=hierarchy'].includes(requestedNextPage) ? requestedNextPage : 'edit.html';
  const loadCurrentDataButton = document.getElementById('load-current-data-button');
  const currentDataStatus = document.getElementById('current-data-status');
  let sessionError = null;
  const workspaceSession = window.dataWorkspace.beginSession().catch((error) => {
    sessionError = error;
    return null;
  });
  window.inputWorkspaceSession = workspaceSession;
  window.inputSessionError = () => sessionError;
  window.addEventListener('pagehide', () => window.dataWorkspace.releaseSession(), { once: true });
  let selectedFiles = [];
  let converted = null;
  let hasSavedSettings = false;
  let currentWebDataPromise = null;
  editorButton.textContent = '一覧に登録';

  const getCurrentWebData = () => {
    if (!currentWebDataPromise) {
      currentWebDataPromise = Promise.all([
        fetch('web/data/generated/class-data.json', { cache: 'no-cache' }),
        fetch('web/data/generated/instance-data.json', { cache: 'no-cache' })
      ]).then(async ([classResponse, instanceResponse]) => {
        if (!classResponse.ok || !instanceResponse.ok) throw new Error('Web出力JSONを読み込めません。');
        const [classData, instanceData] = await Promise.all([classResponse.json(), instanceResponse.json()]);
        return { ...classData, ...instanceData };
      }).catch((error) => {
        currentWebDataPromise = null;
        throw error;
      });
    }
    return currentWebDataPromise;
  };

  try {
    const savedSettings = JSON.parse(localStorage.getItem(settingsStorageKey) || '{}');
    hasSavedSettings = Object.keys(savedSettings).length > 0;
    settingIds.forEach((id) => {
      const input = document.getElementById(id);
      if (typeof savedSettings[id] === 'boolean') input.checked = savedSettings[id];
      else if (typeof savedSettings[id] === 'string') input.value = savedSettings[id];
    });
  } catch {}

  const setStatus = (message, isError = false) => {
    status.textContent = message;
    status.classList.toggle('is-error', isError);
  };
  const getValue = (binding, key) => {
    const value = binding?.[key]?.value;
    return typeof value === 'string' && value.trim() ? value.trim() : '';
  };
  const normalizeClassId = (id) => id.replace(/(?<=\/class\/)([mt])_0+(\d+)$/, '$1_$2');
  const currentSettings = () => Object.fromEntries(settingIds.map((id) => {
    const input = document.getElementById(id);
    return [id, input.type === 'checkbox' ? input.checked : input.value.trim()];
  }));
  const proposeSettings = (sourceFiles) => {
    const variables = new Set(sourceFiles.flatMap((source) => source.variables));
    const valuesFor = (variable) => sourceFiles.flatMap((source) => source.bindings.map((binding) => getValue(binding, variable)).filter(Boolean));
    const detectVariable = (preferred, predicate) => preferred.find((name) => variables.has(name)
      && valuesFor(name).some((value) => value)) || [...variables].find((name) => predicate(valuesFor(name))) || '';
    const instanceId = detectVariable(['st', 's', 'o', 'instance', 'instanceId'], (values) => values.some((value) => /\/(?:data|instance)\//i.test(value)));
    const classId = detectVariable(['stc', 'sClass', 'oClass', 'class', 'classId'], (values) => values.some((value) => /\/class\//i.test(value)));
    const labelVariable = (idVariable) => variables.has(`${idVariable}Label`) ? `${idVariable}Label`
      : [...variables].find((name) => /label$/i.test(name)) || '';
    const proposals = {
      'instance-id-var': instanceId,
      'instance-label-var': labelVariable(instanceId),
      'class-id-var': classId,
      'class-label-var': labelVariable(classId),
      'membership-instance-var': instanceId,
      'membership-class-var': classId,
      'hierarchy-child-var': detectVariable(['stClass', 'sClass', 'oClass'], (values) => values.some((value) => /\/class\//i.test(value))),
      'hierarchy-parent-var': detectVariable(['stType', 'sType', 'oType'], (values) => values.some((value) => /\/class\//i.test(value)))
    };
    const missingFor = (idVariable, labelVariable) => sourceFiles.reduce((count, source) => count
      + source.bindings.filter((binding) => getValue(binding, labelVariable) && !getValue(binding, idVariable)).length, 0);
    const missingInstanceIds = missingFor(instanceId, proposals['instance-label-var']);
    const missingClassIds = missingFor(classId, proposals['class-label-var']);
    const inferPrefix = (variable) => {
      const counts = new Map();
      valuesFor(variable).forEach((value) => {
        if (!/^[a-z][a-z\d+.-]*:\/\//i.test(value)) return;
        const prefix = value.slice(0, value.lastIndexOf('/') + 1);
        counts.set(prefix, (counts.get(prefix) || 0) + 1);
      });
      return [...counts].sort((a, b) => b[1] - a[1])[0]?.[0] || '';
    };
    if (!hasSavedSettings) {
      Object.entries(proposals).forEach(([id, value]) => { if (value) document.getElementById(id).value = value; });
      document.getElementById('instance-id-prefix').value = missingInstanceIds ? inferPrefix(instanceId) : '';
      document.getElementById('class-id-prefix').value = missingClassIds ? inferPrefix(classId) : '';
    }
    return {
      variables: proposals,
      missingInstanceIds,
      missingClassIds,
      instancePrefix: document.getElementById('instance-id-prefix').value.trim(),
      classPrefix: document.getElementById('class-id-prefix').value.trim(),
      topClassPrefix: document.getElementById('top-class-id-prefix').value.trim(),
      middleClassPrefix: document.getElementById('middle-class-id-prefix').value.trim()
    };
  };
  const prepareId = (id, kind, settings) => {
    const prefix = settings[kind === 'class' ? 'class-id-prefix' : 'instance-id-prefix'];
    let value = id;
    if (prefix && !/^[a-z][a-z\d+.-]*:\/\//i.test(value)) value = `${prefix}${value}`;
    if (kind === 'class' && settings['normalize-hierarchy-ids']) value = normalizeClassId(value);
    return value;
  };
  const typeForClass = (id) => {
    const normalized = normalizeClassId(id);
    if (/\/class\/t_\d+$/.test(normalized)) return 'top';
    if (/\/class\/m_\d+$/.test(normalized)) return 'middle';
    return 'class';
  };
  const appendFile = (file) => {
    if (!selectedFiles.some((existing) => existing.name === file.name && existing.size === file.size && existing.lastModified === file.lastModified)) selectedFiles.push(file);
  };
  const renderFileList = () => {
    fileList.replaceChildren();
    selectedFiles.forEach((file, index) => {
      const row = document.createElement('li');
      const name = document.createElement('span'); name.textContent = file.name;
      const remove = document.createElement('button'); remove.type = 'button'; remove.className = 'remove-file'; remove.textContent = '×';
      remove.setAttribute('aria-label', `${file.name}を選択から削除`);
      remove.addEventListener('click', () => {
        selectedFiles.splice(index, 1);
        converted = null;
        resultPanel.hidden = true;
        editorButton.disabled = true;
        handoffStatus.textContent = '';
        renderFileList();
        setStatus(selectedFiles.length ? '選択したファイルを変換できます。' : '対応ファイルを選択してください。');
      });
      row.append(name, remove); fileList.append(row);
    });
    fileCount.textContent = selectedFiles.length ? `${selectedFiles.length}ファイル選択中` : 'ファイルは選択されていません。';
    fileList.hidden = selectedFiles.length === 0;
    conversionSettings.hidden = selectedFiles.length === 0;
    convertButton.disabled = selectedFiles.length === 0;
  };
  const addFiles = (files) => {
    [...(files || [])].forEach(appendFile);
    fileInput.value = '';
    converted = null;
    resultPanel.hidden = true;
    editorButton.disabled = true;
    handoffStatus.textContent = '';
    renderFileList();
    setStatus(selectedFiles.length ? '選択したファイルを変換できます。' : '対応ファイルを選択してください。');
  };
  const addRecord = (map, id, label, kind, settings) => {
    if (!id) return;
    const normalizedId = prepareId(id, kind, settings);
    const current = map.get(normalizedId);
    if (!current) map.set(normalizedId, { id: normalizedId, label: label || '', ...(kind === 'class' ? { type: typeForClass(normalizedId) } : {}) });
    else if (!current.label && label) current.label = label;
  };
  const readBindingRows = (root, fileName) => {
    const bindings = root?.results?.bindings;
    if (!Array.isArray(bindings)) throw new Error(`${fileName}: results.bindings配列がありません。`);
    return bindings;
  };
  const showPreview = (output) => {
    resultPanel.classList.remove('is-stale');
    document.getElementById('class-count').textContent = output.classInstanceData.classes.length.toLocaleString('ja-JP');
    document.getElementById('instance-count').textContent = output.classInstanceData.instances.length.toLocaleString('ja-JP');
    document.getElementById('membership-count').textContent = output.classInstanceData.instanceClassRelations.length.toLocaleString('ja-JP');
    document.getElementById('hierarchy-count').textContent = output.hierarchyData?.relations.length.toLocaleString('ja-JP') || '0';
    sourceSummary.replaceChildren();
    output.sourceFiles.forEach((source) => {
      const row = document.createElement('article');
      const name = document.createElement('strong'); name.textContent = source.name;
      const detail = document.createElement('span'); detail.textContent = source.detail || `SPARQL結果 ${source.rowCount.toLocaleString('ja-JP')}行`;
      row.append(name, detail); sourceSummary.append(row);
    });
    idSuggestions.replaceChildren();
    const missingIdCount = output.idProposals.missingInstanceIds + output.idProposals.missingClassIds;
    const idMessage = document.createElement('p');
    if (missingIdCount === 0) {
      idMessage.textContent = '元データにIDがあるため、そのIDをそのまま使います。新しいIDの提案はありません。';
      idMessage.className = 'id-keep-message';
    } else {
      idMessage.textContent = `IDがない名称を検出しました: インスタンス ${output.idProposals.missingInstanceIds}件 / クラス ${output.idProposals.missingClassIds}件。既存データのID変数と接頭辞を候補として表示しています。`;
    }
    idSuggestions.append(idMessage);
    if (!(output.hierarchyData?.classes || []).some((item) => ['top', 'middle'].includes(item.type))) {
      const prefixNote = document.createElement('p');
      prefixNote.textContent = `未入力の上位・中間クラスは、作成時に上位「${output.idProposals.topClassPrefix}」・中間「${output.idProposals.middleClassPrefix}」の接頭辞で自動採番する設定です。`;
      idSuggestions.append(prefixNote);
    }
    if (missingIdCount > 0) {
      [
        `インスタンスID変数候補: ${output.idProposals.variables['instance-id-var'] || '未検出'} / 接頭辞候補: ${output.idProposals.instancePrefix || '未検出'}`,
        `クラスID変数候補: ${output.idProposals.variables['class-id-var'] || '未検出'} / 接頭辞候補: ${output.idProposals.classPrefix || '未検出'}`
      ].forEach((line) => { const p = document.createElement('p'); p.textContent = line; idSuggestions.append(p); });
    }
    document.getElementById('download-base').disabled = false;
    document.getElementById('download-hierarchy').disabled = !output.hierarchyData;
    editorButton.disabled = false;
    notices.replaceChildren();
    const noticeLines = [
      `ラベルなし: クラス ${output.unlabeledClasses}件、インスタンス ${output.unlabeledInstances}件`,
      `クラス未割り当て: ${output.unassignedInstances}件`
    ];
    noticeLines.forEach((line) => { const p = document.createElement('p'); p.className = 'notice'; p.textContent = line; notices.append(p); });
    const hierarchyClasses = output.hierarchyData?.classes || [];
    if (!hierarchyClasses.some((item) => ['top', 'middle'].includes(item.type))) {
      const p = document.createElement('p');
      p.className = 'notice success';
      p.textContent = '上位・中間クラスがないため、読み込み後にクラスを作成するときIDが自動採番されます。';
      notices.append(p);
    }
    if (output.hierarchyData) {
      document.getElementById('hierarchy-output-card').hidden = false;
      document.getElementById('hierarchy-output-info').textContent = `${output.hierarchyData.classes.length.toLocaleString('ja-JP')}クラス / ${output.hierarchyData.relations.length.toLocaleString('ja-JP')}関係`;
      document.getElementById('hierarchy-preview').textContent = JSON.stringify(output.hierarchyData, null, 2).slice(0, 3600);
    } else {
      document.getElementById('hierarchy-output-card').hidden = true;
    }
    document.getElementById('base-output-info').textContent = `${output.classInstanceData.classes.length.toLocaleString('ja-JP')}クラス / ${output.classInstanceData.instances.length.toLocaleString('ja-JP')}インスタンス`;
    document.getElementById('base-preview').textContent = JSON.stringify(output.classInstanceData, null, 2).slice(0, 3600);
    resultPanel.hidden = false;
  };
  const convertTsv = async (file) => {
    const instances = window.parseInstanceLabelTsv(await file.text());
    const root = { id: 'https://kozaki-lab.jp/REFV-KG/class/t_0', label: '未分類', type: 'top' };
    converted = {
      sourceFiles: [{ name: file.name, rowCount: instances.length, detail: `ID・ラベルTSV ${instances.length.toLocaleString('ja-JP')}件（未分類 t_0）` }],
      idProposals: { variables: {}, missingInstanceIds: 0, missingClassIds: 0, instancePrefix: '', classPrefix: '', topClassPrefix: 't_', middleClassPrefix: 'm_' },
      classInstanceData: { classes: [], instances, classRelations: [], instanceClassRelations: instances.map(({ id }) => ({ instance: id, class: root.id })) },
      hierarchyData: { classes: [root], relations: [] },
      unlabeledClasses: 0,
      unlabeledInstances: instances.filter((item) => !item.label).length,
      unassignedInstances: 0
    };
    showPreview(converted);
    setStatus('TSVを読み込みました。件数と内容を確認してください。');
  };
  const convert = async () => {
    if (!selectedFiles.length) return;
    convertButton.disabled = true;
    setStatus('ファイル形式を判別して変換しています。');
    try {
      const tsvFiles = selectedFiles.filter((file) => /\.tsv$/i.test(file.name));
      if (tsvFiles.length) {
        if (selectedFiles.length !== 1) throw new Error('TSVは1ファイルずつ選択してください。');
        await convertTsv(tsvFiles[0]);
        return;
      }
      const sourceFiles = await Promise.all(selectedFiles.map(async (file) => {
        let parsed;
        try { parsed = JSON.parse(await file.text()); }
        catch { throw new Error(`${file.name}: JSONを読み取れません。`); }
        if (Array.isArray(parsed?.classes) && Array.isArray(parsed?.relations)) return { file, parsed, kind: 'history' };
        return {
          file,
          kind: 'sparql',
          variables: Array.isArray(parsed?.head?.vars) ? parsed.head.vars : [],
          bindings: readBindingRows(parsed, file.name)
        };
      }));
      const history = sourceFiles.filter((source) => source.kind === 'history');
      if (history.length) {
        if (selectedFiles.length !== 1) throw new Error('分類履歴JSONは1ファイルずつ選択してください。');
        await loadHistory(history[0].file, history[0].parsed);
        return;
      }
      const idProposals = proposeSettings(sourceFiles);
      const settings = currentSettings();
      const instances = new Map();
      const classes = new Map();
      const memberships = new Map();
      const hierarchyRelations = new Map();
      const labelPairs = [
        [settings['instance-id-var'], settings['instance-label-var'], 'instance'],
        [settings['class-id-var'], settings['class-label-var'], 'class'],
        ['s', 'sLabel', 'instance'], ['o', 'oLabel', 'instance'], ['st', 'stLabel', 'instance'],
        ['stc', 'stcLabel', 'class'], ['sClass', 'sClassLabel', 'class'], ['oClass', 'oClassLabel', 'class'],
        ['stClass', 'stClassLabel', 'class'], ['sType', 'sTypeLabel', 'class'], ['oType', 'oTypeLabel', 'class'], ['stType', 'stTypeLabel', 'class']
      ];
      const membershipPairs = [
        [settings['membership-instance-var'], settings['membership-class-var']],
        ['st', 'stc'], ['s', 'sClass'], ['o', 'oClass']
      ];
      const hierarchyPairs = [
        [settings['hierarchy-child-var'], settings['hierarchy-parent-var']],
        ['sClass', 'sType'], ['oClass', 'oType'], ['stClass', 'stType']
      ];
      sourceFiles.forEach(({ bindings }) => bindings.forEach((binding) => {
        labelPairs.forEach(([idKey, labelKey, kind]) => {
          const id = getValue(binding, idKey);
          if (id) addRecord(kind === 'class' ? classes : instances, id, getValue(binding, labelKey), kind, settings);
        });
        membershipPairs.forEach(([instanceKey, classKey]) => {
          const rawInstanceId = getValue(binding, instanceKey);
          const rawClassId = getValue(binding, classKey);
          const instanceId = rawInstanceId ? prepareId(rawInstanceId, 'instance', settings) : '';
          const classId = rawClassId ? prepareId(rawClassId, 'class', settings) : '';
          if (!instanceId || !classId) return;
          addRecord(instances, rawInstanceId, '', 'instance', settings);
          addRecord(classes, rawClassId, '', 'class', settings);
          memberships.set(`${instanceId}\u0000${classId}`, { instance: instanceId, class: classId });
        });
        hierarchyPairs.forEach(([childKey, parentKey]) => {
          const rawChildId = getValue(binding, childKey);
          const rawParentId = getValue(binding, parentKey);
          if (!rawChildId || !rawParentId) return;
          const childId = prepareId(rawChildId, 'class', settings);
          const parentId = prepareId(rawParentId, 'class', settings);
          addRecord(classes, rawChildId, '', 'class', settings);
          addRecord(classes, rawParentId, '', 'class', settings);
          if (!hierarchyRelations.has(childId)) hierarchyRelations.set(childId, { child: childId, parent: parentId });
        });
      }));

      const allClasses = [...classes.values()].sort((a, b) => a.id.localeCompare(b.id));
      const classInstanceClasses = allClasses.filter((item) => item.type === 'class');
      const classRelations = [...hierarchyRelations.values()].sort((a, b) => a.child.localeCompare(b.child));
      const classInstanceData = {
        classes: classInstanceClasses,
        instances: [...instances.values()].sort((a, b) => a.id.localeCompare(b.id)),
        classRelations: [],
        instanceClassRelations: [...memberships.values()].sort((a, b) => `${a.instance}\u0000${a.class}`.localeCompare(`${b.instance}\u0000${b.class}`))
      };
      const hasHierarchy = classRelations.length > 0 || allClasses.some((item) => item.type !== 'class');
      const hierarchyData = hasHierarchy ? { classes: allClasses, relations: classRelations } : null;
      const assignedInstances = new Set(classInstanceData.instanceClassRelations.map((item) => item.instance));
      const output = {
        sourceFiles: sourceFiles.map(({ file, bindings }) => ({ name: file.name, rowCount: bindings.length })),
        idProposals,
        classInstanceData,
        hierarchyData,
        unlabeledClasses: allClasses.filter((item) => !item.label.trim()).length,
        unlabeledInstances: classInstanceData.instances.filter((item) => !item.label.trim()).length,
        unassignedInstances: classInstanceData.instances.length - assignedInstances.size
      };
      converted = output;
      showPreview(output);
      setStatus('変換が完了しました。件数と内容を確認してください。');
    } catch (error) {
      converted = null;
      resultPanel.hidden = true;
      editorButton.disabled = true;
      setStatus(error.message || '変換に失敗しました。', true);
    } finally {
      convertButton.disabled = selectedFiles.length === 0;
    }
  };
  const loadHistory = async (file, snapshot) => {
    try {
      if (!Array.isArray(snapshot?.classes) || !Array.isArray(snapshot?.relations)) {
        throw new Error('クラス一覧と親子関係を含む全件JSONを選択してください。差分形式は読み込めません。');
      }
      if (!snapshot.classes.every((item) => item && typeof item.id === 'string'
        && (item.label === undefined || typeof item.label === 'string')
        && ['top', 'middle', 'class'].includes(item.type))) {
        throw new Error('クラスに必要なIDとtype（top / middle / class）が揃っていません。');
      }
      if (!snapshot.relations.every((item) => item && typeof item.child === 'string' && typeof item.parent === 'string')) {
        throw new Error('親子関係のchildまたはparentが不正です。');
      }
      const current = await getCurrentWebData();
      const instances = current?.instanceData?.instances;
      const memberships = current?.instanceClassData?.relations;
      if (!Array.isArray(instances) || !Array.isArray(memberships)) {
        throw new Error('現在のWeb出力データからインスタンスと所属関係を読み込めません。');
      }
      const currentTargetLabels = new Map((current.targetClassData?.classes || []).map((item) => [item.id, item.label || '']));
      const classes = snapshot.classes.map((item) => ({
        id: item.id,
        label: item.label || currentTargetLabels.get(item.id) || '',
        type: item.type
      }));
      const relations = snapshot.relations.map(({ child, parent }) => ({ child, parent }));
      const targetClasses = classes.filter((item) => item.type === 'class');
      converted = {
        sourceFiles: [{ name: file.name, rowCount: classes.length, detail: `分類履歴 ${classes.length.toLocaleString('ja-JP')}クラス / ${relations.length.toLocaleString('ja-JP')}関係` }],
        idProposals: {
          variables: {}, missingInstanceIds: 0, missingClassIds: 0,
          instancePrefix: '', classPrefix: '',
          topClassPrefix: document.getElementById('top-class-id-prefix').value.trim(),
          middleClassPrefix: document.getElementById('middle-class-id-prefix').value.trim()
        },
        classInstanceData: {
          classes: targetClasses,
          instances: instances.map((item) => ({ ...item })),
          classRelations: [],
          instanceClassRelations: memberships.map((item) => ({ ...item }))
        },
        hierarchyData: { classes, relations },
        unlabeledClasses: classes.filter((item) => !item.label.trim()).length,
        unlabeledInstances: instances.filter((item) => !String(item.label || '').trim()).length,
        unassignedInstances: instances.length - new Set(memberships.map((item) => item.instance)).size
      };
      showPreview(converted);
      setStatus('分類履歴と現在のWeb出力データを組み合わせました。');
    } catch (error) {
      converted = null;
      resultPanel.hidden = true;
      editorButton.disabled = true;
      throw error;
    }
  };
  const download = (fileName, value) => {
    const blob = new Blob([`${JSON.stringify(value, null, 2)}\n`], { type: 'application/json;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a'); link.href = url; link.download = fileName; link.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  };

  const loadCurrentData = async () => {
    loadCurrentDataButton.disabled = true;
    currentDataStatus.textContent = '現在のWeb出力データを読み込んでいます。';
    currentDataStatus.classList.remove('is-error');
    try {
      const current = await getCurrentWebData();
      const hierarchyClasses = current?.classData?.classes;
      const targets = current?.targetClassData?.classes;
      const relations = current?.classData?.relations;
      const instances = current?.instanceData?.instances;
      const memberships = current?.instanceClassData?.relations;
      if (![hierarchyClasses, targets, relations, instances, memberships].every(Array.isArray)) {
        throw new Error('現在のWeb出力データが揃っていません。');
      }
      const classes = [
        ...hierarchyClasses.map((item) => ({ ...item })),
        ...targets.map((item) => ({ ...item, type: 'class' }))
      ];
      const classInstances = {
        classes: targets.map((item) => ({ ...item, type: 'class' })),
        instances: instances.map((item) => ({ ...item })),
        classRelations: [],
        instanceClassRelations: memberships.map((item) => ({ ...item }))
      };
      converted = {
        sourceFiles: [{
          name: 'web/data/generated/', rowCount: classes.length,
          detail: `現在のWeb出力 ${instances.length.toLocaleString('ja-JP')}インスタンス / ${targets.length.toLocaleString('ja-JP')}クラス / ${memberships.length.toLocaleString('ja-JP')}所属`
        }],
        idProposals: {
          variables: {}, missingInstanceIds: 0, missingClassIds: 0,
          instancePrefix: '', classPrefix: '',
          topClassPrefix: document.getElementById('top-class-id-prefix').value.trim(),
          middleClassPrefix: document.getElementById('middle-class-id-prefix').value.trim()
        },
        classInstanceData: classInstances,
        hierarchyData: { classes, relations: relations.map(({ child, parent }) => ({ child, parent })) },
        unlabeledClasses: classes.filter((item) => !String(item.label || '').trim()).length,
        unlabeledInstances: instances.filter((item) => !String(item.label || '').trim()).length,
        unassignedInstances: instances.length - new Set(memberships.map((item) => item.instance)).size
      };
      selectedFiles = [];
      renderFileList();
      showPreview(converted);
      setStatus('現在のWeb出力データをJSON形式にまとめました。');
      currentDataStatus.textContent = '読み込みました。下の確認欄からインスタンス・クラスJSONと階層JSONを保存できます。';
    } catch (error) {
      converted = null;
      resultPanel.hidden = true;
      editorButton.disabled = true;
      currentDataStatus.textContent = error.message || '現在のWeb出力データを読み込めませんでした。';
      currentDataStatus.classList.add('is-error');
    } finally {
      loadCurrentDataButton.disabled = false;
    }
  };

  const buildWorkspace = (output) => {
    const base = output.classInstanceData;
    const classesById = new Map();
    (base.classes || []).forEach((item) => classesById.set(item.id, { ...item }));
    (output.hierarchyData?.classes || []).forEach((item) => {
      const existing = classesById.get(item.id);
      classesById.set(item.id, existing ? { ...existing, ...item } : { ...item });
    });
    const classes = [...classesById.values()];
    const relationsByChild = new Map();
    (output.hierarchyData?.relations || base.classRelations || []).forEach((item) => {
      const existing = relationsByChild.get(item.child);
      if (existing && existing.parent !== item.parent) {
        throw new Error(`同じクラスに異なる親が指定されています: ${item.child}`);
      }
      relationsByChild.set(item.child, { child: item.child, parent: item.parent, relation: 'subClassOf' });
    });
    const parentedIds = new Set(relationsByChild.keys());
    const orphans = classes.filter((item) => item.type !== 'top' && !parentedIds.has(item.id));
    if (orphans.some((item) => item.type === 'middle')) {
      throw new Error('親が指定されていない中間クラスがあります。階層データを確認してください。');
    }
    if (orphans.length) {
      const usedIds = new Set(classes.map((item) => item.id));
      let rootId = 'https://kozaki-lab.jp/REFV-KG/class/t_0';
      let suffix = 0;
      while (usedIds.has(rootId) && classesById.get(rootId)?.label !== '未分類') {
        rootId = `https://kozaki-lab.jp/REFV-KG/class/new-t_import_${++suffix}`;
      }
      if (!classesById.has(rootId)) {
        const root = { id: rootId, label: '未分類', type: 'top' };
        classes.push(root);
        classesById.set(rootId, root);
      }
      orphans.forEach((item) => relationsByChild.set(item.id, {
        child: item.id, parent: rootId, relation: 'subClassOf'
      }));
    }
    const relations = [...relationsByChild.values()];
    const hierarchyIssues = window.validateHierarchyGraph(classes, relations);
    if (hierarchyIssues.length) throw new Error(hierarchyIssues[0].message);
    const instanceIds = new Set((base.instances || []).map((item) => item.id));
    const classIds = new Set(classes.map((item) => item.id));
    const memberships = base.instanceClassRelations || [];
    memberships.forEach((item, index) => {
      if (!instanceIds.has(item.instance)) throw new Error(`所属関係の${index + 1}件目が存在しないインスタンスを参照しています。`);
      if (!classIds.has(item.class)) throw new Error(`所属関係の${index + 1}件目が存在しないクラスを参照しています。`);
    });
    return {
      classData: { classes, relations },
      targetClassData: { classes: [] },
      instanceData: { instances: (base.instances || []).map((item) => ({ ...item })) },
      instanceClassData: { relations: memberships.map((item) => ({ ...item })) },
      workspaceMeta: {
        kind: 'converted',
        fileName: selectedFiles.map((file) => file.name).join(' + ') || output.sourceFiles.map((file) => file.name).join(' + ')
      }
    };
  };

  editorButton.addEventListener('click', async () => {
    if (!converted) return;
    editorButton.disabled = true;
    handoffStatus.textContent = '編集アプリへデータを渡しています…';
    handoffStatus.classList.remove('is-error');
    try {
      await workspaceSession;
      if (sessionError) throw sessionError;
      const workspace = buildWorkspace(converted);
      const isProgramData = converted.sourceFiles.some((source) => source.name === 'web/data/generated/');
      if (isProgramData) {
        await window.dataWorkspace.deactivateDataset();
        await window.dataWorkspace.rememberDefault(workspace);
        await window.dataWorkspace.save(workspace);
        handoffStatus.textContent = nextPage === 'browse.html'
          ? 'プログラム内のデータを開いています…'
          : 'プログラム内のデータを分類モードで開いています…';
        window.location.assign(nextPage);
        return;
      }
      const entry = await window.dataWorkspace.createDataset(workspace, selectedFiles.map((file) => file.name).join(' + ') || '名称未設定');
      handoffStatus.textContent = `「${entry.name}」をIndexedDBに保存しました。一覧へ戻ります…`;
      window.location.assign('index.html');
    } catch (error) {
      editorButton.disabled = false;
      handoffStatus.textContent = error.message || '編集画面へデータを渡せませんでした。';
      handoffStatus.classList.add('is-error');
    }
  });

  fileInput.addEventListener('change', () => addFiles(fileInput.files));
  loadCurrentDataButton.addEventListener('click', loadCurrentData);
  settingIds.forEach((id) => document.getElementById(id).addEventListener('change', () => {
    const values = currentSettings();
    try { localStorage.setItem(settingsStorageKey, JSON.stringify(values)); } catch {}
    converted = null;
    resultPanel.classList.add('is-stale');
    editorButton.disabled = true;
    handoffStatus.textContent = '';
    document.getElementById('download-base').disabled = true;
    document.getElementById('download-hierarchy').disabled = true;
    if (selectedFiles.length) setStatus('設定を変更しました。「設定を反映して再変換」を押してください。');
  }));
  dropZone.addEventListener('keydown', (event) => {
    if (event.target !== dropZone || !['Enter', ' '].includes(event.key)) return;
    event.preventDefault(); fileInput.click();
  });
  dropZone.addEventListener('dragover', (event) => { event.preventDefault(); dropZone.classList.add('is-dragging'); });
  dropZone.addEventListener('dragleave', (event) => {
    if (event.relatedTarget instanceof Node && dropZone.contains(event.relatedTarget)) return;
    dropZone.classList.remove('is-dragging');
  });
  dropZone.addEventListener('drop', (event) => {
    event.preventDefault(); dropZone.classList.remove('is-dragging'); addFiles(event.dataTransfer?.files);
  });
  convertButton.addEventListener('click', convert);
  document.getElementById('reconvert-button').addEventListener('click', convert);
  document.getElementById('download-base').addEventListener('click', () => converted && download('class-instance-data.json', converted.classInstanceData));
  document.getElementById('download-hierarchy').addEventListener('click', () => converted?.hierarchyData && download('class-hierarchy-data.json', converted.hierarchyData));

  if (new URLSearchParams(window.location.search).get('convert') === '1') {
    loadCurrentData().then(() => {
      if (converted) editorButton.click();
    });
  }
})();
