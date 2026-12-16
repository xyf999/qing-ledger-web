/* 轻账本 · 界面与交互 (app.js) v4 */
(function () {
  'use strict';

  const $ = id => document.getElementById(id);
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
  let atab = 'asset', loanFilter = 'lend';
  let mineFilter = 'mine'; // 明细页：mine=只看我的（本机创建），all=查看全部
  // v17.5 项目流水显示偏好：默认不显示项目管理产生的流水，可勾选一起查看筛选。本机偏好，非业务数据。
  let showProjectFlows = (() => { try { return localStorage.getItem('qing_show_project_flows') === '1'; } catch (e) { return false; } })();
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
    if (r.mode === 'split') {
      if (amountBasis === 'total') return r.splitTotal != null ? r.splitTotal : r.amount;
      if (r.personalAmount != null) return r.personalAmount;
      if (r.splitEach != null) return r.splitEach;
      return r.amount;
    }
    return r.amount;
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
  function openModal(html) { $('modal').innerHTML = html; $('modalMask').classList.add('show'); }
  function closeModal() { $('modalMask').classList.remove('show'); }
  $('modalMask').addEventListener('click', e => { if (e.target === $('modalMask')) closeModal(); });

  // v8.0 只读角色写操作拦截（捕获阶段，一处覆盖所有增删改入口；服务端 403 为最终兜底）
  const WRITE_IDS = new Set([
    'btnSave', 'btnAddPerson', 'edSave', 'gtSave', 'gtDelete', 'fSave', 'fDelete',
    'lfSave', 'lfDelete', 'btnAddGoldTrade', 'btnGoldPriceSave', 'btnAddAccount',
    'btnAddLiability', 'btnAddLoan', 'btnReset', 'btnResetLocal', 'bkDelete', 'bkSave',
    'btnImport', 'btnImportCsv', 'btnImportCfg', 'btnNewBook', 'btnAddExpenseCat', 'btnAddIncomeCat'
  ]);
  document.addEventListener('click', e => {
    const t = e.target.closest('button, [data-del], [data-act]');
    if (!t) return;
    const id = t.id || '';
    const isWrite = WRITE_IDS.has(id) || t.hasAttribute('data-del') || (t.getAttribute('data-act') === 'edit');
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
  // 悬浮 + 记账：记录来源页，保存后返回（视频式交互）
  $('fabAdd').onclick = () => go('add');
  // 悬浮 ✨ 智能录入：打开图三风格弹窗
  $('fabAi').onclick = openAiSheet;
  $('btnManageBooks').onclick = () => go('books');
  $('btnSwitchBooks').onclick = openBookSwitcher;
  $('btnTopAi').onclick = openAiSheet; // 顶栏星星：打开智能录入弹窗（对齐图一）
  $('btnTopExport').onclick = () => { go('settings'); setTimeout(() => { const el = $('btnExport'); if (el) el.scrollIntoView({ behavior: 'smooth', block: 'center' }); }, 100); };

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
      const newPwd = $('bkNewPwd').value.trim();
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
        <span class="emo"${emoStyle}>${emo}</span><span class="nm">${esc(c)}</span>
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
  $('segIncome').onclick = () => setType('income');

  // ---------- 四种录入模式 ----------
  let inputMode = 'direct';
  let selectedPeople = new Set();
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
    if (mode === 'split') renderPeoplePicker();
    updateCalc();
  }
  document.querySelectorAll('#modeSeg button').forEach(b => b.onclick = () => setMode(b.dataset.mode));

  // 快捷金额：首次填入，再次点击累加
  document.querySelectorAll('#quickAmounts button').forEach(b => b.onclick = () => {
    const cur = parseFloat($('amount').value) || 0;
    if (b.dataset.q === 'clear') { $('amount').value = ''; return; }
    $('amount').value = String(Math.round((cur + Number(b.dataset.q)) * 100) / 100);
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
    updateCalc();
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
  function updateCalc() {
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
      const total = parseFloat($('spAmount').value) || 0;
      const n = Math.max(1, selectedPeople.size);
      $('spEach').textContent = yuan(Math.round(total / n * 100));
    }
  }
  ['amount', 'unitPrice', 'unitQty', 'xyAmount', 'xyFeeRate', 'spAmount'].forEach(id => {
    const el = $(id); if (el) el.oninput = updateCalc;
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
    } else if (inputMode === 'split') {
      const total = parseFloat($('spAmount').value) || 0;
      const people = [...selectedPeople];
      const each = Math.round(total / Math.max(1, people.length) * 100);
      meta.splitPeople = people; meta.splitEach = each;
      meta.splitTotal = Math.round(total * 100); meta.personalAmount = each;
      note = (note ? note + ' · ' : '') + `全额¥${total.toFixed(2)}·${people.length}人分摊，每人¥${(each / 100).toFixed(2)}`;
    }
    // v16.7 记账 0 延迟：一次本地落盘（含记住支付方式），立即渲染明细，同步走后台，不阻塞前端
    let pmName = ($('paymentMethod')?.value || '').trim();
    // 先即时反馈 + 清空输入，点击后立刻有反应
    const saveBtn = $('btnSave'); const saveTxt = saveBtn ? saveBtn.textContent : '';
    if (saveBtn) { saveBtn.disabled = true; saveBtn.textContent = '录入中…'; }
    try {
      await Store.addRecord({
        type: currentType, amount, category: $('category').value,
        date: $('date').value || today(), note, accountId: $('account').value || null,
        paymentMethod: pmName, ...meta
      }, cfg, { rememberPayment: pmName }); // 支付记忆并入本次落盘，省一次读写
      if (inputMode === 'xianyu') {
        const rate = parseFloat($('xyFeeRate').value) || 0;
        if (rate !== (ledger.feeRate || 1.6)) { await Store.setLedgerMeta({ feeRate: rate }, cfg); }
      }
      ['amount', 'note', 'unitPrice', 'unitQty', 'xyAmount', 'spAmount'].forEach(id => { if ($(id)) $(id).value = ''; });
      selectedPeople = new Set(['我']);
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
  let listRange = 'all';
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
  async function renderList() {
    ledger = await Store.getLedger();
    const acctName = id => { const a = (ledger.accounts || []).find(x => x.id === id); return a ? a.name : ''; };
    const recs = ledger.records.filter(r => !r.deleted);
    // 分类下拉（保留已选）；并入历史记录用到的分类，支持删除分类后"保留查询"
    const allCats = [...new Set([...(ledger.categories?.expense || []), ...(ledger.categories?.income || []), ...recs.map(r => r.category).filter(Boolean)])];
    const fc = $('filterCategory'), prevCat = fc.value || 'all';
    fc.innerHTML = '<option value="all">全部分类</option>' + allCats.map(c => `<option value="${esc(c)}">${esc(c)}</option>`).join('');
    fc.value = prevCat;
    // 范围按钮给出的日期边界，可被自定义日期覆盖
    const [rbFrom, rbTo] = rangeBounds(listRange);
    const from = $('filterFrom').value || rbFrom, to = $('filterTo').value || rbTo;
    const ftype = $('filterType').value, fcat = fc.value, kw = ($('filterKeyword').value || '').trim().toLowerCase();
    const myId = (cfg && cfg.deviceId) || (ledger && ledger.deviceId);
    if ($('filterShowProjectFlows')) $('filterShowProjectFlows').checked = showProjectFlows;
    const inRange = recs.filter(r => {
      // v17.5 项目流水默认隐藏：项目管理模块产生的流水默认不进总账明细，勾选"显示项目流水"后一起筛选
      if (!showProjectFlows && r.sourceModule === 'project_mgmt') return false;
      if (mineFilter === 'mine' && r.createdBy && r.createdBy !== myId) return false; // 只看我的：排除其他设备创建的
      if (from && r.date < from) return false;
      if (to && r.date > to) return false;
      if (ftype !== 'all' && r.type !== ftype) return false;
      if (fcat !== 'all' && r.category !== fcat) return false;
      if (kw && !((r.note || '') + r.category).toLowerCase().includes(kw)) return false;
      return true;
    });
    const income = inRange.filter(r => r.type === 'income').reduce((s, r) => s + effAmount(r), 0);
    const expense = inRange.filter(r => r.type === 'expense').reduce((s, r) => s + effAmount(r), 0);
    if ($('basisList')) $('basisList').value = amountBasis;
    $('summaryMonth').textContent = (from || to) ? `${from || '最早'} ~ ${to || '至今'}` : '全部时间';
    $('summaryBalance').textContent = yuan(income - expense);
    $('summaryIncome').textContent = yuan(income);
    $('summaryExpense').textContent = yuan(expense);
    $('summaryCount').textContent = inRange.length;
    const order = $('sortOrder').value;
    const list = inRange.slice().sort((a, b) => {
      if (order === 'date_asc') return a.date.localeCompare(b.date);
      if (order === 'amount_desc') return b.amount - a.amount;
      if (order === 'amount_asc') return a.amount - b.amount;
      return b.date.localeCompare(a.date) || Date.parse(b.createdAt) - Date.parse(a.createdAt);
    });
    $('recordCount').textContent = `收支明细（${list.length} 笔）`;
    const groups = {};
    list.forEach(r => { (groups[r.date] = groups[r.date] || []).push(r); });
    let html = '';
    Object.keys(groups).sort((a, b) => order === 'date_asc' ? a.localeCompare(b) : b.localeCompare(a)).forEach(d => {
      const dayTotal = groups[d].reduce((s, r) => s + (r.type === 'expense' ? -effAmount(r) : effAmount(r)), 0);
      html += `<div class="day-group"><div class="day-title"><span>${d}</span><span>${dayTotal >= 0 ? '+' : ''}${yuan(dayTotal)}</span></div>`;
      groups[d].forEach(r => {
        const an = r.accountId ? acctName(r.accountId) : '';
        const modeTag = r.mode && r.mode !== 'direct' ? `<span class="muted" style="font-size:10px"> [${({unit:'单价×数量',xianyu:'闲鱼',split:'分摊'})[r.mode] || r.mode}]</span>` : '';
        // v13.0：项目相关流水在总账明细中带项目标签，方便反查归属
        const projTag = r.projectId ? `<span class="muted" style="font-size:10px"> [${esc(pmProjName(r.projectId) || '项目')}]</span>` : '';
        // 分摊记录显示双口径：当前口径金额 + 个人/全额对照
        let amtLine = `${r.type === 'income' ? '+' : '-'}${yuan(effAmount(r))}`;
        let subLine = '';
        if (r.mode === 'split' && r.splitTotal != null) {
          const full = yuan(r.splitTotal), own = yuan(r.personalAmount != null ? r.personalAmount : r.splitEach);
          subLine = `<div class="amt-sub">${amountBasis === 'total' ? '个人 ' + own : '全额 ' + full}</div>`;
        }
        // v16.0 支付方式标签（明细里可见每笔用什么渠道支付）
        const payTag = r.paymentMethod ? `<span class="pay-tag">${PAY_ICONS[r.paymentMethod] || '💳'} ${esc(r.paymentMethod)}</span>` : '';
        html += `<div class="rec" data-id="${r.id}">
          <div class="cat-ico">${icons[r.category] || '📌'}</div>
          <div class="info"><div class="t">${esc(r.category)}${modeTag}${projTag}${payTag}</div><div class="s">${esc(r.note || (r.type === 'income' ? '收入' : '支出'))}${an ? ' · ' + esc(an) : ''}</div></div>
          <div class="amt ${r.type}">${amtLine}${subLine}</div>
          <button class="del" data-del="${r.id}">×</button></div>`;
      });
      html += '</div>';
    });
    $('recordList').innerHTML = html || '<div class="empty">没有符合条件的记录</div>';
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
  ['filterFrom', 'filterTo', 'filterType', 'filterCategory', 'filterKeyword', 'sortOrder'].forEach(id => { $(id).onchange = renderList; });
  if ($('filterShowProjectFlows')) $('filterShowProjectFlows').onchange = function () {
    showProjectFlows = this.checked;
    try { localStorage.setItem('qing_show_project_flows', showProjectFlows ? '1' : '0'); } catch (e) {}
    renderList();
  };
  $('btnResetFilter').onclick = () => {
    listRange = 'all';
    document.querySelectorAll('#rangeSeg button').forEach(x => x.classList.toggle('active', x.dataset.range === 'all'));
    $('filterFrom').value = ''; $('filterTo').value = ''; $('filterType').value = 'all';
    $('filterCategory').value = 'all'; $('filterKeyword').value = ''; $('sortOrder').value = 'date_desc';
    if ($('filterShowProjectFlows')) $('filterShowProjectFlows').checked = false;
    showProjectFlows = false; try { localStorage.setItem('qing_show_project_flows', '0'); } catch (e) {}
    renderList();
  };

  function openEdit(id) {
    const r = ledger.records.find(x => x.id === id); if (!r) return;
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
      <div class="btn-row"><button class="btn ghost" id="edCancel">取消</button><button class="btn" id="edSave">保存</button></div>`);
    let t = r.type;
    const updSeg = () => {
      $('edExp').className = t === 'expense' ? 'active expense' : '';
      $('edInc').className = t === 'income' ? 'active income' : '';
      const pool = [...new Set([...(ledger.categories[t] || ['其他']), r.category].filter(Boolean))];
      $('edCat').innerHTML = pool.map(c => `<option value="${esc(c)}">${esc(c)}</option>`).join('');
    };
    $('edExp').onclick = () => { t = 'expense'; updSeg(); };
    $('edInc').onclick = () => { t = 'income'; updSeg(); };
    $('edCancel').onclick = closeModal;
    $('edSave').onclick = async () => {
      const pmName = ($('edPaymentMethod')?.value || '').trim();
      if (pmName) await Store.rememberPaymentMethod(pmName, cfg);
      await Store.updateRecord(id, { type: t, amount: parseFloat($('edAmount').value), category: $('edCat').value, date: $('edDate').value, note: $('edNote').value, accountId: $('edAccount').value || null, paymentMethod: pmName }, cfg);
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
    $('assetList').querySelectorAll('[data-id]').forEach(el => el.onclick = () => openAccountForm('asset', el.dataset.id));
    $('liabilityList').querySelectorAll('[data-id]').forEach(el => el.onclick = () => openAccountForm('liability', el.dataset.id));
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
      const data = { name, type: $('fType').value, balance: parseFloat($('fBalance').value) || 0, note: $('fNote').value };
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
    document.querySelectorAll('[data-atab]').forEach(x => x.classList.toggle('active', x === b));
    ['asset','liability','gold','loan'].forEach(k => { const el = $('atab-' + k); if (el) el.classList.toggle('hidden', k !== atab); });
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
    legendEl.innerHTML = arr.slice(0, 8).map(([c, v], i) => `<div class="lg-row"><span class="dotc" style="background:${CHART_COLORS[i % CHART_COLORS.length]}"></span><span class="lg-name">${esc(c)}</span><span class="lg-val">${yuan(v)}</span><span class="muted">${Math.round(v / total * 100)}%</span></div>`).join('');
  }

  function renderTrend(allRecs, from, to, label) {
    let months;
    if (from && to) {
      // 按自选区间逐月；超过 12 个月则只显示最后 12 个月，避免柱子过密
      let mks = monthsBetween(from, to);
      if (mks.length > 12) mks = mks.slice(-12);
      months = mks.map(mk => { const [y, m] = mk.split('-').map(Number); return { key: mk, label: (m) + '月' }; });
      if (!months.length) months = [{ key: from.slice(0, 7), label: from.slice(5, 7) + '月' }];
      $('trendTitle').textContent = label + '逐月收支趋势' + (monthsBetween(from, to).length > 12 ? '（近 12 月）' : '');
    } else {
      // 全部时间：取有数据的最近 6 个月（无数据则按当前月往前 6 个月）
      const keys = [...new Set(allRecs.map(r => monthKeyOf(r.date)).filter(Boolean))].sort();
      const now = new Date();
      const last6 = [];
      for (let i = 5; i >= 0; i--) {
        const d = new Date(now.getFullYear(), now.getMonth() - i, 1);
        last6.push(`${d.getFullYear()}-${pad2(d.getMonth() + 1)}`);
      }
      const pool = keys.length ? keys.slice(-6) : last6;
      months = pool.map(mk => { const [y, m] = mk.split('-').map(Number); return { key: mk, label: m + '月' }; });
      $('trendTitle').textContent = '近 6 个月收支趋势';
    }
    const data = months.map(m => {
      const rs = allRecs.filter(r => r.date.startsWith(m.key));
      return { ...m,
        inc: rs.filter(r => r.type === 'income').reduce((s, r) => s + effAmount(r), 0),
        exp: rs.filter(r => r.type === 'expense').reduce((s, r) => s + effAmount(r), 0) };
    });
    const max = Math.max(1, ...data.flatMap(d => [d.inc, d.exp]));
    $('trendChart').innerHTML = data.map(d => `<div class="tr-col">
      <div class="tr-bars">
        <div class="tr-bar inc" style="height:${Math.round(d.inc / max * 100)}%" title="${d.key} 收入 ${yuan(d.inc)}"></div>
        <div class="tr-bar exp" style="height:${Math.round(d.exp / max * 100)}%" title="${d.key} 支出 ${yuan(d.exp)}"></div>
      </div>
      <div class="tr-label">${d.label}</div>
    </div>`).join('');
    return data;
  }

  function buildAdvice(recs, income, expense, budget, trendData, netWorth, label) {
    label = label || '本月';
    const tips = [];
    const add = (kind, ico, text) => tips.push({ kind, ico, text });
    if (!recs.length) {
      add('warn', '📝', `${label}还没有记录。点底部「记账」记下第一笔，数据分析会逐步丰富。`);
      return tips;
    }
    // 结余率
    if (income > 0) {
      const rate = Math.round((income - expense) / income * 100);
      if (rate >= 30) add('good', '✅', `${label}结余率 ${rate}%，储蓄情况良好，继续保持。`);
      else if (rate >= 0) add('warn', '⚠️', `${label}结余率仅 ${rate}%，建议适当控制非必要支出。`);
      else add('warn', '🚨', `${label}支出已超过收入 ${yuan(expense - income)}，注意收支平衡。`);
    }
    // 支出集中度 + 餐饮占比
    const byCat = {};
    recs.filter(r => r.type === 'expense').forEach(r => { byCat[r.category] = (byCat[r.category] || 0) + effAmount(r); });
    const arr = Object.entries(byCat).sort((a, b) => b[1] - a[1]);
    if (arr.length && expense > 0) {
      const [topCat, topVal] = arr[0];
      const pct = Math.round(topVal / expense * 100);
      if (pct >= 40) add('warn', '📊', `「${topCat}」占${label}支出 ${pct}%，是最大开支项，可重点关注。`);
      const food = byCat['餐饮'] || 0;
      if (food / expense >= 0.3) add('warn', '🍚', `餐饮支出占 ${Math.round(food / expense * 100)}%，接近或超过三成，可考虑适度优化。`);
    }
    // 预算
    if (budget > 0) {
      const used = Math.round(expense / budget * 100);
      if (used >= 100) add('warn', '🎯', `${label}预算已超支 ${yuan(expense - budget)}，建议后续调整预算或控制支出。`);
      else if (used >= 80) add('warn', '🎯', `预算已用 ${used}%，接近上限，注意剩余额度。`);
      else add('good', '🎯', `预算使用 ${used}%，控制在合理范围。`);
    } else {
      add('warn', '🎯', `还没设置${label}预算，去上方设一个预算便于控制开支。`);
    }
    // 收入来源单一
    const incomeCats = {};
    recs.filter(r => r.type === 'income').forEach(r => { incomeCats[r.category] = (incomeCats[r.category] || 0) + effAmount(r); });
    const incArr = Object.entries(incomeCats).sort((a, b) => b[1] - a[1]);
    if (incArr.length >= 1 && income > 0 && incArr[0][1] / income >= 0.85 && incArr.length === 1) {
      add('warn', '💰', `${label}收入全部来自「${incArr[0][0]}」，来源较单一，可留意多元化。`);
    }
    // 趋势（仅在按月序列且至少两个月时比较末两月）
    if (trendData && trendData.length >= 2) {
      const last = trendData[trendData.length - 1], prev = trendData[trendData.length - 2];
      if (prev && prev.exp > 0 && last.exp > 0) {
        const chg = Math.round((last.exp - prev.exp) / prev.exp * 100);
        if (chg > 20) add('warn', '📈', `${label}末期支出比上月增加 ${chg}%，留意是否集中消费。`);
        else if (chg < -20) add('good', '📉', `${label}末期支出比上月减少 ${Math.abs(chg)}%，节流有成效。`);
      }
    }
    // 净资产
    if (netWorth < 0) add('warn', '💸', `当前净资产为 ${yuan(Math.abs(netWorth))}（负债大于资产），建议优先偿还高息负债。`);
    else if (netWorth > 0) add('good', '🏦', `当前净资产 ${yuan(netWorth)}，财务状况稳健。`);
    return tips;
  }

  async function renderStats() {
    ledger = await Store.getLedger();
    const [from, to] = statsBounds();
    const label = statRangeLabel(from, to);
    const recs = ledger.records.filter(r => !r.deleted && (!from || r.date >= from) && (!to || r.date <= to));
    const income = recs.filter(r => r.type === 'income').reduce((s, r) => s + effAmount(r), 0);
    const expense = recs.filter(r => r.type === 'expense').reduce((s, r) => s + effAmount(r), 0);
    if ($('basisStats')) $('basisStats').value = amountBasis;
    // 标题与范围提示
    $('statsTitle').textContent = label + '概览';
    const rangeText = (from || to) ? `${from || '最早'} ~ ${to || '至今'}` : '全部时间';
    $('statsRangeHint').textContent = `统计区间：${label}（${rangeText}）· 共 ${recs.length} 笔`;
    document.querySelectorAll('#statsRangeSeg button').forEach(b => b.classList.toggle('active', b.dataset.srange === statsRange));
    if ($('statsFrom')) $('statsFrom').value = statsCustom.from;
    if ($('statsTo')) $('statsTo').value = statsCustom.to;
    $('stIncome').textContent = yuan(income);
    $('stExpense').textContent = yuan(expense);
    $('stBalance').textContent = yuan(income - expense);
    // 预算：本月=单月预算；跨月=区间内各月预算之和；保存只作用于当前月
    const months = monthsBetween(from, to);
    const isCurrentMonthOnly = (statsRange === 'month' && !statsCustom.from && !statsCustom.to);
    const budgetMonths = isCurrentMonthOnly ? [curMonth()] : months;
    const budget = budgetMonths.reduce((s, mk) => s + ((ledger.budgets || {})[mk] || 0), 0);
    $('budgetTitle').textContent = isCurrentMonthOnly ? '本月预算' : label + '预算（各月合计）';
    $('budgetInput').value = (ledger.budgets || {})[curMonth()] ? ((ledger.budgets[curMonth()]) / 100).toFixed(2) : '';
    const pct = budget ? Math.min(100, Math.round(expense / budget * 100)) : 0;
    $('budgetFill').style.width = pct + '%';
    $('budgetText').textContent = budget ? `已用 ${pct}% · ${yuan(expense)} / ${yuan(budget)}` : '该区间未设置预算';
    $('catBarsTitle').textContent = label + '支出分类占比';
    const byCat = {};
    recs.filter(r => r.type === 'expense').forEach(r => { byCat[r.category] = (byCat[r.category] || 0) + effAmount(r); });
    const arr = Object.entries(byCat).sort((a, b) => b[1] - a[1]);
    const max = arr.length ? arr[0][1] : 1;
    $('catBars').innerHTML = arr.length ? arr.map(([c, v]) => `<div class="bar-row"><span class="name">${esc(c)}</span><span class="track"><span class="fill" style="width:${Math.round(v / max * 100)}%"></span></span><span class="val">${yuan(v)}</span></div>`).join('') : `<div class="empty">${label}暂无支出</div>`;
    // 支出/收入结构环形图
    $('expenseStructTitle').textContent = label + '支出结构';
    $('incomeStructTitle').textContent = label + '收入结构';
    const incomeByCat = {};
    recs.filter(r => r.type === 'income').forEach(r => { incomeByCat[r.category] = (incomeByCat[r.category] || 0) + effAmount(r); });
    renderDonut($('expenseDonut'), $('expenseLegend'), $('expenseDonutLabel'), $('expenseCatTotal'), byCat, expense);
    renderDonut($('incomeDonut'), $('incomeLegend'), $('incomeDonutLabel'), $('incomeCatTotal'), incomeByCat, income);
    // 趋势：按所选区间生成月份序列
    const trendData = renderTrend(ledger.records.filter(r => !r.deleted), from, to, label);
    // 智能建议
    const s = Store.summary(ledger);
    const tips = buildAdvice(recs, income, expense, budget, trendData, s.netWorth, label);
    $('adviceList').innerHTML = tips.map(t => `<div class="advice-item ${t.kind}"><span class="ai-ico">${t.ico}</span><span class="ai-txt">${esc(t.text)}</span></div>`).join('');
    const conflicts = ledger.conflicts || [];
    $('conflictCount').textContent = conflicts.length ? `(${conflicts.length})` : '';
    $('conflictList').innerHTML = conflicts.length ? conflicts.map(c => `<div class="commit-item"><div class="m">${esc(c.entity)} · ${String(c.recordId).slice(0, 8)}</div><div class="d">本机与远程同时修改，请选择保留版本</div><div class="btn-row" style="margin-top:6px"><button class="btn small ghost" data-resolve="local:${c.entity}:${c.recordId}">保留本机</button><button class="btn small ghost" data-resolve="remote:${c.entity}:${c.recordId}">保留远程</button></div></div>`).join('') : '<div class="muted">无冲突，数据一致</div>';
    $('conflictList').querySelectorAll('[data-resolve]').forEach(btn => btn.onclick = async () => {
      const [choice, entity, id] = btn.dataset.resolve.split(':');
      await Store.resolveConflict(entity, id, choice, cfg);
      toast('冲突已解决'); renderStats(); triggerSync();
    });
  }
  $('btnBudget').onclick = async () => {
    const v = parseFloat($('budgetInput').value);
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
            aiMultiItems[i].category = list[0] || '其他';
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
          await Store.pmPurchaseIn({
            projectId: it.projectId || '', productId: it.productId || '', qty,
            unitPrice: unit,
            total: unit * qty, freight: d.freight || 0,
            supplier: '', date: it.date || today(), payType: 'cash', accountId: '', note: it.note || ''
          }, cfg);
          await Store.addRecord({
            type: 'expense', amount: totalFen / 100, category: it.category || '购物',
            note: '智能采购 ' + (it.note || '').slice(0, 12) + ' ×' + qty,
            date: it.date || today(), sourceModule: 'project_mgmt', sourceType: 'purchase', sourceId: '', unitFixed: true
          }, cfg);
          pmOk++;
        } else if (it.pmKind === 'recharge') {
          // 预充值：默认充入第一个预充值账户（没有则自动建一个），记支出流水
          let accts = (ledger.prepaid || []).filter(a => !a.deleted && a.kind === 'account');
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

  // v12.0 两级视图：pmLanding（项目列表/产品库）→ pmDetail（项目专属页面）
  let pmView = 'list'; // list | products | detail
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
      $('pmLandingList').classList.toggle('hidden', pmView === 'products');
      $('pmLandingProducts').classList.toggle('hidden', pmView !== 'products');
      document.querySelectorAll('[data-pmview]').forEach(b => b.classList.toggle('active', b.dataset.pmview === (pmView === 'detail' ? 'list' : pmView)));
      renderPmProjectCards();
      renderPmProducts();
      if (pmView === 'detail') renderPmDetail();
    })();
  }

  // 列表视图 landing tabs
  document.querySelectorAll('[data-pmview]').forEach(b => b.onclick = () => {
    pmView = b.dataset.pmview;
    renderProject();
  });

  // ---- 列表视图：项目卡片（点击进入专属页面） ----
  function pmCardStats(p) {
    const f = pmFeatures(p);
    const purchases = (ledger.purchases || []).filter(x => !x.deleted && x.projectId === p.id);
    const sales = (ledger.sales || []).filter(x => !x.deleted && x.projectId === p.id);
    const recs = (ledger.records || []).filter(r => !r.deleted && r.projectId === p.id);
    const cost = purchases.reduce((s, x) => s + (x.total || 0) + (x.freight || 0), 0);
    const income = sales.reduce((s, x) => s + (x.income || 0), 0);
    const profit = sales.reduce((s, x) => s + (x.profit || 0), 0);
    const recharge = recs.filter(r => (r.flowKind || r.sourceType) === 'recharge').reduce((s, r) => s + (r.amount || 0), 0);
    const incomeF = recs.filter(r => (r.flowKind || r.sourceType) === 'platform_income').reduce((s, r) => s + (r.amount || 0), 0);
    return { f, cost, income, profit, recharge, incomeF, net: incomeF - recharge };
  }
  function renderPmProjectCards() {
    const list = (ledger.projects || []).filter(p => !p.deleted);
    $('pmLandingList').innerHTML = list.length ? list.map(p => {
      const st = pmCardStats(p);
      const f = st.f;
      const lines = [];
      if (f.includes('flow')) lines.push(`充值 ${yuan(st.recharge)} · 收益 ${yuan(st.incomeF)} · <b class="${st.net >= 0 ? 'up' : 'down'}">净收益 ${yuan(st.net)}</b>`);
      if (f.includes('purchase') || f.includes('sale')) lines.push(`投入 ${yuan(st.cost)} · 收入 ${yuan(st.income)} · <b class="${st.profit >= 0 ? 'up' : 'down'}">毛利 ${yuan(st.profit)}</b>`);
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
    const isRP = pmIsRechargePlatform();
    const tabs = [['board', '看板']];
    if (f.includes('flow')) tabs.push(['flow', '流水']);
    if (isRP) tabs.push(['apprecharge', '消耗·销售']);
    if (f.includes('purchase')) tabs.push(['purchase', '采购']);
    if (f.includes('inventory')) tabs.push(['inventory', '库存']);
    if (f.includes('sale')) tabs.push(['sale', '销售']);
    if (f.includes('search')) tabs.push(['search', '检索']);
    tabs.push(['config', '设置']);
    if (!tabs.some(t => t[0] === pmtab)) pmtab = 'board';
    $('pmDetailTabs').innerHTML = tabs.map(([k, label]) => `<button data-pmtab="${k}" class="${k === pmtab ? 'active' : ''}">${label}</button>`).join('');
    $('pmDetailTabs').querySelectorAll('[data-pmtab]').forEach(b => b.onclick = () => { pmtab = b.dataset.pmtab; renderPmDetail(); });
    ['board', 'flow', 'apprecharge', 'purchase', 'inventory', 'sale', 'search', 'config'].forEach(t => {
      const el = $('pmtab-' + t); if (el) el.classList.toggle('hidden', t !== pmtab);
    });
    // 快捷操作按功能显隐
    $('btnPmRecharge').style.display = f.includes('flow') ? '' : 'none';
    $('btnPmAddIncome').style.display = f.includes('flow') ? '' : 'none';
    $('btnPmAddPurchase').style.display = f.includes('purchase') ? '' : 'none';
    $('btnPmAddSale').style.display = f.includes('sale') ? '' : 'none';
    $('btnPmAddSelfUse').style.display = f.includes('inventory') ? '' : 'none';
    // v17.5 预充值平台快捷按钮：仅 recharge 项目显示
    const rpBtns = ['btnPmAppConsume', 'btnPmAppSale'];
    rpBtns.forEach(id => { const el = $(id); if (el) el.style.display = isRP ? '' : 'none'; });
    $('pmQuickHint').textContent = '只显示本项目启用的功能；想增删功能点右上「编辑」。';
    // 渲染各区块
    renderPmBoard();
    if (f.includes('flow')) renderPmFlows();
    if (isRP) renderAppRecharge();
    renderPmPurchases();
    renderPmAccounts();
    renderPmInventory();
    renderPmSales();
    renderPmConfig();
    fillPmSelects();
    // 检索默认锁定当前项目（可改查全部），并渲染汇总面板
    if (f.includes('search') && $('pmSearchProject')) {
      if (pmSearchLockedProj !== pmActiveProjectId) {
        $('pmSearchProject').value = pmActiveProjectId;
        pmSearchLockedProj = pmActiveProjectId;
      }
      renderPmSearch();
    }
  }

  // 收集当前项目相关流水（新数据带 flowKind/projectId，兼容旧 sourceType）
  function pmProjectFlows(kind) {
    const pid = pmActiveProjectId;
    return (ledger.records || []).filter(r => {
      if (r.deleted) return false;
      const fk = r.flowKind || r.sourceType || '';
      if (kind === 'recharge' && !(fk === 'recharge' || r.sourceType === 'recharge')) return false;
      if (kind === 'income' && !(fk === 'platform_income' || r.sourceType === 'platform_income')) return false;
      // 项目归属：带 projectId 的必须匹配；旧数据无 projectId 的归入当前项目
      if (r.projectId && r.projectId !== pid) return false;
      return true;
    });
  }

  // ============ v12.0 看板：按功能模块渲染统计与明细 ============
  function renderPmBoard() {
    if (pmView !== 'detail' || !pmCurProject()) return;
    const proj = pmCurProject();
    const f = pmFeatures(proj);
    const purchases = (ledger.purchases || []).filter(x => !x.deleted && x.projectId === pmActiveProjectId);
    const sales = (ledger.sales || []).filter(x => !x.deleted && x.projectId === pmActiveProjectId);
    const usages = (ledger.usage || []).filter(x => !x.deleted && (!x.projectId || x.projectId === pmActiveProjectId));
    const recharges = pmProjectFlows('recharge');
    const incomes = pmProjectFlows('income');
    const sum = arr => arr.reduce((s, r) => s + (r.amount || 0), 0);
    const cells = [];
    const hasTrade = f.includes('purchase') || f.includes('sale');
    const hasFlow = f.includes('flow');
    const totalCost = purchases.reduce((s, p) => s + (p.total || 0) + (p.freight || 0), 0);
    const totalIncome = sales.reduce((s, x) => s + (x.income || 0), 0);
    const totalProfit = sales.reduce((s, x) => s + (x.profit || 0), 0);
    if (hasTrade) {
      cells.push({ k: '总投入', v: yuan(totalCost) });
      cells.push({ k: '总收入', v: yuan(totalIncome) });
      cells.push({ k: '毛利', v: yuan(totalProfit), cls: totalProfit >= 0 ? 'up' : 'down' });
      cells.push({ k: '毛利率', v: (totalCost > 0 ? Math.round(totalProfit / totalCost * 100) : 0) + '%' });
      cells.push({ k: '采购/销售笔数', v: purchases.length + ' / ' + sales.length });
      if (f.includes('inventory')) cells.push({ k: '自用成本', v: yuan(usages.filter(u => u.usageType === 'self_use').reduce((s, u) => s + (u.cost || 0), 0)) });
      // v13.0 跨项目挪用：货主项目看调拨出库成本，使用方项目看挪用转入成本
      const transfersOut = usages.filter(u => u.usageType === 'transfer_out' && u.projectId === pmActiveProjectId);
      if (transfersOut.length) {
        const outCost = transfersOut.reduce((s, u) => s + (u.cost || 0), 0);
        cells.push({ k: '调拨出库成本（划归其他项目）', v: yuan(outCost), cls: 'down' });
      }
      const transferredIn = usages.filter(u => u.usageType !== 'transfer_out' && u.projectId === pmActiveProjectId && Array.isArray(u.fromProjectIds) && u.fromProjectIds.length);
      if (transferredIn.length) {
        const inCost = transferredIn.reduce((s, u) => s + (u.cost || 0), 0);
        cells.push({ k: '跨项目挪用成本', v: yuan(inCost), cls: 'down' });
      }
    }
    if (hasFlow) {
      const totalRecharge = sum(recharges), totalIncomeF = sum(incomes), net = totalIncomeF - totalRecharge;
      cells.push({ k: '累计充值', v: yuan(totalRecharge), cls: 'down' });
      cells.push({ k: '累计收益', v: yuan(totalIncomeF), cls: 'up' });
      cells.push({ k: '净收益（收益−充值）', v: yuan(net), cls: net >= 0 ? 'up' : 'down' });
    }
    if (!cells.length) cells.push({ k: '提示', v: '去「编辑」勾选功能模块' });
    $('pmStatsBox').innerHTML = `<div class="pm-stats">${cells.map(c => `<div><div class="k">${c.k}</div><div class="v ${c.cls || ''}">${c.v}</div></div>`).join('')}</div>`;
    // 明细区：交易类显示产品汇总，流水类显示收支摘要，都没有则提示
    const prodCard = $('pmBoardProductsCard');
    if (hasTrade) {
      prodCard.classList.remove('hidden');
      const byProduct = {};
      purchases.forEach(p => { const k = p.productId || '未指定'; byProduct[k] = byProduct[k] || { cost: 0, income: 0, profit: 0 }; byProduct[k].cost += (p.total || 0) + (p.freight || 0); });
      sales.forEach(s => { const k = s.productId || '未指定'; byProduct[k] = byProduct[k] || { cost: 0, income: 0, profit: 0 }; byProduct[k].income += (s.income || 0); byProduct[k].profit += (s.profit || 0); });
      const prodName = id => (ledger.products || []).find(p => p.id === id && !p.deleted)?.name || (id === '未指定' ? id : '已删除产品');
      $('pmBoardProducts').innerHTML = Object.keys(byProduct).length ? Object.entries(byProduct).map(([id, v]) =>
        `<div class="pm-row"><span>${esc(prodName(id))}</span><span>投入 ${yuan(v.cost)} · 收入 ${yuan(v.income)} · <b class="${v.profit >= 0 ? 'up' : 'down'}">${yuan(v.profit)}</b></span></div>`
      ).join('') : '<div class="empty">暂无产品明细</div>';
    } else if (hasFlow) {
      prodCard.classList.remove('hidden');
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
  function renderPmFlows() {
    const box = $('pmFlowList'); if (!box) return;
    const f = $('pmFlowFilter')?.value || 'all';
    const from = $('pmFlowFrom')?.value || '', to = $('pmFlowTo')?.value || '';
    const recs = (ledger.records || []).filter(r => !r.deleted && (!r.projectId || r.projectId === pmActiveProjectId));
    const kindName = { recharge: '充值', platform_income: '收益', purchase: '采购', sale: '销售', self_use: '自用', smart: '智能录入' };
    let rows = recs.map(r => ({
      date: r.date, kind: r.flowKind || r.sourceType || '', type: r.type, amount: r.amount, note: r.note || '', category: r.category || '', accountName: r.accountName || ''
    }));
    if (f === 'recharge') rows = rows.filter(r => r.kind === 'recharge');
    else if (f === 'platform_income') rows = rows.filter(r => r.kind === 'platform_income');
    else if (f !== 'all') rows = rows.filter(r => r.kind === f);
    rows = rows.filter(r => (!from || r.date >= from) && (!to || r.date <= to))
      .sort((a, b) => String(b.date).localeCompare(String(a.date)));
    const inc = rows.filter(r => r.type === 'income').reduce((s, r) => s + r.amount, 0);
    const exp = rows.filter(r => r.type === 'expense').reduce((s, r) => s + r.amount, 0);
    $('pmFlowSummary').innerHTML = `<div class="pm-stats pm-stats-3">
      <div><div class="k">收入合计</div><div class="v up">${yuan(inc)}</div></div>
      <div><div class="k">支出合计</div><div class="v down">${yuan(exp)}</div></div>
      <div><div class="k">净额</div><div class="v ${inc - exp >= 0 ? 'up' : 'down'}">${yuan(inc - exp)}</div></div>
    </div>`;
    box.innerHTML = rows.length ? rows.map(r =>
      `<div class="pm-row"><span>${esc(r.date)} · ${kindName[r.kind] || (r.type === 'income' ? '收入' : '支出')}${r.accountName ? ' · <b>' + esc(r.accountName) + '</b>' : ''} · ${esc(r.note || r.category || '—')}</span>
        <span class="${r.type === 'income' ? 'up' : 'down'}">${r.type === 'income' ? '+' : '−'}${yuan(r.amount)}</span></div>`
    ).join('') : '<div class="empty">该筛选下暂无流水</div>';
    ['pmFlowFilter', 'pmFlowFrom', 'pmFlowTo'].forEach(id => {
      const el = $(id); if (el) { el.onchange = renderPmFlows; }
    });
  }

  // 录入收益（预充值项目）：记一笔收入流水，账户名称可自定义，可选计入账户余额
  function pmIncomeForm() {
    const accts = (ledger.prepaid || []).filter(x => !x.deleted && x.kind === 'account');
    const incomeCats = (ledger.categories?.income || []).map(c => typeof c === 'string' ? c : c.name);
    const lastAcc = pmCfg().lastUsed?.accountName || '';
    openModal(`<h3>录入收益</h3>
      <div class="hint">平台返还/到账的收益记为<b>收入</b>；净收益由看板自动算「收益−充值」。</div>
      <div class="row"><div class="field"><label>收益金额（元）</label><input id="pifAmount" type="number" step="0.01"></div>
      <div class="field"><label>日期</label><input id="pifDate" type="date" value="${today()}"></div></div>
      <div class="row"><div class="field"><label>收入分类</label><select id="pifCat"><option value="">请选择</option>${incomeCats.map(c => `<option value="${esc(c)}" ${c === (pmCfg().defaults?.incomeCategory || '其他') ? 'selected' : ''}>${esc(c)}</option>`).join('')}</select></div>
      <div class="field"><label>账户名称（可自定义，可留空）</label>
        <input id="pifAccountName" list="pifAcctList" value="${esc(lastAcc)}" placeholder="例如：闲鱼小号 / 微信零钱">
        <datalist id="pifAcctList">${accts.map(a => `<option value="${esc(a.platform)}">`).join('')}</datalist>
        <div class="hint" style="margin-top:4px">填账户名则收益计入该账户余额（新名称自动建账户）；留空则只记收入流水。</div>
      </div></div>
      <div class="field"><label>备注</label><input id="pifNote" placeholder="例如：平台返利/广告收益"></div>
      <div class="btn-row"><button class="btn ghost" id="pifCancel">取消</button><button class="btn" id="pifSave">保存收益</button></div>`);
    $('pifCancel').onclick = closeModal;
    $('pifSave').onclick = async () => {
      const amt = Math.round(parseFloat($('pifAmount').value || 0) * 100);
      if (amt <= 0) { toast('请填收益金额'); return; }
      const date = $('pifDate').value, cat = $('pifCat').value || '其他';
      const nm = $('pifAccountName').value.trim();
      const acc = nm ? await pmEnsureAccountByName(nm, cfg) : null;
      const note = $('pifNote').value.trim() || '平台收益' + (acc ? ' · ' + acc.platform : '');
      await Store.addRecord({ type: 'income', amount: amt / 100, category: cat,
        note, date,
        sourceModule: 'project_mgmt', sourceType: 'platform_income', sourceId: acc?.id || pmActiveProjectId || '',
        projectId: pmActiveProjectId || '', flowKind: 'platform_income', accountName: acc?.platform || '', unitFixed: true }, cfg);
      if (acc) {
        await Store.pmUpsert('prepaid', { id: acc.id, kind: 'account', platform: acc.platform, ident: acc.ident, balance: (acc.balance || 0) + amt }, cfg);
        await Store.pmUpsert('prepaid', { id: Store.uuid(), kind: 'txn', accountId: acc.id, type: 'income', amount: amt, date, note: '平台收益到账 · ' + acc.platform }, cfg);
        await Store.pmConfig({ lastUsed: Object.assign({}, pmCfg().lastUsed, { accountName: acc.platform }) }, cfg);
      }
      closeModal(); await renderProject(); toast('收益已记入（收入流水）' + (acc ? ' · ' + acc.platform : '')); if (Sync.configured(cfg)) triggerSync();
    };
  }
  $('btnPmAddIncome').onclick = pmIncomeForm;

  // ===== v17.5 预充值平台：录入消耗 / 录入销售额 =====
  const yuan2 = v => '¥' + (Number(v || 0) / 100).toFixed(2);
  function rpAccounts() { return (ledger.prepaid || []).filter(x => !x.deleted && x.kind === 'account'); }
  function rpAccountOptions(sel, selected) {
    const list = rpAccounts();
    sel.innerHTML = list.map(a => `<option value="${a.id}" ${a.id === selected ? 'selected' : ''}>${esc(a.platform)}（余额 ${yuan2(a.balance || 0)}）</option>`).join('') || '<option value="">请先记充值创建平台账户</option>';
  }
  function rpProductOptions(sel, selected) {
    const list = (ledger.products || []).filter(p => !p.deleted);
    sel.innerHTML = list.map(p => `<option value="${p.id}" ${p.id === selected ? 'selected' : ''}>${esc(p.name)}</option>`).join('') || '<option value="">请先添加产品</option>';
  }
  // 产品累计消耗数量 / 单价（默认第一条固定单价）
  function rpProductConsumedQty(productId, accountId) {
    return (ledger.appConsumes || []).filter(x => !x.deleted && x.productId === productId && (!accountId || x.accountId === accountId))
      .reduce((s, x) => s + (x.qty || 0), 0);
  }
  function rpDefaultPrice(productId) {
    const p = (ledger.products || []).find(x => x.id === productId && !x.deleted);
    const opts = (p && p.priceOptions) || [];
    return opts.length ? opts[0].price : null;
  }

  // 录入消耗：选产品带出固定单价（默认第一条，可改），填数量；只扣平台余额，不进账本明细
  function pmAppConsumeForm(id) {
    const edit = id ? (ledger.appConsumes || []).find(x => x.id === id && !x.deleted) : null;
    const accts = rpAccounts();
    if (!accts.length) { toast('请先在「记充值」里创建预充值平台账户'); return; }
    const prods = (ledger.products || []).filter(p => !p.deleted);
    if (!prods.length) { toast('请先添加产品'); return; }
    const defProd = edit?.productId || prods[0].id;
    const defPrice = edit?.unitPrice != null ? edit.unitPrice : (rpDefaultPrice(defProd) != null ? rpDefaultPrice(defProd) : 0);
    openModal(`<h3>${edit ? '编辑消耗' : '录入消耗'}</h3>
      <div class="hint">金额 = 数量 × 单价；只扣预充值平台余额，不进账本明细（充值已记支出、销售额记收入，净额即利润）。</div>
      <div class="field"><label>预充值平台</label><select id="acfAccount"></select></div>
      <div class="row"><div class="field"><label>产品</label><select id="acfProduct">${prods.map(p => `<option value="${p.id}" ${p.id === defProd ? 'selected' : ''}>${esc(p.name)}</option>`).join('')}</select></div>
      <div class="field"><label>单价（元，自动带出固定单价可改）</label><input id="acfPrice" type="number" step="0.01" value="${(defPrice / 100).toFixed(2)}"></div></div>
      <div class="row"><div class="field"><label>数量</label><input id="acfQty" type="number" step="1" min="1" value="${edit?.qty || 1}"></div>
      <div class="field"><label>金额（元，自动算）</label><input id="acfAmount" type="number" step="0.01" readonly value="${((edit?.amount != null ? edit.amount : defPrice) / 100).toFixed(2)}"></div></div>
      <div class="row"><div class="field"><label>日期</label><input id="acfDate" type="date" value="${edit?.date || today()}"></div>
      <div class="field"><label>备注</label><input id="acfNote" value="${esc(edit?.note || '')}" placeholder="可留空"></div></div>
      <div class="card" style="margin:6px 0"><div class="pm-calc" id="acfCalc"></div></div>
      <div class="btn-row"><button class="btn ghost" id="acfCancel">取消</button><button class="btn" id="acfSave">${edit ? '保存修改' : '确认消耗'}</button></div>`);
    rpAccountOptions($('acfAccount'), edit?.accountId || pmCfg().lastUsed?.rpAccount || '');
    const recalc = () => {
      const q = parseInt($('acfQty').value, 10) || 0;
      const price = Math.round(parseFloat($('acfPrice').value || 0) * 100);
      $('acfAmount').value = (Math.round(q * price) / 100).toFixed(2);
      const acc = rpAccounts().find(a => a.id === $('acfAccount').value);
      const after = acc ? (acc.balance || 0) - Math.round(q * price) : 0;
      $('acfCalc').innerHTML = `平台余额 <b>${yuan2(acc?.balance || 0)}</b> · 本次消耗 <b>${yuan2(Math.round(q * price))}</b> · 消耗后余额 <b class="${after < 0 ? 'down' : ''}">${yuan2(after)}</b>`;
    };
    $('acfProduct').onchange = () => {
      const dp = rpDefaultPrice($('acfProduct').value);
      if (dp != null) $('acfPrice').value = (dp / 100).toFixed(2);
      recalc();
    };
    ['acfQty', 'acfPrice', 'acfAccount'].forEach(k => { const el = $(k); if (el) { el.oninput = recalc; el.onchange = recalc; } });
    recalc();
    $('acfCancel').onclick = closeModal;
    $('acfSave').onclick = async () => {
      const accountId = $('acfAccount').value;
      const acc = rpAccounts().find(a => a.id === accountId);
      if (!acc) { toast('请选择平台'); return; }
      const qty = parseInt($('acfQty').value, 10) || 0;
      const price = Math.round(parseFloat($('acfPrice').value || 0) * 100);
      if (qty <= 0 || price <= 0) { toast('请填有效数量和单价'); return; }
      const amount = Math.round(qty * price);
      if (!edit && (acc.balance || 0) < amount) { toast('平台余额不足（需 ' + yuan2(amount) + '）'); return; }
      const prod = (ledger.products || []).find(p => p.id === $('acfProduct').value);
      // store 业务函数入参金额单位为「元」（内部 fen 转分），这里 price 是分，需 /100
      const payload = { accountId, productId: $('acfProduct').value, productName: prod?.name || '', qty, unitPrice: price / 100, amount: amount / 100,
        date: $('acfDate').value, note: $('acfNote').value.trim(), projectId: pmActiveProjectId || '' };
      if (edit) {
        // 编辑：先按旧值回退余额，再写新值差额（金额固定=数量×单价，走 store 的新增逻辑需先撤销旧影响）
        await Store.pmEditAppConsume(edit.id, payload, cfg);
      } else {
        await Store.pmAppConsume(payload, cfg);
      }
      await Store.pmConfig({ lastUsed: Object.assign({}, pmCfg().lastUsed, { rpAccount: accountId }) }, cfg);
      closeModal(); await renderProject(); toast(edit ? '消耗已更新' : '已录入消耗（只扣平台余额）'); if (Sync.configured(cfg)) triggerSync();
    };
  }
  $('btnPmAppConsume').onclick = () => pmAppConsumeForm();
  $('btnPmAppConsume2').onclick = () => pmAppConsumeForm();

  // 录入销售额：选产品按累计消耗数量×单价自动预填，可改；只记收入，不计算差额
  function pmAppSaleForm(id) {
    const edit = id ? (ledger.appSales || []).find(x => x.id === id && !x.deleted) : null;
    const accts = rpAccounts();
    const prods = (ledger.products || []).filter(p => !p.deleted);
    if (!prods.length) { toast('请先添加产品'); return; }
    const defProd = edit?.productId || prods[0].id;
    const consumed = rpProductConsumedQty(defProd, edit?.accountId || '');
    const price = edit?.unitPrice != null ? edit.unitPrice : (rpDefaultPrice(defProd) != null ? rpDefaultPrice(defProd) : 0);
    const incomeCats = (ledger.categories?.income || []).map(c => typeof c === 'string' ? c : c.name);
    openModal(`<h3>${edit ? '编辑销售额' : '录入销售额'}</h3>
      <div class="hint">只录入销售数字，不计算差额；按该产品累计消耗数量×单价自动预填销售额（可改），作为收入进账本明细。</div>
      <div class="row"><div class="field"><label>产品</label><select id="asfProduct">${prods.map(p => `<option value="${p.id}" ${p.id === defProd ? 'selected' : ''}>${esc(p.name)}</option>`).join('')}</select></div>
      <div class="field"><label>预充值平台（可留空）</label><select id="asfAccount"><option value="">不限</option>${accts.map(a => `<option value="${a.id}" ${a.id === edit?.accountId ? 'selected' : ''}>${esc(a.platform)}</option>`).join('')}</select></div></div>
      <div class="row"><div class="field"><label>累计消耗数量</label><input id="asfQty" type="number" step="1" value="${edit?.qty != null ? edit.qty : consumed}" readonly></div>
      <div class="field"><label>单价（元，自动带出）</label><input id="asfPrice" type="number" step="0.01" value="${(price / 100).toFixed(2)}"></div></div>
      <div class="field"><label>销售额（元，自动预填可改）</label><input id="asfAmount" type="number" step="0.01" value="${(edit?.amount != null ? edit.amount : Math.round(consumed * price)) / 100}"></div>
      <div class="row"><div class="field"><label>收入分类</label><select id="asfCat"><option value="">请选择</option>${incomeCats.map(c => `<option value="${esc(c)}" ${c === (edit?.category || cfgNowIncomeCat()) ? 'selected' : ''}>${esc(c)}</option>`).join('')}</select></div>
      <div class="field"><label>日期</label><input id="asfDate" type="date" value="${edit?.date || today()}"></div></div>
      <div class="field"><label>备注</label><input id="asfNote" value="${esc(edit?.note || '')}"></div>
      <div class="btn-row"><button class="btn ghost" id="asfCancel">取消</button><button class="btn" id="asfSave">${edit ? '保存修改' : '保存销售额'}</button></div>`);
    function cfgNowIncomeCat() { return (pmCfg().defaults?.incomeCategory || '兼职'); }
    const refreshAuto = (overwriteAmount) => {
      const accId = $('asfAccount').value;
      const q = rpProductConsumedQty($('asfProduct').value, accId);
      $('asfQty').value = q;
      const p = Math.round(parseFloat($('asfPrice').value || 0) * 100);
      if (overwriteAmount) $('asfAmount').value = (Math.round(q * p) / 100).toFixed(2);
    };
    $('asfProduct').onchange = () => { const dp = rpDefaultPrice($('asfProduct').value); if (dp != null) $('asfPrice').value = (dp / 100).toFixed(2); refreshAuto(true); };
    $('asfAccount').onchange = () => refreshAuto(true);
    $('asfPrice').oninput = () => refreshAuto(true);
    $('asfCancel').onclick = closeModal;
    $('asfSave').onclick = async () => {
      const amount = Math.round(parseFloat($('asfAmount').value || 0) * 100);
      if (amount <= 0) { toast('销售额必须大于 0'); return; }
      const prod = (ledger.products || []).find(p => p.id === $('asfProduct').value);
      const acc = rpAccounts().find(a => a.id === $('asfAccount').value);
      // store 入参金额单位为「元」
      const payload = { productId: $('asfProduct').value, productName: prod?.name || '', accountId: $('asfAccount').value || '',
        platformName: acc?.platform || '', qty: parseInt($('asfQty').value, 10) || 0,
        unitPrice: parseFloat($('asfPrice').value || 0), amount: amount / 100,
        date: $('asfDate').value, note: $('asfNote').value.trim(), category: $('asfCat').value || '其他', projectId: pmActiveProjectId || '' };
      if (edit) await Store.pmEditAppSale(edit.id, payload, cfg);
      else await Store.pmAppSale(payload, cfg);
      closeModal(); await renderProject(); toast(edit ? '销售额已更新' : '销售额已记入账本明细'); if (Sync.configured(cfg)) triggerSync();
    };
  }
  $('btnPmAppSale').onclick = () => pmAppSaleForm();
  $('btnPmAppSale2').onclick = () => pmAppSaleForm();

  // 预充值平台明细：消耗列表 + 销售额列表
  function renderAppRecharge() {
    const pid = pmActiveProjectId;
    const accName = id => (rpAccounts().find(a => a.id === id) || {}).platform || '—';
    const prodName = id => ((ledger.products || []).find(p => p.id === id && !p.deleted) || {}).name || '—';
    const consumes = (ledger.appConsumes || []).filter(x => !x.deleted && (!pid || x.projectId === pid))
      .sort((a, b) => String(b.date).localeCompare(String(a.date)));
    const cSum = consumes.reduce((s, x) => s + (x.amount || 0), 0);
    $('pmAppConsumeList').innerHTML = `<div class="pm-stats pm-stats-3" style="margin-bottom:8px">
        <div><div class="k">消耗笔数</div><div class="v">${consumes.length}</div></div>
        <div><div class="k">消耗总量</div><div class="v">${consumes.reduce((s, x) => s + (x.qty || 0), 0)}</div></div>
        <div><div class="k">消耗总额</div><div class="v down">${yuan2(cSum)}</div></div></div>` +
      (consumes.length ? consumes.map(x =>
        `<div class="pm-item" data-rpc="${x.id}"><div class="t">${esc(prodName(x.productId))} ×${x.qty} · ${yuan2(x.amount)}</div>
          <div class="s">${esc(x.date)} · ${esc(accName(x.accountId))} · 单价 ${yuan2(x.unitPrice)}${x.note ? ' · ' + esc(x.note) : ''} <span class="pm-row-actions"><button data-rpcedit="${x.id}">改</button><button data-rpcdel="${x.id}">作废</button></span></div></div>`
      ).join('') : '<div class="empty">暂无消耗记录</div>');
    const sales = (ledger.appSales || []).filter(x => !x.deleted && (!pid || x.projectId === pid))
      .sort((a, b) => String(b.date).localeCompare(String(a.date)));
    const sSum = sales.reduce((s, x) => s + (x.amount || 0), 0);
    const cTotal = consumes.reduce((s, x) => s + (x.amount || 0), 0);
    $('pmAppSaleList').innerHTML = `<div class="pm-stats pm-stats-3" style="margin-bottom:8px">
        <div><div class="k">销售额合计</div><div class="v up">${yuan2(sSum)}</div></div>
        <div><div class="k">消耗成本</div><div class="v down">${yuan2(cTotal)}</div></div>
        <div><div class="k">净额（售−耗）</div><div class="v ${sSum - cTotal >= 0 ? 'up' : 'down'}">${yuan2(sSum - cTotal)}</div></div></div>` +
      (sales.length ? sales.map(x =>
        `<div class="pm-item" data-rps="${x.id}"><div class="t">${esc(prodName(x.productId))} · 销售额 ${yuan2(x.amount)}</div>
          <div class="s">${esc(x.date)} · 数量 ${x.qty} · 单价 ${yuan2(x.unitPrice)}${x.note ? ' · ' + esc(x.note) : ''} <span class="pm-row-actions"><button data-rpsedit="${x.id}">改</button><button data-rpsdel="${x.id}">作废</button></span></div></div>`
      ).join('') : '<div class="empty">暂无销售额记录</div>');
    $('pmAppConsumeList').querySelectorAll('[data-rpcedit]').forEach(b => b.onclick = e => { e.stopPropagation(); pmAppConsumeForm(b.dataset.rpcedit); });
    $('pmAppConsumeList').querySelectorAll('[data-rpcdel]').forEach(b => b.onclick = async e => {
      e.stopPropagation(); if (!confirm('作废这条消耗？平台余额将按金额退回。')) return;
      await Store.pmVoidAppConsume(b.dataset.rpcdel, cfg); await renderProject(); toast('消耗已作废');
    });
    $('pmAppSaleList').querySelectorAll('[data-rpsedit]').forEach(b => b.onclick = e => { e.stopPropagation(); pmAppSaleForm(b.dataset.rpsedit); });
    $('pmAppSaleList').querySelectorAll('[data-rpsdel]').forEach(b => b.onclick = async e => {
      e.stopPropagation(); if (!confirm('作废这条销售额？对应账本收入流水将一并删除。')) return;
      await Store.pmVoidAppSale(b.dataset.rpsdel, cfg); await renderProject(); toast('销售额已作废');
    });
  }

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
        note: `${x.qty}件 × 单价${yuan(x.unitCost || 0)} · 运费${yuan(x.freight || 0)} · ${esc(x.supplier || '')}` }));
    // 销售流水（按产品）
    (ledger.sales || []).filter(x => !x.deleted && x.productId === productId)
      .sort((a, b) => String(b.date).localeCompare(String(a.date)))
      .forEach(x => rows.push({ date: x.date, kind: '销售', amount: x.income || 0, type: 'income',
        note: `${x.qty}件 · 成本${yuan(x.cost || 0)} · 利润${yuan(x.profit || 0)}` }));
    // 出库/用途
    (ledger.usage || []).filter(x => !x.deleted && x.productId === productId && x.usageType !== 'sale')
      .sort((a, b) => String(b.date).localeCompare(String(a.date)))
      .forEach(x => rows.push({ date: x.date, kind: { self_use: '自用', loss: '损耗', transfer_out: '调拨出库' }[x.usageType] || '出库',
        amount: x.cost || 0, type: 'expense', note: `${x.qty}件 · 成本结转` }));
    // v14.0 关联账户的充值/收益流水（用户核心诉求：充值/收益要在对应产品明细列出）
    const accName = p.accountName || '';
    const projFlows = accName ? (ledger.records || []).filter(r => !r.deleted && r.sourceModule === 'project_mgmt' &&
      (r.flowKind === 'recharge' || r.flowKind === 'platform_income') && r.accountName === accName) : [];
    projFlows.sort((a, b) => String(b.date).localeCompare(String(a.date)))
      .forEach(r => rows.push({ date: r.date, kind: r.flowKind === 'recharge' ? '充值' : '收益', amount: r.amount || 0,
        type: r.type, note: (r.note || '') + (r.accountName ? ' · ' + r.accountName : '') }));
    rows.sort((a, b) => String(b.date).localeCompare(String(a.date)));
    const totalIn = rows.filter(r => r.type === 'income').reduce((s, r) => s + r.amount, 0);
    const totalOut = rows.filter(r => r.type === 'expense').reduce((s, r) => s + r.amount, 0);
    const flowHtml = rows.length ? rows.map(r =>
      `<div class="pm-row"><span>${esc(r.date)} · <b>${esc(r.kind)}</b>${r.note ? '<br><span class="muted" style="font-size:11px">' + esc(r.note) + '</span>' : ''}</span>
        <span class="${r.type === 'income' ? 'up' : 'down'}">${r.type === 'income' ? '+' : '−'}${yuan(r.amount)}</span></div>`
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
  function pmProjectForm(id) {
    const p = id ? (ledger.projects || []).find(x => x.id === id) : null;
    const curF = p ? pmFeatures(p) : [];
    const featBoxes = PM_FEATURE_KEYS.map(k =>
      `<label class="mi-pm-toggle" style="flex:1 1 46%"><input type="checkbox" id="pmaf_${k}" ${curF.includes(k) ? 'checked' : ''}> ${esc(PM_FEATURE_LABELS[k] || k)}</label>`
    ).join('');
    // 模板 chips：内置 3 个 + 用户保存的自定义模板
    const customTpls = (pmCfg().customTemplates || []);
    const chips = Object.entries(PM_TEMPLATE_PRESETS).map(([k, fs]) =>
      `<button type="button" class="btn ghost small pm-tpl-chip" data-pmtpl="${k}" data-pmfeat="${fs.join(',')}">${{ recharge: '预充值收益', trade: '低买高卖', batch: '批量采购分销' }[k]}</button>`
    ).join('') + customTpls.map(t =>
      `<button type="button" class="btn ghost small pm-tpl-chip" data-pmtpl="custom" data-pmfeat="${(t.features || []).join(',')}">★ ${esc(t.name)}</button>`
    ).join('');
    // v13.0：库存来源只列出「有采购入库功能」的项目（预充值等纯流水项目无库存可共用）
    const otherProjects = (ledger.projects || []).filter(x => !x.deleted && (!p || x.id !== p.id) && pmFeatures(x).includes('purchase'));
    openModal(`<h3>${p ? '编辑项目' : '新建项目'}</h3>
      <div class="field"><label>项目名称</label><input id="pmfName" value="${esc(p?.name || '')}" placeholder="例如：2026 闲鱼数码倒卖"></div>
      ${p ? '' : `<div class="field"><label>从模板快速开始（点选后可再勾掉不要的功能）</label><div class="mi-pm-fields" style="margin-top:6px">${chips}</div></div>`}
      <div class="field"><label>功能模块（决定项目专属页面的看板与快捷操作）</label>
        <div class="mi-pm-fields" style="margin-top:6px">${featBoxes}</div>
        <div class="hint" style="margin-top:6px">收支流水=记充值/录入收益；采购入库/库存出库/销售记账=低买高卖链路；多维检索=按时间/类型查全部成本利润。随时可回来增删。</div>
      </div>
      <div class="field" id="pmfInvWrap" style="display:none"><label>库存来源 / 挪用采购项目产品为自用</label><select id="pmfInvSource">
        <option value="">我自己采购入库</option>
        ${otherProjects.map(x => `<option value="${x.id}" ${p?.invSource === x.id ? 'selected' : ''}>挪用「${esc(x.name)}」采购的产品（为本项目自用/销售）</option>`).join('')}
      </select><div class="hint" style="margin-top:4px">选择某个采购项目后，本项目出库/自用时可直接使用对方入库的货，<b>无需每笔手填</b>；这部分<b>消耗成本自动划归本项目</b>，对方项目同步生成「调拨出库」留痕。本项目需要另外付费的部分，用快捷操作里的「记充值 / 录入收益 / 录入支出」直接录入，不涉及预付款与采购变动，会同步到账本明细。一次配置长期复用。</div></div>
      <div class="row"><div class="field"><label>分类</label><input id="pmfCat" value="${esc(p?.category || '')}" placeholder="副业/爱好/家庭"></div>
      <div class="field"><label>状态</label><select id="pmfStatus">
        <option value="active" ${(p?.status || 'active') === 'active' ? 'selected' : ''}>进行中</option>
        <option value="done" ${p?.status === 'done' ? 'selected' : ''}>完成</option>
        <option value="paused" ${p?.status === 'paused' ? 'selected' : ''}>暂停</option>
        <option value="archived" ${p?.status === 'archived' ? 'selected' : ''}>归档</option>
      </select></div></div>
      <div class="row"><div class="field"><label>开始日期</label><input id="pmfStart" type="date" value="${esc(p?.startDate || '')}"></div>
      <div class="field"><label>结束日期</label><input id="pmfEnd" type="date" value="${esc(p?.endDate || '')}"></div></div>
      <div class="row"><div class="field"><label>预算（元）</label><input id="pmfBudget" type="number" step="0.01" value="${p?.budget != null ? (p.budget / 100).toFixed(2) : ''}"></div>
      <div class="field"><label>手续费率%（闲鱼自动计费，留空用全局）</label><input id="pmfRate" type="number" step="0.1" min="0" value="${p?.feeRate != null ? p.feeRate : ''}" placeholder="${pmCfg().xianyuRate != null ? pmCfg().xianyuRate : 1.6}"></div></div>
      <div class="field"><label>别名/关键字（逗号分隔，供智能录入识别）</label><input id="pmfAlias" value="${esc((p?.aliasKeywords || []).join(','))}" placeholder="闲鱼,二手数码"></div>
      <div class="field"><label>备注</label><input id="pmfNote" value="${esc(p?.note || '')}"></div>
      ${p ? '' : `<div class="mi-pm"><label class="mi-pm-toggle"><input type="checkbox" id="pmfSaveTpl"> 把这套功能组合保存为模板，以后新建直接用</label>
      <div class="field" id="pmfTplNameWrap" style="display:none;margin-top:6px"><label>模板名称</label><input id="pmfTplName" placeholder="例如：代购跑腿"></div></div>`}
      <div class="btn-row">${p ? '<button class="btn danger" id="pmfDel">删除</button>' : ''}<button class="btn ghost" id="pmfCancel">取消</button><button class="btn" id="pmfSave">保存</button></div>`);
    const syncInv = () => {
      const need = $('pmaf_inventory').checked || $('pmaf_sale').checked;
      $('pmfInvWrap').style.display = need ? 'block' : 'none';
    };
    PM_FEATURE_KEYS.forEach(k => { const el = $('pmaf_' + k); if (el) el.onchange = syncInv; });
    syncInv();
    document.querySelectorAll('.pm-tpl-chip').forEach(b => b.onclick = () => {
      const fs = (b.dataset.pmfeat || '').split(',');
      PM_FEATURE_KEYS.forEach(k => { const el = $('pmaf_' + k); if (el) el.checked = fs.includes(k); });
      syncInv();
    });
    if ($('pmfSaveTpl')) $('pmfSaveTpl').onchange = () => { $('pmfTplNameWrap').style.display = $('pmfSaveTpl').checked ? 'block' : 'none'; };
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
      const data = {
        id: p?.id || Store.uuid(), name, category: $('pmfCat').value.trim(), status: $('pmfStatus').value,
        ptype, features, invSource: $('pmfInvSource')?.value || '',
        feeRate: $('pmfRate').value !== '' ? Math.max(0, parseFloat($('pmfRate').value) || 0) : null,
        startDate: $('pmfStart').value, endDate: $('pmfEnd').value,
        budget: $('pmfBudget').value ? Math.round(parseFloat($('pmfBudget').value) * 100) : null,
        aliasKeywords: $('pmfAlias').value.split(/[,，]/).map(s => s.trim()).filter(Boolean),
        note: $('pmfNote').value.trim()
      };
      await Store.pmUpsert('projects', data, cfg);
      // 保存为自定义模板（只对新建）
      if (!p && $('pmfSaveTpl')?.checked && $('pmfTplName')?.value.trim()) {
        const c = pmCfg();
        const tpls = (c.customTemplates || []).slice();
        tpls.push({ id: Store.uuid(), name: $('pmfTplName').value.trim(), features: features.slice() });
        await Store.pmConfig({ customTemplates: tpls }, cfg);
      }
      pmActiveProjectId = data.id; pmView = 'detail'; pmtab = 'board';
      closeModal(); await renderProject(); toast('项目已保存');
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
    const accts = (ledger.prepaid || []).filter(x => !x.deleted && x.kind === 'account');
    $('pmAccountList').innerHTML = accts.length ? accts.map(a => {
      const txns = (ledger.prepaid || []).filter(t => !t.deleted && t.kind === 'txn' && t.accountId === a.id);
      return `<div class="pm-item" data-pmacct="${a.id}"><div class="t">💳 ${esc(a.platform)} ${a.ident ? '· ' + esc(a.ident) : ''}<span class="pm-inv-arrow">›</span></div>
        <div class="s">余额 ${yuan(a.balance || 0)} · ${txns.length} 笔流水</div></div>`;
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
        <div><div class="k">当前余额</div><div class="v">${yuan(a.balance || 0)}</div></div>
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
    openModal(`<h3>${a ? '编辑账户' : '添加预充值账户'}</h3>
      <div class="field"><label>平台名称</label><input id="pafPlatform" value="${esc(a?.platform || '')}" placeholder="闲鱼/批发商"></div>
      <div class="field"><label>账户标识</label><input id="pafIdent" value="${esc(a?.ident || '')}" placeholder="账号/备注"></div>
      <div class="field"><label>初始余额（元）</label><input id="pafBal" type="number" step="0.01" value="${a?.balance != null ? (a.balance / 100).toFixed(2) : '0'}"></div>
      <div class="btn-row">${a ? '<button class="btn danger" id="pafDel">删除</button>' : ''}<button class="btn ghost" id="pafCancel">取消</button><button class="btn" id="pafSave">保存</button></div>`);
    $('pafCancel').onclick = closeModal;
    if (a) $('pafDel').onclick = async () => { if (!confirm('删除账户？')) return; await Store.pmRemove('prepaid', a.id, cfg); closeModal(); await renderProject(); };
    $('pafSave').onclick = async () => {
      const platform = $('pafPlatform').value.trim();
      if (!platform) { toast('请填平台名称'); return; }
      await Store.pmUpsert('prepaid', { id: a?.id || Store.uuid(), kind: 'account', platform, ident: $('pafIdent').value.trim(), balance: Math.round(parseFloat($('pafBal').value || 0) * 100) }, cfg);
      closeModal(); await renderProject(); toast('账户已保存');
    };
  }
  $('btnPmAddAccount').onclick = () => pmAccountForm();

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
    sel.innerHTML = list.map(a => `<option value="${a.id}" ${a.id === selected ? 'selected' : ''}>${esc(a.platform)}（余额 ${yuan(a.balance || 0)}）</option>`).join('') || '<option value="">无账户</option>';
  }
  function renderPmPurchases() {
    // 详情页只看本项目；列表视图（检索等）看全部
    let list = (ledger.purchases || []).filter(x => !x.deleted);
    if (pmView === 'detail') list = list.filter(x => x.projectId === pmActiveProjectId);
    list = list.sort((a, b) => String(b.date).localeCompare(String(a.date)));
    $('pmPurchaseList').innerHTML = list.length ? list.map(p => {
      const prod = (ledger.products || []).find(x => x.id === p.productId && !x.deleted)?.name || '—';
      const pay = p.payType === 'balance' ? '余额' : (p.payType === 'card' ? '银行卡' : '现金');
      return `<div class="pm-item"><div class="t">${esc(prod)} ×${p.qty} · ${yuan(p.total)}</div>
        <div class="s">${esc(p.date)} · ${pay} · 供应商 ${esc(p.supplier || '—')} · 单位成本 ${yuan(p.unitCost)}
          <span class="pm-row-actions"><button data-pmpedit="${p.id}">修改</button><button data-pmpvoid="${p.id}">作废</button></span></div></div>`;
    }).join('') : '<div class="empty">暂无采购单</div>';
    $('pmPurchaseList').querySelectorAll('[data-pmpedit]').forEach(b => b.onclick = e => { e.stopPropagation(); pmPurchaseEditForm(b.dataset.pmpedit); });
    $('pmPurchaseList').querySelectorAll('[data-pmpvoid]').forEach(b => b.onclick = async e => {
      e.stopPropagation();
      if (!confirm('作废这张采购单？对应库存将回退、账本支出流水将删除；若已被出库/销售消耗则不能作废。')) return;
      try { await Store.pmVoidPurchase(b.dataset.pmpvoid, cfg); await renderProject(); toast('采购单已作废，库存已回退'); if (Sync.configured(cfg)) triggerSync(); }
      catch (err) { toast(err.message || '作废失败'); }
    });
  }

  // 编辑采购单：批次未消耗可改数量/金额并同步库存与流水；已消耗只允许改供应商/备注/日期
  function pmPurchaseEditForm(id) {
    const p = (ledger.purchases || []).find(x => x.id === id && !x.deleted);
    if (!p) return;
    const batches = (ledger.inventory || []).filter(b => !b.deleted && b.purchaseId === id);
    const locked = batches.some(b => (b.inQty || 0) !== (b.remainQty || 0));
    openModal(`<h3>修改采购单</h3>
      ${locked ? `<div class="hint" style="background:rgba(255,150,0,.1);border-left:3px solid #f90;padding:8px 10px">该批次已被出库/销售消耗，<b>数量与金额不可修改</b>（避免库存错乱）；只能改供应商 / 备注 / 日期。如需调整请作废未消耗部分或重新录入。</div>` : ''}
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
        if ((acc.balance || 0) < Math.round(total * 100)) { toast('账户余额不足（需 ' + yuan(Math.round(total * 100)) + '）'); return; }
      }
      // 1) 入库（移动加权平均，运费计入成本）—— Store 层入参为「元」，内部统一转分
      await Store.pmPurchaseIn({
        projectId: $('pufProject').value, productId: $('pufProduct').value,
        qty, unitPrice: parseFloat($('pufPrice').value) || 0,
        total, freight,
        supplier: $('pufSupplier').value.trim(), date: $('pufDate').value,
        payType, accountId, note: $('pufNote').value.trim()
      }, cfg);
      // 2) 总账流水：无论现金/银行卡/余额，采购成本都记一笔支出流水
      //    （预充值账户是独立 prepaid 实体，记支出不会重复扣其余额，成本在明细可查）
      const prod = (ledger.products || []).find(p => p.id === $('pufProduct').value);
      await Store.addRecord({
        type: 'expense', amount: total,
        category: '购物', note: '采购 ' + (prod?.name || '') + ' ×' + qty + (payType === 'balance' ? '（余额支付）' : ''),
        date: $('pufDate').value, sourceModule: 'project_mgmt', sourceType: 'purchase', sourceId: '',
        projectId: $('pufProject').value || '', flowKind: 'purchase', unitFixed: true
      }, cfg);
      if (payType === 'balance') {
        // 额外扣减余额并记余额流水（成本支出流水已记上面）
        const acc = (ledger.prepaid || []).find(a => a.id === accountId);
        await Store.pmUpsert('prepaid', { id: acc.id, kind: 'account', platform: acc.platform, ident: acc.ident, balance: (acc.balance || 0) - Math.round(total * 100) }, cfg);
        await Store.pmUpsert('prepaid', { id: Store.uuid(), kind: 'txn', accountId, type: 'consume', amount: Math.round(total * 100), date: $('pufDate').value, note: '余额采购 ' + (prod?.name || '') + ' ×' + qty }, cfg);
      }
      // 记住上次选择
      await Store.pmConfig({ lastUsed: Object.assign({}, pmCfg().lastUsed, { product: $('pufProduct').value, supplier: $('pufSupplier').value.trim(), payType }) }, cfg);
      closeModal(); await renderProject(); toast('已入库并记一笔采购支出' + (payType === 'balance' ? '（余额已扣）' : ''));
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
  function pmRechargeForm() {
    const accts = (ledger.prepaid || []).filter(x => !x.deleted && x.kind === 'account');
    const lastAcc = pmCfg().lastUsed?.accountName || '';
    const defaultName = lastAcc || accts[0]?.platform || '';
    openModal(`<h3>预充值</h3>
      <div class="field"><label>账户名称（可自定义，直接输入即可）</label>
        <input id="prfAccountName" list="prfAcctList" value="${esc(defaultName)}" placeholder="例如：闲鱼小号 / 微信零钱 / 批发商A">
        <datalist id="prfAcctList">${accts.map(a => `<option value="${esc(a.platform)}">`).join('')}</datalist>
        <div class="hint" style="margin-top:4px">直接输入新名称会自动创建账户，无需先去「预充值账户」添加；已有的账户会出现在建议列表里。</div>
      </div>
      <div class="row"><div class="field"><label>金额（元）</label><input id="prfAmount" type="number" step="0.01"></div>
      <div class="field"><label>手续费（元）</label><input id="prfFee" type="number" step="0.01" value="0"></div></div>
      <div class="field"><label>日期</label><input id="prfDate" type="date" value="${today()}"></div>
      <div class="btn-row"><button class="btn ghost" id="prfCancel">取消</button><button class="btn" id="prfSave">充值</button></div>`);
    $('prfCancel').onclick = closeModal;
    $('prfSave').onclick = async () => {
      const nm = $('prfAccountName').value.trim();
      if (!nm) { toast('请填账户名称'); return; }
      const amt = Math.round(parseFloat($('prfAmount').value || 0) * 100);
      const fee = Math.round(parseFloat($('prfFee').value || 0) * 100);
      if (amt <= 0) { toast('请填金额'); return; }
      const acc = await pmEnsureAccountByName(nm, cfg);
      await Store.pmUpsert('prepaid', { id: acc.id, kind: 'account', platform: acc.platform, ident: acc.ident, balance: (acc.balance || 0) + amt }, cfg);
      await Store.pmUpsert('prepaid', { id: Store.uuid(), kind: 'txn', accountId: acc.id, type: 'recharge', amount: amt, fee, date: $('prfDate').value, note: '预充值 · ' + nm }, cfg);
      const curRechargeProj = (ledger.projects || []).find(p => p.ptype === 'recharge' && !p.deleted && p.id === pmActiveProjectId) ||
        (ledger.projects || []).find(p => p.ptype === 'recharge' && !p.deleted);
      await Store.addRecord({ type: 'expense', amount: (amt + fee) / 100, category: '其他', note: '预充值 ' + acc.platform + (fee ? '（手续费 ' + yuan(Math.round(fee * 100)) + '）' : ''), date: $('prfDate').value, sourceModule: 'project_mgmt', sourceType: 'recharge', sourceId: acc.id, projectId: curRechargeProj?.id || pmActiveProjectId || '', flowKind: 'recharge', accountName: acc.platform, unitFixed: true }, cfg);
      await Store.pmConfig({ lastUsed: Object.assign({}, pmCfg().lastUsed, { accountName: acc.platform }) }, cfg);
      closeModal(); await renderProject(); toast('已充值到「' + acc.platform + '」并记一笔支出流水'); if (Sync.configured(cfg)) triggerSync();
    };
  }
  $('btnPmRecharge').onclick = pmRechargeForm;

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
    const srcName = proj?.invSource ? ((ledger.projects || []).find(x => x.id === proj.invSource && !x.deleted)?.name || '') : '';
    const prods = (ledger.products || []).filter(p => !p.deleted && Store.pmStockOf(ledger.inventory, p.id).qty > 0);
    if (!prods.length) { toast('暂无可出库库存'); return; }
    const expenseCats = (ledger.categories?.expense || []).map(c => typeof c === 'string' ? c : c.name);
    const srcLabel = p => { // 共用库存来源标注
      if (!srcName) return '';
      const fromSrc = (ledger.purchases || []).some(x => !x.deleted && x.projectId === proj.invSource && x.productId === p.id);
      return fromSrc ? `（来自「${srcName}」）` : '';
    };
    openModal(`<h3>出库 / 用途</h3>
      ${srcName ? `<div class="hint">本项目共用「${srcName}」的库存，出库成本按批次实际价自动划归本项目，对方项目自动生成「调拨出库」留痕。</div>` : ''}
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
      await Store.pmUpsert('usage', { id: Store.uuid(), productId, qty: res.consumed, usageType, expenseCategory: usageType === 'self_use' ? category : null, cost: res.cost, date, projectId: pmActiveProjectId || '', fromProjectIds: srcIds.length ? srcIds : undefined, unitFixed: true }, cfg);
      // 自用：生成总账支出流水（分类=所选支出分类，金额=成本），不产生收入；跨项目挪用时备注注明来源
      if (usageType === 'self_use') {
        const name = (ledger.products || []).find(p => p.id === productId)?.name || '';
        await Store.addRecord({ type: 'expense', amount: res.cost / 100, category, note: '自用 ' + name + ' ×' + qty + (srcNames.length ? '（挪用 ' + srcNames.join('、') + ' 库存，成本划归本项目）' : ''), date, sourceModule: 'project_mgmt', sourceType: 'self_use', sourceId: productId, projectId: pmActiveProjectId || '', flowKind: 'self_use', unitFixed: true }, cfg);
      }
      closeModal(); await renderProject();
      toast(usageType === 'self_use' ? '已出库并记一笔支出（分类：' + category + '）' + (srcNames.length ? '，成本已划归本项目' : '') : '已出库' + (srcNames.length ? '，成本已划归本项目' : ''));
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
    const incomeCats = (ledger.categories?.income || []).map(c => typeof c === 'string' ? c : c.name);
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
      <div class="field"><label>收入分类</label><select id="safCat"><option value="">请选择</option>${incomeCats.map(c => `<option value="${esc(c)}" ${c === (cfgNow.defaults?.incomeCategory || '兼职') ? 'selected' : ''}>${esc(c)}</option>`).join('')}</select></div></div>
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
      const saleId = Store.uuid();
      await Store.pmUpsert('sales', {
        id: saleId, projectId: $('safProject').value, productId, qty,
        price: Math.round((parseFloat($('safPrice').value) || 0) * 100), fee: d.fee, freight: d.freight,
        platform: autoFee() ? '闲鱼' : ($('safPlatform')?.value || cfgNow.defaults?.platform || ''), buyer: $('safBuyer')?.value || '',
        feeMode: $('safFeeMode').value,
        income: d.sales - d.fee, cost: res.cost, profit: d.profit,
        category: $('safCat').value || '其他', date: $('safDate').value, unitFixed: true
      }, cfg);
      // 总账流水：按实际到账净额记收入；成本与利润写入备注，保证"扣成本产利润"可查
      await Store.addRecord({
        type: 'income', amount: (d.sales - d.fee) / 100,
        category: $('safCat').value || '兼职',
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
  const PM_TYPE_NAMES = { purchase: '采购', sale: '销售', self_use: '自用', loss: '损耗', transfer_out: '调拨', recharge: '充值', income: '收益', consume: '余额消费' };
  function pmSearchRows() {
    const kw = ($('pmSearchText')?.value || '').trim();
    const proj = $('pmSearchProject')?.value || '';
    const type = $('pmSearchType')?.value || '';
    const from = $('pmSearchFrom')?.value || '';
    const to = $('pmSearchTo')?.value || '';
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
    (ledger.prepaid || []).filter(x => !x.deleted && x.kind === 'txn').forEach(t => rows.push({
      src: 'prepaid', type: t.type === 'recharge' ? 'recharge' : 'consume', date: t.date, project: '', product: '',
      qty: '', amount: t.amount, note: t.note || '', id: t.id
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
      if (type && r.type !== type) return false;
      if (proj && r.project !== projName(proj)) return false;
      if (from && String(r.date) < from) return false;
      if (to && String(r.date) > to) return false;
      if (kw && (r.product + r.project + r.note + r.id).indexOf(kw) < 0) return false;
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
    const net = (salesIncome + incomeTotal) - (invest + usageCost + rechargeTotal);
    const cells = [
      { k: '记录条数', v: rows.length + ' 条' },
      { k: '采购投入', v: yuan(invest), cls: 'down' },
      { k: '销售收入', v: yuan(salesIncome) },
      { k: '销售毛利', v: yuan(grossProfit), cls: grossProfit >= 0 ? 'up' : 'down' },
      { k: '毛利率', v: (salesIncome > 0 ? Math.round(grossProfit / salesIncome * 100) : 0) + '%' },
      { k: '自用/损耗成本', v: yuan(usageCost), cls: 'down' },
      { k: '累计充值', v: yuan(rechargeTotal), cls: 'down' },
      { k: '累计收益', v: yuan(incomeTotal), cls: 'up' },
      { k: '净额（收入−支出）', v: yuan(net), cls: net >= 0 ? 'up' : 'down' }
    ];
    if (transfer.length) cells.push({ k: '调拨出库（内部结转）', v: transfer.length + ' 笔 · ' + yuan(sum(transfer, 'amount')) });
    return cells;
  }
  function renderPmSearch() {
    const rows = pmSearchRows();
    const cells = pmSearchSummary(rows);
    const projSel = $('pmSearchProject');
    const scopeName = projSel && projSel.value ? (projSel.options[projSel.selectedIndex]?.textContent || '选中项目') : '全部项目';
    if ($('pmSearchScope')) $('pmSearchScope').textContent = '范围：' + scopeName;
    if ($('pmSearchStatScope')) $('pmSearchStatScope').textContent = rows.length + ' 条记录 · ' + scopeName;
    if ($('pmSearchCount')) $('pmSearchCount').textContent = '共 ' + rows.length + ' 条';
    if ($('pmSearchStats')) $('pmSearchStats').innerHTML = `<div class="pm-stats">${cells.map(c => `<div><div class="k">${c.k}</div><div class="v ${c.cls || ''}">${c.v}</div></div>`).join('')}</div>`;
    const typeCls = { purchase: 'tt-buy', sale: 'tt-sell', self_use: 'tt-use', loss: 'tt-loss', transfer_out: 'tt-transfer', recharge: 'tt-recharge', income: 'tt-income', consume: 'tt-consume' };
    $('pmSearchResult').innerHTML = rows.length ? rows.map(r =>
      `<div class="pm-row pm-srow"><span><span class="pm-type-tag ${typeCls[r.type] || ''}">${PM_TYPE_NAMES[r.type] || r.type}</span>${r.project ? '<span class="pm-proj-tag">' + esc(r.project) + '</span>' : ''}${r.note ? '<span class="pm-snote">' + esc(r.note) + '</span>' : ''}<br><span class="muted" style="font-size:11px">${esc(r.date)}${r.product ? ' · ' + esc(r.product) : ''}${r.accountName ? ' · ' + esc(r.accountName) : ''}</span></span>
       <span class="${r.type === 'income' || r.type === 'sale' ? 'up' : 'down'}" style="font-weight:700;white-space:nowrap">${r.type === 'income' || r.type === 'sale' ? '+' : '−'}${yuan(r.amount)}${r.profit != null ? '<br><small>利润 <b class="' + (r.profit >= 0 ? 'up' : 'down') + '">' + yuan(r.profit) + '</b></small>' : ''}</span></div>`
    ).join('') : '<div class="empty">无匹配结果，试试调整筛选条件</div>';
  }
  $('btnPmSearch').onclick = renderPmSearch;
  $('btnPmSearchReset').onclick = () => {
    ['pmSearchText', 'pmSearchFrom', 'pmSearchTo'].forEach(id => { if ($(id)) $(id).value = ''; });
    if ($('pmSearchProject')) $('pmSearchProject').value = '';
    if ($('pmSearchType')) $('pmSearchType').value = '';
    renderPmSearch();
  };
  // v15.0 筛选条件变化即刷新统计与结果（无需每次点查询）
  ['pmSearchText', 'pmSearchProject', 'pmSearchType', 'pmSearchFrom', 'pmSearchTo'].forEach(id => {
    const el = $(id); if (!el) return;
    el.addEventListener(el.tagName === 'SELECT' || el.type === 'date' ? 'change' : 'input', renderPmSearch);
  });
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
    if ($('pmDefExpenseCat')) $('pmDefExpenseCat').value = c.defaults?.expenseCategory || '';
    if ($('pmDefIncomeCat')) $('pmDefIncomeCat').value = c.defaults?.incomeCategory || '';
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
    ledger.pmConfig = await Store.pmConfig({ defaults: {
      platform: $('pmDefPlatform').value.trim(), expenseCategory: $('pmDefExpenseCat').value.trim(),
      incomeCategory: $('pmDefIncomeCat').value.trim(), project: $('pmDefProject').value
    } }, cfg);
    toast('默认值已保存');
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
    const sProj = $('pmSearchProject');
    if (sProj) {
      const cur = sProj.value;
      sProj.innerHTML = '<option value="">全部项目</option>' + (ledger.projects || []).filter(p => !p.deleted).map(p => `<option value="${p.id}">${esc(p.name)}</option>`).join('');
      sProj.value = cur;
    }
    applyPmTheme();
  }

  // ---------- 启动 ----------
  (async function init() {
    cfg = await Store.getConfig();
    ledger = await Store.getLedger();
    activeBook = await Store.getActiveBook();
    $('date').value = today();
    refreshHeader();
    renderEmptyBookGuide();
    renderCategories(); renderAccountOptions(); renderPaymentMethods();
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
    if ('serviceWorker' in navigator) navigator.serviceWorker.register('sw.js').catch(() => {});
  })();
})();
