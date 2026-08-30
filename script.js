// ==========================================================================
// KK Goal — reads Goal / Item / SetGoal / Inventory sheets straight from the
// Google Sheet below and renders progress toward each goal.
// ==========================================================================

const SHEET_ID = '1l8Udqn3IO9OaDeVvFmnyIy_iSXFL4KhxGKkIIEN-1TY';
const AUTO_REFRESH_MS = 60 * 1000;

const els = {
  content: document.getElementById('content'),
  loadingState: document.getElementById('loadingState'),
  syncStatus: document.getElementById('syncStatus'),
  syncText: document.getElementById('syncText'),
  refreshBtn: document.getElementById('refreshBtn'),
  errorBanner: document.getElementById('errorBanner'),
  errorText: document.getElementById('errorText'),
  retryBtn: document.getElementById('retryBtn'),
  goalCardTemplate: document.getElementById('goalCardTemplate'),
  itemCardTemplate: document.getElementById('itemCardTemplate'),
};

let jsonpCounter = 0;

/**
 * Loads one sheet tab via Google's gviz JSONP endpoint. A <script> tag is
 * used instead of fetch() because the sheet is cross-origin and Google does
 * not send CORS headers on the CSV/JSON export endpoints — script tags are
 * exempt from that restriction.
 */
function loadSheet(sheetName) {
  return new Promise((resolve, reject) => {
    const callbackName = `__kkGoalCB_${jsonpCounter++}`;
    // headers=1 forces row 1 to be treated as the header row — without it,
    // Google's auto-detection can misfire on sheets where every column is
    // text (e.g. Item: ItemID/ItemName/Icon are all strings), silently
    // turning the header row into a data row instead.
    const url = `https://docs.google.com/spreadsheets/d/${SHEET_ID}/gviz/tq?tqx=out:json;responseHandler:${callbackName}&sheet=${encodeURIComponent(sheetName)}&headers=1`;

    const script = document.createElement('script');
    const cleanup = () => {
      delete window[callbackName];
      script.remove();
    };

    const timeout = setTimeout(() => {
      cleanup();
      reject(new Error(`หมดเวลาโหลดชีต "${sheetName}"`));
    }, 15000);

    window[callbackName] = (data) => {
      clearTimeout(timeout);
      cleanup();
      if (!data || data.status === 'error') {
        reject(new Error(`โหลดชีต "${sheetName}" ไม่สำเร็จ`));
        return;
      }
      resolve(gvizToObjects(data.table));
    };

    script.src = url;
    script.onerror = () => {
      clearTimeout(timeout);
      cleanup();
      reject(new Error(`โหลดชีต "${sheetName}" ไม่สำเร็จ`));
    };
    document.head.appendChild(script);
  });
}

function gvizToObjects(table) {
  const headers = table.cols.map((c) => (c.label || c.id || '').trim());
  return table.rows.map((row) => {
    const obj = {};
    headers.forEach((header, i) => {
      const cell = row.c[i];
      obj[header] = cell ? (cell.v ?? '') : '';
    });
    return obj;
  });
}

function toNumber(v) {
  const n = Number(v);
  return Number.isFinite(n) ? n : 0;
}

async function loadModel() {
  const [goalRows, itemRows, setGoalRows, inventoryRows] = await Promise.all([
    loadSheet('Goal'),
    loadSheet('Item'),
    loadSheet('SetGoal'),
    loadSheet('Inventory'),
  ]);

  const itemsById = new Map();
  itemRows.forEach((r) => {
    const id = String(r.ItemID || '').trim();
    if (!id) return;
    itemsById.set(id, { itemId: id, name: r.ItemName || id, icon: r.Icon || '' });
  });

  // Sum inventory per GoalID+ItemID (multiple rows can contribute to the same goal/item).
  const haveMap = new Map(); // key: `${goalId}::${itemId}` -> count
  inventoryRows.forEach((r) => {
    const goalId = String(r.GoalID || '').trim();
    const itemId = String(r.ItemID || '').trim();
    if (!goalId || !itemId) return;
    const key = `${goalId}::${itemId}`;
    haveMap.set(key, (haveMap.get(key) || 0) + toNumber(r.InventoryCount));
  });

  // Group requirements per goal.
  const requirementsByGoal = new Map(); // goalId -> [{itemId, require, order}]
  setGoalRows.forEach((r, rowIndex) => {
    const goalId = String(r.GoalID || '').trim();
    const itemId = String(r.ItemID || '').trim();
    if (!goalId || !itemId) return;
    const require = toNumber(r.Require);
    // Fall back to sheet row order when the Order column is blank, so items
    // without an explicit order still keep a stable, predictable position.
    const order = r.Order !== undefined && r.Order !== '' ? toNumber(r.Order) : rowIndex;
    if (!requirementsByGoal.has(goalId)) requirementsByGoal.set(goalId, []);
    requirementsByGoal.get(goalId).push({ itemId, require, order });
  });

  const goals = goalRows
    .filter((r) => String(r.GoalID || '').trim())
    .map((r) => {
      const goalId = String(r.GoalID).trim();
      const requirements = requirementsByGoal.get(goalId) || [];

      let totalHave = 0;
      let totalRequire = 0;

      const items = requirements.map(({ itemId, require, order }) => {
        const have = haveMap.get(`${goalId}::${itemId}`) || 0;
        const cappedHave = Math.min(have, require);
        totalHave += cappedHave;
        totalRequire += require;
        const info = itemsById.get(itemId) || { name: itemId, icon: '' };
        const percent = require > 0 ? Math.min(100, (have / require) * 100) : 0;
        return {
          itemId,
          name: info.name,
          icon: info.icon,
          have,
          require,
          percent,
          order,
        };
      });

      items.sort((a, b) => a.order - b.order);

      const overallPercent = totalRequire > 0 ? Math.min(100, (totalHave / totalRequire) * 100) : 0;

      return {
        goalId,
        name: r.GoalName || goalId,
        order: toNumber(r.Order),
        items,
        totalHave,
        totalRequire,
        overallPercent,
      };
    })
    .sort((a, b) => a.order - b.order);

  return goals;
}

