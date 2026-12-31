/* 轻账本 · 界面与交互 (app.js) v24.1 */
(function () {
  'use strict';
  // v18.5：暴露版本与四板块能力标记，供 index.html 部署自检识别「app.js 是否为旧版」。
  // 苹果端若只传了新 index.html 而漏传 app.js，会停在旧交互（tab 显示但点击无反应），此处让自检能报出来。
  window.__QZB_APP_VER = '24.1';
  window.__QZB_APP_PMVIEWS = true;
  window.__QZB_CASH_VIEW = true;

  const $ = id => document.getElementById(id);
  // v21.3 简洁模式：隐藏全局非必要说明提示词，把空间还给功能（仅本机界面偏好，不动账本数据）
  const SIMPLE_KEY = 'qzb_simple_mode';
  function isSimpleMode() {
    try { return localStorage.getItem(SIMPLE_KEY) === '1'; } catch (e) { return false; }
  }
  function applySimpleMode() {
    const on = isSimpleMode();
    document.body.classList.toggle('qzb-simple', on);
    const b = $('btnSimpleMode');
    if (b) {
      b.classList.toggle('active', on);
      b.setAttribute('aria-pressed', on ? 'true' : 'false');
      b.title = on ? '简洁模式已开启 · 点此恢复说明提示' : '简洁模式 · 隐藏说明提示词，界面更紧凑';
    }
  }
  function toggleSimpleMode() {
    const on = !isSimpleMode();
    try { localStorage.setItem(SIMPLE_KEY, on ? '1' : '0'); } catch (e) { /* 忽略隐私模式写入失败 */ }
    applySimpleMode();
    toast(on ? '已开启简洁模式（隐藏说明提示）' : '已恢复说明提示');
  }
  const yuan = fen => '¥' + (Number(fen || 0) / 100).toLocaleString('zh-CN', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  const today = () => new Date().toISOString().slice(0, 10);
  const curMonth = () => today().slice(0, 7);
  const icons = {
    '餐饮': '🍜', '交通': '🚗', '购物': '🛍️', '居住': '🏠', '娱乐': '🎮', '医疗': '💊', '教育': '📚',
    '人情': '🎁', '旅行': '✈️', '其他': '📦', '麻将': '🀄', '台球': '🎱', '云服务器': '☁️', 'credit': '💳',
    '工资': '💰', '奖金': '🏆', '兼职': '💼', '投资': '📈', '理财': '🏦', '红包': '🧧', '报销': '🧾'
  };
  const assetIcons = { cash: '💵', bank: '🏦', alipay: '🅰️', wechat: '💚', invest: '📈', card: '💳', realestate: '🏠', other: '📌' };
  const liabIcons = { creditcard: '💳', mortgage: '🏠', carloan: '🚗', student: '🎓', other: '📌' };
  const bookIcons = { personal: '👤', family: '👨‍👩‍👧', shared: '🤝', custom: '📁' };
  const bookTypeNames = { personal: '个人', family: '家庭', shared: '共享', custom: '自定义' };

  let cfg = null, ledger = null, activeBook = null;
  // 让 store 生成 README 时能读到当前账本名（避免循环依赖）
  if (window.Store && Store.setActiveBookNameGetter) Store.setActiveBookNameGetter(() => activeBook && activeBook.name);
  let currentType = 'expense';
  let selectedCategory = null;
  let atab = 'overview', asub = 'asset', loanFilter = 'lend';  // v20.0：资产模块默认进总览
  let mineFilter = 'mine'; // 明细页：mine=只看我的（本机创建），all=查看全部
  // v17.5 项目流水显示偏好：默认不显示项目管理产生的流水，可勾选一起查看筛选。本机偏好，非业务数据。
  let showProjectFlows = (() => { try { return localStorage.getItem('qing_show_project_flows') === '1'; } catch (e) { return false; } })();
  // v22.0 资产流水显示偏好：默认不显示资产模块产生的流水（分期还款/黄金/借欠款等），可勾选查看。本机偏好。
  let showAssetFlows = (() => { try { return localStorage.getItem('qing_show_asset_flows') === '1'; } catch (e) { return false; } })();
  let astFlowOpen = (() => { try { return localStorage.getItem('qing_ast_flow_open') === '1'; } catch (e) { return false; } })();
  // 资产模块产生的账本流水判定（分期还款 / 黄金 / 借欠款 / 资产科目变动）
  function isAssetFlow(r) {
    if (!r) return false;
    if (r.sourceModule === 'asset' || r.flowKind === 'installment' || r.sourceType === 'installment') return true;
    return /^(asset|gold|loan|liability)/.test(String(r.flowKind || r.sourceType || ''));
  }
  // 金额区间解析（元 → 分）；返回 null 表示未填，NaN 表示输入无效
  function amountBoundFen(val) {
    const s = String(val == null ? '' : val).trim();
    if (!s) return null;
    const n = parseFloat(s);
    return isFinite(n) && n >= 0 ? Math.round(n * 100) : NaN;
  }
  function inAmountRange(fen, minFen, maxFen) {
    if (Number.isFinite(minFen) && fen < minFen) return false; // NaN 视为未填，忽略
    if (Number.isFinite(maxFen) && fen > maxFen) return false;
    return true;
  }
  // v23.0 顶栏 fixed 常驻：动态同步实际高度到 body padding-top，避免任何机型遮挡内容
  function syncTopbarHeight() {
    const tb = document.querySelector('.topbar');
    if (tb) document.documentElement.style.setProperty('--topbar-h', Math.ceil(tb.getBoundingClientRect().height) + 'px');
  }
  window.addEventListener('resize', syncTopbarHeight);
  window.addEventListener('orientationchange', () => setTimeout(syncTopbarHeight, 200));
  // v23.0 多选 chips：空集合 = 全部；点选可多选，再点取消
  function paintMultiChips(box, sel) {
    if (!box) return;
    box.querySelectorAll('button[data-val]').forEach(b => b.classList.toggle('on', sel.has(b.dataset.val)));
  }
  function makeMultiChips(id, onChange) {
    const box = $(id), sel = new Set();
    if (box) box.addEventListener('click', e => {
      const btn = e.target.closest('button[data-val]');
      if (!btn || !box.contains(btn)) return;
      const v = btn.dataset.val;
      if (sel.has(v)) sel.delete(v); else sel.add(v);
      paintMultiChips(box, sel);
      if (onChange) onChange(sel);
    });
    return { box, set: sel, paint: () => paintMultiChips(box, sel) };
  }
  const listTypes = makeMultiChips('filterTypeChips', () => renderList());
  const listCats = makeMultiChips('filterCategoryChips', () => renderList());
  const pmSearchProjs = makeMultiChips('pmSearchProjectChips', () => renderPmSearch());
  const pmSearchTypes = makeMultiChips('pmSearchTypeChips', () => renderPmSearch());
  const pmFlowTypes = makeMultiChips('pmFlowChips', () => renderPmFlows());
  const pmOpsTypes = makeMultiChips('pmOpsChips', () => renderPmOps());
  const fcExpandBox = $('filterCategoryChips');
  if (fcExpandBox) fcExpandBox.addEventListener('click', e => {
    const btn = e.target.closest('[data-fc-expand]');
    if (!btn) return;
    fcExpandBox.dataset.expanded = btn.dataset.fcExpand;
    fcExpandBox.dataset.sig = '';
    renderList();
  });
  let aiMultiItems = [];   // 智能录入弹窗：解析出的多笔记录（可编辑）
  let syncTimer = null, toastTimer = null;
  // 分摊金额口径：personal=按个人份额，total=按全额（含他人分摊）。本机偏好。
  let amountBasis = (() => { try { return localStorage.getItem('qing_amount_basis') || 'personal'; } catch (e) { return 'personal'; } })();
  function setAmountBasis(v) {
    amountBasis = v === 'total' ? 'total' : 'personal';
    try { localStorage.setItem('qing_amount_basis', amountBasis); } catch (e) {}
    ['basisList', 'basisStats'].forEach(id => { if ($(id)) $(id).value = amountBasis; });
  }
  // 取记录在某口径下的入账金额（分）
  // 分摊记录：个人口径=个人应承担份额(personalAmount/splitEach)，全额口径=整笔(splitTotal/amount)
  function effAmount(r) {
    // v24.0 无余额流水账：现金流父账单不计入报表，每月成本子账单计入报表（即使 noCharge 只表示不扣账户）
    if (r.isAmortCost) {
      if (amountBasis === 'total') return r.amount;
      return r.personalAmount != null ? r.personalAmount : r.amount;
    }
    if (r.isAmortized) return 0;
    // v20.6 自用等留痕流水不重复计费（成本已在采购时计入）
    if (r.noCharge) return 0;
    if (r.mode === 'split') {
      if (amountBasis === 'total') return r.splitTotal != null ? r.splitTotal : r.amount;
      if (r.personalAmount != null) return r.personalAmount;
      if (r.splitEach != null) return r.splitEach;
      return r.amount;
    }
    return r.amount;
  }
  // v24.0 明细现金流口径：摊销父账单按支付日实际总金额展示（含他人，便于对账），其余沿用当前口径
  function cashAmount(r) {
    if (r.isAmortCost || r.noCharge) return 0;
    if (r.isAmortized) return r.amount;
    return effAmount(r);
  }
  // v24.1 现金流 / 真实成本查询口径（本机界面偏好，不动账本数据，手填数据始终优先）
  // cash：支付日实际资金进出，父账单按总金额（含他人代付）计，用于资金对账
  // cost：归属月个人真实成本，按每月 1 号子账单（我的应付÷期数）计，剔除他人与跨期错配
  let listCashMode = (() => { try { return localStorage.getItem('qing_list_cash_mode') === 'cost' ? 'cost' : 'cash'; } catch (e) { return 'cash'; } })();
  let statsCashMode = (() => { try { return localStorage.getItem('qing_stats_cash_mode') === 'cash' ? 'cash' : 'cost'; } catch (e) { return 'cost'; } })();
  function viewAmount(r, mode) { return mode === 'cash' ? cashAmount(r) : effAmount(r); }
  function setListCashMode(v) {
    listCashMode = v === 'cost' ? 'cost' : 'cash';
    try { localStorage.setItem('qing_list_cash_mode', listCashMode); } catch (e) {}
    document.querySelectorAll('#cashModeSeg button').forEach(x => x.classList.toggle('active', x.dataset.cmode === listCashMode));
  }
  function setStatsCashMode(v) {
    statsCashMode = v === 'cash' ? 'cash' : 'cost';
    try { localStorage.setItem('qing_stats_cash_mode', statsCashMode); } catch (e) {}
    document.querySelectorAll('#statsCashModeSeg button').forEach(x => x.classList.toggle('active', x.dataset.scmode === statsCashMode));
  }

  function esc(s) { return String(s == null ? '' : s).replace(/[&<>"']/g, m => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[m])); }
  function toast(msg) { const el = $('toast'); el.textContent = msg; el.classList.add('show'); clearTimeout(toastTimer); toastTimer = setTimeout(() => el.classList.remove('show'), 2800); }
  // v17.4：无账本守卫——新设备/删光账本后不再有"幽灵账本"，写操作前先拦截并引导
  async function requireBook() {
    if (await Store.hasAnyBook()) return true;
    toast('还没有账本：请到「设置 → 📚 我的账本」新建，或点「从 GitHub 恢复账本列表」');
    go('settings');
    setTimeout(() => { const b = $('bookEntryCard'); if (b) b.scrollIntoView({ behavior: 'smooth', block: 'center' }); }, 120);
    return false;
  }
  // 空态引导条：无任何账本时显示，指向「新建账本」与「从 GitHub 恢复」
  function renderEmptyBookGuide() {
    const el = $('emptyBookGuide');
    if (!el) return;
    Store.hasAnyBook().then(has => { el.classList.toggle('hidden', has); });
  }
  // v16.5：账本同名区分——同名账本在标题后追加"目录短标识"，避免多个"我的账本"无法分辨
  function bookTitle(b, books) {
    const nm = b.name || '未命名账本';
    const dup = (books || []).filter(x => (x.name || '未命名账本') === nm);
    const base = esc(nm);
    if (dup.length <= 1) return base;
    const seg = (b.basePath || '').split('/').filter(Boolean).pop() || String(b.id || '').slice(0, 6);
    return base + ' <span class="tag tag-dup" title="与另一账本同名，用目录区分">' + esc(String(seg).slice(0, 14)) + '</span>';
  }
  function setStatus(kind, text) { const chip = $('syncChip'); chip.className = 'sync-chip ' + (kind || ''); $('syncText').textContent = text; }
  // v17.9 弹窗返回动作：侧滑/返回键与「取消」走同一条路径，逐级回到上一级页面
  let pmModalBack = null;
  function openModal(html, backFn) {
    $('modal').innerHTML = html;
    $('modalMask').classList.add('show');
    pmModalBack = typeof backFn === 'function' ? backFn : null;
  }
  // 子表单弹窗：返回时回到它的上一级（平台详情 / 项目详情），而不是直接退出
  function openSubModal(html) { openModal(html, () => pmFormDone()); }
  function closeModal() { $('modalMask').classList.remove('show'); $('modal').classList.remove('sp-workbench'); pmModalBack = null; }
  // v17.9 遮罩点击与侧滑/返回键一致：优先执行弹窗返回动作（回到上一级页面）
  function pmBackModal() {
    if (pmModalBack) { const fn = pmModalBack; pmModalBack = null; fn(); }
    else { pmReturnPlatform = ''; closeModal(); }
  }
  $('modalMask').addEventListener('click', e => { if (e.target === $('modalMask')) pmBackModal(); });

  // v8.0 只读角色写操作拦截（捕获阶段，一处覆盖所有增删改入口；服务端 403 为最终兜底）
  const WRITE_IDS = new Set([
    'btnSave', 'btnAddPerson', 'edSave', 'gtSave', 'gtDelete', 'fSave', 'fDelete',
    'lfSave', 'lfDelete', 'btnAddGoldTrade', 'btnGoldPriceSave', 'btnAddAccount',
    'btnAddLiability', 'btnAddLoan', 'btnReset', 'btnResetLocal', 'bkDelete', 'bkSave',
    'btnImport', 'btnImportCsv', 'btnImportCfg', 'btnNewBook', 'btnAddExpenseCat', 'btnAddIncomeCat',
    // v21.8 修复：补齐存钱计划工作台 / 薪资模板 / 分期删除等新增写入口，只读角色不得改动
    'btnSpSave', 'btnFxAdd', 'btnSalSave', 'btnSalTplSaveCurrent', 'btnInstDelConfirm', 'btnInsDeleteLoan'
  ]);
  document.addEventListener('click', e => {
    const t = e.target.closest('button, [data-del], [data-act]');
    if (!t) return;
    const id = t.id || '';
    const isWrite = WRITE_IDS.has(id) || t.hasAttribute('data-write') ||
      Array.from(t.attributes).some(a => a.name === 'data-del' || a.name.endsWith('-del')) ||
      (t.getAttribute('data-act') === 'edit');
    if (!isWrite) return;
    // v16.14：加密账本未解锁 → 拦截一切增删改，并重新弹出解锁框。
    // 这是覆盖所有录入入口的兜底：未解锁的账本绝不写入任何数据（那些数据也不会被同步）。
    if (activeBook && activeBook.encrypted && !Store.hasBookPassword(activeBook.id)) {
      e.stopPropagation(); e.preventDefault();
      toast('🔒 该账本已加密且未解锁，请先输入正确密码');
      if (!$('modalMask').classList.contains('show')) promptBookPassword(activeBook);
      return;
    }
    if (!isReadOnly()) return;
    e.stopPropagation(); e.preventDefault();
    toast('你的角色是「只读」，无写入权限（由 GitHub 仓库权限决定）。如需修改请联系账本所有者。');
  }, true);

  function refreshHeader() {
    const lock = activeBook && activeBook.encrypted ? ' 🔒' : '';
    const share = activeBook && activeBook.shared ? '' : ' · 私密';
    $('ledgerName').textContent = (activeBook ? activeBook.name : '本地账本') + lock + share + ' · 数据仅存本机 ▾';
  }

  // ---------- 导航 ----------
  // v8.0：当前账本角色（仅同步探测后才有 myRole；只读角色限制写操作）
  function currentRole() { return (activeBook && activeBook.myRole) || ''; }
  function isReadOnly() { return currentRole() === 'viewer'; }
  function go(page) {
    document.body.classList.toggle('readonly-mode', isReadOnly());
    document.querySelectorAll('.page').forEach(p => p.classList.toggle('active', p.id === 'page-' + page));
    // 记账页/账本页不在底部标签，用 lastTab 记录高亮，避免所有标签都不亮
    const tabPage = (page === 'add' || page === 'books') ? (go.lastTab || 'list') : page;
    if (page !== 'add' && page !== 'books') go.lastTab = page;
    document.querySelectorAll('.tabbar button').forEach(b => b.classList.toggle('active', b.dataset.page === tabPage));
    window.scrollTo(0, 0);
    if (page === 'add') {
      renderAccountOptions();
      renderPaymentMethods();
      if (!selectedPeople.size) selectedPeople = new Set(['我']);
      renderPeoplePicker();
      renderCategories();
      setMode(inputMode);
    }
    if (page === 'list') renderList();
    if (page === 'assets') renderAssets();
    if (page === 'stats') renderStats();
    if (page === 'books') renderBooks();
    if (page === 'settings') renderSettings();
    if (page === 'project') renderProject();
  }
  document.querySelectorAll('.tabbar button').forEach(b => b.addEventListener('click', () => go(b.dataset.page)));

  // v23.1 左右滑动切换底部五个主标签（明细 / 项目 / 资产 / 分析 / 设置）
  window.__QZB_SWIPE_NAV = true;
  window.__QZB_MULTIMODE = true;
  (function enableTabSwipe() {
    const order = ['list', 'project', 'assets', 'stats', 'settings'];
    let sx = 0, sy = 0, st = 0, active = false;
    const ignore = t => {
      if (!t || !t.closest) return false;
      if (t.closest('#modalMask.show, #modeSheetMask.show, #aiSheetMask.show, .topbar, .tabbar, input, textarea, select, .ins-table-wrap, .ins-pv-scroll, .ins-year-filter, .chip-group, .pm-date-quick, [data-no-swipe]')) return true;
      let el = t;
      while (el && el !== document.body) {
        if (el.scrollWidth > el.clientWidth + 4 && /auto|scroll/.test(getComputedStyle(el).overflowX)) return true;
        el = el.parentElement;
      }
      return false;
    };
    document.addEventListener('touchstart', e => {
      const mask = $('modalMask');
      const page = document.querySelector('.page.active')?.id.replace('page-', '');
      if (e.touches.length !== 1 || (mask && mask.classList.contains('show')) || !order.includes(page) || ignore(e.target)) {
        active = false; return;
      }
      sx = e.touches[0].clientX; sy = e.touches[0].clientY; st = Date.now(); active = true;
    }, { passive: true });
    document.addEventListener('touchend', e => {
      if (!active) return;
      active = false;
      const ch = e.changedTouches[0]; if (!ch) return;
      const dx = ch.clientX - sx, dy = ch.clientY - sy;
      if (Date.now() - st > 1200 || Math.abs(dx) < 64 || Math.abs(dx) < Math.abs(dy) * 1.4) return;
      const page = document.querySelector('.page.active')?.id.replace('page-', '');
      const i = order.indexOf(page), next = i + (dx < 0 ? 1 : -1);
      if (next < 0 || next >= order.length) return;
      go(order[next]);
      const el = document.querySelector('.page.active');
      if (el) {
        el.classList.remove('swipe-in-l', 'swipe-in-r');
        void el.offsetWidth;
        el.classList.add(dx < 0 ? 'swipe-in-l' : 'swipe-in-r');
        setTimeout(() => el.classList.remove('swipe-in-l', 'swipe-in-r'), 260);
      }
    }, { passive: true });
    document.addEventListener('touchcancel', () => { active = false; }, { passive: true });
  })();

  // v17.8 安卓返回键 / 侧滑手势：逐级回退而不是直接退出 APP。
  // 顺序：弹窗 → 项目详情 → 项目管理子板块 → 回到明细首页；最后才交给系统退出。
  window.__qzbBack = function () {
    const ms = $('modeSheetMask');
    if (ms && ms.classList.contains('show')) { closeModeSheet(); return true; }
    const mask = $('modalMask');
    if (mask && mask.classList.contains('show')) {
      // v17.9：优先执行当前弹窗的返回动作（与「取消」一致），没有动作才直接关闭
      pmBackModal();
      return true;
    }
    const projActive = document.querySelector('#page-project')?.classList.contains('active');
    if (projActive && pmView === 'detail') { pmView = 'list'; pmActiveProjectId = ''; renderProject(); return true; }
    if (projActive && pmView !== 'list') { pmView = 'list'; renderProject(); return true; }
    const active = document.querySelector('.page.active');
    if (active && active.id !== 'page-list') { go('list'); return true; }
    return false;
  };
  // v24.0 统一入口：点「记一笔」先弹底部模式选择器（普通记账 / 多人分摊 / 贷款分期）
  let modeSheetPref = (() => { try { return localStorage.getItem('qing_mode_sheet_skip') === '1'; } catch (e) { return false; } })();
  function openModeSheet() {
    if (modeSheetPref) { go('add'); setMode('direct'); return; }
    $('chkModeSheetPref').checked = modeSheetPref;
    $('modeSheetMask').classList.add('show');
  }
  function closeModeSheet() { $('modeSheetMask').classList.remove('show'); }
  $('fabAdd').onclick = openModeSheet;
  $('modeSheetClose').onclick = closeModeSheet;
  $('modeSheetMask').addEventListener('click', e => { if (e.target === $('modeSheetMask')) closeModeSheet(); });
  $('chkModeSheetPref').onchange = function () {
    modeSheetPref = this.checked;
    try { localStorage.setItem('qing_mode_sheet_skip', modeSheetPref ? '1' : '0'); } catch (e) {}
  };
  document.querySelectorAll('.mode-opt').forEach(btn => btn.onclick = () => {
    const k = btn.dataset.ms;
    closeModeSheet();
    if (k === 'loan') {
      go('assets');
      atab = 'installment'; syncAssetTabs();
      openInstallmentForm();
    } else if (k === 'share') {
      go('add'); setMode('split'); setShareEnabled(true);
    } else {
      go('add'); setMode('direct'); setShareEnabled(false);
    }
  });
  // 悬浮 ✨ 智能录入：打开图三风格弹窗
  $('fabAi').onclick = openAiSheet;
  $('btnManageBooks').onclick = () => go('books');
  $('btnSwitchBooks').onclick = openBookSwitcher;
  $('btnTopAi').onclick = openAiSheet; // 顶栏星星：打开智能录入弹窗（对齐图一）
  $('btnTopExport').onclick = () => { go('settings'); setTimeout(() => { const el = $('btnExport'); if (el) el.scrollIntoView({ behavior: 'smooth', block: 'center' }); }, 100); };
  if ($('btnSimpleMode')) $('btnSimpleMode').onclick = toggleSimpleMode;
  applySimpleMode(); // 尽早应用，避免首屏提示词闪现

  // ================= 账本切换 / 管理 =================
  async function openBookSwitcher() {
    const books = await Store.getBooks();
    const cfgNow = await Store.getConfig();
    const items = books.map(b => {
      const lock = b.encrypted ? ' 🔒' : '';
      const tag = `<span class="tag tag-${b.type}">${bookTypeNames[b.type] || b.type}</span>` + (b.shared ? '' : '<span class="tag tag-personal">私密</span>');
      return `<div class="book-item ${b.id === cfgNow.activeBookId ? 'active-book' : ''}" data-book="${b.id}">
        <span class="b-ico">${bookIcons[b.type] || '📁'}</span>
        <div class="b-info"><div class="t">${bookTitle(b, books)}${lock} ${tag}</div>
          <div class="s">${esc(b.repo ? b.owner + '/' + b.repo : '未配置仓库')} · ${esc(b.basePath)}</div></div>
        ${b.id === cfgNow.activeBookId ? '<span class="tag tag-current">当前</span>' : ''}
      </div>`;
    }).join('');
    openModal(`<h3>切换账本</h3>
      <div class="hint">共 ${books.length} 个账本。个人账本仅你可见。</div>
      ${items || '<div class="empty">还没有账本</div>'}
      <div class="btn-row" style="margin-top:12px">
        <button class="btn ghost" id="bsNew">+ 新建账本</button>
        <button class="btn" id="bsClose">关闭</button>
      </div>`);
    $('bsClose').onclick = closeModal;
    $('bsNew').onclick = () => { closeModal(); openBookForm(); };
    $('modal').querySelectorAll('[data-book]').forEach(el => el.onclick = () => {
      if (el.dataset.book === cfgNow.activeBookId) { closeModal(); return; }
      doSwitchBook(el.dataset.book);
    });
  }
  $('btnBookSwitch').onclick = openBookSwitcher;
  $('ledgerName').onclick = openBookSwitcher;
  // v17.4 空态引导按钮
  if ($('ebgNew')) $('ebgNew').onclick = () => { go('settings'); setTimeout(() => { const b = $('bookEntryCard'); if (b) b.scrollIntoView({ behavior: 'smooth', block: 'center' }); }, 120); };
  if ($('ebgRestore')) $('ebgRestore').onclick = async () => {
    go('settings');
    const r = await Sync.restoreBooks();
    toast(r.ok ? (r.found ? ('✅ 已恢复 ' + r.found + ' 个账本') : '主仓库暂无账本，请先新建并同步') : ('恢复失败：' + (r.error || '未知错误')));
    if (r.ok && r.found) { await Store.switchBook((await Store.getBooks())[0].id); location.reload(); }
  };

  async function doSwitchBook(id) {
    const target = await Store.getBook(id);
    if (!target) { toast('账本不存在'); return; }
    // v16.14：加密账本必须先验密通过，才允许进入——取消或密码错误都留在原账本，绝不停在无密码的加密账本里
    if (target.encrypted && !Store.hasBookPassword(target.id)) {
      promptBookPassword(target, () => finishSwitchBook(id));
      return;
    }
    await finishSwitchBook(id);
  }
  async function finishSwitchBook(id) {
    activeBook = await Store.switchBook(id);
    cfg = await Store.getConfig();
    ledger = await Store.getLedger();
    refreshHeader();
    closeModal();
    toast('已切换到「' + activeBook.name + '」');
    refreshCurrentPage();
    refreshLocalClearNotice(); // 暂停标志是账本级，切换后需刷新
    // 进入加密账本后本地如有待同步数据，立即后台补传
    if (activeBook.encrypted && Store.hasBookPassword(activeBook.id)) triggerSync(true);
  }
  function refreshCurrentPage() {
    const active = document.querySelector('.page.active');
    if (!active) { go('add'); return; }
    const p = active.id.replace('page-', '');
    go(p);
  }

  function promptBookPassword(book, onUnlocked) {
    openModal(`<h3>🔒 解锁账本</h3>
      <div class="hint">「${esc(book.name)}」已加密，必须输入正确密码才能进入。密码只在本机内存使用，不会保存或上传。</div>
      <div class="field"><label>账本密码</label><input id="bkPwd" type="password" placeholder="输入密码"></div>
      <div id="bkPwdErr" class="status-line error hidden"><span class="dot"></span><span></span></div>
      <div class="btn-row"><button class="btn ghost" id="bkCancel">取消（不进入）</button><button class="btn" id="bkUnlock">解锁并进入</button></div>`);
    $('bkCancel').onclick = () => { closeModal(); toast('未解锁，未进入加密账本'); };
    const doUnlock = async () => {
      const pwd = $('bkPwd').value;
      if (!pwd) { toast('请输入密码'); return; }
      const btn = $('bkUnlock'); btn.disabled = true; btn.textContent = '校验中…';
      // v16.14：统一走 verifyBookPassword——本地 verifier 优先，密码错一律拒绝，绝不"没有校验器就放行"
      const v = await Sync.verifyBookPassword(book, pwd);
      btn.disabled = false; btn.textContent = '解锁并进入';
      if (!v.ok) {
        $('bkPwdErr').classList.remove('hidden');
        $('bkPwdErr').querySelector('span:last-child').textContent = v.error || '密码错误，请重试';
        return;
      }
      Store.setBookPassword(book.id, pwd);
      closeModal(); toast('✅ 已解锁');
      if (onUnlocked) onUnlocked(); else refreshCurrentPage();
    };
    $('bkUnlock').onclick = doUnlock;
    $('bkPwd').onkeydown = (e) => { if (e.key === 'Enter') doUnlock(); };
  }
  // 从远程 manifest 取 verifier（用于本地校验密码）
  async function getRemoteVerifier(book) {
    try {
      const c = await Store.getConfig();
      const ctx = Sync.ctxForBook(c, book);
      const f = await Sync.fetchFile(Sync.basePath(ctx) + '/manifest.json', ctx);
      return f && f.data && f.data.verifier ? f.data.verifier : null;
    } catch (e) { return null; }
  }

  function renderBooks() {
    return (async () => {
      const books = await Store.getBooks();
      const cfgNow = await Store.getConfig();
      $('bookList').innerHTML = books.length ? books.map(b => {
        const lock = b.encrypted ? '<span class="tag tag-lock">🔒 加密</span>' : '<span class="tag tag-lock">⚠ 未加密</span>';
        const share = b.shared ? '<span class="tag tag-shared">共享</span>' : '<span class="tag tag-personal">不共享</span>';
        const roleTag = b.myRole ? '<span class="role-badge role-' + b.myRole + '">' + esc((Sync.ROLE_LABEL || {})[b.myRole] || b.myRole) + '</span>' : '';
        return `<div class="book-item ${b.id === cfgNow.activeBookId ? 'active-book' : ''}">
          <span class="b-ico">${bookIcons[b.type] || '📁'}</span>
          <div class="b-info">
            <div class="t">${bookTitle(b, books)} <span class="tag tag-${b.type}">${bookTypeNames[b.type] || b.type}</span>${share}${lock}${roleTag}${b.id === cfgNow.activeBookId ? '<span class="tag tag-current">当前</span>' : ''}</div>
            <div class="s">${esc(b.repo ? b.owner + '/' + b.repo : '未配置仓库')} · ${esc(b.basePath)} · ${b.sync && b.sync.lastSyncAt ? '已同步 ' + new Date(b.sync.lastSyncAt).toLocaleDateString('zh-CN') : '未同步'}</div>
          </div>
          <div class="b-actions">
            ${b.id === cfgNow.activeBookId ? '' : `<button class="link-btn" data-act="use" data-id="${b.id}">启用</button>`}
            <button class="link-btn" data-act="edit" data-id="${b.id}">编辑</button>
          </div>
        </div>`;
      }).join('') : '<div class="empty">还没有账本，点右上「新建」创建</div>';

      $('bookList').querySelectorAll('[data-act="use"]').forEach(btn => btn.onclick = () => doSwitchBook(btn.dataset.id));
      $('bookList').querySelectorAll('[data-act="edit"]').forEach(btn => btn.onclick = () => editBook(btn.dataset.id));
    })();
  }
  $('btnNewBook').onclick = () => openBookForm();

  async function editBook(id) {
    const book = await Store.getBook(id);
    if (!book) return;
    openBookForm(book);
  }

  function openBookForm(exist) {
    const cfgNow = cfg || {};
    const g = cfgNow.github || {};
    const b = exist || {};
    // v16.7：新建时预生成真实账本 ID，避免把「新账本ID」占位符当成 basePath 存库
    const draftId = Store.uuid();
    const defOwner = b.owner || g.owner || '';
    const defRepo = b.repo || g.repo || '';
    openModal(`<h3>${exist ? '编辑账本' : '新建账本'}</h3>
      <div class="field"><label>账本名称</label><input id="bkName" value="${esc(b.name || '')}" placeholder="例如：我的个人账本 / 家庭账本"></div>
      <div class="field"><label>账本类型</label><select id="bkType">
        <option value="personal" ${b.type === 'personal' ? 'selected' : ''}>个人（默认不共享）</option>
        <option value="family" ${b.type === 'family' ? 'selected' : ''}>家庭（共享）</option>
        <option value="shared" ${b.type === 'shared' ? 'selected' : ''}>共享</option>
        <option value="custom" ${b.type === 'custom' ? 'selected' : ''}>自定义</option>
      </select></div>
      <div class="field"><label>是否共享给别人</label><select id="bkShared">
        <option value="0" ${!b.shared ? 'selected' : ''}>不共享（个人专属，别人看不到）</option>
        <option value="1" ${b.shared ? 'selected' : ''}>共享（成员可共同记账）</option>
      </select></div>
      <div class="row">
        <div class="field"><label>Owner</label><input id="bkOwner" value="${esc(defOwner)}" placeholder="用户名"></div>
        <div class="field"><label>Repo</label><input id="bkRepo" value="${esc(defRepo)}" placeholder="私有仓库"></div>
      </div>
      <div class="field"><label>仓库内目录 basePath</label><input id="bkPath" value="${esc(b.basePath || ('books/' + draftId))}"><div class="muted" style="margin-top:3px">自动生成唯一目录，不同账本互不干扰。所有账本放同一个私有仓库即可，账本内容强制加密。</div></div>
      <div class="field"><label>该账本专用 Token（可选，留空用全局）</label><input id="bkToken" type="password" placeholder="留空继承设置里的 Token"></div>
      <div class="hint" style="margin:6px 0">🔐 隐私策略要求所有账本必须加密，密码不上传，换设备需重新输入。</div>
      <div class="field"><label>密码加密（强制）</label><select id="bkEnc" disabled>
        <option value="1" selected>已启用加密（不可关闭）</option>
      </select></div>
      <div class="field" id="bkPwdField"><label>${exist && b.encrypted ? '修改密码（留空则保持原密码）' : '设置密码'}</label><input id="bkNewPwd" type="password" placeholder="加密密码（至少 4 位）"></div>
      <div class="btn-row">
        ${exist ? '<button class="btn danger" id="bkDelete">删除账本</button>' : ''}
        <button class="btn ghost" id="bkCancel">取消</button><button class="btn" id="bkSave">保存</button>
      </div>`);
    const typeSel = $('bkType'), sharedSel = $('bkShared');
    // 选个人账本时默认不共享；家庭/共享默认共享（仅新建时联动）
    typeSel.onchange = () => {
      const personal = typeSel.value === 'personal';
      sharedSel.value = personal ? '0' : '1';
    };
    $('bkCancel').onclick = closeModal;
    if (exist) $('bkDelete').onclick = async () => {
      // v16.9：加密账本删除前必须验证密码——密码不对不给删
      if (exist.encrypted && !Store.hasBookPassword(exist.id)) {
        const pwd = prompt('账本「' + exist.name + '」已加密。\n请输入账本密码以确认删除（密码不对将拒绝删除）：');
        if (pwd === null) return;
        const v = await Sync.verifyBookPassword(exist, pwd);
        if (!v.ok) { toast('❌ 无法删除：' + v.error); return; }
      }
      // v16.11：删除语义升级——账本里的所有数据（本机 + 其他设备 + GitHub 云端）全部一起删除
      // v16.12：旧版占位路径（books/新账本ID，v16.7 修复前创建）额外警示，防止误删共用目录
      const bp = exist.basePath || '';
      const legacy = /新账本ID/.test(bp);
      let legacyWarn = '';
      if (legacy) {
        const same = (await Store.getBooks()).filter(x => x.id !== exist.id && (x.basePath || '') === bp);
        legacyWarn = '\n· ⚠ 该账本云目录是旧版占位路径 ' + bp + '（v16.7 修复前创建）' +
          (same.length ? '，另有 ' + same.length + ' 个账本共用同一目录——删除会连带清掉它们的云端数据！' : '，删除将清空该目录下的全部云端文件');
      }
      if (!confirm('⚠ 危险操作，请再次确认！\n\n删除账本「' + exist.name + '」将：\n· 从【本机与所有其他设备】移除该账本及其全部数据（对方同步后生效）\n· 删除 GitHub 仓库上的 ' + (bp || '') + '/ 目录下【全部数据文件】（一次提交完成，可在提交历史回溯找回）' + legacyWarn + '\n\n此操作不可撤销（仅可从 GitHub 提交历史手动找回），确定删除？')) return;
      const delBtn = $('bkDelete');
      delBtn.disabled = true; delBtn.textContent = '删除中…'; toast('正在删除账本与云端数据…');
      // 1) 先删云端：整个目录一次提交删除
      const rr = await Sync.deleteBookRemote(exist);
      let remoteMsg = '';
      if (!rr.ok) {
        const goOn = confirm('云端数据删除失败：' + rr.error + '\n\n仍要从本机删除该账本吗？\n（云端文件将保留，可稍后在账本列表重试，或到仓库手动删除 ' + (exist.basePath || '') + ' 目录）');
        if (!goOn) { delBtn.disabled = false; delBtn.textContent = '删除账本'; toast('已取消删除'); return; }
        remoteMsg = '；⚠ 云端删除失败：' + rr.error;
      }
      // 2) 本地删除（写墓碑，注册表同步后其他设备也会移除）
      await Store.deleteBook(exist.id);
      const books = await Store.getBooks();
      const c = await Store.getConfig();
      if (c.activeBookId === exist.id && books.length) await Store.switchBook(books[0].id);
      cfg = await Store.getConfig(); activeBook = await Store.getActiveBook(); ledger = await Store.getLedger();
      refreshHeader(); closeModal(); renderEmptyBookGuide();
      toast(rr.ok && rr.removed ? '✅ 账本已删除（云端共移除 ' + rr.removed + ' 个文件' + remoteMsg + '）' : '✅ 账本已删除' + remoteMsg);
      renderBooks();
      // 3) 立即推送墓碑，让其他设备尽快移除该账本
      triggerSync(true);
    };
    $('bkSave').onclick = async () => {
      const saveBtn = $('bkSave');
      const name = $('bkName').value.trim();
      if (!name) { toast('请填写账本名称'); return; }
      const encrypted = true; // v8.0 强制加密
      const newPwd = $('bkNewPwd').value; // v21.8 修复：密码不 trim，避免首尾空格被静默改写导致换设备解锁失败
      // 新建、或把未加密账本升级为加密时，必须设置密码；已加密账本留空则保持原密码
      const needPwd = !exist || !b.encrypted || !!newPwd;
      if (needPwd && newPwd.length < 4) { toast('请设置至少 4 位的加密密码'); return; }
      // v16.7：仓库信息为空时明确提示（允许纯本地账本，但用户需知情）
      const repoVal = $('bkRepo').value.trim();
      const ownerVal = $('bkOwner').value.trim();
      if (!ownerVal || !repoVal) toast('⚠ 未填 Owner/Repo，账本仅存本机、不会同步；如需同步请补全仓库信息');

      // v16.5：点完立即反馈，杜绝"创建过程没反应"
      const origText = saveBtn.textContent;
      saveBtn.disabled = true; saveBtn.textContent = '创建中…';
      toast(exist ? '正在保存账本…' : '正在创建账本…');

      try {
        // 1) 本地阶段（快）：PBKDF2 仅 ~34ms，IndexedDB 写入毫秒级
        let verifier = null;
        if (newPwd) verifier = await Crypto2.makeVerifier(newPwd);
        const patch = {
          name, type: typeSel.value, shared: sharedSel.value === '1', encrypted,
          owner: $('bkOwner').value.trim(), repo: $('bkRepo').value.trim(),
          basePath: $('bkPath').value.trim().replace(/^\/+|\/+$/g, '') || ('books/' + (exist ? exist.id : draftId)),
          token: $('bkToken').value.trim() || (exist ? exist.token : '')
        };
        let book;
        if (exist) { book = await Store.updateBook(exist.id, patch); }
        else {
          book = Store.newBook(Object.assign({}, patch, { id: draftId, createdBy: cfg.deviceId }));
          await Store.addBook(book);
        }
        // v17.1：区分"新建账本"与"给已有账本改密码"
        // - 新建：直接把新密码设为内存密码 + 写 verifier（云端本来就是空的，无旧块需重加密）
        // - 改密码：必须先 rekeyBook（用内存里的旧密码拉全量→新密码重加密推云端→写新 verifier），
        //   成功后再切内存密码。若这里提前 setBookPassword(newPwd)，rekey 第一步就解不开云端旧块。
        const isChangePwd = !!(exist && exist.encrypted && newPwd);
        if (encrypted && newPwd && !isChangePwd) {
          Store.setBookPassword(book.id, newPwd);
          // v16.14：verifier 必须持久化进账本元数据，否则刷新/换设备后本地无法验密
          if (verifier) { book.verifier = verifier; await Store.updateBook(book.id, { verifier }); }
        }
        if (!exist) { await Store.switchBook(book.id); cfg = await Store.getConfig(); activeBook = book; ledger = await Store.getLedger(); refreshHeader(); }
        else if (activeBook && activeBook.id === book.id) { activeBook = book; refreshHeader(); }

        // 2) 本地已完成 → 立即给成功反馈并关闭弹窗（不等网络）
        closeModal(); toast(exist ? '✅ 账本已更新' : '✅ 账本已创建'); renderBooks();

        // 3) 远程阶段（慢，网络）放后台
        (async () => {
          if (isChangePwd) {
            // 改密码：先整本重新加密（此时内存还是旧密码），成功后才切新密码
            toast('🔐 正在用新密码重新加密全部账目并上传…');
            const rr = await Sync.rekeyBook(book.id, newPwd);
            if (rr.ok) {
              Store.setBookPassword(book.id, newPwd); // 成功后切内存密码
              const nb = await Store.getBook(book.id);
              if (nb) nb.verifier = rr.verifier;
              if (activeBook && activeBook.id === book.id) activeBook = nb || activeBook;
              toast('✅ 密码已修改，全部账目已用新密码重新加密并同步');
              triggerSync(true);
            } else {
              toast('⚠ 密码已改但云端重新加密失败：' + (rr.error || '未知错误') + '。请联网后点「立即同步」，或重新进入编辑再保存一次。');
            }
            return;
          }
          if (encrypted && newPwd && verifier) {
            try {
              const c = await Store.getConfig(); const ctx = Sync.ctxForBook(c, book);
              const bp = Sync.basePath(ctx);
              const mf = await Sync.fetchFile(bp + '/manifest.json', ctx);
              const obj = mf && mf.data ? mf.data : Sync.makeManifest(ctx, {}, book);
              obj.encrypted = true; obj.verifier = verifier; obj.schemaVersion = Store.SCHEMA;
              await Sync.writeFile(bp + '/manifest.json', ctx, obj, mf ? mf.sha : null, '启用账本加密');
            } catch (e) {
              toast('✅ 账本已建（本地可用）。远程同步暂失败：' + (e && e.message ? e.message : String(e)) + '。请核对设置里的仓库名/PAT 后点「同步」。');
            }
          }
          triggerSync(true);
        })();
      } catch (e) {
        // 4) 真正的失败：恢复按钮 + 显示原因
        saveBtn.disabled = false; saveBtn.textContent = origText;
        toast('❌ 创建失败：' + (e && e.message ? e.message : String(e)));
      }
    };
  }

  $('btnRestoreBooks').onclick = async () => {
    const st = $('restoreStatus');
    st.textContent = '正在从主仓库恢复账本列表…';
    const r = await Sync.restoreBooks();
    if (!r.ok) { st.textContent = '恢复失败：' + r.error; toast('恢复失败'); return; }
    st.textContent = r.found
      ? ('找到 ' + r.found + ' 个账本，新增 ' + r.added + ' 个。输入各账本密码即可同步数据。')
      : (r.message || '未找到账本注册表');
    cfg = await Store.getConfig(); activeBook = await Store.getActiveBook(); ledger = await Store.getLedger();
    refreshHeader(); renderBooks(); toast('账本列表已恢复');
  };

  // ---------- 记一笔 ----------
  function renderCategories() {
    const cats = (ledger.categories && ledger.categories[currentType]) || ['其他'];
    const sel = $('category');
    sel.innerHTML = cats.map(c => `<option value="${esc(c)}">${esc(c)}</option>`).join('');
    // 保持当前选中分类（若仍在列表内）
    if (selectedCategory && cats.indexOf(selectedCategory) >= 0) sel.value = selectedCategory;
    else selectedCategory = sel.value;
    // emoji 彩色网格（优先使用从本地APP导入的分类图标/颜色 catMeta）
    const grid = $('catGrid');
    if (grid) {
      const meta = ledger.catMeta || {};
      grid.innerHTML = cats.map(c => {
        const m = meta[c] || {};
        const emo = m.icon || icons[c] || '📌';
        const color = m.color || '';
        const emoStyle = color ? ` style="background:${esc(color)}22"` : '';
        return `<div class="cat-cell ${c === sel.value ? 'on' : ''}" data-cat="${esc(c)}">
        <span class="emo"${emoStyle}>${esc(emo)}</span><span class="nm">${esc(c)}</span>
      </div>`;
      }).join('');
      grid.querySelectorAll('.cat-cell').forEach(cell => cell.onclick = () => {
        selectedCategory = cell.dataset.cat;
        sel.value = selectedCategory;
        grid.querySelectorAll('.cat-cell').forEach(x => x.classList.toggle('on', x === cell));
      });
    }
  }
  function renderAccountOptions() {
    const list = (ledger.accounts || []).filter(a => !a.deleted);
    $('account').innerHTML = '<option value="">不关联账户</option>' + list.map(a => `<option value="${a.id}">${esc(a.name)}（${yuan(a.balance)}）</option>`).join('');
  }
  // v16.0 支付方式：候选建议 + 快捷 chips，默认带出上次选择
  const PAY_ICONS = { '现金': '💵', '支付宝': '🅰️', '微信': '💚', '银行卡': '💳', '信用卡': '💳' };
  function renderPaymentMethods() {
    const methods = (ledger.paymentMethods || []).slice();
    const dl = $('paymentMethodList');
    if (dl) dl.innerHTML = methods.map(m => `<option value="${esc(m)}"></option>`).join('');
    const last = ledger.lastPaymentMethod || '';
    const input = $('paymentMethod');
    if (input && !input.value) input.value = last; // 默认上次选择（用户未手动改时）
    const chips = $('paymentMethodChips');
    if (chips) {
      const shown = methods.slice(0, 8);
      chips.innerHTML = shown.map(m => `<button type="button" class="pm-pay-chip ${m === last ? 'on' : ''}" data-pay="${esc(m)}">${PAY_ICONS[m] || '💳'} ${esc(m)}</button>`).join('');
      chips.querySelectorAll('[data-pay]').forEach(b => b.onclick = () => {
        const v = b.dataset.pay;
        if (input) { input.value = input.value === v ? '' : v; input.dispatchEvent(new Event('input', { bubbles: true })); }
        chips.querySelectorAll('[data-pay]').forEach(x => x.classList.toggle('on', x.dataset.pay === input.value));
      });
    }
  }
  function setType(t) {
    currentType = t;
    $('segExpense').className = t === 'expense' ? 'active expense' : '';
    $('segIncome').className = t === 'income' ? 'active income' : '';
    renderCategories();
    updateCalc();
  }
  $('segExpense').onclick = () => setType('expense');
  $('segIncome').onclick = () => {
    setType('income');
    // v20.8 整个 app 收入默认选「兼职」（若分类表含兼职则直接选中并高亮网格）
    const incCats = (ledger && ledger.categories && ledger.categories.income) || [];
    if (incCats.indexOf('兼职') >= 0) {
      selectedCategory = '兼职';
      $('category').value = '兼职';
      renderCategories();
    }
  };

  // ---------- 四种录入模式 + v24.0 多人分摊 / 周期摊销 ----------
  let inputMode = 'direct';
  let selectedPeople = new Set();
  let shareCustom = {}; // 自定义各人承担金额（元）
  function setShareEnabled(on) {
    const chk = $('chkShare'); if (!chk) return;
    chk.checked = !!on;
    $('shareBox').classList.toggle('hidden', !on);
    if (on) $('addAdvFold').open = true;
    renderPeoplePicker();
  }
  function setAmortEnabled(on) {
    const chk = $('chkAmort'); if (!chk) return;
    chk.checked = !!on;
    $('amortBox').classList.toggle('hidden', !on);
    if (on) $('addAdvFold').open = true;
    updateCalc();
  }
  function setMode(mode) {
    inputMode = mode;
    document.querySelectorAll('#modeSeg button').forEach(b => b.classList.toggle('active', b.dataset.mode === mode));
    document.querySelectorAll('[data-panel]').forEach(p => p.classList.toggle('hidden', p.dataset.panel !== mode));
    if (mode === 'xianyu') {
      // 闲鱼订单默认按「兼职」收入入账（用户可再手动改）
      setType('income');
      const incCats = (ledger && ledger.categories && ledger.categories.income) || [];
      if (incCats.indexOf('兼职') >= 0) $('category').value = '兼职';
      const rate = (ledger && typeof ledger.feeRate === 'number') ? ledger.feeRate : 1.6;
      if (!$('xyFeeRate').value) $('xyFeeRate').value = rate;
    }
    if (mode === 'split') setShareEnabled(true);
    updateCalc();
  }
  document.querySelectorAll('#modeSeg button').forEach(b => b.onclick = () => setMode(b.dataset.mode));
  $('chkShare').onchange = function () { setShareEnabled(this.checked); };
  $('chkAmort').onchange = function () { setAmortEnabled(this.checked); };
  $('chkShareCustom').onchange = function () {
    $('shareCustomBox').classList.toggle('hidden', !this.checked);
    if (this.checked) renderShareCustom(); else updateCalc();
  };
  document.querySelectorAll('#amortQuick button').forEach(b => b.onclick = () => {
    $('amortMonths').value = b.dataset.m;
    paintAmortQuick(); updateCalc();
  });
  function paintAmortQuick() {
    const v = String($('amortMonths').value || '');
    document.querySelectorAll('#amortQuick button').forEach(b => b.classList.toggle('on', b.dataset.m === v));
  }
  $('amortMonths').oninput = () => { paintAmortQuick(); updateCalc(); };

  // 快捷金额：首次填入，再次点击累加
  document.querySelectorAll('#quickAmounts button').forEach(b => b.onclick = () => {
    const cur = parseFloat($('amount').value) || 0;
    if (b.dataset.q === 'clear') { $('amount').value = ''; return; }
    $('amount').value = String(Math.round((cur + Number(b.dataset.q)) * 100) / 100);
    updateCalc();
  });

  // 分摊人选择器（记住常用分摊人）
  function renderPeoplePicker() {
    const people = (ledger.splitPeople || []).slice();
    if (!people.includes('我')) people.unshift('我');
    // 同步选中集合：移除已不存在的
    [...selectedPeople].forEach(p => { if (!people.includes(p)) selectedPeople.delete(p); });
    if (!selectedPeople.size) selectedPeople.add('我');
    $('peoplePicker').innerHTML = people.map(p => {
      const locked = p === '我';
      const on = selectedPeople.has(p);
      return `<button type="button" class="person ${on ? 'on' : ''} ${locked ? 'locked' : ''}" data-person="${esc(p)}">${esc(p)}</button>`;
    }).join('');
    $('peoplePicker').querySelectorAll('[data-person]').forEach(el => el.onclick = () => {
      const p = el.dataset.person;
      if (p === '我') return;
      if (selectedPeople.has(p)) selectedPeople.delete(p); else selectedPeople.add(p);
      if (!selectedPeople.size) selectedPeople.add('我');
      renderPeoplePicker(); updateCalc();
    });
    if ($('chkShareCustom')?.checked) renderShareCustom();
    updateCalc();
  }
  function renderShareCustom() {
    const box = $('shareCustomBox'); if (!box) return;
    const people = [...selectedPeople];
    const total = Math.round(calcAmount() * 100);
    const avg = Math.floor(total / Math.max(1, people.length));
    box.innerHTML = people.map(p => {
      const v = shareCustom[p] != null ? shareCustom[p] : (p === '我' ? '' : (avg / 100).toFixed(2));
      return `<div class="share-custom-row"><span>${esc(p)}${p === '我' ? '（自动找平）' : ''}</span>
        <input type="number" inputmode="decimal" step="0.01" min="0" data-sp-person="${esc(p)}" value="${v}" ${p === '我' ? 'readonly' : ''} placeholder="0.00"></div>`;
    }).join('') + '<div class="hint" style="margin-top:4px">填写他人承担金额，「我的应付」＝总金额 − 他人合计</div>';
    box.querySelectorAll('[data-sp-person]').forEach(el => {
      if (el.readOnly) return;
      el.oninput = () => { shareCustom[el.dataset.spPerson] = el.value; updateCalc(true); };
    });
    updateCalc(true);
  }
  $('btnAddPerson').onclick = async () => {
    const name = $('newPerson').value.trim();
    if (!name) { toast('请输入分摊人姓名'); return; }
    if (name === '我') { toast('「我」已存在'); return; }
    const fresh = await Store.getLedger();
    if (!(fresh.splitPeople || []).includes(name)) {
      fresh.splitPeople = (fresh.splitPeople || ['我']).concat(name);
      await Store.saveLedger(fresh, cfg); await Store.markPending(cfg);
      ledger = fresh;
      toast('已添加并记住分摊人：' + name);
    } else toast('该分摊人已存在');
    $('newPerson').value = '';
    selectedPeople.add(name);
    renderPeoplePicker();
  };

  function calcAmount() {
    if (inputMode === 'direct') return parseFloat($('amount').value) || 0;
    if (inputMode === 'unit') {
      const p = parseFloat($('unitPrice').value) || 0, q = parseFloat($('unitQty').value) || 0;
      return Math.round(p * q * 100) / 100;
    }
    if (inputMode === 'xianyu') {
      const gross = parseFloat($('xyAmount').value) || 0;
      const rate = parseFloat($('xyFeeRate').value) || 0;
      const fee = Math.round(gross * rate) / 100; // gross * rate% = gross*rate/100
      return Math.round((gross - fee) * 100) / 100;
    }
    if (inputMode === 'split') return parseFloat($('spAmount').value) || 0;
    return 0;
  }
  // 第一步归属过滤：我的总成本 = 支付总额 − 他人承担金额（全部分，严格守恒）
  function computeShareFen() {
    const totalFen = Math.max(0, Math.round(calcAmount() * 100));
    const enabled = !!($('chkShare') && $('chkShare').checked);
    const people = [...selectedPeople];
    if (!enabled || people.length <= 1) return { enabled, totalFen, people, myFen: totalFen, othersFen: 0, each: totalFen, custom: null };
    const customOn = !!($('chkShareCustom') && $('chkShareCustom').checked);
    let othersFen = 0, custom = null;
    if (customOn) {
      custom = {};
      people.filter(p => p !== '我').forEach(p => {
        const v = Math.max(0, Math.round((parseFloat(shareCustom[p]) || 0) * 100));
        custom[p] = v; othersFen += v;
      });
      if (othersFen > totalFen) {
        // 他人合计超过总金额时自动按平均处理，避免「我的应付」为负
        othersFen = 0; custom = null;
      }
    }
    if (!custom) {
      const each = Math.floor(totalFen / people.length);
      othersFen = each * (people.length - 1);
    }
    const myFen = Math.max(0, totalFen - othersFen);
    return { enabled, totalFen, people, myFen, othersFen, each: Math.floor(totalFen / people.length), custom };
  }
  function updateCalc(keepCustomInputs) {
    if (inputMode === 'unit') {
      const p = parseFloat($('unitPrice').value) || 0, q = parseFloat($('unitQty').value) || 0;
      $('unitTotal').textContent = yuan(Math.round(p * q * 100));
    } else if (inputMode === 'xianyu') {
      const gross = parseFloat($('xyAmount').value) || 0;
      const rate = parseFloat($('xyFeeRate').value) || 0;
      const fee = Math.round(gross * rate) / 100;
      $('xyFeeShow').value = '¥' + fee.toFixed(2);
      $('xyNet').textContent = yuan(Math.round((gross - fee) * 100));
    } else if (inputMode === 'split') {
      const s = computeShareFen();
      $('spEach').textContent = yuan(s.each);
    }
    const sh = computeShareFen();
    if ($('spMyPay')) $('spMyPay').textContent = yuan(sh.enabled ? sh.myFen : sh.totalFen);
    if ($('chkShareCustom')?.checked) {
      if (!keepCustomInputs) renderShareCustom();
      else {
        const myInput = $('shareCustomBox').querySelector('[data-sp-person="我"]');
        if (myInput) myInput.value = (sh.myFen / 100).toFixed(2);
      }
    }
    if ($('chkAmort')?.checked) {
      const m = Math.min(120, Math.max(2, parseInt($('amortMonths').value, 10) || 3));
      // 第二步时间过滤：每月计入报表金额 = 我的总成本 ÷ 分摊期数（末期倒挤）
      $('amortMonthly').textContent = yuan(Math.ceil(sh.myFen / m)) + ` · 共 ${m} 期`;
    }
  }
  ['amount', 'unitPrice', 'unitQty', 'xyAmount', 'xyFeeRate', 'spAmount', 'amortMonths'].forEach(id => {
    const el = $(id); if (el) el.oninput = () => updateCalc();
  });

  $('btnSave').onclick = async () => {
    if (!(await requireBook())) return;
    const amount = calcAmount();
    if (!isFinite(amount) || amount <= 0) { toast('请输入有效金额'); return; }
    const meta = { mode: inputMode };
    let note = $('note').value.trim();
    if (inputMode === 'unit') {
      const p = parseFloat($('unitPrice').value) || 0, q = parseFloat($('unitQty').value) || 0;
      meta.unitPrice = Math.round(p * 100); meta.quantity = q;
      note = (note ? note + ' · ' : '') + `单价¥${p.toFixed(2)}×${q}`;
    } else if (inputMode === 'xianyu') {
      const gross = parseFloat($('xyAmount').value) || 0;
      const rate = parseFloat($('xyFeeRate').value) || 0;
      const fee = Math.round(gross * rate) / 100;
      meta.gross = Math.round(gross * 100); meta.feeRate = rate; meta.fee = Math.round(fee * 100);
      note = (note ? note + ' · ' : '') + `闲鱼成交额¥${gross.toFixed(2)} 手续费¥${fee.toFixed(2)}`;
    }
    const sh = computeShareFen();
    if (sh.enabled) {
      meta.mode = 'split';
      meta.splitPeople = sh.people; meta.splitEach = sh.each;
      meta.splitTotal = sh.totalFen; meta.personalAmount = sh.myFen;
      meta.othersShareAmount = sh.othersFen;
      meta.isShared = true; meta.myShareAmount = sh.myFen;
      meta.is_shared = true; meta.my_share_amount = sh.myFen; meta.others_share_amount = sh.othersFen;
      note = (note ? note + ' · ' : '') + `全额¥${(sh.totalFen / 100).toFixed(2)}·${sh.people.length}人分摊，我的应付¥${(sh.myFen / 100).toFixed(2)}` +
        (sh.othersFen > 0 ? `，含他人¥${(sh.othersFen / 100).toFixed(2)}` : '');
      if (sh.custom) meta.splitCustom = sh.custom;
    }
    const amortOn = !!($('chkAmort') && $('chkAmort').checked);
    const amortMonths = amortOn ? Math.min(120, Math.max(2, parseInt($('amortMonths').value, 10) || 3)) : 0;
    if (amortOn) {
      const monthly = Math.ceil(sh.myFen / amortMonths);
      meta.isAmortized = true; meta.amortizationMonths = amortMonths;
      meta.monthlyCost = monthly; meta.amortMyCostFen = sh.myFen; meta.amortTotalFen = sh.totalFen;
      meta.is_amortized = true; meta.amortization_months = amortMonths; meta.monthly_cost = monthly;
      note = (note ? note + ' · ' : '') + `摊销${amortMonths}期·每月报表¥${(monthly / 100).toFixed(2)}`;
    }
    // v16.7 记账 0 延迟：一次本地落盘（含记住支付方式），立即渲染明细，同步走后台，不阻塞前端
    let pmName = ($('paymentMethod')?.value || '').trim();
    // 先即时反馈 + 清空输入，点击后立刻有反应
    const saveBtn = $('btnSave'); const saveTxt = saveBtn ? saveBtn.textContent : '';
    if (saveBtn) { saveBtn.disabled = true; saveBtn.textContent = '录入中…'; }
    try {
      const parent = await Store.addRecord({
        type: currentType, amount, category: $('category').value,
        date: $('date').value || today(), note, accountId: $('account').value || null,
        paymentMethod: pmName, ...meta
      }, cfg, { rememberPayment: pmName }); // 支付记忆并入本次落盘，省一次读写
      if (amortOn) await Store.buildAmortChildren(parent.id, cfg);
      if (inputMode === 'xianyu') {
        const rate = parseFloat($('xyFeeRate').value) || 0;
        if (rate !== (ledger.feeRate || 1.6)) { await Store.setLedgerMeta({ feeRate: rate }, cfg); }
      }
      ['amount', 'note', 'unitPrice', 'unitQty', 'xyAmount', 'spAmount', 'amortMonths'].forEach(id => { if ($(id)) $(id).value = ''; });
      selectedPeople = new Set(['我']); shareCustom = {};
      $('chkShareCustom').checked = false; $('shareCustomBox').classList.add('hidden');
      setShareEnabled(false); setAmortEnabled(false);
      updateCalc();
      // 立即切回明细并渲染（本地数据已落盘，renderList 从 IndexedDB 读，毫秒级）
      go('list');
      // v16.15：明确告知同步状态——有网且已配置时提示"正在后台同步"，否则提示数据只在本机
      const _cfgNow = await Store.getConfig();
      if (Sync.configured(_cfgNow) && navigator.onLine) toast('✅ 已记录 · 正在后台同步');
      else toast('✅ 已记录（离线/未配置，数据暂存在本机，联网后自动同步）');
    } catch (e) {
      toast('❌ 录入失败：' + (e && e.message ? e.message : String(e)));
    } finally {
      if (saveBtn) { saveBtn.disabled = false; saveBtn.textContent = saveTxt || '保存'; }
    }
    // 同步完全后台化：不 await、不阻塞界面；失败只在状态条体现，不影响已录入的明细
    setTimeout(() => triggerSync(), 0);
  };

  // ---------- 明细 / 分析 ----------
  let listRange = 'month'; // v23.0 筛选条件默认本月
  function pad2(n) { return String(n).padStart(2, '0'); }
  function monthKeyOf(dateStr) { return (dateStr || '').slice(0, 7); }
  function monthEnd(y, m) { return new Date(y, m + 1, 0).getDate(); } // m 为 0 基月份，返回该月天数
  function rangeBounds(range) {
    const now = new Date();
    const y = now.getFullYear(), m = now.getMonth();
    if (range === 'month') return [ `${y}-${pad2(m + 1)}-01`, `${y}-${pad2(m + 1)}-${pad2(monthEnd(y, m))}` ];
    if (range === 'lastmonth') { const lm = new Date(y, m - 1, 1); return [ `${lm.getFullYear()}-${pad2(lm.getMonth() + 1)}-01`, `${lm.getFullYear()}-${pad2(lm.getMonth() + 1)}-${pad2(monthEnd(lm.getFullYear(), lm.getMonth()))}` ]; }
    if (range === 'quarter') { const q = new Date(y, m - 2, 1); return [ `${q.getFullYear()}-${pad2(q.getMonth() + 1)}-01`, `${y}-${pad2(m + 1)}-${pad2(monthEnd(y, m))}` ]; }
    if (range === 'year') return [ `${y}-01-01`, `${y}-12-31` ];
    return [ '', '' ];
  }
  // 统计区间：快捷范围 + 自定义日期覆盖
  let statsRange = 'month';
  const statsCustom = { from: '', to: '' };
  function statsBounds() {
    const [f, t] = rangeBounds(statsRange);
    return [ statsCustom.from || f, statsCustom.to || t ];
  }
  const statsRangeNames = { month: '本月', lastmonth: '上月', quarter: '近 3 月', year: '本年', all: '全部时间', custom: '自选区间' };
  function statRangeLabel(from, to) {
    if (statsRange === 'custom') return statsRangeNames.custom;
    return statsRangeNames[statsRange] || '所选区间';
  }
  function monthsBetween(from, to) {
    // 返回区间内所有月份 key（YYYY-MM）
    const set = new Set();
    if (!from || !to) return [];
    let [y, m] = from.slice(0, 7).split('-').map(Number);
    const [ey, em] = to.slice(0, 7).split('-').map(Number);
    let guard = 0;
    while ((y < ey || (y === ey && m <= em)) && guard++ < 240) {
      set.add(`${y}-${pad2(m)}`);
      m++; if (m > 12) { m = 1; y++; }
    }
    return [...set];
  }
  let renderListSeq = 0;
  async function renderList() {
    const seq = ++renderListSeq;
    ledger = await Store.getLedger();
    if (seq !== renderListSeq) return; // v24.1 防止快速切换口径时旧渲染乱序覆盖新界面
    const acctName = id => { const a = (ledger.accounts || []).find(x => x.id === id); return a ? a.name : ''; };
    const recs = ledger.records.filter(r => !r.deleted);
    // v23.0 分类多选 chips（保留已选）；并入历史记录用到的分类，支持删除分类后"保留查询"
    const allCats = [...new Set([...(ledger.categories?.expense || []), ...(ledger.categories?.income || []), ...recs.map(r => r.category).filter(Boolean)])];
    const fcBox = $('filterCategoryChips');
    if (fcBox) {
      [...listCats.set].forEach(c => { if (!allCats.includes(c)) listCats.set.delete(c); });
      // v23.0 已选分类优先显示；默认最多 8 个保持紧凑，点「+更多」展开全部
      const ordered = [...listCats.set, ...allCats.filter(c => !listCats.set.has(c))];
      const showAll = fcBox.dataset.expanded === '1';
      const visible = showAll ? ordered : ordered.slice(0, 8);
      const sig = visible.join('|') + (showAll || ordered.length <= 8 ? '' : '|more');
      if (fcBox.dataset.sig !== sig) {
        fcBox.dataset.sig = sig;
        fcBox.innerHTML = visible.map(c => `<button type="button" data-val="${esc(c)}">${esc(c)}</button>`).join('') +
          (ordered.length > 8 ? `<button type="button" class="fc-expand" data-fc-expand="${showAll ? '0' : '1'}">${showAll ? '收起' : '+更多'}</button>` : '');
      }
      listCats.paint();
    }
    listTypes.paint();
    // 范围按钮给出的日期边界，可被自定义日期覆盖
    const [rbFrom, rbTo] = rangeBounds(listRange);
    const from = $('filterFrom').value || rbFrom, to = $('filterTo').value || rbTo;
    const kw = ($('filterKeyword').value || '').trim().toLowerCase();
    const minFen = amountBoundFen($('filterAmountMin')?.value), maxFen = amountBoundFen($('filterAmountMax')?.value);
    const myId = (cfg && cfg.deviceId) || (ledger && ledger.deviceId);
    if ($('filterShowProjectFlows')) $('filterShowProjectFlows').checked = showProjectFlows;
    if ($('filterShowAssetFlows')) $('filterShowAssetFlows').checked = showAssetFlows;
    const mode = listCashMode;
    document.querySelectorAll('#cashModeSeg button').forEach(x => x.classList.toggle('active', x.dataset.cmode === mode));
    const viewAmt = r => viewAmount(r, mode);
    const baseFilter = r => {
      // v17.5 项目流水默认隐藏：项目管理模块产生的流水默认不进总账明细，勾选"显示项目流水"后一起筛选
      if (!showProjectFlows && r.sourceModule === 'project_mgmt') return false;
      // v22.0 资产流水默认不显示：分期还款/黄金/借欠款等资产模块流水，勾选"显示资产流水"后一起筛选
      if (!showAssetFlows && isAssetFlow(r)) return false;
      if (mineFilter === 'mine' && r.createdBy && r.createdBy !== myId) return false; // 只看我的：排除其他设备创建的
      if (from && r.date < from) return false;
      if (to && r.date > to) return false;
      if (listTypes.set.size && !listTypes.set.has(r.type)) return false;
      if (listCats.set.size && !listCats.set.has(r.category)) return false;
      const amt = viewAmt(r);
      if (!inAmountRange(amt, minFen, maxFen)) return false;
      if (kw) {
        const yuanVal = (amt / 100);
        const hay = [
          r.note || '', r.category || '', acctName(r.accountId) || '', r.paymentMethod || '',
          r.projectId ? (pmProjName(r.projectId) || '项目') : '', r.loanName || '', r.flowKind || '',
          r.sourceType || '', r.mode === 'split' ? '分摊' : '', r.noCharge ? '留痕' : '',
          yuanVal.toFixed(2), String(yuanVal), (r.amount / 100).toFixed(2)
        ].join(' ').toLowerCase();
        if (!hay.includes(kw)) return false;
      }
      return true;
    };
    // v24.1 现金流 / 真实成本两种查询口径统一联动（顶部统计 + 明细列表 + 金额/关键词筛选）：
    // cash：支付日现金流父账单全额（含他人代付），用于资金对账；排除每月 1 号成本子账单
    // cost：归属月真实成本子账单（我的应付÷期数，剔除外人），排除付款父账单
    const reportRecs = recs.filter(baseFilter);
    const inRange = reportRecs.filter(r => mode === 'cash' ? !r.isAmortCost : !r.isAmortized);
    const income = inRange.filter(r => r.type === 'income').reduce((s, r) => s + viewAmt(r), 0);
    const expense = inRange.filter(r => r.type === 'expense').reduce((s, r) => s + viewAmt(r), 0);
    const hasAmort = reportRecs.some(r => r.isAmortized || r.isAmortCost);
    if ($('basisList')) $('basisList').value = amountBasis;
    const rangeTxt = (from || to) ? `${from || '最早'} ~ ${to || '至今'}` : '全部时间';
    $('summaryMonth').textContent = rangeTxt + (mode === 'cash' ? ' · 现金流口径（支付日实际进出）' : ' · 真实成本口径（归属月个人摊销）');
    $('summaryBalance').textContent = yuan(income - expense);
    $('summaryIncome').textContent = yuan(income);
    $('summaryExpense').textContent = yuan(expense);
    $('summaryCount').textContent = inRange.length;
    // 存在摊销 / 分摊时给出两口径支出对照，一点即可互换
    const cmp = $('cashCompare');
    if (cmp) {
      if (hasAmort) {
        const cashExp = reportRecs.filter(r => !r.isAmortCost && r.type === 'expense').reduce((s, r) => s + cashAmount(r), 0);
        const costExp = reportRecs.filter(r => r.type === 'expense').reduce((s, r) => s + effAmount(r), 0);
        cmp.classList.remove('hidden');
        const target = mode === 'cash' ? 'cost' : 'cash';
        cmp.innerHTML = `<span>现金流支出 <b>${yuan(cashExp)}</b> ｜ 真实成本 <b>${yuan(costExp)}</b>` +
          (cashExp !== costExp ? ` ｜ 差额 <b>${yuan(Math.abs(cashExp - costExp))}</b>（含他人代付或跨期待摊）` : '') +
          `</span> <button type="button" class="cc-switch" data-cc-switch="${target}">切到${target === 'cash' ? '现金流' : '真实成本'} ›</button>`;
        // 事件委托绑定一次，避免列表重绘时旧按钮闭包失效
        if (!cmp.dataset.bound) {
          cmp.dataset.bound = '1';
          cmp.addEventListener('click', e => {
            const btn = e.target.closest('[data-cc-switch]');
            if (!btn) return;
            setListCashMode(btn.dataset.ccSwitch);
            renderList();
          });
        }
      } else { cmp.classList.add('hidden'); cmp.innerHTML = ''; }
    }
    const order = $('sortOrder').value;
    const list = inRange.slice().sort((a, b) => {
      if (order === 'date_asc') return a.date.localeCompare(b.date);
      if (order === 'amount_desc') return viewAmt(b) - viewAmt(a);
      if (order === 'amount_asc') return viewAmt(a) - viewAmt(b);
      return b.date.localeCompare(a.date) || Date.parse(b.createdAt) - Date.parse(a.createdAt);
    });
    $('recordCount').textContent = `收支明细（${list.length} 笔 · ${mode === 'cash' ? '现金流口径' : '真实成本口径'}）`;
    const groups = {};
    list.forEach(r => { (groups[r.date] = groups[r.date] || []).push(r); });
    let html = '';
    Object.keys(groups).sort((a, b) => order === 'date_asc' ? a.localeCompare(b) : b.localeCompare(a)).forEach(d => {
      const dayTotal = groups[d].reduce((s, r) => s + (r.type === 'expense' ? -viewAmt(r) : viewAmt(r)), 0);
      html += `<div class="day-group"><div class="day-title"><span>${d}</span><span>${dayTotal >= 0 ? '+' : '-'}${yuan(Math.abs(dayTotal))}</span></div>`;
      groups[d].forEach(r => {
        const an = r.accountId ? acctName(r.accountId) : '';
        const modeTag = r.mode && r.mode !== 'direct' ? `<span class="muted" style="font-size:10px"> [${({unit:'单价×数量',xianyu:'闲鱼',split:'分摊'})[r.mode] || r.mode}]</span>` : '';
        const projTag = r.projectId ? `<span class="muted" style="font-size:10px"> [${esc(pmProjName(r.projectId) || '项目')}]</span>` : '';
        let amtLine = (r.noCharge && !(mode === 'cost' && r.isAmortCost)) ? '¥0.00' : `${r.type === 'income' ? '+' : '-'}${yuan(Math.abs(viewAmt(r)))}`;
        let subLine = r.noCharge && r.chargeAmount != null ? `<div class="amt-sub">成本 ${yuan(r.chargeAmount)} 已含采购</div>` : '';
        if (mode === 'cash' && r.mode === 'split' && r.splitTotal != null) {
          const full = yuan(r.splitTotal), own = yuan(r.personalAmount != null ? r.personalAmount : r.splitEach);
          const others = r.othersShareAmount != null ? r.othersShareAmount : Math.max(0, r.splitTotal - (r.personalAmount != null ? r.personalAmount : r.splitEach));
          subLine = `<div class="amt-sub">${amountBasis === 'total' ? '我的 ' + own : '全额 ' + full}${others > 0 ? ' · 含他人' + yuan(others) : ''}</div>`;
        }
        // v24.0/v24.1 现金流模式：父账单标签与折叠的各期成本；真实成本模式：每月 1 号子账单标明期数与来源付款
        let amortTag = '', amortKids = '';
        if (mode === 'cash' && r.isAmortized) {
          const kids = (ledger.records || []).filter(c => !c.deleted && c.isAmortCost && c.parentId === r.id).sort((a, b) => (a.amortIndex || 0) - (b.amortIndex || 0));
          const monthly = r.monthlyCost != null ? r.monthlyCost : (kids.length ? kids[0].amount : 0);
          amortTag = `<span class="amort-tag">摊销${r.amortizationMonths || kids.length}期 · 每月报表${yuan(monthly)}</span>`;
          amortKids = `<div class="amort-kids hidden" data-amort-kids="${r.id}">` +
            (kids.length ? kids.map(c => `<div>${esc(c.date)} · 第${c.amortIndex}期 · ${yuan(c.amount)}</div>`).join('') : '<div>暂无成本明细</div>') + '</div>';
          if (kids.length) amortTag += ` <button type="button" class="amort-toggle" data-amort-toggle="${r.id}" style="border:0;background:none;color:var(--primary);font-size:10px;padding:0 4px">▸ 各期成本</button>`;
        } else if (mode === 'cost' && r.isAmortCost) {
          const p = r.parentId ? (ledger.records || []).find(x => x.id === r.parentId) : null;
          amortTag = `<span class="amort-tag">第${r.amortIndex || 1}期${p && p.amortizationMonths ? '/' + p.amortizationMonths : ''} · 摊销成本</span>`;
          if (p) subLine = `<div class="amt-sub">来自 ${esc(p.date)} 付款 · ${yuan(p.amount)}</div>`;
        }
        const payTag = r.paymentMethod ? `<span class="pay-tag">${PAY_ICONS[r.paymentMethod] || '💳'} ${esc(r.paymentMethod)}</span>` : '';
        html += `<div class="rec" data-id="${r.id}">
          <div class="cat-ico">${icons[r.category] || '📌'}</div>
          <div class="info"><div class="t">${esc(r.category)}${modeTag}${projTag}${payTag}${amortTag}</div><div class="s">${esc(r.note || (r.type === 'income' ? '收入' : '支出'))}${an ? ' · ' + esc(an) : ''}</div></div>
          <div class="amt ${r.type}">${amtLine}${subLine}</div>
          <button class="del" data-del="${r.id}">×</button></div>${amortKids}`;
      });
      html += '</div>';
    });
    $('recordList').innerHTML = html || '<div class="empty">没有符合条件的记录</div>';
    $('recordList').querySelectorAll('[data-amort-toggle]').forEach(btn => btn.onclick = e => {
      e.stopPropagation();
      const box = $('recordList').querySelector(`[data-amort-kids="${btn.dataset.amortToggle}"]`);
      if (!box) return;
      const open = box.classList.toggle('hidden') === false;
      btn.textContent = (open ? '▾' : '▸') + ' 各期成本';
    });
    $('recordList').querySelectorAll('.rec').forEach(el => el.addEventListener('click', () => openEdit(el.dataset.id)));
    $('recordList').querySelectorAll('[data-del]').forEach(btn => btn.addEventListener('click', async e => {
      e.stopPropagation();
      if (!confirm('删除这笔记录？会同步到其他设备，并回滚关联账户余额。')) return;
      await Store.deleteRecord(btn.dataset.del, cfg);
      toast('已删除'); renderList(); triggerSync();
    }));
  }
  function onBasisChange() { setAmountBasis(this.value); renderList(); renderStats(); }
  if ($('basisList')) $('basisList').onchange = onBasisChange;
  if ($('basisStats')) $('basisStats').onchange = onBasisChange;
  // v24.1 现金流 / 真实成本查询口径切换（明细与分析页各自独立记住偏好）
  document.querySelectorAll('#cashModeSeg button').forEach(b => b.onclick = () => {
    setListCashMode(b.dataset.cmode);
    renderList();
  });
  document.querySelectorAll('#statsCashModeSeg button').forEach(b => b.onclick = () => {
    setStatsCashMode(b.dataset.scmode);
    renderStats();
  });
  // "只看我的 / 查看全部" 切换（图一）
  document.querySelectorAll('#mineSeg button').forEach(b => b.onclick = () => {
    mineFilter = b.dataset.mine;
    document.querySelectorAll('#mineSeg button').forEach(x => x.classList.toggle('active', x === b));
    renderList();
  });
  document.querySelectorAll('#rangeSeg button').forEach(b => b.onclick = () => {
    listRange = b.dataset.range;
    document.querySelectorAll('#rangeSeg button').forEach(x => x.classList.toggle('active', x === b));
    if (listRange === 'all') { $('filterFrom').value = ''; $('filterTo').value = ''; }
    else { const [f, t] = rangeBounds(listRange); $('filterFrom').value = f; $('filterTo').value = t; }
    renderList();
  });
  ['filterFrom', 'filterTo', 'filterKeyword', 'filterAmountMin', 'filterAmountMax', 'sortOrder'].forEach(id => {
    const el = $(id); if (el) el.addEventListener(el.tagName === 'SELECT' || el.type === 'date' ? 'change' : 'input', renderList);
  });
  if ($('filterShowProjectFlows')) $('filterShowProjectFlows').onchange = function () {
    showProjectFlows = this.checked;
    try { localStorage.setItem('qing_show_project_flows', showProjectFlows ? '1' : '0'); } catch (e) {}
    renderList();
  };
  if ($('filterShowAssetFlows')) $('filterShowAssetFlows').onchange = function () {
    showAssetFlows = this.checked;
    try { localStorage.setItem('qing_show_asset_flows', showAssetFlows ? '1' : '0'); } catch (e) {}
    renderList();
  };
  $('btnResetFilter').onclick = () => {
    listRange = 'month';
    document.querySelectorAll('#rangeSeg button').forEach(x => x.classList.toggle('active', x.dataset.range === 'month'));
    const [f, t] = rangeBounds('month');
    $('filterFrom').value = f; $('filterTo').value = t;
    listTypes.set.clear(); listTypes.paint();
    listCats.set.clear(); listCats.paint();
    $('filterKeyword').value = '';
    if ($('filterAmountMin')) $('filterAmountMin').value = '';
    if ($('filterAmountMax')) $('filterAmountMax').value = '';
    $('sortOrder').value = 'date_desc';
    if ($('filterShowProjectFlows')) $('filterShowProjectFlows').checked = false;
    showProjectFlows = false; try { localStorage.setItem('qing_show_project_flows', '0'); } catch (e) {}
    if ($('filterShowAssetFlows')) $('filterShowAssetFlows').checked = false;
    showAssetFlows = false; try { localStorage.setItem('qing_show_asset_flows', '0'); } catch (e) {}
    renderList();
  };

  function openEdit(id) {
    let r = ledger.records.find(x => x.id === id); if (!r) return;
    // v24.0 摊销成本子账单不可单独改，改为编辑现金流父账单（保存后自动重算各期成本）
    if (r.isAmortCost && r.parentId) {
      const parent = ledger.records.find(x => x.id === r.parentId && !x.deleted);
      if (parent) { toast('每月成本由付款账单自动摊销，已为你打开付款账单'); r = parent; }
    }
    const catPool = [...new Set([...(ledger.categories[r.type] || ['其他']), r.category].filter(Boolean))];
    const cats = catPool.map(c => `<option value="${esc(c)}" ${c === r.category ? 'selected' : ''}>${esc(c)}</option>`).join('');
    const accts = (ledger.accounts || []).filter(a => !a.deleted).map(a => `<option value="${a.id}" ${a.id === r.accountId ? 'selected' : ''}>${esc(a.name)}</option>`).join('');
    openModal(`<h3>编辑记录</h3>
      <div class="seg"><button id="edExp" class="${r.type === 'expense' ? 'active expense' : ''}">支出</button><button id="edInc" class="${r.type === 'income' ? 'active income' : ''}">收入</button></div>
      <div class="field"><label>金额（元）</label><input id="edAmount" type="number" step="0.01" value="${(r.amount / 100).toFixed(2)}"></div>
      <div class="row"><div class="field"><label>分类</label><select id="edCat">${cats}</select></div>
      <div class="field"><label>日期</label><input id="edDate" type="date" value="${r.date}"></div></div>
      <div class="field"><label>账户</label><select id="edAccount"><option value="">不关联</option>${accts}</select></div>
      <div class="field"><label>支付方式</label><input id="edPaymentMethod" list="edPaymentList" value="${esc(r.paymentMethod || '')}" placeholder="支付宝 / 微信 / 某行信用卡">
        <datalist id="edPaymentList">${(ledger.paymentMethods || []).map(m => `<option value="${esc(m)}"></option>`).join('')}</datalist></div>
      <div class="field"><label>备注</label><input id="edNote" value="${esc(r.note || '')}"></div>
      ${r.isAmortized ? `<div class="hint" style="margin-top:4px">这是分期摊销的付款账单：修改金额/日期/分类后，每月 1 号计入报表的 ${r.amortizationMonths || ''} 期成本会自动重算（他人承担金额保持不变）。</div>` : ''}
      <div class="btn-row"><button class="btn ghost" id="edCancel">取消</button><button class="btn" id="edSave">保存</button></div>`);
    let t = r.type;
    const updSeg = () => {
      $('edExp').className = t === 'expense' ? 'active expense' : '';
      $('edInc').className = t === 'income' ? 'active income' : '';
      const pool = [...new Set([...(ledger.categories[t] || ['其他']), r.category].filter(Boolean))];
      $('edCat').innerHTML = pool.map(c => `<option value="${esc(c)}">${esc(c)}</option>`).join('');
    };
    $('edExp').onclick = () => { t = 'expense'; updSeg(); };
    $('edInc').onclick = () => {
      t = 'income'; updSeg();
      // v20.8 切到收入默认选「兼职」
      if ($('edCat').querySelector('option[value="兼职"]')) $('edCat').value = '兼职';
    };
    $('edCancel').onclick = closeModal;
    $('edSave').onclick = async () => {
      const pmName = ($('edPaymentMethod')?.value || '').trim();
      if (pmName) await Store.rememberPaymentMethod(pmName, cfg);
      // v21.8 修复：编辑记录金额校验，避免空/0/负数把账户余额反向增减
      const amt = parseFloat($('edAmount').value);
      if (!isFinite(amt) || amt <= 0) { toast('金额必须是大于 0 的数字'); return; }
      await Store.updateRecord(id, { type: t, amount: amt, category: $('edCat').value, date: $('edDate').value, note: $('edNote').value, accountId: $('edAccount').value || null, paymentMethod: pmName }, cfg);
      ledger = await Store.getLedger();
      closeModal(); toast('已更新'); renderList(); triggerSync();
    };
  }

  // ---------- 资产页 ----------
  // ============ 黄金功能（对齐本地APP紫色风格） ============
  // 联网实时金价：gold-api.com(XAU 美元/盎司) + jsdelivr 汇率(USD→CNY)，均为免费无 key、CORS 开放。
  // 换算：元/克 = (美元/盎司 × 汇率) / 31.1034768（1 金衡盎司 = 31.1034768 克）
  const GOLD_OZ_TO_GRAM = 31.1034768;
  const GOLD_API = 'https://api.gold-api.com/price/XAU';
  const FX_API = 'https://cdn.jsdelivr.net/npm/@fawazahmed0/currency-api@latest/v1/currencies/usd.min.json';
  async function fetchWithTimeout(url, ms) {
    const ctrl = new AbortController();
    const t = setTimeout(() => ctrl.abort(), ms || 8000);
    try { const r = await fetch(url, { signal: ctrl.signal, cache: 'no-store' }); if (!r.ok) throw new Error('HTTP ' + r.status); return await r.json(); }
    finally { clearTimeout(t); }
  }
  async function fetchLiveGoldPrice() {
    // 并发取金价与汇率；汇率失败时降级为内置近似值，金价失败则整体抛错
    let fx = 7.1; // 兜底近似汇率
    const fxP = fetchWithTimeout(FX_API, 8000).then(j => { const v = j && j.usd && j.usd.cny; if (v > 0) fx = v; }).catch(() => {});
    const g = await fetchWithTimeout(GOLD_API, 8000);
    await fxP;
    const usdOz = Number(g && g.price);
    if (!(usdOz > 0)) throw new Error('金价数据无效');
    const perGram = Math.round((usdOz * fx / GOLD_OZ_TO_GRAM) * 100) / 100;
    const perOz = Math.round(usdOz * fx * 100) / 100;
    return { perGram, perOz, usdOz, fx, source: 'gold-api.com + currency-api', online: true, manual: false, updatedAt: new Date().toISOString() };
  }
  function goldCalc() {
    const trades = (ledger.goldTrades || []).filter(t => !t.deleted);
    let holdGrams = 0, buyCost = 0, realized = 0, totalFee = 0, avgBase = 0;
    // 按时间顺序计算加权平均成本
    const sorted = trades.slice().sort((a, b) => String(a.date || '').localeCompare(String(b.date || '')) || String(a.createdAt || '').localeCompare(String(b.createdAt || '')));
    sorted.forEach(t => {
      totalFee += Number(t.fee) || 0;
      if (t.type === 'sell') {
        const g = Number(t.grams) || 0;
        if (g > 0 && holdGrams > 0) {
          const sellGrams = Math.min(g, holdGrams);
          realized += (Number(t.price) || 0) * sellGrams - avgBase * sellGrams - (Number(t.fee) || 0);
          buyCost -= avgBase * sellGrams;
          holdGrams -= sellGrams;
          if (holdGrams < 1e-9) { holdGrams = 0; buyCost = 0; avgBase = 0; }
        }
      } else {
        const g = Number(t.grams) || 0;
        buyCost += (Number(t.price) || 0) * g;
        holdGrams += g;
        if (holdGrams > 0) avgBase = buyCost / holdGrams;
      }
    });
    const price = (ledger.goldPrice && Number(ledger.goldPrice.perGram) > 0) ? Number(ledger.goldPrice.perGram) : 0;
    const marketValue = price * holdGrams;
    const floatPnl = marketValue - buyCost;
    return { holdGrams, avgCost: avgBase, price, marketValue, floatPnl, realized, totalFee };
  }
  function renderGold() {
    const gp = ledger.goldPrice;
    const price = gp && Number(gp.perGram) > 0 ? Number(gp.perGram) : 0;
    $('goldPriceVal').textContent = price ? price.toFixed(2) : '--';
    if ($('goldAutoUpdate')) $('goldAutoUpdate').checked = !!(gp && gp.autoUpdate === '1');
    const metaParts = [];
    if (gp && gp.updatedAt) {
      try { metaParts.push('更新于 ' + new Date(gp.updatedAt).toLocaleString('zh-CN', { month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit' })); } catch (e) {}
    }
    if (gp && gp.online) metaParts.push('联网实时');
    else if (gp && gp.manual) metaParts.push('手动设置');
    if (!metaParts.length) metaParts.push('尚未设置金价（点刷新联网获取，或手动填入）');
    $('goldPriceMeta').textContent = metaParts.join(' · ');
    $('goldPriceInput').value = price ? price.toFixed(2) : '';
    const c = goldCalc();
    $('gHoldGrams').textContent = (Math.round(c.holdGrams * 1000) / 1000) + ' g';
    $('gAvgCost').textContent = '¥' + c.avgCost.toFixed(2);
    $('gMarketValue').textContent = '¥' + c.marketValue.toFixed(2);
    const setPnl = (id, v) => { const el = $(id); el.textContent = (v >= 0 ? '+' : '') + '¥' + v.toFixed(2); el.className = 'v ' + (v > 0 ? 'up' : v < 0 ? 'down' : ''); };
    setPnl('gFloatPnl', c.floatPnl);
    setPnl('gRealizedPnl', c.realized);
    $('gTotalFee').textContent = '¥' + c.totalFee.toFixed(2);
    const trades = (ledger.goldTrades || []).filter(t => !t.deleted).slice().sort((a, b) => String(b.date || '').localeCompare(String(a.date || '')) || String(b.createdAt || '').localeCompare(String(a.createdAt || '')));
    $('goldTradeList').innerHTML = trades.length ? trades.map(t => {
      const isBuy = t.type !== 'sell';
      const amt = (Number(t.grams) || 0) * (Number(t.price) || 0);
      return `<div class="gold-trade-item" data-id="${t.id}">
        <div class="gt-ico ${isBuy ? 'buy' : 'sell'}">${isBuy ? '买' : '卖'}</div>
        <div class="gt-info"><div class="t">${isBuy ? '买入' : '卖出'} ${t.grams} 克 @ ¥${t.price}/克</div>
          <div class="s">${esc(t.date || '')}${t.fee ? ' · 手续费 ¥' + t.fee : ''}${t.note ? ' · ' + esc(t.note) : ''}</div></div>
        <div class="gt-amt ${isBuy ? 'buy' : 'sell'}">${isBuy ? '-' : '+'}${yuan(Math.round(amt * 100))}</div>
      </div>`;
    }).join('') : '<div class="empty-mini">还没有黄金买卖记录，点右上角「记一笔」添加</div>';
    $('goldTradeList').querySelectorAll('[data-id]').forEach(el => el.onclick = () => openGoldTradeForm(el.dataset.id));
  }
  function openGoldTradeForm(id) {
    const exist = id ? (ledger.goldTrades || []).find(t => t.id === id) : null;
    const type = exist ? exist.type : 'buy';
    openModal(`<h3>${exist ? '编辑' : '添加'}黄金买卖</h3>
      <div class="seg"><button id="gtBuy" class="${type === 'buy' ? 'active expense' : ''}">买入</button><button id="gtSell" class="${type === 'sell' ? 'active income' : ''}">卖出</button></div>
      <div class="row">
        <div class="field"><label>克数（g）</label><input id="gtGrams" type="number" inputmode="decimal" step="0.001" min="0" value="${exist ? exist.grams : ''}" placeholder="例如：10"></div>
        <div class="field"><label>单价（元/克）</label><input id="gtPrice" type="number" inputmode="decimal" step="0.01" min="0" value="${exist ? exist.price : ((ledger.goldPrice && ledger.goldPrice.perGram) || '')}" placeholder="例如：767.39"></div>
      </div>
      <div class="row">
        <div class="field"><label>手续费（元）</label><input id="gtFee" type="number" inputmode="decimal" step="0.01" min="0" value="${exist ? exist.fee : '0'}"></div>
        <div class="field"><label>日期</label><input id="gtDate" type="date" value="${exist ? exist.date : today()}"></div>
      </div>
      <div class="field"><label>备注（可选）</label><input id="gtNote" value="${esc(exist ? exist.note : '')}" placeholder="例如：银行积存金"></div>
      <div class="calc-box"><span>成交金额</span><b id="gtTotal">¥0.00</b></div>
      <div class="btn-row">${exist ? '<button class="btn danger" id="gtDelete">删除</button>' : ''}
        <button class="btn ghost" id="gtCancel">取消</button><button class="btn" id="gtSave">保存</button></div>`);
    let d = type;
    const seg = () => { $('gtBuy').className = d === 'buy' ? 'active expense' : ''; $('gtSell').className = d === 'sell' ? 'active income' : ''; };
    const calc = () => { const amt = (parseFloat($('gtGrams').value) || 0) * (parseFloat($('gtPrice').value) || 0); $('gtTotal').textContent = '¥' + amt.toFixed(2); };
    $('gtBuy').onclick = () => { d = 'buy'; seg(); };
    $('gtSell').onclick = () => { d = 'sell'; seg(); };
    $('gtGrams').oninput = calc; $('gtPrice').oninput = calc; calc();
    $('gtCancel').onclick = closeModal;
    if (exist) $('gtDelete').onclick = async () => { if (!confirm('确定删除这条黄金记录？')) return; await Store.deleteGoldTrade(id, cfg); closeModal(); toast('已删除'); renderGold(); triggerSync(); };
    $('gtSave').onclick = async () => {
      const grams = parseFloat($('gtGrams').value), price = parseFloat($('gtPrice').value);
      if (!(grams > 0) || !(price > 0)) { toast('请填写有效克数和单价'); return; }
      const data = { type: d, grams, price, fee: parseFloat($('gtFee').value) || 0, date: $('gtDate').value || today(), note: $('gtNote').value };
      if (exist) await Store.updateGoldTrade(id, data, cfg); else await Store.addGoldTrade(data, cfg);
      closeModal(); toast('已保存'); renderGold(); triggerSync();
    };
  }
  $('btnAddGoldTrade').onclick = () => openGoldTradeForm();
  $('btnGoldPriceSave').onclick = async () => {
    const v = parseFloat($('goldPriceInput').value);
    if (!(v > 0)) { toast('请输入有效金价'); return; }
    await Store.setGoldPrice({ perGram: v, manual: true, online: false }, cfg);
    ledger = await Store.getLedger();
    toast('金价已保存'); renderGold(); triggerSync();
  };
  async function doRefreshGoldPrice(silent) {
    const st = $('goldUpdateStatus');
    if (st) st.textContent = '获取中…';
    try {
      const gp = await fetchLiveGoldPrice();
      await Store.setGoldPrice(gp, cfg);
      ledger = await Store.getLedger();
      renderGold();
      if (st) st.textContent = '✓ 已更新';
      if (!silent) toast('金价已更新：¥' + gp.perGram.toFixed(2) + '/克（联网实时）');
      triggerSync();
      return gp;
    } catch (e) {
      if (st) st.textContent = '获取失败';
      if (!silent) toast('联网获取失败：' + (e.message || '请检查网络') + '，可用手动金价');
      return null;
    }
  }
  $('btnGoldRefresh').onclick = () => doRefreshGoldPrice(false);
  $('goldAutoUpdate').onchange = async e => {
    const on = e.target.checked ? '1' : '0';
    await Store.setGoldPrice({ autoUpdate: on }, cfg);
    ledger = await Store.getLedger();
    toast(on ? '已开启：进入黄金页自动更新' : '已关闭自动更新');
  };

  async function renderAssets() {
    ledger = await Store.getLedger();
    const s = Store.summary(ledger);
    $('netWorth').textContent = yuan(s.netWorth);
    $('nwAsset').textContent = yuan(s.totalAsset != null ? s.totalAsset : s.assetTotal);
    $('nwLiability').textContent = yuan(s.liabilityTotal);
    $('nwLend').textContent = yuan(s.lendOpen);
    $('nwBorrow').textContent = yuan(s.borrowOpen);
    const assets = (ledger.accounts || []).filter(a => !a.deleted);
    $('assetList').innerHTML = assets.length ? assets.map(a => `<div class="asset-item" data-id="${a.id}">
      <div class="a-ico">${assetIcons[a.type] || '📌'}</div>
      <div class="a-info"><div class="t">${esc(a.name)}</div><div class="s">${esc(a.note || '')}</div></div>
      <div class="a-amt asset">${yuan(a.balance)}</div><span class="arrow">›</span></div>`).join('') : '<div class="empty-mini">还没有资产，点右上角添加</div>';
    const liabs = (ledger.liabilities || []).filter(a => !a.deleted);
    $('liabilityList').innerHTML = liabs.length ? liabs.map(a => `<div class="asset-item" data-id="${a.id}">
      <div class="a-ico">${liabIcons[a.type] || '📌'}</div>
      <div class="a-info"><div class="t">${esc(a.name)}</div><div class="s">${esc(a.note || '')}</div></div>
      <div class="a-amt debt">${yuan(a.balance)}</div><span class="arrow">›</span></div>`).join('') : '<div class="empty-mini">还没有负债，点右上角添加</div>';
    renderLoans();
    renderGold();
    renderInstallmentsDash(s);
    renderInstallmentList();
    $('assetList').querySelectorAll('[data-id]').forEach(el => el.onclick = () => openAccountForm('asset', el.dataset.id));
    $('liabilityList').querySelectorAll('[data-id]').forEach(el => el.onclick = () => openAccountForm('liability', el.dataset.id));
    // v21.0 资产总览的存钱规划速览卡片（与独立弹框共用同一份计划）
    renderAstSavingsMini(Store.computeSavingsPlan(ledger));
    // v22.0 资产流水卡片：默认折叠不显示，点「显示流水」才展开
    renderAstFlowCard();
  }
  function renderAstFlowCard() {
    const box = $('astFlowBox'), btn = $('btnAstToggleFlows');
    if (!box || !btn) return;
    btn.textContent = astFlowOpen ? '🙈 隐藏流水' : '👁 显示流水';
    box.classList.toggle('hidden', !astFlowOpen);
    if (!astFlowOpen) return;
    const list = (ledger.records || []).filter(r => !r.deleted && isAssetFlow(r))
      .sort((a, b) => String(b.date).localeCompare(String(a.date)) || Date.parse(b.createdAt) - Date.parse(a.createdAt));
    box.innerHTML = list.length ? `<div class="ast-flow-list">${list.map(r => `<div class="pm-row ast-flow-row">
      <span><b>${esc(r.category || '资产流水')}</b>${r.loanName ? '<span class="pm-proj-tag">' + esc(r.loanName) + '</span>' : ''}${r.period ? ' <span class="muted" style="font-size:11px">第' + r.period + '期</span>' : ''}
      <br><span class="muted" style="font-size:11px">${esc(r.date)}${r.note ? ' · ' + esc(r.note) : ''}</span></span>
      <span class="${r.type === 'income' ? 'up' : 'down'}" style="font-weight:700;white-space:nowrap">${r.type === 'income' ? '+' : '−'}${yuan(effAmount(r))}</span>
    </div>`).join('')}</div>` : '<div class="empty-mini">暂无资产流水（分期还款到期自动入账、黄金/借欠款记账后显示）</div>';
  }
  // ================= v20.0 资产负债 / 分期摊还界面（按规格说明书重做布局分类）=================
  let insCurrentLoanId = '';       // 当前查看明细的贷款
  let insYear = '';                // 明细页年份筛选（''=全部）

  function insMoney(n) { return '¥' + Number(n || 0).toLocaleString('zh-CN', { minimumFractionDigits: 2, maximumFractionDigits: 2 }); }

  // —— 当前所有分期未还期月供合计（负债收入比分子）——
  function insMonthlyPay() {
    const loans = (ledger.installments || []).filter(x => !x.deleted);
    let total = 0;
    loans.forEach(loan => {
      const loanY = Object.assign({}, loan, { principal: (loan.principal || 0) / 100, defaultMonthlyPayment: (Number(loan.defaultMonthlyPaymentFen) || 0) / 100 });
      try {
        const rows = window.Amort.buildSchedule(loanY, (ledger.rateHistories || []).filter(r => !r.deleted), (ledger.installmentOverrides || []).filter(o => !o.deleted), { rebase: loan.rebase });
        const plan = rows.filter(r => r.status !== 'paid');
        total += plan.length ? plan.reduce((a, r) => a + r.payment, 0) / plan.length : 0;
      } catch (e) {}
    });
    return total;
  }

  // —— 财务健康诊断（规格第8节：指标解读 + 下钻）——
  function renderInsHealth(s, params, monthlyPay) {
    const box = $('insHealth'); if (!box) return;
    const asset = s.totalAsset != null ? s.totalAsset : s.assetTotal;
    const liab = s.liabilityTotal;
    const ratio = asset > 0 ? liab / asset : 0;
    const dti = params.monthlyIncome > 0 ? monthlyPay / params.monthlyIncome : null;
    const items = [];
    if (asset <= 0) items.push(['warn', '📊', '尚未录入资产，资产负债率无法计算，请先到「科目表 → 资产科目」添加。']);
    else if (ratio > 0.7) items.push(['bad', '⚠️', `资产负债率 ${(ratio*100).toFixed(1)}%，高于 70% 警戒线，杠杆偏高，建议优先偿还高息负债。`]);
    else if (ratio >= 0.6) items.push(['warn', '🏦', `资产负债率 ${(ratio*100).toFixed(1)}%，处于房贷常见 60%~70% 区间，属正常范围。`]);
    else items.push(['good', '✅', `资产负债率 ${(ratio*100).toFixed(1)}%，低于 60%，负债水平健康。`]);
    if (dti == null) items.push(['warn', '💵', '未设置「月税后收入」，负债收入比无法计算，请到总览「⚙ 账本参数」填写。']);
    else if (dti > 0.5) items.push(['bad', '⚠️', `负债收入比 ${dti.toFixed(2)}，超过 1/2，月供压力过大。`]);
    else if (dti > 1/3) items.push(['warn', '💵', `负债收入比 ${dti.toFixed(2)}，高于建议值 1/3，注意现金流。`]);
    else items.push(['good', '✅', `负债收入比 ${dti.toFixed(2)}，低于 1/3，还款压力可控。`]);
    if (s.netWorth < 0) items.push(['bad', '💸', `当前净资产为 ${insMoney(s.netWorth)}（负债大于资产），建议优先偿还高息负债。`]);
    else items.push(['good', '🏦', `当前净资产 ${insMoney(s.netWorth)}，财务状况稳健。`]);
    box.innerHTML = items.map(([lv, ic, tx]) => `<div class="ins-health-item ${lv}"><span class="ih-ic">${ic}</span><span>${esc(tx)}</span></div>`).join('');
    const bad = items.filter(x => x[0] === 'bad').length, warn = items.filter(x => x[0] === 'warn').length;
    if ($('insHealthHint')) $('insHealthHint').textContent = bad ? `（${bad} 项告警）` : warn ? `（${warn} 项提醒）` : '（全部正常）';
  }

  // —— 科目余额速览（规格第8节：可下钻）——
  function renderSubjectQuick(s) {
    const box = $('insSubjectQuick'); if (!box) return;
    const gc = goldCalc();
    const cashBank = (ledger.accounts || []).filter(a => !a.deleted).reduce((a, x) => a + (x.balance || 0), 0) / 100;
    const lendOpen = (ledger.loans || []).filter(l => !l.deleted && l.status === 'open' && l.direction === 'lend').reduce((a, l) => a + (l.amount || 0), 0) / 100;
    const borrowOpen = (ledger.loans || []).filter(l => !l.deleted && l.status === 'open' && l.direction === 'borrow').reduce((a, l) => a + (l.amount || 0), 0) / 100;
    const rows = [
      ['💵', '现金 / 活期 / 投资', cashBank, 'asset', 'asset'],
      ['🥇', '黄金持仓市值', gc.marketValue, 'asset', 'gold'],
      ['🤝', '借出未收', lendOpen, 'asset', 'loan'],
      ['💳', '负债科目合计', s.liabilityTotal, 'debt', 'liability'],
      ['🙋', '借入未还', borrowOpen, 'debt', 'loan']
    ];
    box.innerHTML = rows.map(([ic, k, v, c, sub]) => `<div class="sq-item" data-sub="${sub}"><span class="sq-ic">${ic}</span><span class="sq-k">${k}</span><span class="sq-v ${c}">${insMoney(v)}</span><span class="sq-arrow">›</span></div>`).join('');
    if ($('insSubjectHint')) $('insSubjectHint').textContent = `（${rows.length} 个科目）`;
    box.querySelectorAll('[data-sub]').forEach(el => el.onclick = () => {
      const sub = el.dataset.sub;
      if (sub === 'gold') { atab = 'gold'; syncAssetTabs(); }
      else if (sub === 'loan') { atab = 'loan'; syncAssetTabs(); }
      else { atab = 'subjects'; asub = sub; syncAssetTabs(); }
    });
  }

  // —— 会计恒等式（规格第2节：资产 = 负债 + 净资产）——
  function renderAstEquation(s) {
    const box = $('astEquation'); if (!box) return;
    s = s || Store.summary(ledger);
    const asset = s.totalAsset != null ? s.totalAsset : s.assetTotal;
    const liab = s.liabilityTotal;
    const net = s.netWorth;
    const diff = Math.abs(asset - liab - net);
    const ok = diff <= (ledger.installParams?.tolerance || 0.01) + 0.01;
    box.innerHTML = `<div class="ast-eq-row"><span>总资产</span><b class="asset">${insMoney(asset)}</b></div>
      <div class="ast-eq-row"><span>总负债</span><b class="debt">${insMoney(liab)}</b></div>
      <div class="ast-eq-row eq-total"><span>净资产（资产 − 负债）</span><b>${insMoney(net)}</b></div>
      <div class="ast-eq-check ${ok ? 'ok' : 'bad'}">${ok ? '✓ 恒等式成立：资产 = 负债 + 净资产' : '✗ 恒等式偏差 ' + insMoney(diff) + '，请核对科目余额'}</div>
      <div class="hint" style="margin-top:8px">科目余额由每笔分录汇总得出；分期负债只按剩余本金记账，与摊还计划表对账。</div>`;
  }

  // 仪表盘：六指标 + 健康诊断 + 科目速览（数据来自账本 summary + 分期）
  function renderInstallmentsDash(s) {
    if (!$('insNetWorth')) return;
    s = s || Store.summary(ledger);
    const params = ledger.installParams || Store.defaultInstallParams();
    const asset = s.totalAsset != null ? s.totalAsset : s.assetTotal;
    const monthlyPay = insMonthlyPay();
    $('insNetWorth').textContent = insMoney(s.netWorth);
    $('insAsset').textContent = insMoney(asset);
    $('insLiability').textContent = insMoney(s.liabilityTotal);
    const ratio = asset > 0 ? (s.liabilityTotal / asset) : 0;
    $('insRatio').textContent = asset > 0 ? (ratio * 100).toFixed(1) + '%' : '—';
    $('insDti').textContent = params.monthlyIncome > 0 ? (monthlyPay / params.monthlyIncome).toFixed(2) : '—';
    $('insSurplus').textContent = insMoney((s.income || 0) - (s.expense || 0));
    renderInsHealth(s, params, monthlyPay);
    renderSubjectQuick(s);
    renderAstEquation(s);
  }

  // 分期贷款列表（贷款台账卡片）
  function renderInstallmentList() {
    const loans = (ledger.installments || []).filter(x => !x.deleted);
    const box = $('installmentList');
    if (!box) return;
    if (!loans.length) {
      box.innerHTML = '<div class="empty-mini">还没有分期贷款，点右上「+ 新增贷款」。可先录入示例：70万 / 360期 / 3.6%，第13期降3.3%。</div>';
      return;
    }
    const today = new Date().toISOString().slice(0, 10);
    const soon = new Date(Date.now() + 30 * 86400 * 1000).toISOString().slice(0, 10);
    box.innerHTML = loans.map(loan => {
      const loanY = Object.assign({}, loan, { principal: (loan.principal || 0) / 100, defaultMonthlyPayment: (Number(loan.defaultMonthlyPaymentFen) || 0) / 100 });
      let rows = [];
      try {
        rows = window.Amort.buildSchedule(loanY, (ledger.rateHistories || []).filter(r => !r.deleted), (ledger.installmentOverrides || []).filter(o => !o.deleted), { rebase: loan.rebase });
      } catch (e) { rows = []; }
      const paidRows = rows.filter(r => r.status === 'paid');
      const paidP = paidRows.reduce((a, r) => a + r.principalPart, 0);
      // 剩余本金 = 最后已还期后的剩余；未还款则为原始本金
      const remain = paidRows.length ? paidRows[paidRows.length - 1].remainBalance : (rows.length ? rows[0].beginBalance : (loan.principal || 0) / 100);
      const prog = loan.principal > 0 ? Math.min(100, paidP / ((loan.principal) / 100) * 100) : 0;
      const next = rows.find(r => r.status !== 'paid');
      const overdue = rows.some(r => r.status === 'late');
      // 利率即将变动（30天内生效）：未还期中存在利率起始期且其到期日≤soon
      const rateChangeSoon = rows.some(r => r.status !== 'paid' && r.rateStartPeriod === r.period && r.dueDate <= soon && r.dueDate >= today);
      const badge = overdue ? '<span class="ins-loan-badge ins-badge-late">有逾期</span>'
        : rateChangeSoon ? '<span class="ins-loan-badge ins-badge-rate">利率将变动</span>'
        : '<span class="ins-loan-badge ins-badge-ok">正常</span>';
      const fixed = ((ledger.savingsPlan && ledger.savingsPlan.fixedExpenses) || []).find(x => x.loanId === loan.id);
      const paidInterestBook = paidRows.reduce((a, r) => a + r.interestPart, 0);
      const paidPShow = (loan.paidPrincipalFen ? loan.paidPrincipalFen / 100 : paidP);
      const paidIShow = (loan.paidInterestFen ? loan.paidInterestFen / 100 : paidInterestBook);
      const payTag = loan.paidPrincipalFen || loan.paidInterestFen ? '（手填）' : '（账本）';
      const totalPrice = loan.totalPriceFen != null ? loan.totalPriceFen / 100 : ((loan.principal || 0) / 100 + (loan.downPaymentFen || 0) / 100);
      const monthly = next ? next.payment : (rows.length ? rows[0].payment : 0);
      return `<div class="ins-loan" data-id="${loan.id}">
        <div class="ins-loan-top"><span class="ins-loan-name">🏦 ${esc(loan.name)}</span>${badge}</div>
        ${(loan.totalPriceFen || loan.downPaymentFen) ? `<div class="ins-loan-row"><span>总金额 <b>${insMoney(totalPrice)}</b></span><span>首付款 <b>${insMoney((loan.downPaymentFen || 0) / 100)}</b></span></div>` : ''}
        <div class="ins-loan-row"><span>贷款本金 <b>${insMoney((loan.principal||0)/100)}</b></span><span>剩余本金 <b>${insMoney(remain)}</b></span></div>
        <div class="ins-loan-row"><span>已还本金 <b>${insMoney(paidPShow)}</b></span><span>已还利息 <b>${insMoney(paidIShow)}</b>${payTag}</span></div>
        <div class="ins-loan-row"><span>月供 <b>${insMoney(monthly)}</b>${fixed ? ' · 已入固定支出' : ''}</span><span>下次还款 <b>${next ? next.dueDate : '已结清'}</b></span></div>
        <div class="ins-loan-row"><span>剩余 <b>${rows.filter(r=>r.status!=='paid').length}</b> 期 · ${loan.method==='equal_principal'?'等额本金':'等额本息'}</span><span>政策${loan.policy||'A'} · 详情 ›</span></div>
        <div class="ins-progress"><i style="width:${prog.toFixed(1)}%"></i></div>
        <div class="ins-loan-row"><span>已还进度 ${prog.toFixed(1)}%</span><span>${fixed ? (fixed.manualAmount ? '固定支出(手填) ' + insMoney(fixed.amount) : '固定支出随月供') : '详情 ›'}</span></div>
      </div>`;
    }).join('');
    box.querySelectorAll('[data-id]').forEach(el => el.onclick = () => openInsDetail(el.dataset.id));
  }

  // 新建/编辑贷款表单（v22.0：金额/已还/账单、摊还预览、快捷反推利率、暂停还款；手填数据始终优先）
  function openInstallmentForm(id) {
    const exist = id ? (ledger.installments || []).find(x => x.id === id) : null;
    const A = window.Amort || {};
    const yuan2 = f => (Number(f || 0) / 100).toFixed(2);
    const accOpts = ['<option value="">（不指定）</option>']
      .concat((ledger.accounts || []).filter(a => !a.deleted).map(a => `<option value="${a.id}" ${exist&&exist.payAccountId===a.id?'selected':''}>${esc(a.name)}</option>`)).join('');
    const liabOpts = ['<option value="">L3001（默认房贷本金）</option>']
      .concat((ledger.liabilities || []).filter(a => !a.deleted).map(a => `<option value="${a.id}" ${exist&&exist.liabilityAccountId===a.id?'selected':''}>${esc(a.name)}</option>`)).join('');
    const defPayInit = exist && Number(exist.defaultMonthlyPaymentFen) > 0 ? exist.defaultMonthlyPaymentFen / 100 : 0;
    const totalPInit = exist ? (Number(exist.periods) || 360) : 360;
    // 把历史利率段（含旧版向下填充口径）无损转换为「第 X～Y 期」区间列表，打开即所见、数值不变
    function toRangeRates(raw, n, defPay, firstRatePct, loanStartDate) {
      const src = (raw || []).slice();
      if (!src.length) return [{ startPeriod: 1, endPeriod: n, annualRate: firstRatePct, monthlyPayment: '', note: '' }];
      src.forEach(s => {
        if (s.startPeriod == null && s.effectiveDate && A.addMonths && loanStartDate) {
          const a = String(loanStartDate).slice(0, 7).split('-').map(Number), b = String(s.effectiveDate).slice(0, 7).split('-').map(Number);
          s.startPeriod = Math.max(1, (b[0] - a[0]) * 12 + (b[1] - a[1]) + 1);
        }
      });
      const sorted = src.map(s => Object.assign({}, s, { startPeriod: Math.max(1, Math.round(Number(s.startPeriod) || 1)) }))
        .sort((a, b) => a.startPeriod - b.startPeriod);
      // 已带结束期的显式区间直接保留
      if (sorted.some(s => s.endPeriod != null && s.endPeriod !== '' && Number(s.endPeriod) >= 1)) {
        return sorted.map(s => {
          const sp = s.startPeriod, ep = Math.max(sp, Math.round(Number(s.endPeriod) || n));
          return { startPeriod: sp, endPeriod: ep, annualRate: Number(s.annualRate) || 0,
            monthlyPayment: Number(s.monthlyPayment) > 0 ? Number(s.monthlyPayment) : '', note: s.note || '' };
        });
      }
      // 旧版无结束期（向下填充）：逐期求有效值再合并连续相同区间，结果与旧算法完全一致
      const per = [];
      let curRate = firstRatePct, curPay = defPay > 0 ? defPay : 0;
      for (let k = 1; k <= n; k++) {
        sorted.forEach(s => {
          if (s.startPeriod <= k) {
            if (isFinite(Number(s.annualRate))) curRate = Number(s.annualRate);
            if (Number(s.monthlyPayment) > 0) curPay = Number(s.monthlyPayment);
          }
        });
        per.push({ r: Math.round(curRate * 1000) / 1000, p: curPay > 0 ? curPay : '' });
      }
      const out = [];
      for (let k = 1; k <= n; k++) {
        const last = out[out.length - 1];
        if (last && last.annualRate === per[k - 1].r && last.monthlyPayment === per[k - 1].p) last.endPeriod = k;
        else out.push({ startPeriod: k, endPeriod: k, annualRate: per[k - 1].r, monthlyPayment: per[k - 1].p, note: '' });
      }
      return out;
    }
    const histRates = exist ? (ledger.rateHistories || []).filter(r => !r.deleted && r.loanId === id).map(r => ({ startPeriod: r.startPeriod, endPeriod: r.endPeriod, annualRate: Math.round(r.annualRate * 1000000) / 10000, monthlyPayment: Number(r.monthlyPayment) > 0 ? r.monthlyPayment : '', note: r.note || '' }))
      : (exist && Array.isArray(exist.rateSegments) ? exist.rateSegments.map(s => ({ startPeriod: s.startPeriod, endPeriod: s.endPeriod, effectiveDate: s.effectiveDate, annualRate: Math.round(Number(s.annualRate || 0) * 1000000) / 10000, monthlyPayment: Number(s.monthlyPayment) > 0 ? s.monthlyPayment : '', note: s.note || '' })) : []);
    const rates = toRangeRates(histRates, totalPInit, defPayInit, 3.6, exist ? exist.startDate : (new Date().toISOString().slice(0, 10)));
    const suspends = exist && Array.isArray(exist.suspendEvents) ? exist.suspendEvents.map(e => Object.assign({}, e)) : [];
    const defTotal = exist ? (exist.totalPriceFen ? yuan2(exist.totalPriceFen) : ((exist.principal || 0) / 100 + (exist.downPaymentFen || 0) / 100).toFixed(2)) : '';
    openModal(`<h3>${exist ? '编辑' : '新增'}分期贷款</h3>
      <div class="hint">月供、利率与摊还预览仅为<b>辅助计算与快捷填充</b>，所有金额、期数与利率<b>以你手动填写的数据为准</b>；房贷等贷款保存后自动计入存钱计划每月固定支出（可手改金额）。</div>
      <div class="ins-sec-t">📌 基础信息</div>
      <div class="ins-form-row">
        <div class="field"><label>贷款名称</label><input id="ifName" value="${esc(exist?exist.name:'')}" placeholder="例如：示例房贷"></div>
        <div class="field"><label>贷款类型</label><select id="ifType">${['房贷','车贷','消费贷','信用卡分期'].map(t=>`<option value="${t}" ${exist&&exist.type===t?'selected':''}>${t}</option>`).join('')}</select></div>
      </div>
      <div class="ins-form-row">
        <div class="field"><label>放款日</label><input id="ifStart" type="date" value="${exist?exist.startDate:today()}"></div>
        <div class="field"><label>总期数（月）</label><input id="ifPeriods" type="number" min="1" value="${exist?exist.periods:360}"></div>
      </div>
      <details class="ins-fold"><summary>🧩 分期场景与费用（消费分期 / 借款 · 手续费）</summary>
        <div class="hint">消费分期：登记后<b>不立即记支出</b>，到每个还款日才生成当月账单；现金借款：放款时<b>资产与负债同时增加</b>，还款时逐期冲减负债与利息。所有自动估算仅为辅助，以你手填金额为准。</div>
        <div class="ins-form-row">
          <div class="field"><label>业务类型</label><select id="ifLoanKind">
            <option value="consumption" ${!exist||exist.loanKind!=='borrow'?'selected':''}>消费分期（信用卡/花呗/商品）</option>
            <option value="borrow" ${exist&&exist.loanKind==='borrow'?'selected':''}>现金借款（放款入账）</option>
          </select></div>
          <div class="field"><label>费用录入方式</label><select id="ifFeeMode">
            <option value="rate" ${!exist||exist.feeMode==='rate'?'selected':''}>按年利率（默认）</option>
            <option value="per_period_fee" ${exist&&exist.feeMode==='per_period_fee'?'selected':''}>每期手续费（元）</option>
            <option value="total_interest" ${exist&&exist.feeMode==='total_interest'?'selected':''}>总利息 / 总手续费（元）</option>
          </select></div>
        </div>
        <div id="ifFeeInputBox" class="hidden">
          <div class="field"><label id="ifFeeLabel">费用金额（元）</label><input id="ifFeeValue" type="number" inputmode="decimal" step="0.01" value="${exist&&exist.feeValueFen?yuan2(exist.feeValueFen):''}" placeholder="填后自动估算月供，仍可手改"></div>
          <div class="hint" id="ifFeeHint"></div>
        </div>
        <div class="field"><label>首期还款日（选填，用于还款提醒）</label><input id="ifFirstDueDate" type="date" value="${esc(exist&&exist.firstDueDate?exist.firstDueDate:'')}"></div>
      </details>
      <div class="ins-sec-t">💰 金额与已还信息（手填优先）</div>
      <div class="ins-form-row">
        <div class="field"><label>贷款总金额 / 资产总价（元）</label><input id="ifTotalPrice" type="number" inputmode="decimal" step="0.01" value="${defTotal}" placeholder="如房屋总价 1400000"></div>
        <div class="field"><label>首付款金额（元）</label><input id="ifDownPayment" type="number" inputmode="decimal" step="0.01" value="${exist&&exist.downPaymentFen?yuan2(exist.downPaymentFen):''}" placeholder="如 400000"></div>
      </div>
      <div class="ins-form-row">
        <div class="field"><label>贷款本金（元）<small id="ifPrincipalTag" class="muted"></small></label><input id="ifPrincipal" type="number" inputmode="decimal" step="0.01" value="${exist?(exist.principal/100).toFixed(2):''}" placeholder="总价−首付，也可直接手填"></div>
        <div class="field"><label>已归还本金总额（元）</label><input id="ifPaidPrincipal" type="number" inputmode="decimal" step="0.01" value="${exist&&exist.paidPrincipalFen?yuan2(exist.paidPrincipalFen):''}" placeholder="手填实际已还本金"></div>
      </div>
      <div class="ins-form-row">
        <div class="field"><label>已归还利息总额（元）</label><input id="ifPaidInterest" type="number" inputmode="decimal" step="0.01" value="${exist&&exist.paidInterestFen?yuan2(exist.paidInterestFen):''}" placeholder="手填实际已还利息"></div>
        <div class="field"><label>已还期数（选填）</label><input id="ifPaidPeriods" type="number" min="0" value="${exist&&exist.paidPeriods?exist.paidPeriods:''}" placeholder="如已还 12 期"></div>
      </div>
      <div class="ins-form-row">
        <div class="field"><label>每月账单 · 还款本金（元）</label><input id="ifBillPrincipal" type="number" inputmode="decimal" step="0.01" value="${exist&&exist.lastBillPrincipalFen?yuan2(exist.lastBillPrincipalFen):''}" placeholder="如 3200"></div>
        <div class="field"><label>每月账单 · 还款利息（元）</label><input id="ifBillInterest" type="number" inputmode="decimal" step="0.01" value="${exist&&exist.lastBillInterestFen?yuan2(exist.lastBillInterestFen):''}" placeholder="如 3161.94"></div>
      </div>
      <div class="ins-form-row">
        <div class="field"><label>默认月供成本（元，选填）</label><input id="ifDefaultPayment" type="number" inputmode="decimal" step="0.01" value="${exist&&exist.defaultMonthlyPaymentFen?yuan2(exist.defaultMonthlyPaymentFen):''}" placeholder="留空按还款方式自动算；填了则各期固定按此月供"></div>
        <div class="field"><label>&nbsp;</label><div class="muted" style="font-size:11px;line-height:1.45;padding-top:4px">设置后默认全期按此固定月供递推，可在下方「利率与月供区间」给<b>指定第几期～第几期</b>单独改利率或月供，区间外自动恢复此默认月供</div></div>
      </div>
      <div id="ifBillHint" class="muted" style="font-size:11px;margin:-4px 0 6px"></div>
      <label class="mi-pm-toggle" style="display:flex;padding:7px 10px;border:1px solid var(--line);border-radius:8px">
        <input type="checkbox" id="ifIncludePlan" ${!exist||exist.includeInSavingsPlan!==false?'checked':''}> 自动计入存钱计划每月固定支出（月供金额，可手改覆盖）
      </label>
      <div class="ins-sec-t">⚙️ 还款参数</div>
      <div class="ins-form-row">
        <div class="field"><label>还款方式</label><select id="ifMethod"><option value="equal_payment" ${!exist||exist.method==='equal_payment'?'selected':''}>等额本息</option><option value="equal_principal" ${exist&&exist.method==='equal_principal'?'selected':''}>等额本金</option></select></div>
        <div class="field"><label>首期年利率（%）</label><input id="ifRate" type="number" step="0.001" value="${rates[0].annualRate}" placeholder="如 3.6"></div>
      </div>
      <div class="ins-form-row">
        <div class="field"><label>计息基准（按天分段用）</label><select id="ifBasis"><option value="360" ${!exist||exist.dayCountBasis!==365?'selected':''}>360 天（银行常用）</option><option value="365" ${exist&&exist.dayCountBasis===365?'selected':''}>365 天</option></select></div>
        <div class="field"><label>利率政策</label><select id="ifPolicy"><option value="A" ${!exist||exist.policy==='A'?'selected':''}>A 不追溯</option><option value="B" ${exist&&exist.policy==='B'?'selected':''}>B 追溯重算</option></select></div>
      </div>
      <div class="field"><label>重算基准</label><select id="ifRebase"><option value="keep_term" ${!exist||exist.rebase==='keep_term'?'selected':''}>保持期数不变（重算月供）</option><option value="keep_payment" ${exist&&exist.rebase==='keep_payment'?'selected':''}>保持月供不变（缩短期数）</option></select></div>
      <div class="ins-form-row">
        <div class="field"><label>关联负债科目</label><select id="ifLiab">${liabOpts}</select></div>
        <div class="field"><label>还款账户（自动扣款）</label><select id="ifPayAccount">${accOpts}</select></div>
      </div>
      <div class="field"><label>📊 利率与月供区间（自定义「第几期～第几期」统一生效）</label>
        <div class="hint" style="margin:2px 0 8px">每一行只管<b>从第几期到第几期</b>：区间内所有月份统一用这行的利率和月供成本，<b>区间外自动恢复</b>默认月供或还款方式公式，不用一期期单独填。<br>月供成本留空＝用上方「默认月供成本」，默认也空＝按还款方式自动算；若两行区间重叠，以列表中<b>靠后的一行</b>为准。</div>
        <div class="ins-range-quick">
          <div class="irq-title">⚡ 快捷设置某段期数（自动切分已有区间，不重叠）</div>
          <div class="irq-grid">
            <label>从第<input type="number" id="qrStart" min="1" value="1">期</label>
            <label>到第<input type="number" id="qrEnd" min="1" value="12">期</label>
            <label>年利率<input type="number" id="qrRate" step="0.001" value="3.6">%</label>
            <label>月供<input type="number" id="qrPay" inputmode="decimal" step="0.01" placeholder="留空用默认"></label>
          </div>
          <button type="button" class="btn small irq-btn" id="qrApply">一键应用到这个区间</button>
        </div>
        <div id="ifRates" class="ins-range-list"></div>
        <div style="display:flex;gap:8px;flex-wrap:wrap;margin-top:8px">
          <button type="button" class="btn ghost small" id="ifAddRate">+ 加一行区间</button>
          <button type="button" class="btn ghost small" id="ifRateByYear" title="把 1 到总期数按每 12 期一段切开，方便逐年改利率或月供">📅 按整年自动分段（每12期一段）</button>
        </div>
      </div>
      <details class="ins-fold" open><summary>⚡ 按本期账单反推利率（辅助 · 一次算清）</summary>
        <div class="hint">把你手上的<b>剩余本金 + 本月账单还款本金 / 还款利息 + 月供合计</b>填进来一起算：月利率 = 本月账单利息 ÷ 剩余本金，<b>年利率 = 月利率 × 12</b>（绝不用贷款总金额作分母）。「月供合计」自动＝还款本金＋还款利息，也可直接手填；三项数据任意两项可补出第三项并互相校验。算出后点「填入首期年利率」，之后仍可手改。</div>
        <div class="ins-form-row">
          <div class="field"><label>剩余本金（元）</label><input id="rcPrevBalance" type="number" inputmode="decimal" step="0.01" placeholder="本期计息基数，如 1000000"></div>
          <div class="field"><label>月供合计（元）</label><input id="rcPayment" type="number" inputmode="decimal" step="0.01" placeholder="自动＝本金＋利息，也可手填"></div>
        </div>
        <div class="ins-form-row">
          <div class="field"><label>本月账单还款本金（元）</label><input id="rcBillPrincipal" type="number" inputmode="decimal" step="0.01" placeholder="如 3200"></div>
          <div class="field"><label>本月账单还款利息（元）</label><input id="rcBillInterest" type="number" inputmode="decimal" step="0.01" placeholder="如 3161.94"></div>
        </div>
        <div class="field"><label>剩余期数（选填，仅作等额本息交叉验证）</label><input id="rcPeriods" type="number" min="1" placeholder="留空则用上方总期数"></div>
        <div class="ins-calc-result" id="rcResult">填入剩余本金 + 本月账单的本金/利息（或月供合计）后自动反推</div>
        <button type="button" class="btn ghost small" id="rcApply" disabled>填入首期年利率</button>
      </details>
      <details class="ins-fold"><summary>⏸ 暂停还款（仅付 0.01 元）设置</summary>
        <div class="hint">口径 A 停息挂账（不计息、本金不变）/ B 照计挂账（负摊还，利息滚入本金，恢复后月供上涨）/ C 照计欠息（本金不变、差额挂账，恢复后补欠息）。利率中途变化按「期限不变、月供重算」。</div>
        <div id="ifSuspends"></div><button type="button" class="btn ghost small" id="ifAddSuspend" style="margin-top:6px">+ 加一段暂停期</button>
      </details>
      <div class="ins-preview">
        <div class="ins-sec-t">📊 摊还预览（辅助，随输入实时刷新）</div>
        <div id="ifPreviewSummary" class="ins-pv-sum"></div>
        <div id="ifPreviewTable"></div>
        <button type="button" class="link-btn" id="ifPreviewToggle" style="margin-top:6px">展开全部期数</button>
      </div>
      <div class="btn-row">${exist?'<button class="btn danger" id="ifDelete">删除</button>':''}
        <button class="btn ghost" id="ifCancel">取消</button><button class="btn" id="ifSave">保存</button></div>`);
    // —— 总价/首付联动本金，但用户手改本金后不再覆盖 ——
    let principalManual = false;
    const syncPrincipal = () => {
      if (principalManual) return;
      const tp = parseFloat($('ifTotalPrice').value), dp = parseFloat($('ifDownPayment').value) || 0;
      if (isFinite(tp) && tp > 0) {
        const p = Math.round((tp - dp) * 100) / 100;
        if (p > 0) { $('ifPrincipal').value = p.toFixed(2); $('ifPrincipalTag').textContent = '（总价−首付自动）'; }
      }
    };
    ['ifTotalPrice', 'ifDownPayment'].forEach(k => $(k).addEventListener('input', syncPrincipal));
    $('ifPrincipal').addEventListener('input', () => { principalManual = true; $('ifPrincipalTag').textContent = '（手动填写）'; });
    // —— v24.0 费用录入方式：每期手续费 / 总利息 → 辅助估算默认月供（手填优先不覆盖） ——
    const syncFeeMode = () => {
      const mode = $('ifFeeMode').value;
      $('ifFeeInputBox').classList.toggle('hidden', mode === 'rate');
      if (mode === 'rate') { $('ifFeeHint').textContent = ''; return; }
      const val = parseFloat($('ifFeeValue').value) || 0;
      const P = parseFloat($('ifPrincipal').value) || 0;
      const n = Math.max(1, Math.round(Number($('ifPeriods').value) || 1));
      const per = mode === 'per_period_fee' ? val : val / n;
      const est = P > 0 ? P / n + per : 0;
      $('ifFeeLabel').textContent = mode === 'per_period_fee' ? '每期手续费（元）' : '总利息 / 总手续费（元）';
      $('ifFeeHint').textContent = P > 0
        ? `估算月供 ≈ ${est.toFixed(2)} 元（本金 ${(P / n).toFixed(2)} + 每期费用 ${per.toFixed(2)}），仅作辅助填入`
        : '填写贷款本金后自动估算月供';
      if (est > 0 && !$('ifDefaultPayment').value) $('ifDefaultPayment').value = est.toFixed(2);
    };
    ['ifFeeMode', 'ifFeeValue', 'ifPrincipal', 'ifPeriods'].forEach(k => $(k).addEventListener('input', syncFeeMode));
    // —— 期数区间编辑（第 X～Y 期整段生效，区间外恢复默认） ——
    const curTotalPeriods = () => Math.max(1, Math.round(Number($('ifPeriods').value) || 1));
    const curDefaultPay = () => parseFloat($('ifDefaultPayment').value) || 0;
    const segSpanText = r => {
      const s = Math.max(1, parseInt(r.startPeriod) || 1), e = Math.max(s, parseInt(r.endPeriod) || s);
      const sd = $('ifStart').value || today();
      const m1 = A.addMonths ? A.addMonths(sd, s).slice(0, 7) : '', m2 = A.addMonths ? A.addMonths(sd, e).slice(0, 7) : '';
      return `共 ${e - s + 1} 期${m1 && m2 ? ' · 还款月 ' + m1 + '～' + m2 : ''}`;
    };
    function updateSpanLabels() {
      $('ifRates').querySelectorAll('[data-span-label]').forEach(el => {
        const r = rates[+el.dataset.spanLabel]; if (r) el.textContent = segSpanText(r);
      });
    }
    function syncFirstRateFromSegments() {
      const first = rates.find(r => (parseInt(r.startPeriod) || 1) <= 1 && (parseInt(r.endPeriod) || 0) >= 1);
      if (first && document.activeElement !== $('ifRate')) $('ifRate').value = first.annualRate;
    }
    function paintRates() {
      const box = $('ifRates');
      box.innerHTML = rates.length ? rates.map((r, i) => `<div class="ins-range-row">
        <div class="irr-span">
          <div class="irr-inputs"><span>第</span><input type="number" min="1" aria-label="起始期" value="${r.startPeriod}" data-i="${i}" class="irStart"><span>～</span><input type="number" min="1" aria-label="结束期" value="${r.endPeriod}" data-i="${i}" class="irEnd"><span>期</span></div>
          <div class="irr-sub muted" data-span-label="${i}">${esc(segSpanText(r))}</div>
        </div>
        <div class="irr-cell"><label>年利率 %</label><input type="number" step="0.001" value="${r.annualRate}" data-i="${i}" class="irRate"></div>
        <div class="irr-cell"><label>月供成本(元)</label><input type="number" inputmode="decimal" step="0.01" value="${r.monthlyPayment != null ? r.monthlyPayment : ''}" placeholder="留空用默认" data-i="${i}" class="irPay"></div>
        <div class="irr-cell irr-note"><label>备注(选填)</label><input value="${esc(r.note || '')}" placeholder="如 优惠期" data-i="${i}" class="irNote"></div>
        <div class="irr-ops">
          <button type="button" class="btn ghost small" data-ir-split="${i}" title="把本段从中间平分成两段">拆分</button>
          <button type="button" class="btn ghost small" data-ir-del="${i}" title="删除本段区间">删除</button>
        </div>
      </div>`).join('') : '<div class="muted" style="font-size:12px;padding:4px 0">当前没有区间行，保存时将自动按「首期年利率」生成 1～总期数 的默认区间。</div>';
      box.querySelectorAll('.irStart').forEach(el => el.oninput = () => { const r = rates[+el.dataset.i]; r.startPeriod = Math.max(1, parseInt(el.value) || 1); updateSpanLabels(); syncFirstRateFromSegments(); refreshPreview(); });
      box.querySelectorAll('.irEnd').forEach(el => el.oninput = () => { const r = rates[+el.dataset.i]; r.endPeriod = Math.max(1, parseInt(el.value) || 1); updateSpanLabels(); syncFirstRateFromSegments(); refreshPreview(); });
      box.querySelectorAll('.irRate').forEach(el => el.oninput = () => {
        rates[+el.dataset.i].annualRate = parseFloat(el.value) || 0;
        syncFirstRateFromSegments();
        refreshPreview();
      });
      box.querySelectorAll('.irPay').forEach(el => el.oninput = () => {
        rates[+el.dataset.i].monthlyPayment = el.value === '' ? '' : (parseFloat(el.value) || 0);
        refreshPreview();
      });
      box.querySelectorAll('.irNote').forEach(el => el.oninput = () => rates[+el.dataset.i].note = el.value);
      box.querySelectorAll('[data-ir-split]').forEach(b => b.onclick = () => {
        const i = +b.dataset.irSplit, r = rates[i];
        const s = parseInt(r.startPeriod) || 1, e = parseInt(r.endPeriod) || s;
        if (e <= s) { toast('只有 1 期的区间无法再拆分，请直接改起止期'); return; }
        const mid = s + Math.floor((e - s) / 2);
        const right = Object.assign({}, r, { startPeriod: mid + 1, endPeriod: e });
        r.endPeriod = mid;
        rates.splice(i + 1, 0, right);
        paintRates(); refreshPreview();
      });
      box.querySelectorAll('[data-ir-del]').forEach(b => b.onclick = () => {
        rates.splice(+b.dataset.irDel, 1);
        paintRates(); refreshPreview();
      });
    }
    // 解析当前区间设置下第 k 期的有效 (年利率%, 月供成本元或空)，用于「按整年分段」保持金额不变
    function effectiveAtPeriod(k, defPay) {
      const sList = rates.slice().sort((a, b) => (parseInt(a.startPeriod) || 1) - (parseInt(b.startPeriod) || 1));
      let rate = sList.length ? (Number(sList[0].annualRate) || 0) : (parseFloat($('ifRate').value) || 0);
      const cover = sList.filter(r => (parseInt(r.startPeriod) || 1) <= k && k <= (parseInt(r.endPeriod) || 0));
      const m = cover.length ? cover[cover.length - 1] : null;
      if (m) { if (m.annualRate !== '' && m.annualRate != null) rate = Number(m.annualRate) || 0; }
      else { for (let i = 0; i < sList.length; i++) if ((parseInt(sList[i].startPeriod) || 1) <= k) rate = Number(sList[i].annualRate) || 0; }
      const pay = m && Number(m.monthlyPayment) > 0 ? Number(m.monthlyPayment) : (defPay > 0 ? defPay : '');
      return { r: rate, p: pay };
    }
    paintRates();
    $('ifRate').addEventListener('input', () => {
      const v = parseFloat($('ifRate').value) || 0;
      const first = rates.find(r => (parseInt(r.startPeriod) || 1) <= 1 && (parseInt(r.endPeriod) || 0) >= 1);
      if (first) first.annualRate = v; else rates.unshift({ startPeriod: 1, endPeriod: curTotalPeriods(), annualRate: v, monthlyPayment: '', note: '' });
      paintRates(); refreshPreview();
    });
    $('ifAddRate').onclick = () => {
      const n = curTotalPeriods(), lastRate = rates.length ? rates[rates.length - 1].annualRate : (parseFloat($('ifRate').value) || 3.6);
      const maxEnd = rates.reduce((m, r) => Math.max(m, parseInt(r.endPeriod) || 0), 0);
      const seg = maxEnd < n ? { startPeriod: maxEnd + 1, endPeriod: n, annualRate: lastRate, monthlyPayment: '', note: '' }
        : { startPeriod: Math.max(1, n - 11), endPeriod: n, annualRate: lastRate, monthlyPayment: '', note: '' };
      rates.push(seg); paintRates(); refreshPreview();
      toast(`已加一行「第 ${seg.startPeriod}～${seg.endPeriod} 期」，可直接改起止期、利率或月供`);
    };
    // 快捷框利率默认跟随首段当前利率；改起始期时自动带出该期所在区间的利率，避免误覆盖
    if ($('qrRate')) $('qrRate').value = rates.length ? rates[0].annualRate : 3.6;
    $('qrStart').addEventListener('change', () => {
      const qs = parseInt($('qrStart').value) || 1;
      const hit = rates.find(r => (parseInt(r.startPeriod) || 1) <= qs && qs <= (parseInt(r.endPeriod) || 0));
      if (hit) $('qrRate').value = hit.annualRate;
    });
    // 快捷一键应用：自动切开重叠区间，把 [qs, qe] 精确替换为新设置
    $('qrApply').onclick = () => {
      const n = curTotalPeriods();
      const qs = parseInt($('qrStart').value), qeRaw = parseInt($('qrEnd').value);
      if (!(qs >= 1) || !(qeRaw >= qs)) { toast('请填写有效的起止期数（开始期 ≥ 1，结束期 ≥ 开始期）'); return; }
      const qe = Math.min(qeRaw, n);
      const rateVal = $('qrRate').value === '' ? (parseFloat($('ifRate').value) || 0) : (parseFloat($('qrRate').value) || 0);
      const payVal = $('qrPay').value === '' ? '' : (parseFloat($('qrPay').value) || 0);
      const next = [];
      rates.forEach(r => {
        const s = Math.max(1, parseInt(r.startPeriod) || 1), e = Math.max(s, parseInt(r.endPeriod) || s);
        if (e < qs || s > qe) { next.push(Object.assign({}, r, { startPeriod: s, endPeriod: e })); return; }
        if (s < qs) next.push(Object.assign({}, r, { startPeriod: s, endPeriod: qs - 1 }));
        if (e > qe) next.push(Object.assign({}, r, { startPeriod: qe + 1, endPeriod: e }));
      });
      next.push({ startPeriod: qs, endPeriod: qe, annualRate: rateVal, monthlyPayment: payVal, note: '' });
      next.sort((a, b) => a.startPeriod - b.startPeriod || a.endPeriod - b.endPeriod);
      // 相邻且利率/月供/备注完全一致的可合并，保持列表清爽
      const merged = [];
      next.forEach(r => {
        const last = merged[merged.length - 1];
        if (last && last.endPeriod + 1 >= r.startPeriod && last.annualRate === r.annualRate && last.monthlyPayment === r.monthlyPayment && (last.note || '') === (r.note || '')) {
          last.endPeriod = Math.max(last.endPeriod, r.endPeriod);
        } else merged.push(r);
      });
      rates.splice(0, rates.length, ...merged);
      $('qrRate').value = rateVal;
      paintRates(); syncFirstRateFromSegments(); refreshPreview();
      toast(`已应用到第 ${qs}～${qe} 期（共 ${qe - qs + 1} 期），后面各期已按新余额自动重算${qeRaw > n ? `（已按总期数 ${n} 封顶）` : ''}`);
    };
    // 按整年分段（每 12 期一段），保留各段原有的有效利率与月供成本
    $('ifRateByYear').onclick = () => {
      const n = curTotalPeriods(), defPay = curDefaultPay(), out = [];
      for (let ys = 1; ys <= n; ys += 12) {
        const ye = Math.min(n, ys + 11), block = [];
        for (let k = ys; k <= ye; k++) {
          const eff = effectiveAtPeriod(k, defPay);
          const row = { startPeriod: k, endPeriod: k, annualRate: eff.r, monthlyPayment: eff.p, note: '' };
          const last = block[block.length - 1];
          if (last && last.endPeriod === k - 1 && last.annualRate === row.annualRate && last.monthlyPayment === row.monthlyPayment) last.endPeriod = k;
          else block.push(row);
        }
        out.push(...block);
      }
      rates.splice(0, rates.length, ...out);
      paintRates(); refreshPreview();
      toast(`已按整年分成 ${out.length} 个区间，可直接改每一段的年利率或月供成本`);
    };
    $('ifPeriods').addEventListener('change', () => {
      const n = curTotalPeriods();
      for (let i = rates.length - 1; i >= 0; i--) {
        let s = parseInt(rates[i].startPeriod) || 1, e = parseInt(rates[i].endPeriod) || s;
        if (s > n) { rates.splice(i, 1); continue; }
        e = Math.min(e, n);
        rates[i].startPeriod = s; rates[i].endPeriod = e;
      }
      paintRates(); refreshPreview();
    });
    $('ifStart').addEventListener('change', () => { updateSpanLabels(); refreshPreview(); });
    // —— 暂停还款事件编辑 ——
    function paintSuspends() {
      const box = $('ifSuspends');
      box.innerHTML = suspends.length ? suspends.map((e, i) => `<div class="ins-rate-seg">
        <div><label>起始期</label><input type="number" min="1" value="${e.startPeriod}" data-i="${i}" class="isStart"></div>
        <div><label>结束期</label><input type="number" min="1" value="${e.endPeriod}" data-i="${i}" class="isEnd"></div>
        <div><label>每期仅付(元)</label><input type="number" step="0.01" min="0" value="${e.fixedAmount}" data-i="${i}" class="isFix"></div>
        <div><label>利息口径</label><select data-i="${i}" class="isPolicy">
          <option value="FREEZE" ${e.ratePolicy==='FREEZE'?'selected':''}>A 停息挂账</option>
          <option value="ACCRUE" ${e.ratePolicy==='ACCRUE'?'selected':''}>B 照计挂账(负摊还)</option>
          <option value="ARREARS" ${e.ratePolicy==='ARREARS'?'selected':''}>C 照计欠息</option>
        </select></div>
        <button type="button" class="btn ghost small" data-is-del="${i}">移除</button>
      </div>`).join('') : '<div class="muted" style="font-size:12px">未设置暂停还款期</div>';
      box.querySelectorAll('.isStart').forEach(el => el.oninput = () => { suspends[+el.dataset.i].startPeriod = Math.max(1, parseInt(el.value) || 1); refreshPreview(); });
      box.querySelectorAll('.isEnd').forEach(el => el.oninput = () => { suspends[+el.dataset.i].endPeriod = Math.max(1, parseInt(el.value) || 1); refreshPreview(); });
      box.querySelectorAll('.isFix').forEach(el => el.oninput = () => { suspends[+el.dataset.i].fixedAmount = Math.max(0, parseFloat(el.value) || 0); refreshPreview(); });
      box.querySelectorAll('.isPolicy').forEach(el => el.onchange = () => { suspends[+el.dataset.i].ratePolicy = el.value; refreshPreview(); });
      box.querySelectorAll('[data-is-del]').forEach(el => el.onclick = () => { suspends.splice(+el.dataset.isDel, 1); paintSuspends(); refreshPreview(); });
    }
    paintSuspends();
    $('ifAddSuspend').onclick = () => { suspends.push({ type: 'SUSPEND', startPeriod: 1, endPeriod: 1, fixedAmount: 0.01, ratePolicy: 'FREEZE' }); paintSuspends(); refreshPreview(); };
    // —— 汇总表单数据（单位为元） ——
    function collectForm() {
      const startDate = $('ifStart').value || today();
      const totalP = Math.max(1, Math.round(Number($('ifPeriods').value) || 1));
      const rateSegments = rates.filter(r => Number(r.startPeriod) >= 1).map(r => {
        const sp = Math.max(1, Math.round(Number(r.startPeriod)));
        const ep = Math.max(sp, Math.round(Number(r.endPeriod) || sp));
        return {
          startPeriod: sp, endPeriod: ep,
          effectiveDate: A.addMonths ? A.addMonths(startDate, sp - 1) : startDate,
          annualRate: (Number(r.annualRate) || 0) / 100,
          monthlyPayment: Number(r.monthlyPayment) > 0 ? Number(r.monthlyPayment) : 0,
          note: r.note || ''
        };
      }).sort((a, b) => a.startPeriod - b.startPeriod);
      if (!rateSegments.length) rateSegments.push({ startPeriod: 1, endPeriod: totalP, effectiveDate: startDate, annualRate: (parseFloat($('ifRate').value) || 0) / 100, monthlyPayment: 0, note: '' });
      return {
        name: $('ifName').value.trim(), type: $('ifType').value,
        defaultMonthlyPayment: parseFloat($('ifDefaultPayment').value) || 0,
        totalPrice: parseFloat($('ifTotalPrice').value) || 0, downPayment: parseFloat($('ifDownPayment').value) || 0,
        principal: parseFloat($('ifPrincipal').value) || 0,
        paidPrincipal: parseFloat($('ifPaidPrincipal').value) || 0, paidInterest: parseFloat($('ifPaidInterest').value) || 0,
        paidPeriods: Math.max(0, Math.round(Number($('ifPaidPeriods').value) || 0)),
        lastBillPrincipal: parseFloat($('ifBillPrincipal').value) || 0, lastBillInterest: parseFloat($('ifBillInterest').value) || 0,
        startDate, periods: Math.max(1, Math.round(Number($('ifPeriods').value) || 1)),
        method: $('ifMethod').value, dayCountBasis: Number($('ifBasis').value) === 365 ? 365 : 360,
        policy: $('ifPolicy').value, rebase: $('ifRebase').value,
        liabilityAccountId: $('ifLiab').value, payAccountId: $('ifPayAccount').value,
        loanKind: $('ifLoanKind').value, feeMode: $('ifFeeMode').value,
        feeValue: parseFloat($('ifFeeValue').value) || 0,
        firstDueDate: $('ifFirstDueDate').value || '',
        includeInSavingsPlan: $('ifIncludePlan') ? $('ifIncludePlan').checked : true,
        rateSegments, suspendEvents: suspends.map(e => Object.assign({}, e)), note: ''
      };
    }
    // —— 实时摊还预览 ——
    let previewAll = false;
    const insM = x => '¥' + Number(x || 0).toLocaleString('zh-CN', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
    function refreshPreview() {
      if (!A || !A.previewLoan) return;
      const d = collectForm();
      if (!(d.principal > 0) || d.periods < 1) {
        $('ifPreviewSummary').innerHTML = '<div class="muted" style="font-size:12px">填写贷款本金后显示摊还预览</div>';
        $('ifPreviewTable').innerHTML = ''; return;
      }
      const pv = A.previewLoan(Object.assign({}, d, { totalPeriods: d.periods }), d.rateSegments, d.suspendEvents, {});
      $('ifPreviewSummary').innerHTML = `<div class="ins-pv-grid">
        <div><div class="k">首期月供</div><div class="v">${insM(pv.firstPayment)}</div></div>
        <div><div class="k">末期月供</div><div class="v">${insM(pv.lastPayment)}</div></div>
        <div><div class="k">总利息</div><div class="v">${insM(pv.totalInterest)}</div></div>
        <div><div class="k">总还款</div><div class="v">${insM(pv.totalPayment)}</div></div>
      </div>`;
      // 默认只显示接下来 3 期（已有贷款从已还期数之后起，新建从第 1 期起），如需更多点「展开全部」
      const startIdx = Math.min(Math.max(0, d.paidPeriods || 0), Math.max(0, pv.rows.length - 1));
      const show = previewAll ? pv.rows : pv.rows.slice(startIdx, startIdx + 3);
      $('ifPreviewTable').innerHTML = `<div class="ins-pv-scroll"><table class="ins-pv-tbl">
        <thead><tr><th>期</th><th>应还日</th><th>月供</th><th>本金</th><th>利息</th><th>剩余本金</th></tr></thead>
        <tbody>${show.map(r => `<tr${r.suspend ? ' class="pv-suspend"' : ''}><td>${r.period}${r.suspend ? ' ⏸' : ''}</td><td>${esc(r.dueDate)}</td><td>${insM(r.payment)}</td><td>${insM(r.principal)}</td><td>${insM(r.interest)}</td><td>${insM(r.balance)}</td></tr>`).join('')}</tbody>
      </table></div>`;
      $('ifPreviewToggle').textContent = previewAll ? '仅看接下来 3 期' : `展开全部 ${pv.rows.length} 期`;
    }
    $('ifPreviewToggle').onclick = () => { previewAll = !previewAll; refreshPreview(); };
    // —— 按本期账单反推利率（文档第八节；剩余本金/还款本金/还款利息/月供合计四项联动，仅辅助填入，不覆盖手填值） ——
    const bpEl = $('ifBillPrincipal'), biEl = $('ifBillInterest');
    const rbp = $('rcBillPrincipal'), rbi = $('rcBillInterest');
    // 与上方「每月账单·还款本金/利息」双向同步，填一处即可；编辑已有贷款时先带入已填值
    const syncPair = (a, b) => {
      if (!a || !b) return;
      a.addEventListener('input', () => { if (b.value !== a.value) b.value = a.value; });
      b.addEventListener('input', () => { if (a.value !== b.value) a.value = b.value; });
    };
    syncPair(bpEl, rbp); syncPair(biEl, rbi);
    if (bpEl && rbp && bpEl.value) rbp.value = bpEl.value;
    if (biEl && rbi && biEl.value) rbi.value = biEl.value;
    let rateBill = null;
    function refreshRateCalc() {
      if (!A || !A.impliedRate) return;
      const Pm = parseFloat($('rcBillPrincipal').value), I = parseFloat($('rcBillInterest').value);
      const B = parseFloat($('rcPrevBalance').value);
      let M = parseFloat($('rcPayment').value);
      // 三项联动：本金 + 利息 = 月供合计，任意两项可补出第三项
      const hasPm = isFinite(Pm), hasI = isFinite(I), hasM = isFinite(M);
      if (hasPm && hasI && !hasM) { M = Pm + I; $('rcPayment').value = M.toFixed(2); }
      else if (hasM && hasPm && !hasI) { $('rcBillInterest').value = (M - Pm).toFixed(2); if (biEl) biEl.value = $('rcBillInterest').value; }
      else if (hasM && hasI && !hasPm) { $('rcBillPrincipal').value = (M - I).toFixed(2); if (bpEl) bpEl.value = $('rcBillPrincipal').value; }
      const I2 = parseFloat($('rcBillInterest').value), M2 = parseFloat($('rcPayment').value);
      // 主口径：月利率 = 本月账单利息 ÷ 剩余本金；年利率 = 月利率 × 12
      rateBill = (isFinite(I2) && isFinite(B) && B > 0) ? A.impliedRate(I2, B) * 100 : null;
      const parts = [];
      if (rateBill != null) {
        parts.push(`反推年利率 <b>${rateBill.toFixed(4)}%</b>（月利率 ${(rateBill / 12).toFixed(4)}%，＝本月利息 ÷ 剩余本金 × 12）`);
      } else {
        const miss = [];
        if (!isFinite(B) || B <= 0) miss.push('剩余本金');
        if (!isFinite(I2)) miss.push('本月账单还款利息（或月供合计＋还款本金）');
        parts.push('请填 ' + miss.join(' 与 ') + ' 后自动反推');
      }
      // 一致性校验：还款本金 + 还款利息 = 月供合计
      const rPm = parseFloat($('rcBillPrincipal').value);
      if (isFinite(rPm) && isFinite(I2) && isFinite(M2)) {
        const sum = rPm + I2;
        parts.push(Math.abs(M2 - sum) < 0.02
          ? `✓ 月供合计 ${insM(M2)} ＝ 本金 ${insM(rPm)} ＋ 利息 ${insM(I2)}`
          : `⚠ 月供合计 ${insM(M2)} 与「本金＋利息」${insM(sum)} 不符（差 ${insM(M2 - sum)}），请核对`);
      }
      // 交叉验证：按剩余本金 + 月供合计 + 剩余期数，等额本息法反推
      const n = parseInt($('rcPeriods').value) || parseInt($('ifPeriods').value);
      const rCheck = (isFinite(M2) && M2 > 0 && isFinite(B) && B > 0 && n > 0 && A.solveRateByPayment)
        ? A.solveRateByPayment(B, n, M2, $('ifMethod').value) : null;
      if (rCheck != null && rCheck >= 0) {
        let line = `交叉验证（月供 ${insM(M2)} ÷ 剩余本金 ${insM(B)} ÷ ${n} 期）：等额本息年利率 <b>${(rCheck * 100).toFixed(4)}%</b>`;
        if (rateBill != null && Math.abs(rateBill - rCheck * 100) > 0.2) {
          line += ' · 两者差异较大，以<b>账单利息口径</b>为准，请核对剩余本金/期数/月供是否同一期';
        }
        parts.push(line);
      }
      $('rcResult').innerHTML = parts.join('<br>');
      $('rcApply').disabled = rateBill == null;
      const bp = parseFloat($('ifBillPrincipal').value), bi = parseFloat($('ifBillInterest').value);
      if (isFinite(bp) || isFinite(bi)) {
        $('ifBillHint').textContent = `本期账单月供合计 ${insM((isFinite(bp) ? bp : 0) + (isFinite(bi) ? bi : 0))}` +
          ((isFinite(bi) && isFinite(B) && B > 0) ? ` · 反推年利率 ${(A.impliedRate(bi, B) * 100).toFixed(4)}%` : '');
      } else $('ifBillHint').textContent = '';
    }
    const applyRate = pct => {
      if (!isFinite(pct) || pct < 0) { toast('反推利率无效'); return; }
      const v = Math.round(pct * 1000) / 1000;
      const first = rates.find(r => (parseInt(r.startPeriod) || 1) <= 1 && (parseInt(r.endPeriod) || 0) >= 1);
      if (first) first.annualRate = v; else rates.unshift({ startPeriod: 1, endPeriod: curTotalPeriods(), annualRate: v, monthlyPayment: '', note: '反推填入' });
      $('ifRate').value = v; paintRates(); refreshPreview();
      toast(`已填入第 1 期所在区间的年利率 ${v}%，仍可手动修改`);
    };
    $('rcApply').onclick = () => applyRate(rateBill);
    ['rcPrevBalance', 'rcPayment', 'rcBillPrincipal', 'rcBillInterest', 'rcPeriods', 'ifBillPrincipal', 'ifBillInterest'].forEach(k => {
      const el = $(k); if (el) el.addEventListener('input', refreshRateCalc);
    });
    // —— 其余输入实时刷新预览 ——
    ['ifTotalPrice', 'ifDownPayment', 'ifPrincipal', 'ifPaidPrincipal', 'ifPaidInterest', 'ifPaidPeriods',
      'ifStart', 'ifPeriods', 'ifMethod', 'ifBasis', 'ifType', 'ifIncludePlan', 'ifDefaultPayment'].forEach(k => {
      const el = $(k); if (el) el.addEventListener(el.tagName === 'SELECT' || el.type === 'checkbox' || el.type === 'date' ? 'change' : 'input', () => { refreshRateCalc(); refreshPreview(); });
    });
    refreshRateCalc(); refreshPreview();
    $('ifCancel').onclick = closeModal;
    if (exist) $('ifDelete').onclick = () => openDeleteInstallmentModal(id);
    $('ifSave').onclick = async () => {
      const data = collectForm();
      if (!data.name || !(data.principal > 0) || data.periods < 1) { toast('请填写名称、本金、期数'); return; }
      const cleanRates = data.rateSegments.map(s => ({ startPeriod: s.startPeriod, endPeriod: s.endPeriod, annualRate: s.annualRate, monthlyPayment: s.monthlyPayment, note: s.note }));
      let lid;
      if (exist) { await Store.updateInstallment(id, data, cfg); lid = id; }
      else { const n = await Store.addInstallment(data, cfg); lid = n.id; }
      await Store.setRateHistory(lid, cleanRates, cfg);
      // v24.0 现金借款：放款时资产（指定账户）与负债同时增加，净资产不变
      if (!exist && data.loanKind === 'borrow' && data.principal > 0 && data.payAccountId) {
        const hasBorrow = (ledger.records || []).some(r => !r.deleted && r.sourceType === 'installment_borrow' && r.sourceId === lid);
        if (!hasBorrow) {
          await Store.addRecord({
            type: 'income', amount: data.principal, category: '借款收入', date: data.startDate,
            accountId: data.payAccountId, note: `借款放款·${data.name}`,
            sourceModule: 'asset', sourceType: 'installment_borrow', sourceId: lid
          }, cfg);
        }
      }
      closeModal(); toast('已保存' + (data.includeInSavingsPlan ? '，月供已自动计入存钱计划固定支出（可手改）' : ''));
      renderAssets(); triggerSync();
    };
  }

  // v21.5 删除分期选择弹框：可选「连同已生成的还贷款明细一起删除」或「仅删除分期配置」
  function openDeleteInstallmentModal(id) {
    const pv = Store.installmentDeletePreview(ledger, id);
    if (!pv.loan) { toast('贷款不存在或已删除'); return; }
    const loan = pv.loan;
    const m = v => insMoney(v / 100);
    const hasRecs = pv.recordsCount > 0, hasAutoLiab = pv.autoLiabs.length > 0, hasSharedLiab = pv.sharedLiabs.length > 0;
    const autoLiabNames = pv.autoLiabs.map(a => `「${esc(a.name)}」（余额 ${m(a.balance || 0)}）`).join('、');
    const sharedLiabNames = pv.sharedLiabs.map(a => `「${esc(a.name)}」`).join('、');
    const refundTxt = pv.accounts.filter(a => a.exists).map(a => `${esc(a.name)} 退回 ${m(a.refundFen)}`).join('；');
    openModal(`<h3>🗑 删除分期贷款</h3>
      <div class="hint" style="margin-bottom:8px">即将删除分期贷款 <b>「${esc(loan.name)}」</b>（本金 ${m(loan.principal || 0)} · ${loan.periods}期），摊还计划、利率段与期数调整将一并移除。</div>
      ${pv.hasGenerated ? `<div class="ins-del-box">
        <div class="ins-del-title">该分期已自动生成以下数据：</div>
        <ul class="ins-del-list">
          <li>还贷款账本明细（分类「分期还款」）：<b>${pv.recordsCount}</b> 笔，合计 <b>${m(pv.amountFen)}</b>${pv.principalFen || pv.interestFen ? `（本金 ${m(pv.principalFen)} ＋ 利息 ${m(pv.interestFen)}）` : ''}</li>
          ${hasAutoLiab ? `<li>自动创建的负债科目：${autoLiabNames}</li>` : ''}
          ${hasSharedLiab ? `<li>关联你原有的负债科目：${sharedLiabNames}${pv.principalFen ? `（已冲减本金 ${m(pv.principalFen)}）` : ''}</li>` : ''}
          ${refundTxt ? `<li>还款账户扣款：${refundTxt}</li>` : ''}
        </ul>
        <label class="ins-del-opt">
          <input type="radio" name="instDelMode" value="purge" checked>
          <span><b>连同已生成的数据一起删除（推荐）</b><small>适合误建分期或重新建分期，清掉自动生成的还贷款流水并恢复账户/负债余额</small></span>
        </label>
        <div class="ins-del-subopts" id="instDelSubOpts">
          ${hasRecs ? `<label><input type="checkbox" id="idDelRecords" checked> 删除已生成的 ${pv.recordsCount} 笔还贷款账本明细</label>` : ''}
          ${pv.accounts.length && hasRecs ? `<label><input type="checkbox" id="idRestoreAcc" checked> 退回还款账户已扣款（${refundTxt}）</label>` : ''}
          ${hasAutoLiab ? `<label><input type="checkbox" id="idDelAutoLiab" checked> 一并删除自动创建的负债科目</label>` : ''}
          ${(hasAutoLiab || hasSharedLiab) && pv.principalFen ? `<label><input type="checkbox" id="idRestoreLiab" checked> 恢复保留负债科目已冲减的本金（${m(pv.principalFen)}）</label>` : ''}
        </div>
        <label class="ins-del-opt">
          <input type="radio" name="instDelMode" value="keep">
          <span><b>仅删除分期配置，保留已生成的数据</b><small>保留现有 ${pv.recordsCount} 笔还贷款流水与负债科目当前余额，仅停止后续自动入账</small></span>
        </label>
      </div>` : `<div class="ins-del-box"><div class="ins-del-title">✅ 该分期尚未生成还贷款账本明细${hasAutoLiab ? '（删除时将一并清理自动创建的负债科目）' : ''}，可直接删除，不影响其他已录入数据。</div></div>`}
      <div class="ins-del-warn">删除会通过 GitHub 同步到其他设备。建议删除前先导出备份。</div>
      <div class="btn-row" style="margin-top:12px;position:sticky;bottom:0;background:var(--card,#fff);padding:8px 0 4px;z-index:2;flex-wrap:nowrap">
        <button class="btn ghost" id="btnInstDelCancel" style="flex:1;width:auto;margin:0">取消</button>
        <button class="btn danger" id="btnInstDelConfirm" style="flex:2;width:auto;margin:0">确认删除分期</button>
      </div>`);
    const syncSub = () => {
      const purge = ($('modal').querySelector('input[name="instDelMode"]:checked') || {}).value !== 'keep';
      const sub = $('instDelSubOpts'); if (sub) sub.classList.toggle('disabled', !purge);
      const dr = $('idDelRecords'); if (dr && !dr.checked && $('idRestoreAcc')) $('idRestoreAcc').checked = false;
      ['idDelRecords', 'idRestoreAcc', 'idDelAutoLiab', 'idRestoreLiab'].forEach(cid => {
        const el = $(cid); if (el) el.disabled = !purge || (cid === 'idRestoreAcc' && !(dr && dr.checked));
      });
    };
    $('modal').querySelectorAll('input[name="instDelMode"]').forEach(r => r.onchange = syncSub);
    if ($('idDelRecords')) $('idDelRecords').onchange = syncSub;
    syncSub();
    // v21.8 修复：取消删除应返回分期详情，不是跳进编辑表单
    $('btnInstDelCancel').onclick = () => openInsDetail(id);
    $('btnInstDelConfirm').onclick = async () => {
      const purge = ($('modal').querySelector('input[name="instDelMode"]:checked') || {}).value !== 'keep';
      // v21.8 修复：尊重「删除已生成的还贷款账本明细」复选框，未勾选时保留明细
      const opts = purge ? {
        removeGenerated: $('idDelRecords') ? $('idDelRecords').checked : true,
        removeAutoLiability: $('idDelAutoLiab') ? $('idDelAutoLiab').checked : true,
        restoreAccounts: $('idRestoreAcc') ? $('idRestoreAcc').checked : false,
        restoreLiability: $('idRestoreLiab') ? $('idRestoreLiab').checked : true
      } : { removeGenerated: false };
      const res = await Store.deleteInstallment(id, cfg, opts);
      closeModal();
      if (atab === 'detail' && insCurrentLoanId === id) { atab = 'installment'; insCurrentLoanId = ''; syncAssetTabs(); }
      if (res && res.removedRecords > 0) {
        toast(`已删除分期，清理 ${res.removedRecords} 笔还贷款明细` + (res.restoredAccountAmount ? `，退回账户 ${m(res.restoredAccountAmount)}` : '') + (res.removedLiabilities ? `，移除 ${res.removedLiabilities} 个自动负债科目` : ''));
      } else if (res && res.removedLiabilities > 0) {
        toast(`已删除分期及 ${res.removedLiabilities} 个自动负债科目`);
      } else {
        toast('已删除分期配置，已录入明细保留');
      }
      await renderAssets(); triggerSync();
    };
  }

  // 逐期明细视图
  let insJournalLimit = 3; // v23.1 交易分录默认只显示近 3 期，避免长表刷屏
  async function openInsDetail(loanId) {
    insJournalLimit = 3;
    insCurrentLoanId = loanId;
    const r = await Store.getSchedule(loanId);
    if (!r) { toast('贷款不存在'); return; }
    const loan = r.loan;
    // 默认显示接下来 3 期（v22.2）：从首个未还期起 3 期，可切换全部/年份/近3期
    insYear = 'NEXT3';
    atab = 'detail'; syncAssetTabs();
    $('insDetailTitle').textContent = '🏦 ' + loan.name;
    $('insDetailSub').textContent = `本金 ${insMoney(loan.principal)} · ${loan.periods}期 · ${loan.method==='equal_principal'?'等额本金':'等额本息'} · 政策${loan.policy||'A'}`;
    paintInsDetail(r);
  }

  function paintInsDetail(r) {
    const s = r.summary, loan = r.loan;
    const fixed = ((ledger.savingsPlan && ledger.savingsPlan.fixedExpenses) || []).find(x => x.loanId === loan.id);
    // getSchedule 返回的 loan.principal 已是「元」，而 *Fen 字段仍为「分」
    const totalPrice = loan.totalPriceFen != null ? loan.totalPriceFen / 100 : ((loan.principal || 0) + (loan.downPaymentFen || 0) / 100);
    const firstPay = r.rows.length ? r.rows[0].payment : 0;
    // v23.1 摘要分层：重点 4 格常驻，其余 5 格折叠，避免一进详情就被大块摘要占满
    const cell = (k, v) => `<div><div class="k">${k}</div><div class="v">${v}</div></div>`;
    $('insDetailSummary').innerHTML = `<div class="ins-summary-grid">
      ${cell('贷款本金', insMoney(loan.principal || 0))}
      ${cell('剩余本金', insMoney(s.remainPrincipal))}
      ${cell('首期月供' + (loan.defaultMonthlyPaymentFen ? ' · 固定' : ''), insMoney(firstPay))}
      ${cell('已还期数', `${s.paidPeriods} / ${s.periods}`)}
    </div>`;
    const moreBox = $('insDetailSummaryMore');
    if (moreBox) moreBox.innerHTML = `<div class="ins-summary-grid">
      ${cell('贷款总金额 / 总价', insMoney(totalPrice))}
      ${cell('首付款金额', insMoney((loan.downPaymentFen || 0) / 100))}
      ${cell('已还本金合计', insMoney(s.paidPrincipal))}
      ${cell('已还利息合计', insMoney(s.paidInterest))}
      ${cell('总利息', insMoney(s.totalInterest))}
      ${cell('存钱计划固定支出', fixed ? insMoney(fixed.amount) + (fixed.manualAmount ? '(手填)' : '') : '未关联')}
    </div>`;
    // v22.3 手填影响显著提示条：精简为一行摘要 + 折叠完整规则
    const manualPeriods = (ledger.installmentOverrides || [])
      .filter(o => !o.deleted && o.loanId === loan.id && ['principalPart','interestPart','payment'].some(k => o[k] != null && isFinite(Number(o[k]))))
      .map(o => Number(o.period)).sort((a, b) => a - b);
    const notice = $('insManualNotice');
    if (notice) {
      if (manualPeriods.length) {
        notice.style.display = '';
        notice.className = 'ins-impact ins-manual-notice warn';
        notice.innerHTML = `<details class="ins-fold"><summary>⚠ 已手填 ${manualPeriods.length} 期（点击查看联动规则）</summary><div class="ins-manual-rule">改动靠前期的<b>本金</b>会连带重算其后各期月供与剩余本金；手填期金额不被覆盖，但其期初余额会随之变化。手填期：第 ${manualPeriods.join('、')} 期。建议<b>按时间从早到晚修改</b>，或在任意一期「✎ 改本月」里勾选「清除其后手填」统一重算。</div></details>`;
      } else notice.style.display = 'none';
    }
    // 年份筛选 + 「近 3 期」快捷（v22.2 默认）
    const years = [...new Set(r.rows.map(x => (x.dueDate || '').slice(0, 4)).filter(Boolean))];
    $('insYearFilter').innerHTML = '<button data-y="NEXT3" class="'+(insYear==='NEXT3'?'active':'')+'" title="只显示接下来 3 期">📆 近 3 期</button>' +
      '<button data-y="" class="ins-year-all '+(insYear===''?'active':'')+'" title="查看全部 '+r.rows.length+' 期">📅 全部 '+r.rows.length+' 期</button>' +
      years.map(y => `<button data-y="${y}" class="${insYear===y?'active':''}">${y}年</button>`).join('');
    $('insYearFilter').querySelectorAll('button').forEach(b => b.onclick = () => { insYear = b.dataset.y; paintInsDetail(r); });
    // 表格（期数/应还日期/年利率/月供/本金/利息/剩余本金/状态/操作）
    const firstUnpaid = r.rows.findIndex(x => x.status !== 'paid');
    const next3Start = firstUnpaid < 0 ? Math.max(0, r.rows.length - 3) : firstUnpaid;
    const rows = insYear === 'NEXT3' ? r.rows.slice(next3Start, next3Start + 3)
      : insYear ? r.rows.filter(x => (x.dueDate || '').slice(0, 4) === insYear) : r.rows;
    if ($('insScheduleHint')) $('insScheduleHint').textContent = `（显示 ${rows.length} / 共 ${r.rows.length} 期）`;
    const today = new Date().toISOString().slice(0, 10);
    let html = '<thead><tr><th>期数</th><th>应还日期</th><th>年利率</th><th>月供</th><th>本金</th><th>利息</th><th>剩余本金</th><th>状态</th><th>操作</th></tr></thead><tbody>';
    rows.forEach(x => {
      const gi = r.rows.indexOf(x);
      const prev = gi > 0 ? r.rows[gi - 1] : null;
      const rateChange = x.rateStartPeriod === x.period && prev && prev.annualRate !== x.annualRate;
      const overdueDays = x.status === 'late' ? Math.max(0, Math.round((Date.parse(today) - Date.parse(x.dueDate)) / 86400 / 1000)) : 0;
      const cls = x.status === 'late' ? 'late' : x.suspend ? 'suspend-row' : rateChange ? 'rate-change' : x.status === 'paid' ? 'paid-row' : '';
      let st;
      if (x.status === 'paid') st = `已还 · ${x.actualDate || ''}<br><span class="ins-st-amt">实还 ${insMoney(x.actualAmount)}</span>`;
      else if (x.status === 'late') st = `<span class="ins-late-txt">逾期 ${overdueDays} 天</span><br><span class="ins-st-amt">应还 ${insMoney(x.payment)}</span>`;
      else if (x.suspend) st = `<span class="ins-st-amt">暂停仅付 ${insMoney(x.payment)}</span><br><span class="muted" style="font-size:10px">${({FREEZE:'A 停息挂账',ACCRUE:'B 照计挂账',ARREARS:'C 照计欠息'})[x.ratePolicy] || ''}</span>`;
      else st = '计划';
      const flag = rateChange ? `<span class="ins-rate-flag" title="旧利率 ${(prev.annualRate*100).toFixed(3)}% → 新利率 ${(x.annualRate*100).toFixed(3)}%，自第 ${x.period} 期生效，政策${r.loan.policy||'A'}">利率调整</span>` : '';
      const mflag = x.manual ? '<span class="ins-manual-flag" title="本期数据为手动填写，自动计算不再覆盖">手填</span>' : '';
      html += `<tr class="${cls}" data-period="${x.period}"><td>${x.period}${flag}${mflag}</td><td>${x.dueDate}</td><td>${(x.annualRate*100).toFixed(3)}%</td><td>${x.payment.toFixed(2)}</td><td>${x.principalPart.toFixed(2)}</td><td>${x.interestPart.toFixed(2)}</td><td>${x.remainBalance.toFixed(2)}</td><td>${st}</td><td><button type="button" class="btn ghost small ins-edit-btn" data-edit-period="${x.period}">✎ 改本月</button></td></tr>`;
      html += `<tr class="ins-split-row" data-split="${x.period}" style="display:none"><td colspan="9">📒 第 ${x.period} 期分录（复式记账，借贷必相等）：
        <span class="ins-entry">借【负债·本金】${x.principalPart.toFixed(2)}　贷【还款账户】${x.principalPart.toFixed(2)}</span>
        <span class="ins-entry">借【利息费用】${x.interestPart.toFixed(2)}　贷【还款账户】${x.interestPart.toFixed(2)}</span></td></tr>`;
    });
    html += `<tr class="ins-total-row"><td colspan="4">汇总（当前筛选 ${rows.length} 期）</td><td>${rows.reduce((a,x)=>a+x.principalPart,0).toFixed(2)}</td><td>${rows.reduce((a,x)=>a+x.interestPart,0).toFixed(2)}</td><td>${rows.length?rows[rows.length-1].remainBalance.toFixed(2):'0.00'}</td><td colspan="2"></td></tr>`;
    html += '</tbody>';
    $('insScheduleTable').innerHTML = html;
    $('insScheduleTable').querySelectorAll('tr[data-period]').forEach(tr => tr.onclick = e => {
      if (e.target.closest('[data-edit-period]')) return;
      const sp = $('insScheduleTable').querySelector(`tr[data-split="${tr.dataset.period}"]`);
      if (sp) sp.style.display = sp.style.display === 'none' ? '' : 'none';
    });
    $('insScheduleTable').querySelectorAll('[data-edit-period]').forEach(btn => btn.onclick = e => {
      e.stopPropagation();
      openPeriodEditModal(insCurrentLoanId, Number(btn.dataset.editPeriod));
    });
    renderInsRateHistory(r);
    renderInsJournal(r);
    Store.validateInstallments(insCurrentLoanId).then(checks => {
      $('insChecks').innerHTML = checks.map(c => `<div class="ins-check"><span>${c.id ? '校验'+c.id+' '+c.name : c.name}</span><span class="${c.ok?'ok':'bad'}">${c.ok?'✓ 通过':'✗ '+c.detail}</span></div>`).join('') || '<div class="empty-mini">暂无校验项</div>';
      const bad = checks.filter(c => !c.ok).length;
      if ($('insChecksHint')) $('insChecksHint').innerHTML = bad ? `<span class="ins-bad-hint">✗ ${bad} 项异常</span>` : `<span class="ins-ok-hint">✓ ${checks.length} 项通过</span>`;
      const cf = $('insChecksFold');
      if (cf) cf.open = bad > 0;
    });
  }

  // 利率历史表（规格5.2）
  function renderInsRateHistory(r) {
    const box = $('insRateHistory'); if (!box) return;
    const hist = (ledger.rateHistories || []).filter(h => !h.deleted && h.loanId === r.loan.id).sort((a,b)=>a.startPeriod-b.startPeriod);
    if ($('insRateFoldHint')) $('insRateFoldHint').textContent = `（${hist.length} 段）`;
    if (!hist.length) { box.innerHTML = '<div class="empty-mini">尚未登记利率段</div>'; return; }
    const policy = r.loan.policy || 'A', rebase = r.loan.rebase === 'keep_payment' ? '保持月供不变' : '保持期数不变';
    box.innerHTML = `<table class="ins-table ins-mini-table"><thead><tr><th>序号</th><th>期数区间</th><th>年利率</th><th>月供成本</th><th>政策</th><th>重算基准</th><th>备注</th></tr></thead><tbody>` +
      hist.map((h, i) => `<tr><td>R${i+1}</td><td>${h.endPeriod != null && h.endPeriod !== '' ? `第 ${h.startPeriod}～${h.endPeriod} 期` : `第 ${h.startPeriod} 期起`}</td><td>${(h.annualRate*100).toFixed(3)}%</td><td>${Number(h.monthlyPayment) > 0 ? insMoney(h.monthlyPayment) : '<span class="muted">默认/自动</span>'}</td><td>${esc(h.policy || policy)}</td><td>${esc(h.rebase || rebase)}</td><td>${esc(h.note || '')}</td></tr>`).join('') + '</tbody></table>';
  }

  // v23.1 交易分录表：默认折叠 + 近 3 期卡片式展示，摘要直接可见、不依赖横向滚动
  function renderInsJournal(r) {
    const box = $('insJournal'); if (!box) return;
    const paid = r.rows.filter(x => x.status === 'paid');
    const pSum = paid.reduce((s, x) => s + (x.principalPart || 0) + (x.interestPart || 0), 0);
    if ($('insJournalHint')) $('insJournalHint').innerHTML = paid.length
      ? `<span class="ins-jrn-stat">${paid.length} 期 · ${paid.length * 2} 条 · 借贷 ${insMoney(pSum)}</span>`
      : '<span class="ins-jrn-stat">暂无已还分录</span>';
    if (!paid.length) { box.innerHTML = '<div class="empty-mini">还没有已还期分录。点「⟳ 补录明细」后用顶栏记账或点击某期展开查看计划分录。</div>'; return; }
    const shown = paid.slice().reverse().slice(0, insJournalLimit);
    let html = `<div class="ins-jrn-tip">每期还款两笔分录：本金冲减负债 + 利息计入费用，借贷必相等；默认显示最近 3 期。</div>`;
    html += shown.map(x => `<div class="ins-jrn-item">
      <div class="ins-jrn-top"><b>第 ${x.period} 期</b><span>${x.actualDate || x.dueDate}</span><span class="muted">月供 ${insMoney(x.payment)}</span></div>
      <div class="ins-jrn-line"><span class="jrn-dir dr">借</span> 负债·本金 <b>${insMoney(x.principalPart)}</b><span class="jrn-arrow">→</span><span class="jrn-dir cr">贷</span> 还款账户 <b>${insMoney(x.principalPart)}</b></div>
      <div class="ins-jrn-memo">摘要：第 ${x.period} 期 · 本金冲减负债</div>
      <div class="ins-jrn-line"><span class="jrn-dir dr">借</span> 利息费用 <b>${insMoney(x.interestPart)}</b><span class="jrn-arrow">→</span><span class="jrn-dir cr">贷</span> 还款账户 <b>${insMoney(x.interestPart)}</b></div>
      <div class="ins-jrn-memo">摘要：第 ${x.period} 期 · 利息费用</div>
    </div>`).join('');
    if (paid.length > shown.length || insJournalLimit > 3) {
      html += '<div class="ins-jrn-btns">';
      if (paid.length > shown.length) html += `<button class="mini-btn primary" type="button" data-jrn-more="1">${insJournalLimit === 3 ? '显示更多（近 12 期）' : '展开全部 ' + paid.length + ' 期'}</button>`;
      if (insJournalLimit > 3) html += '<button class="mini-btn" type="button" data-jrn-less="1">收起为近 3 期</button>';
      html += '</div>';
    }
    box.innerHTML = html;
    const more = box.querySelector('[data-jrn-more]');
    if (more) more.onclick = () => { insJournalLimit = insJournalLimit === 3 ? 12 : Infinity; renderInsJournal(r); };
    const less = box.querySelector('[data-jrn-less]');
    if (less) less.onclick = () => { insJournalLimit = 3; renderInsJournal(r); };
  }

  // 账本参数弹窗（规格5.2 参数表）
  function openAstParams() {
    const p = ledger.installParams || Store.defaultInstallParams();
    openModal(`<h3>⚙ 账本参数</h3>
      <div class="hint">全局口径：本位币、默认政策/基准、校验容差、月税后收入。修改后立即影响健康度与对账。</div>
      <div class="ins-form-row">
        <div class="field"><label>记账本位币</label><input id="apCurrency" value="${esc(p.currency||'CNY')}" placeholder="CNY"></div>
        <div class="field"><label>月税后收入（元）</label><input id="apIncome" type="number" step="0.01" min="0" value="${p.monthlyIncome||0}"></div>
      </div>
      <div class="ins-form-row">
        <div class="field"><label>默认利率政策</label><select id="apPolicy"><option value="A" ${p.policy==='A'?'selected':''}>A 不追溯</option><option value="B" ${p.policy==='B'?'selected':''}>B 追溯重算</option></select></div>
        <div class="field"><label>默认重算基准</label><select id="apRebase"><option value="keep_term" ${p.rebase==='keep_term'?'selected':''}>保持期数不变</option><option value="keep_payment" ${p.rebase==='keep_payment'?'selected':''}>保持月供不变</option></select></div>
      </div>
      <div class="field"><label>校验容差（元）</label><input id="apTol" type="number" step="0.01" min="0" value="${p.tolerance||0.01}"></div>
      <div class="btn-row"><button class="btn ghost" id="apCancel">取消</button><button class="btn" id="apSave">保存</button></div>`);
    $('apCancel').onclick = closeModal;
    $('apSave').onclick = async () => {
      const np = { currency: $('apCurrency').value.trim() || 'CNY', monthlyIncome: parseFloat($('apIncome').value) || 0,
        policy: $('apPolicy').value, rebase: $('apRebase').value, tolerance: parseFloat($('apTol').value) || 0.01 };
      await Store.setInstallParams(np, cfg);
      closeModal(); toast('参数已保存'); renderAssets(); triggerSync();
    };
  }

  // 政策A/B对比弹窗（规格4.3）
  async function openPolicyCompare() {
    const r = await Store.getSchedule(insCurrentLoanId);
    if (!r) return;
    // 取最后一个利率段的利率作为追溯利率
    const rates = (ledger.rateHistories || []).filter(h => !h.deleted && h.loanId === insCurrentLoanId).sort((a,b)=>b.startPeriod-a.startPeriod);
    const theoryRate = rates.length ? rates[0].annualRate : (r.rows.length ? r.rows[r.rows.length-1].annualRate : 0.033);
    const b = await Store.computeRebill(insCurrentLoanId, theoryRate, 0);
    openModal(`<h3>⚖ 利率变动政策对比</h3>
      <div class="hint">以追溯利率 ${(theoryRate*100).toFixed(3)}% 从第1期整表重算，与当前口径对比（规格6.4：差额通过一次性调整分录入账，不回改历史）。</div>
      <div class="ins-confirm-grid">
        <div><div class="k">政策A · 已还+计划利息（当前口径）</div><div class="v">${insMoney(b.actualPlusPlanInterest)}</div></div>
        <div><div class="k">政策B · 理论总利息（追溯重算）</div><div class="v">${insMoney(b.theoryTotalInterest)}</div></div>
        <div><div class="k">差额（B−A）</div><div class="v" style="color:${b.diff>=0?'#15803d':'#b91c1c'}">${insMoney(b.diff)}</div></div>
        <div><div class="k">一次性调整分录</div><div class="v" style="font-size:13px">${b.adjustmentEntry.direction==='debit'?'借':'贷'} 利息费用-重算调整 ${insMoney(b.adjustmentEntry.amount)}</div></div>
      </div>
      <div class="hint">政策B只改「利息/本金拆分口径」，不回改历史现金流；差额通过一次性调整分录入账。当前贷款设置为政策${r.loan.policy||'A'}，如需改用B请在编辑贷款中切换。</div>
      <div class="btn-row"><button class="btn ghost" id="pcClose">关闭</button></div>`);
    $('pcClose').onclick = closeModal;
  }

  // 逐期修改本月数据（v22.3：手填优先，改本金后后续余额自动递推 + 实时影响预估/冲突提示/一键重算）
  async function openPeriodEditModal(loanId, period) {
    const r = await Store.getSchedule(loanId);
    if (!r) { toast('贷款不存在'); return; }
    const x = r.rows.find(y => y.period === period);
    if (!x) { toast('期数不存在'); return; }
    const fmt = v => Number(v || 0).toFixed(2);
    const diff = (a, b) => {
      const d = (Number(a) || 0) - (Number(b) || 0);
      return Math.abs(d) < 0.005 ? '不变' : (d > 0 ? '+' : '−') + Math.abs(d).toFixed(2);
    };
    // 后续已手填「金额」的期（这些期金额不会被自动重算覆盖，但期初余额会随本期改动变化）
    const laterManual = (ledger.installmentOverrides || []).filter(o => !o.deleted && o.loanId === loanId &&
      Number(o.period) > period && ['principalPart','interestPart','payment'].some(k => o[k] != null && isFinite(Number(o[k]))))
      .map(o => Number(o.period)).sort((a, b) => a - b);
    openModal(`<h3>✎ 第 ${period} 期 · 修改本月数据</h3>
      <div class="hint">默认按摊还计划自动计算；这里填的<b>本月数据以你手动填写为准</b>。改动<b>本金</b>后，<b>后续各期会按新剩余本金自动重新摊还（月供/利息/余额都会变）</b>，不会回改其它期已录入的账本流水。下方会实时显示对后续各期的影响，保存前请核对。</div>
      <div class="ins-form-row">
        <div class="field"><label>应还日期</label><input id="epDueDate" type="date" value="${esc(x.dueDate)}"></div>
        <div class="field"><label>状态</label><select id="epStatus">
          <option value="planned" ${x.status==='planned'?'selected':''}>计划</option>
          <option value="paid" ${x.status==='paid'?'selected':''}>已还</option>
          <option value="late" ${x.status==='late'?'selected':''}>逾期</option>
        </select></div>
      </div>
      <div class="ins-form-row">
        <div class="field"><label>本月还款本金（元）</label><input id="epPrincipal" type="number" inputmode="decimal" step="0.01" value="${fmt(x.principalPart)}"></div>
        <div class="field"><label>本月还款利息（元）</label><input id="epInterest" type="number" inputmode="decimal" step="0.01" value="${fmt(x.interestPart)}"></div>
      </div>
      <div class="ins-form-row">
        <div class="field"><label>本月月供合计（元）</label><input id="epPayment" type="number" inputmode="decimal" step="0.01" value="${fmt(x.payment)}"></div>
        <div class="field"><label>实还日期（选填）</label><input id="epActualDate" type="date" value="${esc(x.actualDate || '')}"></div>
      </div>
      <div class="ins-form-row">
        <div class="field"><label>实还金额（选填，元）</label><input id="epActualAmount" type="number" inputmode="decimal" step="0.01" value="${x.actualAmount != null ? fmt(x.actualAmount) : ''}" placeholder="留空默认＝月供"></div>
        <div class="field"><label>本期自动参考</label><div class="muted" style="font-size:12px;padding-top:6px">期初 ${insMoney(x.beginBalance)} · 利率 ${(x.annualRate*100).toFixed(3)}%</div></div>
      </div>
      <div class="ins-impact" id="epImpact"></div>
      ${laterManual.length ? `<label class="ep-clear-after"><input type="checkbox" id="epClearAfter"> 同时清除第 ${period} 期之后的所有手填（第 ${laterManual.join('、')} 期），让后续全部按新余额自动重算</label>` : ''}
      <div class="btn-row">
        <button type="button" class="btn ghost" id="epReset">恢复自动</button>
        <button type="button" class="btn ghost" id="epCancel">取消</button>
        <button type="button" class="btn" id="epSave">保存本期</button>
      </div>`);
    const g = id => $(id);
    const readPatch = () => {
      const patch = {
        status: g('epStatus').value,
        principalPart: parseFloat(g('epPrincipal').value),
        interestPart: parseFloat(g('epInterest').value),
        payment: parseFloat(g('epPayment').value),
        dueDate: g('epDueDate').value || x.dueDate
      };
      ['principalPart','interestPart','payment'].forEach(k => { if (!isFinite(patch[k])) delete patch[k]; });
      return patch;
    };
    // 实时试算：把本期手填套进摊还引擎，与当前计划对比，量化对后续各期的影响
    const refreshImpact = () => {
      const box = g('epImpact'); if (!box || !window.Amort) return;
      const patch = readPatch();
      const clearAfter = !!(g('epClearAfter') && g('epClearAfter').checked);
      const all = (ledger.installmentOverrides || []).filter(o => !o.deleted && o.loanId === loanId);
      const curOv = all.find(o => Number(o.period) === period);
      let sim = all.filter(o => Number(o.period) !== period && !(clearAfter && Number(o.period) > period));
      sim.push(Object.assign({}, curOv || { id: '__sim', loanId, period }, patch));
      let rows;
      try {
        rows = window.Amort.buildSchedule(Object.assign({}, r.loan),
          (ledger.rateHistories || []).filter(h => !h.deleted), sim, { rebase: r.loan.rebase });
      } catch (e) { box.innerHTML = ''; return; }
      const changed = [];
      for (let k = period; k < r.rows.length; k++) {
        const a = r.rows[k], b = rows[k];
        if (!b) break;
        if (Math.abs(b.payment - a.payment) > 0.005 || Math.abs(b.principalPart - a.principalPart) > 0.005 ||
            Math.abs(b.remainBalance - a.remainBalance) > 0.005) changed.push(k + 1);
      }
      if (!changed.length) {
        box.className = 'ins-impact';
        box.innerHTML = '✓ 当前填写对后续各期金额无影响（仅状态/日期变化）。';
        return;
      }
      const next = rows[period] || null, next0 = r.rows[period] || null;
      const last = rows[rows.length - 1], last0 = r.rows[r.rows.length - 1];
      const neg = rows.find(b => b.remainBalance < -0.01);
      const blowup = rows.slice(period + 1).find(b => b.payment > Math.max(x.payment, 1) * 2 && b.payment > 1000);
      const parts = [];
      parts.push(`<b>⚠ 影响预估：保存后第 ${changed[0]} ～ ${changed[changed.length - 1]} 期（共 ${changed.length} 期）的月供 / 剩余本金会连带变化</b>`);
      if (next && next0) parts.push(`紧接的第 ${next.period} 期月供 ${insMoney(next0.payment)} → <b>${insMoney(next.payment)}</b>（${diff(next.payment, next0.payment)}）`);
      if (last && last0) parts.push(`末期月供 ${insMoney(last0.payment)} → ${insMoney(last.payment)}，期末余额 ${insMoney(last0.remainBalance)} → ${insMoney(last.remainBalance)}`);
      if (laterManual.length && !clearAfter) {
        parts.push(`<span class="ep-warn-txt">⚠ 第 ${laterManual.join('、')} 期已有手填金额：它们的月供/本金不会被覆盖，但期初余额会变，可能与你的实际账单对不上。建议<b>按时间从早到晚修改</b>，或勾选下方「清除其后手填」统一重算。</span>`);
      }
      if (neg) parts.push(`<span class="ep-warn-txt">❌ 风险：第 ${neg.period} 期剩余本金变为 ${insMoney(neg.remainBalance)}（提前还清 / 余额为负），请核对本期本金是否填大了。</span>`);
      if (blowup) parts.push(`<span class="ep-warn-txt">⚠ 第 ${blowup.period} 期月供被倒挤到 ${insMoney(blowup.payment)}，请核对前期手填金额。</span>`);
      box.className = 'ins-impact has-impact' + (neg || blowup || (laterManual.length && !clearAfter) ? ' warn' : '');
      box.innerHTML = parts.join('<br>');
    };
    const syncPay = () => {
      const p = parseFloat(g('epPrincipal').value), i = parseFloat(g('epInterest').value);
      if (isFinite(p) && isFinite(i)) g('epPayment').value = (p + i).toFixed(2);
      refreshImpact();
    };
    g('epPrincipal').addEventListener('input', syncPay);
    g('epInterest').addEventListener('input', syncPay);
    g('epPayment').addEventListener('input', () => {
      const pay = parseFloat(g('epPayment').value), i = parseFloat(g('epInterest').value);
      if (isFinite(pay) && isFinite(i)) g('epPrincipal').value = (pay - i).toFixed(2);
      refreshImpact();
    });
    ['epStatus', 'epClearAfter'].forEach(k => { const el = g(k); if (el) el.addEventListener('change', refreshImpact); });
    refreshImpact();
    g('epCancel').onclick = closeModal;
    g('epReset').onclick = async () => {
      await Store.clearInstallmentOverride(loanId, period, cfg);
      ledger = await Store.getLedger();
      closeModal();
      const r2 = await Store.getSchedule(loanId);
      if (r2) paintInsDetail(r2);
      triggerSync();
      toast(`第 ${period} 期已恢复自动计算，后续已按新余额重算`);
    };
    g('epSave').onclick = async () => {
      const patch = {
        status: g('epStatus').value,
        principalPart: parseFloat(g('epPrincipal').value),
        interestPart: parseFloat(g('epInterest').value),
        payment: parseFloat(g('epPayment').value),
        dueDate: g('epDueDate').value || x.dueDate,
        actualDate: g('epActualDate').value || '',
        actualAmount: g('epActualAmount').value === '' ? (g('epStatus').value === 'paid' ? parseFloat(g('epPayment').value) : null) : parseFloat(g('epActualAmount').value)
      };
      ['principalPart','interestPart','payment','actualAmount'].forEach(k => { if (!isFinite(patch[k])) delete patch[k]; });
      const clearAfter = !!(g('epClearAfter') && g('epClearAfter').checked);
      await Store.setInstallmentOverride(loanId, period, patch, cfg);
      let cleared = 0;
      if (clearAfter) cleared = await Store.clearInstallmentOverridesAfter(loanId, period, cfg);
      ledger = await Store.getLedger();
      closeModal();
      const r2 = await Store.getSchedule(loanId);
      if (r2) paintInsDetail(r2);
      triggerSync();
      toast(`第 ${period} 期已更新，后续余额已重算` + (cleared ? `，并清除其后 ${cleared} 期手填` : ''));
    };
  }

  // CSV导出（与屏幕列一致）
  function exportInsScheduleCsv() {
    Store.getSchedule(insCurrentLoanId).then(r => {
      if (!r) return;
      const cols = ['期数','应还日期','年利率','月供','本金部分','利息部分','剩余本金','状态'];
      const firstUnpaid = r.rows.findIndex(x => x.status !== 'paid');
      const s = firstUnpaid < 0 ? Math.max(0, r.rows.length - 3) : firstUnpaid;
      const rows = (insYear === 'NEXT3' ? r.rows.slice(s, s + 3) : (insYear ? r.rows.filter(x => (x.dueDate||'').slice(0,4) === insYear) : r.rows)).map(x => [
        x.period, x.dueDate, (x.annualRate*100).toFixed(3)+'%', x.payment.toFixed(2), x.principalPart.toFixed(2), x.interestPart.toFixed(2), x.remainBalance.toFixed(2), x.status
      ]);
      const csv = '\ufeff' + [cols.join(',')].concat(rows.map(r => r.map(c => /[",]/.test(String(c)) ? '"'+String(c).replace(/"/g,'""')+'"' : c).join(','))).join('\r\n');
      exportJsonFile(csv, '摊还计划-' + r.loan.name + '.csv', '摊还计划已导出', true);
    });
  }

  // 一次性绑定分期相关事件（在初始化区调用）
  function bindInstallmentEvents() {
    if ($('btnAddInstallment')) $('btnAddInstallment').onclick = () => openInstallmentForm();
    if ($('btnInsSync')) $('btnInsSync').onclick = async () => {
      const loans = (ledger.installments || []).filter(x => !x.deleted);
      let added = 0;
      for (const l of loans) { const r = await Store.syncInstallmentRecords(l.id, cfg); added += r.added; }
      toast(added ? ('已补录 ' + added + ' 期到账本明细') : '没有需要补录的期数'); renderAssets(); triggerSync();
    };
    if ($('btnInsDetailBack')) $('btnInsDetailBack').onclick = () => { atab = 'installment'; syncAssetTabs(); };
    if ($('btnInsExportCsv')) $('btnInsExportCsv').onclick = exportInsScheduleCsv;
    if ($('btnPolicyCompare')) $('btnPolicyCompare').onclick = openPolicyCompare;
    if ($('btnAstParams')) $('btnAstParams').onclick = openAstParams;
    if ($('btnAstGoSubjects')) $('btnAstGoSubjects').onclick = () => { atab = 'subjects'; asub = 'asset'; syncAssetTabs(); };
    if ($('btnAstToggleFlows')) $('btnAstToggleFlows').onclick = () => {
      astFlowOpen = !astFlowOpen;
      try { localStorage.setItem('qing_ast_flow_open', astFlowOpen ? '1' : '0'); } catch (e) {}
      renderAstFlowCard();
    };
    if ($('btnInsEditRates')) $('btnInsEditRates').onclick = () => { if (insCurrentLoanId) openInstallmentForm(insCurrentLoanId); };
    if ($('btnInsDeleteLoan')) $('btnInsDeleteLoan').onclick = () => { if (insCurrentLoanId) openDeleteInstallmentModal(insCurrentLoanId); };
    document.querySelectorAll('.ins-dash-card').forEach(el => el.onclick = () => {
      const d = el.dataset.drill;
      if (d === 'networth' || d === 'asset' || d === 'liability') { atab = 'subjects'; asub = (d === 'liability') ? 'liability' : 'asset'; syncAssetTabs(); }
    });
    // 科目表子标签
    document.querySelectorAll('[data-asub]').forEach(b => b.onclick = () => { asub = b.dataset.asub; syncAssetTabs(); });
  }

  // 资产模块分类面板同步：overview/subjects/installment/gold/loan/detail + 科目子标签
  function syncAssetTabs() {
    document.querySelectorAll('[data-atab]').forEach(x => x.classList.toggle('active', x.dataset.atab === atab));
    ['overview','subjects','installment','gold','loan'].forEach(k => { const el = $('atab-' + k); if (el) el.classList.toggle('hidden', k !== atab); });
    const det = $('insDetail'); if (det) det.classList.toggle('hidden', atab !== 'detail');
    document.querySelectorAll('[data-asub]').forEach(x => x.classList.toggle('active', x.dataset.asub === asub));
    ['asset','liability'].forEach(k => { const el = $('asub-' + k); if (el) el.classList.toggle('hidden', k !== asub); });
  }

  function renderLoans() {
    const list = (ledger.loans || []).filter(l => !l.deleted && l.direction === loanFilter);
    $('loanTitle').textContent = loanFilter === 'lend' ? '借出记录（别人欠我）' : '借入记录（我欠别人）';
    $('loanList').innerHTML = list.length ? list.map(l => {
      const cls = l.status === 'open' ? 'open' : 'settled';
      const badge = l.status === 'open' ? '未结清' : '已结清';
      const due = l.dueDate ? '约定 ' + l.dueDate : '';
      return `<div class="loan-item" data-id="${l.id}">
        <div class="l-top"><span class="l-name">${esc(l.person)}</span><span class="l-amt ${loanFilter}">${yuan(l.amount)}</span></div>
        <div class="l-meta"><span class="badge ${cls}">${badge}</span><span>${l.date}</span><span>${due}</span>
          ${l.note ? '<span>' + esc(l.note) + '</span>' : ''}
          <span class="l-actions"><button class="link-btn" data-act="toggle" data-id="${l.id}">${l.status === 'open' ? '标记结清' : '重新打开'}</button><button class="link-btn" data-act="edit" data-id="${l.id}">编辑</button></span></div></div>`;
    }).join('') : `<div class="empty-mini">还没有${loanFilter === 'lend' ? '借出' : '借入'}记录，点右上角添加</div>`;
    $('loanList').querySelectorAll('[data-act="toggle"]').forEach(b => b.onclick = async e => {
      e.stopPropagation();
      const l = ledger.loans.find(x => x.id === b.dataset.id);
      await Store.settleLoan(b.dataset.id, cfg, l.status === 'open');
      toast('已更新'); renderAssets(); triggerSync();
    });
    $('loanList').querySelectorAll('[data-act="edit"]').forEach(b => b.onclick = async e => { e.stopPropagation(); openLoanForm(b.dataset.id); });
  }
  function openAccountForm(kind, id) {
    const isLiab = kind === 'liability';
    const key = isLiab ? 'liabilities' : 'accounts';
    const exist = id ? (ledger[key] || []).find(a => a.id === id) : null;
    const typeOpts = isLiab
      ? [['creditcard','信用卡'],['mortgage','房贷'],['carloan','车贷'],['student','助学贷'],['other','其他']]
      : [['cash','现金'],['bank','银行卡'],['alipay','支付宝'],['wechat','微信'],['invest','投资/证券'],['realestate','房产'],['other','其他']];
    const opts = typeOpts.map(([v, n]) => `<option value="${v}" ${exist && exist.type === v ? 'selected' : ''}>${n}</option>`).join('');
    openModal(`<h3>${exist ? '编辑' : '添加'}${isLiab ? '负债' : '资产'}</h3>
      <div class="field"><label>名称</label><input id="fName" value="${esc(exist ? exist.name : '')}" placeholder="${isLiab ? '例如：招商信用卡' : '例如：微信零钱'}"></div>
      <div class="field"><label>类型</label><select id="fType">${opts}</select></div>
      <div class="field"><label>${isLiab ? '欠款金额' : '当前余额'}（元）</label><input id="fBalance" type="number" step="0.01" value="${exist ? (exist.balance / 100).toFixed(2) : ''}"></div>
      <div class="field"><label>备注（可选）</label><input id="fNote" value="${esc(exist ? exist.note : '')}"></div>
      <div class="btn-row">${exist ? '<button class="btn danger" id="fDelete">删除</button>' : ''}
        <button class="btn ghost" id="fCancel">取消</button><button class="btn" id="fSave">保存</button></div>`);
    $('fCancel').onclick = closeModal;
    if (exist) $('fDelete').onclick = async () => {
      if (!confirm('确定删除？关联此账户的账目会保留但解除关联。')) return;
      await Store.deleteAccount(id, cfg, isLiab ? 'liability' : 'asset');
      closeModal(); toast('已删除'); renderAssets(); triggerSync();
    };
    $('fSave').onclick = async () => {
      const name = $('fName').value.trim();
      if (!name) { toast('请填写名称'); return; }
      const balRaw = $('fBalance').value;
      const bal = parseFloat(balRaw);
      if (balRaw === '' || !isFinite(bal) || bal < 0) { toast(isLiab ? '欠款金额必须是不小于 0 的数字' : '当前余额必须是不小于 0 的数字'); return; }
      const data = { name, type: $('fType').value, balance: bal, note: $('fNote').value };
      if (exist) await Store.updateAccount(id, data, cfg, isLiab ? 'liability' : 'asset');
      else await Store.addAccount(data, cfg, isLiab ? 'liability' : 'asset');
      closeModal(); toast('已保存'); renderAssets(); triggerSync();
    };
  }
  function openLoanForm(id) {
    const exist = id ? (ledger.loans || []).find(x => x.id === id) : null;
    const dir = exist ? exist.direction : loanFilter;
    openModal(`<h3>${exist ? '编辑' : '添加'}借欠款</h3>
      <div class="seg"><button id="lfLend" class="${dir === 'lend' ? 'active income' : ''}">别人欠我</button><button id="lfBorrow" class="${dir === 'borrow' ? 'active' : ''}">我欠别人</button></div>
      <div class="field"><label>${dir === 'lend' ? '借款人' : '债权人'}姓名</label><input id="lfPerson" value="${esc(exist ? exist.person : '')}" placeholder="例如：张三"></div>
      <div class="field"><label>金额（元）</label><input id="lfAmount" type="number" step="0.01" value="${exist ? (exist.amount / 100).toFixed(2) : ''}"></div>
      <div class="row"><div class="field"><label>发生日期</label><input id="lfDate" type="date" value="${exist ? exist.date : today()}"></div>
      <div class="field"><label>约定还款（可选）</label><input id="lfDue" type="date" value="${exist ? exist.dueDate : ''}"></div></div>
      <div class="field"><label>备注（可选）</label><input id="lfNote" value="${esc(exist ? exist.note : '')}"></div>
      <div class="btn-row">${exist ? '<button class="btn danger" id="lfDelete">删除</button>' : ''}
        <button class="btn ghost" id="lfCancel">取消</button><button class="btn" id="lfSave">保存</button></div>`);
    let d = dir;
    const seg = () => { $('lfLend').className = d === 'lend' ? 'active income' : ''; $('lfBorrow').className = d === 'borrow' ? 'active' : ''; };
    $('lfLend').onclick = () => { d = 'lend'; seg(); };
    $('lfBorrow').onclick = () => { d = 'borrow'; seg(); };
    $('lfCancel').onclick = closeModal;
    if (exist) $('lfDelete').onclick = async () => { if (!confirm('确定删除这条借欠款记录？')) return; await Store.deleteLoan(id, cfg); closeModal(); toast('已删除'); renderAssets(); triggerSync(); };
    $('lfSave').onclick = async () => {
      const person = $('lfPerson').value.trim(), amount = parseFloat($('lfAmount').value);
      if (!person || !isFinite(amount) || amount <= 0) { toast('请填写姓名和有效金额'); return; }
      const data = { direction: d, person, amount, date: $('lfDate').value || today(), dueDate: $('lfDue').value, note: $('lfNote').value };
      if (exist) await Store.updateLoan(id, data, cfg); else await Store.addLoan(data, cfg);
      loanFilter = d; syncLoanTabs(); closeModal(); toast('已保存'); renderAssets(); triggerSync();
    };
  }
  function syncLoanTabs() { document.querySelectorAll('[data-loanfilter]').forEach(b => b.classList.toggle('active', b.dataset.loanfilter === loanFilter)); }
  document.querySelectorAll('[data-atab]').forEach(b => b.onclick = () => {
    atab = b.dataset.atab;
    syncAssetTabs();
    // 进入黄金页且开启自动更新时，联网刷新（静默，失败不影响手动价）
    if (atab === 'gold' && ledger && ledger.goldPrice && ledger.goldPrice.autoUpdate === '1') {
      const last = ledger.goldPrice.updatedAt ? Date.parse(ledger.goldPrice.updatedAt) : 0;
      if (!last || Date.now() - last > 60 * 60 * 1000) doRefreshGoldPrice(true); // 1 小时内不重复请求
    }
  });
  document.querySelectorAll('[data-loanfilter]').forEach(b => b.onclick = () => { loanFilter = b.dataset.loanfilter; syncLoanTabs(); renderLoans(); });
  $('btnAddAccount').onclick = () => openAccountForm('asset');
  $('btnAddLiability').onclick = () => openAccountForm('liability');
  $('btnAddLoan').onclick = () => openLoanForm();

  // ---------- 统计 ----------
  const CHART_COLORS = ['#2563eb','#ef4444','#f59e0b','#22c55e','#8b5cf6','#06b6d4','#ec4899','#84cc16','#f97316','#64748b'];

  function renderDonut(donutEl, legendEl, labelEl, totalEl, byCat, total) {
    const arr = Object.entries(byCat).sort((a, b) => b[1] - a[1]);
    totalEl.textContent = arr.length ? `共 ${arr.length} 类` : '';
    labelEl.textContent = '¥' + (total / 100).toFixed(0);
    if (!arr.length) {
      donutEl.style.background = '#eef1f6';
      legendEl.innerHTML = '<div class="muted">暂无数据</div>';
      return;
    }
    let acc = 0;
    const stops = arr.map(([c, v], i) => {
      const start = acc / total * 360; acc += v;
      const end = acc / total * 360;
      return `${CHART_COLORS[i % CHART_COLORS.length]} ${start}deg ${end}deg`;
    }).join(', ');
    donutEl.style.background = `conic-gradient(${stops})`;
    // v23.0 环形百分比结构：金额 + 百分比并列，百分比加粗突出
    legendEl.innerHTML = arr.slice(0, 8).map(([c, v], i) => `<div class="lg-row"><span class="dotc" style="background:${CHART_COLORS[i % CHART_COLORS.length]}"></span><span class="lg-name">${esc(c)}</span><span class="lg-val">${yuan(v)}</span><span class="lg-pct">${(v / total * 100).toFixed(1)}%</span></div>`).join('');
  }

  // v23.0 不再渲染趋势柱状图，仅计算逐月序列供「分析与建议」判断趋势（v24.1 支持按查询口径）
  function calcTrend(allRecs, from, to, amtFn) {
    amtFn = amtFn || effAmount;
    let months;
    if (from && to) {
      let mks = monthsBetween(from, to);
      if (mks.length > 12) mks = mks.slice(-12);
      months = mks.map(mk => { const [y, m] = mk.split('-').map(Number); return { key: mk, label: (m) + '月' }; });
      if (!months.length) months = [{ key: from.slice(0, 7), label: from.slice(5, 7) + '月' }];
    } else {
      const keys = [...new Set(allRecs.map(r => monthKeyOf(r.date)).filter(Boolean))].sort();
      const now = new Date();
      const last6 = [];
      for (let i = 5; i >= 0; i--) {
        const d = new Date(now.getFullYear(), now.getMonth() - i, 1);
        last6.push(`${d.getFullYear()}-${pad2(d.getMonth() + 1)}`);
      }
      const pool = keys.length ? keys.slice(-6) : last6;
      months = pool.map(mk => { const [y, m] = mk.split('-').map(Number); return { key: mk, label: m + '月' }; });
    }
    return months.map(m => {
      const rs = allRecs.filter(r => (r.date || '').startsWith(m.key));
      return { ...m,
        inc: rs.filter(r => r.type === 'income').reduce((s, r) => s + amtFn(r), 0),
        exp: rs.filter(r => r.type === 'expense').reduce((s, r) => s + amtFn(r), 0) };
    });
  }

  // v23.0 统一「合理 / 不合理 / 建议」三分类输出：诊断与行动建议分开，避免同一数据重复出现
  function buildAdvice(recs, income, expense, budget, trendData, netWorth, label, plan, reason, amtFn) {
    amtFn = amtFn || effAmount;
    label = label || '本月';
    const tips = [];
    const add = (bucket, ico, text) => tips.push({ bucket, ico, text });
    // 存钱目标驱动建议（结合目标 / 薪资 / 实际收支 / 应急金）
    if (plan && plan.advice && plan.advice.length) plan.advice.forEach(t => add(t.kind === 'good' ? 'good' : 'tip', t.ico, t.text));
    if (!recs.length) {
      add('tip', '📝', `${label}还没有记录。点底部「记账」记下第一笔，分析与建议会逐步丰富。`);
      return tips;
    }
    // 结余率（结合目标存钱率）
    if (income > 0) {
      const rate = Math.round((income - expense) / income * 100);
      const targetPct = plan && plan.targetSet ? Math.round(plan.targetSavePct) : 30;
      if (rate >= targetPct) add('good', '✅', `${label}结余率 ${rate}%，已达到${plan && plan.targetSet ? '目标 ' + targetPct + '%' : '建议 30%'}，储蓄节奏良好。`);
      else if (rate >= 0) {
        add('bad', '⚠️', `${label}结余率 ${rate}%${plan && plan.targetSet ? '，低于目标 ' + targetPct + '%' : '（建议至少 30%）'}。`);
        add('tip', '📌', `压降支出 ${yuan(Math.round((income * targetPct / 100 - (income - expense)) * 100) / 100)} 即可达到${plan && plan.targetSet ? '目标' : '建议'}存钱率。`);
      } else {
        add('bad', '🚨', `${label}支出已超过收入 ${yuan(expense - income)}，收不抵支。`);
        add('tip', '📌', '先压缩弹性消费，把结余拉回正数，再补存钱额度。');
      }
    }
    // 支出集中度 + 餐饮占比
    const byCat = {};
    recs.filter(r => r.type === 'expense').forEach(r => { byCat[r.category] = (r.category in byCat ? byCat[r.category] : 0) + amtFn(r); });
    const arr = Object.entries(byCat).sort((a, b) => b[1] - a[1]);
    if (arr.length && expense > 0) {
      const [topCat, topVal] = arr[0];
      const pct = Math.round(topVal / expense * 100);
      if (pct >= 40) {
        const cut20 = Math.round(topVal * 0.2 * 100) / 100;
        add('bad', '📊', `「${topCat}」占${label}支出 ${pct}%（${yuan(topVal)}），是最大开支项，集中度偏高。`);
        add('tip', '📌', `「${topCat}」若压降 20%，可多存 ${yuan(cut20)}。`);
      }
      const food = byCat['餐饮'] || 0;
      if (food / expense >= 0.3) {
        const save = Math.round((food - expense * 0.25) * 100) / 100;
        add('bad', '🍚', `餐饮占 ${Math.round(food / expense * 100)}%（${yuan(food)}），高于常见 25% 水平。`);
        add('tip', '📌', `餐饮降到 25% 可省 ${yuan(save)}/月。`);
      }
    }
    // 预算
    if (budget > 0) {
      const used = Math.round(expense / budget * 100);
      if (used >= 100) {
        add('bad', '🎯', `${label}预算已超支 ${yuan(expense - budget)}（已用 ${used}%）。`);
        add('tip', '📌', '下月把预算或支出同步下调，避免挤占存钱额度。');
      } else if (used >= 80) {
        add('bad', '🎯', `预算已用 ${used}%，剩余 ${yuan(budget - expense)}，后续空间偏紧。`);
        add('tip', '📌', '控制后续开支节奏，优先保障固定支出与存钱。');
      } else add('good', '🎯', `预算使用 ${used}%，剩余 ${yuan(budget - expense)}，可考虑把未用额度转入存钱。`);
    } else add('tip', '🎯', `还没设置${label}预算，可在上方设一个预算，或按存钱目标反推支出上限。`);
    // 收入来源单一
    const incomeCats = {};
    recs.filter(r => r.type === 'income').forEach(r => { incomeCats[r.category] = (incomeCats[r.category] || 0) + amtFn(r); });
    const incArr = Object.entries(incomeCats).sort((a, b) => b[1] - a[1]);
    if (incArr.length === 1 && income > 0 && incArr[0][1] / income >= 0.85) {
      add('bad', '💰', `${label}收入全部来自「${incArr[0][0]}」，来源较单一。`);
      add('tip', '📌', '若存钱有缺口，增加一项副业收入是最有效的补充。');
    }
    // 趋势（不再画图，仅以数据辅助判断）
    if (trendData && trendData.length >= 2) {
      const last = trendData[trendData.length - 1], prev = trendData[trendData.length - 2];
      if (prev && prev.exp > 0 && last.exp > 0) {
        const chg = Math.round((last.exp - prev.exp) / prev.exp * 100);
        if (chg > 20) add('bad', '📈', `${label}末期支出比上月增加 ${chg}%（${yuan(last.exp - prev.exp)}），存在集中消费。`);
        else if (chg < -20) add('good', '📉', `${label}末期支出比上月减少 ${Math.abs(chg)}%（${yuan(prev.exp - last.exp)}），节流有成效。`);
      }
    }
    // 净资产
    if (netWorth < 0) {
      add('bad', '💸', `当前净资产为 ${yuan(Math.abs(netWorth))}（负债大于资产）。`);
      add('tip', '📌', '优先偿还高息负债，再加速储蓄。');
    } else if (netWorth > 0) add('good', '🏦', `当前净资产 ${yuan(netWorth)}，财务状况稳健。`);
    return tips;
  }

  // —— v20.9 年度存钱计划 · 薪资规划（表单双输入联动 + 百分比划分 + 后续方案）——
  const spYuan = v => yuan(Math.round((Number(v) || 0) * 100));
  let spIncomeCache = 0;
  function syncSpTargets(source) {
    if (!$('spIncome') || !$('spMode') || !$('spAnnual') || !$('spPercent')) return;
    const inc = parseFloat($('spIncome').value) || spIncomeCache;
    const base = inc > 0 ? inc * 12 : 0;
    const mode = $('spMode').value;
    const p = parseFloat($('spPercent').value), a = parseFloat($('spAnnual').value);
    if (base > 0) {
      if (source === 'percent' || (source === 'income' && mode === 'percent')) {
        if (isFinite(p) && p >= 0) $('spAnnual').value = Math.round(base * Math.min(100, p) / 100 * 100) / 100;
      } else if (source === 'annual' || (source === 'income' && mode === 'amount')) {
        if (isFinite(a) && a >= 0) $('spPercent').value = Math.round(a / base * 1000) / 10;
      }
    }
    $('spAnnualField').classList.toggle('sp-active', mode === 'amount');
    $('spPercentField').classList.toggle('sp-active', mode === 'percent');
  }
  let lastPlan = null, lastExpenseByCat = {}, spModalOpen = false;
  let spTab = 'plan', spCheckMonth = '';
  // v21.2 存钱计划工作台：分析页与资产总览双入口打开同一弹框，含「目标与固定支出 / 每月记录 / 超支·合理」三页
  function openSavingsModal(tab) {
    spModalOpen = true;
    spTab = tab || 'plan';
    salEditId = ''; salDraftItems = salNewDraft(); salDraftTotal = ''; salDraftTotalMode = 'net'; salTplMgr = false; salEditTplId = '';
    if (!spCheckMonth) spCheckMonth = curMonth();
    $('modal').classList.add('sp-workbench');
    openModal(`<h3>🎯 存钱计划工作台</h3>
      <div class="hint">设定存钱目标与每月固定支出，本月收入/支出自动纳入计划；创建后可逐月查看记录，并核对哪里超支、哪里合理。只做规划与核对，不改动已录入数据。</div>
      <div class="sp-tabs" id="spTabs">
        <button data-sptab="plan" class="${spTab === 'plan' ? 'active' : ''}" title="目标与固定支出">🎯 目标</button>
        <button data-sptab="months" class="${spTab === 'months' ? 'active' : ''}" title="每月记录">📅 月度</button>
        <button data-sptab="check" class="${spTab === 'check' ? 'active' : ''}" title="超支 / 合理核对">⚖️ 核对</button>
        <button data-sptab="salary" class="${spTab === 'salary' ? 'active' : ''}" title="薪资记录与组成明细">💼 薪资</button>
      </div>
      <div id="spPlanBox"></div>
      <div class="btn-row" style="margin-top:16px"><button class="btn ghost" id="btnSpClose" style="flex:1">关闭</button></div>`);
    bindSpForm();
    refreshSpWorkbench();
  }
  async function refreshSpWorkbench() {
    if (!spModalOpen || !$('spPlanBox')) return;
    const l = await Store.getLedger();
    ledger = l;
    const plan = Store.computeSavingsPlan(l, { month: spCheckMonth || curMonth() });
    lastPlan = plan;
    renderSavingsPlan(l, plan);
  }
  function bindSpForm() {
    if ($('btnSpClose')) $('btnSpClose').onclick = () => { $('modal').classList.remove('sp-workbench'); closeModal(); };
    if ($('spTabs')) $('spTabs').querySelectorAll('[data-sptab]').forEach(b => b.onclick = () => {
      spTab = b.dataset.sptab;
      $('spTabs').querySelectorAll('[data-sptab]').forEach(x => x.classList.toggle('active', x === b));
      refreshSpWorkbench();
    });
    if ($('spCheckSel')) $('spCheckSel').onchange = () => { spCheckMonth = $('spCheckSel').value; refreshSpWorkbench(); };
    if ($('spIncomeMode')) $('spIncomeMode').onchange = () => {
      const manual = $('spIncomeMode').value === 'manual';
      $('spIncome').readOnly = !manual;
      if (!manual) $('spIncome').value = lastPlan && lastPlan.income > 0 ? lastPlan.income : '';
      else if (!$('spIncome').value && lastPlan && lastPlan.income > 0) $('spIncome').value = lastPlan.income;
      $('spIncome').title = manual ? '手动指定月税后薪资' : '自动来自已保存的薪资记录，切换到「手动填写」可自行输入';
    };
    if ($('btnSpGoSalary')) $('btnSpGoSalary').onclick = () => {
      spTab = 'salary';
      if ($('spTabs')) $('spTabs').querySelectorAll('[data-sptab]').forEach(x => x.classList.toggle('active', x.dataset.sptab === 'salary'));
      refreshSpWorkbench();
    };
    if ($('btnSpSave')) $('btnSpSave').onclick = async () => {
      const incomeMode = $('spIncomeMode') ? $('spIncomeMode').value : 'salary';
      const inc = incomeMode === 'manual' ? Math.max(0, parseFloat($('spIncome').value) || 0) : 0;
      const mode = $('spMode').value === 'percent' ? 'percent' : 'amount';
      const base = (inc > 0 ? inc : (spIncomeCache || 0)) * 12;
      let annual = Math.max(0, parseFloat($('spAnnual').value) || 0);
      let pct = Math.min(100, Math.max(0, parseFloat($('spPercent').value) || 0));
      if (mode === 'percent' && base > 0) annual = Math.round(base * pct / 100 * 100) / 100;
      else if (base > 0 && annual > 0) pct = Math.round(annual / base * 1000) / 10;
      await Store.setSavingsPlan({ monthlyIncome: inc, incomeMode, annualTarget: annual, savePercent: pct, mode }, cfg);
      toast('存钱计划已保存'); await renderStats(); triggerSync();
      refreshSpWorkbench();
    };
    // v21.3：快捷百分比只把数字填进输入框（并联动换算「一年计划存」），不自动保存、不覆盖已设计划
    $('modal').querySelectorAll('.sp-quick').forEach(b => b.onclick = () => {
      const pct = Number(b.dataset.spQuick) || 30;
      if ($('spMode')) $('spMode').value = 'percent';
      if ($('spPercent')) $('spPercent').value = pct;
      syncSpTargets('percent');
      $('modal').querySelectorAll('.sp-quick').forEach(x => x.classList.toggle('active', x === b));
      toast(`已填入 ${pct}%，点「保存存钱计划」后生效`);
    });
    if ($('btnFxAdd')) $('btnFxAdd').onclick = async () => {
      const name = String($('fxName').value || '').trim();
      const amount = Math.max(0, parseFloat($('fxAmount').value) || 0);
      const category = $('fxCat').value || '';
      if (!name || !(amount > 0)) { toast('请填写固定支出名称和金额'); return; }
      const cur = (ledger && ledger.savingsPlan && ledger.savingsPlan.fixedExpenses) || [];
      const list = Store.computeSavingsPlan ? normFixedForUI(cur) : cur;
      list.push({ id: 'fx' + Date.now().toString(36), name, amount, category });
      await Store.setSavingsPlan({ fixedExpenses: list }, cfg);
      toast('已添加固定支出'); await renderStats(); triggerSync(); refreshSpWorkbench();
    };
    $('modal').querySelectorAll('[data-fx-del]').forEach(b => b.onclick = async () => {
      const id = b.dataset.fxDel;
      const cur = (ledger && ledger.savingsPlan && ledger.savingsPlan.fixedExpenses) || [];
      const list = normFixedForUI(cur).filter(x => x.id !== id);
      await Store.setSavingsPlan({ fixedExpenses: list }, cfg);
      toast('已移除固定支出'); await renderStats(); triggerSync(); refreshSpWorkbench();
    });
    $('modal').querySelectorAll('[data-fx-edit]').forEach(b => b.onclick = async () => {
      const cur = normFixedForUI((ledger && ledger.savingsPlan && ledger.savingsPlan.fixedExpenses) || []);
      const item = cur.find(x => x.id === b.dataset.fxEdit);
      if (!item) return;
      const v = prompt(`「${item.name}」每月固定支出金额（元）`, String(item.amount));
      if (v == null) return;
      const amount = Math.round(Math.max(0, parseFloat(v) || 0) * 100) / 100;
      if (!(amount > 0)) { toast('金额须大于 0'); return; }
      item.amount = amount;
      await Store.setSavingsPlan({ fixedExpenses: cur }, cfg);
      toast('已按手填金额更新，后续分期调整不会覆盖');
      await renderStats(); triggerSync(); refreshSpWorkbench();
    });
    $('modal').querySelectorAll('[data-sp-month-toggle]').forEach(b => b.onclick = () => {
      const d = $('modal').querySelector('[data-sp-month-detail="' + b.dataset.spMonthToggle + '"]');
      if (d) { d.classList.toggle('hidden'); b.textContent = d.classList.contains('hidden') ? '展开明细 ›' : '收起明细 ‹'; }
    });
    bindSalaryForm();
  }
  function normFixedForUI(list) {
    if (!Array.isArray(list)) return [];
    return list.map((x, i) => {
      const o = { id: String(x.id || ('fx' + i)), name: String(x.name || ''), amount: Number(x.amount) || 0, category: String(x.category || '') };
      if (x.loanId) o.loanId = String(x.loanId);
      if (x.manualAmount) o.manualAmount = true;
      return o;
    });
  }
  function statusTag(status) {
    const map = {
      ontrack: ['已达标', 'sp-tag-good'], close: ['接近达标', 'sp-tag-close'], behind: ['有缺口', 'sp-tag-bad'],
      none: ['待设定', 'sp-tag-none'], no_target: ['未设目标', 'sp-tag-none'], infeasible: ['目标过高', 'sp-tag-bad'],
      over: ['超支', 'sp-tag-bad'], short: ['未达标', 'sp-tag-bad'], ok: ['合理', 'sp-tag-good'], low: ['偏低', 'sp-tag-close']
    };
    const v = map[status] || ['—', 'sp-tag-none'];
    return `<span class="sp-tag ${v[1]}">${v[0]}</span>`;
  }
  function renderSavingsPlan(l, plan) {
    if (!$('spPlanBox')) return;
    const sp = l.savingsPlan || Store.defaultSavingsPlan();
    spIncomeCache = plan.income;
    if (spTab === 'plan') renderSpPlanTab(sp, plan);
    else if (spTab === 'months') renderSpMonthsTab(sp, plan);
    else if (spTab === 'check') renderSpCheckTab(sp, plan);
    else renderSpSalaryTab(sp, plan);
    bindSpForm();
  }
  // —— 页1：目标与固定支出 ——
  function renderSpPlanTab(sp, plan) {
    const statusInfo = {
      none: ['待设定', 'sp-s-none', '设定一年存钱金额或存钱百分比后，自动按薪资生成划分与方案'],
      ontrack: ['已达标', 'sp-s-good', '按当前收支节奏可以完成存钱目标'],
      close: ['接近达标', 'sp-s-close', '再收紧一点支出即可达标'],
      behind: ['有缺口', 'sp-s-warn', '需要压缩支出或增加收入来补齐缺口'],
      infeasible: ['目标过高', 'sp-s-warn', '存钱率超过 70%，已按 80% 可持续上限给出替代方案']
    }[plan.status] || ['待设定', 'sp-s-none', ''];
    const metric = (v, l, cls) => `<div class="sp-metric${cls ? ' ' + cls : ''}"><div class="v">${v}</div><div class="l">${l}</div></div>`;
    const bar = plan.allocation.map(a => `<span style="width:${a.pct}%;background:${a.color}" title="${esc(a.name)} ${a.pct}%"></span>`).join('');
    const allocRows = plan.allocation.map(a => `<div class="sp-alloc-row">
      <div class="sp-alloc-top"><span class="sp-dot" style="background:${a.color}"></span><span class="nm">${esc(a.name)}</span>
      <span class="pct">${a.pct}%</span><span class="amt">${spYuan(a.amount)}<small>/月</small></span></div>
      <div class="sp-alloc-desc">${esc(a.desc)}</div>
    </div>`).join('');
    const emergency = plan.emergencyTarget > 0 ? `<div class="sp-emergency">
      🛟 <b>应急备用金</b>：目标 ${plan.emergencyMonths} 个月必要支出 = <b>${spYuan(plan.emergencyTarget)}</b>，
      现有现金类 ${spYuan(plan.cashNow)}，${plan.emergencyGap > 0
        ? `还差 <b>${spYuan(plan.emergencyGap)}</b>，每月先从储蓄拨 ${spYuan(plan.emergencyMonthly)}，其余 ${spYuan(plan.longTermMonthly)} 作长期储蓄/投资`
        : '已备足，储蓄可全额转入长期目标'}。
    </div>` : '';
    const steps = plan.steps.length ? `<div class="sp-steps"><div class="sp-sub">📌 后续执行方案</div>
      <ol>${plan.steps.map(s => `<li>${esc(s)}</li>`).join('')}</ol></div>` : '';
    const expCats = (ledger && ledger.categories && ledger.categories.expense) || [];
    const catOpts = ['<option value="">不关联（按名称自动匹配分类）</option>'].concat(expCats.map(c => `<option value="${esc(c)}">${esc(c)}</option>`)).join('');
    const fxRows = (plan.fixedItems || []).length ? plan.fixedItems.map(fx => `<div class="sp-fx-row">
      <div class="sp-fx-main"><b>${esc(fx.name)}</b>${fx.loanId ? '<span class="sp-fx-loan">🏦 分期自动</span>' : ''}${fx.manualAmount ? '<span class="sp-fx-manual">手填金额</span>' : ''}<span class="sp-fx-cat">${fx.category ? '关联：' + esc(fx.category) : '自动匹配'}</span></div>
      <span class="sp-fx-amt">${spYuan(fx.amount)}<small>/月</small></span>
      <button class="btn ghost small" data-fx-edit="${esc(fx.id)}" title="手动改金额">✏️</button>
      <button class="btn ghost small" data-fx-del="${esc(fx.id)}" title="移除">✕</button>
    </div>`).join('') : '<div class="sp-fx-empty">还没有固定支出。把房租、房贷、物业、保险等每月必付项加进来，或在「资产 → 分期」新增房贷等贷款（自动计入月供），计划会自动优先预留，并在「超支 / 合理」页逐项核对实际花费。</div>';
    $('spPlanBox').innerHTML = `
      <div class="sp-src-row">
        <label>月薪来源</label>
        <select id="spIncomeMode"><option value="salary">📋 自动取薪资记录</option><option value="manual">✏️ 手动填写</option></select>
        <button class="link-btn" id="btnSpGoSalary" type="button">去记薪资 ›</button>
      </div>
      <div class="row" style="margin-top:8px">
        <div class="field"><label>月税后薪资（元）</label><input id="spIncome" type="number" inputmode="decimal" min="0" step="0.01" placeholder="留空自动取薪资记录或账本参数"></div>
        <div class="field"><label>目标方式</label><select id="spMode"><option value="amount">按一年存多少钱</option><option value="percent">按想存住的百分比</option></select></div>
      </div>
      <div class="row">
        <div class="field" id="spAnnualField"><label>一年计划存（元）</label><input id="spAnnual" type="number" inputmode="decimal" min="0" step="0.01" placeholder="例如 36000"></div>
        <div class="field" id="spPercentField"><label>想存住薪资的（%）</label><input id="spPercent" type="number" inputmode="decimal" min="0" max="100" step="0.1" placeholder="例如 30"></div>
      </div>
      <div class="btn-row" style="margin:2px 0 10px">
        <button class="btn small" id="btnSpSave" style="flex:1">💾 保存存钱计划</button>
        <button class="btn ghost small sp-quick" data-sp-quick="20" title="只填入 20% 到输入框，点「保存存钱计划」后才生效">存 20%</button>
        <button class="btn ghost small sp-quick" data-sp-quick="30" title="只填入 30% 到输入框，点「保存存钱计划」后才生效">存 30%</button>
        <button class="btn ghost small sp-quick" data-sp-quick="50" title="只填入 50% 到输入框，点「保存存钱计划」后才生效">存 50%</button>
      </div>
      <div class="hint" id="spIncomeSource" style="margin-bottom:8px"></div>
      <div class="sp-status ${statusInfo[1]}"><b>${statusInfo[0]}</b><span>${esc(statusInfo[2])}</span></div>
      <div class="sp-metrics">
        ${metric(spYuan(plan.income), '月税后薪资')}
        ${metric(spYuan(plan.annualTarget), '一年计划存')}
        ${metric(spYuan(plan.monthlySave), '每月需存')}
        ${metric(Math.round(plan.targetSavePct * 10) / 10 + '%', '目标存钱率')}
        ${metric(spYuan(plan.actualMonthlySave), '实际月结余', plan.gap > 0 ? 'sp-v-warn' : 'sp-v-good')}
        ${metric(plan.gap > 0 ? spYuan(plan.gap) : '已达标', '距目标缺口', plan.gap > 0 ? 'sp-v-warn' : 'sp-v-good')}
      </div>
      <div class="sp-fixed-card">
        <div class="sp-sub" style="margin-top:0">🧱 每月固定支出 <span class="sp-fx-total">${plan.fixedItems.length} 项 · 合计 ${spYuan(plan.fixedTotal)}/月</span></div>
        <div class="sp-fx-list">${fxRows}</div>
        <div class="sp-fx-form">
          <input id="fxName" type="text" placeholder="名称，如 房租 / 房贷">
          <input id="fxAmount" type="number" inputmode="decimal" min="0" step="0.01" placeholder="金额(元)">
          <select id="fxCat">${catOpts}</select>
          <button class="btn small" id="btnFxAdd">+ 添加</button>
        </div>
        <div class="hint" style="margin:6px 0 0">关联分类后，按该分类的实际支出核对；不关联则按名称自动匹配账本分类。固定支出优先计入必要支出，超出时先压缩弹性消费、再缩减可存金额。</div>
      </div>
      <div class="sp-sub">📐 按薪资的百分比金额划分（合计 100%）</div>
      <div class="sp-bar">${bar}</div>
      <div class="sp-alloc">${allocRows}</div>
      ${emergency}
      ${steps}`;
    // v21.3：表单回填必须放在 innerHTML 赋值之后，否则 $() 拿不到新建的输入框，导致打开工作台时回显为空
    const incMode = plan.incomeMode === 'manual' ? 'manual' : 'salary';
    if ($('spIncomeMode')) $('spIncomeMode').value = incMode;
    if ($('spIncome')) {
      $('spIncome').value = incMode === 'salary' ? (plan.income > 0 ? plan.income : '') : (sp.monthlyIncome > 0 ? sp.monthlyIncome : '');
      $('spIncome').readOnly = incMode === 'salary';
      $('spIncome').title = incMode === 'salary' ? '自动来自已保存的薪资记录，切换到「手动填写」可自行输入' : '手动指定月税后薪资';
    }
    if ($('spMode')) $('spMode').value = plan.mode;
    if ($('spAnnual')) $('spAnnual').value = plan.annualTarget > 0 ? plan.annualTarget : '';
    if ($('spPercent')) $('spPercent').value = plan.savePercent > 0 ? plan.savePercent : '';
    $('spIncomeSource').textContent = `薪资基数：${spYuan(plan.income)}/月（${plan.incomeSource}）` +
      (plan.sampleMonths ? ` · 取 ${plan.sampleMonths} 个月平均` : '') +
      (plan.salaryCount ? ` · 已保存 ${plan.salaryCount} 条薪资记录` : ' · 到「💼 薪资」页记录每月实发与组成明细');
    syncSpTargets();
  }
  // —— 页4：薪资独立记录（每月金额不同 + 组成明细 + 补税/退税；存钱计划直接调用）——
  let salEditId = '', salDraftItems = [], salTplMgr = false, salEditTplId = '', salDraftTotal = '', salDraftTotalMode = 'net';
  function salNewDraft() {
    return [
      { name: '基本工资', amount: '', dir: 'plus' },
      { name: '绩效奖金', amount: '', dir: 'plus' },
      { name: '社保', amount: '', dir: 'minus' },
      { name: '公积金', amount: '', dir: 'minus' },
      { name: '个税', amount: '', dir: 'minus' },
      { name: '补税', amount: '', dir: 'tax_back' },
      { name: '退税', amount: '', dir: 'tax_refund' }
    ];
  }
  function salCalcDraft() {
    return Store.salarySummary({ items: salDraftItems.map(i => ({ name: i.name, amount: parseFloat(i.amount) || 0, dir: i.dir })) });
  }
  // v21.8 总金额找平：差额只放在唯一的「其他部分」自动行；先剔除旧自动行算基数，重复触发也幂等
  function salOtherCalc() {
    const keep = salDraftItems.filter(i => !i._autoOther && String(i.name || '').trim() !== Store.SALARY_OTHER_NAME)
      .map(i => ({ name: i.name, amount: parseFloat(i.amount) || 0, dir: i.dir }));
    return Store.salaryTotalDiff(keep, salDraftTotal, salDraftTotalMode);
  }
  function updateSalTotalHint() {
    const el = $('salTotalHint'); if (!el) return;
    const d = salOtherCalc();
    if (!d.hasTotal) {
      el.innerHTML = '填总金额后，找不到对应明细的差额会自动记入「其他部分」（正差额补应发、负差额补扣缴）；留空则不启用自动找平。';
      el.classList.remove('is-ok');
      return;
    }
    el.classList.add('is-ok');
    const baseTxt = `${d.mode === 'gross' ? '应发' : '实发'}口径明细合计 <b>${spYuan(d.base)}</b>`;
    if (Math.abs(d.diff) >= 0.005) {
      const dirTxt = d.mode === 'gross' ? (d.diff > 0 ? '其他部分·应发' : '其他部分（应发调减）') : (d.dir === 'plus' ? '其他部分·应发' : '其他部分·扣缴');
      el.innerHTML = `${baseTxt} · 差额 <b class="sal-diff-v">${d.diff > 0 ? '+' : '−'}${spYuan(d.amount)}</b> → 已自动记入「${dirTxt}」`;
    } else {
      el.innerHTML = `${baseTxt} · 差额 <b>¥0.00</b>，明细与总金额正好一致（无需其他部分）`;
    }
  }
  function updateSalSum() {
    if ($('salSum')) {
      const s = salCalcDraft();
      $('salSum').innerHTML = `<span>应发 <b>${spYuan(s.gross)}</b></span><span>扣缴 <b>−${spYuan(s.deduction)}</b></span>` +
        (s.taxRefund > 0 ? `<span>退税 <b>+${spYuan(s.taxRefund)}</b></span>` : '') +
        (s.taxBack > 0 ? `<span>补税 <b>−${spYuan(s.taxBack)}</b></span>` : '') +
        `<span class="sal-sum-net">实发 <b>${spYuan(s.net)}</b></span>`;
    }
    updateSalTotalHint();
  }
  function salItemHtml(it, i) {
    if (it._autoOther) {
      return `<div class="sal-item sal-item-auto" data-sal-idx="${i}" data-sal-other="1">
        <input class="sal-nm" type="text" value="${esc(it.name)}" readonly title="由总金额自动计算的差额部分">
        <input class="sal-amt" type="number" value="${esc(it.amount)}" readonly>
        <select class="sal-dir" disabled>${Store.SALARY_DIRS.map(d => `<option value="${d}"${it.dir === d ? ' selected' : ''}>${Store.SALARY_DIR_NAMES[d]}</option>`).join('')}</select>
        <span class="sal-auto-tag" title="自动找平行；清空总金额即可取消">自动</span>
      </div>`;
    }
    return `<div class="sal-item" data-sal-idx="${i}">
      <input class="sal-nm" type="text" placeholder="项目名" value="${esc(it.name)}">
      <input class="sal-amt" type="number" inputmode="decimal" min="0" step="0.01" placeholder="金额" value="${it.amount === '' ? '' : esc(it.amount)}">
      <select class="sal-dir">${Store.SALARY_DIRS.map(d => `<option value="${d}"${it.dir === d ? ' selected' : ''}>${Store.SALARY_DIR_NAMES[d]}</option>`).join('')}</select>
      <button class="btn ghost small sal-del" type="button" title="删除此项">✕</button>
    </div>`;
  }
  function salItemsHtml() {
    return salDraftItems.map((it, i) => salItemHtml(it, i)).join('');
  }
  function renderSalItems() {
    const box = $('salItems'); if (!box) return;
    box.innerHTML = salItemsHtml();
    bindSalItemEvents();
    updateSalSum();
  }
  function syncSalDraftTotal() {
    const d = salOtherCalc();
    const before = salDraftItems.length;
    salDraftItems = salDraftItems.filter(i => {
      if (i._autoOther) return false;
      if (d.hasTotal && String(i.name || '').trim() === Store.SALARY_OTHER_NAME) return false;
      return true;
    });
    if (d.hasTotal && Math.abs(d.diff) >= 0.005) {
      salDraftItems.push({ name: Store.SALARY_OTHER_NAME, amount: d.itemAmount, dir: d.dir, _autoOther: true });
    }
    // 只增删/改写「其他部分」自动行节点并刷新索引，绝不重建普通明细行，输入时不丢焦点
    const box = $('salItems');
    if (box) {
      const normalDomCount = box.querySelectorAll('.sal-item:not([data-sal-other])').length;
      const normalDraftCount = salDraftItems.filter(i => !i._autoOther).length;
      const autoDomCount = box.querySelectorAll('[data-sal-other]').length;
      if (normalDomCount !== normalDraftCount || autoDomCount > 1) { renderSalItems(); return; }
      const curAuto = salDraftItems.find(i => i._autoOther);
      const oldNode = box.querySelector('[data-sal-other]');
      const oldIdx = curAuto ? salDraftItems.indexOf(curAuto) : -1;
      if (oldNode && curAuto) {
        oldNode.querySelector('.sal-amt').value = curAuto.amount;
        oldNode.querySelector('.sal-dir').value = curAuto.dir;
        // 自动行固定排在末尾（appendChild 移动 readonly 节点，绝不影响普通输入框焦点）
        if (box.lastElementChild !== oldNode) box.appendChild(oldNode);
      } else if (oldNode && !curAuto) {
        oldNode.remove();
      } else if (!oldNode && curAuto) {
        box.insertAdjacentHTML('beforeend', salItemHtml(curAuto, oldIdx));
      }
      box.querySelectorAll('.sal-item').forEach((row, idx) => { row.dataset.salIdx = idx; });
      bindSalItemEvents();
    }
    updateSalSum();
  }
  function refreshSalDraftWithTotal() { renderSalItems(); syncSalDraftTotal(); }
  function bindSalItemEvents() {
    const box = $('salItems'); if (!box) return;
    box.querySelectorAll('.sal-item').forEach(row => {
      const i = Number(row.dataset.salIdx);
      if (row.dataset.salOther === '1' || (salDraftItems[i] && salDraftItems[i]._autoOther)) return;
      row.querySelector('.sal-nm').oninput = e => { if (salDraftItems[i]) salDraftItems[i].name = e.target.value; };
      row.querySelector('.sal-amt').oninput = e => { if (salDraftItems[i]) salDraftItems[i].amount = e.target.value; syncSalDraftTotal(); };
      row.querySelector('.sal-dir').onchange = e => { if (salDraftItems[i]) salDraftItems[i].dir = e.target.value; syncSalDraftTotal(); };
      row.querySelector('.sal-del').onclick = () => { salDraftItems.splice(i, 1); refreshSalDraftWithTotal(); };
    });
  }
  function renderSpSalaryTab(sp, plan) {
    const info = Store.salaryMonthlyAverages(ledger, 6);
    const list = info.items;
    const taxNet = Math.round(list.reduce((s, r) => s + (r.taxNet || 0), 0) * 100) / 100;
    const metric = (v, l, cls) => `<div class="sp-metric${cls ? ' ' + cls : ''}"><div class="v">${v}</div><div class="l">${l}</div></div>`;
    const recsHtml = list.length ? list.map(r => {
      const s = Store.salarySummary(r);
      const parts = s.items.filter(i => i.amount !== 0).map(i => `${esc(i.name)} ${Store.SALARY_DIR_NAMES[i.dir]} ${i.amount < 0 ? '−' + spYuan(Math.abs(i.amount)) : spYuan(i.amount)}`).join(' · ');
      const detail = `<div class="sal-detail">
        ${r.totalAmount !== null && r.totalAmount !== undefined ? `<div class="sal-detail-row"><span>填报${r.totalMode === 'gross' ? '应发' : '实发'}总额</span><b>${spYuan(r.totalAmount)}</b></div>` : ''}
        <div class="sal-detail-row"><span>应发合计</span><b>${spYuan(s.gross)}</b></div>
        <div class="sal-detail-row"><span>扣缴合计（社保/公积金/个税）</span><b>− ${spYuan(s.deduction)}</b></div>
        <div class="sal-detail-row"><span>退税</span><b>+ ${spYuan(s.taxRefund)}</b></div>
        <div class="sal-detail-row"><span>补税</span><b>− ${spYuan(s.taxBack)}</b></div>
        <div class="sal-detail-row sal-net"><span>本月实发</span><b>${spYuan(s.net)}</b></div>
        <div class="sal-detail-items">${parts || '无组成明细'}</div>
        ${r.note ? `<div class="sal-note">备注：${esc(r.note)}</div>` : ''}
      </div>`;
      return `<div class="sal-rec">
        <div class="sal-rec-head">
          <div><b>${esc(r.month)}</b> <span class="sal-pay">${r.payDate ? '发放 ' + esc(r.payDate) : ''}</span>
            ${s.taxNet !== 0 ? `<span class="sal-tax-tag ${s.taxNet > 0 ? 'good' : 'bad'}">${s.taxNet > 0 ? '净退税 ' : '净补税 '}${spYuan(Math.abs(s.taxNet))}</span>` : ''}</div>
          <div class="sal-rec-right"><b class="sal-net-v">${spYuan(s.net)}</b>
            <button class="btn ghost small" data-sal-edit="${esc(r.id)}">改</button>
            <button class="btn ghost small" data-sal-del="${esc(r.id)}">✕</button>
            <button class="btn ghost small" data-sal-toggle="${esc(r.id)}">明细 ›</button>
          </div>
        </div>
        <div class="sal-rec-detail hidden" data-sal-detail="${esc(r.id)}">${detail}</div>
      </div>`;
    }).join('') : '<div class="hint">还没有薪资记录。每月实发不同、或有补税退税时，把当月薪资组成逐项记下来，存钱计划会自动调用这里的实发月均。</div>';
    const tpls = Store.salaryTemplatesOf(ledger);
    const tplOptions = `<option value="">📋 套用模板（含固定金额）…</option>` +
      tpls.map(t => `<option value="${esc(t.id)}">${t.builtin ? '★ ' : ''}${esc(t.name)}</option>`).join('');
    const tplMgrHtml = salTplMgr ? `
      <div class="sal-tpl-mgr">
        <div class="sp-sub" style="margin-top:0">⚙️ 薪资组成模板管理</div>
        <div class="hint">把每月固定的薪资组成（项目名 + 金额 + 类别）保存为模板，之后每月一键套用，只需改动绩效 / 补税等变动项；自定义模板可随时修改或删除，跨设备同步。</div>
        <div class="sal-tpl-list">${tpls.length ? tpls.map(t => `
          <div class="sal-tpl-row">
            <div class="sal-tpl-info"><b>${t.builtin ? '★ ' : ''}${esc(t.name)}</b>
              <span class="muted">${t.items.length} 项 · ${esc(t.items.slice(0, 4).map(i => i.name).join('、'))}${t.items.length > 4 ? '…' : ''}</span></div>
            <div class="sal-tpl-actions">
              <button class="btn ghost small" data-tpl-apply="${esc(t.id)}">套用</button>
              ${t.builtin ? '' : `<button class="btn ghost small" data-tpl-edit="${esc(t.id)}">改</button><button class="btn ghost small" data-tpl-del="${esc(t.id)}">✕</button>`}
            </div>
          </div>`).join('') : '<div class="empty">暂无模板</div>'}</div>
        <div class="sal-tpl-save">
          <div class="field"><label>${salEditTplId ? '修改模板名称' : '新模板名称'}</label>
            <input id="salTplName" type="text" placeholder="例如：标准月薪（固定组成）" value="${esc((tpls.find(t => t.id === salEditTplId) || {}).name || '')}"></div>
          <div class="hint">把下方编辑区的组成明细${salEditTplId ? '更新到所选模板' : '保存为新模板'}（含固定金额），可每月重复使用。</div>
          <div class="btn-row">
            <button class="btn small" id="btnSalTplSaveCurrent" style="flex:1">${salEditTplId ? '💾 更新模板' : '💾 保存当前明细为模板'}</button>
            ${salEditTplId ? '<button class="btn ghost small" id="btnSalTplCancelEdit">取消修改</button>' : ''}
            <button class="btn ghost small" id="btnSalTplBack">返回薪资记录</button>
          </div>
        </div>
        <div class="sp-sub">当前组成明细（可编辑后保存为模板）</div>
        <div class="sal-items" id="salItems">${salItemsHtml()}</div>
        <div class="btn-row"><button class="btn ghost small" id="btnSalAddItem" type="button">+ 添加组成项</button></div>
        <div class="sal-sum" id="salSum"></div>
      </div>` : `
      <div class="sal-form">
        <div class="sp-sub" style="margin-top:0">${salEditId ? '✏️ 编辑薪资记录' : '➕ 记录每月薪资'}</div>
        <div class="row">
          <div class="field"><label>薪资月份</label><input id="salMonth" type="month" value="${esc(curMonth())}"></div>
          <div class="field"><label>发放日期（可选）</label><input id="salPayDate" type="date" value=""></div>
        </div>
        <div class="sal-tpl-bar">
          <select id="salTplSel">${tplOptions}</select>
          <button class="btn ghost small" id="btnSalSaveTpl" type="button">💾 存为模板</button>
          <button class="btn ghost small" id="btnSalManageTpl" type="button">⚙ 管理模板</button>
        </div>
        <div class="sal-total-box">
          <div class="sal-total-grid">
            <div class="field"><label>💰 总金额（自动算差额）</label><input id="salTotalAmount" type="number" inputmode="decimal" min="0" step="0.01" placeholder="填薪资总额，差额自动记其他" value="${esc(salDraftTotal)}"></div>
            <div class="field sal-total-mode-field"><label>核对口径</label><select id="salTotalMode">
              <option value="net"${salDraftTotalMode !== 'gross' ? ' selected' : ''}>按实发总额</option>
              <option value="gross"${salDraftTotalMode === 'gross' ? ' selected' : ''}>按应发总额</option>
            </select></div>
          </div>
          <div class="sal-total-hint" id="salTotalHint"></div>
        </div>
        <div class="sal-items" id="salItems">${salItemsHtml()}</div>
        <div class="btn-row" style="margin:6px 0">
          <button class="btn ghost small" id="btnSalAddItem" type="button">+ 添加组成项</button>
          <button class="btn ghost small" id="btnSalTpl" type="button">套用常用明细</button>
        </div>
        <div class="sal-sum" id="salSum"></div>
        <div class="field" style="margin-top:8px"><input id="salNote" type="text" placeholder="备注（如年终奖、补税原因，可选）" value=""></div>
        <div class="btn-row">
          <button class="btn small" id="btnSalSave" style="flex:1">💾 保存薪资记录</button>
          ${salEditId ? '<button class="btn ghost small" id="btnSalCancel" type="button">取消编辑</button>' : ''}
        </div>
      </div>`;
    $('spPlanBox').innerHTML = `
      <div class="sp-metrics">
        ${metric(String(info.count), '已记录月数')}
        ${metric(spYuan(info.avg), '近 6 月实发均', 'sp-v-good')}
        ${metric(spYuan(info.latest), '最近月实发')}
        ${metric((taxNet > 0 ? '+' : '') + spYuan(taxNet), '累计补退税净额', taxNet < 0 ? 'sp-v-warn' : 'sp-v-good')}
      </div>
      <div class="hint" style="margin-bottom:8px">存钱计划默认直接调用此处近 6 个月实发月均（可在「🎯 目标」页切换手动填写），并按月自动计入「📅 月度」对应月份收入（与账本工资类收入自动去重）。薪资记录独立保存，不生成账本流水，已录入数据零改动。</div>
      ${tplMgrHtml}
      <div class="sp-sub">📋 已保存的薪资记录</div>
      <div class="sal-list">${recsHtml}</div>`;
    updateSalSum();
  }
  function bindSalaryForm() {
    if (!$('salItems')) return;
    bindSalItemEvents();
    updateSalSum();
    syncSalDraftTotal();
    if ($('salTotalAmount')) $('salTotalAmount').oninput = e => { salDraftTotal = e.target.value; syncSalDraftTotal(); };
    if ($('salTotalMode')) $('salTotalMode').onchange = e => { salDraftTotalMode = e.target.value === 'gross' ? 'gross' : 'net'; syncSalDraftTotal(); };
    if ($('btnSalAddItem')) $('btnSalAddItem').onclick = () => { salDraftItems.push({ name: '', amount: '', dir: 'plus' }); refreshSalDraftWithTotal(); };
    if ($('btnSalTpl')) $('btnSalTpl').onclick = () => {
      salDraftItems = Store.SALARY_ITEM_TEMPLATES.map(x => ({ name: x.name, amount: '', dir: x.dir }));
      refreshSalDraftWithTotal(); toast('已套用常用薪资组成明细');
    };
    // v21.4 薪资组成模板：套用 / 后台自定义保存 / 修改 / 删除
    const applySalTpl = id => {
      const t = Store.salaryTemplatesOf(ledger).find(x => x.id === id);
      if (!t) return;
      salDraftItems = t.items.map(i => ({ name: i.name, amount: i.amount > 0 ? i.amount : '', dir: i.dir }));
      refreshSalDraftWithTotal(); toast(`已套用模板「${t.name}」`);
    };
    if ($('salTplSel')) $('salTplSel').onchange = () => {
      const id = $('salTplSel').value;
      if (id) applySalTpl(id);
      $('salTplSel').value = '';
    };
    // v21.8 修复：进入模板管理时清空总金额状态，避免模板编辑区出现无法删除的只读「其他部分·自动」行
    if ($('btnSalSaveTpl')) $('btnSalSaveTpl').onclick = () => { salTplMgr = true; salEditTplId = ''; salDraftTotal = ''; salDraftTotalMode = 'net'; refreshSpWorkbench(); };
    if ($('btnSalManageTpl')) $('btnSalManageTpl').onclick = () => { salTplMgr = true; salEditTplId = ''; salDraftTotal = ''; salDraftTotalMode = 'net'; refreshSpWorkbench(); };
    if ($('btnSalTplBack')) $('btnSalTplBack').onclick = () => { salTplMgr = false; salEditTplId = ''; refreshSpWorkbench(); };
    if ($('btnSalTplCancelEdit')) $('btnSalTplCancelEdit').onclick = () => { salEditTplId = ''; refreshSpWorkbench(); };
    if ($('btnSalTplSaveCurrent')) $('btnSalTplSaveCurrent').onclick = async () => {
      const items = salDraftItems.filter(i => !i._autoOther && (String(i.name || '').trim() || (parseFloat(i.amount) || 0) > 0));
      if (!items.length) { toast('请至少填写一项组成明细'); return; }
      const name = String($('salTplName').value || '').trim();
      if (!name) { toast('请填写模板名称'); return; }
      const rec = await Store.saveSalaryTemplate({ id: salEditTplId || undefined, name, items }, cfg);
      salEditTplId = ''; salTplMgr = false;
      toast(`模板「${rec.name}」已保存，以后可每月一键套用`);
      triggerSync(); refreshSpWorkbench();
    };
    $('modal').querySelectorAll('[data-tpl-apply]').forEach(b => b.onclick = () => {
      salTplMgr = false; salEditTplId = '';
      applySalTpl(b.dataset.tplApply);
      refreshSpWorkbench();
    });
    $('modal').querySelectorAll('[data-tpl-edit]').forEach(b => b.onclick = () => {
      const t = Store.salaryTemplatesOf(ledger).find(x => x.id === b.dataset.tplEdit);
      if (!t) return;
      salEditTplId = t.id;
      salDraftItems = t.items.map(i => ({ name: i.name, amount: i.amount > 0 ? i.amount : '', dir: i.dir }));
      refreshSpWorkbench();
    });
    $('modal').querySelectorAll('[data-tpl-del]').forEach(b => b.onclick = async () => {
      if (!confirm('确定删除这个薪资组成模板？')) return;
      await Store.deleteSalaryTemplate(b.dataset.tplDel, cfg);
      if (salEditTplId === b.dataset.tplDel) salEditTplId = '';
      toast('模板已删除'); triggerSync(); refreshSpWorkbench();
    });
    if ($('btnSalCancel')) $('btnSalCancel').onclick = () => { salEditId = ''; salDraftItems = salNewDraft(); salDraftTotal = ''; salDraftTotalMode = 'net'; refreshSpWorkbench(); };
    if ($('btnSalSave')) $('btnSalSave').onclick = async () => {
      const allItems = salDraftItems.filter(i => !i._autoOther && (String(i.name || '').trim() || (parseFloat(i.amount) || 0) > 0));
      const items = allItems.filter(i => (parseFloat(i.amount) || 0) > 0);
      const hasTotal = Store.salaryTotalHasVal(salDraftTotal);
      // v21.8 修复：默认草稿带项目名但金额为空不算有效明细；总金额 0/负数、明细负数均拒绝，保存异常明确提示
      if (hasTotal && Number(salDraftTotal) < 0) { toast('总金额不能为负数'); return; }
      if (allItems.some(i => (parseFloat(i.amount) || 0) < 0)) { toast('组成明细金额不能为负数'); return; }
      if (!items.length && !(hasTotal && Number(salDraftTotal) > 0)) { toast('请至少填写一项大于 0 的薪资组成，或填写大于 0 的总金额'); return; }
      try {
        const rec = await Store.saveSalaryRecord({
          id: salEditId || undefined,
          month: $('salMonth').value || curMonth(),
          payDate: $('salPayDate').value || '',
          note: $('salNote').value || '',
          items,
          totalAmount: hasTotal ? salDraftTotal : '',
          totalMode: salDraftTotalMode
        }, cfg);
        salEditId = ''; salDraftItems = salNewDraft(); salDraftTotal = ''; salDraftTotalMode = 'net';
        toast(`已保存 ${rec.month} 薪资，实发 ${spYuan(rec.net)}`);
        await renderStats(); triggerSync(); refreshSpWorkbench();
      } catch (err) { toast(err && err.message ? err.message : '保存薪资失败'); }
    };
    $('modal').querySelectorAll('[data-sal-edit]').forEach(b => b.onclick = () => {
      const r = (ledger.salaryRecords || []).find(x => x.id === b.dataset.salEdit);
      if (!r) return;
      salEditId = r.id;
      salDraftItems = Store.salarySummary(r).items.map(i => ({ name: i.name, amount: i.amount, dir: i.dir }));
      salDraftTotal = (r.totalAmount !== null && r.totalAmount !== undefined) ? String(r.totalAmount) : '';
      salDraftTotalMode = r.totalMode === 'gross' ? 'gross' : 'net';
      if (Store.salaryTotalHasVal(salDraftTotal)) {
        salDraftItems = Store.applySalaryTotal(salDraftItems, salDraftTotal, salDraftTotalMode)
          .map(i => i.name === Store.SALARY_OTHER_NAME ? Object.assign({}, i, { _autoOther: true }) : i);
      }
      refreshSpWorkbench().then(() => {
        if ($('salMonth')) $('salMonth').value = r.month || '';
        if ($('salPayDate')) $('salPayDate').value = r.payDate || '';
        if ($('salNote')) $('salNote').value = r.note || '';
        if ($('salTotalAmount')) $('salTotalAmount').value = salDraftTotal;
        if ($('salTotalMode')) $('salTotalMode').value = salDraftTotalMode;
        syncSalDraftTotal();
      });
    });
    $('modal').querySelectorAll('[data-sal-del]').forEach(b => b.onclick = async () => {
      if (!confirm('确定删除这条薪资记录？')) return;
      await Store.deleteSalaryRecord(b.dataset.salDel, cfg);
      toast('已删除薪资记录'); await renderStats(); triggerSync(); refreshSpWorkbench();
    });
    $('modal').querySelectorAll('[data-sal-toggle]').forEach(b => b.onclick = () => {
      const d = $('modal').querySelector('[data-sal-detail="' + b.dataset.salToggle + '"]');
      if (d) { d.classList.toggle('hidden'); b.textContent = d.classList.contains('hidden') ? '明细 ›' : '收起 ‹'; }
    });
  }

  // —— 页2：每月记录（创建计划后自动按月汇总，无需手动录入）——
  function renderSpMonthsTab(sp, plan) {
    const recs = plan.monthlyRecords || [];
    const done = recs.filter(m => m.achieved).length;
    const sumTarget = recs.reduce((s, m) => s + (m.targetSave || 0), 0);
    const sumNet = recs.reduce((s, m) => s + (m.net || 0), 0);
    const sumGap = Math.round((sumTarget - sumNet) * 100) / 100;
    const metric = (v, l, cls) => `<div class="sp-metric${cls ? ' ' + cls : ''}"><div class="v">${v}</div><div class="l">${l}</div></div>`;
    const head = `<div class="sp-m-sum">
      ${metric(String(recs.length), '已记录月份')}
      ${metric(String(done), '达标月份', done > 0 ? 'sp-v-good' : '')}
      ${metric(spYuan(sumTarget), '累计应存')}
      ${metric(spYuan(sumNet), '累计实际结余', sumGap > 0 ? 'sp-v-warn' : 'sp-v-good')}
      ${metric(sumGap > 0 ? spYuan(sumGap) : '已超额', '累计差额', sumGap > 0 ? 'sp-v-warn' : 'sp-v-good')}
      ${metric(spYuan(plan.fixedTotal), '每月固定支出')}
    </div>
    <div class="hint" style="margin:0 0 10px">计划创建于 ${esc(plan.createdAt || '未记录')}，按自然月自动汇总账本收支并计入「💼 薪资」记录实发（账本不新增流水、不改动历史数据），可展开任一月份查看固定支出核对与超支/合理明细。</div>`;
    if (!recs.length) {
      $('spPlanBox').innerHTML = head + `<div class="empty">还没有月度记录。记一笔收入或支出后，系统会自动按月生成记录并核对目标与固定支出。</div>`;
      return;
    }
    const cards = recs.map(m => {
      const barW = m.targetSave > 0 ? Math.min(100, Math.max(0, Math.round(m.achievePct))) : 0;
      const expBarW = (m.income > 0) ? Math.min(100, Math.round(m.expense / m.income * 100)) : (m.expense > 0 ? 100 : 0);
      const fxRows = (m.fixedItems || []).map(fx => `<div class="sp-chk-row">
        <span class="nm">${esc(fx.name)}${fx.category ? '<small> · ' + esc(fx.category) + '</small>' : ''}</span>
        <span class="bd">预算 ${spYuan(fx.budget)}</span><span class="ac">实际 ${spYuan(fx.actual)}</span>
        <span class="df ${fx.diff > 0.01 ? 'sp-txt-bad' : 'sp-txt-good'}">${fx.diff > 0.01 ? '超 ' + spYuan(fx.diff) : '省 ' + spYuan(-fx.diff)}</span>
        ${statusTag(fx.status === 'none' ? 'none' : fx.status)}
      </div>`).join('');
      const overRows = (m.overCats || []).map(c => `<span class="sp-cat-chip bad">${esc(c.name)} ${spYuan(c.amount)} · ${c.pct}%${c.cap != null ? '（限 ' + spYuan(c.cap) + '）' : ''}</span>`).join('');
      const okRows = (m.okCats || []).slice(0, 8).map(c => `<span class="sp-cat-chip good">${esc(c.name)} ${spYuan(c.amount)} · ${c.pct}%</span>`).join('');
      const detail = `<div class="sp-m-detail hidden" data-sp-month-detail="${m.month}">
        ${fxRows ? `<div class="sp-sub">🧱 固定支出核对</div><div class="sp-chk-box">${fxRows}</div>` : ''}
        <div class="sp-sub">⚠️ 超支分类（${m.overCats.length}）</div>
        <div class="sp-cat-chips">${overRows || '<span class="muted">本月无超支分类</span>'}</div>
        <div class="sp-sub">✅ 合理分类（${m.okCats.length}）</div>
        <div class="sp-cat-chips">${okRows || '<span class="muted">暂无</span>'}</div>
        <div class="sp-sub">📊 全部分类支出</div>
        <div class="sp-cat-chips">${m.categories.map(c => `<span class="sp-cat-chip">${esc(c.name)} ${spYuan(c.amount)}</span>`).join('') || '<span class="muted">本月无支出</span>'}</div>
      </div>`;
      return `<div class="sp-month-card">
        <div class="sp-m-head"><b>📅 ${m.month}</b>${statusTag(m.status)}
          <span class="sp-m-ach">目标达成 ${m.targetSave > 0 ? Math.round(m.achievePct) + '%' : '—'}</span></div>
        <div class="sp-m-metrics">
          <div><span>收入${m.salaryIncome > 0 ? ' · 含薪资' : ''}</span><b>${spYuan(m.income)}</b></div>
          <div><span>支出</span><b>${spYuan(m.expense)}</b></div>
          <div><span>结余</span><b class="${m.net < 0 ? 'sp-txt-bad' : 'sp-txt-good'}">${spYuan(m.net)}</b></div>
          <div><span>需存</span><b>${spYuan(m.targetSave)}</b></div>
        </div>
        <div class="sp-m-bars">
          <div class="sp-m-bar"><i style="width:${barW}%;background:${m.achieved ? '#16a34a' : '#f59e0b'}"></i></div>
          <div class="sp-m-bar sub"><i style="width:${expBarW}%;background:#6366f1"></i></div>
        </div>
        <button class="link-btn sp-m-toggle" data-sp-month-toggle="${m.month}">展开明细 ›</button>
        ${detail}
      </div>`;
    }).join('');
    $('spPlanBox').innerHTML = head + cards;
  }
  // —— 页3：超支 / 合理（本月自动纳入，可切换月份）——
  function renderSpCheckTab(sp, plan) {
    const recs = plan.monthlyRecords || [];
    const months = Array.from(new Set(recs.map(m => m.month).concat([curMonth(), spCheckMonth].filter(Boolean)))).sort().reverse();
    const check = plan.monthCheck || Store.savingsMonthCheck(ledger, sp, { month: spCheckMonth || curMonth() });
    const metric = (v, l, cls) => `<div class="sp-metric${cls ? ' ' + cls : ''}"><div class="v">${v}</div><div class="l">${l}</div></div>`;
    const row = (r, isSave) => `<div class="sp-chk-row">
      <span class="nm">${esc(r.name)}</span>
      <span class="bd">${isSave ? '目标' : '预算'} ${spYuan(r.budget)}</span>
      <span class="ac">实际 ${spYuan(r.actual)}</span>
      <span class="df ${r.diff > 0.01 ? 'sp-txt-bad' : 'sp-txt-good'}">${isSave ? (r.diff >= 0 ? '达成 ' + spYuan(r.diff) : '差 ' + spYuan(-r.diff)) : (r.diff > 0.01 ? '超 ' + spYuan(r.diff) : '省 ' + spYuan(-r.diff))}</span>
      ${statusTag(r.status)}
    </div>`;
    const fxBox = (check.fixedItems || []).length
      ? `<div class="sp-sub">🧱 自定义固定支出逐项核对</div><div class="sp-chk-box">${check.fixedItems.map(r => row(r)).join('')}</div>`
      : `<div class="sp-sub">🧱 自定义固定支出</div><div class="hint">尚未设置固定支出，可在「目标与固定支出」页添加房租、房贷等每月必付项后逐项核对。</div>`;
    const planBox = `<div class="sp-sub">📐 计划额度核对（必要 / 弹性 / 储蓄）</div><div class="sp-chk-box">${(check.planItems || []).map(r => row(r, r.key === 'save')).join('')}</div>`;
    const catBox = (check.catChecks || []).length
      ? `<div class="sp-sub">🏷️ 分类超支 / 合理明细</div><div class="sp-chk-box">${check.catChecks.map(c => `<div class="sp-chk-row">
          <span class="nm">${esc(c.name)}<small> · ${esc(c.group)}</small></span>
          <span class="bd">${c.cap != null ? '限 ' + spYuan(c.cap) : '占支出 ' + c.pct + '%'}</span>
          <span class="ac">${spYuan(c.amount)}</span><span class="df">${c.pct}%</span>
          ${statusTag(c.status)}
        </div>`).join('')}</div>`
      : '';
    $('spPlanBox').innerHTML = `
      <div class="row" style="margin:10px 0 8px">
        <div class="field" style="max-width:220px"><label>核对月份</label>
          <select id="spCheckSel">${months.map(m => `<option value="${m}" ${m === check.month ? 'selected' : ''}>${m}</option>`).join('')}</select>
        </div>
      </div>
      <div class="sp-status ${check.overTotal > 0 ? 'sp-s-warn' : (check.hasData ? 'sp-s-good' : 'sp-s-none')}">
        <b>${check.overTotal > 0 ? '有超支' : (check.hasData ? '全部合理' : '暂无数据')}</b><span>${esc((check.notes || []).join(' '))}</span>
      </div>
      <div class="sp-metrics">
        ${metric(spYuan(check.income), '本月收入')}
        ${metric(spYuan(check.expense), '本月支出')}
        ${metric(spYuan(check.net), '本月结余', check.net < 0 ? 'sp-v-warn' : 'sp-v-good')}
        ${metric(spYuan(plan.monthlySave), '每月需存')}
        ${metric(check.overTotal > 0 ? spYuan(check.overTotal) : '无超支', '超支 / 缺口合计', check.overTotal > 0 ? 'sp-v-warn' : 'sp-v-good')}
        ${metric(String((check.overItems || []).length), '超支 / 未达标项', (check.overItems || []).length ? 'sp-v-warn' : 'sp-v-good')}
      </div>
      ${fxBox}
      ${planBox}
      ${catBox}
      <div class="hint" style="margin-top:10px">本月收入与支出已自动纳入核对；固定支出按关联分类（或名称关键词）匹配实际支出，超支阈值 2% 容忍零头。分类「超支」指命中固定支出上限或超出合理占比基准，可据此定位压缩方向。</div>`;
  }
  // —— v21.2 分析页入口速览 + 资产总览速览（本月自动核算 + 超支/合理摘要）——
  function renderSpMini(plan) {
    const el = $('spMiniBadge'); if (!el) return;
    const ck = plan.monthCheck;
    const m = (ck && ck.month) || plan.checkMonth || curMonth();
    const over = ck ? ck.overTotal : 0;
    if (!plan.targetSet) {
      el.textContent = `${m} 收入 ${spYuan(ck ? ck.income : 0)} · 支出 ${spYuan(ck ? ck.expense : 0)} · 未设目标，点此规划`;
      return;
    }
    el.textContent = `收入 ${spYuan(ck ? ck.income : 0)} · 支出 ${spYuan(ck ? ck.expense : 0)} · 结余 ${spYuan(ck ? ck.net : 0)}` +
      ` · 每月需存 ${spYuan(plan.monthlySave)}` + (over > 0 ? ` · ⚠ 超支/缺口 ${spYuan(over)}` : ' · ✅ 各项合理');
  }
  function renderAstSavingsMini(plan) {
    const el = $('astSavingsMini'); if (!el) return;
    const statusInfo = {
      none: ['待设定', 'sp-s-none', '设定目标后自动按薪资划分'],
      ontrack: ['已达标', 'sp-s-good', '当前节奏可完成目标'],
      close: ['接近达标', 'sp-s-close', '再收紧一点即可达标'],
      behind: ['有缺口', 'sp-s-warn', '需压缩支出或增加收入'],
      infeasible: ['目标过高', 'sp-s-warn', '存钱率超 70%，已给替代方案']
    }[plan.status] || ['待设定', 'sp-s-none', ''];
    const metric = (v, l, cls) => `<div class="sp-metric${cls ? ' ' + cls : ''}"><div class="v">${v}</div><div class="l">${l}</div></div>`;
    const ck = plan.monthCheck || {};
    const over = ck.overTotal || 0;
    el.innerHTML = `<div class="sp-status ${statusInfo[1]}"><b>${statusInfo[0]}</b><span>${esc(statusInfo[2])}</span></div>` +
      (plan.targetSet ? `<div class="sp-metrics">
        ${metric(spYuan(plan.monthlySave), '每月需存', over > 0 ? 'sp-v-warn' : 'sp-v-good')}
        ${metric(spYuan(plan.fixedTotal), '固定支出(' + plan.fixedItems.length + '项)')}
        ${metric((plan.monthlyRecords || []).filter(m => m.achieved).length + ' / ' + (plan.monthlyRecords || []).length, '达标月数')}
      </div>` : '') +
      `<div class="ast-mini-line">本月收支 ${spYuan(ck.income)} / ${spYuan(ck.expense)} · 结余 ${spYuan(ck.net)}` +
      (over > 0 ? ` · <b class="ast-mini-warn">缺口 ${spYuan(over)}</b>` : ' · 计划内') + '</div>';
  }
  // v23.0 轻量符号兼容：部分设备缺 emoji 字体时避免显示成方框
  const ICON_SAFE = {
    '✅': '✓', '⚠️': '!', '⚠': '!', '🚨': '!', '💡': '✦', '📝': '✎', '📌': '▸',
    '📊': '▤', '📈': '↗', '📉': '↘', '🎯': '◎', '💰': '¥', '💸': '!', '🏦': '▣',
    '💼': '▣', '🍚': '◈', '🎮': '◈', '📦': '▣', '🏠': '⌂', '✂️': '✂', '🙈': '×'
  };
  const safeIco = s => {
    if (!s) return '▸';
    if (ICON_SAFE[s]) return ICON_SAFE[s];
    return /^[\x20-\x7E\u4e00-\u9fa5·]+$/.test(s) ? s : '▸';
  };
  // —— v23.0 统一「合理 / 不合理 / 建议」分析卡：整合原支出占比合理性 + 数据分析与建议，
  //     只输出一份完整结果，分组占比、收入红线、分类明细、预算与目标建议全部保留、不重复堆砌 ——
  function renderInsightCard(byCat, income, expense, tips, label, reason) {
    const goodBox = $('insightGood'), badBox = $('insightBad'), tipBox = $('insightTips');
    if (!goodBox || !badBox || !tipBox) return 0;
    const r = reason || Store.expenseReasonableness(byCat, { income, expense });
    const goodRows = [], badRows = [], tipRows = [];
    const groupRow = g => {
      const st = { high: ['偏高', 'rs-high'], low: ['偏低', 'rs-low'], ok: ['合理', 'rs-ok'], none: ['无', 'rs-none'] }[g.status];
      const catTags = g.categories.length ? `<div class="ir-tags">${g.categories.map(c => `<span class="ir-tag">${esc(c.name)} ${yuan(c.amount)}</span>`).join('')}</div>` : '';
      return `<div class="insight-row">
        <div class="ir-top"><span>${safeIco(g.icon)}</span><span class="ir-title">${esc(g.name)}</span>
          <span class="ir-amt">${yuan(g.amount)}</span>
          <span class="ir-pct">占支出 ${g.expPct}%${g.incPct != null ? ' · 占收入 ' + g.incPct + '%' : ''}</span>
          <span class="rs-tag ${st[1]}">${st[0]}</span></div>
        <div class="ir-bar" title="建议上限 ${g.high}%"><span style="width:${Math.min(100, g.expPct)}%;background:${g.color}"></span><i style="left:${g.high}%"></i></div>
        <div class="ir-txt">${esc(g.advice)}</div>${catTags}
      </div>`;
    };
    r.groups.forEach(g => {
      if (g.status === 'ok') goodRows.push(groupRow(g));
      else if (g.status === 'high' || g.status === 'low') badRows.push(groupRow(g));
    });
    // 总体诊断结论（收入红线、娱乐超支、健康结论等）；跳过与分组明细重复的「合计超出」摘要行
    if (r.notes && r.notes.length) r.notes.forEach(n => {
      if (n.indexOf('合计超出建议区间') >= 0) return;
      const row = `<div class="insight-row"><div class="ir-txt">${esc(n)}</div></div>`;
      if (/超过|红线|偏高|建议控制/.test(n)) badRows.push(row);
      else goodRows.push(row);
    });
    // 可执行压缩汇总（与分组明细互补，不重复描述占比）
    if (r.highGroups && r.highGroups.length) {
      const saveSum = r.highGroups.reduce((s, g) => s + g.overAmount, 0);
      tipRows.push(`<div class="insight-row"><div class="ir-top"><span>✂️</span><span class="ir-txt">优先压缩 <b>${r.highGroups.map(g => esc(g.name)).join('、')}</b> 至建议上限，合计可释放约 <b>${yuan(saveSum)}</b> 转入存钱计划。</span></div></div>`);
    }
    // 收支、预算、存钱目标、趋势、净资产等诊断与建议（诊断→合理/不合理，行动→建议）
    (tips || []).forEach(t => {
      const row = `<div class="insight-row"><div class="ir-top"><span>${safeIco(t.ico)}</span><span class="ir-txt">${esc(t.text)}</span></div></div>`;
      if (t.bucket === 'good') goodRows.push(row);
      else if (t.bucket === 'bad') badRows.push(row);
      else tipRows.push(row);
    });
    const rate = income > 0 ? Math.round((income - expense) / income * 100) + '%' : '—';
    const okCnt = r.groups.filter(g => g.status === 'ok').length;
    const badCnt = r.groups.filter(g => g.status === 'high' || g.status === 'low').length;
    if ($('insightSummary')) $('insightSummary').innerHTML = [
      ['总支出', yuan(expense)], ['结余率', rate], ['合理分组', okCnt + ' 组'], ['需调整', badCnt + ' 组']
    ].map(([l, v]) => `<div class="is-cell"><div class="v">${v}</div><div class="l">${l}</div></div>`).join('');
    goodBox.innerHTML = goodRows.length ? goodRows.join('') : '<div class="insight-empty">暂无合理项</div>';
    badBox.innerHTML = badRows.length ? badRows.join('') : '<div class="insight-empty">暂无不合理项，各项占比与收支状态良好</div>';
    tipBox.innerHTML = tipRows.length ? tipRows.join('') : '<div class="insight-empty">暂无额外建议</div>';
    if ($('insightBasis')) $('insightBasis').textContent = `基准说明：占比以「${label}总支出 ${yuan(r.expense)}」为分母，进度条竖线为建议上限；住房＋债务另按收入校验 50% 红线。分组按分类名关键词自动识别，自定义分类如「房租」「房贷」「生活费」「娱乐」同样适用。此处已整合原「支出占比合理性分析」与「数据分析与建议」，仅输出一份完整结果。`;
    const total = goodRows.length + badRows.length + tipRows.length;
    if ($('insightScope')) $('insightScope').textContent = `${label} · 共 ${total} 条`;
    return total;
  }
  if ($('btnOpenSavings')) $('btnOpenSavings').onclick = () => openSavingsModal('plan');
  if ($('btnSpCheck')) $('btnSpCheck').onclick = () => { spCheckMonth = curMonth(); openSavingsModal('check'); };
  if ($('btnAstOpenSavings')) $('btnAstOpenSavings').onclick = () => openSavingsModal('plan');

  // v21.4 统一数据分析中心：收支图表与多维检索集中在一页，分析/建议默认不展示，点按钮才展开
  let statsTab = 'charts', insightOpen = false, lastAdviceCount = 0;
  function openStatsSearch(projectId) {
    statsTab = 'search';
    if (projectId != null) {
      pmSearchLockedProj = projectId;
      const p = (ledger?.projects || []).find(x => x.id === projectId && !x.deleted);
      if (p) { pmSearchProjs.set.clear(); pmSearchProjs.set.add(p.name); pmSearchProjs.paint(); }
    }
    go('stats');
    applyStatsView();
  }
  function applyStatsView() {
    document.querySelectorAll('#statsTabs button').forEach(b => b.classList.toggle('active', b.dataset.statstab === statsTab));
    const charts = $('statsTabCharts'), search = $('statsTabSearch');
    if (charts) charts.classList.toggle('hidden', statsTab !== 'charts');
    if (search) search.classList.toggle('hidden', statsTab !== 'search');
    const box = $('insightBox'), btn = $('btnToggleInsight');
    if (box) box.classList.toggle('hidden', !insightOpen);
    if (btn) {
      btn.classList.toggle('active', insightOpen);
      btn.innerHTML = (insightOpen ? '收起分析与建议' : '▤ 查看分析与建议') +
        (insightOpen || !lastAdviceCount ? '' : ` <span id="insightCount" class="insight-badge">${lastAdviceCount}</span>`);
    }
    if (statsTab === 'search') { fillPmSelects(); renderPmSearch(); }
  }
  document.querySelectorAll('#statsTabs button').forEach(b => b.onclick = () => {
    statsTab = b.dataset.statstab;
    applyStatsView();
  });
  if ($('btnToggleInsight')) $('btnToggleInsight').onclick = () => {
    insightOpen = !insightOpen;
    applyStatsView();
  };

  async function renderStats() {
    ledger = await Store.getLedger();
    const [from, to] = statsBounds();
    const label = statRangeLabel(from, to);
    const mode = statsCashMode;
    const viewAmt = r => viewAmount(r, mode);
    document.querySelectorAll('#statsCashModeSeg button').forEach(x => x.classList.toggle('active', x.dataset.scmode === mode));
    const recs = ledger.records.filter(r => !r.deleted && (!from || r.date >= from) && (!to || r.date <= to));
    const income = recs.filter(r => r.type === 'income').reduce((s, r) => s + viewAmt(r), 0);
    const expense = recs.filter(r => r.type === 'expense').reduce((s, r) => s + viewAmt(r), 0);
    // 预算与存钱计划始终按真实成本口径（与月度计划、存钱核对一致）
    const costIncome = recs.filter(r => r.type === 'income').reduce((s, r) => s + effAmount(r), 0);
    const costExpense = recs.filter(r => r.type === 'expense').reduce((s, r) => s + effAmount(r), 0);
    if ($('basisStats')) $('basisStats').value = amountBasis;
    // 标题与范围提示
    $('statsTitle').textContent = label + '概览' + (mode === 'cash' ? ' · 现金流' : '');
    const note = $('statsModeNote');
    if (note) {
      note.classList.toggle('hidden', mode !== 'cash');
      note.textContent = mode === 'cash'
        ? '当前按支付日现金流口径统计（含他人代付，便于资金对账）；预算与存钱计划始终按真实成本口径，切回「真实成本」可查看核对。'
        : '';
    }
    const rangeText = (from || to) ? `${from || '最早'} ~ ${to || '至今'}` : '全部时间';
    $('statsRangeHint').textContent = `统计区间：${label}（${rangeText}）· 共 ${recs.length} 笔`;
    document.querySelectorAll('#statsRangeSeg button').forEach(b => b.classList.toggle('active', b.dataset.srange === statsRange));
    if ($('statsFrom')) $('statsFrom').value = statsCustom.from;
    if ($('statsTo')) $('statsTo').value = statsCustom.to;
    $('stIncome').textContent = yuan(income);
    $('stExpense').textContent = yuan(expense);
    $('stBalance').textContent = yuan(income - expense);
    // 预算：本月=单月预算；跨月=区间内各月预算之和；保存只作用于当前月（按真实成本）
    const months = monthsBetween(from, to);
    const isCurrentMonthOnly = (statsRange === 'month' && !statsCustom.from && !statsCustom.to);
    const budgetMonths = isCurrentMonthOnly ? [curMonth()] : months;
    const budget = budgetMonths.reduce((s, mk) => s + ((ledger.budgets || {})[mk] || 0), 0);
    $('budgetTitle').textContent = isCurrentMonthOnly ? '本月预算' : label + '预算（各月合计）';
    $('budgetInput').value = (ledger.budgets || {})[curMonth()] ? ((ledger.budgets[curMonth()]) / 100).toFixed(2) : '';
    const pct = budget ? Math.min(100, Math.round(costExpense / budget * 100)) : 0;
    $('budgetFill').style.width = pct + '%';
    $('budgetText').textContent = budget ? `已用 ${pct}% · ${yuan(costExpense)} / ${yuan(budget)}` : '该区间未设置预算';
    const byCat = {};
    recs.filter(r => r.type === 'expense').forEach(r => { byCat[r.category] = (byCat[r.category] || 0) + viewAmt(r); });
    const arr = Object.entries(byCat).sort((a, b) => b[1] - a[1]);
    // v23.0 仅保留支出/收入百分比环形结构
    $('expenseStructTitle').textContent = label + '支出结构' + (mode === 'cash' ? '（现金流）' : '');
    $('incomeStructTitle').textContent = label + '收入结构' + (mode === 'cash' ? '（现金流）' : '');
    const incomeByCat = {};
    recs.filter(r => r.type === 'income').forEach(r => { incomeByCat[r.category] = (incomeByCat[r.category] || 0) + viewAmt(r); });
    renderDonut($('expenseDonut'), $('expenseLegend'), $('expenseDonutLabel'), $('expenseCatTotal'), byCat, expense);
    renderDonut($('incomeDonut'), $('incomeLegend'), $('incomeDonutLabel'), $('incomeCatTotal'), incomeByCat, income);
    // v20.9 年度存钱计划 · 薪资规划：按「有记录的月份数」均摊成月均口径对比「每月需存」，
    // 避免切到本年/全部时空月份把月均拉低而误判缺口；始终用真实成本口径
    const activeMonths = new Set(recs.map(r => (r.date || '').slice(0, 7)).filter(Boolean)).size;
    const spanMonths = Math.max(1, Math.min(months.length || 12, activeMonths || 1));
    // income / expense / arr 均为「分」，规划引擎按「元」接收，这里统一 ÷100 并摊到有记录的月份
    const costByCat = {};
    recs.filter(r => r.type === 'expense').forEach(r => { costByCat[r.category] = (costByCat[r.category] || 0) + effAmount(r); });
    const costArr = Object.entries(costByCat).sort((a, b) => b[1] - a[1]);
    const byCatList = costArr.map(([name, amount]) => ({ name, amount: Math.round(amount / 100 / spanMonths * 100) / 100 }));
    const plan = Store.computeSavingsPlan(ledger, {
      month: curMonth(),
      actualIncome: Math.round(costIncome / 100 / spanMonths * 100) / 100,
      actualExpense: Math.round(costExpense / 100 / spanMonths * 100) / 100,
      byCat: byCatList
    });
    lastPlan = plan; lastExpenseByCat = byCat;
    renderSpMini(plan);
    renderAstSavingsMini(plan);
    const reason = Store.expenseReasonableness(byCat, { income, expense });
    // 趋势数据仅参与建议判断，不再渲染趋势图；按当前查询口径
    const trendData = calcTrend(ledger.records.filter(r => !r.deleted), from, to, viewAmt);
    const s = Store.summary(ledger);
    const tips = buildAdvice(recs, income, expense, mode === 'cash' ? 0 : budget, trendData, s.netWorth, label, plan, reason, viewAmt);
    if (mode === 'cash') tips.push({ bucket: 'tip', ico: '💳', text: '当前为现金流口径（支付日实际进出）；预算与存钱计划按真实成本口径计算，切回「真实成本」可查看核对。' });
    lastAdviceCount = renderInsightCard(byCat, income, expense, tips, label, reason);
    applyStatsView();
    const conflicts = ledger.conflicts || [];
    const conflictCard = $('conflictCard');
    if (conflictCard) conflictCard.classList.toggle('hidden', !conflicts.length);
    $('conflictCount').textContent = conflicts.length ? `(${conflicts.length})` : '';
    $('conflictList').innerHTML = conflicts.length ? conflicts.map(c => `<div class="commit-item"><div class="m">${esc(c.entity)} · ${String(c.recordId).slice(0, 8)}</div><div class="d">本机与远程同时修改，请选择保留版本</div><div class="btn-row" style="margin-top:6px"><button class="btn small ghost" data-resolve="local:${c.entity}:${c.recordId}">保留本机</button><button class="btn small ghost" data-resolve="remote:${c.entity}:${c.recordId}">保留远程</button></div></div>`).join('') : '';
    $('conflictList').querySelectorAll('[data-resolve]').forEach(btn => btn.onclick = async () => {
      const [choice, entity, id] = btn.dataset.resolve.split(':');
      await Store.resolveConflict(entity, id, choice, cfg);
      toast('冲突已解决'); renderStats(); triggerSync();
    });
  }
  $('btnBudget').onclick = async () => {
    const v = parseFloat($('budgetInput').value);
    if (isFinite(v) && v < 0) { toast('预算不能为负数'); return; }
    await Store.setBudget(curMonth(), isFinite(v) ? v : 0, cfg);
    toast('预算已保存'); renderStats(); triggerSync();
  };
  // 分析页时间范围交互
  document.querySelectorAll('#statsRangeSeg button').forEach(b => b.onclick = () => {
    statsRange = b.dataset.srange;
    statsCustom.from = ''; statsCustom.to = '';
    document.querySelectorAll('#statsRangeSeg button').forEach(x => x.classList.toggle('active', x === b));
    renderStats();
  });
  $('statsApplyCustom').onclick = () => {
    const f = $('statsFrom').value, t = $('statsTo').value;
    if (!f && !t) { toast('请选择开始或结束日期'); return; }
    if (f && t && f > t) { toast('开始日期不能晚于结束日期'); return; }
    statsRange = 'custom';
    statsCustom.from = f; statsCustom.to = t;
    document.querySelectorAll('#statsRangeSeg button').forEach(x => x.classList.toggle('active', false));
    renderStats(); toast('已按自选区间统计');
  };
  $('statsResetRange').onclick = () => {
    statsRange = 'month'; statsCustom.from = ''; statsCustom.to = '';
    document.querySelectorAll('#statsRangeSeg button').forEach(x => x.classList.toggle('active', x.dataset.srange === 'month'));
    renderStats(); toast('已重置为本月');
  };

  // ---------- 设置 ----------
  // ---------- 收支分类管理 ----------
  async function renderCatManager() {
    const l = await Store.getLedger();
    ledger = l;
    const render = (type, chipId) => {
      const list = (l.categories && l.categories[type]) || [];
      $(chipId).innerHTML = list.map((c, i) => `
        <span class="cat-chip">
          <span class="cat-label">${esc(c)}</span>
          <button class="chip-move" data-act="move" data-type="${type}" data-i="${i}" data-dir="-1" title="上移" ${i === 0 ? 'disabled' : ''}>↑</button>
          <button class="chip-move" data-act="move" data-type="${type}" data-i="${i}" data-dir="1" title="下移" ${i === list.length - 1 ? 'disabled' : ''}>↓</button>
          <button class="chip-x" data-act="del" data-type="${type}" data-i="${i}" title="删除">×</button>
        </span>`).join('');
    };
    render('expense', 'catChipsExpense');
    render('income', 'catChipsIncome');
    if (!renderCatManager.bound) {
      renderCatManager.bound = true;
      const bindAdd = (inputId, btnId, type) => {
        const doAdd = async () => {
          const name = ($(inputId).value || '').trim();
          if (!name) { toast('请输入分类名'); return; }
          const fresh = await Store.getLedger();
          const list = (fresh.categories && fresh.categories[type]) || [];
          if (list.indexOf(name) >= 0) { toast('该分类已存在'); return; }
          fresh.categories = fresh.categories || { expense: [], income: [] };
          fresh.categories[type] = list.concat(name);
          await Store.setCategories(fresh.categories, cfg);
          ledger = fresh; $(inputId).value = '';
          toast('已添加分类：' + name); renderCatManager(); triggerSync();
        };
        $(btnId).onclick = doAdd;
        $(inputId).onkeydown = e => { if (e.key === 'Enter') doAdd(); };
      };
      bindAdd('newExpenseCat', 'btnAddExpenseCat', 'expense');
      bindAdd('newIncomeCat', 'btnAddIncomeCat', 'income');
      // 排序与删除用事件委托（chips 会重绘）
      document.querySelector('#page-settings').addEventListener('click', async e => {
        const btn = e.target.closest('.chip-move, .chip-x'); if (!btn) return;
        const type = btn.dataset.type, i = parseInt(btn.dataset.i, 10);
        const fresh = await Store.getLedger();
        const list = (fresh.categories && fresh.categories[type]) || [];
        const name = list[i];
        if (name == null) return;
        if (btn.dataset.act === 'move') {
          const j = i + parseInt(btn.dataset.dir, 10);
          if (j < 0 || j >= list.length) return;
          await Store.reorderCategory(type, name, j, cfg);
          ledger = await Store.getLedger();
          renderCatManager(); renderCategories(); triggerSync();
          toast('顺序已调整');
          return;
        }
        if (list.length <= 1) { toast('至少保留一个分类'); return; }
        if (name === '其他') { toast('「其他」为保底分类，不可删除'); return; }
        const usedCount = (fresh.records || []).filter(r => !r.deleted && r.category === name).length;
        openCatDeleteDialog(type, name, usedCount);
      });
    }
  }

  function openCatDeleteDialog(type, name, usedCount) {
    const label = type === 'expense' ? '支出' : '收入';
    const opts = usedCount > 0 ? `
      <div class="field" style="margin-top:10px">
        <label>有 ${usedCount} 笔记录正在使用它，请选择处理方式</label>
        <label class="radio-row"><input type="radio" name="catDelPolicy" value="keep" checked><span><b>保留查询</b>：记录仍显示「${esc(name)}」，明细里仍可按它筛选，只是不能再用它记新账</span></label>
        <label class="radio-row"><input type="radio" name="catDelPolicy" value="reclassify"><span><b>归为「其他」</b>：这些记录统一改为「其他」，原分类名不再出现在查询中</span></label>
      </div>`
      : `<div class="hint" style="margin-top:8px">该分类暂无记录，删除不影响历史数据。</div>`;
    openModal(`<h3>删除${label}分类</h3>
      <div class="hint">确定删除分类「${esc(name)}」？此操作会同步到其他设备。</div>
      ${opts}
      <div class="btn-row"><button class="btn ghost" id="catDelCancel">取消</button><button class="btn danger" id="catDelOk">确认删除</button></div>`);
    $('catDelCancel').onclick = closeModal;
    $('catDelOk').onclick = async () => {
      const radio = document.querySelector('input[name="catDelPolicy"]:checked');
      const policy = usedCount > 0 ? (radio ? radio.value : 'keep') : 'keep';
      const affected = await Store.deleteCategory(type, name, policy, cfg);
      closeModal();
      ledger = await Store.getLedger();
      toast('已删除分类：' + name + (affected ? `，${affected} 笔记录已归为「其他」` : ''));
      renderCatManager(); renderCategories(); renderList(); renderStats(); triggerSync();
    };
  }

  // v17.3 支付方式管理（设置页）：改名/删除均内联确认，不依赖系统 prompt/confirm（安卓 WebView 兼容）
  let pmEditName = '', pmDelName = '';
  async function renderPaymentManage() {
    const l = await Store.getLedger();
    ledger = l;
    const box = $('pmManageList');
    if (!box) return;
    const bn = $('pmManageBookName');
    if (bn) bn.textContent = l.displayName || '当前账本';
    const methods = (l.paymentMethods || []).slice();
    if (!methods.length) {
      box.innerHTML = '<div class="pm-manage-empty">暂无支付方式，在下方添加一个。</div>';
    } else {
      box.innerHTML = methods.map(m => {
        const em = esc(m);
        if (pmEditName === m) {
          return `<div class="pm-manage-item">
            <input class="pm-edit" id="pmEditInput" type="text" maxlength="40" value="${em}">
            <button type="button" class="btn small" data-pm-act="rename-ok" data-pm-name="${em}">保存</button>
            <button type="button" class="btn small ghost" data-pm-act="cancel">取消</button>
          </div>`;
        }
        if (pmDelName === m) {
          return `<div class="pm-manage-item">
            <span class="pm-name">确认删除「${em}」？历史账单不受影响。</span>
            <button type="button" class="btn small danger" data-pm-act="delete-ok" data-pm-name="${em}">确认删除</button>
            <button type="button" class="btn small ghost" data-pm-act="cancel">取消</button>
          </div>`;
        }
        return `<div class="pm-manage-item">
          <span class="pm-name">${PAY_ICONS[m] || '💳'} ${em}</span>
          <button type="button" class="btn small ghost" data-pm-act="rename" data-pm-name="${em}">改名</button>
          <button type="button" class="btn small danger" data-pm-act="delete" data-pm-name="${em}">删除</button>
        </div>`;
      }).join('');
      const inp = $('pmEditInput');
      if (inp) { try { inp.focus(); inp.select(); } catch (_) { } }
    }
    if (!renderPaymentManage.bound) {
      renderPaymentManage.bound = true;
      box.addEventListener('click', async e => {
        const btn = e.target.closest('[data-pm-act]');
        if (!btn) return;
        const act = btn.dataset.pmAct, name = btn.dataset.pmName;
        if (act === 'rename') { pmEditName = name; pmDelName = ''; renderPaymentManage(); return; }
        if (act === 'delete') { pmDelName = name; pmEditName = ''; renderPaymentManage(); return; }
        if (act === 'cancel') { pmEditName = ''; pmDelName = ''; renderPaymentManage(); return; }
        if (act === 'rename-ok') {
          const ii = $('pmEditInput');
          const nn = ((ii && ii.value) || '').trim();
          if (!nn) { toast('名称不能为空'); return; }
          const r = await Store.renamePaymentMethod(name, nn, cfg);
          if (!r.ok) { toast(r.error || '改名失败'); return; }
          pmEditName = '';
          toast('已改名' + (r.recordsChanged ? '，同步更新 ' + r.recordsChanged + ' 笔历史账单' : ''));
          await renderPaymentManage(); renderPaymentMethods(); renderList(); triggerSync();
          return;
        }
        if (act === 'delete-ok') {
          const r = await Store.deletePaymentMethod(name, cfg);
          if (!r.ok) { toast(r.error || '删除失败'); return; }
          pmDelName = '';
          toast('已删除「' + name + '」');
          await renderPaymentManage(); renderPaymentMethods(); triggerSync();
          return;
        }
      });
      const add = async () => {
        const ii = $('pmNewName');
        const nm = ((ii && ii.value) || '').trim();
        if (!nm) { toast('请输入名称'); return; }
        const r = await Store.addPaymentMethod(nm, cfg);
        if (!r.ok) { toast(r.error || '添加失败'); return; }
        if (ii) ii.value = '';
        toast('已添加「' + nm + '」');
        await renderPaymentManage(); renderPaymentMethods(); triggerSync();
      };
      $('btnPmAdd').onclick = add;
      $('pmNewName').onkeydown = e => { if (e.key === 'Enter') add(); };
    }
  }

  async function renderSettings() {
    cfg = await Store.getConfig();
    renderCatManager();
    renderPaymentManage();
    renderPmConfig(); // v21.9 进入设置页即回填最新默认分类（含自定义分类）
    $('cfgOwner').value = cfg.github.owner || ''; $('cfgRepo').value = cfg.github.repo || '';
    $('cfgBranch').value = cfg.github.branch || 'main';
    $('cfgRegistryPath').value = cfg.registryPath || 'registry/books.json';
    $('cfgToken').value = cfg.github.token || ''; $('cfgDeviceName').value = cfg.deviceName || '';
    $('cfgAuto').value = cfg.autoSync ? '1' : '0'; $('cfgInterval').value = String(cfg.intervalSec || 60);
    // v16.15：回填时明确回显"已保存"，并高亮当前快捷档，让设置状态一眼可见
    const hint = $('intervalSavedHint');
    if (hint) { hint.textContent = '✅ 当前已保存：' + fmtInterval(cfg.intervalSec || 60); hint.style.color = '#16a34a'; }
    document.querySelectorAll('#intervalChips .btn').forEach(b => b.classList.toggle('active', Number(b.dataset.sec) === (cfg.intervalSec || 60)));
    $('lastSyncText').textContent = cfg.sync.lastSyncAt ? new Date(cfg.sync.lastSyncAt).toLocaleString('zh-CN') : '从未同步';
    $('layoutText').textContent = '多账本 · 分块 v4 · schema v' + Store.SCHEMA;
    refreshEnvNotice();
    refreshLocalStorageStatus();
    const st = $('cfgStatus');
    if (cfg.sync.lastError) { st.className = 'status-line error'; st.querySelector('span:last-child').textContent = cfg.sync.lastError; }
    else if (cfg.sync.lastSyncAt) { st.className = 'status-line ok'; st.querySelector('span:last-child').textContent = '连接正常'; }
    else { st.className = 'status-line'; st.querySelector('span:last-child').textContent = '尚未测试连接'; }
    refreshLocalClearNotice();
    renderPrivacy();
    applyTimer();
  }
  $('btnSaveCfg').onclick = async () => {
    const c = await Store.getConfig();
    c.github.owner = $('cfgOwner').value.trim(); c.github.repo = $('cfgRepo').value.trim();
    c.github.branch = $('cfgBranch').value.trim() || 'main';
    c.registryPath = $('cfgRegistryPath').value.trim().replace(/^\/+|\/+$/g, '') || 'registry/books.json';
    c.github.token = $('cfgToken').value.trim(); c.deviceName = $('cfgDeviceName').value.trim() || '未命名设备';
    c.autoSync = $('cfgAuto').value === '1'; c.intervalSec = parseInt($('cfgInterval').value, 10) || 60;
    await Store.saveConfig(c); cfg = c; toast('配置已保存'); applyTimer();
    if (Sync.configured(cfg)) triggerSync(true);
  };
  // v16.10：自动同步开关/间隔改为【即改即存】。
  // 之前问题：下拉框改动只存在表单里，必须点「保存配置」才落库；期间任何一次
  // 同步有变化或切到设置页都会 renderSettings() 重渲染表单，把未保存的「关闭」
  // 重置回数据库里的「开启」，看起来就像「关掉后自己又打开了」。
  $('cfgAuto').onchange = async () => {
    const c = await Store.getConfig();
    c.autoSync = $('cfgAuto').value === '1';
    await Store.saveConfig(c); cfg = c; applyTimer();
    toast(c.autoSync ? '自动同步已开启' : '自动同步已关闭（仅手动同步）');
  };
  // v16.11：同步间隔改为自由输入（最短 15 秒、最长 1 天），失焦/回车即改即存
  function normInterval(v) { const n = parseInt(v, 10); if (!n || n < 15) return 15; if (n > 86400) return 86400; return n; }
  function fmtInterval(sec) { return sec % 60 === 0 && sec >= 60 ? (sec / 60) + ' 分钟' : sec + ' 秒'; }
  async function saveInterval() {
    const sec = normInterval($('cfgInterval').value);
    $('cfgInterval').value = String(sec);
    const c = await Store.getConfig();
    c.intervalSec = sec;
    await Store.saveConfig(c); cfg = c; applyTimer();
    const hint = $('intervalSavedHint');
    if (hint) { hint.textContent = '✅ 已保存为 ' + fmtInterval(sec); hint.style.color = '#16a34a'; }
    toast('✅ 同步间隔已保存为 ' + fmtInterval(sec));
  }
  // v16.15：三重保险——①显式「确定」按钮；②oninput 防抖即存（手机输入法不用点失焦）；③onchange 失焦即存
  $('cfgInterval').onchange = saveInterval;
  let _intervalTimer = null;
  $('cfgInterval').oninput = () => {
    const hint = $('intervalSavedHint');
    if (hint) { hint.textContent = '输入中…点「确定」或稍等自动保存'; hint.style.color = '#d97706'; }
    clearTimeout(_intervalTimer);
    _intervalTimer = setTimeout(saveInterval, 600); // 停手 0.6 秒自动保存，不用点确定
  };
  if ($('btnApplyInterval')) $('btnApplyInterval').onclick = () => { clearTimeout(_intervalTimer); saveInterval(); };
  // 快捷档：点击即存
  document.querySelectorAll('#intervalChips .btn').forEach(chip => {
    chip.onclick = () => {
      clearTimeout(_intervalTimer);
      $('cfgInterval').value = chip.dataset.sec;
      saveInterval();
      // 高亮当前档
      document.querySelectorAll('#intervalChips .btn').forEach(b => b.classList.toggle('active', b === chip));
    };
  });
  // v16.11：设置页手动同步按钮——自动同步关闭时也能随时拉一轮完整同步
  $('btnManualSync').onclick = async () => {
    const btn = $('btnManualSync');
    if (!Sync.configured(cfg)) { toast('请先填齐 Owner / Repo / Token'); return; }
    btn.disabled = true; btn.textContent = '同步中…'; toast('正在同步…');
    try { await triggerSync(true); toast('✅ 同步完成'); }
    catch (e) { toast('❌ 同步失败：' + (e.message || e)); }
    btn.disabled = false; btn.textContent = '⟳ 立即同步';
    await renderSettings();
  };
  $('btnTestCfg').onclick = async () => {
    // 用户手势中主动申请持久化存储（iOS 添加到主屏幕后通常可获批）
    Store.requestPersistence().then(granted => { if (granted) refreshEnvNotice(); });
    const c = await Store.getConfig();
    c.github.owner = $('cfgOwner').value.trim(); c.github.repo = $('cfgRepo').value.trim();
    c.github.branch = $('cfgBranch').value.trim() || 'main';
    c.github.token = $('cfgToken').value.trim();
    await Store.saveConfig(c); cfg = c;
    const st = $('cfgStatus');
    if (!Sync.configured(cfg)) { st.className = 'status-line error'; st.querySelector('span:last-child').textContent = '请填齐 Owner / Repo / Token'; return; }
    st.querySelector('span:last-child').textContent = '测试中…';
    const r = await Sync.checkConnection(cfg);
    st.className = 'status-line ' + (r.ok ? 'ok' : 'error');
    if (r.ok) {
      const priv = r.private === true ? '私有✓' : (r.private === false ? '公开✗' : '未知');
      let msg = '连接成功 · 账号 ' + r.user + ' · 仓库' + priv + ' · 角色「' + r.roleLabel + '」';
      // v16.8：Owner 与 Token 账号不一致且仓库探测失败 → 基本是 Owner 填错（如 xyf vs xyf999），自动纠正
      if (r.private == null && cfg.github.owner && cfg.github.owner !== r.user) {
        const wrong = cfg.github.owner;
        cfg.github.owner = r.user;
        await Store.saveConfig(cfg);
        $('cfgOwner').value = r.user;
        msg = '⚠ 检测到 Owner 填错了：你填「' + wrong + '」，但 Token 属于「' + r.user + '」，仓库应在「' + r.user + '」名下。已自动改为 ' + r.user + '，请再点一次「测试连接」确认仓库私有✓后再同步。';
        st.className = 'status-line error';
      }
      st.querySelector('span:last-child').textContent = msg;
    } else {
      st.querySelector('span:last-child').textContent = r.error;
    }
    await renderPrivacy();
  };

  // ===== v8.0 隐私与访问权限面板 =====
  function roleBadge(role) {
    const m = { owner: 'role-owner', editor: 'role-editor', viewer: 'role-viewer' };
    const label = (Sync.ROLE_LABEL || {})[role] || role || '未知';
    return '<span class="role-badge ' + (m[role] || '') + '">' + esc(label) + '</span>';
  }
  async function renderPrivacy() {
    const st = $('privacyStatus'); if (!st) return;
    const c = await Store.getConfig();
    if (!Sync.configured(c)) { st.className = 'status-line'; st.querySelector('span:last-child').textContent = '未配置 GitHub 仓库'; return; }
    const ctx = Sync.ctxForBook(c, null);
    const acc = await Sync.checkRepoAccess(ctx);
    if (!acc.ok) {
      st.className = 'status-line error';
      const hint = /404|不存在/.test(acc.error || '')
        ? '（多为 Owner/Repo 填错或仓库未创建：Owner 必须是 Token 所属账号名，如 xyf999，而不是别的写法）'
        : (/401|Token/.test(acc.error || '') ? '（请重新生成 Fine-grained PAT 并勾选 Contents 读写）' : '');
      st.querySelector('span:last-child').textContent = '权限检测失败：' + acc.error + hint;
      return;
    }
    const privOk = acc.private === true;
    const enc = await Store.getBooks();
    const unenc = enc.filter(b => !b.encrypted).length;
    st.className = 'status-line ' + (privOk ? 'ok' : 'error');
    // v16.13：这里必须用 innerHTML——roleBadge() 返回的是 <span> 标签，
    // 之前误用 textContent 导致徽章被当成纯文本显示成
    // 「<span class="role-badge role-owner">所有者</span>」。
    st.querySelector('span:last-child').innerHTML =
      '仓库' + (privOk ? '私有✓' : '公开✗（拒绝同步）') + ' · 你的角色' + roleBadge(acc.role) +
      (unenc ? ' · ⚠ ' + unenc + ' 个账本未加密' : ' · 全部账本已加密✓');
  }
  $('btnCheckAccess').onclick = async () => { await renderPrivacy(); toast('已刷新权限检测'); };
  $('btnManageMembers').onclick = async () => {
    const c = await Store.getConfig(); const g = c.github || {};
    if (!(g.owner && g.repo)) { toast('请先填写并保存 GitHub 仓库'); return; }
    const url = 'https://github.com/' + encodeURIComponent(g.owner) + '/' + encodeURIComponent(g.repo) + '/settings/access';
    // v16.7：安卓 WebView 内 window.open 被拦截，优先走原生桥调系统浏览器
    if (window.QingNative && typeof QingNative.openUrl === 'function') {
      try { QingNative.openUrl(url); toast('已用浏览器打开 GitHub 成员管理页'); return; }
      catch (e) { /* 桥失败则降级 */ }
    }
    const w = window.open(url, '_blank', 'noopener');
    if (w) return;
    // 最终降级：复制到剪贴板，提示手动打开
    try { await navigator.clipboard.writeText(url); toast('已复制 GitHub 成员管理链接，请用浏览器打开'); }
    catch (e) { toast('请用浏览器打开：' + url); }
  };
  $('btnRefreshMembers').onclick = async () => {
    const el = $('memberList'); if (!el) return;
    const c = await Store.getConfig();
    if (!Sync.configured(c)) { el.innerHTML = '<div class="empty">未配置 GitHub 仓库</div>'; return; }
    el.innerHTML = '<div class="desc">读取成员列表…</div>';
    const ctx = Sync.ctxForBook(c, null);
    const r = await Sync.listCollaborators(ctx);
    if (!r.ok) {
      const hint = /404|不存在/.test(r.error || '')
        ? '。请核对 Owner（应为 Token 所属账号名）/Repo 拼写，并确认仓库已创建'
        : '。成员列表需要「所有者」权限的 Token';
      el.innerHTML = '<div class="desc">读取失败：' + esc(r.error) + hint + '</div>';
      return;
    }
    el.innerHTML = r.members.length ? r.members.map(m =>
      '<div class="member-item"><span class="member-login">@' + esc(m.login) + '</span>' + roleBadge(m.role) + '</div>'
    ).join('') : '<div class="empty">无成员或权限不足</div>';
  };
  // 通用导出：安卓走原生文件选择器自选位置；桌面用 showSaveFilePicker；其余降级为浏览器下载
  // isCsv=true 时用 CSV 的 MIME 与扩展名过滤，JSON 保持默认
  async function exportJsonFile(content, suggestedName, successMsg, isCsv) {
    // 1) 安卓 APP：系统文件选择器，用户自己选保存位置
    if (window.QingNative && typeof QingNative.saveJson === 'function') {
      const r = await Store.saveJsonNative(suggestedName, content);
      if (r && r.ok) { toast(successMsg + ' · 已保存到「' + (r.name || suggestedName) + '」'); return true; }
      if (r && r.error && r.error !== '已取消保存') { toast('保存失败：' + r.error); return false; }
      if (r && r.error === '已取消保存') return false;
      // 桥不可用则继续降级
    }
    // 2) 桌面 Chrome/Edge：让用户选保存位置
    if (window.showSaveFilePicker) {
      try {
        const types = isCsv
          ? [{ description: 'CSV 文件', accept: { 'text/csv': ['.csv'] } }]
          : [{ description: 'JSON 文件', accept: { 'application/json': ['.json'] } }];
        const handle = await window.showSaveFilePicker({ suggestedName, types });
        const w = await handle.createWritable(); await w.write(content); await w.close();
        toast(successMsg + ' · 已保存到你选择的位置');
        return true;
      } catch (e) { if (e && e.name === 'AbortError') return false; /* 其他错误降级 */ }
    }
    // 3) 降级：浏览器默认下载（Safari / 普通浏览器）
    const blob = new Blob([content], { type: isCsv ? 'text/csv;charset=utf-8' : 'application/json' });
    const a = document.createElement('a'); a.href = URL.createObjectURL(blob);
    a.download = suggestedName; a.click(); URL.revokeObjectURL(a.href);
    toast(successMsg + ' · 已下载到浏览器默认文件夹（可在系统「下载」中查看）');
    return true;
  }
  $('btnExport').onclick = async () => {
    // 导出为本地APP(qzb-p2p-v1)兼容的单个JSON文件，可直接导入本地「轻账本」APP
    const content = await Store.exportJSON('qzb');
    await exportJsonFile(content, 'ledger.json', '已导出账本 JSON');
  };
  // CSV 导出：收支明细表格，金额单位元，Excel/WPS 可直接打开
  $('btnExportCsv').onclick = async () => {
    const content = await Store.exportCSV();
    await exportJsonFile(content, '轻账本-收支明细-' + today() + '.csv', '已导出收支明细 CSV', true);
  };
  // CSV 导入：复用文件选择通道，按记录 ID 去重追加
  $('btnImportCsv').onclick = async () => {
    const picked = await pickJsonText();
    if (!picked) return;
    try {
      const r = await Store.importCSV(picked.content, cfg);
      if (r.allDuplicate) toast('CSV 中的记录已全部存在（按记录 ID 去重），未重复导入');
      else toast('CSV 导入成功：新增 ' + r.added + ' 笔' + (r.skipped ? '，跳过 ' + r.skipped + ' 行（重复/无效）' : ''));
      ledger = await Store.getLedger();
      renderSettings(); renderCategories(); renderList();
      if (Sync.configured(cfg)) triggerSync(true);
    } catch (err) { toast('CSV 导入失败：' + err.message); }
  };
  // 选择 JSON 文件并读取文本：安卓优先走原生桥（可靠），其余用 <input type=file>。
  // 返回 {content,name} 或 null（取消/不支持）。导入纯本地操作，不依赖 GitHub 配置。
  async function pickJsonText() {
    const nat = await Store.importJsonNative();
    if (nat !== null) {
      if (!nat.ok) { toast(nat.error === '已取消选择' ? '已取消导入' : ('读取失败：' + nat.error)); return null; }
      return { content: nat.content, name: nat.name };
    }
    // 回退：click 隐藏的 file input，等待 onchange
    return await new Promise((resolve) => {
      const inp = $('importFile');
      const done = (val) => { inp.removeEventListener('change', onChange); inp.value = ''; resolve(val); };
      const onChange = async e => {
        const f = e.target.files && e.target.files[0];
        if (!f) { done(null); return; }
        done({ content: await f.text(), name: f.name });
      };
      inp.addEventListener('change', onChange);
      inp.click();
      // 用户取消时 change 不触发，4 分钟后由浏览器自身清理；此处不强制超时以免影响大文件
    });
  }

  async function doImportLedger() {
    const picked = await pickJsonText();
    if (!picked) return;
    try {
      const r = await Store.importJSON(picked.content, cfg);
      const src = r && r.__importFormat === 'qzb' ? '本地APP格式' : '轻账本备份';
      toast('导入成功（识别为' + src + '）');
      ledger = await Store.getLedger();
      renderSettings(); renderCategories();
      // 未配置 GitHub 时也能正常导入，只是不推送；配置好后再同步
      if (Sync.configured(cfg)) triggerSync(true);
      else renderList();
    }
    catch (err) { toast('导入失败：' + err.message); }
  }
  $('btnImport').onclick = doImportLedger;
  // 保留旧的 onchange（非原生路径也可能被直接触发），但与 pickJsonText 不冲突：
  // pickJsonText 自己监听 change，这里仅作兜底且避免重复导入——通过标记跳过。
  $('importFile').onchange = null;
  $('btnHistory').onclick = async () => {
    if (!Sync.configured(cfg)) { toast('请先配置 GitHub'); return; }
    const list = await Sync.listCommits(cfg, 15, activeBook);
    $('historyList').innerHTML = list.length ? list.map(c => `<div class="commit-item"><div class="m">${esc(c.message.split('\n')[0])}</div><div class="d">${new Date(c.date).toLocaleString('zh-CN')} · ${esc(c.author)}</div><div class="d" style="font-family:monospace">${c.sha.slice(0, 12)}</div></div>`).join('') : '<div class="muted">暂无历史提交</div>';
  };
  $('btnReset').onclick = async () => {
    if (!confirm('确定清空当前账本？将删除本机所有记录/资产/借欠款/黄金，并把删除同步到 GitHub（其他设备下次同步也会清空）。此操作不可撤销，建议先导出备份。')) return;
    await Store.resetLedger(cfg);
    toast('账本已清空，正在同步删除…'); renderSettings();
    // 立即主动同步，让删除墓碑尽快推送到 GitHub，避免自动同步前用户看到"没反应"
    if (Sync.configured(cfg)) triggerSync(true);
  };
  // 仅清空本机：清本机数据，GitHub 保留；该账本暂停同步，直到用户主动恢复
  $('btnResetLocal').onclick = async () => {
    if (!confirm('仅清空本机？将删除本机所有记录/资产/借欠款/黄金，GitHub 上的数据原样保留，本账本会暂停同步。暂停期间的记账只存本机；点「恢复本账本同步」后，云端旧记录会重新拉回本机，与期间的记账合并，不会删除云端数据。建议先导出备份。')) return;
    await Store.resetLedgerLocalOnly(cfg);
    toast('本机已清空（GitHub 数据保留，本账本已暂停同步）');
    cfg = await Store.getConfig();
    await refreshLocalClearNotice();
    renderSettings(); renderList();
  };
  $('btnResumeSync').onclick = async () => {
    if (!confirm('恢复本账本同步？恢复后会把 GitHub 上保留的旧记录重新拉回本机明细（本机清空期间的记账不会被删）。若你确实想让云端也一起清空，请改用「清空当前账本（含云端同步删除）」。')) return;
    await Store.resumeBookSync();
    toast('已恢复本账本同步');
    await refreshLocalClearNotice(); renderSettings();
    if (Sync.configured(cfg)) triggerSync(true);
  };
  // 根据当前账本的 syncPaused 标志，显示"已暂停"提示与"恢复同步"按钮
  async function refreshLocalClearNotice() {
    const book = await Store.getBook(cfg.activeBookId);
    const paused = !!(book && book.syncPaused);
    const btn = $('btnResumeSync'), notice = $('localClearNotice');
    if (!btn || !notice) return;
    btn.classList.toggle('hidden', !paused);
    notice.classList.toggle('hidden', !paused);
    if (paused) {
      const t = book.syncPausedAt ? new Date(book.syncPausedAt).toLocaleString('zh-CN') : '';
      notice.innerHTML = '<b>本账本已暂停同步</b>：' + (t ? '清空于 ' + t + '。' : '') + 'GitHub 数据保留未动。此账本的新记账只存本机，不会上传；点上方「恢复本账本同步」即可把云端旧记录重新拉回本机（期间的记账不会被删）。';
    }
  }
  // ---------- 环境风险提示（iOS / 持久存储） ----------
  async function refreshEnvNotice() {
    const el = $('envNotice'); if (!el) return;
    const ua = navigator.userAgent || '';
    const isIOS = /iPad|iPhone|iPod/.test(ua) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
    const standalone = !!navigator.standalone || (window.matchMedia && window.matchMedia('(display-mode: standalone)').matches);
    let persistent = null;
    try { if (navigator.storage && navigator.storage.persisted) persistent = await navigator.storage.persisted(); } catch (e) {}
    const lines = [];
    let level = 'ok';
    if (isIOS && !standalone) {
      level = 'warn';
      lines.push('<b>⚠️ 你正在 iPhone/iPad 的浏览器标签页中使用。</b>iOS 会在连续 7 天不打开后清理本机数据（含令牌）。');
      lines.push('<b>请点底部"分享"→"添加到主屏幕"，以后从桌面图标打开</b>，可大幅降低被清理的概率。');
    } else if (isIOS && standalone) {
      lines.push('✅ 检测到你已从<b>主屏幕图标</b>打开（独立计数，数据更不易被清理）。');
    } else {
      lines.push('当前为桌面 / 安卓环境，本机数据保存在浏览器内部存储。');
    }
    if (persistent === true) lines.push('持久存储：<b>已获得</b>，浏览器不会因空间压力优先清理本站数据。');
    else if (persistent === false) {
      if (level === 'ok') level = 'info';
      lines.push('持久存储：未获得。可点下方「申请持久存储」进一步降低被清理概率。');
    }
    el.className = 'env-notice ' + level;
    el.innerHTML = lines.map(x => `<div>${x}</div>`).join('');
  }
  $('btnPersist').onclick = async () => {
    const granted = await Store.requestPersistence();
    toast(granted ? '已获得持久存储授权' : '浏览器未授予（若已添加到主屏幕通常无需担心）');
    refreshEnvNotice(); refreshLocalStorageStatus();
  };
  // 配置备份导出/恢复
  $('btnExportCfg').onclick = async () => {
    const content = await Store.exportConfigJSON();
    await exportJsonFile(content, '轻账本-配置备份-' + today() + '.json', '配置备份已导出（含令牌，请妥善保管）');
  };
  $('btnImportCfg').onclick = async () => {
    const picked = await pickJsonText();
    if (!picked) return;
    try {
      await Store.importConfigJSON(picked.content);
      cfg = await Store.getConfig();
      toast('配置已恢复，请检查填写的仓库信息'); renderSettings(); applyTimer();
      if (Sync.configured(cfg)) setTimeout(() => triggerSync(true), 600);
    } catch (err) { toast('恢复失败：' + err.message); }
  };
  $('importCfgFile').onchange = null;

  // ============ v18.2 孤儿数据清理：扫描 → 预览（可勾选）→ 确认软删 ============
  let orphanScanCache = null;
  function renderOrphanResult(scan) {
    const box = $('orphanResult'); if (!box) return;
    if (!scan || !scan.total) {
      box.innerHTML = '<div class="orphan-ok">✅ 没有发现孤儿数据，账本很干净。</div>';
      return;
    }
    box.innerHTML = `
      <div class="orphan-summary">扫描到 <b>${scan.total}</b> 条孤儿数据，分布在 ${scan.groups.length} 类。默认为全选，可取消勾选不想清理的类别。</div>
      <div class="orphan-groups">
        ${scan.groups.map(g => `
          <label class="orphan-group">
            <span class="orphan-group-head">
              <input type="checkbox" class="orphan-chk" data-orphan-key="${g.key}" checked>
              <b>${esc(g.label)}</b>
              <span class="orphan-count">${g.count} 条</span>
            </span>
            <span class="orphan-items">${g.items.slice(0, 8).map(it =>
              `<span class="orphan-item"><span>${esc(it.date || '')}${it.desc ? ' · ' + esc(it.desc) : ''}</span><span>${yuan(it.amount)}</span></span>`
            ).join('')}${g.count > 8 ? `<span class="orphan-more">… 另 ${g.count - 8} 条</span>` : ''}</span>
          </label>
        `).join('')}
      </div>
      <div class="btn-row" style="margin-top:12px">
        <button class="btn ghost small" id="btnOrphanAll">全选</button>
        <button class="btn ghost small" id="btnOrphanNone">全不选</button>
        <button class="btn danger small" id="btnOrphanClean">🧹 清理选中</button>
      </div>
      <div class="hint" style="margin-top:8px">清理前建议先「导出 ledger.json」备份。清理只作用于上面勾选的类别，采用软删除并同步到所有设备；<b>不影响任何仍有宿主在用的单据，也不影响正常账本明细</b>。</div>`;
    $('btnOrphanAll').onclick = () => document.querySelectorAll('.orphan-chk').forEach(c => c.checked = true);
    $('btnOrphanNone').onclick = () => document.querySelectorAll('.orphan-chk').forEach(c => c.checked = false);
    $('btnOrphanClean').onclick = async () => {
      const keys = Array.from(document.querySelectorAll('.orphan-chk:checked')).map(c => c.dataset.orphanKey);
      if (!keys.length) { toast('请先勾选要清理的类别'); return; }
      const n = scan.groups.filter(g => keys.includes(g.key)).reduce((s, g) => s + g.count, 0);
      if (!confirm('确认清理选中的 ' + keys.length + ' 类、共 ' + n + ' 条孤儿数据？\n清理后会自动同步到所有设备，建议先导出备份。')) return;
      try {
        const res = await Store.pmCleanOrphans(keys, cfg);
        toast('已清理 ' + res.total + ' 条孤儿数据');
        orphanScanCache = null;
        $('orphanResult').innerHTML = '<div class="orphan-ok">✅ 清理完成，共 ' + res.total + ' 条。已同步，稍后可再次扫描确认。</div>';
        ledger = await Store.getLedger();
        renderPmProjectCards && renderPmProjectCards();
        renderSettings();
        triggerSync && triggerSync();
      } catch (err) { toast('清理失败：' + err.message); }
    };
  }
  if ($('btnOrphanScan')) $('btnOrphanScan').onclick = async () => {
    try {
      $('orphanResult').innerHTML = '<div class="hint">扫描中…</div>';
      const scan = await Store.pmScanOrphans();
      orphanScanCache = scan;
      renderOrphanResult(scan);
    } catch (err) {
      $('orphanResult').innerHTML = '<div class="orphan-ok" style="color:#d13">扫描失败：' + esc(err.message) + '</div>';
    }
  };

  async function refreshLocalStorageStatus() {
    const h = await Store.getLocalDirHandle();
    const mode = Store.storageMode();
    const dirEl = $('dirStatus');
    const modeName = mode === 'native' ? '安卓本机文件夹' : (mode === 'fsapi' ? '本机文件夹' : '浏览器内部存储');
    let realPath = h && h.path ? h.path : '';
    if (!realPath && mode === 'native') realPath = await Store.localDirPath();
    if (h) dirEl.textContent = '当前镜像位置：' + (realPath || h.name || '已选择') + '（' + modeName + '，每次同步自动写入副本）';
    else if (mode !== 'none') dirEl.textContent = '当前：' + modeName + '（点「选择本地文件夹」可在你指定的位置保存副本）';
    else dirEl.textContent = '当前：浏览器内部存储（本浏览器不支持自动镜像，请用「导出本地备份」）';
    const health = await Store.storageHealth();
    let txt = 'IndexedDB：' + (health.indexedDB === 'ok' ? '正常' : health.indexedDB);
    if (health.estimate) txt += ' · 已用 ' + (health.estimate.usage / 1024).toFixed(0) + ' KB';
    if (mode === 'native') txt += ' · 安卓 SAF 文件夹授权（重启后仍有效）';
    else if (health.persistent === true) txt += ' · 已获持久存储授权';
    else if (health.persistent === false) txt += ' · 未获持久授权（建议保持添加到主屏幕）';
    $('storageHealthText').textContent = txt;
  }
  $('btnChooseDir').onclick = async () => {
    if (!Store.fsSupported()) { toast('当前浏览器不支持选择文件夹（iOS Safari 请用导出备份）'); return; }
    try {
      const h = await Store.pickLocalDir();
      await Store.setLocalDirHandle(h);
      toast('已选择文件夹：' + (h.path || h.name || '本地文件夹'));
      await refreshLocalStorageStatus();
      const r = await Store.mirrorToLocalDir(cfg);
      const where = h.path || h.name || '所选文件夹';
      toast(r.ok ? ('已写入本地副本 · ' + where) : ('镜像失败：' + r.error + '（请重新选择文件夹）'));
    } catch (e) { if (e.name !== 'AbortError' && !/取消/.test(e.message)) toast('选择失败：' + e.message); }
  };
  $('btnMirrorNow').onclick = async () => {
    if (!(await Store.getLocalDirHandle())) { toast('请先选择本地文件夹'); return; }
    const r = await Store.mirrorToLocalDir(cfg);
    toast(r.ok ? ('已镜像 ' + r.at) : ('失败：' + r.error));
  };
  $('btnClearDir').onclick = async () => { await Store.clearLocalDirHandle(); toast('已取消本地文件夹'); refreshLocalStorageStatus(); };

  // ---------- 同步调度 ----------
  function applyTimer() {
    clearInterval(syncTimer);
    if (cfg && cfg.autoSync && Sync.configured(cfg)) syncTimer = setInterval(() => triggerSync(), (cfg.intervalSec || 60) * 1000);
  }
  async function triggerSync(force) {
    const c = await Store.getConfig();
    if (!Sync.configured(c)) { setStatus('', '未配置'); return; }
    const out = await Sync.sync({ onStatus: (kind, text) => setStatus(kind, text) });
    cfg = await Store.getConfig(); activeBook = await Store.getActiveBook();
    refreshHeader();
    // v16.9：本轮同步【云端和本地都没有任何变化】时不刷新页面，避免每分钟闪动打扰；
    // 只有真的拉到了数据/推送了数据/恢复出了账本/出错时才重渲染当前页。
    const changed = (out && out.registry && (out.registry.added > 0 || out.registry.pushed))
      || ((out && out.books) || []).some(r => r.ok === false || r.migrated
        || (Array.isArray(r.pushed) && r.pushed.length) || (Array.isArray(r.pulled) && r.pulled.length));
    if (changed || force) refreshCurrentPage();
    const res = await Store.getConfig();
    if (!res.sync.lastError && (await Store.getLocalDirHandle())) Store.mirrorToLocalDir(res).catch(() => {});
  }
  $('btnSync').onclick = () => triggerSync(true);
  // v16.10：自动同步关闭时，切回前台 / 网络恢复不再自动触发同步；手动点「立即同步」始终可用
  window.addEventListener('online', async () => { const c = await Store.getConfig(); if (c.autoSync) triggerSync(true); });
  document.addEventListener('visibilitychange', async () => {
    if (document.hidden) return;
    const c = await Store.getConfig(); if (c.autoSync) triggerSync();
  });

  // ================= 智能录入弹窗（一句话多笔 + 语音 + 自动识别项目交易） =================
  function openAiSheet() {
    $('aiSheetMask').classList.add('show');
    $('aiMultiText').focus();
  }
  function closeAiSheet() {
    $('aiSheetMask').classList.remove('show');
    aiMultiItems = [];
    $('aiMultiResult').innerHTML = '';
    $('aiVoiceStatus').classList.add('hidden');
  }
  $('aiSheetClose').onclick = closeAiSheet;
  $('aiMultiCancel').onclick = closeAiSheet;
  $('aiSheetMask').addEventListener('click', e => { if (e.target === $('aiSheetMask')) closeAiSheet(); });

  // 语音输入：优先安卓原生桥，降级 Web Speech API（见 pm.js 的 PM.Speech）
  $('aiVoice').onclick = async () => {
    const status = $('aiVoiceStatus');
    status.classList.remove('hidden');
    if (!window.PM || !PM.Speech) { status.textContent = '语音模块未加载，请用文字输入'; return; }
    if (!PM.Speech.supported()) { status.textContent = '当前浏览器不支持语音输入，请用文字输入'; return; }
    status.textContent = '🎙 正在聆听…请说出要记的账';
    try {
      const text = await PM.Speech.capture('zh-CN', t => { status.textContent = '识别中：' + t; });
      if (text) {
        const prev = ($('aiMultiText').value || '').trim();
        $('aiMultiText').value = prev ? prev + '；' + text : text;
        status.textContent = '✓ 识别完成，已填入输入框，可继续补充后点「智能解析」';
      } else status.textContent = '未识别到内容，请重试或改用文字输入';
    } catch (e) { status.textContent = e.message || '语音识别失败'; }
  };

  // 解析文字 → 多笔可编辑卡片；同时用 PM 规则引擎识别是否属于项目交易
  $('aiMultiParse').onclick = async () => {
    const text = ($('aiMultiText').value || '').trim();
    if (!text) { toast('请先输入内容'); return; }
    if (!window.Extract || !Extract.parseMulti) { toast('智能识别引擎未加载'); return; }
    const cur = await Store.getLedger();
    const ctx = { categories: cur.categories, accounts: cur.accounts, feeRate: cur.feeRate };
    const r = Extract.parseMulti(text, ctx);
    if (!r.ok || !r.items.length) { toast('识别失败：' + (r.error || '没有识别到金额')); return; }
    const pmCtx = {
      projects: cur.projects || [], products: cur.products || [],
      categories: cur.categories || {}, rules: cur.pmRules || [], config: cur.pmConfig || Store.defaultPMConfig()
    };
    aiMultiItems = r.items.map(it => {
      const seg = it.rawText || it.note || '';
      // 项目意图识别：只识别"带货/采购/充值"类，普通生活消费保持纯记账
      let pmKind = '';
      if (/闲鱼|咸鱼|售出|卖出|转卖|二手|成本|进价|售价|手续费|抽成|佣金/.test(seg)) pmKind = 'sale';
      else if (/预充值|充值/.test(seg)) pmKind = 'recharge';
      else if (/采购|进货|购入|入库/.test(seg)) pmKind = 'purchase';
      const pd = (window.PM && PM.parse) ? PM.parse(seg, pmCtx) : null;
      let showAmount = Number(it.amountYuan || it.amount);
      // 项目交易：卡片金额与保存口径一致（销售=净额，采购=总额，充值=原额）
      if (pmKind === 'sale' && pd && pd.price != null) {
        showAmount = Math.round((pd.price - (pd.fee || 0)) * 100) / 100;
      } else if (pmKind === 'purchase' && pd && pd.price != null) {
        showAmount = Math.round(pd.price * (pd.qty || 1) * 100) / 100;
      }
      return {
        note: it.note || '', amount: String(showAmount),
        type: it.type, category: it.category, date: it.date || today(),
        mode: it.mode || 'direct', unitPrice: it.unitPrice, quantity: it.quantity,
        gross: it.gross, feeRate: it.feeRate, fee: it.fee,
        rawSeg: seg, pmKind, pmDraft: pd,
        pmOn: !!pmKind, // 识别为项目交易时默认勾选录入项目
        projectId: (pd && pd.projectId) || '', productId: (pd && pd.productId) || ''
      };
    });
    renderAiMulti();
    const pmCount = aiMultiItems.filter(x => x.pmOn).length;
    toast('识别到 ' + aiMultiItems.length + ' 笔' + (pmCount ? '，其中 ' + pmCount + ' 笔将同时录入项目管理' : '') + '，请核对后保存');
  };

  function renderAiMulti() {
    const box = $('aiMultiResult');
    if (!aiMultiItems.length) { box.innerHTML = ''; return; }
    const cats = (ledger && ledger.categories) || { expense: [], income: [] };
    const catOptions = (type, selected) => {
      let list = (cats[type] || []).slice();
      if (selected && list.indexOf(selected) < 0) list.unshift(selected); // 保留已识别但不在分类表的分类
      if (!list.length) list = ['其他'];
      return list.map(c => `<option value="${esc(c)}" ${c === selected ? 'selected' : ''}>${esc(c)}</option>`).join('');
    };
    const prods = (ledger.products || []).filter(p => !p.deleted);
    const projects = (ledger.projects || []).filter(p => !p.deleted);
    const prodOpts = sel => '<option value="">未指定产品</option>' + prods.map(p => `<option value="${p.id}" ${p.id === sel ? 'selected' : ''}>${esc(p.name)}</option>`).join('');
    const projOpts = sel => '<option value="">未指定项目</option>' + projects.map(p => `<option value="${p.id}" ${p.id === sel ? 'selected' : ''}>${esc(p.name)}</option>`).join('');
    const pmKindName = { sale: '📦 销售单', purchase: '🛒 采购单', recharge: '💳 预充值' };
    box.innerHTML = aiMultiItems.map((it, i) => {
      const typeOpts = `<option value="expense" ${it.type === 'expense' ? 'selected' : ''}>支出</option><option value="income" ${it.type === 'income' ? 'selected' : ''}>收入</option>`;
      const pmBlock = it.pmKind ? `<div class="mi-pm ${it.pmOn ? 'on' : ''}">
        <label class="mi-pm-toggle"><input type="checkbox" data-f="pmOn" data-i="${i}" ${it.pmOn ? 'checked' : ''}> 同时录入项目 · <b>${pmKindName[it.pmKind]}</b></label>
        ${it.pmOn ? `<div class="mi-pm-fields">
          <select data-f="projectId" data-i="${i}">${projOpts(it.projectId)}</select>
          <select data-f="productId" data-i="${i}">${prodOpts(it.productId)}</select>
          ${it.pmDraft && it.pmDraft.fee != null ? `<span class="mi-pm-tag">手续费 ¥${it.pmDraft.fee}</span>` : ''}
          ${it.pmDraft && it.pmDraft.cost != null ? `<span class="mi-pm-tag">成本 ¥${it.pmDraft.cost}</span>` : ''}
        </div>` : ''}
      </div>` : '';
      return `<div class="ai-multi-item" data-idx="${i}">
        <div class="mi-row1">
          <input class="mi-note" data-f="note" data-i="${i}" value="${esc(it.note)}" placeholder="备注">
          <input class="mi-amount" data-f="amount" data-i="${i}" value="${esc(it.amount)}" inputmode="decimal" placeholder="金额">
          <button class="mi-del" data-del="${i}" title="删除这笔">✕</button>
        </div>
        <div class="mi-row2">
          <select data-f="type" data-i="${i}">${typeOpts}</select>
          <select data-f="category" data-i="${i}" data-type="${it.type}">${catOptions(it.type, it.category)}</select>
          <input type="date" data-f="date" data-i="${i}" value="${esc(it.date)}">
        </div>
        ${pmBlock}
      </div>`;
    }).join('');
    // 事件绑定
    box.querySelectorAll('[data-f]').forEach(el => {
      el.onchange = () => {
        const i = Number(el.dataset.i), f = el.dataset.f;
        if (f === 'pmOn') {
          aiMultiItems[i].pmOn = el.checked;
          renderAiMulti(); // 重绘以显示/隐藏项目字段
          return;
        }
        aiMultiItems[i][f] = el.value;
        if (f === 'type') {
          // 类型切换时刷新分类下拉
          const catSel = box.querySelector(`select[data-f="category"][data-i="${i}"]`);
          if (catSel) {
            const list = (cats[el.value] || []);
            catSel.innerHTML = list.map(c => `<option value="${esc(c)}">${esc(c)}</option>`).join('');
            aiMultiItems[i].category = el.value === 'income' ? (list.indexOf('兼职') >= 0 ? '兼职' : (list[0] || '兼职')) : (list[0] || '其他');
            if (aiMultiItems[i].category) catSel.value = aiMultiItems[i].category;
          }
        }
      };
      if (el.tagName === 'INPUT' && el.type !== 'checkbox') el.oninput = () => { aiMultiItems[Number(el.dataset.i)][el.dataset.f] = el.value; };
    });
    box.querySelectorAll('[data-del]').forEach(btn => {
      btn.onclick = () => { aiMultiItems.splice(Number(btn.dataset.del), 1); renderAiMulti(); };
    });
  }

  // 保存全部：普通记录直接记账；识别为项目交易的，同时生成项目单据与对应流水
  $('aiMultiSave').onclick = async () => {
    if (!aiMultiItems.length) { toast('没有可保存的记录'); return; }
    let ok = 0, fail = 0, pmOk = 0;
    const cfgNow = pmCfg();
    for (const it of aiMultiItems) {
      const amt = Number(it.amount);
      if (!isFinite(amt) || amt <= 0) { fail++; continue; }
      try {
        const fen = Math.round(amt * 100);
        if (!it.pmOn || !it.pmKind) {
          // 普通记一笔
          await Store.addRecord({
            type: it.type, amount: amt, category: it.category || '其他',
            note: it.note || '', date: it.date || today(),
            mode: it.mode || 'direct', unitPrice: it.unitPrice, quantity: it.quantity,
            gross: it.gross, feeRate: it.feeRate, fee: it.fee
          }, cfg);
        } else if (it.pmKind === 'sale') {
          // 销售单：手续费先扣、按公式算利润、净额记收入流水
          const d = it.pmDraft || {};
          const price = d.price != null ? d.price : amt;
          const fee = d.fee != null ? d.fee : (it.fee ? it.fee / 100 : 0);
          const cost = d.cost != null ? d.cost : 0;
          const qty = d.qty || 1;
          const salesFen = Math.round(price * qty * 100);
          const feeFen = Math.round(fee * 100);
          let profit = 0;
          try { profit = Math.round(PM.evalFormula(cfgNow.formula || Store.defaultPMConfig().formula, {
            销售额: salesFen / 100, 手续费: fee, 成本: cost, 运费: 0, 数量: qty, 售价: price
          }) * 100); } catch (e) { profit = 0; }
          const saleId = Store.uuid();
          await Store.pmUpsert('sales', {
            id: saleId, projectId: it.projectId || '', productId: it.productId || '', qty,
            price: Math.round(price * 100), fee: feeFen, freight: 0,
            platform: d.platform || cfgNow.defaults?.platform || '', income: salesFen - feeFen,
            cost: Math.round(cost * 100), profit, category: it.category || '兼职', date: it.date || today(), unitFixed: true
          }, cfg);
          await Store.addRecord({
            type: 'income', amount: Math.max(0, salesFen - feeFen) / 100,
            category: it.category || '兼职',
            note: '智能销售 ' + (it.note || '').slice(0, 12) + ' · 成本' + yuan(Math.round(cost * 100)) + ' 利润' + yuan(profit),
            date: it.date || today(), sourceModule: 'project_mgmt', sourceType: 'sale', sourceId: saleId, unitFixed: true
          }, cfg);
          pmOk++;
        } else if (it.pmKind === 'purchase') {
          // 采购单 + 支出流水（余额/现金都记支出，保证成本有记录）
          const d = it.pmDraft || {};
          const qty = d.qty || 1;
          const unit = d.price != null ? d.price : amt;      // 单价
          const totalFen = Math.round(unit * qty * 100);       // 总额 = 单价 × 数量
          const { purchase: aiPur } = await Store.pmPurchaseIn({
            projectId: it.projectId || '', productId: it.productId || '', qty,
            unitPrice: unit,
            total: unit * qty, freight: d.freight || 0,
            supplier: '', date: it.date || today(), payType: 'cash', accountId: '', note: it.note || ''
          }, cfg);
          await Store.addRecord({
            type: 'expense', amount: totalFen / 100, category: it.category || '购物',
            note: '智能采购 ' + (it.note || '').slice(0, 12) + ' ×' + qty + (aiPur.billNo ? ' [' + aiPur.billNo + ']' : ''),
            date: it.date || today(), sourceModule: 'project_mgmt', sourceType: 'purchase', sourceId: aiPur.id, flowKind: 'purchase',
            projectId: it.projectId || '', unitFixed: true
          }, cfg);
          pmOk++;
        } else if (it.pmKind === 'recharge') {
          // 预充值：默认充入第一个预充值账户（没有则自动建一个），记支出流水
          // v21.8 修复：每笔都从最新账本重取账户余额，避免同一次智能录入多笔充值相互覆盖
          let accts = ((await Store.getLedger()).prepaid || []).filter(a => !a.deleted && a.kind === 'account');
          if (!accts.length) {
            const newId = Store.uuid();
            await Store.pmUpsert('prepaid', { id: newId, kind: 'account', platform: '预充值账户', ident: '', balance: 0 }, cfg);
            accts = [{ id: newId, platform: '预充值账户', balance: 0 }];
          }
          const acc = accts[0];
          await Store.pmUpsert('prepaid', { id: acc.id, kind: 'account', platform: acc.platform, ident: acc.ident || '', balance: (acc.balance || 0) + fen }, cfg);
          await Store.pmUpsert('prepaid', { id: Store.uuid(), kind: 'txn', accountId: acc.id, type: 'recharge', amount: fen, fee: 0, date: it.date || today(), note: '智能录入充值' }, cfg);
          await Store.addRecord({
            type: 'expense', amount: fen / 100, category: '其他',
            note: '预充值 ' + acc.platform, date: it.date || today(),
            sourceModule: 'project_mgmt', sourceType: 'recharge', sourceId: acc.id, unitFixed: true
          }, cfg);
          pmOk++;
        }
        ok++;
      } catch (e) { fail++; }
    }
    closeAiSheet();
    $('aiMultiText').value = '';
    ledger = await Store.getLedger();
    go('list');
    toast('已保存 ' + ok + ' 笔' + (pmOk ? '（含 ' + pmOk + ' 笔项目单据）' : '') + (fail ? '，' + fail + ' 笔金额无效跳过' : ''));
    if (Sync.configured(cfg)) triggerSync(true);
  };

  // ==================================================================
  // 项目管理 v9.0（项目—产品—采购—库存—销售—流水 全链路）
  // ==================================================================
  let pmtab = 'board';
  let pmActiveProjectId = '';
  let pmSearchLockedProj = null; // v15.0 检索项目锁定：切项目时重锁，同一项目内保留用户选择
  const PM_FIELD_LABELS = {
    date: '日期', product: '产品', qty: '数量', price: '售价',
    fee: '手续费', freight: '运费', buyer: '买家', platform: '平台', note: '备注'
  };
  function pmCfg() { return (ledger && ledger.pmConfig) || Store.defaultPMConfig(); }
  // v20.8 统一默认分类：recharge=记充值支出 / sale=记销售与销售额收入 / income=通用收入(默认兼职) / expense=通用支出
  function defCat(kind) { return Store.pmDefaultCategory ? Store.pmDefaultCategory(ledger, kind) : (kind === 'expense' || kind === 'recharge' ? '其他' : '兼职'); }
  // v21.9 预充值平台自定义分类输入：账本分类 + 平台自定义分类合并候选，支持直接手输任意分类名
  function pmCatOptions(kind) { return Store.pmCategoryOptions ? Store.pmCategoryOptions(ledger, kind) : ((ledger?.categories?.[kind] || []).map(c => typeof c === 'string' ? c : c.name)); }
  function pmCatInput(id, kind, val, placeholder) {
    const list = pmCatOptions(kind), cur = String(val || '').trim();
    const pool = cur && list.indexOf(cur) < 0 ? [cur].concat(list) : list;
    return `<input id="${id}" list="dl_${id}" value="${esc(cur)}" placeholder="${esc(placeholder || '选择或输入自定义分类')}" autocomplete="off">`
      + `<datalist id="dl_${id}">${pool.map(c => `<option value="${esc(c)}"></option>`).join('')}</datalist>`;
  }
  async function pmRememberCat(kind, name) {
    if (!name) return;
    try { await Store.pmRememberCustomCategory(kind, name, cfg); } catch (e) { console.warn('记忆自定义分类跳过', e); }
  }
  // v11.0 项目类型：recharge 预充值收益 / trade 低买高卖 / batch 批量分销 / general 通用
  function pmCurProject() { return (ledger.projects || []).find(p => p.id === pmActiveProjectId && !p.deleted) || null; }
  // v17.5 预充值平台项目：ptype=recharge 的按"平台预充值→消耗→加价卖出"链路运作
  function pmIsRechargePlatform() { return pmType() === 'recharge'; }
  function pmType() { return (pmCurProject()?.ptype) || 'general'; }
  function pmTypeName(t) { return (Store.PROJECT_TYPES || {})[t] || '通用项目'; }
  function pmProjName(id) { return ((ledger.projects || []).find(p => p.id === id && !p.deleted) || {}).name || ''; }
  function pmRate() { // 当前项目手续费率(%)，优先项目级，其次配置闲鱼费率，默认1.6
    const p = pmCurProject();
    if (p && typeof p.feeRate === 'number') return p.feeRate;
    const r = pmCfg().xianyuRate;
    return typeof r === 'number' ? r : 1.6;
  }
  function fLabel(k) { return (pmCfg().fieldAliases || {})[k] || PM_FIELD_LABELS[k] || k; }
  function fieldOn(coll, key) {
    const vis = (pmCfg().fieldVisibility || {})[coll];
    return !vis || vis[key] !== false;
  }
  async function pmReload() { ledger = await Store.getLedger(); }

  // v12.0 两级视图：pmLanding（项目列表/平台/消耗产品/产品库）→ pmDetail（项目专属页面）
  let pmView = 'list'; // list | platforms | items | products | detail
  const PM_FEATURE_LABELS = { flow: '收支流水（充值/收益）', purchase: '采购入库', inventory: '库存与出库（自用/损耗）', sale: '销售记账', search: '多维检索' };

  function pmFeatures(p) {
    return (Array.isArray(p?.features) && p.features.length) ? p.features : (Store.ALL_PM_FEATURES || ['flow', 'purchase', 'inventory', 'sale', 'search']).slice();
  }

  async function renderProject() {
    return (async () => {
      await pmReload();
      // 防御：详情目标已被删除则回到列表
      if (pmView === 'detail' && !pmCurProject()) { pmView = 'list'; pmActiveProjectId = ''; }
      $('pmLanding').classList.toggle('hidden', pmView === 'detail');
      $('pmDetail').classList.toggle('hidden', pmView !== 'detail');
      $('pmLandingList').classList.toggle('hidden', pmView !== 'list');
      $('pmLandingPlatforms').classList.toggle('hidden', pmView !== 'platforms');
      $('pmLandingItems').classList.toggle('hidden', pmView !== 'items');
      $('pmLandingProducts').classList.toggle('hidden', pmView !== 'products');
      document.querySelectorAll('[data-pmview]').forEach(b => b.classList.toggle('active', b.dataset.pmview === (pmView === 'detail' ? 'list' : pmView)));
      renderPmProjectCards();
      renderPmProducts();
      if (pmView === 'platforms') renderPmPlatforms();
      if (pmView === 'items') renderPmConsumeItems();
      if (pmView === 'detail') renderPmDetail();
    })();
  }

  // 列表视图 landing tabs
  document.querySelectorAll('[data-pmview]').forEach(b => b.onclick = () => {
    pmView = b.dataset.pmview;
    renderProject();
  });

  // ================= v17.6 预充值平台（独立模块） =================
  // 平台 = prepaid 里 kind=account 的账户，独立于任何项目
  function renderPmPlatforms() {
    const accts = rpAccounts();
    const box = $('pmPlatformList');
    if (!box) return;
    box.innerHTML = accts.length ? accts.map(a => {
      const consumes = (ledger.appConsumes || []).filter(x => !x.deleted && x.accountId === a.id);
      const sales = (ledger.appSales || []).filter(x => !x.deleted && x.accountId === a.id);
      const txns = (ledger.prepaid || []).filter(t => !t.deleted && t.kind === 'txn' && t.accountId === a.id);
      return `<div class="pm-item pm-entry" data-platform="${a.id}">
        <div class="t"><span class="pm-entry-icon">💳</span>${esc(a.platform)} ${a.ident ? '· ' + esc(a.ident) : ''}<span class="pm-inv-arrow">›</span></div>
        <div class="s">余额 <b>${yuan2(pmBal(a))}</b> · 消耗 ${consumes.length} 笔 / ${yuan2(consumes.reduce((s, x) => s + (x.amount || 0), 0))} · 销售 ${sales.length} 笔 / ${yuan2(sales.reduce((s, x) => s + (x.amount || 0), 0))}</div>
        <div class="s">充值/流水 ${txns.length} 笔 · 点进入记充值 / 录入消耗 / 录入销售额</div>
      </div>`;
    }).join('') : '<div class="empty">还没有预充值平台，点右上「＋ 新建平台」创建。创建后可先给它充值。</div>';
    box.querySelectorAll('[data-platform]').forEach(el => el.onclick = () => pmPlatformDetail(el.dataset.platform));
  }

  // v17.8 平台详情内的所有子表单：取消/保存后都回到「当前所选平台」，不再跳回列表
  let pmReturnPlatform = '';
  async function pmFormDone(msg) {
    closeModal();
    await renderProject();
    if (msg) toast(msg);
    if (pmReturnPlatform && pmView === 'platforms') pmPlatformDetail(pmReturnPlatform);
    else pmReturnPlatform = '';
    if (Sync.configured(cfg)) triggerSync();
  }

  // 平台详情（弹窗）：记充值 / 录入消耗 / 录入销售额 + 充值/消耗/销售流水
  // v17.9 平台详情：固定底栏（编辑平台/关闭不随几百条流水滚动）+ 四类流水分区折叠
  // 充值/消耗/销售额/收益 都是「仅归属平台」的单据；与项目通过关联绑定共享同一实体，双向联动
  function pmPlatformDetail(accountId) {
    const a = rpAccounts().find(x => x.id === accountId);
    if (!a) return;
    pmReturnPlatform = accountId;
    const sorted = arr => (arr || []).slice().sort((x, y) => String(y.date).localeCompare(String(x.date)));
    const consumes = sorted((ledger.appConsumes || []).filter(x => !x.deleted && x.accountId === a.id));
    const sales = sorted((ledger.appSales || []).filter(x => !x.deleted && x.accountId === a.id));
    const recharges = sorted((ledger.recharges || []).filter(x => !x.deleted && x.accountId === a.id));
    const incomes = sorted((ledger.platformIncomes || []).filter(x => !x.deleted && x.accountId === a.id));
    const itemName = id => ((ledger.projectItems || []).find(it => it.id === id && !it.deleted) || {}).name || '';
    const sTotal = sales.reduce((s, x) => s + (x.amount || 0), 0);
    const rTotal = recharges.reduce((s, x) => s + (x.amount || 0) + (x.fee || 0), 0);
    const iTotal = incomes.reduce((s, x) => s + (x.amount || 0), 0);
    // v18.0 平台收益合计 = 销售额 − 累计充值（自动随充值/销售额录入、编辑、作废更新）
    const pm = Store.pmPlatformMetrics(ledger, a.id);
    const platIncome = pm.income;
    const cTotal = pm.consume; // v20.3 与余额公式同源：录入消耗 + 余额支付采购
    const projTag = pid => pid ? ' · 项目 ' + esc(pmProjName(pid) || '—') : '';
    const rHtml = recharges.length ? recharges.map(x =>
      `<div class="pm-item"><div class="t">💳 充值 ${yuan2(x.amount)}${x.fee ? ' + 手续费 ' + yuan2(x.fee) : ''}</div>
        <div class="s">${esc(x.date)}${projTag(x.projectId)}${x.note ? ' · ' + esc(x.note) : ''}
          <span class="pm-row-actions"><button data-prd-edit="${x.id}">改</button><button data-prd-del="${x.id}">作废</button></span></div></div>`
    ).join('') : '<div class="empty">暂无充值记录，点上方「记充值」录入</div>';
    const cHtml = consumes.length ? consumes.map(x =>
      `<div class="pm-item"><div class="t">🔥 ${esc(itemName(x.itemId) || x.productName || '')} ×${x.qty} · ${yuan2(x.amount)}${x.saleId ? ' <span class="tag tag-current">已配销售额</span>' : ''}</div>
        <div class="s">${esc(x.date)} · 消耗单价 ${yuan2(x.unitPrice)}${x.salePrice ? ' · 销售单价 ' + yuan2(x.salePrice) : ''}${projTag(x.projectId)}${x.note ? ' · ' + esc(x.note) : ''} <span class="pm-row-actions"><button data-pcd-edit="${x.id}">改</button><button data-pcd-del="${x.id}">作废</button></span></div></div>`
    ).join('') : '<div class="empty">暂无消耗记录</div>';
    const sHtml = sales.length ? sales.map(x =>
      `<div class="pm-item"><div class="t">💵 ${esc(itemName(x.itemId) || x.productName || '')} · ${yuan2(x.amount)}${x.consumeId ? ' <span class="tag tag-current">对应消耗</span>' : ''}</div>
        <div class="s">${esc(x.date)} · 数量 ${x.qty} · 销售单价 ${yuan2(x.unitPrice)}${projTag(x.projectId)}${x.note ? ' · ' + esc(x.note) : ''} <span class="pm-row-actions"><button data-psd-edit="${x.id}">改</button><button data-psd-del="${x.id}">作废</button></span></div></div>`
    ).join('') : '<div class="empty">暂无销售额记录</div>';
    const iHtml = incomes.length ? incomes.map(x =>
      `<div class="pm-item"><div class="t">💰 收益 ${yuan2(x.amount)}</div>
        <div class="s">${esc(x.date)}${projTag(x.projectId)}${x.note ? ' · ' + esc(x.note) : ''}
          <span class="pm-row-actions"><button data-pi-edit="${x.id}">改</button><button data-pi-del="${x.id}">作废</button></span></div></div>`
    ).join('') : '<div class="empty">暂无手工收益记录（收益已改为按公式自动计算，见上方「收益合计」）</div>';
    const sec = (id, title, cnt, total, body) => `<details class="pmplat-sec" id="${id}">
      <summary>${title} <span class="pmplat-cnt">${cnt} 笔 · ${yuan2(total)}</span></summary><div class="pmplat-sec-body">${body}</div></details>`;
    openModal(`<div class="pmf-wrap pmplat-wrap">
      <div class="pmf-head">
        <div class="pmf-head-ic">💳</div>
        <div class="pmf-head-txt"><h3>${esc(a.platform)}</h3><p>预充值平台 · 记充值 / 消耗 / 销售额 / 收益 均归属本平台</p></div>
        <button type="button" class="pmf-close" id="btnPlatCloseX" aria-label="关闭">×</button>
      </div>
      <div class="pmf-body">
        <div class="pm-stats" style="grid-template-columns:repeat(2,1fr)">
          <div><div class="k">当前余额</div><div class="v">${yuan2(pmBal(a))}</div></div>
          <div><div class="k">累计充值</div><div class="v">${yuan2(rTotal)}</div></div>
          <div><div class="k">消耗合计</div><div class="v down">${yuan2(cTotal)}</div></div>
          <div><div class="k">销售合计</div><div class="v up">${yuan2(sTotal)}</div></div>
          <div><div class="k">收益合计（销售额−充值）</div><div class="v ${platIncome >= 0 ? 'up' : 'down'}">${yuan2(platIncome)}</div></div>
          <div><div class="k">项目口径收益（销售额−消耗）</div><div class="v ${pm.projectIncome >= 0 ? 'up' : 'down'}">${yuan2(pm.projectIncome)}</div></div>
          <div><div class="k">关联项目</div><div class="v" style="font-size:12px">${esc(pmProjName(a.projectId) || '未关联')}</div></div>
          <div><div class="k">手工收益记录（历史）</div><div class="v">${yuan2(iTotal)}</div></div>
        </div>
        <div class="pm-formula">📐 余额公式：<b>当前余额 = 记充值金额总额 − 消耗金额</b>（记充值含手续费，即 <b>${yuan2(rTotal)} − ${yuan2(cTotal)} = ${yuan2(rTotal - cTotal)}</b>），随充值 / 消耗实时自动计算；点下方「⟳ 重算余额」或平台列表「⟳ 自动刷新余额」可一键校准全部平台。另有：收益合计 = 销售额 − 累计充值；消耗只扣平台余额、不二次计费。历史手工收益单独列在下方，不参与公式。</div>
        <div class="pm-quick-grid" style="margin:10px 0">
          <button class="pm-quick-btn q-recharge" id="btnPlatRecharge"><span class="qi">💳</span><span>记充值</span></button>
          <button class="pm-quick-btn q-appconsume" id="btnPlatConsume"><span class="qi">🔥</span><span>录入消耗</span></button>
          <button class="pm-quick-btn q-appsale" id="btnPlatSale"><span class="qi">💵</span><span>录入销售额</span></button>
        </div>
        <div class="hint" style="margin:0 0 8px">下方流水点开查看，每条可改/作废；与项目关联绑定后，同一笔在项目「操作流水」里也能看到并编辑，两侧数据自动对得上。消耗与销售额配对联动；关联项目后，项目里的「录入收益」会换成「录入消耗 / 录入销售额」，项目收益合计 = 销售额 − 消耗额。</div>
        ${sec('pmplatR', '💳 充值记录', recharges.length, rTotal, rHtml)}
        ${sec('pmplatC', '🔥 消耗记录', consumes.length, consumes.reduce((s, x) => s + (x.amount || 0), 0), cHtml)}
        ${sec('pmplatS', '💵 销售额记录', sales.length, sTotal, sHtml)}
        ${sec('pmplatI', '💰 手工收益记录（历史，不计入收益合计）', incomes.length, iTotal, iHtml)}
      </div>
      <div class="pmf-foot">
        <button class="btn ghost" id="btnPlatRecalcBal">⟳ 重算余额</button>
        <button class="btn ghost" id="btnPlatEdit">编辑平台</button>
        <button class="btn pmf-submit" id="btnPlatClose">关闭</button>
      </div>
    </div>`);
    const shut = () => { pmReturnPlatform = ''; closeModal(); };
    $('btnPlatClose').onclick = shut;
    $('btnPlatCloseX').onclick = shut;
    $('btnPlatEdit').onclick = () => pmAccountForm(a.id);
    $('btnPlatRecalcBal').onclick = async () => {
      const r = await Store.pmRecalcPlatformBalances(cfg);
      ledger = await Store.getLedger();
      await pmFormDone('已按「记充值总额 − 消耗金额」重算 ' + r.total + ' 个平台余额（校准 ' + r.changes.length + ' 处）');
    };
    $('btnPlatRecharge').onclick = () => pmRechargeForm(a.id, {});
    $('btnPlatConsume').onclick = () => pmAppConsumeForm(null, a.id);
    $('btnPlatSale').onclick = () => pmAppSaleForm(null, a.id);
    document.querySelectorAll('[data-prd-edit]').forEach(b => b.onclick = () => pmRechargeForm(a.id, { rechargeId: b.dataset.prdEdit }));
    document.querySelectorAll('[data-prd-del]').forEach(b => b.onclick = async () => {
      if (!confirm('作废这条充值？平台余额将回退，账本明细对应支出流水一并删除。')) return;
      try {
        await Store.pmVoidRecharge(b.dataset.prdDel, cfg);
        await pmFormDone('充值记录已作废，余额与明细已回退');
      } catch (e) { toast(e.message || '作废失败'); }
    });
    document.querySelectorAll('[data-pcd-edit]').forEach(b => b.onclick = () => pmAppConsumeForm(b.dataset.pcdEdit, a.id));
    document.querySelectorAll('[data-pcd-del]').forEach(b => b.onclick = async () => {
      if (!confirm('作废这条消耗？平台余额按金额退回，配对销售额与其账本收入流水一并作废。')) return;
      await Store.pmVoidAppConsume(b.dataset.pcdDel, cfg); await pmFormDone('消耗与配对销售额已作废');
    });
    document.querySelectorAll('[data-psd-edit]').forEach(b => b.onclick = () => pmAppSaleForm(b.dataset.psdEdit, a.id));
    document.querySelectorAll('[data-psd-del]').forEach(b => b.onclick = async () => {
      if (!confirm('作废这条销售额？对应账本收入流水与配对消耗一并作废回退。')) return;
      await Store.pmVoidAppSale(b.dataset.psdDel, cfg); await pmFormDone('销售额与配对消耗已作废');
    });
    document.querySelectorAll('[data-pi-edit]').forEach(b => b.onclick = () => pmIncomeEditForm(b.dataset.piEdit));
    document.querySelectorAll('[data-pi-del]').forEach(b => b.onclick = async () => {
      if (!confirm('作废这条收益？平台余额与账本收入流水将自动回退。')) return;
      await Store.pmVoidPlatformIncome(b.dataset.piDel, cfg); await pmFormDone('收益已作废，余额与明细已回退');
    });
  }
  function pmCardStats(p) {
    const f = pmFeatures(p);
    // v18.0 统一口径：与看板、操作流水共用一套公式，数据一变自动更新
    const m = Store.pmProjectMetrics(ledger, p.id);
    return {
      f, m, linked: m.linked,
      cost: m.purchaseCost, income: m.saleIncome, profit: m.saleProfit,
      recharge: m.recharge, incomeF: m.income, net: m.net,
      consume: m.consume, appSale: m.appSale
    };
  }
  function renderPmProjectCards() {
    const list = (ledger.projects || []).filter(p => !p.deleted);
    $('pmLandingList').innerHTML = list.length ? list.map(p => {
      const st = pmCardStats(p);
      const f = st.f;
      const lines = [];
      if (st.linked) {
        lines.push(`充值 ${yuan(st.recharge)} · 销售额 ${yuan(st.appSale)} · 消耗额 ${yuan(st.consume)} · <b class="${st.incomeF >= 0 ? 'up' : 'down'}">收益合计 ${yuan(st.incomeF)}</b>`);
        lines.push(`平台余额 ${yuan(st.m.balance)} · <b class="${st.net >= 0 ? 'up' : 'down'}">净收益（销售额−充值）${yuan(st.net)}</b>`);
      } else {
        if (f.includes('flow')) lines.push(`充值 ${yuan(st.recharge)} · 收益 ${yuan(st.incomeF)} · <b class="${st.net >= 0 ? 'up' : 'down'}">净收益 ${yuan(st.net)}</b>`);
        if (f.includes('purchase') || f.includes('sale')) lines.push(`投入 ${yuan(st.cost)} · 收入 ${yuan(st.income)} · <b class="${st.profit >= 0 ? 'up' : 'down'}">毛利 ${yuan(st.profit)}</b>`);
      }
      const typeIcon = { recharge: '💳', trade: '📈', batch: '📦', custom: '⭐', general: '📁' }[p.ptype] || '📁';
      const statusDot = { active: '🟢', done: '✅', paused: '⏸️', archived: '📥' }[p.status || 'active'] || '🟢';
      return `<div class="pm-item pm-entry" data-pmopen="${p.id}">
        <div class="t"><span class="pm-entry-icon">${typeIcon}</span>${esc(p.name)} <span class="tag tag-ptype">${esc(pmTypeName(p.ptype))}</span> <span class="tag tag-${p.status || 'active'}">${statusDot} ${{ active: '进行中', done: '完成', paused: '暂停', archived: '归档' }[p.status || 'active']}</span> <span class="pm-inv-arrow">›</span></div>
        <div class="s">${lines.length ? lines.join('<br>') : '点进入配置功能'}</div>
        <div class="s">⚙ ${(f || []).map(x => esc((PM_FEATURE_LABELS[x] || x).split('（')[0])).join(' · ')}</div>
      </div>`;
    }).join('') : '<div class="empty">还没有项目，点右上「新建项目」创建（可从模板一键生成）</div>';
    $('pmLandingList').querySelectorAll('[data-pmopen]').forEach(el => el.onclick = () => {
      pmActiveProjectId = el.dataset.pmopen;
      pmView = 'detail';
      pmtab = 'board';
      renderProject();
    });
  }

  // ---- 项目专属页面 ----
  function renderPmDetail() {
    const proj = pmCurProject();
    if (!proj) return;
    $('pmDetailTitle').textContent = proj.name;
    const f = pmFeatures(proj);
    const srcName = proj.invSource ? ((ledger.projects || []).find(p => p.id === proj.invSource && !p.deleted)?.name || '') : '';
    $('pmDetailHint').textContent = srcName
      ? ('库存共用「' + srcName + '」：销售/出库时自动优先用它的货，成本划归本项目，对方自动生成调拨出库留痕（设置随项目同步到所有设备）。')
      : (proj.note || '功能：' + f.map(x => (PM_FEATURE_LABELS[x] || x).split('（')[0]).join('、'));
    // 子 tabs 按功能生成
    const tabs = [['board', '看板'], ['ops', '操作流水']];
    if (f.includes('flow')) tabs.push(['flow', '流水']);
    tabs.push(['apprecharge', '引用产品']); // v17.8 项目引用的消耗产品
    if (f.includes('purchase')) tabs.push(['purchase', '采购']);
    if (f.includes('inventory')) tabs.push(['inventory', '库存']);
    if (f.includes('sale')) tabs.push(['sale', '销售']);
    if (f.includes('search')) tabs.push(['search', '检索']);
    tabs.push(['config', '设置']);
    if (!tabs.some(t => t[0] === pmtab)) pmtab = 'board';
    $('pmDetailTabs').innerHTML = tabs.map(([k, label]) => `<button data-pmtab="${k}" class="${k === pmtab ? 'active' : ''}">${label}</button>`).join('');
    $('pmDetailTabs').querySelectorAll('[data-pmtab]').forEach(b => b.onclick = () => {
      // v21.4：检索统一在分析中心，项目内「检索」入口自动带入当前项目跳转过去
      if (b.dataset.pmtab === 'search') { openStatsSearch(pmActiveProjectId); return; }
      pmtab = b.dataset.pmtab; renderPmDetail();
    });
    ['board', 'ops', 'flow', 'apprecharge', 'purchase', 'inventory', 'sale', 'search', 'config'].forEach(t => {
      const el = $('pmtab-' + t); if (el) el.classList.toggle('hidden', t !== pmtab);
    });
    // v18.0 快捷操作：关联平台后把「录入收益」替换为「录入消耗 / 录入销售额」
    const pmLinkedIds = Store.pmLinkedPlatformIds(ledger, pmActiveProjectId);
    const pmBoundPlatform = pmLinkedIds[0] || '';
    $('btnPmRecharge').style.display = f.includes('flow') ? '' : 'none';
    $('btnPmAddIncome').style.display = (f.includes('flow') && !pmLinkedIds.length) ? '' : 'none';
    if ($('btnPmAddConsume')) {
      $('btnPmAddConsume').style.display = pmLinkedIds.length ? '' : 'none';
      $('btnPmAddConsume').onclick = () => { pmReturnPlatform = ''; pmAppConsumeForm(null, pmBoundPlatform); };
    }
    if ($('btnPmAddAppSale')) {
      $('btnPmAddAppSale').style.display = pmLinkedIds.length ? '' : 'none';
      $('btnPmAddAppSale').onclick = () => { pmReturnPlatform = ''; pmAppSaleForm(null, pmBoundPlatform); };
    }
    $('btnPmAddPurchase').style.display = f.includes('purchase') ? '' : 'none';
    $('btnPmAddSale').style.display = f.includes('sale') ? '' : 'none';
    $('btnPmAddSelfUse').style.display = f.includes('inventory') ? '' : 'none';
    $('pmQuickHint').textContent = pmLinkedIds.length
      ? '已关联预充值平台：原「录入收益」替换为「录入消耗 / 录入销售额」，仅归属当前项目并与平台详情共用同一份单据。只有充值计为消费，消耗扣的是平台余额、不二次计费；收益合计 = 销售额 − 消耗额，看板与操作流水按公式自动更新。'
      : '记充值 / 录入收益 / 记销售都仅归属当前项目；在「操作流水」里可查看、修改、作废。项目在编辑页关联预充值平台后，录入收益会换成录入消耗 / 录入销售额，看板口径随之切换。';
    // 渲染各区块
    renderPmBoard();
    renderPmOps();
    if (f.includes('flow')) renderPmFlows();
    renderProjectItems();
    renderPmPurchases();
    renderPmAccounts();
    renderPmInventory();
    renderPmSales();
    renderPmConfig();
    fillPmSelects();
  }
  if ($('btnPmGotoSearch')) $('btnPmGotoSearch').onclick = () => openStatsSearch(pmActiveProjectId);

  // 收集当前项目相关流水（新数据带 flowKind/projectId，兼容旧 sourceType）
  function pmProjectFlows(kind) {
    const pid = pmActiveProjectId;
    return (ledger.records || []).filter(r => {
      if (r.deleted) return false;
      const fk = r.flowKind || r.sourceType || '';
      if (kind === 'recharge' && !(fk === 'recharge' || r.sourceType === 'recharge')) return false;
      if (kind === 'income' && !(fk === 'platform_income' || r.sourceType === 'platform_income')) return false;
      // v17.8 严格只基于当前项目；无项目归属的历史流水不再算入任何项目
      if (r.projectId !== pid) return false;
      return true;
    });
  }

  // ============ v18.0 看板：各板块统一由公式实时计算，关联平台自动切换口径 ============
  function renderPmBoard() {
    if (pmView !== 'detail' || !pmCurProject()) return;
    const proj = pmCurProject();
    const f = pmFeatures(proj);
    const m = Store.pmProjectMetrics(ledger, pmActiveProjectId);
    const purchases = (ledger.purchases || []).filter(x => !x.deleted && x.projectId === pmActiveProjectId);
    const sales = (ledger.sales || []).filter(x => !x.deleted && x.projectId === pmActiveProjectId);
    const usages = (ledger.usage || []).filter(x => !x.deleted && (!x.projectId || x.projectId === pmActiveProjectId));
    const recharges = pmProjectFlows('recharge');
    const incomes = pmProjectFlows('income');
    const cells = [];
    const push = (k, v, cls, tip) => cells.push({ k, v, cls: cls || '', tip: tip || '' });
    const hasTrade = f.includes('purchase') || f.includes('sale');
    const hasFlow = f.includes('flow');
    if (m.linked) {
      // v18.1 口径：总投入=所有计费项(充值含手续费+采购含运费+采购自用)；毛利率=收益合计÷总投入；手续费单列
      // 排版：行1 总投入/总收入/累计收益；行4 消耗笔数/消耗额合计/平台余额合计（每组各占满一行）
      push('总投入（所有计费项）', yuan(m.totalCost), 'down', '充值+净采购(含手续费/运费，跨项目挪用按实际消耗方归属，自用不重复计费)');
      push('总收入（销售额）', yuan(m.totalIncome), '', '销售额之和');
      push('累计收益（收益合计）', yuan(m.income), m.income >= 0 ? 'up' : 'down', '销售额 − 消耗额');
      push('毛利率', Math.round(m.margin * 100) + '%', '', '收益合计 ÷ 总投入');
      push('净收益（销售额−充值）', yuan(m.net), m.net >= 0 ? 'up' : 'down', '与平台收益合计一致');
      push('累计充值', yuan(m.recharge), 'down', '充值本金＋手续费');
      push('手续费（充值）', yuan(m.rechargeFee), 'down', '已含在总投入内');
      push('自用成本（已含采购）', yuan(m.selfUseCost), '', '仅留痕参考，不重复计费');
      push('手工收益记录（历史）', yuan(m.manualIncome), '', '不计入公式');
      push('消耗/销售额笔数', m.counts.consume + ' / ' + m.counts.appSale, '', '当前项目单据数');
      push('消耗额合计（不计费）', yuan(m.consume), 'down', '只扣平台余额');
      push('平台余额合计', yuan(m.balance), '', '');
      const allXfers = (ledger.usage || []).filter(u => !u.deleted && u.usageType === 'transfer_out');
      const transfersOut = allXfers.filter(u => u.projectId === pmActiveProjectId);
      if (transfersOut.length) push('采购成本转出（已划归其他项目）', yuan(m.transferOutCost), 'down', '已从本项目总投入扣减，转给 ' + [...new Set(transfersOut.map(u => u.toProjectId).filter(Boolean))].map(pmProjName).join('、'));
      const transferredIn = allXfers.filter(u => u.toProjectId === pmActiveProjectId);
      if (transferredIn.length) push('跨项目转入成本（已计入总投入）', yuan(m.transferInCost), 'down', '来自 ' + [...new Set(transferredIn.map(u => u.projectId).filter(Boolean))].map(pmProjName).join('、'));
    } else {
      if (hasTrade) {
        push('总投入', yuan(m.purchaseCost), '', '净采购：采购金额＋运费−转出＋转入');
        push('总收入', yuan(m.saleIncome), '', '销售单收入');
        push('毛利', yuan(m.saleProfit), m.saleProfit >= 0 ? 'up' : 'down', '销售单利润');
        push('毛利率', (m.purchaseCost > 0 ? Math.round(m.saleProfit / m.purchaseCost * 100) : 0) + '%', '', '毛利 ÷ 总投入');
        push('采购/销售笔数', purchases.length + ' / ' + sales.length, '', '');
        if (f.includes('inventory')) push('自用成本（已含采购）', yuan(m.selfUseCost), '', '仅留痕参考，不重复计费');
        const allXfers = (ledger.usage || []).filter(u => !u.deleted && u.usageType === 'transfer_out');
        const transfersOut = allXfers.filter(u => u.projectId === pmActiveProjectId);
        if (transfersOut.length) push('采购成本转出（已划归其他项目）', yuan(m.transferOutCost), 'down', '已从本项目总投入扣减，转给 ' + [...new Set(transfersOut.map(u => u.toProjectId).filter(Boolean))].map(pmProjName).join('、'));
        const transferredIn = allXfers.filter(u => u.toProjectId === pmActiveProjectId);
        if (transferredIn.length) push('跨项目转入成本（已计入总投入）', yuan(m.transferInCost), 'down', '来自 ' + [...new Set(transferredIn.map(u => u.projectId).filter(Boolean))].map(pmProjName).join('、'));
      }
      if (hasFlow) {
        push('累计充值', yuan(m.recharge), 'down', '充值金额＋手续费');
        push('累计收益', yuan(m.income), 'up', '手工录入收益之和');
        push('净收益（收益−充值）', yuan(m.net), m.net >= 0 ? 'up' : 'down', '累计收益 − 累计充值');
      }
    }
    if (!cells.length) push('提示', '去「编辑」勾选功能模块');
    $('pmStatsBox').innerHTML = `<div class="pm-stats">${cells.map(c => `<div><div class="k">${c.k}</div><div class="v ${c.cls}">${c.v}</div>${c.tip ? `<div class="pm-cell-tip">${c.tip}</div>` : ''}</div>`).join('')}</div>`;
    if ($('pmBoardFormula')) $('pmBoardFormula').innerHTML = m.linked
      ? '📐 <b>已关联预充值平台</b>：<b>总投入＝所有计费项</b>（充值含手续费＋净采购含运费；<b>跨项目挪用按批次实际成本转嫁</b>：A 项目转出即从 A 总投入扣减、计入实际消耗的 B 项目，总账仍只记一笔采购支出；自用成本已含在采购里、仅留痕不重复计费，消耗扣平台余额不二次计费）；总收入＝销售额；<b>收益合计＝销售额 − 消耗额</b>；<b>毛利率＝收益合计 ÷ 总投入</b>；净收益＝销售额 − 累计充值（与平台收益合计一致）。充值手续费已计入总投入、另单列一格供核对。所有板块由单据实时算出，录入 / 改 / 作废后自动更新。'
      : '📐 <b>未关联平台</b>：总投入＝净采购金额＋运费（采购−转出＋转入，<b>跨项目挪用成本转嫁给实际消耗的项目</b>，总账不重复计费；自用成本已含在采购里、仅留痕不重复计费）；总收入＝销售单收入；毛利＝销售单利润；毛利率＝毛利 ÷ 总投入；净收益＝累计收益 − 累计充值。各板块同样由单据实时计算、自动更新。';
    // 明细区：关联平台显示消耗产品维度的消耗额/销售额/差额；其余沿用原口径
    const prodCard = $('pmBoardProductsCard');
    if (m.linked) {
      prodCard.classList.remove('hidden');
      if ($('pmBoardProductsTitle')) $('pmBoardProductsTitle').textContent = '📋 消耗产品明细（消耗额 / 销售额 / 差额）';
      const itemName = x => x.productName || rpItemName(x.itemId) || '自定义消耗';
      const byItem = {};
      m.consumes.forEach(c => { const k = itemName(c); (byItem[k] = byItem[k] || { consume: 0, sale: 0 }).consume += c.amount || 0; });
      m.appSales.forEach(s => { const k = itemName(s); (byItem[k] = byItem[k] || { consume: 0, sale: 0 }).sale += s.amount || 0; });
      const groups = Object.entries(byItem).map(([name, v]) =>
        `<div class="pm-row"><span>${esc(name)}</span><span>消耗 ${yuan(v.consume)} · 销售额 ${yuan(v.sale)} · <b class="${v.sale - v.consume >= 0 ? 'up' : 'down'}">差额 ${yuan(v.sale - v.consume)}</b></span></div>`
      ).join('');
      const recent = [
        ...m.consumes.map(c => ({ date: c.date, kind: '🔥 录入消耗', name: itemName(c), amount: c.amount, sign: '−', cls: 'down' })),
        ...m.appSales.map(s => ({ date: s.date, kind: '💵 录入销售额', name: itemName(s), amount: s.amount, sign: '+', cls: 'up' }))
      ].sort((a, b) => String(b.date).localeCompare(String(a.date))).slice(0, 10);
      const recentHtml = recent.map(r =>
        `<div class="pm-row"><span>${esc(r.date)} · ${r.kind} · ${esc(r.name)}</span><span class="${r.cls}">${r.sign}${yuan(r.amount)}</span></div>`
      ).join('');
      $('pmBoardProducts').innerHTML = (groups || recentHtml)
        ? groups + (recentHtml ? '<div style="margin-top:8px">' + recentHtml + '</div>' : '')
        : '<div class="empty">还没有消耗 / 销售额记录，用上方快捷操作录第一笔</div>';
    } else if (hasTrade) {
      prodCard.classList.remove('hidden');
      if ($('pmBoardProductsTitle')) $('pmBoardProductsTitle').textContent = '📋 产品明细';
      const byProduct = {};
      purchases.forEach(p => { const k = p.productId || '未指定'; byProduct[k] = byProduct[k] || { cost: 0, income: 0, profit: 0 }; byProduct[k].cost += (p.total || 0) + (p.freight || 0); });
      sales.forEach(s => { const k = s.productId || '未指定'; byProduct[k] = byProduct[k] || { cost: 0, income: 0, profit: 0 }; byProduct[k].income += (s.income || 0); byProduct[k].profit += (s.profit || 0); });
      const prodName = id => (ledger.products || []).find(p => p.id === id && !p.deleted)?.name || (id === '未指定' ? id : '已删除产品');
      $('pmBoardProducts').innerHTML = Object.keys(byProduct).length ? Object.entries(byProduct).map(([id, v]) =>
        `<div class="pm-row"><span>${esc(prodName(id))}</span><span>投入 ${yuan(v.cost)} · 收入 ${yuan(v.income)} · <b class="${v.profit >= 0 ? 'up' : 'down'}">${yuan(v.profit)}</b></span></div>`
      ).join('') : '<div class="empty">暂无产品明细</div>';
    } else if (hasFlow) {
      prodCard.classList.remove('hidden');
      if ($('pmBoardProductsTitle')) $('pmBoardProductsTitle').textContent = '📋 收支明细';
      const rows = recharges.concat(incomes).sort((a, b) => String(b.date).localeCompare(String(a.date)));
      // 按账户名分组小计，充值/收益流水清晰列出
      const byAcc = {};
      rows.forEach(r => { const k = r.accountName || '未指定账户'; (byAcc[k] = byAcc[k] || []).push(r); });
      const accSummary = Object.entries(byAcc).map(([name, list]) =>
        `<div class="pm-prod-acc"><b>💳 ${esc(name)}</b><span>充值 ${yuan(list.filter(x => x.type !== 'income').reduce((s, x) => s + x.amount, 0))} · 收益 ${yuan(list.filter(x => x.type === 'income').reduce((s, x) => s + x.amount, 0))}</span></div>`
      ).join('');
      const flowRows = rows.slice(0, 10).map(r =>
        `<div class="pm-row"><span>${esc(r.date)} · ${r.type === 'income' ? '💰收益' : '💳充值'}${r.accountName ? ' · ' + esc(r.accountName) : ''}${r.note ? '<br><span class="muted" style="font-size:11px">' + esc(r.note) + '</span>' : ''}</span><span class="${r.type === 'income' ? 'up' : 'down'}">${r.type === 'income' ? '+' : '−'}${yuan(r.amount)}</span></div>`
      ).join('');
      $('pmBoardProducts').innerHTML = rows.length
        ? accSummary + '<div style="margin-top:8px">' + flowRows + '</div>' + (rows.length > 10 ? '<div class="hint" style="margin-top:6px">仅显示最近 10 笔，完整流水见「流水」标签</div>' : '')
        : '<div class="empty">暂无收支记录，用上方快捷按钮记第一笔</div>';
    } else {
      prodCard.classList.add('hidden');
    }
  }

  // ============ v12.0 流水页：本项目每一笔资金事件 ============
  let pmFlowLimit = 20, pmOpsLimit = 20; // v23.1 长流水默认先看最近 20 条，避免一直滑
  function renderPmFlows() {
    const box = $('pmFlowList'); if (!box) return;
    const fs = pmFlowTypes.set;
    const from = $('pmFlowFrom')?.value || '', to = $('pmFlowTo')?.value || '';
    // v17.8 项目流水严格只基于当前项目；跨项目请到「检索」选「全部项目」
    const recs = (ledger.records || []).filter(r => !r.deleted && r.projectId === pmActiveProjectId);
    const kindName = { recharge: '充值', platform_income: '收益', app_sale: '销售额', purchase: '采购', sale: '销售', self_use: '自用', smart: '智能录入' };
    let rows = recs.map(r => ({
      date: r.date, kind: r.flowKind || r.sourceType || '', type: r.type, amount: r.amount, noCharge: r.noCharge, chargeAmount: r.chargeAmount,
      note: r.note || '', category: r.category || '', accountName: r.accountName || ''
    }));
    if (fs.size) rows = rows.filter(r => fs.has(r.kind));
    rows = rows.filter(r => (!from || r.date >= from) && (!to || r.date <= to))
      .sort((a, b) => String(b.date).localeCompare(String(a.date)));
    const inc = rows.filter(r => r.type === 'income').reduce((s, r) => s + (r.noCharge ? 0 : r.amount), 0);
    const exp = rows.filter(r => r.type === 'expense').reduce((s, r) => s + (r.noCharge ? 0 : r.amount), 0);
    $('pmFlowSummary').innerHTML = `<div class="pm-stats pm-stats-3">
      <div><div class="k">收入合计</div><div class="v up">${yuan(inc)}</div></div>
      <div><div class="k">支出合计</div><div class="v down">${yuan(exp)}</div></div>
      <div><div class="k">净额</div><div class="v ${inc - exp >= 0 ? 'up' : 'down'}">${yuan(inc - exp)}</div></div>
    </div>`;
    const flowShown = rows.slice(0, pmFlowLimit);
    box.innerHTML = flowShown.length ? flowShown.map(r =>
      `<div class="pm-row"><span>${esc(r.date)} · ${kindName[r.kind] || (r.type === 'income' ? '收入' : '支出')}${r.noCharge ? ' <b style="color:#6f6a99">（留痕·不计费）</b>' : ''}${r.accountName ? ' · <b>' + esc(r.accountName) + '</b>' : ''} · ${esc(r.note || r.category || '—')}</span>
        <span class="${r.type === 'income' ? 'up' : 'down'}">${r.noCharge ? '¥0.00' : (r.type === 'income' ? '+' : '−') + yuan(r.amount)}</span></div>`
    ).join('') + (rows.length > flowShown.length || pmFlowLimit > 20
      ? `<div class="ins-jrn-btns">${rows.length > flowShown.length ? `<button class="mini-btn primary" type="button" data-pmflow-more="1">显示更多（还剩 ${rows.length - flowShown.length} 条）</button>` : ''}${pmFlowLimit > 20 ? '<button class="mini-btn" type="button" data-pmflow-less="1">收起为 20 条</button>' : ''}</div>` : '')
      : '<div class="empty">该筛选下暂无流水</div>';
    const fMore = box.querySelector('[data-pmflow-more]');
    if (fMore) fMore.onclick = () => { pmFlowLimit = Infinity; renderPmFlows(); };
    const fLess = box.querySelector('[data-pmflow-less]');
    if (fLess) fLess.onclick = () => { pmFlowLimit = 20; renderPmFlows(); };
    ['pmFlowFrom', 'pmFlowTo'].forEach(id => {
      const el = $(id); if (el) { el.onchange = renderPmFlows; }
    });
  }

  // ============ v17.8 项目操作流水：只基于当前项目，可查看/编辑/作废并联动回退 ============
  const PM_OPS_NAMES = {
    recharge: '记充值', platform_income: '录入收益', sale: '记销售', purchase: '采购入库',
    self_use: '记自用', app_consume: '录入消耗', app_sale: '录入销售额'
  };
  function pmOpsRows() {
    const pid = pmActiveProjectId;
    const rows = [];
    const push = (kind, id, date, title, amount, note) => rows.push({ kind, id, date, title, amount: amount || 0, note: note || '' });
    (ledger.recharges || []).filter(x => !x.deleted && x.projectId === pid).forEach(x =>
      push('recharge', x.id, x.date, '💳 记充值 · ' + (x.platformName || ''), (x.amount || 0) + (x.fee || 0), x.note || ''));
    // v17.9 收益为权威实体：项目侧与平台详情共用同一份单据（不再从明细反推）
    (ledger.platformIncomes || []).filter(x => !x.deleted && x.projectId === pid).forEach(x =>
      push('platform_income', x.id, x.date, '💰 录入收益 · ' + (x.platformName || '未关联平台'), x.amount, x.note || ''));
    (ledger.sales || []).filter(s => !s.deleted && s.projectId === pid).forEach(s => {
      const pn = (ledger.products || []).find(p => p.id === s.productId && !p.deleted)?.name || '—';
      push('sale', s.id, s.date, '📦 记销售 · ' + pn + ' ×' + s.qty, s.income, '利润 ' + yuan(s.profit || 0));
    });
    (ledger.purchases || []).filter(p => !p.deleted && p.projectId === pid).forEach(p => {
      const pn = (ledger.products || []).find(x => x.id === p.productId && !x.deleted)?.name || '—';
      push('purchase', p.id, p.date, '🛒 采购入库 · ' + pn + ' ×' + p.qty, (p.total || 0) + (p.freight || 0), (Store.pmPurchaseBillNoOf ? Store.pmPurchaseBillNoOf(ledger, p) : '') + (p.supplier ? ' · ' + p.supplier : ''));
    });
    (ledger.usage || []).filter(u => !u.deleted && u.projectId === pid && u.usageType === 'self_use').forEach(u => {
      const pn = (ledger.products || []).find(x => x.id === u.productId && !x.deleted)?.name || '—';
      push('self_use', u.id, u.date, '🏠 记自用 · ' + pn + ' ×' + u.qty, u.cost, (u.expenseCategory || '') + '（成本已含采购，留痕不计费）');
    });
    (ledger.appConsumes || []).filter(x => !x.deleted && x.projectId === pid).forEach(x =>
      push('app_consume', x.id, x.date, '🔥 录入消耗 · ' + (x.productName || rpItemName(x.itemId) || '—') + ' ×' + x.qty, x.amount, x.note || ''));
    (ledger.appSales || []).filter(x => !x.deleted && x.projectId === pid).forEach(x =>
      push('app_sale', x.id, x.date, '💵 录入销售额 · ' + (x.productName || rpItemName(x.itemId) || '—'), x.amount, x.note || ''));
    return rows;
  }
  async function pmOpsEdit(key) {
    const i = key.indexOf(':'); const kind = key.slice(0, i), id = key.slice(i + 1);
    if (kind === 'recharge') return pmRechargeForm('', { rechargeId: id, projectId: pmActiveProjectId });
    if (kind === 'platform_income') return pmIncomeEditForm(id);
    if (kind === 'sale') return pmSaleEditForm(id);
    if (kind === 'purchase') return pmPurchaseEditForm(id);
    if (kind === 'self_use') return pmUsageEditForm(id);
    if (kind === 'app_consume') { const e = (ledger.appConsumes || []).find(x => x.id === id); return pmAppConsumeForm(id, e?.accountId); }
    if (kind === 'app_sale') { const e = (ledger.appSales || []).find(x => x.id === id); return pmAppSaleForm(id, e?.accountId); }
  }
  async function pmOpsVoid(key) {
    const i = key.indexOf(':'); const kind = key.slice(0, i), id = key.slice(i + 1);
    if (kind === 'purchase') { pmPurchaseVoidModal(id); return; }
    if (!confirm('作废这条操作流水？相关平台余额、库存与账本明细会按规则自动回退/删除。')) return;
    try {
      if (kind === 'recharge') await Store.pmVoidRecharge(id, cfg);
      else if (kind === 'platform_income') await Store.pmVoidPlatformIncome(id, cfg);
      else if (kind === 'sale') await Store.pmVoidSale(id, cfg);
      else if (kind === 'purchase') await Store.pmVoidPurchase(id, cfg);
      else if (kind === 'self_use') await Store.pmVoidUsage(id, cfg);
      else if (kind === 'app_consume') await Store.pmVoidAppConsume(id, cfg);
      else if (kind === 'app_sale') await Store.pmVoidAppSale(id, cfg);
      await renderProject(); toast('已作废，关联数据已同步回退');
      if (Sync.configured(cfg)) triggerSync();
    } catch (e) { toast(e.message || '作废失败'); }
  }
  function renderPmOps() {
    const box = $('pmOpsList'); if (!box) return;
    const fs = pmOpsTypes.set;
    const opFrom = $('pmOpsFrom')?.value || '', opTo = $('pmOpsTo')?.value || '';
    const rows = pmOpsRows().filter(r => (!fs.size || fs.has(r.kind))
        && (!opFrom || String(r.date) >= opFrom) && (!opTo || String(r.date) <= opTo))
      .sort((a, b) => String(b.date).localeCompare(String(a.date)));
    const linked = Store.pmLinkedPlatformIds(ledger, pmActiveProjectId).length > 0;
    const incomeKinds = ['platform_income', 'sale', 'app_sale'];
    const inc = rows.filter(r => incomeKinds.includes(r.kind)).reduce((s, r) => s + r.amount, 0);
    // v18.0 只有充值计为消费：消耗扣的是平台余额，不并入支出合计、不二次计费
    // v20.6 自用成本已在采购入库时计过一次，自用作「留痕」不重复计入支出
    const hasConsume = rows.some(r => r.kind === 'app_consume');
    const noDoubleCount = linked || hasConsume;
    const exp = rows.filter(r => !incomeKinds.includes(r.kind) && r.kind !== 'self_use' && !(noDoubleCount && r.kind === 'app_consume')).reduce((s, r) => s + r.amount, 0);
    const consumeOnly = rows.filter(r => r.kind === 'app_consume').reduce((s, r) => s + r.amount, 0);
    const selfUseOnly = rows.filter(r => r.kind === 'self_use').reduce((s, r) => s + r.amount, 0);
    if ($('pmOpsSummary')) $('pmOpsSummary').innerHTML = `<div class="pm-stats pm-stats-3">
      <div><div class="k">收入合计</div><div class="v up">${yuan(inc)}</div></div>
      <div><div class="k">支出合计${linked ? '（仅充值等）' : (hasConsume ? '（不含余额消耗/自用）' : '（不含自用留痕）')}</div><div class="v down">${yuan(exp)}</div></div>
      <div><div class="k">净额</div><div class="v ${inc - exp >= 0 ? 'up' : 'down'}">${yuan(inc - exp)}</div></div>
      <div><div class="k">消耗合计（平台余额，不计费）</div><div class="v down">${yuan(consumeOnly)}</div></div>
      <div><div class="k">自用成本（已含采购，仅留痕）</div><div class="v down">${yuan(selfUseOnly)}</div></div>
    </div>`;
    if ($('pmOpsFormula')) $('pmOpsFormula').innerHTML = noDoubleCount
      ? '📐 ' + (linked ? '已关联平台：' : '') + '<b>支出合计不含「录入消耗」与「记自用」</b>：消耗扣平台余额、自用成本已含在采购支出，均不二次计费；净额＝收入合计 − 支出合计；两项单独列出供对账。'
      : '📐 支出合计＝除收入类、自用留痕外的操作（自用成本已含在采购，不重复计费）；净额＝收入合计 − 支出合计。';
    const opsShown = rows.slice(0, pmOpsLimit);
    box.innerHTML = opsShown.length ? opsShown.map(r =>
      `<div class="pm-item"><div class="t">${esc(r.title)} · ${yuan(r.amount)}</div>
        <div class="s">${esc(r.date)} · ${PM_OPS_NAMES[r.kind] || r.kind}${r.note ? ' · ' + esc(r.note) : ''}
          <span class="pm-row-actions"><button data-pmops-edit="${r.kind}:${r.id}">改</button><button data-pmops-del="${r.kind}:${r.id}">作废</button></span></div></div>`
    ).join('') + (rows.length > opsShown.length || pmOpsLimit > 20
      ? `<div class="ins-jrn-btns">${rows.length > opsShown.length ? `<button class="mini-btn primary" type="button" data-pmops-more="1">显示更多（还剩 ${rows.length - opsShown.length} 条）</button>` : ''}${pmOpsLimit > 20 ? '<button class="mini-btn" type="button" data-pmops-less="1">收起为 20 条</button>' : ''}</div>` : '')
      : '<div class="empty">当前项目暂无操作流水，用上方快捷操作记第一笔</div>';
    const oMore = box.querySelector('[data-pmops-more]');
    if (oMore) oMore.onclick = () => { pmOpsLimit = Infinity; renderPmOps(); };
    const oLess = box.querySelector('[data-pmops-less]');
    if (oLess) oLess.onclick = () => { pmOpsLimit = 20; renderPmOps(); };
    ['pmOpsFrom', 'pmOpsTo'].forEach(id => { const el = $(id); if (el) el.onchange = renderPmOps; });
    box.querySelectorAll('[data-pmops-edit]').forEach(b => b.onclick = () => pmOpsEdit(b.dataset.pmopsEdit));
    box.querySelectorAll('[data-pmops-del]').forEach(b => b.onclick = () => pmOpsVoid(b.dataset.pmopsDel));
  }

  // 编辑「录入收益」流水：Store.updateRecord 会自动同步关联账户余额与余额流水
  // v17.9 编辑「录入收益」：与新建同一套字段口径，编辑权威实体，账本明细/平台余额/项目侧自动同步
  function pmIncomeEditForm(id) {
    const inc = (ledger.platformIncomes || []).find(x => x.id === id && !x.deleted); if (!inc) return;
    openSubModal(`<h3>编辑录入收益</h3>
      <div class="hint">项目「${esc(pmProjName(inc.projectId) || '当前项目')}」与平台「${esc(inc.platformName || '未关联平台')}」共用同一份收益单据；修改后两侧与账本明细自动同步。</div>
      <div class="row"><div class="field"><label>收益金额（元）</label><input id="iefAmount" type="number" step="0.01" value="${(inc.amount / 100).toFixed(2)}"></div>
      <div class="field"><label>日期</label><input id="iefDate" type="date" value="${inc.date}"></div></div>
      <div class="field"><label>收入分类（可自定义输入）</label>${pmCatInput('iefCat', 'income', inc.category || defCat('income'))}</div>
      <div class="field"><label>关联预充值平台（可选）</label><select id="iefAccount"><option value="">不关联（只记收入流水）</option>
        ${rpAccounts().map(a => `<option value="${a.id}" ${a.id === inc.accountId ? 'selected' : ''}>${esc(a.platform)}</option>`).join('')}
      </select></div>
      <div class="field"><label>备注</label><input id="iefNote" value="${esc(inc.note || '')}"></div>
      <div class="btn-row"><button class="btn ghost" id="iefCancel">取消</button><button class="btn" id="iefSave">保存修改</button></div>`);
    $('iefCancel').onclick = () => pmFormDone();
    $('iefSave').onclick = async () => {
      const amt = parseFloat($('iefAmount').value || 0);
      if (!(amt > 0)) { toast('请填收益金额'); return; }
      const cat = ($('iefCat').value || '').trim() || '其他';
      await Store.pmEditPlatformIncome(id, {
        amount: amt, date: $('iefDate').value, category: cat,
        accountId: $('iefAccount').value, note: $('iefNote').value.trim()
      }, cfg);
      await pmRememberCat('income', cat);
      await pmFormDone('收益已更新，项目/平台/明细已同步');
    };
  }

  // 编辑「记销售」单：数量与成本锁定，售价/手续费/运费重算收入与利润并同步账本流水
  function pmSaleEditForm(id) {
    const s = (ledger.sales || []).find(x => x.id === id && !x.deleted); if (!s) return;
    const pn = (ledger.products || []).find(p => p.id === s.productId && !p.deleted)?.name || '—';
    openSubModal(`<h3>编辑记销售</h3>
      <div class="hint">数量与成本锁定（避免库存错乱）；改售价 / 手续费 / 运费会重算到账收入与利润，并同步账本收入流水。</div>
      <div class="hint">产品：${esc(pn)} ×${s.qty} · 成本 ${yuan(s.cost)}</div>
      <div class="row"><div class="field"><label>售价（元/件）</label><input id="sefPrice" type="number" step="0.01" value="${(s.price / 100).toFixed(2)}"></div>
      <div class="field"><label>手续费（元）</label><input id="sefFee" type="number" step="0.01" value="${((s.fee || 0) / 100).toFixed(2)}"></div></div>
      <div class="row"><div class="field"><label>运费（元）</label><input id="sefFreight" type="number" step="0.01" value="${((s.freight || 0) / 100).toFixed(2)}"></div>
      <div class="field"><label>日期</label><input id="sefDate" type="date" value="${s.date}"></div></div>
      <div class="field"><label>收入分类（可自定义输入）</label>${pmCatInput('sefCat', 'income', s.category || defCat('sale'))}</div>
      <div class="field"><label>买家</label><input id="sefBuyer" value="${esc(s.buyer || '')}"></div>
      <div class="field"><label>平台</label><input id="sefPlatform" value="${esc(s.platform || '')}"></div>
      <div class="card" style="margin:8px 0"><div class="pm-calc" id="sefCalc"></div></div>
      <div class="btn-row"><button class="btn ghost" id="sefCancel">取消</button><button class="btn" id="sefSave">保存修改</button></div>`);
    const recalc = () => {
      const price = parseFloat($('sefPrice').value || 0), fee = parseFloat($('sefFee').value || 0);
      const freight = parseFloat($('sefFreight').value || 0);
      const sales = Math.round((s.qty || 0) * price * 100), feeF = Math.round(fee * 100), frF = Math.round(freight * 100);
      let profit;
      try {
        profit = Math.round(PM.evalFormula(pmCfg().formula || Store.defaultPMConfig().formula, {
          销售额: sales / 100, 手续费: fee, 成本: (s.cost || 0) / 100, 运费: freight, 数量: s.qty, 售价: price
        }) * 100);
      } catch (e) { profit = sales - feeF - (s.cost || 0) - frF; }
      $('sefCalc').innerHTML = `销售额 ${yuan(sales)} · 手续费 ${yuan(feeF)} · 成本 ${yuan(s.cost || 0)} · 运费 ${yuan(frF)}<br>实际到账 <b>${yuan(sales - feeF)}</b> · 利润 <b class="${profit >= 0 ? 'up' : 'down'}">${yuan(profit)}</b>`;
      $('sefCalc').dataset.profit = profit;
    };
    ['sefPrice', 'sefFee', 'sefFreight'].forEach(k => { const el = $(k); if (el) el.oninput = recalc; });
    recalc();
    $('sefCancel').onclick = closeModal;
    $('sefSave').onclick = async () => {
      const cat = ($('sefCat').value || '').trim() || '其他';
      await Store.pmEditSale(id, {
        price: parseFloat($('sefPrice').value || 0), fee: parseFloat($('sefFee').value || 0),
        freight: parseFloat($('sefFreight').value || 0), profit: (parseInt($('sefCalc').dataset.profit, 10) || 0) / 100,
        date: $('sefDate').value, category: cat,
        buyer: $('sefBuyer').value.trim(), platform: $('sefPlatform').value.trim()
      }, cfg);
      await pmRememberCat('income', cat);
      await pmReload(); closeModal(); await renderProject(); toast('销售单已更新，账本收入流水同步');
      if (Sync.configured(cfg)) triggerSync();
    };
  }
  // 录入收益（预充值项目）：记一笔收入流水，账户名称可自定义，可选计入账户余额
  // v17.9 录入收益（项目快捷操作）：写权威收益实体，关联平台后平台详情同步出现并双向联动
  function pmIncomeForm() {
    const proj = pmCurProject();
    const bound = (proj?.platformRefs || []).find(id => rpAccounts().some(a => a.id === id)) || '';
    const defAcc = bound || pmCfg().lastUsed?.incomeAccount || '';
    openSubModal(`<h3>录入收益</h3>
      <div class="hint">平台返还/到账的收益记为<b>收入</b>，与充值、消耗、销售额共用同一套口径。关联预充值平台后，该笔收益会同步出现在<b>平台详情</b>与<b>本项目操作流水</b>里，任一侧改/删都自动同步。</div>
      <div class="row"><div class="field"><label>收益金额（元）</label><input id="pifAmount" type="number" step="0.01"></div>
      <div class="field"><label>日期</label><input id="pifDate" type="date" value="${today()}"></div></div>
      <div class="field"><label>收入分类（可自定义输入，默认「${esc(defCat('income'))}」）</label>${pmCatInput('pifCat', 'income', defCat('income'))}</div>
      <div class="field"><label>关联预充值平台（可选）</label><select id="pifAccount">
        <option value="">不关联（只记收入流水）</option>
        ${rpAccounts().map(a => `<option value="${a.id}" data-proj="${esc(a.projectId || '')}" ${a.id === defAcc ? 'selected' : ''}>${esc(a.platform)}（余额 ${yuan2(pmBal(a))}）</option>`).join('')}
      </select><div class="hint" style="margin-top:4px">选择平台则收益计入该平台余额并生成平台流水；不选则只记收入流水。项目侧与平台侧数据自动对得上。</div></div>
      <div class="field"><label>备注</label><input id="pifNote" placeholder="例如：平台返利/广告收益"></div>
      <div class="btn-row"><button class="btn ghost" id="pifCancel">取消</button><button class="btn" id="pifSave">保存收益</button></div>`);
    $('pifCancel').onclick = () => pmFormDone();
    $('pifSave').onclick = async () => {
      const amt = parseFloat($('pifAmount').value || 0);
      if (!(amt > 0)) { toast('请填收益金额'); return; }
      const cat = ($('pifCat').value || '').trim() || defCat('income');
      await Store.pmAddPlatformIncome({
        accountId: $('pifAccount').value, projectId: pmActiveProjectId || '',
        amount: amt, date: $('pifDate').value, category: cat,
        note: $('pifNote').value.trim()
      }, cfg);
      await pmRememberCat('income', cat);
      await Store.pmConfig({ lastUsed: Object.assign({}, pmCfg().lastUsed, { incomeAccount: $('pifAccount').value }) }, cfg);
      await pmFormDone('收益已记入，平台与明细同步');
    };
  }
  $('btnPmAddIncome').onclick = pmIncomeForm;

  // ===== v17.8 录入消耗 / 录入销售额：按平台与项目引用显示、自动匹配消耗价与销售价 =====
  const yuan2 = v => '¥' + (Number(v || 0) / 100).toFixed(2);
  // v20.3 平台余额统一按权威公式「记充值总额 − 消耗金额」实时计算，不依赖易漂移的 acc.balance 增量字段
  const pmBal = acc => Store.pmBalanceOf(ledger, acc.id);
  function rpAccounts() { return (ledger.prepaid || []).filter(x => !x.deleted && x.kind === 'account'); }
  function rpAccountOptions(sel, selected) {
    const list = rpAccounts();
    sel.innerHTML = list.map(a => `<option value="${a.id}" data-proj="${esc(a.projectId || '')}" ${a.id === selected ? 'selected' : ''}>${esc(a.platform)}（余额 ${yuan2(pmBal(a))}）</option>`).join('') || '<option value="">请先新建平台并充值</option>';
  }
  function allItems() { return (ledger.projectItems || []).filter(x => !x.deleted); }
  function rpItemName(id) { const it = allItems().find(x => x.id === id); return it ? it.name : ''; }
  function rpProjectOptions(sel, selected) {
    const list = (ledger.projects || []).filter(p => !p.deleted);
    sel.innerHTML = '<option value="">不指定项目</option>' + list.map(p => `<option value="${p.id}" ${p.id === selected ? 'selected' : ''}>${esc(p.name)}</option>`).join('');
  }
  // 平台与项目各自在编辑页单独引用消耗产品，默认都不引用 → 返回空数组
  function rpRefItems(accountId, projectId) {
    const acc = rpAccounts().find(a => a.id === accountId);
    const proj = (ledger.projects || []).find(p => p.id === projectId && !p.deleted);
    const ids = [...new Set([...(acc?.itemRefs || []), ...(proj?.itemRefs || [])])];
    return allItems().filter(x => ids.includes(x.id));
  }
  // 消耗产品下拉：无引用时只有「自定义」，单价数量自己填
  function rpItemOptions(sel, selected, refs) {
    const list = Array.isArray(refs) ? refs : [];
    sel.innerHTML = '<option value="">自定义（单价数量自己填）</option>' + list.map(it =>
      `<option value="${it.id}" data-mode="${it.mode}" ${it.id === selected ? 'selected' : ''}>${esc(it.name)}（${it.mode === 'fixed' ? '固定消耗价' : '波动'}）</option>`
    ).join('');
    sel.value = list.some(x => x.id === selected) ? selected : '';
  }
  // 固定消耗单价（默认第一条）；波动/自定义返回 null
  function rpItemDefaultPrice(itemId) {
    const it = allItems().find(x => x.id === itemId);
    if (!it || it.mode !== 'fixed' || !Array.isArray(it.prices) || !it.prices.length) return null;
    return it.prices[0].price;
  }
  // v17.8 固定销售单价（默认第一条）；未设置返回 null
  function rpItemDefaultSalePrice(itemId) {
    const it = allItems().find(x => x.id === itemId);
    if (!it || !Array.isArray(it.salePrices) || !it.salePrices.length) return null;
    return it.salePrices[0].price;
  }
  function rpItemConsumedQty(itemId, accountId) {
    if (!itemId) return 0;
    return (ledger.appConsumes || []).filter(x => !x.deleted && x.itemId === itemId && (!accountId || x.accountId === accountId))
      .reduce((s, x) => s + (x.qty || 0), 0);
  }

  // 录入消耗：引用产品自动带出消耗单价 → 金额=数量×单价；只扣平台余额，不进账本明细
  // ===== v17.9 录入消耗：消耗单价×数量 与 销售单价×数量 同时算出，用户确认后同步录入配对两条 =====
  function pmAppConsumeForm(id, presetPlatformId) {
    const edit = id ? (ledger.appConsumes || []).find(x => x.id === id && !x.deleted) : null;
    const pairedSale = edit ? (ledger.appSales || []).find(s => s.id === edit.saleId && !s.deleted) : null;
    const accts = rpAccounts();
    if (!accts.length) { toast('请先到「预充值平台」板块新建平台并充值'); return; }
    const defAcc = edit?.accountId || presetPlatformId || pmCfg().lastUsed?.rpAccount || accts[0].id;
    const boundProj = Store.pmLinkedProjectOf(ledger, defAcc) || '';
    const defProj = edit?.projectId || boundProj || pmActiveProjectId || '';
    let refs = rpRefItems(defAcc, defProj);
    if (edit?.itemId && !refs.some(x => x.id === edit.itemId)) {
      const extra = allItems().find(x => x.id === edit.itemId); if (extra) refs = refs.concat([extra]);
    }
    const defItem = edit?.itemId || (refs[0]?.id || '');
    const defPrice = edit?.unitPrice != null ? edit.unitPrice : (rpItemDefaultPrice(defItem) != null ? rpItemDefaultPrice(defItem) : 0);
    const defSalePrice = edit?.salePrice != null ? edit.salePrice : (rpItemDefaultSalePrice(defItem) != null ? rpItemDefaultSalePrice(defItem) : 0);
    const defSaleCat = pairedSale?.category || edit?.category || defCat('sale');
    openSubModal(`<h3>${edit ? '编辑消耗' : '录入消耗'}</h3>
      <div class="hint">只扣预充值平台余额、不进账本明细。选引用产品会<b>同时带出固定消耗单价与固定销售单价</b>，下方两个金额一起算给你确认；勾选「同时录入销售额」则一次生成配对的两条单据，之后改任意一侧另一侧自动更新。</div>
      <div class="row"><div class="field"><label>预充值平台</label><select id="acfAccount"></select></div>
      <div class="field"><label>关联项目（可选）</label><select id="acfProject"></select></div></div>
      <div class="field"><label>消耗产品（按引用显示）</label><select id="acfItem"></select></div>
      <div class="row"><div class="field"><label>消耗单价（元）</label><input id="acfPrice" type="number" step="0.01" value="${(defPrice / 100).toFixed(2)}"></div>
      <div class="field"><label>数量</label><input id="acfQty" type="number" step="1" min="1" value="${edit?.qty || 1}"></div></div>
      <div id="acfPriceExtra" class="pm-price-tiers"></div>
      <div class="field"><label>销售单价（元，自动带出）</label><input id="acfSalePrice" type="number" step="0.01" value="${(defSalePrice / 100).toFixed(2)}"></div>
      <div id="acfSaleExtra" class="pm-price-tiers"></div>
      <div class="row"><div class="field"><label>消耗金额（元，自动算）</label><input id="acfAmount" type="number" step="0.01" readonly value="${((edit?.amount != null ? edit.amount : defPrice) / 100).toFixed(2)}"></div>
      <div class="field"><label>应录销售额（元，自动算可改）</label><input id="acfSaleAmount" type="number" step="0.01" value="${((pairedSale?.amount != null ? pairedSale.amount : Math.round((edit?.qty || 1) * defSalePrice)) / 100).toFixed(2)}"></div></div>
      <label class="pmf-switch" style="margin:2px 0 10px"><input type="checkbox" id="acfCreateSale" ${pairedSale || defSalePrice > 0 ? 'checked' : ''}><span>同时录入销售额（与本次消耗配对，双向联动）</span></label>
      <div class="field"><label>销售额收入分类（可自定义输入）</label>${pmCatInput('acfSaleCat', 'income', defSaleCat)}</div>
      <div class="card" id="acfNewWrap" style="margin:6px 0;display:none">
        <label class="pmf-switch"><input type="checkbox" id="acfNewChk"><span>同时建立新消耗产品（并自动引用到本平台）</span></label>
        <div id="acfNewFields" style="display:none;margin-top:8px">
          <div class="field"><label>产品名称</label><input id="acfNewName" placeholder="例如：平台币 / 某型号耳机"></div>
          <div class="row"><div class="field"><label>固定消耗单价（元）</label><input id="acfNewPrice" type="number" step="0.01"></div>
          <div class="field"><label>固定销售单价（元）</label><input id="acfNewSale" type="number" step="0.01"></div></div>
        </div>
      </div>
      <div class="row"><div class="field"><label>日期</label><input id="acfDate" type="date" value="${edit?.date || today()}"></div>
      <div class="field"><label>备注</label><input id="acfNote" value="${esc(edit?.note || '')}" placeholder="可留空"></div></div>
      <div class="card" style="margin:6px 0"><div class="pm-calc" id="acfCalc"></div></div>
      <div class="btn-row"><button class="btn ghost" id="acfCancel">取消</button><button class="btn" id="acfSave">${edit ? '保存修改' : '确认录入（消耗＋销售额）'}</button></div>`);
    rpAccountOptions($('acfAccount'), defAcc);
    rpProjectOptions($('acfProject'), defProj);
    rpItemOptions($('acfItem'), defItem, refs);
    const tierBtns = (box, rows, target) => {
      if (!rows || rows.length <= 1) { box.innerHTML = ''; return; }
      box.innerHTML = rows.map((pr, i) =>
        `<button type="button" class="btn ghost small" data-tier="${i}" style="margin:2px">${esc(pr.label || ('档' + (i + 1)))} ${yuan2(pr.price)}</button>`).join('');
      box.querySelectorAll('[data-tier]').forEach(b => b.onclick = () => {
        $(target).value = (rows[+b.dataset.tier].price / 100).toFixed(2); recalc();
      });
    };
    const toggleCustom = () => {
      const custom = !$('acfItem').value;
      $('acfNewWrap').style.display = custom ? '' : 'none';
      if (!custom) $('acfNewChk').checked = false;
    };
    const applyItem = (itemId, overwrite) => {
      const dp = rpItemDefaultPrice(itemId), sp = rpItemDefaultSalePrice(itemId);
      if (overwrite) {
        $('acfPrice').value = ((dp != null ? dp : 0) / 100).toFixed(2);
        $('acfSalePrice').value = ((sp != null ? sp : 0) / 100).toFixed(2);
      }
      const it = allItems().find(x => x.id === itemId);
      tierBtns($('acfPriceExtra'), it?.mode === 'fixed' ? it.prices : null, 'acfPrice');
      tierBtns($('acfSaleExtra'), it?.salePrices, 'acfSalePrice');
    };
    const recalc = () => {
      const q = parseInt($('acfQty').value, 10) || 0;
      const price = Math.round(parseFloat($('acfPrice').value || 0) * 100);
      const salePrice = Math.round(parseFloat($('acfSalePrice').value || 0) * 100);
      const amount = q * price, saleAmount = q * salePrice;
      $('acfAmount').value = (amount / 100).toFixed(2);
      $('acfSaleAmount').value = (saleAmount / 100).toFixed(2);
      const acc = rpAccounts().find(a => a.id === $('acfAccount').value);
      const after = acc ? Store.pmBalanceOf(ledger, acc.id) - amount : 0;
      const profit = saleAmount - amount;
      $('acfCalc').innerHTML = `平台余额 <b>${yuan2(acc ? Store.pmBalanceOf(ledger, acc.id) : 0)}</b> · 消耗后 <b class="${after < 0 ? 'down' : ''}">${yuan2(after)}</b><br>
        消耗金额 <b>${yuan2(amount)}</b> · 应录销售额 <b>${yuan2(saleAmount)}</b> · 差额 <b class="${profit >= 0 ? 'up' : 'down'}">${yuan2(profit)}</b>`;
    };
    const refreshRefs = () => {
      const cur = $('acfItem').value;
      let list = rpRefItems($('acfAccount').value, $('acfProject').value);
      if (edit?.itemId && !list.some(x => x.id === edit.itemId)) {
        const extra = allItems().find(x => x.id === edit.itemId); if (extra) list = list.concat([extra]);
      }
      rpItemOptions($('acfItem'), cur, list);
      toggleCustom(); applyItem($('acfItem').value, false); recalc();
    };
    $('acfItem').onchange = () => { toggleCustom(); applyItem($('acfItem').value, true); recalc(); };
    $('acfAccount').onchange = () => {
      const opt = $('acfAccount').selectedOptions[0];
      if (opt && opt.dataset.proj) $('acfProject').value = opt.dataset.proj;
      refreshRefs();
    };
    $('acfProject').onchange = refreshRefs;
    $('acfNewChk').onchange = () => { $('acfNewFields').style.display = $('acfNewChk').checked ? '' : 'none'; };
    ['acfQty', 'acfPrice', 'acfSalePrice'].forEach(k => { const el = $(k); if (el) { el.oninput = recalc; el.onchange = recalc; } });
    toggleCustom(); applyItem(defItem, !edit); recalc();
    $('acfCancel').onclick = () => pmFormDone();
    $('acfSave').onclick = async () => {
      const accountId = $('acfAccount').value;
      const acc = rpAccounts().find(a => a.id === accountId);
      if (!acc) { toast('请选择平台'); return; }
      const projectId = $('acfProject').value;
      let itemId = $('acfItem').value;
      let productName = itemId ? rpItemName(itemId) : '自定义消耗';
      if (!itemId && $('acfNewChk').checked) {
        const nm = $('acfNewName').value.trim();
        if (!nm) { toast('请填新消耗产品名称'); return; }
        const p = Math.round(parseFloat($('acfNewPrice').value || 0) * 100);
        const sp = Math.round(parseFloat($('acfNewSale').value || 0) * 100);
        const newId = Store.uuid();
        await Store.pmUpsert('projectItems', {
          id: newId, projectId, name: nm, mode: p > 0 ? 'fixed' : 'variable',
          prices: p > 0 ? [{ label: '默认', price: p }] : [],
          salePrices: sp > 0 ? [{ label: '默认', price: sp }] : [],
          sourceType: 'custom', sourceId: ''
        }, cfg);
        await Store.pmUpsert('prepaid', { id: acc.id, itemRefs: [...new Set([...(acc.itemRefs || []), newId])] }, cfg);
        itemId = newId; productName = nm;
        await pmReload();
      }
      const qty = parseInt($('acfQty').value, 10) || 0;
      const price = parseFloat($('acfPrice').value || 0);
      const salePrice = parseFloat($('acfSalePrice').value || 0);
      const saleAmount = parseFloat($('acfSaleAmount').value || 0);
      if (qty <= 0 || price <= 0) { toast('请填有效数量和消耗单价'); return; }
      const createSale = $('acfCreateSale').checked;
      if (createSale && !(saleAmount > 0)) { toast('请填应录销售额（或取消勾选）'); return; }
      const amount = Math.round(qty * Math.round(price * 100));
      if (!edit && Store.pmBalanceOf(ledger, acc.id) < amount) { toast('平台余额不足（需 ' + yuan2(amount) + '）'); return; }
      const saleCategory = ($('acfSaleCat').value || '').trim() || '其他';
      const payload = {
        accountId, projectId, itemId, productName, qty, unitPrice: price,
        salePrice, saleAmount, createSale, saleCategory,
        date: $('acfDate').value, note: $('acfNote').value.trim()
      };
      await pmRememberCat('income', saleCategory);
      if (edit) await Store.pmEditAppConsume(edit.id, payload, cfg);
      else await Store.pmAddConsumeWithSale(payload, cfg);
      await Store.pmConfig({ lastUsed: Object.assign({}, pmCfg().lastUsed, { rpAccount: accountId }) }, cfg);
      await pmFormDone(edit ? '消耗与配对销售额已同步更新' : (createSale ? '已同步录入消耗＋销售额（配对联动）' : '已录入消耗（只扣平台余额）'));
    };
  }

  // ===== v17.9 录入销售额：可一笔一笔对应消耗记录，自动带销售单价与数量 =====
  function pmAppSaleForm(id, presetPlatformId) {
    const edit = id ? (ledger.appSales || []).find(x => x.id === id && !x.deleted) : null;
    const accts = rpAccounts();
    const defAcc = edit?.accountId || presetPlatformId || '';
    const boundProj = Store.pmLinkedProjectOf(ledger, defAcc) || '';
    const defProj = edit?.projectId || boundProj || pmActiveProjectId || '';
    let refs = rpRefItems(defAcc, defProj);
    if (edit?.itemId && !refs.some(x => x.id === edit.itemId)) {
      const extra = allItems().find(x => x.id === edit.itemId); if (extra) refs = refs.concat([extra]);
    }
    const defItem = edit?.itemId || (refs[0]?.id || '');
    const defPrice = edit?.unitPrice != null ? edit.unitPrice :
      (rpItemDefaultSalePrice(defItem) != null ? rpItemDefaultSalePrice(defItem) : (rpItemDefaultPrice(defItem) != null ? rpItemDefaultPrice(defItem) : 0));
    const defQty = edit?.qty != null ? edit.qty : rpItemConsumedQty(defItem, defAcc);
    openSubModal(`<h3>${edit ? '编辑销售额' : '录入销售额'}</h3>
      <div class="hint">只录销售数字、不计算差额，进账本明细。可<b>一笔一笔对应消耗记录</b>：选某笔消耗后自动带出数量、销售单价与应录销售额；不选则按累计消耗数量自行填写。配对后改数量/金额，对应消耗与平台余额自动同步。</div>
      <div class="row"><div class="field"><label>关联项目（可选）</label><select id="asfProject"></select></div>
      <div class="field"><label>预充值平台（可留空）</label><select id="asfAccount"><option value="">不限</option>${accts.map(a => `<option value="${a.id}" data-proj="${esc(a.projectId || '')}" ${a.id === defAcc ? 'selected' : ''}>${esc(a.platform)}</option>`).join('')}</select></div></div>
      <div class="field"><label>消耗产品（按引用显示）</label><select id="asfItem"></select></div>
      <div class="field"><label>对应消耗记录（逐笔，可选）</label><select id="asfConsume"></select>
        <div class="hint" id="asfCumHint" style="margin-top:4px"></div></div>
      <div class="row"><div class="field"><label>数量</label><input id="asfQty" type="number" step="1" value="${defQty}"></div>
      <div class="field"><label>销售单价（元，自动带出）</label><input id="asfPrice" type="number" step="0.01" value="${(defPrice / 100).toFixed(2)}"></div></div>
      <div class="field"><label>销售额（元，自动预填可改）</label><input id="asfAmount" type="number" step="0.01" value="${((edit?.amount != null ? edit.amount : Math.round(defQty * defPrice)) / 100).toFixed(2)}"></div>
      <div class="row"><div class="field"><label>收入分类（可自定义输入，默认「${esc(defCat('sale'))}」）</label>${pmCatInput('asfCat', 'income', edit?.category || defCat('sale'))}</div>
      <div class="field"><label>日期</label><input id="asfDate" type="date" value="${edit?.date || today()}"></div></div>
      <label class="pm-switch-row" style="margin:0 0 10px"><input type="checkbox" id="asfDefCat"><span>设为以后记销售的默认收入分类<small>保存后下次自动选中此项，不影响已录入单据</small></span></label>
      <div class="field"><label>备注</label><input id="asfNote" value="${esc(edit?.note || '')}"></div>
      <div class="btn-row"><button class="btn ghost" id="asfCancel">取消</button><button class="btn" id="asfSave">${edit ? '保存修改' : '保存销售额'}</button></div>`);
    rpProjectOptions($('asfProject'), defProj);
    rpItemOptions($('asfItem'), defItem, refs);
    const candidates = () => {
      const acc = $('asfAccount').value, proj = $('asfProject').value, item = $('asfItem').value;
      return (ledger.appConsumes || []).filter(c => !c.deleted &&
        (!acc || c.accountId === acc) && (!proj || !c.projectId || c.projectId === proj) &&
        (!item || c.itemId === item))
        .sort((a, b) => String(b.date).localeCompare(String(a.date)));
    };
    const refreshConsumes = (sel) => {
      const list = candidates();
      const want = sel !== undefined ? sel : $('asfConsume').value;
      $('asfConsume').innerHTML = '<option value="">不逐笔对应（自定义数量）</option>' + list.map(c =>
        `<option value="${c.id}" data-qty="${c.qty}" data-saleprice="${c.salePrice || 0}" data-amount="${c.amount}" ${c.id === want ? 'selected' : ''}>${esc(c.date)} · ${esc(c.productName || rpItemName(c.itemId) || '消耗')} ×${c.qty} · 消耗 ${yuan2(c.amount)}${c.saleId && c.saleId !== (edit?.id || '') ? ' · 已配对' : ''}</option>`
      ).join('');
      $('asfConsume').value = list.some(c => c.id === want) ? want : '';
      const cum = list.reduce((s, c) => s + (c.qty || 0), 0);
      $('asfCumHint').textContent = `当前范围共 ${list.length} 笔消耗、累计数量 ${cum}；选某笔即按该笔逐笔对应，不选则用累计数量自定义。`;
    };
    const autoAmount = () => {
      const p = Math.round(parseFloat($('asfPrice').value || 0) * 100);
      const q = parseInt($('asfQty').value, 10) || 0;
      $('asfAmount').value = (Math.round(q * p) / 100).toFixed(2);
    };
    const applyConsume = () => {
      const opt = $('asfConsume').selectedOptions[0];
      const has = !!$('asfConsume').value;
      $('asfQty').readOnly = has;
      if (has) {
        $('asfQty').value = opt.dataset.qty || 0;
        const sp = parseInt(opt.dataset.saleprice, 10) || 0;
        const itSp = rpItemDefaultSalePrice($('asfItem').value);
        $('asfPrice').value = ((sp || (itSp != null ? itSp : 0)) / 100).toFixed(2);
      }
      autoAmount();
    };
    const refreshRefs = () => {
      const cur = $('asfItem').value;
      let list = rpRefItems($('asfAccount').value, $('asfProject').value);
      if (edit?.itemId && !list.some(x => x.id === edit.itemId)) {
        const extra = allItems().find(x => x.id === edit.itemId); if (extra) list = list.concat([extra]);
      }
      rpItemOptions($('asfItem'), cur, list);
      refreshConsumes(edit?.consumeId || '');
      applyConsume();
    };
    $('asfItem').onchange = () => {
      const sp = rpItemDefaultSalePrice($('asfItem').value);
      const cp = rpItemDefaultPrice($('asfItem').value);
      $('asfPrice').value = ((sp != null ? sp : (cp != null ? cp : 0)) / 100).toFixed(2);
      refreshConsumes(); applyConsume();
    };
    $('asfConsume').onchange = applyConsume;
    $('asfAccount').onchange = () => {
      const opt = $('asfAccount').selectedOptions[0];
      if (opt && opt.dataset.proj) $('asfProject').value = opt.dataset.proj;
      refreshRefs();
    };
    $('asfProject').onchange = refreshRefs;
    $('asfPrice').oninput = autoAmount;
    $('asfQty').oninput = autoAmount;
    refreshConsumes(edit?.consumeId || '');
    if (edit?.consumeId) applyConsume();
    $('asfCancel').onclick = () => pmFormDone();
    $('asfSave').onclick = async () => {
      const amount = parseFloat($('asfAmount').value || 0);
      if (amount <= 0) { toast('销售额必须大于 0'); return; }
      const itemId = $('asfItem').value;
      const acc = rpAccounts().find(a => a.id === $('asfAccount').value);
      const payload = { itemId, productName: itemId ? rpItemName(itemId) : '自定义销售',
        accountId: $('asfAccount').value || '', projectId: $('asfProject').value,
        platformName: acc?.platform || '', qty: parseInt($('asfQty').value, 10) || 0,
        unitPrice: parseFloat($('asfPrice').value || 0), amount,
        consumeId: $('asfConsume').value || '',
        date: $('asfDate').value, note: $('asfNote').value.trim(), category: ($('asfCat').value || '').trim() || defCat('sale') };
      await pmRememberCat('income', payload.category);
      if ($('asfDefCat') && $('asfDefCat').checked) {
        ledger.pmConfig = await Store.pmConfig({ defaults: { saleIncomeCategory: payload.category, incomeCategory: payload.category } }, cfg);
      }
      if (edit) await Store.pmEditAppSale(edit.id, payload, cfg);
      else await Store.pmAppSale(payload, cfg);
      await pmFormDone(edit ? '销售额与对应消耗已同步更新' : '销售额已记入账本明细');
    };
  }
  function renderProjectItems() {
    const box = $('pmProjectItemList');
    if (!box) return;
    const proj = pmCurProject();
    const refs = Array.isArray(proj?.itemRefs) ? proj.itemRefs : [];
    const list = allItems().filter(it => refs.includes(it.id));
    box.innerHTML = list.length ? list.map(it => {
      const modeTag = it.mode === 'fixed' ? '固定消耗价' : '波动消耗价';
      const priceTxt = it.mode === 'fixed'
        ? (Array.isArray(it.prices) && it.prices.length ? it.prices.map(pr => esc(pr.label || '档') + ' ' + yuan2(pr.price)).join(' / ') : '未设固定价')
        : '每次手填';
      const saleTxt = Array.isArray(it.salePrices) && it.salePrices.length
        ? it.salePrices.map(pr => esc(pr.label || '档') + ' ' + yuan2(pr.price)).join(' / ') : '未设固定销售价';
      return `<div class="pm-item"><div class="t">🧾 ${esc(it.name)} <span class="tag tag-ptype">${modeTag}</span></div>
        <div class="s">消耗单价 ${priceTxt} · 销售单价 ${saleTxt}
          <span class="pm-row-actions"><button data-pmi-edit="${it.id}">编辑产品</button><button data-pmi-unref="${it.id}">取消引用</button></span></div></div>`;
    }).join('') : '<div class="empty">本项目还没有引用消耗产品（默认都不引用）。点「管理引用」在编辑项目里勾选；没有合适的产品可到顶部「消耗产品」板块新建。</div>';
    box.querySelectorAll('[data-pmi-edit]').forEach(b => b.onclick = e => { e.stopPropagation(); pmConsumeItemForm(b.dataset.pmiEdit); });
    box.querySelectorAll('[data-pmi-unref]').forEach(b => b.onclick = async e => {
      e.stopPropagation();
      const p = pmCurProject(); if (!p) return;
      const refs2 = (p.itemRefs || []).filter(x => x !== b.dataset.pmiUnref);
      await Store.pmUpsert('projects', { id: p.id, itemRefs: refs2 }, cfg);
      await renderProject(); toast('已取消引用');
    });
  }

  // 消耗产品独立板块：全局列表，可自主编辑/删除，展示被哪些项目/平台引用
  function renderPmConsumeItems() {
    const box = $('pmConsumeItemList'); if (!box) return;
    const list = allItems();
    if (!list.length) {
      box.innerHTML = '<div class="empty">还没有消耗产品，点右上「＋ 新建消耗产品」创建。创建后到项目或预充值平台的编辑页里单独引用（默认都不引用）。</div>';
      return;
    }
    box.innerHTML = `<div class="card"><div class="card-head"><h3>全部消耗产品（${list.length}）</h3></div>` + list.map(it => {
      const consumeTxt = it.mode === 'fixed'
        ? (Array.isArray(it.prices) && it.prices.length ? it.prices.map(pr => esc(pr.label || '档') + ' ' + yuan2(pr.price)).join(' / ') : '未设固定消耗价')
        : '每次手填';
      const saleTxt = Array.isArray(it.salePrices) && it.salePrices.length
        ? it.salePrices.map(pr => esc(pr.label || '档') + ' ' + yuan2(pr.price)).join(' / ') : '未设固定销售价';
      const refBy = [
        ...(ledger.projects || []).filter(p => !p.deleted && (p.itemRefs || []).includes(it.id)).map(p => '项目「' + esc(p.name) + '」'),
        ...rpAccounts().filter(a => (a.itemRefs || []).includes(it.id)).map(a => '平台「' + esc(a.platform) + '」')
      ].join('、') || '暂无引用（默认都不引用）';
      return `<div class="pm-item"><div class="t">🧾 ${esc(it.name)} <span class="tag tag-ptype">${it.mode === 'fixed' ? '固定消耗价' : '波动消耗价'}</span></div>
        <div class="s">消耗单价 ${consumeTxt} · 销售单价 ${saleTxt}</div>
        <div class="s">被引用：${refBy}<span class="pm-row-actions"><button data-pci-edit="${it.id}">编辑</button><button data-pci-del="${it.id}">删除</button></span></div></div>`;
    }).join('') + '</div>';
    box.querySelectorAll('[data-pci-edit]').forEach(b => b.onclick = () => pmConsumeItemForm(b.dataset.pciEdit));
    box.querySelectorAll('[data-pci-del]').forEach(b => b.onclick = async () => {
      if (!confirm('删除这个消耗产品？历史消耗/销售记录不受影响，项目与平台里的引用会自动失效。')) return;
      await Store.pmRemove('projectItems', b.dataset.pciDel, cfg); await renderProject(); toast('消耗产品已删除');
    });
  }

  // 通用多档单价编辑器（消耗价 / 销售价共用）
  function pmPriceRowEditor(rowsEl, initial, addBtn) {
    let draft = (Array.isArray(initial) ? initial : []).map(o => ({ label: o.label || '', price: o.price || 0 }));
    if (!draft.length) draft = [{ label: '', price: 0 }];
    const collect = () => Array.from(rowsEl.querySelectorAll('.pm-price-row')).map(row => ({
      label: row.querySelector('.pp-label').value.trim(),
      price: Math.round(parseFloat(row.querySelector('.pp-price').value || 0) * 100)
    }));
    const render = () => {
      rowsEl.innerHTML = draft.map((o, i) => `<div class="pm-price-row" data-i="${i}">
        <input class="pp-label" value="${esc(o.label)}" placeholder="名称，如 批发价">
        <input class="pp-price" type="number" step="0.01" value="${o.price ? (o.price / 100).toFixed(2) : ''}" placeholder="单价">
        <button type="button" class="btn ghost small pp-del">×</button></div>`).join('');
      rowsEl.querySelectorAll('.pp-del').forEach(b => b.onclick = () => {
        draft = collect(); draft.splice(+b.closest('.pm-price-row').dataset.i, 1); render();
      });
    };
    if (addBtn) addBtn.onclick = () => { draft = collect(); draft.push({ label: '', price: 0 }); render(); };
    render();
    return {
      collect, render,
      get draft() { return draft; },
      set draft(v) { draft = v; render(); }
    };
  }

  // 消耗产品表单：固定消耗单价 + 固定销售单价（各可多档）；来源仅带入初始名/价，不绑定历史数据
  function pmConsumeItemForm(id, opts) {
    opts = opts || {};
    const it = id ? allItems().find(x => x.id === id) : null;
    const pid = it?.projectId || opts.projectId || ''; // 仅记录创建来源，不构成归属约束
    const mode = it?.mode || 'fixed';
    const invProds = (ledger.products || []).filter(p => !p.deleted);
    const otherItems = allItems().filter(x => x.id !== it?.id);
    openSubModal(`<h3>${it ? '编辑消耗产品' : '新建消耗产品'}</h3>
      <div class="field"><label>产品名称</label><input id="cifName" value="${esc(it?.name || '')}" placeholder="例如：某型号耳机 / 平台币"></div>
      <div class="field"><label>消耗单价方式</label>
        <div class="seg pm-seg-opt" id="cifModeSeg">
          <button type="button" data-val="fixed" class="${mode === 'fixed' ? 'active' : ''}">固定消耗单价</button>
          <button type="button" data-val="variable" class="${mode === 'variable' ? 'active' : ''}">波动（每次手填）</button>
        </div>
      </div>
      <div id="cifPricesWrap" style="${mode === 'fixed' ? '' : 'display:none'}">
        <div class="hint">可存多条固定消耗价（如批发价/零售价），录入消耗时默认第一条、也可切换。名称可留空。</div>
        <div id="cifPriceRows" style="margin-top:6px"></div>
        <button type="button" class="btn ghost small" id="cifAddPrice" style="margin-top:6px">＋ 加一条消耗价</button>
      </div>
      <div class="field" style="margin-top:10px"><label>固定销售单价（录入销售额时自动匹配）</label>
        <div class="hint" style="margin-top:4px">销售额 = 累计消耗数量 × 销售单价，自动预填后可改。可存多档，默认第一条。</div>
        <div id="cifSaleRows" style="margin-top:6px"></div>
        <button type="button" class="btn ghost small" id="cifAddSale" style="margin-top:6px">＋ 加一条销售价</button>
      </div>
      <div class="field" style="margin-top:10px"><label>产品来源（可选，仅带入初始名称/价格，不绑定历史数据）</label>
        <select id="cifSource">
          <option value="custom:">自定义（不联动）</option>
          <optgroup label="联动公共产品库（库存产品）">
            ${invProds.map(p => `<option value="inventory:${p.id}" ${it?.sourceType === 'inventory' && it?.sourceId === p.id ? 'selected' : ''}>${esc(p.name)}</option>`).join('')}
          </optgroup>
          <optgroup label="联动其他消耗产品">
            ${otherItems.map(x => `<option value="project:${x.id}" ${it?.sourceType === 'project' && it?.sourceId === x.id ? 'selected' : ''}>${esc(x.name)}</option>`).join('')}
          </optgroup>
        </select>
      </div>
      <div class="btn-row"><button class="btn ghost" id="cifCancel">取消</button><button class="btn" id="cifSave">保存</button></div>`);
    let curMode = mode;
    document.querySelectorAll('#cifModeSeg button').forEach(b => b.onclick = () => {
      curMode = b.dataset.val;
      document.querySelectorAll('#cifModeSeg button').forEach(x => x.classList.toggle('active', x === b));
      $('cifPricesWrap').style.display = curMode === 'fixed' ? '' : 'none';
    });
    const pEditor = pmPriceRowEditor($('cifPriceRows'), it?.prices, $('cifAddPrice'));
    const sEditor = pmPriceRowEditor($('cifSaleRows'), it?.salePrices, $('cifAddSale'));
    // 联动来源选中时带出初始名称与单价（仅新建、仅名称/价格为空时）
    $('cifSource').onchange = () => {
      if (it) return;
      const [type, refId] = $('cifSource').value.split(':');
      let src = null;
      if (type === 'inventory') src = (ledger.products || []).find(p => p.id === refId);
      else if (type === 'project') src = allItems().find(x => x.id === refId);
      if (!src) return;
      if (!$('cifName').value.trim()) $('cifName').value = src.name || '';
      if (type === 'inventory' && Array.isArray(src.priceOptions) && src.priceOptions.length && !pEditor.collect().some(x => x.price)) {
        pEditor.draft = src.priceOptions.map(o => ({ label: o.label || '', price: o.price || 0 }));
      } else if (type === 'project' && !pEditor.collect().some(x => x.price)) {
        pEditor.draft = (src.prices || []).map(o => ({ label: o.label || '', price: o.price || 0 }));
        if (!sEditor.collect().some(x => x.price) && Array.isArray(src.salePrices) && src.salePrices.length) {
          sEditor.draft = src.salePrices.map(o => ({ label: o.label || '', price: o.price || 0 }));
        }
      }
    };
    $('cifCancel').onclick = closeModal;
    $('cifSave').onclick = async () => {
      const name = $('cifName').value.trim();
      if (!name) { toast('请填产品名称'); return; }
      const prices = curMode === 'fixed' ? pEditor.collect().filter(o => o.price > 0) : [];
      const salePrices = sEditor.collect().filter(o => o.price > 0);
      if (curMode === 'fixed' && !prices.length) { toast('固定消耗单价至少填一条有效单价'); return; }
      const [sourceType, sourceId] = $('cifSource').value.split(':');
      const data = { id: it?.id || Store.uuid(), projectId: pid, name, mode: curMode, prices, salePrices,
        sourceType: sourceType || 'custom', sourceId: sourceId || '' };
      await Store.pmUpsert('projectItems', data, cfg);
      closeModal(); await renderProject(); toast('消耗产品已保存');
      if (typeof opts.onSaved === 'function') opts.onSaved(data);
    };
  }
  if ($('btnPmAddItem')) $('btnPmAddItem').onclick = () => pmConsumeItemForm();
  if ($('btnPmItemAdd')) $('btnPmItemAdd').onclick = () => pmActiveProjectId && pmProjectForm(pmActiveProjectId);

  // 库存批次明细：点产品查看每一笔入库记录
  async function pmInventoryDetail(productId) {
    const p = (ledger.products || []).find(x => x.id === productId && !x.deleted);
    const batches = (ledger.inventory || []).filter(b => !b.deleted && b.productId === productId)
      .sort((a, b) => String(b.inDate).localeCompare(String(a.inDate)));
    const st = Store.pmStockOf(ledger.inventory, productId);
    const rows = batches.map(b => {
      const pur = (ledger.purchases || []).find(x => x.id === b.purchaseId);
      return `<div class="pm-batch">
        <div class="t">${esc(b.inDate || '—')} · 入库 ${b.inQty} · 剩 ${b.remainQty}</div>
        <div class="s">单位成本 ${yuan(b.unitCost || 0)} · 批次成本 ${yuan((b.inQty || 0) * (b.unitCost || 0))}${pur ? ' · 供应商 ' + esc(pur.supplier || '—') : ''}</div>
      </div>`;
    }).join('');
    openModal(`<h3>入库记录 · ${esc(p?.name || '产品')}</h3>
      <div class="hint">当前库存 ${st.qty} 件 · 加权成本 ${yuan(st.avgCost)} · 共 ${batches.length} 笔入库</div>
      <div style="margin-top:10px">${rows || '<div class="empty">暂无入库记录</div>'}</div>
      <div class="btn-row" style="margin-top:12px"><button class="btn ghost" id="pibClose">关闭</button></div>`);
    $('pibClose').onclick = closeModal;
  }

  // ---- 产品库（v16.0 卡片网格）----
  function renderPmProducts() {
    const kw = ($('pmProductSearch')?.value || '').trim();
    const cat = $('pmProductCatFilter')?.value || '';
    const all = (ledger.products || []).filter(p => !p.deleted);
    const cats = [...new Set(all.map(p => p.category).filter(Boolean))];
    if ($('pmProductCatFilter')) {
      const cur = cat;
      $('pmProductCatFilter').innerHTML = '<option value="">全部分类</option>' + cats.map(c => `<option value="${esc(c)}">${esc(c)}</option>`).join('');
      $('pmProductCatFilter').value = cur;
    }
    // 统计：产品数 / 有库存数 / 库存总成本
    if ($('pmProductStats')) {
      const inStock = all.filter(p => Store.pmStockOf(ledger.inventory, p.id).qty > 0).length;
      const totalCost = all.reduce((s, p) => s + Store.pmStockOf(ledger.inventory, p.id).qty * Store.pmStockOf(ledger.inventory, p.id).avgCost, 0);
      $('pmProductStats').innerHTML = `
        <div><div class="k">产品数</div><div class="v">${all.length}</div></div>
        <div><div class="k">有库存</div><div class="v">${inStock} <small>种</small></div></div>
        <div><div class="k">库存成本</div><div class="v">${yuan(Math.round(totalCost))}</div></div>`;
    }
    let list = all;
    if (kw) list = list.filter(p => (p.name + ' ' + (p.tags || []).join(' ') + ' ' + (p.aliasKeywords || []).join(' ')).indexOf(kw) >= 0);
    if (cat) list = list.filter(p => p.category === cat);
    const prodIco = p => {
      const s = (p.name + ' ' + (p.tags || []).join(' ') + (p.category || '')).toLowerCase();
      if (/手机|数码|电脑|电子|充电/.test(s)) return '📱';
      if (/衣|鞋|包|服饰/.test(s)) return '👕';
      if (/书|教材|资料/.test(s)) return '📚';
      if (/食|零食|饮料|水果/.test(s)) return '🍎';
      if (/卡|充值|会员|credit/i.test(s)) return '💳';
      return '📦';
    };
    $('pmProductList').innerHTML = list.length ? list.map(p => {
      const st = Store.pmStockOf(ledger.inventory, p.id);
      const low = st.qty > 0 && st.qty <= 3;
      return `<div class="pm-prod-card" data-pmprod="${p.id}">
        <div class="pp-head"><span class="pp-ico">${prodIco(p)}</span><span class="pp-name">${esc(p.name)}</span><span class="pp-arrow">›</span></div>
        <div class="pp-tags">${p.category ? '<span class="tag">' + esc(p.category) + '</span>' : ''}${st.qty > 0 ? `<span class="pp-stock ${low ? 'low' : ''}">库存 ${st.qty} ${esc(p.unit || '')}</span>` : '<span class="pp-stock out">无库存</span>'}</div>
        <div class="pp-line"><span>加权成本</span><b>${yuan(st.avgCost)}</b></div>
        <div class="pp-line"><span>参考价</span><b>${p.refCost != null ? yuan(p.refCost) : '—'}</b></div>
        ${p.accountName ? `<div class="pp-acc">🔗 ${esc(p.accountName)}</div>` : ''}
      </div>`;
    }).join('') : '<div class="empty pm-prod-empty">暂无产品，点右上「＋ 添加产品」创建第一个产品</div>';
    $('pmProductList').querySelectorAll('[data-pmprod]').forEach(el => el.onclick = () => pmProductDetail(el.dataset.pmprod));
  }
  // 产品库搜索/筛选即时响应
  ['pmProductSearch', 'pmProductCatFilter'].forEach(id => {
    const el = $(id); if (el) el.addEventListener(el.tagName === 'SELECT' ? 'change' : 'input', renderPmProducts);
  });

  // v14.0 产品明细：点产品看它的全部流水（采购/销售/出库 + 关联账户的充值/收益）
  function pmProductDetail(productId) {
    const p = (ledger.products || []).find(x => x.id === productId && !x.deleted);
    if (!p) return;
    const st = Store.pmStockOf(ledger.inventory, productId);
    const rows = [];
    // 采购流水
    (ledger.purchases || []).filter(x => !x.deleted && x.productId === productId)
      .sort((a, b) => String(b.date).localeCompare(String(a.date)))
      .forEach(x => rows.push({ date: x.date, kind: '采购入库', amount: (x.total || 0) + (x.freight || 0), type: 'expense',
        note: `${x.billNo || (Store.pmPurchaseBillNoOf ? Store.pmPurchaseBillNoOf(ledger, x) : '')} · ${x.qty}件 × 单价${yuan(x.unitCost || 0)} · 运费${yuan(x.freight || 0)} · ${esc(x.supplier || '')}` }));
    // 销售流水（按产品）
    (ledger.sales || []).filter(x => !x.deleted && x.productId === productId)
      .sort((a, b) => String(b.date).localeCompare(String(a.date)))
      .forEach(x => rows.push({ date: x.date, kind: '销售', amount: x.income || 0, type: 'income',
        note: `${x.qty}件 · 成本${yuan(x.cost || 0)} · 利润${yuan(x.profit || 0)}` }));
    // 出库/用途（v20.6 成本已含在采购入库，此处仅作结转留痕，不重复计入累计支出）
    (ledger.usage || []).filter(x => !x.deleted && x.productId === productId && x.usageType !== 'sale')
      .sort((a, b) => String(b.date).localeCompare(String(a.date)))
      .forEach(x => rows.push({ date: x.date, kind: { self_use: '自用', loss: '损耗', transfer_out: '调拨出库' }[x.usageType] || '出库',
        amount: 0, noCharge: true, chargeAmount: x.cost || 0, type: 'expense', note: `${x.qty}件 · 成本 ${yuan(x.cost || 0)} 已含采购，仅结转留痕` }));
    // v14.0 关联账户的充值/收益流水（用户核心诉求：充值/收益要在对应产品明细列出）
    const accName = p.accountName || '';
    const projFlows = accName ? (ledger.records || []).filter(r => !r.deleted && r.sourceModule === 'project_mgmt' &&
      (r.flowKind === 'recharge' || r.flowKind === 'platform_income') && r.accountName === accName) : [];
    projFlows.sort((a, b) => String(b.date).localeCompare(String(a.date)))
      .forEach(r => rows.push({ date: r.date, kind: r.flowKind === 'recharge' ? '充值' : '收益', amount: r.amount || 0,
        type: r.type, note: (r.note || '') + (r.accountName ? ' · ' + r.accountName : '') }));
    rows.sort((a, b) => String(b.date).localeCompare(String(a.date)));
    const totalIn = rows.filter(r => r.type === 'income').reduce((s, r) => s + r.amount, 0);
    const totalOut = rows.filter(r => r.type === 'expense').reduce((s, r) => s + (r.noCharge ? 0 : r.amount), 0);
    const flowHtml = rows.length ? rows.map(r =>
      `<div class="pm-row"><span>${esc(r.date)} · <b>${esc(r.kind)}</b>${r.noCharge ? ' <span class="muted" style="font-size:10px">（留痕·不计费）</span>' : ''}${r.note ? '<br><span class="muted" style="font-size:11px">' + esc(r.note) + '</span>' : ''}</span>
        <span class="${r.type === 'income' ? 'up' : 'down'}">${r.noCharge ? '¥0.00' : (r.type === 'income' ? '+' : '−') + yuan(r.amount)}</span></div>`
    ).join('') : '<div class="empty">暂无流水记录</div>';
    openModal(`<h3>产品明细 · ${esc(p.name)}</h3>
      <div class="pm-stats pm-stats-3">
        <div><div class="k">当前库存</div><div class="v">${st.qty} ${esc(p.unit || '')}</div></div>
        <div><div class="k">累计收入</div><div class="v up">${yuan(totalIn)}</div></div>
        <div><div class="k">累计支出</div><div class="v down">${yuan(totalOut)}</div></div>
      </div>
      ${accName ? `<div class="hint" style="margin-top:8px">🔗 关联账户「${esc(accName)}」：<b>充值与收益流水</b>已并入下方明细。</div>` : `<div class="hint" style="margin-top:8px">未关联账户。想让充值/收益流水并入本产品，请在「编辑产品」里填写关联账户名。</div>`}
      <div style="margin-top:10px">${flowHtml}</div>
      <div class="btn-row" style="margin-top:12px">
        <button class="btn ghost" id="pdtEdit">编辑产品</button>
        <button class="btn ghost" id="pdtClose">关闭</button>
      </div>`);
    $('pdtClose').onclick = closeModal;
    $('pdtEdit').onclick = () => pmProductForm(productId);
  }

  // ---- 项目表单（v12.0：模板 + 功能模块勾选 + 库存来源 + 存为模板） ----
  const PM_FEATURE_KEYS = (Store.ALL_PM_FEATURES || ['flow', 'purchase', 'inventory', 'sale', 'search']).slice();
  const PM_TEMPLATE_PRESETS = {
    recharge: ['flow', 'search'],
    trade: ['purchase', 'inventory', 'sale', 'search'],
    batch: ['purchase', 'inventory', 'sale', 'search']
  };
  // v17.7 新建/编辑项目表单：分区式架构 + 独立样式，避开 .field/.btn 全局样式对复选框的污染
  const PM_FEATURE_META = {
    flow:      { icon: '💵', short: '收支流水',   desc: '充值 / 收益' },
    purchase:  { icon: '🛒', short: '采购入库',   desc: '采购单 / 成本' },
    inventory: { icon: '📦', short: '库存与出库', desc: '自用 / 调拨' },
    sale:      { icon: '🏷️', short: '销售记账',   desc: '销售 / 手续费' },
    search:    { icon: '🔍', short: '多维检索',   desc: '查成本与利润' }
  };
  const PM_TEMPLATE_META = {
    recharge: { icon: '💰', desc: '充值 + 收益流水' },
    trade:    { icon: '🔁', desc: '采购→库存→销售' },
    batch:    { icon: '📦', desc: '批量入库 / 分销' }
  };
  function pmProjectForm(id) {
    const p = id ? (ledger.projects || []).find(x => x.id === id) : null;
    const curF = p ? pmFeatures(p) : [];
    // 功能模块：整块可点的勾选卡片（checkbox 用专用样式，不再被 .field input 撑成 100% 宽）
    const featBoxes = PM_FEATURE_KEYS.map(k => {
      const m = PM_FEATURE_META[k] || { icon: '•', short: PM_FEATURE_LABELS[k] || k, desc: '' };
      const on = curF.includes(k);
      return `<label class="pmf-feat ${on ? 'on' : ''}" data-pmfeatkey="${k}">
        <input type="checkbox" id="pmaf_${k}" ${on ? 'checked' : ''}>
        <span class="pmf-feat-ic">${m.icon}</span>
        <span class="pmf-feat-txt"><b>${esc(m.short)}</b><small>${esc(m.desc)}</small></span>
        <span class="pmf-feat-tick">✓</span></label>`;
    }).join('');
    // 模板卡片：内置 3 个 + 用户保存的自定义模板（仍带 .pm-tpl-chip 供点选绑定）
    const customTpls = (pmCfg().customTemplates || []);
    const chips = Object.entries(PM_TEMPLATE_PRESETS).map(([k, fs]) => {
      const m = PM_TEMPLATE_META[k] || { icon: '📋', desc: '' };
      return `<button type="button" class="pm-tpl-chip pmf-tpl" data-pmtpl="${k}" data-pmfeat="${fs.join(',')}">
        <span class="pmf-tpl-ic">${m.icon}</span>
        <span class="pmf-tpl-name">${{ recharge: '预充值收益', trade: '低买高卖', batch: '批量采购分销' }[k]}</span>
        <span class="pmf-tpl-desc">${esc(m.desc)}</span></button>`;
    }).join('') + customTpls.map(t =>
      `<button type="button" class="pm-tpl-chip pmf-tpl" data-pmtpl="custom" data-pmfeat="${(t.features || []).join(',')}">
        <span class="pmf-tpl-ic">★</span>
        <span class="pmf-tpl-name">${esc(t.name)}</span>
        <span class="pmf-tpl-desc">自定义模板 · ${(t.features || []).length} 项功能</span></button>`
    ).join('');
    // v13.0：库存来源只列出「有采购入库功能」的项目
    const otherProjects = (ledger.projects || []).filter(x => !x.deleted && (!p || x.id !== p.id) && pmFeatures(x).includes('purchase'));
    openModal(`<div class="pmf-wrap">
      <div class="pmf-head">
        <div class="pmf-head-ic">${p ? '✏️' : '📁'}</div>
        <div class="pmf-head-txt"><h3>${p ? '编辑项目' : '新建项目'}</h3>
          <p>${p ? '调整项目信息与功能模块' : '选个模板或勾选功能，专属页面自动生成'}</p></div>
        <button type="button" class="pmf-close" id="pmfClose" aria-label="关闭">×</button>
      </div>
      <div class="pmf-body">
        <section class="pmf-sec">
          <div class="pmf-sec-h"><span class="pmf-step">1</span><b>基础信息</b></div>
          <div class="pmf-field"><label>项目名称</label><input id="pmfName" value="${esc(p?.name || '')}" placeholder="例如：2026 闲鱼数码倒卖"></div>
          <div class="pmf-2col">
            <div class="pmf-field"><label>分类</label><input id="pmfCat" value="${esc(p?.category || '')}" placeholder="副业/爱好/家庭"></div>
            <div class="pmf-field"><label>状态</label><select id="pmfStatus">
              <option value="active" ${(p?.status || 'active') === 'active' ? 'selected' : ''}>进行中</option>
              <option value="done" ${p?.status === 'done' ? 'selected' : ''}>完成</option>
              <option value="paused" ${p?.status === 'paused' ? 'selected' : ''}>暂停</option>
              <option value="archived" ${p?.status === 'archived' ? 'selected' : ''}>归档</option>
            </select></div>
          </div>
        </section>
        ${p ? '' : `<section class="pmf-sec">
          <div class="pmf-sec-h"><span class="pmf-step">2</span><b>从模板快速开始</b><small>可选，选完仍能改</small></div>
          <div class="pmf-tpls">${chips}</div>
        </section>`}
        <section class="pmf-sec">
          <div class="pmf-sec-h"><span class="pmf-step">${p ? '2' : '3'}</span><b>功能模块</b><small id="pmfFeatCount">已选 0 项</small></div>
          <div class="pmf-feats">${featBoxes}</div>
          <details class="pmf-details"><summary>这些功能分别是什么？</summary>
            <div class="hint">收支流水=记充值/录入收益；采购入库/库存出库/销售记账=低买高卖链路；多维检索=按时间/类型查全部成本利润。随时可回来增删，勾选后项目专属页面的看板与快捷操作随之变化。</div>
          </details>
        </section>
        <section class="pmf-sec hidden" id="pmfInvWrap">
          <div class="pmf-sec-h"><span class="pmf-step">＋</span><b>库存来源</b><small>挪用采购项目产品为自用</small></div>
          <div class="pmf-field"><label>共用哪个项目的库存</label><select id="pmfInvSource">
            <option value="">我自己采购入库</option>
            ${otherProjects.map(x => `<option value="${x.id}" ${p?.invSource === x.id ? 'selected' : ''}>挪用「${esc(x.name)}」采购的产品（为本项目自用/销售）</option>`).join('')}
          </select></div>
          <details class="pmf-details"><summary>挪用后成本怎么算？</summary>
            <div class="hint">选择某个采购项目后，本项目出库/自用时可直接使用对方入库的货，<b>无需每笔手填</b>；这部分<b>消耗成本自动划归本项目</b>，对方项目同步生成「调拨出库」留痕。本项目需要另外付费的部分，用快捷操作里的「记充值 / 录入收益 / 录入支出」直接录入，不涉及预付款与采购变动，会同步到账本明细。一次配置长期复用。</div>
          </details>
        </section>
        <section class="pmf-sec">
          <div class="pmf-sec-h"><span class="pmf-step">＋</span><b>引用消耗产品</b><small>默认都不引用</small></div>
          <div class="hint" style="margin-bottom:8px">只有勾选的产品会在本项目录入消耗/销售额时显示并自动匹配单价；不引用则单价、数量自己填写。可到顶部「消耗产品」板块新建与编辑。</div>
          <div id="pmfRefs" class="pmf-refs">${(allItems() || []).map(x => {
            const on = (p?.itemRefs || []).includes(x.id);
            return `<label class="pmf-ref ${on ? 'on' : ''}"><input type="checkbox" data-ref="${x.id}" ${on ? 'checked' : ''}><span>🧾 ${esc(x.name)}</span><span class="pmf-feat-tick">✓</span></label>`;
          }).join('') || '<div class="hint">还没有消耗产品，请到顶部「消耗产品」板块新建</div>'}</div>
        </section>
        <section class="pmf-sec">
          <div class="pmf-sec-h"><span class="pmf-step">＋</span><b>关联预充值平台</b><small>默认不关联</small></div>
          <div class="hint" style="margin-bottom:8px">关联后，这些平台里的<b>记充值 / 录入消耗 / 录入销售额 / 收益</b>会与本项目<b>共享同一份单据</b>：项目「操作流水」里能看到并编辑，任意一侧改动另一侧自动同步。不关联则平台数据只归平台，不进项目。</div>
          <div id="pmfPlatRefs" class="pmf-refs">${rpAccounts().map(a => {
            const on = (p?.platformRefs || []).includes(a.id);
            return `<label class="pmf-ref ${on ? 'on' : ''}"><input type="checkbox" data-platref="${a.id}" ${on ? 'checked' : ''}><span>💳 ${esc(a.platform)}</span><span class="pmf-feat-tick">✓</span></label>`;
          }).join('') || '<div class="hint">还没有预充值平台，请到顶部「预充值平台」板块新建</div>'}</div>
          <label id="pmfInheritWrap" class="pmf-inherit hidden"><input type="checkbox" id="pmfInheritFlows">
            <span>📥 <b>继承所选平台的历史流水</b><small id="pmfInheritInfo"></small></span></label>
        </section>
        <details class="pmf-more"><summary>⚙️ 更多设置 <small>日期 / 预算 / 费率 / 别名 / 备注</small></summary>
          <div class="pmf-more-box">
            <div class="pmf-2col">
              <div class="pmf-field"><label>开始日期</label><input id="pmfStart" type="date" value="${esc(p?.startDate || '')}"></div>
              <div class="pmf-field"><label>结束日期</label><input id="pmfEnd" type="date" value="${esc(p?.endDate || '')}"></div>
            </div>
            <div class="pmf-2col">
              <div class="pmf-field"><label>预算（元）</label><input id="pmfBudget" type="number" step="0.01" value="${p?.budget != null ? (p.budget / 100).toFixed(2) : ''}"></div>
              <div class="pmf-field"><label>手续费率%（留空用全局）</label><input id="pmfRate" type="number" step="0.1" min="0" value="${p?.feeRate != null ? p.feeRate : ''}" placeholder="${pmCfg().xianyuRate != null ? pmCfg().xianyuRate : 1.6}"></div>
            </div>
            <div class="pmf-field"><label>别名/关键字（逗号分隔，供智能录入识别）</label><input id="pmfAlias" value="${esc((p?.aliasKeywords || []).join(','))}" placeholder="闲鱼,二手数码"></div>
            <div class="pmf-field"><label>备注</label><input id="pmfNote" value="${esc(p?.note || '')}"></div>
          </div>
        </details>
        ${p ? '' : `<div class="pmf-save-tpl"><label class="pmf-switch"><input type="checkbox" id="pmfSaveTpl"><span>把这套功能组合保存为模板，以后新建直接用</span></label>
          <div class="pmf-field hidden" id="pmfTplNameWrap"><label>模板名称</label><input id="pmfTplName" placeholder="例如：代购跑腿"></div></div>`}
      </div>
      <div class="pmf-foot">
        ${p ? '<button class="btn ghost pmf-del" id="pmfDel">删除</button>' : ''}
        <button class="btn ghost" id="pmfCancel">取消</button>
        <button class="btn pmf-submit" id="pmfSave">${p ? '保存修改' : '创建项目'}</button>
      </div>
    </div>`);
    const updateFeatUI = () => {
      PM_FEATURE_KEYS.forEach(k => {
        const el = $('pmaf_' + k); if (!el) return;
        const card = el.closest('.pmf-feat'); if (card) card.classList.toggle('on', el.checked);
      });
      const n = PM_FEATURE_KEYS.filter(k => $('pmaf_' + k)?.checked).length;
      if ($('pmfFeatCount')) $('pmfFeatCount').textContent = '已选 ' + n + ' 项';
    };
    const syncInv = () => {
      const need = !!($('pmaf_inventory')?.checked || $('pmaf_sale')?.checked);
      const wrap = $('pmfInvWrap'); if (wrap) wrap.classList.toggle('hidden', !need);
    };
    PM_FEATURE_KEYS.forEach(k => { const el = $('pmaf_' + k); if (el) el.onchange = () => { updateFeatUI(); syncInv(); }; });
    const updateInheritHint = () => {
      const wrap = $('pmfInheritWrap'); if (!wrap) return;
      const checked = Array.from(document.querySelectorAll('#pmfPlatRefs input[data-platref]:checked')).map(x => x.dataset.platref);
      let biz = 0, total = 0; const names = [];
      checked.forEach(id => {
        const st = Store.pmInheritableFlows(ledger, id);
        if (st.total > 0) {
          biz += st.business; total += st.total;
          const a = rpAccounts().find(x => x.id === id);
          if (a) names.push(a.platform);
        }
      });
      if (total > 0) {
        wrap.classList.remove('hidden');
        $('pmfInheritInfo').innerHTML = `「${esc(names.join('、'))}」下有归属已删除项目的 <b>${biz}</b> 条业务流水（含派生明细共 ${total} 条），勾选后一并改归本项目，使平台详情与项目操作流水完全对齐；不改金额与余额。`;
      } else {
        wrap.classList.add('hidden');
      }
      $('pmfInheritFlows').checked = false;
    };
    document.querySelectorAll('#pmfRefs input[data-ref], #pmfPlatRefs input[data-platref]').forEach(el => el.onchange = () => {
      const card = el.closest('.pmf-ref'); if (card) card.classList.toggle('on', el.checked);
      updateInheritHint();
    });
    updateInheritHint();
    syncInv(); updateFeatUI();
    document.querySelectorAll('.pm-tpl-chip').forEach(b => b.onclick = () => {
      const fs = (b.dataset.pmfeat || '').split(',');
      PM_FEATURE_KEYS.forEach(k => { const el = $('pmaf_' + k); if (el) el.checked = fs.includes(k); });
      document.querySelectorAll('.pm-tpl-chip').forEach(x => x.classList.toggle('active', x === b));
      updateFeatUI(); syncInv();
    });
    if ($('pmfClose')) $('pmfClose').onclick = closeModal;
    if ($('pmfSaveTpl')) $('pmfSaveTpl').onchange = () => { $('pmfTplNameWrap').classList.toggle('hidden', !$('pmfSaveTpl').checked); };
    $('pmfCancel').onclick = closeModal;
    if (p) $('pmfDel').onclick = async () => {
      if (!confirm('删除项目「' + p.name + '」？相关单据保留但不再归属该项目。')) return;
      await Store.pmRemove('projects', p.id, cfg); pmActiveProjectId = ''; pmView = 'list'; closeModal(); await renderProject(); toast('已删除');
    };
    $('pmfSave').onclick = async () => {
      const name = $('pmfName').value.trim();
      if (!name) { toast('请填项目名称'); return; }
      const features = PM_FEATURE_KEYS.filter(k => $('pmaf_' + k)?.checked);
      if (!features.length) { toast('至少勾选一个功能模块'); return; }
      // ptype：功能组合与内置模板一致则归入该类型，否则为自定义
      let ptype = 'custom';
      for (const [k, fs] of Object.entries(PM_TEMPLATE_PRESETS)) {
        if (fs.length === features.length && fs.every(x => features.includes(x))) { ptype = k; break; }
      }
      const itemRefs = Array.from(document.querySelectorAll('#pmfRefs input[data-ref]:checked')).map(x => x.dataset.ref);
      const platformRefs = Array.from(document.querySelectorAll('#pmfPlatRefs input[data-platref]:checked')).map(x => x.dataset.platref);
      const data = {
        id: p?.id || Store.uuid(), name, category: $('pmfCat').value.trim(), status: $('pmfStatus').value,
        ptype, features, itemRefs, platformRefs, invSource: $('pmfInvSource')?.value || '',
        feeRate: $('pmfRate').value !== '' ? Math.max(0, parseFloat($('pmfRate').value) || 0) : null,
        startDate: $('pmfStart').value, endDate: $('pmfEnd').value,
        budget: $('pmfBudget').value ? Math.round(parseFloat($('pmfBudget').value) * 100) : null,
        aliasKeywords: $('pmfAlias').value.split(/[,，]/).map(s => s.trim()).filter(Boolean),
        note: $('pmfNote').value.trim()
      };
      await Store.pmUpsert('projects', data, cfg);
      // v20.5 勾选继承历史流水：把关联平台下归属已删项目的单据重挂到本项目
      let inherited = 0;
      if ($('pmfInheritFlows')?.checked) {
        for (const aid of (data.platformRefs || [])) {
          try { const r = await Store.pmInheritOrphanFlows(aid, data.id, cfg); inherited += r.changed; }
          catch (e) { console.warn('继承历史流水跳过', aid, e); }
        }
      }
      // 保存为自定义模板（只对新建）
      if (!p && $('pmfSaveTpl')?.checked && $('pmfTplName')?.value.trim()) {
        const c = pmCfg();
        const tpls = (c.customTemplates || []).slice();
        tpls.push({ id: Store.uuid(), name: $('pmfTplName').value.trim(), features: features.slice() });
        await Store.pmConfig({ customTemplates: tpls }, cfg);
      }
      pmActiveProjectId = data.id; pmView = 'detail'; pmtab = 'board';
      closeModal(); await renderProject();
      toast(inherited > 0 ? `项目已保存，已继承 ${inherited} 条历史流水` : '项目已保存');
    };
  }
  $('btnPmNewProject').onclick = () => pmProjectForm();
  $('btnPmEditProject').onclick = () => pmActiveProjectId && pmProjectForm(pmActiveProjectId);
  $('btnPmBack').onclick = () => { pmView = 'list'; pmActiveProjectId = ''; renderProject(); };
  if ($('btnPmGoProducts')) $('btnPmGoProducts').onclick = () => { pmView = 'products'; pmActiveProjectId = ''; renderProject(); };

  // ---- 产品表单 ----
  function pmProductForm(id) {
    const p = id ? (ledger.products || []).find(x => x.id === id) : null;
    const accts = (ledger.prepaid || []).filter(x => !x.deleted && x.kind === 'account');
    openModal(`<h3>${p ? '编辑产品' : '添加产品'}</h3>
      <div class="field"><label>产品名称</label><input id="pdfName" value="${esc(p?.name || '')}"></div>
      <div class="row"><div class="field"><label>分类</label><input id="pdfCat" value="${esc(p?.category || '')}" placeholder="数码/日用/书籍"></div>
      <div class="field"><label>单位</label><input id="pdfUnit" value="${esc(p?.unit || '')}" placeholder="个/件/斤"></div></div>
      <div class="row"><div class="field"><label>规格/型号</label><input id="pdfSpec" value="${esc(p?.spec || '')}"></div>
      <div class="field"><label>参考成本价（元）</label><input id="pdfRef" type="number" step="0.01" value="${p?.refCost != null ? (p.refCost / 100).toFixed(2) : ''}"></div></div>
      <div class="field"><label>关联账户名（充值/收益流水并入本产品明细）</label>
        <input id="pdfAccount" list="pdfAcctList" value="${esc(p?.accountName || '')}" placeholder="例如：闲鱼小号">
        <datalist id="pdfAcctList">${accts.map(a => `<option value="${esc(a.platform)}">`).join('')}</datalist>
        <div class="hint" style="margin-top:4px">填写与充值/收益时相同的账户名，该账户的充值、收益流水就会显示在「产品明细」里。</div>
      </div>
      <div class="field"><label>默认供应商</label><input id="pdfSupplier" value="${esc(p?.defaultSupplier || '')}"></div>
      <div class="field"><label>固定单价（预充值录入消耗时自动带出，可固定多条，默认用第一条）</label>
        <div id="pdfPriceRows"></div>
        <button type="button" class="btn ghost small" id="pdfAddPrice" style="margin-top:6px">+ 添加一条固定单价</button>
        <div class="hint" style="margin-top:4px">例如「售价 / 批发价 / 零售价」各一条。录入消耗时默认取第一条的金额，可临时改。</div>
      </div>
      <div class="field"><label>别名/关键字（逗号分隔）</label><input id="pdfAlias" value="${esc((p?.aliasKeywords || []).join(','))}"></div>
      <div class="field"><label>标签（逗号分隔）</label><input id="pdfTags" value="${esc((p?.tags || []).join(','))}"></div>
      <div class="btn-row">${p ? '<button class="btn danger" id="pdfDel">删除</button>' : ''}<button class="btn ghost" id="pdfCancel">取消</button><button class="btn" id="pdfSave">保存</button></div>`);
    // v17.5 固定单价多行：渲染 + 增删
    const priceRows = $('pdfPriceRows');
    let draftPrices = (Array.isArray(p?.priceOptions) ? p.priceOptions : []).map(o => ({ label: o.label || '', price: o.price || 0 }));
    const collectPriceRows = () => Array.from(priceRows.querySelectorAll('.pm-price-row')).map(row => ({
      label: row.querySelector('.pp-label').value.trim(),
      price: Math.round(parseFloat(row.querySelector('.pp-price').value || 0) * 100)
    })).filter(o => o.price > 0);
    const renderPriceRows = () => {
      priceRows.innerHTML = draftPrices.map((o, i) =>
        `<div class="pm-price-row" data-i="${i}">
           <input class="pp-label" value="${esc(o.label || '')}" placeholder="名称，如 售价">
           <input class="pp-price" type="number" step="0.01" value="${o.price > 0 ? (o.price / 100).toFixed(2) : ''}" placeholder="单价">
           <button type="button" class="btn ghost small pp-del">×</button>
         </div>`).join('') || '<div class="muted" style="font-size:12px">暂无固定单价，点下方按钮添加</div>';
      priceRows.querySelectorAll('.pp-del').forEach(b => b.onclick = () => {
        draftPrices = collectPriceRows();
        draftPrices.splice(+b.closest('.pm-price-row').dataset.i, 1);
        renderPriceRows();
      });
    };
    renderPriceRows();
    $('pdfAddPrice').onclick = () => { draftPrices = collectPriceRows(); draftPrices.push({ label: '', price: 0 }); renderPriceRows(); };
    $('pdfCancel').onclick = closeModal;
    if (p) $('pdfDel').onclick = async () => {
      if (!confirm('删除产品「' + p.name + '」？历史单据不受影响。')) return;
      await Store.pmRemove('products', p.id, cfg); closeModal(); await renderProject(); toast('已删除');
    };
    $('pdfSave').onclick = async () => {
      const name = $('pdfName').value.trim();
      if (!name) { toast('请填产品名称'); return; }
      const data = {
        id: p?.id || Store.uuid(), name, category: $('pdfCat').value.trim(), unit: $('pdfUnit').value.trim(),
        spec: $('pdfSpec').value.trim(), refCost: $('pdfRef').value ? Math.round(parseFloat($('pdfRef').value) * 100) : null,
        accountName: $('pdfAccount').value.trim(),
        defaultSupplier: $('pdfSupplier').value.trim(),
        priceOptions: collectPriceRows(),
        aliasKeywords: $('pdfAlias').value.split(/[,，]/).map(s => s.trim()).filter(Boolean),
        tags: $('pdfTags').value.split(/[,，]/).map(s => s.trim()).filter(Boolean)
      };
      await Store.pmUpsert('products', data, cfg); closeModal(); await renderProject(); toast('产品已保存');
    };
  }
  $('btnPmAddProduct').onclick = () => pmProductForm();
  $('pmProductSearch').oninput = renderPmProducts;
  $('pmProductCatFilter').onchange = renderPmProducts;

  // ---- 预充值账户 ----
  function renderPmAccounts() {
    if (!$('pmAccountList')) return; // v17.6 账户已移入独立「预充值平台」模块
    const accts = (ledger.prepaid || []).filter(x => !x.deleted && x.kind === 'account');
    $('pmAccountList').innerHTML = accts.length ? accts.map(a => {
      const txns = (ledger.prepaid || []).filter(t => !t.deleted && t.kind === 'txn' && t.accountId === a.id);
      return `<div class="pm-item" data-pmacct="${a.id}"><div class="t">💳 ${esc(a.platform)} ${a.ident ? '· ' + esc(a.ident) : ''}<span class="pm-inv-arrow">›</span></div>
        <div class="s">余额 ${yuan(pmBal(a))} · ${txns.length} 笔流水</div></div>`;
    }).join('') : '<div class="empty">暂无账户。记充值时直接输入账户名即可自动创建</div>';
    $('pmAccountList').querySelectorAll('[data-pmacct]').forEach(el => el.onclick = () => pmAccountDetail(el.dataset.pmacct));
  }
  // v14.0 账户明细：该账户的充值/收益/消费流水 + 关联的总账流水
  function pmAccountDetail(accountId) {
    const a = (ledger.prepaid || []).find(x => x.id === accountId && !x.deleted);
    if (!a) return;
    const txns = (ledger.prepaid || []).filter(t => !t.deleted && t.kind === 'txn' && t.accountId === accountId)
      .sort((x, y) => String(y.date).localeCompare(String(x.date)));
    const typeName = { recharge: '充值', income: '收益到账', consume: '余额消费' };
    const rows = txns.length ? txns.map(t =>
      `<div class="pm-row"><span>${esc(t.date)} · ${typeName[t.type] || t.type}${t.note ? ' · ' + esc(t.note) : ''}</span>
        <span class="up">+${yuan(t.amount || 0)}</span></div>`
    ).join('') : '<div class="empty">暂无流水</div>';
    // 关联的总账流水（按账户名）
    const ledgerFlows = (ledger.records || []).filter(r => !r.deleted && r.accountName === a.platform &&
      (r.flowKind === 'recharge' || r.flowKind === 'platform_income'));
    const flowHtml = ledgerFlows.length ? ledgerFlows.sort((x, y) => String(y.date).localeCompare(String(x.date))).map(r =>
      `<div class="pm-row"><span>${esc(r.date)} · ${r.flowKind === 'recharge' ? '充值' : '收益'} · ${esc(r.note || '')}</span>
        <span class="${r.type === 'income' ? 'up' : 'down'}">${r.type === 'income' ? '+' : '−'}${yuan(r.amount)}</span></div>`
    ).join('') : '<div class="empty">暂无关联总账流水</div>';
    openModal(`<h3>账户明细 · ${esc(a.platform)}</h3>
      <div class="pm-stats" style="grid-template-columns:1fr 1fr">
        <div><div class="k">当前余额</div><div class="v">${yuan(pmBal(a))}</div></div>
        <div><div class="k">流水笔数</div><div class="v">${txns.length}</div></div>
      </div>
      <h4 style="margin:12px 0 4px;font-size:13px">账户流水</h4>${rows}
      <h4 style="margin:12px 0 4px;font-size:13px">关联总账（充值/收益）</h4>${flowHtml}
      <div class="btn-row" style="margin-top:12px"><button class="btn ghost" id="padEdit">编辑账户</button><button class="btn ghost" id="padClose">关闭</button></div>`);
    $('padClose').onclick = closeModal;
    $('padEdit').onclick = () => pmAccountForm(accountId);
  }
  function pmAccountForm(id) {
    const a = id ? (ledger.prepaid || []).find(x => x.id === id) : null;
    const refs = Array.isArray(a?.itemRefs) ? a.itemRefs : [];
    openSubModal(`<h3>${a ? '编辑预充值平台' : '新建预充值平台'}</h3>
      <div class="hint">平台独立于项目，可单独引用消耗产品（<b>默认都不引用</b>）。引用后在本平台录入消耗/销售额时才会显示这些产品并自动匹配单价；不引用则单价、数量自己填写。</div>
      <div class="field"><label>平台名称</label><input id="pafPlatform" value="${esc(a?.platform || '')}" placeholder="闲鱼/批发商"></div>
      <div class="field"><label>账户标识</label><input id="pafIdent" value="${esc(a?.ident || '')}" placeholder="账号/备注"></div>
      <div class="field"><label>当前余额（元，自动计算）</label><input id="pafBal" type="text" readonly value="${a ? yuan2(Store.pmBalanceOf(ledger, a.id)) : '¥0.00'}">
        <div class="hint" style="margin-top:4px">余额 = 记充值金额总额 − 消耗金额，由流水自动算出，无需手填；点平台列表右上「⟳ 自动刷新余额」可一键校准。</div></div>
      <div class="field"><label>关联项目（可选，默认不关联）</label><select id="pafProject"><option value="">不关联（数据仅归平台）</option>
        ${(ledger.projects || []).filter(p => !p.deleted).map(p => `<option value="${p.id}" ${p.id === (a?.projectId || '') ? 'selected' : ''}>${esc(p.name)}</option>`).join('')}
      </select><div class="hint" style="margin-top:4px">关联后本平台的充值/消耗/销售额/收益与该项目共享同一份单据，双向联动；不关联则完全独立。</div>
        <label id="pafInheritWrap" class="pmf-inherit hidden"><input type="checkbox" id="pafInheritFlows">
          <span>📥 <b>继承历史流水到所选项目</b><small id="pafInheritInfo"></small></span></label></div>
      <div class="field"><label>引用消耗产品</label>
        <div class="pm-ref-list">${allItems().map(x =>
          `<label class="pm-ref-item"><input type="checkbox" data-aref="${x.id}" ${refs.includes(x.id) ? 'checked' : ''}> 🧾 ${esc(x.name)}</label>`
        ).join('') || '<span class="muted">还没有消耗产品，请到顶部「消耗产品」板块新建</span>'}</div>
      </div>
      <div class="btn-row">${a ? '<button class="btn danger" id="pafDel">删除</button>' : ''}<button class="btn ghost" id="pafCancel">取消</button><button class="btn" id="pafSave">保存</button></div>`);
    const updatePafInheritHint = () => {
      const wrap = $('pafInheritWrap'); if (!wrap) return;
      const pid = $('pafProject').value;
      const st = a && pid ? Store.pmInheritableFlows(ledger, a.id) : { business: 0, total: 0 };
      if (st.total > 0) {
        wrap.classList.remove('hidden');
        $('pafInheritInfo').innerHTML = `本平台有归属已删除项目的 <b>${st.business}</b> 条业务流水（含派生明细共 ${st.total} 条），勾选后一并改归所选项目，两侧对齐；不改金额与余额。`;
      } else {
        wrap.classList.add('hidden');
      }
      $('pafInheritFlows').checked = false;
    };
    if ($('pafProject')) $('pafProject').onchange = updatePafInheritHint;
    updatePafInheritHint();
    $('pafCancel').onclick = () => pmFormDone();
    if (a) $('pafDel').onclick = async () => {
      if (!confirm('删除平台？相关流水保留但不再归属该平台。')) return;
      await Store.pmRemove('prepaid', a.id, cfg); pmReturnPlatform = ''; await pmFormDone('平台已删除');
    };
    $('pafSave').onclick = async () => {
      const platform = $('pafPlatform').value.trim();
      if (!platform) { toast('请填平台名称'); return; }
      const itemRefs = Array.from(document.querySelectorAll('input[data-aref]:checked')).map(x => x.dataset.aref);
      const targetProjectId = $('pafProject').value || '';
      const saved = await Store.pmUpsert('prepaid', {
        id: a?.id || Store.uuid(), kind: 'account', platform, ident: $('pafIdent').value.trim(),
        balance: a ? Store.pmBalanceOf(ledger, a.id) : 0, itemRefs,
        projectId: targetProjectId
      }, cfg);
      let inherited = 0;
      if (a && targetProjectId && $('pafInheritFlows')?.checked) {
        try { const r = await Store.pmInheritOrphanFlows(saved.id, targetProjectId, cfg); inherited = r.changed; }
        catch (e) { console.warn('继承历史流水跳过', e); }
      }
      await pmFormDone(inherited > 0 ? `平台已保存，已继承 ${inherited} 条历史流水` : '平台已保存');
    };
  }
  if ($('btnPmAddAccount')) $('btnPmAddAccount').onclick = () => pmAccountForm();
  if ($('btnPmAddAccount2')) $('btnPmAddAccount2').onclick = () => pmAccountForm();
  // v20.8 默认收入/支出分类快捷设置弹窗（项目头部、预充值平台头部共用）
  // v21.9 支持直接输入自定义分类 + 自定义分类候选增删；支出默认与收入默认严格分开，互不覆盖
  function pmDefaultCatModal(prefill) {
    const d = Object.assign({}, pmCfg().defaults || {}, prefill || {});
    const custom = pmCfg().customCategories || {};
    const curExp = Array.isArray(custom.expense) ? custom.expense : [];
    const curInc = Array.isArray(custom.income) ? custom.income : [];
    const chips = (kind, list) => list.length
      ? `<div class="pm-custom-chips">${list.map(c => `<span class="pm-custom-chip">${esc(c)}<button type="button" data-cat-del="${kind}" data-cat-name="${esc(c)}" title="仅移除候选，不影响已录入单据">×</button></span>`).join('')}</div>`
      : '<div class="hint" style="margin:4px 0 0">暂无自定义分类，可在上方直接输入新分类名</div>';
    openModal(`<h3>⚙️ 默认收入 / 支出分类设置</h3>
      <div class="hint">各项均可<b>直接输入自定义分类名</b>（下拉候选可点选，输入后自动记住）。<b>支出默认与收入默认互不覆盖</b>：收入默认「兼职」只作用于收入，不会改掉你设的支出默认。只影响以后新建的单据，<b>已录入的历史单据一律不变</b>。</div>
      <div class="field" style="margin-top:10px"><label>记充值 · 默认支出分类</label>${pmCatInput('dcModalRecharge', 'expense', d.rechargeExpenseCategory || '', '留空跟随通用支出默认（' + defCat('expense') + '）')}</div>
      <div class="field"><label>通用默认支出分类（手动记账等）</label>${pmCatInput('dcModalExpense', 'expense', d.expenseCategory || '', '留空默认（其他）')}</div>
      <div class="field"><label>记销售 / 录入销售额 · 默认收入分类</label>${pmCatInput('dcModalSale', 'income', d.saleIncomeCategory || '兼职', '')}</div>
      <div class="field"><label>通用默认收入分类（录入收益等）</label>${pmCatInput('dcModalIncome', 'income', d.incomeCategory || '兼职', '')}</div>
      <div class="pm-custom-cat-box">
        <div class="pm-custom-cat-t">自定义支出分类</div>
        <div class="row"><div class="field" style="margin:0"><input id="dcNewExp" placeholder="输入支出分类名，如：平台充值" autocomplete="off"></div><button type="button" class="btn small" id="dcAddExp" style="flex:0 0 auto;align-self:flex-end">＋ 添加</button></div>
        ${chips('expense', curExp)}
        <div class="pm-custom-cat-t" style="margin-top:10px">自定义收入分类</div>
        <div class="row"><div class="field" style="margin:0"><input id="dcNewInc" placeholder="输入收入分类名，如：平台返利" autocomplete="off"></div><button type="button" class="btn small" id="dcAddInc" style="flex:0 0 auto;align-self:flex-end">＋ 添加</button></div>
        ${chips('income', curInc)}
      </div>
      <div class="btn-row"><button class="btn ghost" id="dcModalCancel">取消</button><button class="btn" id="dcModalSave">保存默认设置</button></div>`);
    const collect = () => ({
      rechargeExpenseCategory: ($('dcModalRecharge')?.value || '').trim(),
      expenseCategory: ($('dcModalExpense')?.value || '').trim(),
      saleIncomeCategory: ($('dcModalSale')?.value || '').trim() || '兼职',
      incomeCategory: ($('dcModalIncome')?.value || '').trim() || '兼职'
    });
    const nextCustomOf = () => {
      const cc = pmCfg().customCategories || {};
      return {
        expense: Array.isArray(cc.expense) ? cc.expense.slice() : [],
        income: Array.isArray(cc.income) ? cc.income.slice() : []
      };
    };
    const apply = async (nextCustom, msg) => {
      ledger.pmConfig = await Store.pmConfig({ defaults: collect(), customCategories: nextCustom }, cfg);
      pmDefaultCatModal(collect());
      if (msg) toast(msg);
      if (Sync.configured(cfg)) triggerSync();
    };
    $('dcModalCancel').onclick = closeModal;
    $('dcAddExp').onclick = async () => {
      const nm = ($('dcNewExp').value || '').trim();
      if (!nm) { toast('请输入支出分类名'); return; }
      if (pmCatOptions('expense').indexOf(nm) >= 0) { toast('该分类已在候选列表中'); return; }
      const nc = nextCustomOf(); nc.expense.push(nm);
      await apply(nc, '已添加自定义支出分类：' + nm);
    };
    $('dcAddInc').onclick = async () => {
      const nm = ($('dcNewInc').value || '').trim();
      if (!nm) { toast('请输入收入分类名'); return; }
      if (pmCatOptions('income').indexOf(nm) >= 0) { toast('该分类已在候选列表中'); return; }
      const nc = nextCustomOf(); nc.income.push(nm);
      await apply(nc, '已添加自定义收入分类：' + nm);
    };
    document.querySelectorAll('[data-cat-del]').forEach(b => b.onclick = async () => {
      const nc = nextCustomOf(), k = b.dataset.catDel, nm = b.dataset.catName;
      nc[k] = nc[k].filter(x => x !== nm);
      await apply(nc, '已移除候选「' + nm + '」（已录入单据不变）');
    });
    $('dcModalSave').onclick = async () => {
      const d1 = collect(), nc = nextCustomOf();
      const expBase = (ledger.categories?.expense || []).map(c => typeof c === 'string' ? c : c.name);
      const incBase = (ledger.categories?.income || []).map(c => typeof c === 'string' ? c : c.name);
      [['expense', d1.rechargeExpenseCategory], ['expense', d1.expenseCategory], ['income', d1.saleIncomeCategory], ['income', d1.incomeCategory]]
        .forEach(([k, nm]) => { if (nm && (k === 'expense' ? expBase : incBase).indexOf(nm) < 0 && nc[k].indexOf(nm) < 0) nc[k].push(nm); });
      ledger.pmConfig = await Store.pmConfig({ defaults: d1, customCategories: nc }, cfg);
      closeModal();
      await renderProject();
      toast('默认分类已保存（下次记充值/记销售自动带出）');
      if (Sync.configured(cfg)) triggerSync();
    };
  }
  if ($('btnPmDefCat')) $('btnPmDefCat').onclick = pmDefaultCatModal;
  if ($('btnPmDefCatTop')) $('btnPmDefCatTop').onclick = pmDefaultCatModal;
  if ($('btnPmRefreshBalances')) $('btnPmRefreshBalances').onclick = async () => {
    const r = await Store.pmRecalcPlatformBalances(cfg);
    ledger = await Store.getLedger();
    await renderProject();
    toast(r.changes.length
      ? '已按「记充值总额 − 消耗金额」自动刷新 ' + r.total + ' 个平台余额（校准 ' + r.changes.length + ' 处）'
      : '已核算 ' + r.total + ' 个平台余额，全部与公式一致');
    if (Sync.configured(cfg)) triggerSync();
  };

  // ---- 采购单 ----
  function pmProductOptions(sel, selected) {
    const list = (ledger.products || []).filter(p => !p.deleted);
    sel.innerHTML = list.map(p => `<option value="${p.id}" ${p.id === selected ? 'selected' : ''}>${esc(p.name)}</option>`).join('') || '<option value="">请先添加产品</option>';
  }
  function pmProjectOptions(sel, selected) {
    const list = (ledger.projects || []).filter(p => !p.deleted);
    sel.innerHTML = '<option value="">不指定项目</option>' + list.map(p => `<option value="${p.id}" ${p.id === selected ? 'selected' : ''}>${esc(p.name)}</option>`).join('');
    if (selected) sel.value = selected;
  }
  function pmAccountOptions(sel, selected) {
    const list = (ledger.prepaid || []).filter(x => !x.deleted && x.kind === 'account');
    sel.innerHTML = list.map(a => `<option value="${a.id}" ${a.id === selected ? 'selected' : ''}>${esc(a.platform)}（余额 ${yuan(pmBal(a))}）</option>`).join('') || '<option value="">无账户</option>';
  }
  function renderPmPurchases() {
    // 详情页只看本项目；列表视图（检索等）看全部
    let list = (ledger.purchases || []).filter(x => !x.deleted);
    if (pmView === 'detail') list = list.filter(x => x.projectId === pmActiveProjectId);
    list = list.sort((a, b) => String(b.date).localeCompare(String(a.date)) || String(a.billNo || '').localeCompare(String(b.billNo || '')));
    // v21.6 孤儿残留提示：历史作废未删干净的采购支出流水，可一键清理（不影响有效采购流水）
    const orphans = Store.pmFindOrphanPurchaseRecords ? Store.pmFindOrphanPurchaseRecords(ledger) : [];
    const orphanBar = orphans.length ? `<div class="card" style="margin-bottom:8px;border:1px solid #f59e0b;background:#fffbeb;padding:9px 11px">
      <div style="font-size:12.5px;color:#92400e;font-weight:600">⚠️ 检测到 ${orphans.length} 笔已作废采购残留的账本支出流水（合计 ${yuan(orphans.reduce((s, r) => s + (r.amount || 0), 0))}）</div>
      <div class="muted" style="font-size:11.5px;margin:3px 0 7px">有效采购单的流水不会被触碰；清理后账本明细与分析页同步扣除这些残留支出。</div>
      <button class="btn small" id="btnCleanOrphanPur" style="width:auto;padding:6px 12px">🧹 一键清理残留流水</button></div>` : '';
    const cardsHtml = list.length ? list.map(p => {
      const prod = (ledger.products || []).find(x => x.id === p.productId && !x.deleted)?.name || '—';
      const pay = p.payType === 'balance' ? '余额' : (p.payType === 'card' ? '银行卡' : '现金');
      const billNo = Store.pmPurchaseBillNoOf ? Store.pmPurchaseBillNoOf(ledger, p) : '';
      const bs = (ledger.inventory || []).filter(b => !b.deleted && b.purchaseId === p.id);
      const inQ = bs.reduce((s, b) => s + (b.inQty || 0), 0), remQ = bs.reduce((s, b) => s + (b.remainQty || 0), 0);
      const stBadge = remQ <= 0 ? '<span class="tag" style="background:#f3f4f6;color:#6b7280">库存已出完</span>'
        : (remQ < p.qty ? `<span class="tag" style="background:#fef3c7;color:#b45309">剩 ${remQ} / 已出 ${inQ - remQ}</span>` : '<span class="tag" style="background:#dcfce7;color:#15803d">库存完整</span>');
      return `<div class="pm-item"><div class="t">🛒 ${esc(prod)} ×${p.qty} · ${yuan(p.total)} ${stBadge}</div>
        <div class="s"><b style="color:var(--primary)">${esc(billNo)}</b> · ${esc(p.date)} · ${pay} · 供应商 ${esc(p.supplier || '—')} · 单位成本 ${yuan(p.unitCost)}${p.note ? ' · ' + esc(p.note) : ''}
          <span class="pm-row-actions"><button data-pmpedit="${p.id}">修改</button><button data-pmpvoid="${p.id}">作废</button></span></div></div>`;
    }).join('') : '<div class="empty">暂无采购单</div>';
    $('pmPurchaseList').innerHTML = orphanBar + cardsHtml;
    if ($('btnCleanOrphanPur')) $('btnCleanOrphanPur').onclick = async () => {
      const r = await Store.pmCleanOrphanPurchaseRecords(cfg);
      ledger = await Store.getLedger();
      await renderProject(); toast(`已清理 ${r.removed} 笔残留支出流水（${yuan(r.amountFen)}）`); triggerSync();
    };
    $('pmPurchaseList').querySelectorAll('[data-pmpedit]').forEach(b => b.onclick = e => { e.stopPropagation(); pmPurchaseEditForm(b.dataset.pmpedit); });
    $('pmPurchaseList').querySelectorAll('[data-pmpvoid]').forEach(b => b.onclick = e => {
      e.stopPropagation(); pmPurchaseVoidModal(b.dataset.pmpvoid);
    });
  }

  // v21.6 采购作废选择弹框：明确展示单号、关联出库/挪用、将删流水与退款，支持勾选连同下游一起作废
  function pmPurchaseVoidModal(id) {
    const pv = Store.pmPurchaseVoidPreview(ledger, id);
    if (!pv) { toast('采购单不存在或已作废'); return; }
    const m = v => yuan(v || 0);
    const dsHtml = pv.downstream.length ? `
      <div class="sp-sub" style="margin:10px 0 6px">关联的出库 / 自用 / 销售单（勾选后先一并作废再删采购单）</div>
      ${pv.exactCount === 0 && pv.usedQty > 0 ? `<div class="hint" style="background:#fffbeb;border-left:3px solid #f59e0b;padding:6px 9px;margin-bottom:6px;color:#92400e">历史单据未记录批次明细，以下为按同产品 / 同项目匹配到的候选单，已默认勾选，请核对是否属于这张采购单：</div>` : ''}
      <div class="ins-del-subopts" style="margin-left:0;max-height:210px;overflow-y:auto">
        ${pv.downstream.map(d => `<label style="align-items:flex-start;padding:5px 6px;border:1px solid var(--border);border-radius:8px">
          <input type="checkbox" class="pvCascade" value="${esc(d.key)}" ${d.selected ? 'checked' : ''} style="margin-top:3px">
          <span style="flex:1">
            <b>${esc(d.date)} · ${d.kind === 'sale' ? '🏷️' : (d.typeLabel === '自用' ? '🏠' : '📤')} ${esc(d.typeLabel)} ×${d.qty} · 成本 ${m(d.cost)}</b>
            ${d.exact ? '<span class="tag" style="background:#dcfce7;color:#15803d;margin-left:4px;display:inline-block;white-space:nowrap">精确关联</span>' : '<span class="tag" style="background:#fef3c7;color:#b45309;margin-left:4px;display:inline-block;white-space:nowrap">候选·请核对</span>'}
            <small style="display:block;color:var(--muted);margin-top:2px">归属项目：${esc(d.projName)}</small>
          </span></label>`).join('')}
      </div>` : '';
    openModal(`<h3>作废采购单 · ${esc(pv.billNo)}</h3>
      <div class="ins-del-box">
        <div class="ins-del-title">${esc(pv.prodName)} ×${pv.purchase.qty} · ${m((pv.purchase.total || 0))}${pv.purchase.freight ? `（另运费 ${m(pv.purchase.freight)}）` : ''}</div>
        <div class="muted" style="font-size:12px">${esc(pv.purchase.date)} · 归属项目：${esc(pv.projName)}</div>
        <ul class="ins-del-list" style="margin-top:8px;margin-bottom:6px">
          <li>本批次库存：剩余 <b>${pv.remainQty}</b> 件未出 / 已扣减差额 <b>${pv.usedQty}</b> 件（原入库 ${pv.inQty}）——作废后本单全部批次移除</li>
          <li>账本采购支出流水：将删除 <b>${pv.recs.length}</b> 笔（合计 <b>${m(pv.recAmountFen)}</b>）</li>
          ${pv.txns.length ? `<li>预充值平台「${esc(pv.payAccName)}」：退回扣款 <b>${m(pv.txnAmountFen)}</b>（${pv.txns.length} 笔余额扣款流水作废，余额自动按公式恢复）</li>` : ''}
        </ul>
      </div>
      ${dsHtml}
      ${pv.usedQty > 0 && (ledger.inventory || []).some(b => !b.deleted && b.productId === pv.purchase.productId && !b.purchaseId && /回退/.test(b.note || '')) ? `<label style="display:flex;align-items:center;gap:6px;margin-top:8px;font-size:12.5px;color:var(--text);cursor:pointer"><input type="checkbox" id="pvCleanOrphanFb" checked><span>同时清理仓库中本产品的历史「无主回退批次」（以往作废出库未退回原批次留下的库存）</span></label>` : ''}
      ${pv.usedQty > 0 ? `<div class="hint" style="margin-top:8px;font-size:12px">即使有部分货物已被使用，也可以作废：勾选的下游单据会先作废回退（清掉对应流水与调拨留痕），随后整批库存与采购支出一起清除，账实保持守恒。</div>` : ''}
      <div class="ins-del-warn">作废会同步到所有设备。若这张单记错了，勾选相关出库/销售一起作废即可清干净。</div>
      <div class="btn-row" style="margin-top:12px;flex-wrap:nowrap">
        <button class="btn ghost" id="btnPvCancel" style="flex:1;width:auto;margin:0">取消</button>
        <button class="btn danger" id="btnPvConfirm" style="flex:2;width:auto;margin:0">确认作废</button>
      </div>`);
    const syncBtn = () => {
      const keys = [...$('modal').querySelectorAll('.pvCascade:checked')].map(el => el.value);
      $('btnPvConfirm').textContent = keys.length ? `连同 ${keys.length} 笔关联单一起作废` : '确认作废本采购单';
    };
    $('modal').querySelectorAll('.pvCascade').forEach(cb => cb.onchange = syncBtn);
    syncBtn();
    $('btnPvCancel').onclick = closeModal;
    $('btnPvConfirm').onclick = async () => {
      const keys = [...$('modal').querySelectorAll('.pvCascade:checked')].map(el => el.value);
      try {
        const r = await Store.pmVoidPurchase(id, cfg, { cascadeKeys: keys, cleanOrphanFallback: !!($('pvCleanOrphanFb') && $('pvCleanOrphanFb').checked) });
        closeModal(); await renderProject();
        toast(`采购单 ${pv.billNo} 已作废` + (r.removedRecords ? `，删除 ${r.removedRecords} 笔支出流水` : '') +
          (r.voidedUsage || r.voidedSales ? `，级联作废 ${r.voidedUsage + r.voidedSales} 笔出库/销售` : '') +
          (r.balanceRestoredFen ? `，平台退回 ${m(r.balanceRestoredFen)}` : ''));
        if (Sync.configured(cfg)) triggerSync();
      } catch (err) { toast(err.message || '作废失败'); }
    };
  }

  // 编辑采购单：批次未消耗可改数量/金额并同步库存与流水；已消耗只允许改供应商/备注/日期
  function pmPurchaseEditForm(id) {
    const p = (ledger.purchases || []).find(x => x.id === id && !x.deleted);
    if (!p) return;
    const batches = (ledger.inventory || []).filter(b => !b.deleted && b.purchaseId === id);
    const locked = batches.some(b => (b.inQty || 0) !== (b.remainQty || 0));
    const billNo = Store.pmPurchaseBillNoOf ? Store.pmPurchaseBillNoOf(ledger, p) : '';
    openModal(`<h3>修改采购单 · ${esc(billNo)}</h3>
      ${locked ? `<div class="hint" style="background:rgba(255,150,0,.1);border-left:3px solid #f90;padding:8px 10px">该批次已被出库/销售消耗，<b>数量与金额锁定</b>（避免库存错乱）；只能改供应商 / 备注 / 日期。如需整张删除重录，可点「作废」并选择连同关联出库/销售一起作废。</div>` : ''}
      <div class="row"><div class="field"><label>数量</label><input id="pueQty" type="number" step="1" min="1" value="${p.qty}" ${locked ? 'disabled' : ''}></div>
      <div class="field"><label>总额（元）</label><input id="pueTotal" type="number" step="0.01" value="${(p.total / 100).toFixed(2)}" ${locked ? 'disabled' : ''}></div></div>
      <div class="row"><div class="field"><label>运费（元）</label><input id="pueFreight" type="number" step="0.01" value="${((p.freight || 0) / 100).toFixed(2)}" ${locked ? 'disabled' : ''}></div>
      <div class="field"><label>日期</label><input id="pueDate" type="date" value="${p.date}"></div></div>
      <div class="field"><label>供应商</label><input id="pueSupplier" value="${esc(p.supplier || '')}"></div>
      <div class="field"><label>备注</label><input id="pueNote" value="${esc(p.note || '')}"></div>
      <div class="btn-row"><button class="btn ghost" id="pueCancel">取消</button><button class="btn" id="pueSave">保存修改</button></div>`);
    $('pueCancel').onclick = closeModal;
    $('pueSave').onclick = async () => {
      const patch = { date: $('pueDate').value, supplier: $('pueSupplier').value.trim(), note: $('pueNote').value.trim() };
      if (!locked) {
        patch.qty = parseInt($('pueQty').value, 10) || 0;
        patch.total = parseFloat($('pueTotal').value) || 0;
        patch.freight = parseFloat($('pueFreight').value) || 0;
        if (patch.qty <= 0) { toast('数量必须大于 0'); return; }
      }
      try { await Store.pmEditPurchase(id, patch, cfg); closeModal(); await renderProject(); toast('采购单已更新'); if (Sync.configured(cfg)) triggerSync(); }
      catch (err) { toast(err.message || '修改失败'); }
    };
  }

  function pmPurchaseForm() {
    const cfgNow = pmCfg();
    const d = cfgNow.defaults || {};
    const proj = pmCurProject();
    const srcName = proj?.invSource ? ((ledger.projects || []).find(x => x.id === proj.invSource && !x.deleted)?.name || '') : '';
    openModal(`<h3>新建采购单</h3>
      ${srcName ? `<div class="hint">本项目已设为共用「${srcName}」的库存：可直接去「销售/出库」卖它入库的货；也可以在这里自行采购入库。</div>` : ''}
      <div class="row"><div class="field"><label>项目</label><select id="pufProject"></select></div>
      <div class="field"><label>产品</label><select id="pufProduct"></select></div></div>
      <div class="hint" id="pufProdInfo" style="margin:2px 0 6px">选择产品后自动带出参考成本（可改）；产品名称/规格/成本在「产品库」里维护，录入一次即可复用。</div>
      <div class="row"><div class="field"><label>数量</label><input id="pufQty" type="number" step="1" min="1" value="1"></div>
      <div class="field"><label>单价（元，买入价可能变动，可改）</label><input id="pufPrice" type="number" step="0.01"></div></div>
      <div class="row"><div class="field"><label>总额（元）</label><input id="pufTotal" type="number" step="0.01" placeholder="留空=单价×数量"></div>
      <div class="field"><label>运费（元，计入成本）</label><input id="pufFreight" type="number" step="0.01" value="0"></div></div>
      <div class="row"><div class="field"><label>供应商</label><input id="pufSupplier" value="${esc(d.supplier || '')}"></div>
      <div class="field"><label>日期</label><input id="pufDate" type="date" value="${today()}"></div></div>
      <div class="row"><div class="field"><label>支付方式</label><select id="pufPayType"><option value="cash">现金</option><option value="card">银行卡</option><option value="balance">平台余额</option></select></div>
      <div class="field" id="pufAccountWrap" style="display:none"><label>扣款账户</label><select id="pufAccount"></select></div></div>
      <div class="field"><label>备注</label><input id="pufNote"></div>
      <div class="btn-row"><button class="btn ghost" id="pufCancel">取消</button><button class="btn" id="pufSave">保存入库</button></div>`);
    pmProjectOptions($('pufProject'), pmActiveProjectId || d.project || '');
    pmProductOptions($('pufProduct'), d.product || '');
    pmAccountOptions($('pufAccount'));
    $('pufPayType').onchange = () => { $('pufAccountWrap').style.display = $('pufPayType').value === 'balance' ? 'block' : 'none'; };
    // 复用产品资料：选中产品自动带出参考成本价作为单价，并显示规格/单位
    $('pufProduct').onchange = () => {
      const prod = (ledger.products || []).find(p => p.id === $('pufProduct').value && !p.deleted);
      if (prod) {
        if (prod.refCost != null) { $('pufPrice').value = (prod.refCost / 100).toFixed(2); delete $('pufTotal').dataset.touched; }
        $('pufProdInfo').innerHTML = `已带出 <b>${esc(prod.name)}</b>${prod.spec ? ' · 规格 ' + esc(prod.spec) : ''}${prod.unit ? ' · 单位 ' + esc(prod.unit) : ''}${prod.refCost != null ? ' · 参考成本 ' + yuan(prod.refCost) : ''}；买入价变动可直接改单价或总额。`;
      } else $('pufProdInfo').textContent = '选择产品后自动带出参考成本（可改）；产品名称/规格/成本在「产品库」里维护，录入一次即可复用。';
      calcTotal();
    };
    const calcTotal = () => {
      const q = parseFloat($('pufQty').value) || 0, p = parseFloat($('pufPrice').value) || 0;
      if (!$('pufTotal').value || $('pufTotal').dataset.touched !== '1') $('pufTotal').value = (q * p).toFixed(2);
    };
    $('pufQty').oninput = calcTotal; $('pufPrice').oninput = calcTotal; $('pufTotal').oninput = () => $('pufTotal').dataset.touched = '1';
    calcTotal();
    $('pufCancel').onclick = closeModal;
    $('pufSave').onclick = async () => {
      const qty = parseInt($('pufQty').value, 10) || 0;
      const total = parseFloat($('pufTotal').value) || 0;
      const freight = parseFloat($('pufFreight').value) || 0;
      if (qty <= 0 || total < 0) { toast('请填写有效数量和金额'); return; }
      const payType = $('pufPayType').value;
      const accountId = payType === 'balance' ? $('pufAccount').value : null;
      // 余额支付校验
      if (payType === 'balance') {
        const acc = (ledger.prepaid || []).find(a => a.id === accountId && !a.deleted);
        if (!acc) { toast('请先添加预充值账户'); return; }
        if (Store.pmBalanceOf(ledger, acc.id) < Math.round(total * 100)) { toast('账户余额不足（需 ' + yuan(Math.round(total * 100)) + '）'); return; }
      }
      // 1) 入库（移动加权平均，运费计入成本）—— Store 层入参为「元」，内部统一转分
      const { purchase: newPur } = await Store.pmPurchaseIn({
        projectId: $('pufProject').value, productId: $('pufProduct').value,
        qty, unitPrice: parseFloat($('pufPrice').value) || 0,
        total, freight,
        supplier: $('pufSupplier').value.trim(), date: $('pufDate').value,
        payType, accountId, note: $('pufNote').value.trim()
      }, cfg);
      // 2) 总账流水：无论现金/银行卡/余额，采购成本都记一笔支出流水
      //    v21.6：sourceId 绑定采购单 ID，作废/修改时精确找到本张单据的流水，绝不串单
      const prod = (ledger.products || []).find(p => p.id === $('pufProduct').value);
      await Store.addRecord({
        type: 'expense', amount: total,
        category: '购物', note: '采购 ' + (prod?.name || '') + ' ×' + qty + (newPur.billNo ? ' [' + newPur.billNo + ']' : '') + (payType === 'balance' ? '（余额支付）' : ''),
        date: $('pufDate').value, sourceModule: 'project_mgmt', sourceType: 'purchase', sourceId: newPur.id,
        projectId: $('pufProject').value || '', flowKind: 'purchase', unitFixed: true
      }, cfg);
      if (payType === 'balance') {
        // 额外扣减余额并记余额流水（成本支出流水已记上面）；绑定 sourceId=purchase.id 供作废精确回退
        const acc = (ledger.prepaid || []).find(a => a.id === accountId);
        await Store.pmUpsert('prepaid', { id: acc.id, kind: 'account', platform: acc.platform, ident: acc.ident, balance: (acc.balance || 0) - Math.round(total * 100) }, cfg);
        await Store.pmUpsert('prepaid', { id: Store.uuid(), kind: 'txn', accountId, type: 'consume', amount: Math.round(total * 100), date: $('pufDate').value,
          sourceId: newPur.id, purchaseId: newPur.id, note: '余额采购 ' + (prod?.name || '') + ' ×' + qty + (newPur.billNo ? ' [' + newPur.billNo + ']' : '') }, cfg);
      }
      // 记住上次选择
      await Store.pmConfig({ lastUsed: Object.assign({}, pmCfg().lastUsed, { product: $('pufProduct').value, supplier: $('pufSupplier').value.trim(), payType }) }, cfg);
      closeModal(); await renderProject(); toast('已入库并记一笔采购支出' + (newPur.billNo ? '（' + newPur.billNo + '）' : '') + (payType === 'balance' ? '（余额已扣）' : ''));
      if (Sync.configured(cfg)) triggerSync();
    };
  }
  $('btnPmAddPurchase').onclick = pmPurchaseForm;
  $('btnPmAddPurchase2').onclick = pmPurchaseForm;

  // ---- v14.0 账户名辅助：按自定义名称找/建预充值账户（免预先添加）----
  async function pmEnsureAccountByName(name, cfg) {
    const nm = (name || '').trim();
    if (!nm) return null;
    const found = (ledger.prepaid || []).find(a => !a.deleted && a.kind === 'account' && a.platform === nm);
    if (found) return found;
    const acc = { id: Store.uuid(), kind: 'account', platform: nm, ident: '', balance: 0 };
    await Store.pmUpsert('prepaid', acc, cfg);
    return acc;
  }

  // ---- 预充值（充值生成总账支出流水）----
  // v17.8 记充值（基于项目）：一次生成 充值记录 + 平台余额流水 + 账本支出流水，三向联动
  function pmRechargeForm(presetPlatformId, opts) {
    opts = opts || {};
    const edit = opts.rechargeId ? (ledger.recharges || []).find(x => x.id === opts.rechargeId && !x.deleted) : null;
    // v20.2 项目侧入口：从项目「记充值」进入时，平台必须锁定到当前项目关联的预充值平台，
    // 杜绝"项目关联了平台B，却充到未关联的平台A"的串台问题。
    const fromProject = !!(opts.projectId && !presetPlatformId);
    const linkedIds = fromProject ? Store.pmLinkedPlatformIds(ledger, opts.projectId) : [];
    let accts = rpAccounts();
    if (fromProject) {
      accts = accts.filter(x => linkedIds.includes(x.id));
      if (!accts.length) { toast('该项目尚未关联预充值平台，请先在「编辑项目」里关联后再充值'); return; }
    }
    if (!accts.length && !edit) { toast('请先到「预充值平台」板块新建平台'); return; }
    const projects = (ledger.projects || []).filter(p => !p.deleted);
    const preset = edit?.accountId || presetPlatformId ||
      (fromProject && linkedIds.length ? linkedIds[0] : '') ||
      (fromProject ? '' : pmCfg().lastUsed?.rpAccount) || '';
    // v17.9 记充值仅归属平台；项目只作为「可选关联」用于双向对账，不再强制归属
    const boundProj = Store.pmLinkedProjectOf(ledger, preset) || '';
    const defProj = fromProject ? opts.projectId : (edit?.projectId || boundProj || '');
    openSubModal(`<h3>${edit ? '编辑充值记录' : '记充值'}</h3>
      <div class="hint">${fromProject
        ? '项目侧充值<b>已锁定到本项目关联的预充值平台</b>，同时生成平台余额流水与账本支出流水，任意一侧改/删都会自动同步另外两侧。若需充到其他平台，请到「预充值平台」板块操作。'
        : '记充值<b>仅归属于所选预充值平台</b>；「关联项目」可选，用于让项目与平台的数据对得上。同时生成平台余额流水与账本支出流水，任意一侧改/删都会自动同步另外两侧。'}</div>
      <div class="field"><label>预充值平台${fromProject ? '（本项目关联）' : ''}</label><select id="prfAccount">
        ${accts.map(x => `<option value="${x.id}" data-proj="${esc(fromProject ? opts.projectId : (x.projectId || ''))}" ${x.id === preset ? 'selected' : ''}>${esc(x.platform)}（余额 ${yuan2(pmBal(x))}）</option>`).join('')}
      </select></div>
      <div class="field"><label>关联项目${fromProject ? '（已锁定当前项目）' : '（可选，不指定则仅归平台）'}</label><select id="prfProject" ${fromProject ? 'disabled' : ''}><option value="">不指定项目</option>
        ${projects.map(p => `<option value="${p.id}" ${p.id === defProj ? 'selected' : ''}>${esc(p.name)}</option>`).join('')}
      </select></div>
      <div class="row"><div class="field"><label>金额（元）</label><input id="prfAmount" type="number" step="0.01" value="${edit ? (edit.amount / 100).toFixed(2) : ''}"></div>
      <div class="field"><label>手续费（元）</label><input id="prfFee" type="number" step="0.01" value="${edit ? (edit.fee || 0) / 100 : 0}"></div></div>
      <div class="field"><label>日期</label><input id="prfDate" type="date" value="${edit?.date || today()}"></div>
      <div class="field"><label>支出分类（可自定义输入，默认「${esc(defCat('recharge'))}」）</label>${pmCatInput('prfCat', 'expense', edit?.category || defCat('recharge'))}</div>
      <label class="pm-switch-row" style="margin:0 0 10px"><input type="checkbox" id="prfDefCat"><span>设为以后记充值的默认支出分类<small>保存后下次自动选中此项，不影响已录入单据</small></span></label>
      <div class="field"><label>备注</label><input id="prfNote" value="${esc(edit?.note || '')}" placeholder="可留空"></div>
      <div class="btn-row"><button class="btn ghost" id="prfCancel">取消</button><button class="btn" id="prfSave">${edit ? '保存修改' : '确认充值'}</button></div>`);
    // 切平台时自动带出该平台关联的项目，保证平台侧与项目侧弹框口径一致（项目侧已锁定，不切换）
    $('prfAccount').onchange = () => {
      if (fromProject) return;
      const opt = $('prfAccount').selectedOptions[0];
      if (opt && opt.dataset.proj) $('prfProject').value = opt.dataset.proj;
    };
    $('prfCancel').onclick = () => pmFormDone();
    $('prfSave').onclick = async () => {
      const amt = parseFloat($('prfAmount').value || 0);
      if (!(amt > 0)) { toast('请填充值金额'); return; }
      const payload = {
        accountId: $('prfAccount').value, projectId: fromProject ? opts.projectId : $('prfProject').value,
        amount: amt, fee: parseFloat($('prfFee').value || 0),
        date: $('prfDate').value, category: ($('prfCat').value || '').trim() || defCat('recharge'), note: $('prfNote').value.trim()
      };
      await pmRememberCat('expense', payload.category);
      if ($('prfDefCat') && $('prfDefCat').checked) {
        ledger.pmConfig = await Store.pmConfig({ defaults: { rechargeExpenseCategory: payload.category, expenseCategory: payload.category } }, cfg);
      }
      if (edit) await Store.pmEditRecharge(edit.id, payload, cfg);
      else await Store.pmAddRecharge(payload, cfg);
      await Store.pmConfig({ lastUsed: Object.assign({}, pmCfg().lastUsed, { rpAccount: payload.accountId, rechargeProject: payload.projectId }) }, cfg);
      await pmFormDone(edit ? '充值记录已更新（余额与明细同步）' : '已充值并记一笔支出流水');
    };
  }
  $('btnPmRecharge').onclick = () => pmRechargeForm('', { projectId: pmActiveProjectId });

  // ---- 库存 + 出库 ----
  function renderPmInventory() {
    const byProduct = {};
    (ledger.inventory || []).filter(b => !b.deleted && b.remainQty > 0).forEach(b => {
      const k = b.productId; byProduct[k] = byProduct[k] || { qty: 0, cost: 0, batches: 0 };
      byProduct[k].qty += b.remainQty; byProduct[k].cost += b.remainQty * (b.unitCost || 0); byProduct[k].batches++;
    });
    $('pmInventoryList').innerHTML = Object.keys(byProduct).length ? Object.entries(byProduct).map(([id, v]) => {
      const name = (ledger.products || []).find(p => p.id === id && !p.deleted)?.name || '已删除产品';
      const avg = v.qty > 0 ? Math.round(v.cost / v.qty) : 0;
      return `<div class="pm-item pm-inv-item" data-pminv="${esc(id)}"><div class="t">${esc(name)} <span class="pm-inv-arrow">›</span></div><div class="s">剩余 ${v.qty} · 加权成本 ${yuan(avg)} · ${v.batches} 笔入库（点击查看）</div></div>`;
    }).join('') : '<div class="empty">暂无库存，先创建采购单</div>';
    $('pmInventoryList').querySelectorAll('[data-pminv]').forEach(el => el.onclick = () => pmInventoryDetail(el.dataset.pminv));
    const usage = (ledger.usage || []).filter(x => !x.deleted && (pmView !== 'detail' || !x.projectId || x.projectId === pmActiveProjectId)).sort((a, b) => String(b.date).localeCompare(String(a.date)));
    $('pmUsageList').innerHTML = usage.length ? usage.map(u => {
      const name = (ledger.products || []).find(p => p.id === u.productId && !p.deleted)?.name || '—';
      const typeName = { self_use: '自用', sale: '销售', loss: '损耗', transfer_out: '调拨出库' }[u.usageType] || u.usageType;
      // v13.0 调拨留痕：来源项目显示「调拨给 B」，使用方显示「来自 A」
      let dir = '';
      if (u.usageType === 'transfer_out') dir = ' → 调拨给「' + pmProjName(u.toProjectId) + '」（成本已划归对方）';
      else if (Array.isArray(u.fromProjectIds) && u.fromProjectIds.length) dir = ' · 来自「' + u.fromProjectIds.map(pmProjName).join('」「') + '」库存';
      // v17.5 手动出库可改/作废；自动调拨留痕不提供（由上游作废时自动处理）
      const actions = u.usageType === 'transfer_out' ? '' :
        `<span class="pm-row-actions"><button data-pmuedit="${u.id}">修改</button><button data-pmuvoid="${u.id}">作废</button></span>`;
      return `<div class="pm-item"><div class="t">${esc(name)} ×${u.qty} · ${typeName}${esc(dir)}</div><div class="s">${esc(u.date)} · 成本 ${yuan(u.cost)}${u.expenseCategory ? ' · 分类 ' + esc(u.expenseCategory) : ''}${actions}</div></div>`;
    }).join('') : '<div class="empty">暂无出库记录</div>';
    $('pmUsageList').querySelectorAll('[data-pmuedit]').forEach(b => b.onclick = e => { e.stopPropagation(); pmUsageEditForm(b.dataset.pmuedit); });
    $('pmUsageList').querySelectorAll('[data-pmuvoid]').forEach(b => b.onclick = async e => {
      e.stopPropagation();
      if (!confirm('作废这条出库？库存将加回，对应自用支出流水将删除。')) return;
      try { await Store.pmVoidUsage(b.dataset.pmuvoid, cfg); await renderProject(); toast('出库已作废，库存已退回'); if (Sync.configured(cfg)) triggerSync(); }
      catch (err) { toast(err.message || '作废失败'); }
    });
  }

  // 编辑出库：只允许改日期/分类/备注，数量与成本锁定（要改请作废后重录）
  function pmUsageEditForm(id) {
    const u = (ledger.usage || []).find(x => x.id === id && !x.deleted);
    if (!u) return;
    const expenseCats = (ledger.categories?.expense || []).map(c => typeof c === 'string' ? c : c.name);
    const name = (ledger.products || []).find(p => p.id === u.productId)?.name || '—';
    openModal(`<h3>修改出库记录</h3>
      <div class="hint">数量与成本锁定（避免库存错乱）；如需修改请作废后重新出库。这里只改日期 / 分类 / 备注。</div>
      <div class="hint">产品：${esc(name)} ×${u.qty} · 用途 ${{ self_use: '自用', sale: '销售出库', loss: '损耗' }[u.usageType] || u.usageType} · 成本 ${yuan(u.cost)}</div>
      <div class="row"><div class="field"><label>日期</label><input id="uueDate" type="date" value="${u.date}"></div>
      <div class="field"><label>支出分类（自用）</label><select id="uueCat"><option value="">不修改</option>${expenseCats.map(c => `<option value="${esc(c)}" ${c === u.expenseCategory ? 'selected' : ''}>${esc(c)}</option>`).join('')}</select></div></div>
      <div class="field"><label>备注</label><input id="uueNote" value="${esc(u.note || '')}"></div>
      <div class="btn-row"><button class="btn ghost" id="uueCancel">取消</button><button class="btn" id="uueSave">保存修改</button></div>`);
    $('uueCancel').onclick = closeModal;
    $('uueSave').onclick = async () => {
      const patch = { date: $('uueDate').value, note: $('uueNote').value.trim() };
      if ($('uueCat').value) patch.expenseCategory = $('uueCat').value;
      try { await Store.pmEditUsage(id, patch, cfg); closeModal(); await renderProject(); toast('出库记录已更新'); if (Sync.configured(cfg)) triggerSync(); }
      catch (err) { toast(err.message || '修改失败'); }
    };
  }

  function pmUsageForm(defaultType) {
    const proj = pmCurProject();
    const crossIds = [...new Set((ledger.inventory || []).filter(b => !b.deleted && b.remainQty > 0 && b.projectId && b.projectId !== pmActiveProjectId).map(b => b.projectId))];
    const prods = (ledger.products || []).filter(p => !p.deleted && Store.pmStockOf(ledger.inventory, p.id).qty > 0);
    if (!prods.length) { toast('暂无可出库库存'); return; }
    const expenseCats = (ledger.categories?.expense || []).map(c => typeof c === 'string' ? c : c.name);
    const srcLabel = p => { // v20.7：按实际库存批次来源标注（不依赖是否配置 invSource）
      const ids = [...new Set((ledger.inventory || []).filter(b => !b.deleted && b.productId === p.id && b.remainQty > 0 && b.projectId && b.projectId !== pmActiveProjectId).map(b => b.projectId))];
      return ids.length ? `（来自「${ids.map(pmProjName).join('」「')}」）` : '';
    };
    openModal(`<h3>出库 / 用途</h3>
      ${crossIds.length ? `<div class="hint">当前库存含其他项目采购的批次（${crossIds.map(pmProjName).join('、')}），出库时成本按批次实际价从对方项目转嫁到本项目，对方项目自动生成「调拨出库」并从其总投入中扣减。</div>` : ''}
      <div class="field"><label>产品</label><select id="uafProduct">${prods.map(p => { const st = Store.pmStockOf(ledger.inventory, p.id); return `<option value="${p.id}">${esc(p.name)}${srcLabel(p)}（库存 ${st.qty}，成本 ${yuan(st.avgCost)}）</option>`; }).join('')}</select></div>
      <div class="row"><div class="field"><label>数量</label><input id="uafQty" type="number" step="1" min="1" value="1"></div>
      <div class="field"><label>用途</label><select id="uafType"><option value="self_use" ${defaultType === 'self_use' ? 'selected' : ''}>自用</option><option value="sale" ${defaultType === 'sale' ? 'selected' : ''}>销售出库</option><option value="loss" ${defaultType === 'loss' ? 'selected' : ''}>损耗</option></select></div></div>
      <div class="field" id="uafCatWrap"><label>支出分类（自用必填）</label><select id="uafCat"><option value="">请选择</option>${expenseCats.map(c => `<option value="${esc(c)}">${esc(c)}</option>`).join('')}</select></div>
      <div class="field"><label>日期</label><input id="uafDate" type="date" value="${today()}"></div>
      <div class="btn-row"><button class="btn ghost" id="uafCancel">取消</button><button class="btn" id="uafSave">确认出库</button></div>`);
    $('uafType').onchange = () => { $('uafCatWrap').style.display = $('uafType').value === 'self_use' ? 'block' : 'none'; };
    $('uafCatWrap').style.display = $('uafType').value === 'self_use' ? 'block' : 'none';
    $('uafCancel').onclick = closeModal;
    $('uafSave').onclick = async () => {
      const productId = $('uafProduct').value, qty = parseInt($('uafQty').value, 10) || 0;
      const usageType = $('uafType').value, category = $('uafCat').value, date = $('uafDate').value;
      if (qty <= 0) { toast('请填数量'); return; }
      const stock = Store.pmStockOf(ledger.inventory, productId);
      if (qty > stock.qty) { toast('库存不足（剩 ' + stock.qty + '）'); return; }
      if (usageType === 'self_use' && !category) { toast('自用必须选择支出分类'); return; }
      // v13.0：传入项目与库存来源，扣减时按批次归属项目留痕（跨项目挪用自动生成调拨记录）
      const res = await Store.pmConsume(productId, qty, cfg, { projectId: pmActiveProjectId || '', invSource: proj?.invSource || '', date });
      const srcIds = (res.parts || []).filter(x => x.projectId && x.projectId !== pmActiveProjectId).map(x => x.projectId);
      const srcNames = srcIds.map(id => '「' + pmProjName(id) + '」').filter(n => n !== '「」');
      const usageId = Store.uuid();
      await Store.pmUpsert('usage', { id: usageId, productId, qty: res.consumed, usageType, expenseCategory: usageType === 'self_use' ? category : null, cost: res.cost, date, projectId: pmActiveProjectId || '', fromProjectIds: srcIds.length ? srcIds : undefined, transferOutIds: (res.transferOutIds && res.transferOutIds.length) ? res.transferOutIds : undefined, allocs: res.allocs || [], unitFixed: true }, cfg);
      // v20.6 自用：成本已在采购入库时计过一次支出，这里只生成一条 0 元不计费留痕流水
      // （保留支出分类、日期与对应成本，便于按分类对账），绝不重复计费。
      if (usageType === 'self_use') {
        const name = (ledger.products || []).find(p => p.id === productId)?.name || '';
        await Store.addRecord({ type: 'expense', amount: 0, noCharge: true, chargeAmount: res.cost, category,
          note: '自用 ' + name + ' ×' + qty + '（成本 ' + yuan(res.cost) + ' 已含在采购支出，此处仅留痕不重复计费）' + (srcNames.length ? ' · 挪用 ' + srcNames.join('、') + ' 库存' : ''),
          date, sourceModule: 'project_mgmt', sourceType: 'self_use', sourceId: usageId, projectId: pmActiveProjectId || '', flowKind: 'self_use', unitFixed: true }, cfg);
      }
      closeModal(); await renderProject();
      toast(usageType === 'self_use' ? '已记自用留痕（分类：' + category + '，成本已含在采购支出，未重复计费）' + (srcNames.length ? '，成本已划归本项目' : '') : '已出库' + (srcNames.length ? '，成本已划归本项目' : ''));
      if (Sync.configured(cfg)) triggerSync();
    };
  }
  $('btnPmAddUsage').onclick = pmUsageForm;
  $('btnPmAddSelfUse').onclick = () => { // v11.0 看板「记自用」按钮（之前漏绑定导致点击无反应）
    // 强制用途为自用并打开出库表单
    pmUsageForm('self_use');
  };

  // ---- 销售单 ----
  function renderPmSales() {
    let list = (ledger.sales || []).filter(x => !x.deleted);
    if (pmView === 'detail') list = list.filter(x => x.projectId === pmActiveProjectId);
    list = list.sort((a, b) => String(b.date).localeCompare(String(a.date)));
    $('pmSaleList').innerHTML = list.length ? list.map(s => {
      const name = (ledger.products || []).find(p => p.id === s.productId && !p.deleted)?.name || '—';
      return `<div class="pm-item" data-pmsale="${s.id}"><div class="t">${esc(name)} ×${s.qty} · 到账 ${yuan(s.income)}</div>
        <div class="s">${esc(s.date)} · 售价 ${yuan(s.price)} · 手续费 ${yuan(s.fee)} · 成本 ${yuan(s.cost)} · 运费 ${yuan(s.freight)} · <b class="${s.profit >= 0 ? 'up' : 'down'}">利润 ${yuan(s.profit)}</b></div></div>`;
    }).join('') : '<div class="empty">暂无销售单</div>';
  }
  function pmSaleForm() {
    const cfgNow = pmCfg();
    const proj = pmCurProject();
    const srcName = proj?.invSource ? ((ledger.projects || []).find(x => x.id === proj.invSource && !x.deleted)?.name || '') : '';
    const prods = (ledger.products || []).filter(p => !p.deleted && Store.pmStockOf(ledger.inventory, p.id).qty > 0);
    if (!prods.length) { toast('暂无有库存的产品，请先采购入库'); return; }
    const srcLabel = p => {
      if (!srcName) return '';
      const fromSrc = (ledger.purchases || []).some(x => !x.deleted && x.projectId === proj.invSource && x.productId === p.id);
      return fromSrc ? `（来自「${srcName}」）` : '';
    };
    openModal(`<h3>记销售</h3>
      ${srcName ? `<div class="hint">本项目共用「${srcName}」的库存，成本按批次实际价自动划归本项目，对方项目自动生成「调拨出库」留痕。</div>` : ''}
      <div class="row"><div class="field"><label>项目</label><select id="safProject"></select></div>
      <div class="field"><label>产品</label><select id="safProduct">${prods.map(p => `<option value="${p.id}">${esc(p.name)}${srcLabel(p)}</option>`).join('')}</select></div></div>
      <div class="row"><div class="field"><label>数量</label><input id="safQty" type="number" step="1" min="1" value="1"></div>
      <div class="field"><label>售价（元/件）</label><input id="safPrice" type="number" step="0.01"></div></div>
      <div class="field"><label>手续费方式</label><select id="safFeeMode">
        <option value="xianyu" ${(cfgNow.defaults?.platform || '闲鱼') === '闲鱼' ? 'selected' : ''}>闲鱼（自动 ${pmRate()}%，售价×数量×费率）</option>
        <option value="manual" ${(cfgNow.defaults?.platform || '') && cfgNow.defaults?.platform !== '闲鱼' ? 'selected' : ''}>其他平台（手动填写手续费）</option>
      </select></div>
      <div class="row"><div class="field"><label>${fLabel('fee')}（元）</label><input id="safFee" type="number" step="0.01" value="0"></div>
      <div class="field"><label>${fLabel('freight')}（元）</label><input id="safFreight" type="number" step="0.01" value="0"></div></div>
      ${fieldOn('sale', 'buyer') ? `<div class="field"><label>${fLabel('buyer')}</label><input id="safBuyer"></div>` : ''}
      <div class="row">${fieldOn('sale', 'platform') ? `<div class="field"><label>${fLabel('platform')}</label><input id="safPlatform" value="${esc(cfgNow.defaults?.platform || '闲鱼')}"></div>` : ''}
      <div class="field"><label>收入分类（可自定义输入，默认「${esc(defCat('sale'))}」）</label>${pmCatInput('safCat', 'income', defCat('sale'))}</div></div>
      <label class="pm-switch-row" style="margin:0 0 8px"><input type="checkbox" id="safDefCat"><span>设为以后记销售的默认收入分类<small>保存后下次自动选中此项，不影响已录入单据</small></span></label>
      <div class="field"><label>日期</label><input id="safDate" type="date" value="${today()}"></div>
      <div class="card" style="margin:8px 0"><div class="pm-calc" id="safCalc">填写金额后自动计算</div></div>
      <div class="btn-row"><button class="btn ghost" id="safCancel">取消</button><button class="btn" id="safSave">保存销售</button></div>`);
    pmProjectOptions($('safProject'), pmActiveProjectId || '');
    const autoFee = () => $('safFeeMode').value === 'xianyu';
    const recalc = () => {
      const qty = parseInt($('safQty').value, 10) || 0;
      const price = parseFloat($('safPrice').value) || 0;
      // 闲鱼：手续费自动 = 售价×数量×费率%；其他平台：手动填写
      let fee = parseFloat($('safFee').value) || 0;
      if (autoFee()) { fee = Math.round(qty * price * pmRate()) / 100; $('safFee').value = fee.toFixed(2); }
      $('safFee').readOnly = autoFee();
      const freight = parseFloat($('safFreight').value) || 0;
      const productId = $('safProduct').value;
      const stock = Store.pmStockOf(ledger.inventory, productId);
      const costPer = stock.avgCost;
      const sales = Math.round(qty * price * 100);
      const costFen = qty * costPer;
      let profit;
      try {
        profit = Math.round(PM.evalFormula(cfgNow.formula || Store.defaultPMConfig().formula, {
          销售额: sales / 100, 手续费: fee, 成本: costFen / 100, 运费: freight, 数量: qty, 售价: price
        }) * 100);
      } catch (e) { profit = 0; }
      $('safCalc').innerHTML = `${autoFee() ? '闲鱼自动手续费 <b>' + pmRate() + '%</b> · ' : ''}销售额 ${yuan(sales)} · 手续费 ${yuan(Math.round(fee * 100))} · 成本 ${yuan(costFen)} · 运费 ${yuan(Math.round(freight * 100))}<br>实际到账 <b>${yuan(sales - Math.round(fee * 100))}</b> · 收益 <b class="${profit >= 0 ? 'up' : 'down'}">${yuan(profit)}</b> · 库存可供 ${stock.qty}`;
      $('safCalc').dataset.preview = JSON.stringify({ sales, fee: Math.round(fee * 100), cost: costFen, freight: Math.round(freight * 100), profit });
    };
    ['safQty', 'safPrice', 'safFee', 'safFreight', 'safProduct', 'safFeeMode'].forEach(id => { const el = $(id); if (el) el.oninput = recalc; if (el) el.onchange = recalc; });
    recalc();
    $('safCancel').onclick = closeModal;
    $('safSave').onclick = async () => {
      const d = JSON.parse($('safCalc').dataset.preview || '{}');
      const qty = parseInt($('safQty').value, 10) || 0;
      if (qty <= 0 || !(d.sales > 0)) { toast('请填有效数量和售价'); return; }
      const productId = $('safProduct').value;
      const stock = Store.pmStockOf(ledger.inventory, productId);
      if (qty > stock.qty) { toast('库存不足（剩 ' + stock.qty + '），请先采购入库'); return; }
      // 扣库存（v13.0：跨项目挪用自动留痕，成本划归本项目）
      const res = await Store.pmConsume(productId, qty, cfg, { projectId: $('safProject').value, invSource: proj?.invSource || '', date: $('safDate').value });
      const srcNames = (res.parts || []).filter(x => x.projectId && x.projectId !== $('safProject').value).map(x => '「' + pmProjName(x.projectId) + '」').filter(n => n !== '「」');
      // 保存销售单（利润按公式算，手续费先扣）
      const saleId = Store.uuid(), saleCat = ($('safCat').value || '').trim() || defCat('sale');
      await Store.pmUpsert('sales', {
        id: saleId, projectId: $('safProject').value, productId, qty,
        price: Math.round((parseFloat($('safPrice').value) || 0) * 100), fee: d.fee, freight: d.freight,
        platform: autoFee() ? '闲鱼' : ($('safPlatform')?.value || cfgNow.defaults?.platform || ''), buyer: $('safBuyer')?.value || '',
        feeMode: $('safFeeMode').value,
        income: d.sales - d.fee, cost: res.cost, profit: d.profit,
        category: saleCat, date: $('safDate').value,
        transferOutIds: (res.transferOutIds && res.transferOutIds.length) ? res.transferOutIds : undefined,
        allocs: res.allocs || [], unitFixed: true
      }, cfg);
      await pmRememberCat('income', saleCat);
      if ($('safDefCat') && $('safDefCat').checked) {
        ledger.pmConfig = await Store.pmConfig({ defaults: { saleIncomeCategory: saleCat, incomeCategory: saleCat } }, cfg);
      }
      // 总账流水：按实际到账净额记收入；成本与利润写入备注，保证"扣成本产利润"可查
      await Store.addRecord({
        type: 'income', amount: (d.sales - d.fee) / 100,
        category: saleCat,
        note: '销售 ' + ((ledger.products || []).find(p => p.id === productId)?.name || '') + ' ×' + qty + ' · 成本' + yuan(d.cost) + ' 利润' + yuan(d.profit) + (srcNames.length ? ' · 挪用 ' + srcNames.join('、') + ' 库存' : ''),
        date: $('safDate').value, sourceModule: 'project_mgmt', sourceType: 'sale', sourceId: saleId,
        projectId: $('safProject').value || '', flowKind: 'sale', unitFixed: true
      }, cfg);
      closeModal(); await renderProject(); toast('销售已记录（净额收入 ' + yuan(d.sales - d.fee) + ' · 利润 ' + yuan(d.profit) + '）'); if (Sync.configured(cfg)) triggerSync();
    };
  }
  $('btnPmAddSale').onclick = pmSaleForm;
  $('btnPmAddSale2').onclick = pmSaleForm;

  // ---- 多维检索 + 汇总统计 + 导出 ----
  const PM_TYPE_NAMES = { purchase: '采购', sale: '销售', self_use: '自用', loss: '损耗', transfer_out: '调拨', recharge: '充值', income: '收益', consume: '消耗（余额）', app_sale: '销售额' };
  function pmSearchRows() {
    const kw = ($('pmSearchText')?.value || '').trim();
    const projs = pmSearchProjs.set, types = pmSearchTypes.set;
    const from = $('pmSearchFrom')?.value || '';
    const to = $('pmSearchTo')?.value || '';
    const minFen = amountBoundFen($('pmSearchAmountMin')?.value), maxFen = amountBoundFen($('pmSearchAmountMax')?.value);
    const prodName = id => (ledger.products || []).find(p => p.id === id && !p.deleted)?.name || '';
    const projName = id => (ledger.projects || []).find(p => p.id === id && !p.deleted)?.name || '';
    const rows = [];
    (ledger.purchases || []).filter(x => !x.deleted).forEach(p => rows.push({
      src: 'purchase', type: 'purchase', date: p.date, project: projName(p.projectId), product: prodName(p.productId),
      qty: p.qty, amount: p.total + (p.freight || 0), note: p.note || p.supplier || '', id: p.id
    }));
    (ledger.sales || []).filter(x => !x.deleted).forEach(s => rows.push({
      src: 'sale', type: 'sale', date: s.date, project: projName(s.projectId), product: prodName(s.productId),
      qty: s.qty, amount: s.income, note: s.platform || '', id: s.id, profit: s.profit
    }));
    (ledger.usage || []).filter(x => !x.deleted).forEach(u => rows.push({
      src: 'usage', type: u.usageType, date: u.date, project: projName(u.projectId), product: prodName(u.productId),
      qty: u.qty, amount: u.cost,
      note: u.usageType === 'transfer_out'
        ? '调拨给「' + projName(u.toProjectId) + '」，成本划归对方'
        : (Array.isArray(u.fromProjectIds) && u.fromProjectIds.length ? '来自「' + u.fromProjectIds.map(projName).join('」「') + '」库存' : (u.expenseCategory || '')),
      id: u.id
    }));
    // v18.0 消耗/销售额权威实体纳入检索；prepaid 的 consume 流水不再重复列入（同一笔只显示一条）
    (ledger.prepaid || []).filter(x => !x.deleted && x.kind === 'txn' && x.type === 'recharge').forEach(t => rows.push({
      src: 'prepaid', type: 'recharge', date: t.date, project: '', product: '',
      qty: '', amount: t.amount, note: t.note || '', id: t.id
    }));
    (ledger.appConsumes || []).filter(x => !x.deleted).forEach(c => rows.push({
      src: 'app_consume', type: 'consume', date: c.date, project: projName(c.projectId), product: c.productName || '',
      qty: c.qty, amount: c.amount, note: c.note || '', accountName: c.platformName || '', id: c.id
    }));
    (ledger.appSales || []).filter(x => !x.deleted).forEach(s => rows.push({
      src: 'app_sale', type: 'app_sale', date: s.date, project: projName(s.projectId), product: s.productName || '',
      qty: s.qty, amount: s.amount, note: s.note || '', accountName: s.platformName || '', id: s.id
    }));
    // v11.0：带 flowKind 的总账流水也纳入检索（预充值/平台收益/采购/销售/自用），供按项目查收支
    (ledger.records || []).filter(r => !r.deleted && (r.flowKind === 'recharge' || r.flowKind === 'platform_income')).forEach(r => {
      rows.push({
        src: 'record', type: r.flowKind === 'recharge' ? 'recharge' : 'income', date: r.date,
        project: projName(r.projectId), product: '', qty: '',
        amount: r.amount, note: r.note || '', accountName: r.accountName || '', id: r.id
      });
    });
    return rows.filter(r => {
      if (types.size && !types.has(r.type)) return false;
      if (projs.size && !projs.has(r.project)) return false;
      if (from && String(r.date) < from) return false;
      if (to && String(r.date) > to) return false;
      if (!inAmountRange(r.amount || 0, minFen, maxFen)) return false;
      if (kw) {
        const yuanVal = (r.amount || 0) / 100;
        const hay = [r.product, r.project, r.note, r.id, r.accountName, PM_TYPE_NAMES[r.type] || r.type,
          yuanVal.toFixed(2), String(yuanVal)].join(' ').toLowerCase();
        if (hay.indexOf(kw) < 0) return false;
      }
      return true;
    }).sort((a, b) => String(b.date).localeCompare(String(a.date)));
  }
  // v15.0 汇总统计：基于当前检索结果，口径与看板一致（充值优先取总账流水，避免重复计）
  function pmSearchSummary(rows) {
    const sum = (arr, k) => arr.reduce((s, r) => s + (r[k] || 0), 0);
    const purchase = rows.filter(r => r.src === 'purchase');
    const sale = rows.filter(r => r.src === 'sale');
    const selfUse = rows.filter(r => r.type === 'self_use' && r.src === 'usage');
    const loss = rows.filter(r => r.type === 'loss' && r.src === 'usage');
    const transfer = rows.filter(r => r.type === 'transfer_out');
    const income = rows.filter(r => r.type === 'income');
    const rechargeTotal = sum(rows.filter(r => r.type === 'recharge' && r.src === 'record'), 'amount')
      || sum(rows.filter(r => r.type === 'recharge' && r.src === 'prepaid'), 'amount');
    const invest = sum(purchase, 'amount');
    const salesIncome = sum(sale, 'amount');
    const grossProfit = sum(sale, 'profit');
    const usageCost = sum(selfUse, 'amount') + sum(loss, 'amount');
    const incomeTotal = sum(income, 'amount');
    // v18.0 平台口径：销售额与消耗额来自权威实体，消耗只扣平台余额、不进支出、不二次计费
    // v20.6 自用/损耗成本已含在采购投入里，仅单列参考、不重复扣减净额
    const appSaleTotal = sum(rows.filter(r => r.src === 'app_sale'), 'amount');
    const consumeTotal = sum(rows.filter(r => r.src === 'app_consume'), 'amount');
    const platformIncome = appSaleTotal - consumeTotal;
    const net = (salesIncome + incomeTotal + appSaleTotal) - (invest + rechargeTotal);
    const cells = [
      { k: '记录条数', v: rows.length + ' 条' },
      { k: '采购投入', v: yuan(invest), cls: 'down' },
      { k: '销售收入', v: yuan(salesIncome) },
      { k: '销售毛利', v: yuan(grossProfit), cls: grossProfit >= 0 ? 'up' : 'down' },
      { k: '毛利率', v: (salesIncome > 0 ? Math.round(grossProfit / salesIncome * 100) : 0) + '%' },
      { k: '自用/损耗成本（已含采购，不重复）', v: yuan(usageCost), cls: 'down' },
      { k: '累计充值', v: yuan(rechargeTotal), cls: 'down' },
      { k: '累计收益', v: yuan(incomeTotal), cls: 'up' },
      { k: '销售额（平台）', v: yuan(appSaleTotal), cls: 'up' },
      { k: '消耗额（余额，不计费）', v: yuan(consumeTotal), cls: 'down' },
      { k: '收益合计（销售额−消耗额）', v: yuan(platformIncome), cls: platformIncome >= 0 ? 'up' : 'down' },
      { k: '净额（收入−支出）', v: yuan(net), cls: net >= 0 ? 'up' : 'down' }
    ];
    if (transfer.length) cells.push({ k: '跨项目成本转嫁（内部结转，不重复计费）', v: transfer.length + ' 笔 · ' + yuan(sum(transfer, 'amount')) });
    return cells;
  }
  function renderPmSearch() {
    const rows = pmSearchRows();
    const cells = pmSearchSummary(rows);
    const scopeName = pmSearchProjs.set.size ? [...pmSearchProjs.set].join('、') : '全部项目';
    if ($('pmSearchScope')) $('pmSearchScope').textContent = '范围：' + scopeName;
    if ($('pmSearchStatScope')) $('pmSearchStatScope').textContent = rows.length + ' 条记录 · ' + scopeName;
    if ($('pmSearchCount')) $('pmSearchCount').textContent = '共 ' + rows.length + ' 条';
    if ($('pmSearchStats')) $('pmSearchStats').innerHTML = `<div class="pm-stats">${cells.map(c => `<div><div class="k">${c.k}</div><div class="v ${c.cls || ''}">${c.v}</div></div>`).join('')}</div>`;
    const typeCls = { purchase: 'tt-buy', sale: 'tt-sell', self_use: 'tt-use', loss: 'tt-loss', transfer_out: 'tt-transfer', recharge: 'tt-recharge', income: 'tt-income', consume: 'tt-consume', app_sale: 'tt-income' };
    const plus = r => r.type === 'income' || r.type === 'sale' || r.type === 'app_sale';
    $('pmSearchResult').innerHTML = rows.length ? rows.map(r =>
      `<div class="pm-row pm-srow"><span><span class="pm-type-tag ${typeCls[r.type] || ''}">${PM_TYPE_NAMES[r.type] || r.type}</span>${r.project ? '<span class="pm-proj-tag">' + esc(r.project) + '</span>' : ''}${r.note ? '<span class="pm-snote">' + esc(r.note) + '</span>' : ''}<br><span class="muted" style="font-size:11px">${esc(r.date)}${r.product ? ' · ' + esc(r.product) : ''}${r.accountName ? ' · ' + esc(r.accountName) : ''}</span></span>
       <span class="${plus(r) ? 'up' : 'down'}" style="font-weight:700;white-space:nowrap">${plus(r) ? '+' : '−'}${yuan(r.amount)}${r.profit != null ? '<br><small>利润 <b class="' + (r.profit >= 0 ? 'up' : 'down') + '">' + yuan(r.profit) + '</b></small>' : ''}</span></div>`
    ).join('') : '<div class="empty">无匹配结果，试试调整筛选条件</div>';
  }
  $('btnPmSearch').onclick = renderPmSearch;
  $('btnPmSearchReset').onclick = () => {
    ['pmSearchText', 'pmSearchAmountMin', 'pmSearchAmountMax'].forEach(id => { if ($(id)) $(id).value = ''; });
    pmSearchProjs.set.clear(); pmSearchProjs.paint();
    pmSearchTypes.set.clear(); pmSearchTypes.paint();
    // v23.0 默认本月
    const r = pmQuickDateRange('month');
    if ($('pmSearchFrom')) $('pmSearchFrom').value = r.from;
    if ($('pmSearchTo')) $('pmSearchTo').value = r.to;
    document.querySelectorAll('.pm-date-quick[data-range-for="search"] button[data-range]').forEach(b =>
      b.classList.toggle('active', b.dataset.range === 'month'));
    renderPmSearch();
  };
  // v15.0 筛选条件变化即刷新统计与结果（无需每次点查询）
  ['pmSearchText', 'pmSearchAmountMin', 'pmSearchAmountMax', 'pmSearchFrom', 'pmSearchTo'].forEach(id => {
    const el = $(id); if (!el) return;
    el.addEventListener(el.type === 'date' ? 'change' : 'input', renderPmSearch);
  });

  // ============ v18.1 时间快捷筛选：当月 / 上月 / 近三月(按自然月) / 本年度 / 全部 ============
  // 近三月=含本月在内往前推 3 个自然月（本月1号往前数到第三个月的1号）；全部=清空、不过滤（默认）
  function pmQuickDateRange(kind) {
    const now = new Date();
    const y = now.getFullYear(), m = now.getMonth(); // m: 0-11
    const pad = n => String(n).padStart(2, '0');
    const ymd = (yy, mm, dd) => yy + '-' + pad(mm + 1) + '-' + pad(dd);
    const daysIn = (yy, mm) => new Date(yy, mm + 1, 0).getDate();
    if (kind === 'month') return { from: ymd(y, m, 1), to: ymd(y, m, daysIn(y, m)) };
    if (kind === 'lastmonth') {
      let ly = y, lm = m - 1; if (lm < 0) { lm = 11; ly--; }
      return { from: ymd(ly, lm, 1), to: ymd(ly, lm, daysIn(ly, lm)) };
    }
    if (kind === 'quarter') {
      let sy = y, sm = m - 2; if (sm < 0) { sm += 12; sy--; }
      return { from: ymd(sy, sm, 1), to: ymd(y, m, daysIn(y, m)) };
    }
    if (kind === 'year') return { from: ymd(y, 0, 1), to: ymd(y, 11, 31) };
    return { from: '', to: '' }; // all
  }
  (function initPmDateQuick() {
    const CFG = {
      flow:   { from: 'pmFlowFrom',   to: 'pmFlowTo',   render: () => renderPmFlows() },
      ops:    { from: 'pmOpsFrom',    to: 'pmOpsTo',    render: () => renderPmOps() },
      search: { from: 'pmSearchFrom', to: 'pmSearchTo', render: () => renderPmSearch() }
    };
    document.querySelectorAll('.pm-date-quick').forEach(box => {
      const cfg = CFG[box.dataset.rangeFor]; if (!cfg) return;
      box.querySelectorAll('button[data-range]').forEach(btn => {
        btn.onclick = () => {
          const r = pmQuickDateRange(btn.dataset.range);
          const f = $(cfg.from), t = $(cfg.to);
          if (f) f.value = r.from;
          if (t) t.value = r.to;
          box.querySelectorAll('button[data-range]').forEach(b => b.classList.toggle('active', b === btn));
          cfg.render();
        };
      });
      // v23.0 所有快捷筛选默认本月
      const r0 = pmQuickDateRange('month');
      if ($(cfg.from)) $(cfg.from).value = r0.from;
      if ($(cfg.to)) $(cfg.to).value = r0.to;
      box.querySelectorAll('button[data-range]').forEach(b => b.classList.toggle('active', b.dataset.range === 'month'));
    });
  })();
  $('btnPmExportCsv').onclick = async () => {
    const rows = pmSearchRows();
    if (!rows.length) { toast('无数据可导出'); return; }
    const head = ['日期', '类型', '项目', '产品', '数量', '金额(元)', '利润(元)', '备注', '单号'];
    const csv = [head.join(',')].concat(rows.map(r => [r.date, PM_TYPE_NAMES[r.type] || r.type, r.project, r.product, r.qty, (r.amount / 100).toFixed(2), r.profit != null ? (r.profit / 100).toFixed(2) : '', r.note, r.id].map(v => '"' + String(v == null ? '' : v).replace(/"/g, '""') + '"').join(','))).join('\r\n');
    await exportJsonFile('\ufeff' + csv, '项目管理检索结果.csv', 'CSV 已导出', true);
  };

  // ---- 自定义设置 ----
  function renderPmConfig() {
    const c = pmCfg();
    if ($('pmVarHelp')) $('pmVarHelp').textContent = (PM.VAR_HELP || []).map(v => '{' + v + '}').join(' ');
    if ($('pmFormula')) $('pmFormula').value = c.formula || Store.defaultPMConfig().formula;
    if ($('pmFreightInCost')) $('pmFreightInCost').checked = c.freightInCost !== false;
    if ($('pmXianyuRate')) $('pmXianyuRate').value = (typeof c.xianyuRate === 'number' ? c.xianyuRate : 1.6);
    if ($('pmDefPlatform')) $('pmDefPlatform').value = c.defaults?.platform || '';
    // v21.9 默认分类可输入自定义（账本分类 + 平台自定义分类作候选）
    const fillDefInput = (id, kind, val, placeholder) => {
      const el = $(id); if (!el) return;
      const pool = pmCatOptions(kind).slice();
      if (val && pool.indexOf(val) < 0) pool.unshift(val);
      el.value = val || '';
      el.placeholder = placeholder || '选择或输入自定义分类';
      const dl = $('dl_' + id);
      if (dl) dl.innerHTML = pool.map(o => `<option value="${esc(o)}"></option>`).join('');
    };
    const d0 = c.defaults || {};
    fillDefInput('pmDefRechargeCat', 'expense', d0.rechargeExpenseCategory || '', '留空跟随通用支出默认');
    fillDefInput('pmDefSaleCat', 'income', d0.saleIncomeCategory || '兼职', '');
    fillDefInput('pmDefExpenseCat', 'expense', d0.expenseCategory || '', '留空默认（其他）');
    fillDefInput('pmDefIncomeCat', 'income', d0.incomeCategory || '兼职', '');
    const pdProj = $('pmDefProject');
    if (pdProj) {
      pdProj.innerHTML = '<option value="">默认项目</option>' + (ledger.projects || []).filter(p => !p.deleted).map(p => `<option value="${p.id}">${esc(p.name)}</option>`).join('');
      pdProj.value = d0.project || '';
    }
    setSeg('pmThemeSeg', c.theme || 'light');
    setSeg('pmFontSeg', c.fontSize || 'normal');
    // 字段显示与别名
    const wrap = $('pmFieldConfig');
    if (wrap) {
      wrap.innerHTML = Object.keys(PM_FIELD_LABELS).map(k =>
        `<div class="pm-field-row"><label><input type="checkbox" data-pmfield-vis="${k}" ${fieldOn('sale', k) ? 'checked' : ''}> ${PM_FIELD_LABELS[k]}</label>
         <input type="text" data-pmfield-alias="${k}" value="${esc((c.fieldAliases || {})[k] || '')}" placeholder="别名"></div>`
      ).join('');
    }
    checkFormula();
  }
  function checkFormula() {
    const r = PM.validateFormula($('pmFormula')?.value || '');
    const el = $('pmFormulaCheck');
    if (!el) return;
    el.className = 'status-line ' + (r.ok ? 'ok' : 'error');
    el.innerHTML = '<span class="dot"></span><span>' + esc(r.ok ? ('公式合法 · 变量：' + (r.vars || []).join('、')) : ('公式错误：' + r.error)) + '</span>';
  }
  if ($('pmFormula')) $('pmFormula').oninput = checkFormula;
  $('btnPmSaveFormula').onclick = async () => {
    const f = $('pmFormula').value.trim();
    const r = PM.validateFormula(f);
    if (!r.ok) { toast('公式不合法：' + r.error); return; }
    const rate = parseFloat($('pmXianyuRate')?.value);
    if (isNaN(rate) || rate < 0) { toast('手续费率需为不小于 0 的数字'); return; }
    ledger.pmConfig = await Store.pmConfig({ formula: f, freightInCost: $('pmFreightInCost').checked, xianyuRate: rate }, cfg);
    await renderProject(); toast('公式与闲鱼费率已保存（只影响新单据）');
  };
  $('btnPmSaveDefaults').onclick = async () => {
    const d1 = {
      platform: $('pmDefPlatform').value.trim(),
      rechargeExpenseCategory: $('pmDefRechargeCat') ? $('pmDefRechargeCat').value.trim() : '',
      saleIncomeCategory: $('pmDefSaleCat') ? ($('pmDefSaleCat').value.trim() || '兼职') : '兼职',
      expenseCategory: $('pmDefExpenseCat').value.trim(),
      incomeCategory: $('pmDefIncomeCat').value.trim() || '兼职', project: $('pmDefProject').value
    };
    const cc = pmCfg().customCategories || {};
    const nc = { expense: Array.isArray(cc.expense) ? cc.expense.slice() : [], income: Array.isArray(cc.income) ? cc.income.slice() : [] };
    const expBase = (ledger.categories?.expense || []).map(c => typeof c === 'string' ? c : c.name);
    const incBase = (ledger.categories?.income || []).map(c => typeof c === 'string' ? c : c.name);
    [['expense', d1.rechargeExpenseCategory], ['expense', d1.expenseCategory], ['income', d1.saleIncomeCategory], ['income', d1.incomeCategory]]
      .forEach(([k, nm]) => { if (nm && (k === 'expense' ? expBase : incBase).indexOf(nm) < 0 && nc[k].indexOf(nm) < 0) nc[k].push(nm); });
    ledger.pmConfig = await Store.pmConfig({ defaults: d1, customCategories: nc }, cfg);
    renderPmConfig();
    toast('默认值已保存（自定义分类已记住）');
    if (Sync.configured(cfg)) triggerSync();
  };
  $('btnPmSaveFields').onclick = async () => {
    const vis = {}, alias = {};
    document.querySelectorAll('[data-pmfield-vis]').forEach(el => { vis[el.dataset.pmfieldVis] = el.checked; });
    document.querySelectorAll('[data-pmfield-alias]').forEach(el => { if (el.value.trim()) alias[el.dataset.pmfieldAlias] = el.value.trim(); });
    const c = pmCfg();
    ledger.pmConfig = await Store.pmConfig({ fieldVisibility: Object.assign({}, c.fieldVisibility, { sale: vis }), fieldAliases: alias }, cfg);
    toast('字段设置已保存');
  };
  // v15.0 分段按钮辅助
  function setSeg(id, val) {
    const seg = $(id); if (!seg) return;
    seg.querySelectorAll('button').forEach(b => b.classList.toggle('active', b.dataset.val === val));
  }
  function segVal(id) {
    const seg = $(id); if (!seg) return '';
    const b = seg.querySelector('button.active'); return b ? b.dataset.val : '';
  }
  ['pmThemeSeg', 'pmFontSeg'].forEach(id => {
    const seg = $(id); if (!seg) return;
    seg.querySelectorAll('button').forEach(b => b.onclick = () => setSeg(id, b.dataset.val));
  });
  $('btnPmSaveTheme').onclick = async () => {
    ledger.pmConfig = await Store.pmConfig({ theme: segVal('pmThemeSeg') || 'light', fontSize: segVal('pmFontSeg') || 'normal' }, cfg);
    applyPmTheme(); toast('外观已保存');
  };
  function applyPmTheme() {
    const c = pmCfg();
    document.body.classList.toggle('pm-dark', c.theme === 'dark');
    document.body.classList.toggle('pm-large', c.fontSize === 'large');
  }

  function fillPmSelects() {
    const projSel = $('pmDefProject');
    if (projSel) {
      const cur = projSel.value;
      projSel.innerHTML = '<option value="">默认项目</option>' + (ledger.projects || []).filter(p => !p.deleted).map(p => `<option value="${p.id}">${esc(p.name)}</option>`).join('');
      projSel.value = cur;
    }
    const pBox = $('pmSearchProjectChips');
    if (pBox) {
      const names = (ledger.projects || []).filter(p => !p.deleted).map(p => p.name);
      [...pmSearchProjs.set].forEach(n => { if (!names.includes(n)) pmSearchProjs.set.delete(n); });
      pBox.innerHTML = names.map(n => `<button type="button" data-val="${esc(n)}">${esc(n)}</button>`).join('');
      pmSearchProjs.paint();
    }
    pmSearchTypes.paint();
    applyPmTheme();
  }

  // ---------- 启动 ----------
  (async function init() {
    syncTopbarHeight(); // v23.0 顶栏固定后同步高度，避免遮挡内容
    cfg = await Store.getConfig();
    ledger = await Store.getLedger();
    activeBook = await Store.getActiveBook();
    $('date').value = today();
    // v23.0 筛选条件默认本月：明细页日期初始化为本月，时间快捷按钮指向本月
    const [initFrom, initTo] = rangeBounds('month');
    if ($('filterFrom')) $('filterFrom').value = initFrom;
    if ($('filterTo')) $('filterTo').value = initTo;
    document.querySelectorAll('#rangeSeg button').forEach(b => b.classList.toggle('active', b.dataset.range === 'month'));
    fillPmSelects();
    refreshHeader();
    renderEmptyBookGuide();
    renderCategories(); renderAccountOptions(); renderPaymentMethods();
    bindInstallmentEvents(); // v19.0 资产负债模块事件（一次绑定）
    // v20.1 到期自动入账：启动即为历史/新增贷款补齐负债科目，并把已到账期的分期自动写入账本明细。
    // 幂等（sourceType=installment+sourceId+period 去重），只补已到还款日的期数，不影响已录数据。
    try {
      await Store.ensureInstallmentLiabilities(cfg);
      // v22.0 幂等补齐历史分期的按日期利率段与存钱计划每月固定支出（不覆盖手填金额、不改已录数据）
      if (Store.syncAllLoanFixedExpenses) await Store.syncAllLoanFixedExpenses(cfg);
      const _loans = (await Store.getLedger()).installments.filter(x => !x.deleted);
      let _added = 0;
      for (const _ln of _loans) { const _r = await Store.syncInstallmentRecords(_ln.id, cfg); _added += _r.added; }
      if (_added) { ledger = await Store.getLedger(); }
    } catch (e) { console.warn('分期到期自动入账跳过', e); }
    // v20.2 历史错配充值自动迁回：把「项目侧充值却进了未关联平台」的记录迁回项目关联平台，
    // 保持余额守恒；启动即执行一次（幂等），有迁回/跳过时提示用户。
    try {
      const _rep = await Store.pmRepairMislinkedRecharges(cfg);
      if (_rep.moved.length) {
        ledger = await Store.getLedger();
        toast('已自动修正 ' + _rep.moved.length + ' 笔错配充值到项目关联平台（余额已守恒迁回）');
        if (Sync.configured(cfg)) setTimeout(() => triggerSync(), 800);
      }
      if (_rep.skipped.length) {
        console.warn('v20.2 有错配充值未能自动迁回（需人工核对）', _rep.skipped);
      }
    } catch (e) { console.warn('错配充值迁回跳过', e); }
    // v20.3 启动即按权威公式校准所有平台余额（记充值总额 − 消耗金额），仅改派生余额字段、不动任何单据
    try {
      const _bal = await Store.pmRecalcPlatformBalances(cfg);
      if (_bal.changes.length) { ledger = await Store.getLedger(); if (Sync.configured(cfg)) setTimeout(() => triggerSync(), 1000); }
    } catch (e) { console.warn('平台余额校准跳过', e); }
    // v20.6 自愈历史「采购+自用」重复计费：把旧的 self_use 支出流水转为 0 元不计费留痕（幂等、写墓碑同步）
    try {
      const _dedup = await Store.pmDedupeSelfUseCharges(cfg);
      if (_dedup.total) {
        ledger = await Store.getLedger();
        toast('已修正 ' + _dedup.total + ' 笔自用重复计费（成本已在采购时计入，自用改为仅留痕）');
        if (Sync.configured(cfg)) setTimeout(() => triggerSync(), 1000);
      }
    } catch (e) { console.warn('自用重复计费自愈跳过', e); }
    // 默认打开即渲染明细页（视频式：进入就是明细列表）
    await renderList();
    // 支持 ?page=add 直接打开记账（便于调试/快捷入口）
    try { const qp = new URLSearchParams(location.search).get('page'); if (qp) go(qp); } catch (e) {}
    setStatus('', Sync.configured(cfg) ? (cfg.sync.lastSyncAt ? '已同步' : '待同步') : '未配置');
    applyTimer();
    if (activeBook && activeBook.encrypted && !Store.hasBookPassword(activeBook.id)) {
      // v16.14：打开 APP 时当前账本是加密且未解锁 — 必须强制锁屏，绝不留在可录入状态。
      // 必须有正确密码才能进入；密码只存内存、不落地。
      promptBookPassword(activeBook, () => { refreshCurrentPage(); refreshHeader(); triggerSync(true); });
    }
    if (Sync.configured(cfg)) setTimeout(() => triggerSync(), 600);
    // v19.0 主动更新：注册 SW 后立即检查一次更新；发现新版本已下载并 ready，
    // 让其跳过等待立即接管，并提示用户刷新即可用上新界面（数据不动）。
    if ('serviceWorker' in navigator) {
      navigator.serviceWorker.register('sw.js').then(reg => {
        try { reg.update(); } catch (e) {}
        reg.addEventListener('updatefound', () => {
          const nw = reg.installing; if (!nw) return;
          nw.addEventListener('statechange', () => {
            if (nw.state === 'installed' && navigator.serviceWorker.controller) {
              try { nw.postMessage({ type: 'SKIP_WAITING' }); } catch (e) {}
              // 通知界面：新版本已就绪，可刷新
              window.dispatchEvent(new CustomEvent('qzb-update-ready'));
            }
          });
        });
      }).catch(() => {});
      let reloaded = false;
      navigator.serviceWorker.addEventListener('controllerchange', () => {
        if (reloaded) return; reloaded = true;
        // 新 SW 已接管：刷新一次让新 index.html/js 生效（守卫已记录版本，不会二次刷新）
        setTimeout(() => location.reload(), 200);
      });
    }
  })();
})();
