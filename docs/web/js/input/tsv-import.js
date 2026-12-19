(() => {
  const normalizeHeader = (value) => String(value || '').replace(/^\uFEFF/, '').trim().toLocaleLowerCase('ja-JP');
  window.parseInstanceLabelTsv = (text) => {
    const lines = String(text || '').replace(/^\uFEFF/, '').split(/\r?\n/);
    const firstLine = (lines[0] || '').split('\t').map(normalizeHeader);
    const idNames = new Set(['id', '識別子', 'インスタンスid', 'instanceid', 'instance id']);
    const labelNames = new Set(['label', 'ラベル', '名称', 'インスタンス名', 'instancelabel', 'instance label']);
    const idColumn = firstLine.findIndex((value) => idNames.has(value));
    const labelColumn = firstLine.findIndex((value) => labelNames.has(value));
    const hasHeader = idColumn >= 0 && labelColumn >= 0;
    const columns = hasHeader ? { id: idColumn, label: labelColumn } : { id: 0, label: 1 };
    const rows = new Map();
    const errors = [];
    lines.slice(hasHeader ? 1 : 0).forEach((line, offset) => {
      if (!line.trim()) return;
      const fields = line.split('\t');
      const id = String(fields[columns.id] || '').trim();
      const label = String(fields[columns.label] || '').trim();
      const lineNumber = offset + (hasHeader ? 2 : 1);
      if (!id) {
        errors.push(`${lineNumber}行目にIDがありません。`);
        return;
      }
      if (rows.has(id)) {
        errors.push(`${lineNumber}行目のID「${id}」が重複しています。`);
        return;
      }
      rows.set(id, { id, label });
    });
    if (errors.length) throw new Error(errors.slice(0, 5).join(' '));
    if (!rows.size) throw new Error('IDを含むデータ行がありません。');
    return [...rows.values()];
  };
})();