function fmt(n) {
  return Math.round(n).toLocaleString('th-TH');
}

function renderIcon(container, icon, fallback) {
  const trimmed = String(icon || '').trim();
  if (/^https?:\/\//i.test(trimmed)) {
    const img = document.createElement('img');
    img.src = trimmed;
    img.alt = '';
    img.loading = 'lazy';
    container.appendChild(img);
  } else {
    container.textContent = trimmed || fallback;
  }
}

function renderGoals(goals) {
  els.content.innerHTML = '';

  if (goals.length === 0) {
    const empty = document.createElement('div');
    empty.className = 'empty-state';
    empty.textContent = 'ยังไม่มีข้อมูลเป้าหมาย (ชีต Goal) กรุณาเพิ่มข้อมูลใน Google Sheet';
    els.content.appendChild(empty);
    return;
  }

  goals.forEach((goal) => {
    const card = els.goalCardTemplate.content.cloneNode(true);
    const section = card.querySelector('.goal-card');

    card.querySelector('.goal-name').textContent = goal.name;
    card.querySelector('.goal-percent').textContent = `${goal.overallPercent.toFixed(1)}%`;

    const fill = card.querySelector('.goal-progress-fill');
    fill.style.width = `${goal.overallPercent}%`;
    if (goal.overallPercent >= 100) fill.classList.add('complete');

    card.querySelector('.goal-progress-label').textContent =
      goal.totalRequire > 0
        ? `${fmt(goal.totalHave)} / ${fmt(goal.totalRequire)}`
        : 'ยังไม่ได้กำหนดจำนวนที่ต้องการ';

    const itemGrid = card.querySelector('.item-grid');
    const emptyNote = card.querySelector('.goal-empty');

    if (goal.items.length === 0) {
      emptyNote.classList.remove('hidden');
      itemGrid.remove();
    } else {
      emptyNote.remove();
      goal.items.forEach((item) => {
        const itemNode = els.itemCardTemplate.content.cloneNode(true);
        const itemCard = itemNode.querySelector('.item-card');
        const isComplete = item.percent >= 100;
        if (isComplete) itemCard.classList.add('complete');

        renderIcon(itemNode.querySelector('.item-icon'), item.icon, '📦');
        itemNode.querySelector('.item-name').textContent = item.name;

        const itemFill = itemNode.querySelector('.item-progress-fill');
        itemFill.style.width = `${item.percent}%`;
        if (isComplete) itemFill.classList.add('complete');

        itemNode.querySelector('.item-counts').textContent = `${fmt(item.have)} / ${fmt(item.require)}`;

        const percentEl = itemNode.querySelector('.item-percent');
        percentEl.textContent = `${item.percent.toFixed(0)}%`;
        if (isComplete) percentEl.classList.add('complete');

        itemGrid.appendChild(itemNode);
      });
    }

    els.content.appendChild(section);
  });
}

function setSyncStatus(state, text) {
  els.syncStatus.classList.remove('ok', 'error');
  if (state) els.syncStatus.classList.add(state);
  els.syncText.textContent = text;
}

function showError(message) {
  els.errorText.textContent = message;
  els.errorBanner.classList.remove('hidden');
}

function hideError() {
  els.errorBanner.classList.add('hidden');
}

let refreshTimer = null;

async function refresh({ manual = false } = {}) {
  if (manual) els.refreshBtn.classList.add('spinning');
  setSyncStatus(null, 'กำลังซิงค์ข้อมูล...');

  try {
    const goals = await loadModel();
    els.loadingState.classList.add('hidden');
    renderGoals(goals);
    hideError();
    const now = new Date();
    setSyncStatus('ok', `อัปเดตล่าสุด ${now.toLocaleTimeString('th-TH', { hour: '2-digit', minute: '2-digit' })}`);
  } catch (err) {
    console.error(err);
    setSyncStatus('error', 'ซิงค์ข้อมูลล้มเหลว');
    showError(err.message || 'เกิดข้อผิดพลาดในการโหลดข้อมูล');
  } finally {
    if (manual) els.refreshBtn.classList.remove('spinning');
  }
}

function scheduleAutoRefresh() {
  if (refreshTimer) clearInterval(refreshTimer);
  refreshTimer = setInterval(() => refresh(), AUTO_REFRESH_MS);
}

els.refreshBtn.addEventListener('click', () => refresh({ manual: true }));
els.retryBtn.addEventListener('click', () => refresh({ manual: true }));

refresh();
scheduleAutoRefresh();
