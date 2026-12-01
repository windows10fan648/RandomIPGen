(() => {
  const versionButtons = document.querySelectorAll('.toggle-btn');
  const countInput = document.getElementById('count');
  const countError = document.getElementById('countError');
  const presetButtons = document.querySelectorAll('.preset-btn');
  const rangeSelect = document.getElementById('range');
  const rangeHint = document.getElementById('rangeHint');
  const portsToggle = document.getElementById('portsToggle');
  const copyJsonlBtn = document.getElementById('copyJsonlBtn');
  const exportCsvBtn = document.getElementById('exportCsvBtn');
  const historyBox = document.getElementById('history');
  const historyList = document.getElementById('historyList');
  const clearHistoryBtn = document.getElementById('clearHistoryBtn');
  const generateBtn = document.getElementById('generateBtn');
  const resultsList = document.getElementById('resultsList');
  const resultsFilterWrap = document.getElementById('resultsFilterWrap');
  const resultsFilter = document.getElementById('resultsFilter');
  const filterCount = document.getElementById('filterCount');
  const emptyState = document.getElementById('emptyState');
  const globalControls = document.getElementById('globalControls');
  const copyAllBtn = document.getElementById('copyAllBtn');
  const exportJsonBtn = document.getElementById('exportJsonBtn');
  const downloadBtn = document.getElementById('downloadBtn');
  const regenerateBtn = document.getElementById('regenerateBtn');
  const resultsMeta = document.getElementById('resultsMeta');
  const versionBadge = document.getElementById('versionBadge');
  const totalCount = document.getElementById('totalCount');
  const toast = document.getElementById('toast');
  const themeToggle = document.getElementById('themeToggle');

  // Theme handling (works on all pages)
  (function initTheme() {
    const saved = localStorage.getItem('ripTheme');
    const prefersLight = window.matchMedia && window.matchMedia('(prefers-color-scheme: light)').matches;
    const theme = saved || (prefersLight ? 'light' : 'dark');
    document.documentElement.setAttribute('data-theme', theme);
  })();

  if (themeToggle) {
    themeToggle.addEventListener('click', () => {
      const current = document.documentElement.getAttribute('data-theme') || 'dark';
      const next = current === 'light' ? 'dark' : 'light';
      document.documentElement.setAttribute('data-theme', next);
      localStorage.setItem('ripTheme', next);
    });
  }

  // Only run generator logic on pages that contain the generator UI
  if (!generateBtn || !countInput || !rangeSelect) {
    return;
  }

  const spinner = generateBtn.querySelector('.spinner');
  const btnText = generateBtn.querySelector('.btn-text');
  const RANGES = {
    ipv4: ['any', 'private', 'public', 'loopback', 'link-local', 'multicast'],
    ipv6: ['any', 'global', 'unique-local', 'link-local', 'multicast'],
  };

  const RANGE_HINTS = {
    any: 'Any random address.',
    private: 'Private ranges (RFC 1918).',
    public: 'Publicly routable (excludes reserved ranges).',
    loopback: 'Loopback (127.0.0.0/8).',
    'link-local': 'Link-local (169.254.0.0/16 or fe80::/10).',
    multicast: 'Multicast addresses.',
    global: 'Global unicast (2000::/3).',
    'unique-local': 'Unique local (fc00::/7).',
  };

  let selectedVersion = 'ipv4';
  let currentRange = 'any';
  let addresses = [];
  let ports = [];
  let generating = false;

  async function copyToClipboard(text) {
    if (navigator.clipboard && navigator.clipboard.writeText) {
      try {
        await navigator.clipboard.writeText(text);
        return;
      } catch (e) {}
    }
    const ta = document.createElement('textarea');
    ta.value = text;
    ta.setAttribute('readonly', '');
    ta.style.position = 'fixed';
    ta.style.top = '-9999px';
    document.body.appendChild(ta);
    ta.select();
    const ok = document.execCommand('copy');
    ta.remove();
    if (!ok) throw new Error('Copy failed');
  }

  function flashButtonCopied(btn, duration = 1200) {
    const original = btn.dataset.label || btn.textContent;
    btn.dataset.label = original;
    btn.textContent = 'Copied!';
    btn.classList.add('copied');
    clearTimeout(btn._copyTimer);
    btn._copyTimer = setTimeout(() => {
      btn.textContent = original;
      btn.classList.remove('copied');
    }, duration);
  }

  function updatePortsToggleState() {
    portsToggle.disabled = false;
  }

  function updateRangeHint() {
    if (rangeHint) rangeHint.textContent = RANGE_HINTS[rangeSelect.value] || '';
  }

  function populateRanges(version) {
    rangeSelect.innerHTML = '';
    RANGES[version].forEach((r) => {
      const opt = document.createElement('option');
      opt.value = r;
      opt.textContent = r;
      rangeSelect.appendChild(opt);
    });
    updateRangeHint();
  }

  function syncVersionButtons(version) {
    versionButtons.forEach((b) => {
      const active = b.dataset.version === version;
      b.classList.toggle('active', active);
      b.setAttribute('aria-pressed', active ? 'true' : 'false');
    });
  }

  function syncPresetButtons() {
    const raw = countInput.value.trim();
    presetButtons.forEach((btn) => {
      btn.classList.toggle('active', btn.dataset.count === raw);
    });
  }

  rangeSelect.addEventListener('change', () => {
    updateRangeHint();
    saveSettings();
  });

  populateRanges(selectedVersion);
  updatePortsToggleState();

  // Restore saved settings
  try {
    const saved = JSON.parse(localStorage.getItem('ripSettings') || '{}');
    if (saved.version === 'ipv4' || saved.version === 'ipv6') {
      selectedVersion = saved.version;
      syncVersionButtons(selectedVersion);
      populateRanges(selectedVersion);
      updatePortsToggleState();
    }
    if (typeof saved.count === 'number' && Number.isInteger(saved.count) && saved.count >= 1 && saved.count <= 100) {
      countInput.value = saved.count;
    }
    if (saved.range && RANGES[selectedVersion].includes(saved.range)) {
      rangeSelect.value = saved.range;
      updateRangeHint();
    }
    if (typeof saved.ports === 'boolean') {
      portsToggle.checked = saved.ports;
    }
  } catch (e) {}

  function saveSettings() {
    try {
      localStorage.setItem('ripSettings', JSON.stringify({
        version: selectedVersion,
        count: Number(countInput.value),
        range: rangeSelect.value,
        ports: portsToggle.checked,
      }));
    } catch (e) {}
  }

  function loadHistory() {
    try {
      return JSON.parse(localStorage.getItem('ripHistory') || '[]');
    } catch (e) {
      return [];
    }
  }

  function saveHistory(version, range, addrList, portsArr) {
    try {
      const history = loadHistory();
      history.unshift({
        version,
        range: range || 'any',
        addresses: addrList.slice(),
        ports: portsArr.slice(),
        ts: Date.now(),
      });
      localStorage.setItem('ripHistory', JSON.stringify(history.slice(0, 5)));
    } catch (e) {}
  }

  function formatRelativeTime(ts) {
    if (!ts) return '';
    const diffSec = Math.max(0, Math.floor((Date.now() - ts) / 1000));
    if (diffSec < 60) return 'just now';
    const diffMin = Math.floor(diffSec / 60);
    if (diffMin < 60) return `${diffMin}m ago`;
    const diffHr = Math.floor(diffMin / 60);
    if (diffHr < 24) return `${diffHr}h ago`;
    return new Date(ts).toLocaleDateString();
  }

  function formatHistoryText(entry) {
    const includePorts = portsToggle.checked && Array.isArray(entry.ports) && entry.ports.length === entry.addresses.length;
    return entry.addresses
      .map((ip, i) => {
        if (!includePorts || !entry.ports[i]) return ip;
        return entry.version === 'ipv6' ? `[${ip}]:${entry.ports[i]}` : `${ip}:${entry.ports[i]}`;
      })
      .join('\n');
  }

  function renderHistory() {
    if (!historyBox || !historyList) return;
    const history = loadHistory();
    if (history.length === 0) {
      historyBox.hidden = true;
      historyList.innerHTML = '';
      return;
    }
    historyBox.hidden = false;
    historyList.innerHTML = '';
    history.forEach((h) => {
      if (!Array.isArray(h.addresses) || h.addresses.length === 0) return;
      const li = document.createElement('li');
      li.className = 'history-item';

      const label = document.createElement('span');
      label.className = 'history-meta';
      const rangePart = h.range ? ` · ${h.range}` : '';
      const timePart = h.ts ? ` · ${formatRelativeTime(h.ts)}` : '';
      label.textContent = `${String(h.version || 'ipv4').toUpperCase()} · ${h.addresses.length} IPs${rangePart}${timePart}`;

      const actions = document.createElement('div');
      actions.className = 'history-actions';

      const loadBtn = document.createElement('button');
      loadBtn.className = 'copy-btn';
      loadBtn.type = 'button';
      loadBtn.textContent = 'Load';
      loadBtn.addEventListener('click', () => {
        selectedVersion = h.version === 'ipv6' ? 'ipv6' : 'ipv4';
        currentRange = h.range || 'any';
        syncVersionButtons(selectedVersion);
        populateRanges(selectedVersion);
        if (RANGES[selectedVersion].includes(currentRange)) {
          rangeSelect.value = currentRange;
          updateRangeHint();
        }
        addresses = h.addresses.slice();
        ports = Array.isArray(h.ports) && h.ports.length === addresses.length
          ? h.ports.slice()
          : addresses.map(() => randomPort());
        if (resultsFilter) resultsFilter.value = '';
        renderResults();
        showToast(`Loaded ${addresses.length} addresses from history`, 'success');
      });

      const copyBtn = document.createElement('button');
      copyBtn.className = 'copy-btn';
      copyBtn.type = 'button';
      copyBtn.textContent = 'Copy';
      copyBtn.addEventListener('click', async () => {
        try {
          await copyToClipboard(formatHistoryText(h));
          flashButtonCopied(copyBtn);
          showToast('Copied batch from history', 'success');
        } catch (e) {
          showToast('Copy failed', 'error');
        }
      });

      actions.appendChild(loadBtn);
      actions.appendChild(copyBtn);
      li.appendChild(label);
      li.appendChild(actions);
      historyList.appendChild(li);
    });
  }

  if (clearHistoryBtn) {
    clearHistoryBtn.addEventListener('click', () => {
      try {
        localStorage.removeItem('ripHistory');
      } catch (e) {}
      renderHistory();
      showToast('History cleared', 'success');
    });
  }

  function randomPort() {
    return Math.floor(Math.random() * 65535) + 1;
  }

  function displayAddress(i) {
    const base = addresses[i];
    if (!base) return '';
    if (!portsToggle.checked || !ports[i]) return base;
    if (selectedVersion === 'ipv6') {
      return `[${base}]:${ports[i]}`;
    }
    return `${base}:${ports[i]}`;
  }

  function showToast(message, type = '') {
    toast.textContent = message;
    toast.className = 'toast show' + (type ? ' ' + type : '');
    clearTimeout(showToast._t);
    showToast._t = setTimeout(() => {
      toast.className = 'toast';
    }, 2200);
  }

  function setLoading(isLoading) {
    generating = isLoading;
    spinner.hidden = !isLoading;
    btnText.textContent = isLoading ? 'Generating...' : 'Generate IPs';
    updateGenerateButton();
  }

  function validateCount() {
    const raw = countInput.value.trim();
    if (!raw) return null;
    const n = Number(raw);
    if (!Number.isInteger(n) || n < 1 || n > 100) {
      return null;
    }
    return n;
  }

  versionButtons.forEach((btn) => {
    btn.addEventListener('click', () => {
      selectedVersion = btn.dataset.version;
      syncVersionButtons(selectedVersion);
      populateRanges(selectedVersion);
      updatePortsToggleState();
      saveSettings();
    });
  });

  presetButtons.forEach((btn) => {
    btn.addEventListener('click', () => {
      countInput.value = btn.dataset.count;
      updateGenerateButton();
      saveSettings();
    });
  });

  function updateGenerateButton() {
    const v = validateCount();
    const invalid = v === null;
    countInput.setAttribute('aria-invalid', invalid ? 'true' : 'false');
    if (countError) countError.hidden = !invalid;
    syncPresetButtons();
    generateBtn.disabled = invalid || generating;
    const hasResults = addresses.length > 0;
    regenerateBtn.disabled = invalid || generating || !hasResults;
  }

  countInput.addEventListener('input', () => {
    updateGenerateButton();
    saveSettings();
  });

  portsToggle.addEventListener('change', () => {
    renderResults();
    saveSettings();
  });

  if (resultsFilter) {
    resultsFilter.addEventListener('input', () => {
      renderResults();
    });
  }

  if (copyJsonlBtn) {
    copyJsonlBtn.addEventListener('click', async () => {
      if (addresses.length === 0) return;
      try {
        const jsonl = addresses
          .map((a, i) => JSON.stringify({ ip: a, port: portsToggle.checked ? ports[i] : null }))
          .join('\n');
        await copyToClipboard(jsonl);
        flashButtonCopied(copyJsonlBtn);
        showToast('Copied JSONL', 'success');
      } catch (e) {
        showToast('Copy failed', 'error');
      }
    });
  }

  if (exportCsvBtn) {
    exportCsvBtn.addEventListener('click', () => {
      if (addresses.length === 0) return;
      const rows = ['ip,port'];
      addresses.forEach((a, i) => {
        rows.push(`${a},${portsToggle.checked ? ports[i] : ''}`);
      });
      const blob = new Blob([rows.join('\n') + '\n'], { type: 'text/csv;charset=utf-8' });
      const url = URL.createObjectURL(blob);
      const link = document.createElement('a');
      link.href = url;
      link.download = `${selectedVersion}-addresses.csv`;
      document.body.appendChild(link);
      link.click();
      link.remove();
      URL.revokeObjectURL(url);
      showToast('Exported CSV file', 'success');
    });
  }

  // Keyboard shortcuts
  document.addEventListener('keydown', (e) => {
    if ((e.ctrlKey || e.metaKey) && e.key === 'Enter') {
      e.preventDefault();
      generate();
    }
    if (e.key === 'Escape' && addresses.length > 0) {
      addresses = [];
      ports = [];
      if (resultsFilter) resultsFilter.value = '';
      renderResults();
      showToast('Results cleared');
    }
  });

  function renderResults() {
    resultsList.innerHTML = '';
    if (addresses.length === 0) {
      emptyState.hidden = false;
      resultsList.hidden = true;
      globalControls.hidden = true;
      totalCount.hidden = true;
      if (resultsFilterWrap) resultsFilterWrap.hidden = true;
      resultsMeta.textContent = 'No addresses generated yet.';
      versionBadge.hidden = true;
      updateGenerateButton();
      return;
    }

    emptyState.hidden = true;
    resultsList.hidden = false;
    globalControls.hidden = false;
    totalCount.hidden = false;
    if (resultsFilterWrap) resultsFilterWrap.hidden = false;

    const query = resultsFilter ? resultsFilter.value.trim().toLowerCase() : '';
    let visibleCount = 0;

    addresses.forEach((_addr, i) => {
      const formatted = displayAddress(i);
      if (query && !formatted.toLowerCase().includes(query)) return;
      visibleCount += 1;

      const li = document.createElement('li');
      li.className = 'result-item';

      const left = document.createElement('div');
      left.className = 'result-left';

      const idx = document.createElement('span');
      idx.className = 'result-index';
      idx.textContent = String(i + 1).padStart(2, '0');

      const code = document.createElement('code');
      code.className = 'result-addr';
      code.textContent = formatted;

      left.appendChild(idx);
      left.appendChild(code);

      const btn = document.createElement('button');
      btn.className = 'copy-btn';
      btn.type = 'button';
      btn.textContent = 'Copy';
      btn.addEventListener('click', async () => {
        try {
          await copyToClipboard(formatted);
          flashButtonCopied(btn);
          showToast('Copied to clipboard', 'success');
        } catch (e) {
          showToast('Copy failed', 'error');
        }
      });

      li.appendChild(left);
      li.appendChild(btn);
      resultsList.appendChild(li);
    });

    if (query && visibleCount === 0) {
      const emptyFilter = document.createElement('li');
      emptyFilter.className = 'result-item';
      emptyFilter.innerHTML = '<span class="muted">No addresses match the filter.</span>';
      resultsList.appendChild(emptyFilter);
    }

    if (filterCount) {
      if (query) {
        filterCount.hidden = false;
        filterCount.textContent = `${visibleCount} of ${addresses.length}`;
      } else {
        filterCount.hidden = true;
      }
    }

    resultsMeta.textContent = `${addresses.length} address${addresses.length === 1 ? '' : 'es'} generated.`;
    versionBadge.hidden = false;
    versionBadge.textContent = `${selectedVersion === 'ipv4' ? 'IPv4' : 'IPv6'} · ${currentRange || rangeSelect.value}`;
    totalCount.textContent = `Total generated: ${addresses.length}`;
    updateGenerateButton();
  }

  async function generate() {
    if (generating) return;
    const count = validateCount();
    if (count === null) {
      showToast('Enter a quantity between 1 and 100.', 'error');
      countInput.focus();
      return;
    }

    setLoading(true);
    if (resultsFilterWrap) resultsFilterWrap.hidden = true;
    if (resultsList) {
      resultsList.innerHTML = '';
      const skeletonCount = Math.min(count, 8);
      for (let i = 0; i < skeletonCount; i++) {
        const li = document.createElement('li');
        li.className = 'result-item skeleton';
        li.innerHTML = '<span class="result-addr skeleton-bar"></span>';
        resultsList.appendChild(li);
      }
      resultsList.hidden = false;
      emptyState.hidden = true;
    }

    try {
      const requestedRange = rangeSelect.value;
      const res = await fetch('/api/generate', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ version: selectedVersion, count, range: requestedRange }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok || !data.success) {
        throw new Error(data.error || 'Request failed.');
      }
      addresses = Array.isArray(data.addresses) ? data.addresses : [];
      ports = addresses.map(() => randomPort());
      selectedVersion = data.version || selectedVersion;
      currentRange = data.range || requestedRange;
      if (resultsFilter) resultsFilter.value = '';
      renderResults();
      saveHistory(selectedVersion, currentRange, addresses, ports);
      renderHistory();
      showToast(`Generated ${addresses.length} address${addresses.length === 1 ? '' : 'es'}`, 'success');
    } catch (err) {
      renderResults();
      showToast(err.message || 'Failed to generate addresses.', 'error');
    } finally {
      setLoading(false);
    }
  }

  generateBtn.addEventListener('click', generate);
  regenerateBtn.addEventListener('click', generate);

  function displayList() {
    return addresses.map((_, i) => displayAddress(i));
  }

  copyAllBtn.addEventListener('click', async () => {
    if (addresses.length === 0) return;
    try {
      await copyToClipboard(displayList().join('\n'));
      flashButtonCopied(copyAllBtn);
      showToast('All addresses copied', 'success');
    } catch (e) {
      showToast('Copy failed', 'error');
    }
  });

  downloadBtn.addEventListener('click', () => {
    if (addresses.length === 0) return;
    const blob = new Blob([displayList().join('\n') + '\n'], { type: 'text/plain;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `${selectedVersion}-addresses.txt`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    URL.revokeObjectURL(url);
    showToast('Downloaded TXT file', 'success');
  });

  exportJsonBtn.addEventListener('click', () => {
    if (addresses.length === 0) return;
    const blob = new Blob([JSON.stringify(displayList(), null, 2)], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `${selectedVersion}-addresses.json`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    URL.revokeObjectURL(url);
    showToast('Exported JSON file', 'success');
  });

  // Keyboard: Enter on count triggers generate
  countInput.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') {
      e.preventDefault();
      generate();
    }
  });

  updateGenerateButton();
  renderHistory();
  renderResults();
})();
