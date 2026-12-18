/* ============================================================
 * 轻账本 · 本地数据层 (store.js)  v4 — 多账本
 * ------------------------------------------------------------
 * 设计目标（健壮性）：
 *  1. 本地优先：所有写操作先落 IndexedDB，再交给同步层异步推送。
 *  2. 实体级合并：账目/资产/负债/借欠款都是带 id+updatedAt+deleted 的实体，
 *     多端按时间戳合并，删除用墓碑，不会被"复活"。
 *  3. 金额以「分」为整数存储，杜绝浮点误差。
 *  4. 多账本：每个账本 = 独立数据槽位 + 独立 GitHub 定位 + 可选密码加密。
 *     账本注册表(books)可同步到 GitHub，但 token/密码永不上传。
 *
 * IndexedDB key 布局：
 *   config             全局配置（设备、token、当前账本id、同步开关）
 *   books              账本注册表数组
 *   ledger:<bookId>    每个账本的数据
 * ============================================================ */
(function (global) {
  'use strict';

  const DB_NAME = 'qing_ledger_db';
  const DB_VERSION = 2;
  const STORE = 'kv';
  const KEY_CONFIG = 'config';
  const KEY_BOOKS = 'books';
  const KEY_LEDGER = 'ledger';            // 旧版单账本（迁移用）
  const SCHEMA = 4;
  const REGISTRY_PATH = 'registry/books.json';

  let _db = null;
  const _passwords = new Map(); // 内存中的账本密码，永不落地

  function openDB() {
    return new Promise((resolve, reject) => {
      if (_db) return resolve(_db);
      const req = indexedDB.open(DB_NAME, DB_VERSION);
      req.onupgradeneeded = () => {
        const db = req.result;
        if (!db.objectStoreNames.contains(STORE)) db.createObjectStore(STORE);
      };
      req.onsuccess = () => { _db = req.result; resolve(_db); };
      req.onerror = () => reject(req.error);
    });
  }
  function txGet(key) {
    return openDB().then(db => new Promise((resolve, reject) => {
      const r = db.transaction(STORE, 'readonly').objectStore(STORE).get(key);
      r.onsuccess = () => resolve(r.result);
      r.onerror = () => reject(r.error);
    }));
  }
  function txPut(key, value) {
    return openDB().then(db => new Promise((resolve, reject) => {
      const t = db.transaction(STORE, 'readwrite');
      t.objectStore(STORE).put(value, key);
      t.oncomplete = () => resolve(value);
      t.onerror = () => reject(t.error);
    }));
  }
  function txDel(key) {
    return openDB().then(db => new Promise((resolve, reject) => {
      const t = db.transaction(STORE, 'readwrite');
      t.objectStore(STORE).delete(key);
      t.oncomplete = () => resolve();
      t.onerror = () => reject(t.error);
    }));
  }
  function uuid() {
    if (global.crypto && crypto.randomUUID) return crypto.randomUUID();
    return 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, c => {
      const r = Math.random() * 16 | 0;
      return (c === 'x' ? r : (r & 0x3 | 0x8)).toString(16);
    });
  }
  function nowISO() { return new Date().toISOString(); }
  function fen(v) { const n = Math.round(Number(v) * 100); return isFinite(n) ? n : 0; }

  function defaultCategories() {
    return {
      expense: ['餐饮', '交通', '购物', '居住', '娱乐', '医疗', '教育', '人情', '旅行', '其他'],
      income: ['工资', '奖金', '兼职', '理财', '红包', '报销', '其他']
    };
  }

  // v12.0 功能模块集：项目按勾选的功能决定专属页面（看板/快捷操作/子页）
  // ALL_PM_FEATURES: flow=收支流水(充值/收益) purchase=采购入库 inventory=库存与出库(自用/损耗) sale=销售记账 search=多维检索
  const ALL_PM_FEATURES = ['flow', 'purchase', 'inventory', 'sale', 'search'];
  // v11.0 三种预设项目模板（固定 id → 跨设备同步按 id 合并天然去重）
  // ptype: recharge=预充值收益 / trade=低买高卖(闲鱼) / batch=批量采购分销(含自用) / custom=自定义
  const PRESET_PROJECTS = [
    { id: 'preset-recharge', name: '预充值收益', ptype: 'recharge', category: '资金', status: 'active', feeRate: null, features: ['flow', 'search'], invSource: '', note: '只需记每一笔流水：先给平台账户充值，再录入每笔收益；净收益=收益−充值。不需要采购/库存/销售。' },
    { id: 'preset-trade', name: '低买高卖', ptype: 'trade', category: '交易', status: 'active', feeRate: 1.6, features: ['purchase', 'inventory', 'sale', 'search'], invSource: '', note: '采购录入→库存→出库→销售；闲鱼按费率自动算手续费，其他平台手填；检索可查全部成本利润。' },
    { id: 'preset-batch', name: '批量采购分销', ptype: 'batch', category: '分销', status: 'active', feeRate: 1.6, features: ['purchase', 'inventory', 'sale', 'search'], invSource: '', note: '采购一批，部分自用(成本转支出)、部分卖出；可在设置里选择共用其他项目采购入库的库存。' }
  ];
  function freshPresetProjects() {
    const ts = nowISO();
    return PRESET_PROJECTS.map(p => ({
      id: p.id, createdAt: ts, updatedAt: ts, createdBy: null, deleted: false,
      name: p.name, ptype: p.ptype, category: p.category, status: p.status,
      feeRate: p.feeRate, features: (p.features || ALL_PM_FEATURES).slice(), invSource: p.invSource || '',
      note: p.note, startDate: '', endDate: '',
      budget: null, aliasKeywords: [], preseed: true
    }));
  }
  const PROJECT_TYPES = {
    recharge: '预充值收益', trade: '低买高卖', batch: '批量采购分销', custom: '自定义项目', general: '通用项目'
  };

  function createLedger(name) {
    return {
      schemaVersion: SCHEMA,
      ledgerId: uuid(),
      displayName: name || '我的账本',
      deviceId: null,
      devices: {},
      createdAt: nowISO(),
      updatedAt: nowISO(),
      records: [],
      accounts: [],
      liabilities: [],
      loans: [],
      goldTrades: [],
      goldPrice: null,
      categories: defaultCategories(),
      budgets: {},
      splitPeople: ['我', '家人', '朋友'],
      feeRate: 1.6,
      // v16.0 支付方式（付款渠道/账户：支付宝、微信、某行银行卡/信用卡等）
      paymentMethods: ['现金', '支付宝', '微信', '银行卡', '信用卡'],
      lastPaymentMethod: '',
      // v17.3 支付方式可改名/删除：删除墓碑 + 添加时间，跨设备合并时以时间较晚者为准，删除不再被并集复活
      paymentMethodTombstones: [],   // [{ name, deletedAt }]
      paymentMethodAddedAt: {},      // { [name]: ISO } 老账本补 1970，任何删除都能盖过
      conflicts: [],
      // ===== 项目管理（v9.0）=====
      projects: freshPresetProjects(), // v11.0 内置三个预设项目（可删除，删后不再自动播种）
      pmSeeded: true,     // 预设项目播种标记：删除预设后不再复活
      products: [],       // 产品库
      prepaid: [],        // 预充值账户及流水（账户 kind=account / 流水 kind=txn）
      purchases: [],      // 采购单
      inventory: [],      // 库存批次（移动加权平均）
      usage: [],          // 出库/用途记录（self_use/sale/loss）
      sales: [],          // 销售单
      // v17.5 预充值消耗/销售额（recharge 平台加价转卖链路）
      appConsumes: [],    // 预充值消耗：{ id, accountId, itemId, productId, qty, unitPrice(分), amount(分), date, note }
      appSales: [],       // 预充值销售额：{ id, accountId, itemId, productId, qty, unitPrice(分), amount(分), date, note }
      // v17.6 消耗产品（v17.8 提升为独立板块「消耗产品」，全局可编辑，项目/平台通过 itemRefs 引用）
      // { id, projectId(仅记录创建来源，可为空), name, mode:'fixed'|'variable', prices:[{label,price}],
      //   salePrices:[{label,price}], sourceType:'custom'|'inventory'|'project', sourceId, note }
      projectItems: [],
      // v17.8 充值记录（权威实体）：与账本明细 records、平台余额流水 prepaid(kind=txn) 三方联动
      // { id, accountId, projectId, platformName, amount, fee, date, note, category, flowRecordId, txnId }
      recharges: [],
      // v17.9 收益记录（权威实体）：项目「录入收益」与预充值平台共用同一份单据，双向联动
      // { id, accountId, projectId, platformName, amount, date, note, category, flowRecordId, txnId }
      platformIncomes: [],
      pmRules: [],        // 智能录入规则（学习/手动）
      pmConfig: null,     // 字段自定义与公式配置（单对象）— 默认见 defaultPMConfig()
      // ===== 资产负债 / 分期摊还（v19.0）=====
      installments: [],        // 贷款台账 [{id,name,type,principal(分),startDate,periods,method,policy,rebase,liabilityAccountId,payAccountId,note}]
      rateHistories: [],       // 利率历史 [{id,loanId,startPeriod,annualRate}]
      installmentOverrides: [],// 逐期状态覆盖 [{id,loanId,period,status,actualDate,actualAmount}]
      installParams: null      // 参数（对象）：policy/rebase/tolerance/monthlyIncome/currency — 默认见 defaultInstallParams()
    };
  }

  // 资产负债模块默认参数
  function defaultInstallParams() {
    return { policy: 'A', rebase: 'keep_term', tolerance: 0.01, monthlyIncome: 0, currency: 'CNY' };
  }

  // 项目管理默认配置（字段显隐/排序/别名/默认值 + 公式 + 默认分类）
  function defaultPMConfig() {
    return {
      fieldVisibility: {},   // { sale: { buyer:false, freight:true }, ... }
      fieldOrder: {},        // { sale: ['date','product','qty','price','fee',...] }
      fieldAliases: {},      // { fee: '闲鱼抽成', buyer: '买家' }
      defaults: {},          // { project:'', platform:'闲鱼', expenseCategory:'日用', incomeCategory:'兼职' }
      formula: '({销售额}-{手续费})-{成本}-{运费}',
      freightInCost: true,   // 运费计入产品成本
      xianyuRate: 1.6,      // v11.0 闲鱼手续费率（%），可在自定义里修改
      lastUsed: {},          // 上次选择（项目/产品/账户/分类/平台）
      theme: 'light',
      fontSize: 'normal',
      customTemplates: []    // v12.0 用户保存的自定义项目模板 [{id,name,features}]
    };
  }

  // v17.8 历史充值桥接（幂等）：把旧版记充值产生的余额流水生成为权威「充值记录」实体。
  // 只新增派生实体，绝不修改/删除任何历史账单、流水或余额，保证已录入数据安全。
  function bridgeLegacyRecharges(l) {
    const txns = (l.prepaid || []).filter(t => !t.deleted && t.kind === 'txn' && t.type === 'recharge');
    if (!txns.length) return;
    l.recharges = l.recharges || [];
    const used = new Set(l.recharges.map(x => x.flowRecordId).filter(Boolean));
    txns.forEach(t => {
      if (l.recharges.some(x => x.id === 'rg-' + t.id || x.txnId === t.id)) return;
      const acc = (l.prepaid || []).find(a => a.id === t.accountId && !a.deleted);
      const platformName = (acc && acc.platform) || '';
      const want = (t.amount || 0) + (t.fee || 0);
      // 历史账单的 sourceId 是账户 id，无法精确关联：按 账户名+日期+金额 匹配且未被其它充值占用
      const rec = (l.records || []).find(r => !r.deleted && !used.has(r.id) &&
        (r.flowKind === 'recharge' || r.sourceType === 'recharge') &&
        (r.accountName || '') === platformName && r.date === t.date && r.amount === want);
      if (rec) used.add(rec.id);
      l.recharges.push({
        id: 'rg-' + t.id, createdAt: t.createdAt || nowISO(), updatedAt: t.updatedAt || nowISO(),
        updatedBy: t.updatedBy || null, deleted: false,
        accountId: t.accountId || '', projectId: (rec && rec.projectId) || '',
        platformName, amount: t.amount || 0, fee: t.fee || 0,
        date: t.date || '', note: t.note || '', category: (rec && rec.category) || '其他',
        flowRecordId: (rec && rec.id) || '', txnId: t.id, bridged: true, unitFixed: true
      });
    });
  }

  // v17.9 历史收益桥接（幂等）：把旧版「录入收益」产生的账本收入明细生成为权威「收益记录」实体。
  // 同样只新增派生实体，绝不改动任何历史账单、流水或余额。
  function bridgeLegacyIncomes(l) {
    const recs = (l.records || []).filter(r => !r.deleted &&
      (r.flowKind === 'platform_income' || r.sourceType === 'platform_income'));
    if (!recs.length) return;
    l.platformIncomes = l.platformIncomes || [];
    const usedTxn = new Set(l.platformIncomes.map(x => x.txnId).filter(Boolean));
    recs.forEach(r => {
      if (l.platformIncomes.some(x => x.id === 'pi-' + r.id || x.flowRecordId === r.id)) return;
      const acc = (l.prepaid || []).find(a => !a.deleted && a.kind === 'account' &&
        (a.platform === r.accountName || a.id === r.sourceId));
      const txn = acc ? (l.prepaid || []).find(t => !t.deleted && t.kind === 'txn' &&
        t.type === 'income' && t.accountId === acc.id && !usedTxn.has(t.id) &&
        t.date === r.date && t.amount === r.amount) : null;
      if (txn) usedTxn.add(txn.id);
      l.platformIncomes.push({
        id: 'pi-' + r.id, createdAt: r.createdAt || nowISO(), updatedAt: r.updatedAt || nowISO(),
        updatedBy: r.updatedBy || null, deleted: false,
        accountId: acc ? acc.id : '', projectId: r.projectId || (acc && acc.projectId) || '',
        platformName: (acc && acc.platform) || r.accountName || '',
        amount: r.amount || 0, date: r.date || '', note: r.note || '',
        category: r.category || '其他', flowRecordId: r.id, txnId: txn ? txn.id : '',
        bridged: true, unitFixed: true
      });
    });
  }

  function migrate(l) {
    l.schemaVersion = SCHEMA;
    l.records = l.records || [];
    l.accounts = l.accounts || [];
    l.liabilities = l.liabilities || [];
    l.loans = l.loans || [];
    l.goldTrades = l.goldTrades || [];
    if (l.goldPrice === undefined) l.goldPrice = null;
    l.categories = l.categories || defaultCategories();
    l.budgets = l.budgets || {};
    l.devices = l.devices || {};
    l.splitPeople = Array.isArray(l.splitPeople) && l.splitPeople.length ? l.splitPeople : ['我', '家人', '朋友'];
    if (typeof l.feeRate !== 'number') l.feeRate = 1.6;
    // v16.0 支付方式：老账本补齐预设列表；v17.3 仅在首次初始化时从历史记录恢复，
    // 否则每次 getLedger 都会把已删除的支付方式重新塞回候选列表（删除必被复活）。
    if (!Array.isArray(l.paymentMethods)) {
      l.paymentMethods = ['现金', '支付宝', '微信', '银行卡', '信用卡'];
      (l.records || []).forEach(r => {
        if (r.paymentMethod && l.paymentMethods.indexOf(r.paymentMethod) < 0) l.paymentMethods.push(r.paymentMethod);
      });
    }
    if (typeof l.lastPaymentMethod !== 'string') l.lastPaymentMethod = '';
    // v17.3 删除墓碑与添加时间：老账本补 1970，任何删除时间都能盖过它
    if (!Array.isArray(l.paymentMethodTombstones)) l.paymentMethodTombstones = [];
    if (!l.paymentMethodAddedAt || typeof l.paymentMethodAddedAt !== 'object' || Array.isArray(l.paymentMethodAddedAt)) l.paymentMethodAddedAt = {};
    const PM_EPOCH = '1970-01-01T00:00:00.000Z';
    (l.paymentMethods || []).forEach(n => { if (!l.paymentMethodAddedAt[n]) l.paymentMethodAddedAt[n] = PM_EPOCH; });
    // 应用墓碑：删除时间晚于添加时间的，从候选列表剔除
    l.paymentMethods = (l.paymentMethods || []).filter(n => {
      const t = (l.paymentMethodTombstones || []).find(x => x && x.name === n);
      return !t || !t.deletedAt || String(l.paymentMethodAddedAt[n] || PM_EPOCH) > String(t.deletedAt);
    });
    if (l.lastPaymentMethod && l.paymentMethods.indexOf(l.lastPaymentMethod) < 0) l.lastPaymentMethod = '';
    l.conflicts = l.conflicts || [];
    // 项目管理实体（v9.0）：惰性初始化，老账本升级后自动补齐
    ['projects', 'products', 'prepaid', 'purchases', 'inventory', 'usage', 'sales', 'pmRules',
      'appConsumes', 'appSales', 'projectItems', 'recharges', 'platformIncomes',
      'installments', 'rateHistories', 'installmentOverrides'].forEach(k => {
      if (!Array.isArray(l[k])) l[k] = [];
    });
    if (!l.installParams || typeof l.installParams !== 'object') l.installParams = defaultInstallParams();
    else l.installParams = Object.assign(defaultInstallParams(), l.installParams);
    // v17.8 引用配置：项目与预充值平台各自独立引用消耗产品，默认都不引用
    // v17.9 关联绑定：项目可关联多个平台、平台可关联一个项目（默认都不关联，仅用于双向对账联动）
    (l.projects || []).forEach(p => {
      if (!Array.isArray(p.itemRefs)) p.itemRefs = [];
      if (!Array.isArray(p.platformRefs)) p.platformRefs = [];
    });
    (l.prepaid || []).forEach(a => {
      if (a && a.kind === 'account') {
        if (!Array.isArray(a.itemRefs)) a.itemRefs = [];
        if (typeof a.projectId !== 'string') a.projectId = '';
      }
    });
    // v17.9 配对字段惰性补齐：历史消耗/销售额不带配对 id，不影响任何已有金额与数量
    (l.appConsumes || []).forEach(x => {
      if (typeof x.projectId !== 'string') x.projectId = '';
      if (typeof x.platformName !== 'string') x.platformName = '';
      if (typeof x.saleId !== 'string') x.saleId = '';
      if (typeof x.salePrice !== 'number') x.salePrice = 0;
    });
    (l.appSales || []).forEach(x => {
      if (typeof x.projectId !== 'string') x.projectId = '';
      if (typeof x.platformName !== 'string') x.platformName = '';
      if (typeof x.consumeId !== 'string') x.consumeId = '';
    });
    // v17.5 产品固定单价列表：惰性补齐，历史产品不改动（默认空，录入消耗时手填单价）
    (l.products || []).forEach(p => {
      if (!Array.isArray(p.priceOptions)) p.priceOptions = [];
    });
    // v17.6 项目级消耗产品字段惰性补齐：历史记录不改动，只补缺省属性
    (l.projectItems || []).forEach(it => {
      if (typeof it.projectId !== 'string') it.projectId = '';
      if (it.mode !== 'fixed' && it.mode !== 'variable') it.mode = 'variable';
      if (!Array.isArray(it.prices)) it.prices = [];
      // v17.8 固定销售单价（可多档，默认第一条）：录入销售额时自动匹配
      if (!Array.isArray(it.salePrices)) it.salePrices = [];
      if (typeof it.sourceType !== 'string') it.sourceType = 'custom';
      if (typeof it.sourceId !== 'string') it.sourceId = '';
    });
    // v17.8 历史充值桥接：既有的 prepaid(kind=txn,type=recharge) 生成对应权威充值记录，
    // 不改动任何历史实体（只新增派生实体，id 稳定幂等），使老充值立即可编辑/作废并与明细联动
    bridgeLegacyRecharges(l);
    bridgeLegacyIncomes(l);
    if (!l.pmConfig || typeof l.pmConfig !== 'object') l.pmConfig = defaultPMConfig();
    else l.pmConfig = Object.assign(defaultPMConfig(), l.pmConfig);
    if (!Array.isArray(l.pmConfig.customTemplates)) l.pmConfig.customTemplates = [];
    // v12.0：项目功能模块归一化——旧项目补全量功能（行为与 v11 一致），新字段缺省补齐
    (l.projects || []).forEach(p => {
      if (!Array.isArray(p.features) || !p.features.length) p.features = ALL_PM_FEATURES.slice();
      if (typeof p.invSource !== 'string') p.invSource = '';
    });
    if (!Array.isArray(l.pmRules)) l.pmRules = [];
    // v13.0 一次性金额单位修复：v9~v12 项目管理资金流水入参单位错误（「分」被再次×100），
    // 受影响实体金额放大了 100 倍。按 unitFixed 标记一次性除回 100（幂等，可重复执行）。
    // 新代码写入的实体都带 unitFixed: true，不会被再次修复。
    (l.records || []).forEach(r => {
      if (r && !r.unitFixed && r.sourceModule === 'project_mgmt' && Number.isFinite(r.amount) && r.amount > 0) {
        r.amount = Math.round(r.amount / 100); r.unitFixed = true;
      }
    });
    (l.purchases || []).forEach(x => {
      if (x && !x.unitFixed) {
        ['total', 'unitPrice', 'unitCost', 'freight'].forEach(k => {
          if (Number.isFinite(x[k]) && x[k] > 0) x[k] = Math.round(x[k] / 100);
        });
        x.unitFixed = true;
      }
    });
    (l.inventory || []).forEach(x => {
      if (x && !x.unitFixed && Number.isFinite(x.unitCost) && x.unitCost > 0) {
        x.unitCost = Math.round(x.unitCost / 100); x.unitFixed = true;
      }
    });
    (l.usage || []).forEach(x => {
      if (x && !x.unitFixed && Number.isFinite(x.cost) && x.cost > 0) {
        x.cost = Math.round(x.cost / 100); x.unitFixed = true;
      }
    });
    (l.sales || []).forEach(x => {
      if (x && !x.unitFixed) {
        if (Number.isFinite(x.cost) && x.cost > 0) x.cost = Math.round(x.cost / 100);
        // 利润按默认公式口径重算：利润 = 到账净额 − 成本 − 运费
        x.profit = (x.income || 0) - (x.cost || 0) - (x.freight || 0);
        x.unitFixed = true;
      }
    });
    // v11.0 老账本升级：未播种过则补入三个预设项目（已有项目则只打标记，不覆盖用户数据）
    if (!l.pmSeeded) {
      if (!l.projects.length) l.projects = freshPresetProjects();
      l.pmSeeded = true;
    }
    return l;
  }

  // ================= 账本注册表 =================
  function emptySync() {
    return { lastSyncAt: null, lastError: null, pending: false, remoteSha: null, schemaVersion: SCHEMA, layout: 'parts-v4' };
  }

  // 创建一个账本对象（不落数据，只建元信息）
  function newBook(opts) {
    opts = opts || {};
    const id = uuid();
    const type = opts.type || 'personal';
    return {
      id,
      name: opts.name || (type === 'personal' ? '我的个人账本' : '家庭账本'),
      type,                                  // personal | family | shared | custom
      shared: opts.shared !== undefined ? !!opts.shared : (type !== 'personal'),
      encrypted: !!opts.encrypted,
      // v16.14：密码校验器（用密码加密固定串，不可逆），随账本元数据持久化——
      // 有了它，离线/换设备时也能本地验密，不必依赖远程 manifest，避免"无网就锁死"。
      verifier: opts.verifier || null,
      owner: opts.owner || '',
      repo: opts.repo || '',
      branch: opts.branch || 'main',
      basePath: opts.basePath || ('books/' + id),
      token: opts.token || '',               // 账本专用 token，空=继承全局
      createdBy: opts.createdBy || null,
      createdAt: nowISO(),
      updatedAt: nowISO(),
      sync: emptySync(),
      // v8.0 访问权限（设备本地字段，不进 exportRegistry、不写注册表）
      myRole: opts.myRole || '',             // owner/editor/viewer/none，空=未探测
      repoPrivate: opts.repoPrivate !== undefined ? opts.repoPrivate : null,
      accessCheckedAt: opts.accessCheckedAt || null
    };
  }

  async function getBooks() {
    let books = await txGet(KEY_BOOKS);
    if (!Array.isArray(books)) books = [];
    return books;
  }
  async function saveBooks(books) { return txPut(KEY_BOOKS, books); }
  async function getBook(id) {
    const books = await getBooks();
    return books.find(b => b.id === id) || null;
  }
  async function addBook(book) {
    const books = await getBooks();
    books.push(book);
    await saveBooks(books);
    // 初始化该账本的空数据
    await saveLedgerOf(book.id, createLedger(book.name));
    return book;
  }
  // v16.9：同步状态类字段（sync/myRole/repoPrivate/accessCheckedAt）不视为账本变更，
  // 不刷新 updatedAt——否则每轮自动同步注册表内容都变，导致 GitHub 每分钟多一个空提交。
  const BOOK_SYNC_META_KEYS = ['sync', 'myRole', 'repoPrivate', 'accessCheckedAt', 'verifier'];
  async function updateBook(id, patch) {
    const books = await getBooks();
    const i = books.findIndex(b => b.id === id);
    if (i < 0) throw new Error('账本不存在');
    const keys = Object.keys(patch);
    const syncMetaOnly = keys.length > 0 && keys.every(k => BOOK_SYNC_META_KEYS.includes(k));
    books[i] = Object.assign({}, books[i], patch, syncMetaOnly ? { id } : { id, updatedAt: nowISO() });
    await saveBooks(books);
    return books[i];
  }
  // v16.9 删除墓碑：删除账本后记录 {id,name,deletedAt}，随注册表同步到所有设备——
  // 否则其他设备本地还留着该账本，下一轮会把已删条目重新推回注册表（账本"复活"）。
  const KEY_TOMBSTONES = 'tombstones';
  async function getTombstones() { return (await txGet(KEY_TOMBSTONES)) || []; }
  async function addTombstone(id, name) {
    const list = await getTombstones();
    const t = { id, name: name || '', deletedAt: nowISO() };
    const i = list.findIndex(x => x.id === id);
    if (i >= 0) list[i] = t; else list.push(t);
    if (list.length > 200) list.splice(0, list.length - 200); // 只保留最近 200 条
    await txPut(KEY_TOMBSTONES, list);
    return t;
  }
  async function removeBookLocal(id) {
    const books = await getBooks();
    await saveBooks(books.filter(b => b.id !== id));
    await txDel('ledger:' + id);
    _passwords.delete(id);
    const cfg = await getConfig();
    if (cfg.activeBookId === id) {
      const rest = (await getBooks()).filter(b => b.id !== id);
      cfg.activeBookId = rest.length ? rest[0].id : '';
      await saveConfig(cfg);
    }
  }
  async function deleteBook(id) {
    const books = await getBooks();
    const b = books.find(x => x.id === id);
    await addTombstone(id, b ? b.name : '');
    await removeBookLocal(id);
  }

  async function getConfig() {
    let c = await txGet(KEY_CONFIG);
    if (!c) {
      c = {
        deviceId: uuid(), deviceName: '未命名设备', activeBookId: '',
        github: { owner: '', repo: '', branch: 'main', basePath: 'ledger', filePath: 'ledger.json', token: '' },
        registryPath: REGISTRY_PATH,
        autoSync: true, intervalSec: 60,
        sync: emptySync()
      };
      await txPut(KEY_CONFIG, c);
    }
    c.github = Object.assign({ owner: '', repo: '', branch: 'main', basePath: 'ledger', filePath: 'ledger.json', token: '' }, c.github || {});
    c.registryPath = c.registryPath || REGISTRY_PATH;
    c.sync = Object.assign(emptySync(), c.sync || {});
    return c;
  }
  // 保存配置：把全局 sync 视图同步回当前账本
  async function saveConfig(config) {
    if (config.activeBookId && config.sync) {
      const books = await getBooks();
      const i = books.findIndex(b => b.id === config.activeBookId);
      if (i >= 0) { books[i].sync = Object.assign({}, books[i].sync, config.sync); await saveBooks(books); }
    }
    return txPut(KEY_CONFIG, config);
  }
  async function markPending(config) { config.sync.pending = true; await saveConfig(config); }

  // 当前账本
  async function getActiveBook() {
    const cfg = await getConfig();
    const books = await getBooks();
    return books.find(b => b.id === cfg.activeBookId) || null;
  }

  // 切换账本：把 cfg.sync 视图切到目标账本
  async function switchBook(id) {
    const cfg = await getConfig();
    const book = await getBook(id);
    if (!book) throw new Error('账本不存在');
    cfg.activeBookId = id;
    cfg.sync = Object.assign(emptySync(), book.sync || {});
    // 让当前账本的 GitHub 定位成为全局默认（方便设置页展示与新建账本继承）
    cfg.github.owner = book.owner || cfg.github.owner;
    cfg.github.repo = book.repo || cfg.github.repo;
    cfg.github.branch = book.branch || cfg.github.branch;
    cfg.github.basePath = book.basePath || cfg.github.basePath;
    if (book.token) cfg.github.token = book.token;
    await txPut(KEY_CONFIG, cfg); // 直接写，避免 saveConfig 回写到旧账本
    return book;
  }

  // 账本数据槽位读写（支持指定 bookId，供同步层用）
  function ledgerKey(id) { return 'ledger:' + id; }
  async function getLedgerOf(id) {
    let l = await txGet(ledgerKey(id));
    if (!l) { l = createLedger(); await txPut(ledgerKey(id), l); }
    else {
      // v13.0：每次加载都跑 migrate（幂等）——保证老数据的一次性修复不依赖版本号跳变
      l = migrate(l); await txPut(ledgerKey(id), l);
    }
    return l;
  }
  async function saveLedgerOf(id, ledger, cfg) {
    ledger.updatedAt = nowISO();
    if (cfg && cfg.deviceId) {
      ledger.deviceId = cfg.deviceId;
      ledger.devices = ledger.devices || {};
      ledger.devices[cfg.deviceId] = ledger.devices[cfg.deviceId] || {};
      ledger.devices[cfg.deviceId].lastSeen = nowISO();
      if (cfg.deviceName) ledger.devices[cfg.deviceId].name = cfg.deviceName;
    }
    await txPut(ledgerKey(id), ledger);
    return ledger;
  }

  // 当前账本数据（兼容原有 app.js 调用）
  // v17.4：不再"无账本就自动建一个"。
  // 旧逻辑在 books 为空时 newBook(个人账本) 且把 basePath 写死为全局 g.basePath（默认 'ledger'）：
  //   ① 新设备一打开就凭空多一个账本；② 所有设备都建到 ledger/ 同一目录、数据互相覆盖；
  //   ③ 账本删光后下次启动又自动重建（墓碑按 id 记录，拦不住全新 UUID）。
  // 现在：只有确实存在旧版单账本数据（KEY_LEDGER）时才做一次性迁移（老用户升级不丢数据）；
  // 否则仅返回内存空账本供界面渲染，不落库、不建账本条目、不设 activeBookId。
  // 空态由界面引导用户「从 GitHub 恢复账本列表」或「新建账本」。
  async function getLedger() {
    const cfg = await getConfig();
    if (!cfg.activeBookId) {
      const books = await getBooks();
      if (!books.length) {
        const legacy = await txGet(KEY_LEDGER);
        if (!legacy) return createLedger(); // 纯内存空账本：界面可渲染，但不落库、不建 book
        // 一次性迁移旧版单账本（老用户升级）：basePath 指向老数据真实所在目录
        const g = cfg.github;
        const book = newBook({
          name: legacy.displayName || '我的个人账本',
          type: 'personal', shared: false,
          owner: g.owner, repo: g.repo, branch: g.branch || 'main',
          basePath: g.basePath && g.basePath !== 'ledger' ? g.basePath : 'ledger',
          token: g.token, createdBy: cfg.deviceId
        });
        await addBook(book);
        await saveLedgerOf(book.id, migrate(legacy), cfg);
        cfg.activeBookId = book.id;
        cfg.sync = Object.assign(emptySync(), { pending: true });
        await txPut(KEY_CONFIG, cfg);
        await txDel(KEY_LEDGER); // 迁移完成即删除源，避免下次再触发
        return getLedgerOf(book.id);
      }
      cfg.activeBookId = books[0].id;
      cfg.sync = Object.assign(emptySync(), books[0].sync || {});
      await txPut(KEY_CONFIG, cfg);
      return getLedgerOf(books[0].id);
    }
    return getLedgerOf(cfg.activeBookId);
  }

  // v17.4：本机是否已有账本（空态引导用）
  async function hasAnyBook() { return (await getBooks()).length > 0; }
  async function saveLedger(ledger, opts) {
    const cfg = await getConfig();
    const id = cfg.activeBookId || (await getBooks())[0]?.id;
    if (!id) return ledger;
    return saveLedgerOf(id, ledger, opts || cfg);
  }

  // ================= 实体通用 =================
  function baseEntity(input, cfg) {
    return {
      id: input.id || uuid(),
      createdAt: input.createdAt || nowISO(),
      updatedAt: nowISO(),
      updatedBy: cfg.deviceId,
      deleted: false
    };
  }

  function mergeEntities(localList, remoteList, entityName) {
    const map = new Map();
    const conflicts = [];
    let changed = 0; // v16.9：统计真实变化（新增/远端更新），无变化时上层不再落盘，避免空同步
    const all = new Set([...(localList || []).map(x => x.id), ...(remoteList || []).map(x => x.id)]);
    all.forEach(id => {
      const a = (localList || []).find(x => x.id === id);
      const b = (remoteList || []).find(x => x.id === id);
      if (a && !b) { map.set(id, a); return; }
      if (!a && b) { map.set(id, b); changed++; return; }
      const ta = Date.parse(a.updatedAt) || 0, tb = Date.parse(b.updatedAt) || 0;
      if (ta > tb) map.set(id, a);
      else if (tb > ta) { map.set(id, b); changed++; }
      else if (JSON.stringify(a) === JSON.stringify(b)) map.set(id, a);
      else { map.set(id, a); changed++; conflicts.push({ entity: entityName, recordId: id, local: a, remote: b, detectedAt: nowISO() }); }
    });
    return { list: [...map.values()], conflicts, changed };
  }

  // ============ v17.8 业务单据 ↔ 账本明细 双向联动 ============
  // 账本明细是「对外口径」，充值记录/销售额/销售单是「业务口径」，任何一侧改动都同步另一侧。
  function pmLinkedRecharge(l, rec) {
    if (!rec || (rec.flowKind !== 'recharge' && rec.sourceType !== 'recharge')) return null;
    return (l.recharges || []).find(x => !x.deleted && (x.id === rec.sourceId || x.flowRecordId === rec.id)) || null;
  }
  function pmLinkedAppSale(l, rec) {
    if (!rec || (rec.flowKind !== 'app_sale' && rec.sourceType !== 'app_sale')) return null;
    return (l.appSales || []).find(x => !x.deleted && (x.id === rec.sourceId || x.flowRecordId === rec.id)) || null;
  }
  function pmLinkedSale(l, rec) {
    if (!rec || (rec.flowKind !== 'sale' && rec.sourceType !== 'sale')) return null;
    return (l.sales || []).find(x => !x.deleted && x.id === rec.sourceId) || null;
  }
  // 录入收益若指定了账户名，会同时写一条余额流水；明细改动时同步它
  function pmLinkedIncomeTxn(l, rec) {
    if (!rec || (rec.flowKind !== 'platform_income' && rec.sourceType !== 'platform_income') || !rec.accountName) return null;
    const acc = (l.prepaid || []).find(a => !a.deleted && a.kind === 'account' && a.platform === rec.accountName);
    if (!acc) return null;
    return (l.prepaid || []).find(t => !t.deleted && t.kind === 'txn' && t.type === 'income' &&
      t.accountId === acc.id && t.date === rec.date && t.amount === rec.amount) || null;
  }
  // v17.9 收益权威实体：账本明细里改/删「录入收益」，反查到同一份单据
  function pmLinkedIncome(l, rec) {
    if (!rec || (rec.flowKind !== 'platform_income' && rec.sourceType !== 'platform_income')) return null;
    return (l.platformIncomes || []).find(x => !x.deleted && (x.flowRecordId === rec.id || x.id === rec.sourceId)) || null;
  }
  // v17.9 作废收益：回退平台余额 + 软删余额流水 + 软删账本收入流水 + 软删收益实体
  function voidIncomeInLedger(l, inc, cfg) {
    const ts = nowISO();
    if (inc.txnId || inc.accountId) {
      (l.prepaid || []).forEach(t => {
        if (!t.deleted && t.kind === 'txn' && (t.id === inc.txnId || t.sourceId === inc.id || (inc.txnId && t.id === inc.txnId))) {
          const acc = (l.prepaid || []).find(a => a.id === t.accountId && !a.deleted && a.kind === 'account');
          if (acc) { acc.balance = (acc.balance || 0) - (t.amount || 0); acc.updatedAt = ts; acc.updatedBy = cfg.deviceId; }
          t.deleted = true; t.updatedAt = ts; t.updatedBy = cfg.deviceId;
        }
      });
    }
    const rec = (l.records || []).find(x => !x.deleted && (x.id === inc.flowRecordId || x.sourceId === inc.id));
    if (rec) { rec.deleted = true; rec.updatedAt = ts; rec.updatedBy = cfg.deviceId; }
    inc.deleted = true; inc.updatedAt = ts; inc.updatedBy = cfg.deviceId;
  }
  // v17.9 消耗 ⇄ 销售额配对：作废一侧时把配对侧与相关余额/明细一并回退
  function pmPairedConsume(l, sale) {
    if (!sale || !sale.consumeId) return null;
    return (l.appConsumes || []).find(x => x.id === sale.consumeId && !x.deleted) || null;
  }
  function pmPairedSale(l, consume) {
    if (!consume || !consume.saleId) return null;
    return (l.appSales || []).find(x => x.id === consume.saleId && !x.deleted) || null;
  }
  function voidConsumeInLedger(l, c, cfg) {
    const ts = nowISO();
    const acc = (l.prepaid || []).find(a => a.id === c.accountId && !a.deleted && a.kind === 'account');
    if (acc) { acc.balance = (acc.balance || 0) + (c.amount || 0); acc.updatedAt = ts; acc.updatedBy = cfg.deviceId; }
    (l.prepaid || []).forEach(t => {
      if (!t.deleted && t.kind === 'txn' && t.sourceId === c.id) { t.deleted = true; t.updatedAt = ts; t.updatedBy = cfg.deviceId; }
    });
    c.deleted = true; c.updatedAt = ts; c.updatedBy = cfg.deviceId;
  }
  function voidAppSaleInLedger(l, sale, cfg) {
    const ts = nowISO();
    const flow = (l.records || []).find(r => !r.deleted &&
      (r.id === sale.flowRecordId || (r.sourceType === 'app_sale' && r.sourceId === sale.id)));
    if (flow) { flow.deleted = true; flow.updatedAt = ts; flow.updatedBy = cfg.deviceId; }
    const c = pmPairedConsume(l, sale);
    if (c) voidConsumeInLedger(l, c, cfg);
    sale.deleted = true; sale.updatedAt = ts; sale.updatedBy = cfg.deviceId;
  }
  function voidAppConsumeInLedger(l, c, cfg) {
    const ts = nowISO();
    voidConsumeInLedger(l, c, cfg);
    const s = pmPairedSale(l, c);
    if (s) {
      const flow = (l.records || []).find(r => !r.deleted &&
        (r.id === s.flowRecordId || (r.sourceType === 'app_sale' && r.sourceId === s.id)));
      if (flow) { flow.deleted = true; flow.updatedAt = ts; flow.updatedBy = cfg.deviceId; }
      s.deleted = true; s.updatedAt = ts; s.updatedBy = cfg.deviceId;
    }
  }
  // 作废充值：回退平台余额 + 软删余额流水 + 软删账本支出流水 + 软删充值记录
  function voidRechargeInLedger(l, rch, cfg) {
    const ts = nowISO();
    if (rch.accountId) {
      const acc = (l.prepaid || []).find(a => a.id === rch.accountId && !a.deleted);
      if (acc) { acc.balance = (acc.balance || 0) - (rch.amount || 0); acc.updatedAt = ts; acc.updatedBy = cfg.deviceId; }
    }
    (l.prepaid || []).forEach(t => {
      if (!t.deleted && t.kind === 'txn' && (t.id === rch.txnId || t.sourceId === rch.id)) {
        t.deleted = true; t.updatedAt = ts; t.updatedBy = cfg.deviceId;
      }
    });
    const rec = (l.records || []).find(x => !x.deleted && (x.id === rch.flowRecordId || x.sourceId === rch.id));
    if (rec) { rec.deleted = true; rec.updatedAt = ts; rec.updatedBy = cfg.deviceId; }
    rch.deleted = true; rch.updatedAt = ts; rch.updatedBy = cfg.deviceId;
  }
  // 作废销售单：回退库存 + 清出库留痕 + 软删收入流水 + 软删销售单
  function voidSaleInLedger(l, sale, cfg) {
    const ts = nowISO();
    const qty = sale.qty || 0;
    if (qty > 0) {
      const unitCost = Math.round((sale.cost || 0) / qty);
      (l.inventory = l.inventory || []).push(Object.assign(baseEntity({}, cfg), {
        productId: sale.productId, projectId: sale.projectId || '', purchaseId: '',
        inQty: qty, remainQty: qty, unitCost, inDate: sale.date || nowISO().slice(0, 10),
        unitFixed: true, note: '作废销售回退'
      }));
    }
    (l.usage || []).forEach(u => {
      if (!u.deleted && u.usageType === 'sale' && u.productId === sale.productId &&
        u.date === sale.date && u.qty === qty) { u.deleted = true; u.updatedAt = ts; u.updatedBy = cfg.deviceId; }
    });
    const rec = (l.records || []).find(x => !x.deleted && x.sourceType === 'sale' && x.sourceId === sale.id);
    if (rec) { rec.deleted = true; rec.updatedAt = ts; rec.updatedBy = cfg.deviceId; }
    sale.deleted = true; sale.updatedAt = ts; sale.updatedBy = cfg.deviceId;
  }

  // ---------- 账目 ----------
  async function addRecord(input, cfg, options) {
    options = options || {};
    const l = await getLedger();
    // v16.7 原子化：把「记住支付方式」并入本次 getLedger，省去 app 层重复读写（记账 0 延迟）
    if (options.rememberPayment) {
      const nm = String(options.rememberPayment).trim();
      if (nm) {
        if (!Array.isArray(l.paymentMethods)) l.paymentMethods = ['现金', '支付宝', '微信', '银行卡', '信用卡'];
        if (l.paymentMethods.indexOf(nm) < 0) {
          l.paymentMethods.push(nm);
          // v17.3 与 rememberPaymentMethod 一致：写入添加时间，压过可能存在的旧墓碑
          if (!l.paymentMethodAddedAt || typeof l.paymentMethodAddedAt !== 'object') l.paymentMethodAddedAt = {};
          l.paymentMethodAddedAt[nm] = pmAddStamp(l, nm);
        }
        l.lastPaymentMethod = nm;
      }
    }
    const rec = Object.assign(baseEntity(input, cfg), {
      type: input.type === 'income' ? 'income' : 'expense',
      amount: fen(input.amount),
      category: (input.category || '其他').trim() || '其他',
      note: (input.note || '').trim(),
      date: input.date || nowISO().slice(0, 10),
      accountId: input.accountId || null,
      // v5 录入模式元数据（随 records 块同步）
      mode: input.mode || 'direct',
      unitPrice: input.unitPrice != null ? input.unitPrice : undefined,
      quantity: input.quantity != null ? input.quantity : undefined,
      gross: input.gross != null ? input.gross : undefined,
      feeRate: input.feeRate != null ? input.feeRate : undefined,
      fee: input.fee != null ? input.fee : undefined,
      splitPeople: Array.isArray(input.splitPeople) ? input.splitPeople : undefined,
      splitEach: input.splitEach != null ? input.splitEach : undefined,
      // 分摊双口径：全额 与 个人份额（均单位：分）
      splitTotal: input.splitTotal != null ? input.splitTotal : undefined,
      personalAmount: input.personalAmount != null ? input.personalAmount : undefined,
      // v9.0 总账流水反查：来源模块与业务单据 ID
      sourceModule: input.sourceModule || undefined,
      sourceType: input.sourceType || undefined,
      sourceId: input.sourceId || undefined,
      // v11.0 项目归属：预充值/收益/自用等流水标记所属项目，供按项目查收支
      projectId: input.projectId || undefined,
      flowKind: input.flowKind || undefined,  // recharge/platform_income/purchase/sale/self_use 等
      accountName: (input.accountName || '').trim() || undefined, // v14.0 自定义账户/平台名称（充值和收益流水）
      unitFixed: input.unitFixed || undefined, // v13.0 金额单位修复标记（项目管理流水）
      // v16.0 支付方式（支付宝/微信/某行银行卡/信用卡等）
      paymentMethod: (input.paymentMethod || '').trim() || undefined
    });
    l.records.push(rec);
    if (rec.accountId) {
      const acc = l.accounts.find(a => a.id === rec.accountId && !a.deleted);
      if (acc) {
        acc.balance = (acc.balance || 0) + (rec.type === 'income' ? rec.amount : -rec.amount);
        acc.updatedAt = nowISO(); acc.updatedBy = cfg.deviceId;
      }
    }
    await saveLedger(l, cfg); await markPending(cfg);
    return rec;
  }
  async function updateRecord(id, patch, cfg) {
    const l = await getLedger();
    const i = l.records.findIndex(r => r.id === id);
    if (i < 0) throw new Error('记录不存在');
    const old = l.records[i];
    const merged = Object.assign({}, old, patch, { id: old.id, createdAt: old.createdAt, updatedAt: nowISO(), updatedBy: cfg.deviceId });
    if (patch.amount !== undefined) merged.amount = fen(patch.amount);
    const applyDelta = (aid, amt, type, sign) => {
      if (!aid) return;
      const acc = l.accounts.find(a => a.id === aid && !a.deleted);
      if (acc) { acc.balance = (acc.balance || 0) + sign * (type === 'income' ? amt : -amt); acc.updatedAt = nowISO(); acc.updatedBy = cfg.deviceId; }
    };
    applyDelta(old.accountId, old.amount, old.type, -1);
    applyDelta(merged.accountId, merged.amount, merged.type, 1);
    // v17.8 明细改动 → 反向同步业务单据（充值记录 / 销售额 / 销售单），保证其它对应地方自动更改
    const ts = nowISO();
    const rch = pmLinkedRecharge(l, old);
    if (rch) {
      // 明细金额口径 = 本金 + 手续费；差额全部计入本金，手续费保持不变
      let newAmt = merged.amount - (rch.fee || 0);
      if (newAmt < 0) { newAmt = merged.amount; rch.fee = 0; }
      const delta = newAmt - (rch.amount || 0);
      if (rch.accountId) {
        const acc = (l.prepaid || []).find(a => a.id === rch.accountId && !a.deleted);
        if (acc) { acc.balance = (acc.balance || 0) + delta; acc.updatedAt = ts; acc.updatedBy = cfg.deviceId; }
      }
      const txn = (l.prepaid || []).find(t => !t.deleted && t.kind === 'txn' && (t.id === rch.txnId || t.sourceId === rch.id));
      if (txn) { txn.amount = newAmt; txn.date = merged.date; txn.updatedAt = ts; txn.updatedBy = cfg.deviceId; }
      rch.amount = newAmt; rch.date = merged.date; rch.category = merged.category;
      rch.note = merged.note || rch.note; rch.projectId = merged.projectId || rch.projectId;
      rch.updatedAt = ts; rch.updatedBy = cfg.deviceId;
    }
    const as = pmLinkedAppSale(l, old);
    if (as) {
      as.amount = merged.amount; as.date = merged.date; as.category = merged.category;
      as.note = merged.note || as.note; as.updatedAt = ts; as.updatedBy = cfg.deviceId;
      // v17.9 配对消耗的日期与备注同步（金额口径不同，消耗金额不随销售额变动）
      const pc = pmPairedConsume(l, as);
      if (pc) { pc.date = merged.date; pc.note = merged.note || pc.note; pc.updatedAt = ts; pc.updatedBy = cfg.deviceId; }
    }
    const sl = pmLinkedSale(l, old);
    if (sl) {
      sl.income = merged.amount; sl.date = merged.date; sl.category = merged.category;
      sl.profit = merged.amount - (sl.cost || 0) - (sl.freight || 0);
      sl.updatedAt = ts; sl.updatedBy = cfg.deviceId;
    }
    const inc = pmLinkedIncome(l, old);
    if (inc) {
      const delta = merged.amount - (inc.amount || 0);
      const txn = (l.prepaid || []).find(t => !t.deleted && t.kind === 'txn' && (t.id === inc.txnId || t.sourceId === inc.id));
      if (txn) {
        const acc = (l.prepaid || []).find(a => a.id === txn.accountId && !a.deleted && a.kind === 'account');
        if (acc) { acc.balance = (acc.balance || 0) + delta; acc.updatedAt = ts; acc.updatedBy = cfg.deviceId; }
        txn.amount = merged.amount; txn.date = merged.date; txn.updatedAt = ts; txn.updatedBy = cfg.deviceId;
      }
      inc.amount = merged.amount; inc.date = merged.date; inc.category = merged.category;
      inc.note = merged.note || inc.note; inc.projectId = merged.projectId || inc.projectId;
      inc.updatedAt = ts; inc.updatedBy = cfg.deviceId;
    } else {
      // 老数据没有收益实体时，仍兼容旧余额流水同步
      const itx = pmLinkedIncomeTxn(l, old);
      if (itx) {
        const acc = (l.prepaid || []).find(a => a.id === itx.accountId && !a.deleted);
        if (acc) { acc.balance = (acc.balance || 0) + merged.amount - old.amount; acc.updatedAt = ts; acc.updatedBy = cfg.deviceId; }
        itx.amount = merged.amount; itx.date = merged.date; itx.updatedAt = ts; itx.updatedBy = cfg.deviceId;
      }
    }
    l.records[i] = merged;
    await saveLedger(l, cfg); await markPending(cfg);
    return merged;
  }
  async function deleteRecord(id, cfg) {
    const l = await getLedger();
    const i = l.records.findIndex(r => r.id === id);
    if (i < 0) return;
    const r = l.records[i];
    if (r.accountId) {
      const acc = l.accounts.find(a => a.id === r.accountId && !a.deleted);
      if (acc) { acc.balance = (acc.balance || 0) + (r.type === 'income' ? -r.amount : r.amount); acc.updatedAt = nowISO(); acc.updatedBy = cfg.deviceId; }
    }
    // v17.8 明细删除 → 关联业务单据同步作废，该回退的回退、该删的删
    const rch = pmLinkedRecharge(l, r);
    if (rch) voidRechargeInLedger(l, rch, cfg);
    const as = pmLinkedAppSale(l, r);
    if (as) voidAppSaleInLedger(l, as, cfg);
    const sl = pmLinkedSale(l, r);
    if (sl) voidSaleInLedger(l, sl, cfg);
    const inc = pmLinkedIncome(l, r);
    if (inc) voidIncomeInLedger(l, inc, cfg);
    else {
      // 老数据没有收益实体时，兼容旧余额流水回退
      const itx = pmLinkedIncomeTxn(l, r);
      if (itx) {
        const acc = (l.prepaid || []).find(a => a.id === itx.accountId && !a.deleted);
        if (acc) { acc.balance = (acc.balance || 0) - (itx.amount || 0); acc.updatedAt = nowISO(); acc.updatedBy = cfg.deviceId; }
        itx.deleted = true; itx.updatedAt = nowISO(); itx.updatedBy = cfg.deviceId;
      }
    }
    r.deleted = true; r.updatedAt = nowISO(); r.updatedBy = cfg.deviceId;
    await saveLedger(l, cfg); await markPending(cfg);
  }

  // ================= v9.0 项目管理 =================
  const PM_KEYS = ['projects', 'products', 'prepaid', 'purchases', 'inventory', 'usage', 'sales', 'pmRules', 'appConsumes', 'appSales', 'projectItems', 'recharges', 'platformIncomes'];
  // 通用实体 upsert/remove（带 id 的实体走实体级合并，删除用墓碑）
  async function pmUpsert(coll, input, cfg) {
    const l = await getLedger();
    if (!Array.isArray(l[coll])) l[coll] = [];
    const i = l[coll].findIndex(x => x.id === input.id);
    const base = i >= 0 ? l[coll][i] : baseEntity(input, cfg);
    const merged = Object.assign({}, base, input, {
      id: base.id, createdAt: base.createdAt, updatedAt: nowISO(), updatedBy: cfg.deviceId, deleted: false
    });
    if (i >= 0) l[coll][i] = merged; else l[coll].push(merged);
    await saveLedger(l, cfg); await markPending(cfg);
    return merged;
  }
  async function pmRemove(coll, id, cfg) {
    const l = await getLedger();
    const e = (l[coll] || []).find(x => x.id === id);
    if (!e) return;
    e.deleted = true; e.updatedAt = nowISO(); e.updatedBy = cfg.deviceId;
    await saveLedger(l, cfg); await markPending(cfg);
  }
  async function pmGet(coll, includeDeleted) {
    const l = await getLedger();
    return (l[coll] || []).filter(x => includeDeleted || !x.deleted);
  }
  async function pmConfig(patch, cfg) {
    const l = await getLedger();
    l.pmConfig = Object.assign(defaultPMConfig(), l.pmConfig || {}, patch || {});
    await saveLedger(l, cfg); await markPending(cfg);
    return l.pmConfig;
  }
  // v16.0 记住支付方式：加入候选列表并设为上次选择（随 meta 同步到所有设备）
  async function rememberPaymentMethod(name, cfg) {
    const l = await getLedger();
    const nm = (name || '').trim();
    if (!nm) return l.paymentMethods || [];
    if (!Array.isArray(l.paymentMethods)) l.paymentMethods = ['现金', '支付宝', '微信', '银行卡', '信用卡'];
    if (l.paymentMethods.indexOf(nm) < 0) {
      l.paymentMethods.push(nm);
      // v17.3 重新添加：更新时间戳，使其压过旧删除墓碑
      if (!l.paymentMethodAddedAt || typeof l.paymentMethodAddedAt !== 'object') l.paymentMethodAddedAt = {};
      l.paymentMethodAddedAt[nm] = pmAddStamp(l, nm);
    }
    l.lastPaymentMethod = nm;
    await saveLedger(l, cfg); await markPending(cfg);
    return l.paymentMethods.slice();
  }

  // v17.3 支付方式管理：主动新增（设置页用），带添加时间戳
  async function addPaymentMethod(name, cfg) {
    cfg = cfg || await getConfig();
    const l = await getLedger();
    const nm = String(name || '').trim();
    if (!nm) return { ok: false, error: '名称不能为空' };
    if (!Array.isArray(l.paymentMethods)) l.paymentMethods = [];
    if (l.paymentMethods.indexOf(nm) >= 0) return { ok: false, error: '该支付方式已存在' };
    if (!l.paymentMethodAddedAt || typeof l.paymentMethodAddedAt !== 'object') l.paymentMethodAddedAt = {};
    l.paymentMethodAddedAt[nm] = pmAddStamp(l, nm);
    l.paymentMethods.push(nm);
    await saveLedger(l, cfg); await markPending(cfg);
    return { ok: true, methods: l.paymentMethods.slice() };
  }

  // v17.3 支付方式管理：重命名候选名，并同步改写历史账单里的 paymentMethod
  async function renamePaymentMethod(oldName, newName, cfg) {
    cfg = cfg || await getConfig();
    const l = await getLedger();
    const oldN = String(oldName || '').trim(), newN = String(newName || '').trim();
    if (!oldN || !newN || oldN === newN) return { ok: false, error: '名称无效或未变化' };
    if (!Array.isArray(l.paymentMethods)) l.paymentMethods = [];
    if (l.paymentMethods.indexOf(oldN) < 0) return { ok: false, error: '原支付方式不存在' };
    if (l.paymentMethods.indexOf(newN) >= 0) return { ok: false, error: '新名称已存在' };
    const ts = pmDelStamp(l, oldN);
    if (!Array.isArray(l.paymentMethodTombstones)) l.paymentMethodTombstones = [];
    if (!l.paymentMethodAddedAt || typeof l.paymentMethodAddedAt !== 'object') l.paymentMethodAddedAt = {};
    // 旧名写墓碑（阻止其他设备复活），新名写添加时间（压过可能存在的旧墓碑）
    l.paymentMethodTombstones = l.paymentMethodTombstones.filter(t => t && t.name !== oldN);
    l.paymentMethodTombstones.push({ name: oldN, deletedAt: ts });
    l.paymentMethodAddedAt[newN] = pmAddStamp(l, newN);
    l.paymentMethods[l.paymentMethods.indexOf(oldN)] = newN;
    if (l.lastPaymentMethod === oldN) l.lastPaymentMethod = newN;
    // 历史账单同步改名，bump updatedAt 让改动随 records 分块同步到所有设备
    let changed = 0;
    (l.records || []).forEach(r => {
      if (r && r.paymentMethod === oldN) { r.paymentMethod = newN; r.updatedAt = ts; changed++; }
    });
    await saveLedger(l, cfg); await markPending(cfg);
    return { ok: true, methods: l.paymentMethods.slice(), recordsChanged: changed };
  }

  // v17.3 支付方式管理：删除候选名并写墓碑；历史账单保留原值（不篡改历史事实）
  async function deletePaymentMethod(name, cfg) {
    cfg = cfg || await getConfig();
    const l = await getLedger();
    const nm = String(name || '').trim();
    if (!nm) return { ok: false, error: '名称无效' };
    if (!Array.isArray(l.paymentMethods)) l.paymentMethods = [];
    if (l.paymentMethods.indexOf(nm) < 0) return { ok: false, error: '该支付方式不存在' };
    const ts = pmDelStamp(l, nm);
    if (!Array.isArray(l.paymentMethodTombstones)) l.paymentMethodTombstones = [];
    l.paymentMethodTombstones = l.paymentMethodTombstones.filter(t => t && t.name !== nm);
    l.paymentMethodTombstones.push({ name: nm, deletedAt: ts });
    l.paymentMethods = l.paymentMethods.filter(m => m !== nm);
    if (l.lastPaymentMethod === nm) l.lastPaymentMethod = '';
    await saveLedger(l, cfg); await markPending(cfg);
    return { ok: true, methods: l.paymentMethods.slice() };
  }

  // 采购入库：移动加权平均成本；运费计入成本（默认）
  // 返回更新后的库存实体。unitCost = (货款 + 运费) / 数量
  async function pmPurchaseIn(input, cfg) {
    const l = await getLedger();
    const qty = Math.max(0, Number(input.qty) || 0);
    const totalFen = fen(input.total);
    const freightFen = fen(input.freight);
    const inCost = totalFen + (cfg.pmFreightInCost !== false && l.pmConfig && l.pmConfig.freightInCost !== false ? freightFen : 0);
    const unitCost = qty > 0 ? Math.round(inCost / qty) : 0;
    const purchase = Object.assign(baseEntity(input, cfg), {
      projectId: input.projectId || null, productId: input.productId || '',
      qty, unitPrice: fen(input.unitPrice), total: totalFen, freight: freightFen,
      supplier: (input.supplier || '').trim(), date: input.date || nowISO().slice(0, 10),
      payType: input.payType || 'cash', accountId: input.accountId || null,
      note: (input.note || '').trim(), unitCost, unitFixed: true
    });
    l.purchases = l.purchases || []; l.purchases.push(purchase);
    // 库存批次（移动加权平均：新增一条入库批次，出库时按加权平均扣减）
    const batch = Object.assign(baseEntity({}, cfg), {
      productId: input.productId || '', projectId: input.projectId || null,
      purchaseId: purchase.id, inQty: qty, remainQty: qty, unitCost,
      inDate: input.date || nowISO().slice(0, 10), unitFixed: true
    });
    l.inventory = l.inventory || []; l.inventory.push(batch);
    await saveLedger(l, cfg); await markPending(cfg);
    return { purchase, batch };
  }

  // 计算产品当前移动加权平均成本与库存数量
  function pmStockOf(inventory, productId) {
    let qty = 0, costSum = 0;
    (inventory || []).forEach(b => {
      if (b.deleted || b.productId !== productId) return;
      if (b.remainQty > 0) { qty += b.remainQty; costSum += b.remainQty * (b.unitCost || 0); }
    });
    return { qty, avgCost: qty > 0 ? Math.round(costSum / qty) : 0 };
  }

  // 出库（v13.0 项目感知）：成本按各批次实际单位成本结转（挪用时精确归属）。
  // opts: { projectId: 出库归属项目, invSource: 共用库存来源项目, date: 业务日期 }
  // 批次扣减优先级：本项目自有批次 → 来源项目批次 → 其他批次；
  // 当扣到「其他项目」入库的批次时，自动在来源项目生成 transfer_out 调拨记录
  // （两边留痕：来源项目记「调拨出库」，成本划归使用方项目）。
  // 返回 { consumed, cost, parts: [{ projectId, qty, cost }] }，parts 按批次归属项目分组。
  async function pmConsume(productId, qty, cfg, opts) {
    const l = await getLedger();
    l.inventory = l.inventory || [];
    const want = Math.max(0, Number(qty) || 0);
    const pid = (opts && opts.projectId) || '';
    const srcPid = (opts && opts.invSource) || '';
    let batches = l.inventory.filter(b => !b.deleted && b.productId === productId && b.remainQty > 0);
    const rank = b => {
      if (pid && b.projectId === pid) return 0;
      if (srcPid && b.projectId === srcPid) return 1;
      return 2;
    };
    batches = batches.slice().sort((a, b) => rank(a) - rank(b));
    const available = batches.reduce((s, b) => s + b.remainQty, 0);
    const consumed = Math.min(want, available);
    if (consumed <= 0) return { consumed: 0, cost: 0, parts: [] };
    let remaining = consumed, cost = 0;
    const parts = [];
    const addPart = (bpid, q, c) => {
      const p = parts.find(x => x.projectId === bpid);
      if (p) { p.qty += q; p.cost += c; } else parts.push({ projectId: bpid || '', qty: q, cost: c });
    };
    for (const b of batches) {
      if (remaining <= 0) break;
      const take = Math.min(b.remainQty, remaining);
      const c = take * (b.unitCost || 0);
      b.remainQty -= take; remaining -= take; cost += c;
      b.updatedAt = nowISO(); b.updatedBy = cfg.deviceId;
      addPart(b.projectId || '', take, c);
    }
    // 跨项目挪用留痕：来源项目自动生成「调拨出库」usage 记录（成本划归使用方，不重复记支出）
    const date = (opts && opts.date) || nowISO().slice(0, 10);
    (l.usage = l.usage || []);
    parts.forEach(pt => {
      if (pid && pt.projectId && pt.projectId !== pid) {
        l.usage.push(Object.assign(baseEntity({}, cfg), {
          productId, qty: pt.qty, usageType: 'transfer_out',
          projectId: pt.projectId, toProjectId: pid, cost: pt.cost,
          date, expenseCategory: null, unitFixed: true
        }));
      }
    });
    await saveLedger(l, cfg); await markPending(cfg);
    return { consumed, cost, parts };
  }

  // ============ v17.8 充值记录（权威实体）与销售单编辑/作废 ============
  // 充值记录 ↔ 平台余额流水(prepaid txn) ↔ 账本支出流水(records) 一次写入、三向关联，
  // 任一侧编辑/删除都可反向联动，且不影响任何历史数据。
  async function pmAddRecharge(input, cfg) {
    const l = await getLedger();
    const link0 = pmResolveLink(l, input);
    const acc = link0.acc;
    if (!acc) throw new Error('请选择预充值平台');
    const amount = fen(input.amount), fee = fen(input.fee);
    if (amount <= 0) throw new Error('充值金额必须大于 0');
    const date = input.date || nowISO().slice(0, 10);
    const ts = nowISO();
    const rch = Object.assign(baseEntity({}, cfg), {
      accountId: acc.id, projectId: input.projectId || link0.projectId || '', platformName: acc.platform || '',
      amount, fee, date, note: String(input.note || '').trim(), category: input.category || '其他',
      flowRecordId: '', txnId: '', unitFixed: true
    });
    const txn = Object.assign(baseEntity({}, cfg), {
      kind: 'txn', accountId: acc.id, type: 'recharge', amount, fee, date,
      sourceId: rch.id, projectId: rch.projectId, note: '预充值 · ' + acc.platform, unitFixed: true
    });
    const rec = Object.assign(baseEntity({}, cfg), {
      type: 'expense', amount: amount + fee, category: rch.category,
      note: rch.note || ('预充值 ' + acc.platform), date,
      sourceModule: 'project_mgmt', sourceType: 'recharge', sourceId: rch.id,
      projectId: rch.projectId, flowKind: 'recharge', accountName: acc.platform || '', unitFixed: true
    });
    rch.flowRecordId = rec.id; rch.txnId = txn.id;
    (l.recharges = l.recharges || []).push(rch);
    (l.prepaid = l.prepaid || []).push(txn);
    (l.records = l.records || []).push(rec);
    acc.balance = (acc.balance || 0) + amount; acc.updatedAt = ts; acc.updatedBy = cfg.deviceId;
    await saveLedger(l, cfg); await markPending(cfg);
    return rch;
  }

  // 编辑充值：金额/手续费/日期/平台/项目/分类/备注全量同步到余额流水与账本明细
  async function pmEditRecharge(id, input, cfg) {
    const l = await getLedger();
    const rch = (l.recharges || []).find(x => x.id === id && !x.deleted);
    if (!rch) throw new Error('充值记录不存在或已作废');
    const amount = fen(input.amount), fee = fen(input.fee);
    if (amount <= 0) throw new Error('充值金额必须大于 0');
    const link0 = pmResolveLink(l, input);
    const newAcc = (l.prepaid || []).find(a => a.id === input.accountId && !a.deleted && a.kind === 'account');
    if (!newAcc) throw new Error('请选择预充值平台');
    const effProj = input.projectId || link0.projectId || '';
    const ts = nowISO(), date = input.date || rch.date;
    const oldAcc = (l.prepaid || []).find(a => a.id === rch.accountId && !a.deleted);
    if (oldAcc) { oldAcc.balance = (oldAcc.balance || 0) - (rch.amount || 0); oldAcc.updatedAt = ts; oldAcc.updatedBy = cfg.deviceId; }
    newAcc.balance = (newAcc.balance || 0) + amount; newAcc.updatedAt = ts; newAcc.updatedBy = cfg.deviceId;
    const txn = (l.prepaid || []).find(t => !t.deleted && t.kind === 'txn' && (t.id === rch.txnId || t.sourceId === id));
    if (txn) {
      txn.accountId = newAcc.id; txn.amount = amount; txn.fee = fee; txn.date = date;
      txn.projectId = effProj; txn.updatedAt = ts; txn.updatedBy = cfg.deviceId;
    }
    const rec = (l.records || []).find(x => !x.deleted && (x.id === rch.flowRecordId || x.sourceId === id));
    if (rec) {
      rec.amount = amount + fee; rec.date = date; rec.category = input.category || '其他';
      rec.note = String(input.note || '').trim() || ('预充值 ' + newAcc.platform);
      rec.accountName = newAcc.platform || ''; rec.projectId = effProj;
      rec.updatedAt = ts; rec.updatedBy = cfg.deviceId;
    }
    Object.assign(rch, {
      accountId: newAcc.id, platformName: newAcc.platform || '', projectId: effProj,
      amount, fee, date, note: String(input.note || '').trim(), category: input.category || '其他',
      updatedAt: ts, updatedBy: cfg.deviceId
    });
    await saveLedger(l, cfg); await markPending(cfg);
    return rch;
  }

  async function pmVoidRecharge(id, cfg) {
    const l = await getLedger();
    const rch = (l.recharges || []).find(x => x.id === id && !x.deleted);
    if (!rch) throw new Error('充值记录不存在或已作废');
    voidRechargeInLedger(l, rch, cfg);
    await saveLedger(l, cfg); await markPending(cfg);
    return { ok: true };
  }

  // 编辑销售单：数量与成本锁定（避免库存错乱），其余字段与账本收入流水同步重算
  async function pmEditSale(id, patch, cfg) {
    const l = await getLedger();
    const s = (l.sales || []).find(x => x.id === id && !x.deleted);
    if (!s) throw new Error('销售单不存在或已作废');
    const ts = nowISO();
    const price = patch.price != null ? fen(patch.price) : s.price;
    const fee = patch.fee != null ? fen(patch.fee) : s.fee;
    const freight = patch.freight != null ? fen(patch.freight) : s.freight;
    const sales = Math.round((s.qty || 0) * price);
    const income = Math.max(0, sales - fee);
    Object.assign(s, {
      price, fee, freight, income,
      profit: patch.profit != null ? fen(patch.profit) : (income - (s.cost || 0) - freight),
      date: patch.date || s.date, category: patch.category || s.category,
      platform: patch.platform !== undefined ? patch.platform : s.platform,
      buyer: patch.buyer !== undefined ? patch.buyer : s.buyer,
      note: patch.note !== undefined ? String(patch.note).trim() : s.note,
      updatedAt: ts, updatedBy: cfg.deviceId
    });
    const rec = (l.records || []).find(x => !x.deleted && x.sourceType === 'sale' && x.sourceId === id);
    if (rec) {
      rec.amount = income; rec.date = s.date; rec.category = s.category || '兼职';
      rec.updatedAt = ts; rec.updatedBy = cfg.deviceId;
    }
    await saveLedger(l, cfg); await markPending(cfg);
    return s;
  }

  async function pmVoidSale(id, cfg) {
    const l = await getLedger();
    const s = (l.sales || []).find(x => x.id === id && !x.deleted);
    if (!s) throw new Error('销售单不存在或已作废');
    voidSaleInLedger(l, s, cfg);
    await saveLedger(l, cfg); await markPending(cfg);
    return { ok: true };
  }

  // ============ v17.9 预充值平台业务（消耗 ⇄ 销售额配对 / 收益权威实体）============
  // 归属原则：平台侧「记充值 / 录入消耗 / 录入销售额 / 录入收益」仅归属平台；
  // 项目侧快捷操作仅归属项目。项目与平台可通过「关联绑定」共享同一份业务单据，
  // 任一侧编辑/作废都同步另一侧，弹框口径一致；历史实体一律不改动。
  // 消耗只扣平台余额、不进账本明细；销售额与收益记收入进账本明细。

  // 由关联绑定自动补齐单据的 accountId / projectId（不强制归属，用户仍可手选）
  function pmResolveLink(l, input) {
    let accountId = input.accountId || '';
    let projectId = input.projectId || '';
    if (accountId && !projectId) {
      const acc = (l.prepaid || []).find(a => a.id === accountId && !a.deleted && a.kind === 'account');
      if (acc && acc.projectId) projectId = acc.projectId;
    }
    if (!accountId && projectId) {
      const proj = (l.projects || []).find(p => p.id === projectId && !p.deleted);
      if (proj && Array.isArray(proj.platformRefs)) {
        accountId = proj.platformRefs.find(id =>
          (l.prepaid || []).some(a => a.id === id && !a.deleted && a.kind === 'account')) || '';
      }
    }
    const acc = (l.prepaid || []).find(a => a.id === accountId && !a.deleted && a.kind === 'account');
    return { accountId, projectId, acc, platformName: (acc && acc.platform) || '' };
  }

  // 内部：创建一条与消耗配对的销售额（含账本收入流水），并把双方 id 互指
  function createPairedSale(l, c, cfg, opts) {
    opts = opts || {};
    const amount = opts.saleAmount != null ? opts.saleAmount : Math.round((c.qty || 0) * (c.salePrice || 0));
    if (!(amount > 0)) return null;
    const ts = nowISO();
    const s = Object.assign(baseEntity({}, cfg), {
      accountId: c.accountId || '', itemId: c.itemId || '', productId: c.productId || '',
      projectId: c.projectId || '', productName: c.productName || '', platformName: c.platformName || '',
      qty: c.qty || 0, unitPrice: c.salePrice || 0, amount,
      date: c.date || ts.slice(0, 10), note: opts.note || c.note || '销售额',
      category: opts.category || c.category || '其他', consumeId: c.id, unitFixed: true
    });
    const flow = Object.assign(baseEntity({}, cfg), {
      type: 'income', amount, category: s.category,
      note: '销售 ' + (s.productName || '') + (s.qty ? ' ×' + s.qty : ''), date: s.date,
      sourceModule: 'project_mgmt', sourceType: 'app_sale', sourceId: s.id,
      projectId: s.projectId, flowKind: 'app_sale', accountName: s.platformName || undefined,
      unitFixed: true
    });
    s.flowRecordId = flow.id;
    (l.appSales = l.appSales || []).push(s);
    (l.records = l.records || []).push(flow);
    c.saleId = s.id;
    return s;
  }
  // 内部：同步配对销售额实体的账本收入流水
  function syncSaleFlow(l, s, cfg) {
    const ts = nowISO();
    const flow = (l.records || []).find(r => !r.deleted &&
      (r.id === s.flowRecordId || (r.sourceType === 'app_sale' && r.sourceId === s.id)));
    if (flow) {
      flow.amount = s.amount; flow.date = s.date; flow.category = s.category || '其他';
      flow.note = '销售 ' + (s.productName || '') + (s.qty ? ' ×' + s.qty : '');
      flow.accountName = s.platformName || undefined; flow.projectId = s.projectId;
      flow.updatedAt = ts; flow.updatedBy = cfg.deviceId;
    }
    s.updatedAt = ts; s.updatedBy = cfg.deviceId;
  }

  // 录入消耗（单条）：项目/平台关联自动补齐 projectId，携带销售单价与配对位
  async function pmAppConsume(input, cfg) {
    const l = await getLedger();
    const link = pmResolveLink(l, input);
    const acc = link.acc;
    if (!acc) throw new Error('请选择预充值平台账户');
    const qty = Math.max(0, Number(input.qty) || 0);
    if (qty <= 0) throw new Error('数量必须大于 0');
    const unitPrice = fen(input.unitPrice);
    const amount = Math.round(qty * unitPrice);
    if ((acc.balance || 0) < amount) throw new Error('平台余额不足（需 ' + (amount / 100).toFixed(2) + ' 元）');
    const date = input.date || nowISO().slice(0, 10);
    const salePrice = input.salePrice != null ? fen(input.salePrice) : 0;
    const ent = Object.assign(baseEntity(input, cfg), {
      accountId: acc.id, projectId: link.projectId, platformName: link.platformName,
      itemId: input.itemId || '', productId: input.productId || '', productName: input.productName || '',
      qty, unitPrice, amount, date, note: (input.note || '').trim() || '消耗',
      salePrice, saleId: '', unitFixed: true
    });
    (l.appConsumes = l.appConsumes || []).push(ent);
    acc.balance = (acc.balance || 0) - amount; acc.updatedAt = nowISO(); acc.updatedBy = cfg.deviceId;
    (l.prepaid = l.prepaid || []).push(Object.assign(baseEntity({}, cfg), {
      kind: 'txn', accountId: acc.id, type: 'consume', amount, date, sourceId: ent.id,
      projectId: ent.projectId, note: '消耗 ' + (input.productName || '') + ' ×' + qty, unitFixed: true
    }));
    await saveLedger(l, cfg); await markPending(cfg);
    return ent;
  }

  // v17.9 一次录入「消耗 + 配对销售额」：用户确认两个金额后同步生成两条单据
  async function pmAddConsumeWithSale(input, cfg) {
    const l = await getLedger();
    const link = pmResolveLink(l, input);
    const acc = link.acc;
    if (!acc) throw new Error('请选择预充值平台账户');
    const qty = Math.max(0, Number(input.qty) || 0);
    if (qty <= 0) throw new Error('数量必须大于 0');
    const unitPrice = fen(input.unitPrice);
    const amount = Math.round(qty * unitPrice);
    if ((acc.balance || 0) < amount) throw new Error('平台余额不足（需 ' + (amount / 100).toFixed(2) + ' 元）');
    const date = input.date || nowISO().slice(0, 10);
    const salePrice = input.salePrice != null ? fen(input.salePrice) : 0;
    const saleAmount = input.saleAmount != null ? fen(input.saleAmount) : Math.round(qty * salePrice);
    const c = Object.assign(baseEntity({}, cfg), {
      accountId: acc.id, projectId: link.projectId, platformName: link.platformName,
      itemId: input.itemId || '', productId: input.productId || '', productName: input.productName || '',
      qty, unitPrice, amount, date, note: (input.note || '').trim() || '消耗',
      salePrice, saleId: '', category: input.category || '其他', unitFixed: true
    });
    (l.appConsumes = l.appConsumes || []).push(c);
    acc.balance = (acc.balance || 0) - amount; acc.updatedAt = nowISO(); acc.updatedBy = cfg.deviceId;
    (l.prepaid = l.prepaid || []).push(Object.assign(baseEntity({}, cfg), {
      kind: 'txn', accountId: acc.id, type: 'consume', amount, date, sourceId: c.id,
      projectId: c.projectId, note: '消耗 ' + (c.productName || '') + ' ×' + qty, unitFixed: true
    }));
    let s = null;
    if (input.createSale !== false && saleAmount > 0) {
      s = createPairedSale(l, c, cfg, { saleAmount, category: input.saleCategory || input.category || '其他', note: input.note || '' });
    }
    await saveLedger(l, cfg); await markPending(cfg);
    return { consume: c, sale: s };
  }

  // 录入销售额（单条）：支持逐笔对应某个消耗记录 consumeId，配对后双向联动
  async function pmAppSale(input, cfg) {
    const l = await getLedger();
    const amount = fen(input.amount);
    if (amount <= 0) throw new Error('销售额必须大于 0');
    const date = input.date || nowISO().slice(0, 10);
    const link = pmResolveLink(l, input);
    const ent = Object.assign(baseEntity(input, cfg), {
      accountId: link.accountId, projectId: link.projectId, platformName: link.platformName,
      itemId: input.itemId || '', productId: input.productId || '', productName: input.productName || '',
      qty: Number(input.qty) || 0, unitPrice: fen(input.unitPrice), amount,
      date, note: (input.note || '').trim() || '销售额', category: input.category || '其他',
      consumeId: input.consumeId || '', unitFixed: true
    });
    (l.appSales = l.appSales || []).push(ent);
    const flow = Object.assign(baseEntity({}, cfg), {
      type: 'income', amount, category: ent.category,
      note: '销售 ' + (input.productName || '') + (input.qty ? ' ×' + input.qty : ''),
      date, sourceModule: 'project_mgmt', sourceType: 'app_sale', sourceId: ent.id,
      projectId: ent.projectId, flowKind: 'app_sale', accountName: link.platformName || undefined,
      unitFixed: true
    });
    ent.flowRecordId = flow.id;
    (l.records = l.records || []).push(flow);
    if (ent.consumeId) {
      const c = (l.appConsumes || []).find(x => x.id === ent.consumeId && !x.deleted);
      if (c && !c.saleId) { c.saleId = ent.id; c.updatedAt = nowISO(); c.updatedBy = cfg.deviceId; }
    }
    await saveLedger(l, cfg); await markPending(cfg);
    return ent;
  }

  // 编辑消耗：金额=数量×消耗单价，按差额调整平台余额；配对销售额自动同步更新
  async function pmEditAppConsume(id, input, cfg) {
    const l = await getLedger();
    const e = (l.appConsumes || []).find(x => x.id === id && !x.deleted);
    if (!e) throw new Error('消耗记录不存在');
    const link = pmResolveLink(l, input);
    const acc = link.acc;
    if (!acc) throw new Error('请选择平台');
    const qty = Math.max(0, Number(input.qty) || 0);
    const unitPrice = fen(input.unitPrice);
    const amount = Math.round(qty * unitPrice);
    const oldAmount = e.amount || 0;
    if (e.accountId === acc.id) acc.balance = (acc.balance || 0) + oldAmount - amount;
    else {
      const oldAcc = (l.prepaid || []).find(a => a.id === e.accountId && !a.deleted);
      if (oldAcc) oldAcc.balance = (oldAcc.balance || 0) + oldAmount;
      acc.balance = (acc.balance || 0) - amount;
    }
    acc.updatedAt = nowISO(); acc.updatedBy = cfg.deviceId;
    const salePrice = input.salePrice != null ? fen(input.salePrice) : (e.salePrice || 0);
    const saleAmount = input.saleAmount != null ? fen(input.saleAmount) : Math.round(qty * salePrice);
    Object.assign(e, {
      accountId: acc.id, projectId: input.projectId || link.projectId || '',
      platformName: link.platformName || '', itemId: input.itemId || '',
      productId: input.productId || '', productName: input.productName || e.productName || '',
      qty, unitPrice, amount, salePrice,
      date: input.date || e.date, note: (input.note || '').trim(),
      updatedAt: nowISO(), updatedBy: cfg.deviceId
    });
    const txn = (l.prepaid || []).find(t => !t.deleted && t.kind === 'txn' && t.sourceId === id);
    if (txn) { txn.accountId = acc.id; txn.amount = amount; txn.date = e.date; txn.projectId = e.projectId; txn.updatedAt = nowISO(); }
    // 配对销售额：存在则同步，勾选新建则补建，取消勾选则作废配对
    let s = pmPairedSale(l, e);
    if (s) {
      if (input.createSale === false) {
        // 只作废配对销售额与其收入流水，消耗本身与平台余额保持原样
        const flow = (l.records || []).find(r => !r.deleted &&
          (r.id === s.flowRecordId || (r.sourceType === 'app_sale' && r.sourceId === s.id)));
        if (flow) { flow.deleted = true; flow.updatedAt = nowISO(); flow.updatedBy = cfg.deviceId; }
        s.deleted = true; s.updatedAt = nowISO(); s.updatedBy = cfg.deviceId;
        e.saleId = ''; s = null;
      } else {
        Object.assign(s, {
          accountId: e.accountId, projectId: e.projectId, platformName: e.platformName,
          itemId: e.itemId, productId: e.productId, productName: e.productName,
          qty, unitPrice: salePrice, amount: saleAmount, date: e.date,
          note: input.note || s.note, category: input.saleCategory || input.category || s.category || '其他'
        });
        syncSaleFlow(l, s, cfg);
      }
    } else if (input.createSale !== false && saleAmount > 0) {
      s = createPairedSale(l, e, cfg, { saleAmount, category: input.saleCategory || input.category || '其他', note: input.note || '' });
    }
    await saveLedger(l, cfg); await markPending(cfg);
    return { consume: e, sale: s };
  }

  async function pmVoidAppConsume(id, cfg) {
    const l = await getLedger();
    const e = (l.appConsumes || []).find(x => x.id === id && !x.deleted);
    if (!e) throw new Error('消耗记录不存在或已作废');
    voidAppConsumeInLedger(l, e, cfg);
    await saveLedger(l, cfg); await markPending(cfg);
    return { ok: true };
  }

  // 编辑销售额：同步账本收入流水；数量变化或改选对应消耗时，配对消耗与平台余额同步
  async function pmEditAppSale(id, input, cfg) {
    const l = await getLedger();
    const e = (l.appSales || []).find(x => x.id === id && !x.deleted);
    if (!e) throw new Error('销售额记录不存在');
    const amount = fen(input.amount);
    const link = pmResolveLink(l, input);
    const qty = Number(input.qty) || 0;
    Object.assign(e, {
      accountId: link.accountId, projectId: input.projectId || link.projectId || '',
      platformName: link.platformName || '', itemId: input.itemId || '',
      productId: input.productId || '', productName: input.productName || e.productName || '',
      category: input.category || e.category || '其他', qty,
      unitPrice: fen(input.unitPrice), amount,
      date: input.date || e.date, note: (input.note || '').trim(),
      updatedAt: nowISO(), updatedBy: cfg.deviceId
    });
    // 配对关系：改选对应消耗时先解除旧配对
    const wantConsumeId = input.consumeId !== undefined ? (input.consumeId || '') : (e.consumeId || '');
    if (wantConsumeId !== e.consumeId) {
      const oldC = (l.appConsumes || []).find(x => x.id === e.consumeId && !x.deleted);
      if (oldC) { oldC.saleId = ''; oldC.updatedAt = nowISO(); }
    }
    e.consumeId = wantConsumeId;
    const c = wantConsumeId ? (l.appConsumes || []).find(x => x.id === wantConsumeId && !x.deleted) : null;
    if (c) {
      c.saleId = e.id; c.updatedAt = nowISO(); c.updatedBy = cfg.deviceId;
      // 数量变化 → 消耗数量与消耗金额按消耗单价重算，平台余额与余额流水同步
      if (qty > 0 && qty !== c.qty) {
        const newCAmount = Math.round(qty * (c.unitPrice || 0));
        const acc = (l.prepaid || []).find(a => a.id === c.accountId && !a.deleted && a.kind === 'account');
        if (acc) { acc.balance = (acc.balance || 0) + (c.amount || 0) - newCAmount; acc.updatedAt = nowISO(); acc.updatedBy = cfg.deviceId; }
        const txn = (l.prepaid || []).find(t => !t.deleted && t.kind === 'txn' && t.sourceId === c.id);
        if (txn) { txn.amount = newCAmount; txn.updatedAt = nowISO(); }
        c.qty = qty; c.amount = newCAmount; c.updatedAt = nowISO();
      }
      c.date = e.date; c.projectId = e.projectId; c.platformName = e.platformName;
      c.itemId = e.itemId; c.productName = e.productName; c.updatedAt = nowISO();
    }
    syncSaleFlow(l, e, cfg);
    await saveLedger(l, cfg); await markPending(cfg);
    return e;
  }

  async function pmVoidAppSale(id, cfg) {
    const l = await getLedger();
    const e = (l.appSales || []).find(x => x.id === id && !x.deleted);
    if (!e) throw new Error('销售额记录不存在或已作废');
    voidAppSaleInLedger(l, e, cfg);
    await saveLedger(l, cfg); await markPending(cfg);
    return { ok: true };
  }

  // ============ v17.9 收益记录（权威实体）：项目录入收益 ↔ 平台余额/明细双向联动 ============
  async function pmAddPlatformIncome(input, cfg) {
    const l = await getLedger();
    const amount = fen(input.amount);
    if (amount <= 0) throw new Error('收益金额必须大于 0');
    const date = input.date || nowISO().slice(0, 10);
    const link = pmResolveLink(l, input);
    const inc = Object.assign(baseEntity({}, cfg), {
      accountId: link.accountId, projectId: input.projectId || link.projectId || '',
      platformName: link.platformName || input.platformName || '',
      amount, date, note: String(input.note || '').trim(), category: input.category || '其他',
      flowRecordId: '', txnId: '', unitFixed: true
    });
    const flow = Object.assign(baseEntity({}, cfg), {
      type: 'income', amount, category: inc.category,
      note: inc.note || ('平台收益' + (inc.platformName ? ' · ' + inc.platformName : '')), date,
      sourceModule: 'project_mgmt', sourceType: 'platform_income', sourceId: inc.id,
      projectId: inc.projectId, flowKind: 'platform_income',
      accountName: inc.platformName || undefined, unitFixed: true
    });
    inc.flowRecordId = flow.id;
    (l.platformIncomes = l.platformIncomes || []).push(inc);
    (l.records = l.records || []).push(flow);
    if (link.acc) {
      link.acc.balance = (link.acc.balance || 0) + amount; link.acc.updatedAt = nowISO(); link.acc.updatedBy = cfg.deviceId;
      const txn = Object.assign(baseEntity({}, cfg), {
        kind: 'txn', accountId: link.acc.id, type: 'income', amount, date,
        sourceId: inc.id, projectId: inc.projectId, note: '平台收益到账 · ' + link.acc.platform, unitFixed: true
      });
      inc.txnId = txn.id;
      (l.prepaid = l.prepaid || []).push(txn);
    }
    await saveLedger(l, cfg); await markPending(cfg);
    return inc;
  }

  async function pmEditPlatformIncome(id, input, cfg) {
    const l = await getLedger();
    const inc = (l.platformIncomes || []).find(x => x.id === id && !x.deleted);
    if (!inc) throw new Error('收益记录不存在或已作废');
    const amount = fen(input.amount);
    if (amount <= 0) throw new Error('收益金额必须大于 0');
    const date = input.date || inc.date, ts = nowISO();
    const delta = amount - (inc.amount || 0);
    // 旧平台余额回退
    if (inc.txnId) {
      const oldTxn = (l.prepaid || []).find(t => t.id === inc.txnId && !t.deleted);
      if (oldTxn) {
        const oldAcc = (l.prepaid || []).find(a => a.id === oldTxn.accountId && !a.deleted);
        if (oldAcc) { oldAcc.balance = (oldAcc.balance || 0) - (oldTxn.amount || 0); oldAcc.updatedAt = ts; }
        oldTxn.deleted = true; oldTxn.updatedAt = ts;
      }
    }
    const link = pmResolveLink(l, input);
    if (link.acc) {
      link.acc.balance = (link.acc.balance || 0) + amount; link.acc.updatedAt = ts; link.acc.updatedBy = cfg.deviceId;
      const txn = Object.assign(baseEntity({}, cfg), {
        kind: 'txn', accountId: link.acc.id, type: 'income', amount, date,
        sourceId: inc.id, projectId: input.projectId || link.projectId || '',
        note: '平台收益到账 · ' + link.acc.platform, unitFixed: true
      });
      inc.txnId = txn.id;
      (l.prepaid = l.prepaid || []).push(txn);
    } else inc.txnId = '';
    const flow = (l.records || []).find(r => !r.deleted && (r.id === inc.flowRecordId || r.sourceId === inc.id));
    if (flow) {
      flow.amount = amount; flow.date = date; flow.category = input.category || '其他';
      flow.note = String(input.note || '').trim() || ('平台收益' + (link.platformName ? ' · ' + link.platformName : ''));
      flow.accountName = link.platformName || undefined; flow.projectId = input.projectId || link.projectId || '';
      flow.updatedAt = ts; flow.updatedBy = cfg.deviceId;
    }
    Object.assign(inc, {
      accountId: link.accountId, projectId: input.projectId || link.projectId || '',
      platformName: link.platformName || '', amount, date,
      note: String(input.note || '').trim(), category: input.category || '其他',
      updatedAt: ts, updatedBy: cfg.deviceId
    });
    await saveLedger(l, cfg); await markPending(cfg);
    return inc;
  }

  async function pmVoidPlatformIncome(id, cfg) {
    const l = await getLedger();
    const inc = (l.platformIncomes || []).find(x => x.id === id && !x.deleted);
    if (!inc) throw new Error('收益记录不存在或已作废');
    voidIncomeInLedger(l, inc, cfg);
    await saveLedger(l, cfg); await markPending(cfg);
    return { ok: true };
  }
  // ============ v18.1 统一口径计算（纯函数：不写库、不改动任何历史实体） ============
  // 口径：
  // ① 关联平台的项目：只有「充值」计为消费；消耗扣的是平台余额，不二次计费；
  // ② 项目收益合计 = 销售额 − 消耗额；平台收益合计 = 销售额 − 累计充值；
  // ③ v18.1 总投入 = 所有计费项 = 充值(含手续费) + 采购(含运费) + 采购自用成本；手续费单列展示；
  // ④ v18.1 毛利率 = 收益合计 ÷ 总投入（原为 ÷ 消耗额，分母改为全部计费项）；
  // ⑤ 看板/卡片/操作流水/平台详情全部由这里实时算，录入、编辑、作废后自动更新。
  function pmLinkedPlatformIds(l, projectId) {
    const ids = [];
    const accounts = (l.prepaid || []).filter(a => !a.deleted && a.kind === 'account');
    const proj = (l.projects || []).find(p => p.id === projectId && !p.deleted);
    (proj && Array.isArray(proj.platformRefs) ? proj.platformRefs : []).forEach(id => {
      if (accounts.some(a => a.id === id) && !ids.includes(id)) ids.push(id);
    });
    accounts.forEach(a => { if (a.projectId === projectId && !ids.includes(a.id)) ids.push(a.id); });
    return ids;
  }

  function pmProjectMetrics(l, projectId) {
    const platformIds = pmLinkedPlatformIds(l, projectId);
    const linked = platformIds.length > 0;
    // 严格按 projectId 归属：平台自己的单据不会被算进项目（平台功能仅归属平台）
    const own = x => !x.deleted && x.projectId === projectId;
    const sum = (arr, f) => arr.reduce((s, x) => s + (f ? (f(x) || 0) : (x.amount || 0)), 0);
    const recharges = (l.recharges || []).filter(own);
    const consumes = (l.appConsumes || []).filter(own);
    const appSales = (l.appSales || []).filter(own);
    const incomes = (l.platformIncomes || []).filter(own);
    const purchases = (l.purchases || []).filter(own);
    const sales = (l.sales || []).filter(own);
    const usages = (l.usage || []).filter(own);
    const recharge = sum(recharges, x => (x.amount || 0) + (x.fee || 0)); // 含手续费
    const rechargeFee = sum(recharges, x => x.fee || 0);                 // 手续费（单列展示，已含在 recharge 内）
    const consume = sum(consumes);
    const appSale = sum(appSales);
    const manualIncome = sum(incomes);
    const purchaseCost = sum(purchases, x => (x.total || 0) + (x.freight || 0));
    const saleIncome = sum(sales, x => x.income || 0);
    const saleProfit = sum(sales, x => x.profit || 0);
    const selfUseCost = sum(usages.filter(u => u.usageType === 'self_use'), u => u.cost || 0);
    const income = linked ? (appSale - consume) : manualIncome;    // 累计收益 / 收益合计
    const gross = linked ? income : saleProfit;                     // 毛利
    // v18.1 总投入 = 所有计费项：充值(含手续费) + 采购(含运费) + 采购自用成本；手续费已含在 recharge 内、另单列展示
    const totalCost = linked ? (recharge + purchaseCost + selfUseCost) : purchaseCost;
    const totalIncome = linked ? appSale : saleIncome;              // 总收入
    // v18.1 毛利率 = 收益合计 ÷ 总投入（旧版为 ÷ 消耗额，分母改为全部计费项）
    const marginBase = linked ? totalCost : purchaseCost;
    const margin = marginBase > 0 ? gross / marginBase : 0;
    const net = linked ? (appSale - recharge) : (manualIncome - recharge); // 净收益
    const balance = platformIds.reduce((s, id) => {
      const a = (l.prepaid || []).find(x => x.id === id && !x.deleted); return s + (a?.balance || 0);
    }, 0);
    return {
      linked, platformIds, recharge, rechargeFee, consume, appSale, manualIncome,
      purchaseCost, saleIncome, saleProfit, selfUseCost, income, totalCost, totalIncome,
      gross, margin, net, balance,
      counts: {
        recharge: recharges.length, consume: consumes.length, appSale: appSales.length,
        income: incomes.length, purchase: purchases.length, sale: sales.length
      },
      recharges, consumes, appSales, incomes
    };
  }

  function pmPlatformMetrics(l, accountId) {
    const own = x => !x.deleted && x.accountId === accountId;
    const sum = (arr, f) => arr.reduce((s, x) => s + (f ? (f(x) || 0) : (x.amount || 0)), 0);
    const acc = (l.prepaid || []).find(a => a.id === accountId && !a.deleted && a.kind === 'account');
    const recharge = sum((l.recharges || []).filter(own), x => (x.amount || 0) + (x.fee || 0));
    const consume = sum((l.appConsumes || []).filter(own));
    const appSale = sum((l.appSales || []).filter(own));
    const manualIncome = sum((l.platformIncomes || []).filter(own));
    return {
      balance: acc?.balance || 0, recharge, consume, appSale, manualIncome,
      income: appSale - recharge,        // 平台收益合计 = 销售额 − 累计充值
      projectIncome: appSale - consume,  // 项目参考口径 = 销售额 − 消耗额
      counts: {
        recharge: (l.recharges || []).filter(own).length,
        consume: (l.appConsumes || []).filter(own).length,
        appSale: (l.appSales || []).filter(own).length,
        income: (l.platformIncomes || []).filter(own).length
      }
    };
  }

  // ============ v18.2 孤儿数据扫描与清理（脏数据修复，绝不碰有效数据） ============
  // 背景：删除项目/平台时只软删主体，其下业务单据仍留在各集合；账本明细删了，
  //       「全部项目检索」仍能翻出这些「孤儿单据」（如截图里「调拨给『』」项目名已空）。
  // 安全不变量：
  //   ① 单据只要有任一宿主（项目/平台）存活 → 一律不动；
  //   ② 完全没有宿主引用的单据（独立数据） → 一律不动；
  //   ③ 非项目来源的正常账本记录 → 一律不动；
  //   ④ 只软删（写墓碑时间），随分块同步传播，不会被旧设备同步回来复活。
  function pmLiveHosts(l) {
    const liveProjects = new Set((l.projects || []).filter(x => !x.deleted).map(x => x.id));
    const liveAccounts = new Set((l.prepaid || []).filter(x => !x.deleted && x.kind === 'account').map(x => x.id));
    const accByName = {}; // 含已删，用于判断 accountName 指向的宿主是否还在
    (l.prepaid || []).filter(x => x.kind === 'account').forEach(a => {
      if (!accByName[a.platform] || a.deleted !== true) accByName[a.platform] = a.id;
    });
    return { liveProjects, liveAccounts, accByName };
  }
  // 'live'=有存活宿主 / 'none'=无宿主引用 / 'orphan'=宿主全删
  function pmHostState(refs, hosts) {
    const real = (refs || []).filter(r => r && r.id);
    if (!real.length) return 'none';
    for (const r of real) {
      const live = r.t === 'project' ? hosts.liveProjects.has(r.id) : hosts.liveAccounts.has(r.id);
      if (live) return 'live';
    }
    return 'orphan';
  }
  function pmEntityState(e, hosts) {
    return pmHostState([
      { t: 'project', id: e.projectId },
      { t: 'account', id: e.accountId },
      { t: 'project', id: e.toProjectId },
      ...(Array.isArray(e.fromProjectIds) ? e.fromProjectIds.map(id => ({ t: 'project', id })) : [])
    ], hosts);
  }
  function pmRecordState(r, hosts) {
    return pmHostState([
      { t: 'project', id: r.projectId },
      { t: 'account', id: r.accountName ? hosts.accByName[r.accountName] : '' }
    ], hosts);
  }
  // 关联流水只认精确 id 关联，且关联记录自身不指向存活宿主才联动清理
  function pmLinkedFlowIds(l, e, hosts) {
    const recs = [], txns = [];
    (l.records || []).forEach(r => {
      if (r.deleted) return;
      if ((e.flowRecordId && r.id === e.flowRecordId) || (e.id && r.sourceId === e.id)) {
        if (pmRecordState(r, hosts) !== 'live') recs.push(r.id);
      }
    });
    (l.prepaid || []).forEach(t => {
      if (t.deleted || t.kind !== 'txn') return;
      if ((e.txnId && t.id === e.txnId) || (e.id && t.sourceId === e.id)) txns.push(t.id);
    });
    return { recs, txns };
  }
  function pmScanOrphansIn(l) {
    const hosts = pmLiveHosts(l);
    const groups = [];
    const add = (key, label, coll, list, descOf, amountOf) => {
      const items = list.map(e => {
        const lk = pmLinkedFlowIds(l, e, hosts);
        return {
          id: e.id, date: e.date || e.inDate || '', amount: amountOf(e),
          desc: descOf(e), linkedRecords: lk.recs, linkedTxns: lk.txns
        };
      });
      if (items.length) groups.push({ key, label, coll, count: items.length, items });
    };
    const orphan = e => pmEntityState(e, hosts) === 'orphan';
    add('purchases', '采购单', 'purchases', (l.purchases || []).filter(x => !x.deleted && orphan(x)),
      e => '采购' + (e.productName ? ' · ' + e.productName : ''), e => (e.total || 0) + (e.freight || 0));
    add('sales', '销售单', 'sales', (l.sales || []).filter(x => !x.deleted && orphan(x)),
      e => '销售' + (e.productName ? ' · ' + e.productName : ''), e => e.income || 0);
    add('usage', '出入库 / 调拨', 'usage', (l.usage || []).filter(x => !x.deleted && orphan(x)),
      e => (e.usageType === 'transfer_out' ? '调拨' : e.usageType === 'self_use' ? '自用' : e.usageType === 'sale' ? '销售出库' : '出库') + (e.expenseCategory ? ' · ' + e.expenseCategory : ''),
      e => e.cost || 0);
    add('appConsumes', '消耗记录', 'appConsumes', (l.appConsumes || []).filter(x => !x.deleted && orphan(x)),
      e => '消耗' + (e.productName ? ' · ' + e.productName : ''), e => e.amount || 0);
    add('appSales', '销售额记录', 'appSales', (l.appSales || []).filter(x => !x.deleted && orphan(x)),
      e => '销售额' + (e.productName ? ' · ' + e.productName : ''), e => e.amount || 0);
    add('recharges', '充值记录', 'recharges', (l.recharges || []).filter(x => !x.deleted && orphan(x)),
      e => '充值' + (e.platformName ? ' · ' + e.platformName : ''), e => (e.amount || 0) + (e.fee || 0));
    add('platformIncomes', '收益记录', 'platformIncomes', (l.platformIncomes || []).filter(x => !x.deleted && orphan(x)),
      e => '收益' + (e.platformName ? ' · ' + e.platformName : ''), e => e.amount || 0);
    add('prepaidTxn', '平台余额流水', 'prepaid', (l.prepaid || []).filter(x => !x.deleted && x.kind === 'txn' && orphan(x)),
      e => (e.type === 'recharge' ? '充值' : e.type === 'income' ? '收益' : '余额') + (e.note ? ' · ' + e.note : ''), e => e.amount || 0);
    // 残留项目账本流水：检索会从 records(recharge/platform_income) 读到，宿主已删则清
    const recItems = (l.records || []).filter(r => !r.deleted &&
      ['recharge', 'platform_income', 'app_sale'].indexOf(r.flowKind) >= 0 &&
      pmRecordState(r, hosts) === 'orphan'
    ).map(r => ({
      id: r.id, date: r.date || '', amount: r.amount || 0,
      desc: (r.flowKind === 'recharge' ? '充值' : r.flowKind === 'platform_income' ? '收益' : '销售额') + (r.accountName ? ' · ' + r.accountName : ''),
      linkedRecords: [], linkedTxns: []
    }));
    if (recItems.length) groups.push({ key: 'projectRecords', label: '残留项目账本流水', coll: 'records', count: recItems.length, items: recItems });
    return { groups, total: groups.reduce((s, g) => s + g.count, 0) };
  }
  // 纯读扫描：不写任何数据，供 UI 先预览
  async function pmScanOrphans() {
    return pmScanOrphansIn(await getLedger());
  }
  // 按勾选类别软删孤儿及联动流水；只改被确认的实体，写墓碑随同步传播
  async function pmCleanOrphans(keys, cfg) {
    const l = await getLedger();
    const scan = pmScanOrphansIn(l);
    const chosen = Array.isArray(keys) && keys.length ? new Set(keys) : new Set(scan.groups.map(g => g.key));
    const ts = nowISO();
    const stat = {};
    let total = 0;
    const mark = (coll, id) => {
      const e = (l[coll] || []).find(x => x.id === id);
      if (e && !e.deleted) { e.deleted = true; e.updatedAt = ts; e.updatedBy = cfg.deviceId; return 1; }
      return 0;
    };
    scan.groups.forEach(g => {
      if (!chosen.has(g.key)) return;
      let n = 0;
      g.items.forEach(it => {
        n += mark(g.coll, it.id);
        (it.linkedRecords || []).forEach(rid => { n += mark('records', rid); });
        (it.linkedTxns || []).forEach(tid => { n += mark('prepaid', tid); });
      });
      if (n > 0) { stat[g.key] = n; total += n; }
    });
    if (total > 0) { await saveLedger(l, cfg); await markPending(cfg); }
    return { stat, total };
  }

  // 作废采购单：回退库存并清流水；批次已被消耗则拒绝，避免库存为负
  async function pmVoidPurchase(id, cfg) {
    const l = await getLedger();
    const p = (l.purchases || []).find(x => x.id === id && !x.deleted);
    if (!p) throw new Error('采购单不存在或已作废');
    const batches = (l.inventory || []).filter(b => !b.deleted && b.purchaseId === id);
    if (batches.some(b => (b.inQty || 0) !== (b.remainQty || 0))) throw new Error('该采购批次已被出库/销售消耗，不能作废（避免库存错乱）');
    batches.forEach(b => { b.deleted = true; b.updatedAt = nowISO(); b.updatedBy = cfg.deviceId; });
    if (p.payType === 'balance' && p.accountId) {
      const acc = (l.prepaid || []).find(a => a.id === p.accountId && !a.deleted);
      if (acc) { acc.balance = (acc.balance || 0) + (p.total || 0); acc.updatedAt = nowISO(); acc.updatedBy = cfg.deviceId; }
      const txn = (l.prepaid || []).find(t => !t.deleted && t.kind === 'txn' && t.accountId === p.accountId && t.type === 'consume' && t.date === p.date && t.amount === (p.total || 0));
      if (txn) { txn.deleted = true; txn.updatedAt = nowISO(); }
    }
    p.deleted = true; p.updatedAt = nowISO(); p.updatedBy = cfg.deviceId;
    const rec = (l.records || []).find(r => !r.deleted && r.flowKind === 'purchase' && r.date === p.date && r.amount === (p.total || 0));
    if (rec) { rec.deleted = true; rec.updatedAt = nowISO(); rec.updatedBy = cfg.deviceId; }
    await saveLedger(l, cfg); await markPending(cfg);
    return { ok: true };
  }

  // 作废出库：回退库存并清流水；不动历史批次，改为新建一个回退批次
  async function pmVoidUsage(id, cfg) {
    const l = await getLedger();
    const u = (l.usage || []).find(x => x.id === id && !x.deleted);
    if (!u) throw new Error('出库记录不存在或已作废');
    const qty = u.qty || 0;
    const unitCost = qty > 0 ? Math.round((u.cost || 0) / qty) : 0;
    (l.inventory = l.inventory || []).push(Object.assign(baseEntity({}, cfg), {
      productId: u.productId, projectId: u.projectId || '', purchaseId: '',
      inQty: qty, remainQty: qty, unitCost,
      inDate: u.date || nowISO().slice(0, 10), unitFixed: true, note: '作废出库回退'
    }));
    if (Array.isArray(u.fromProjectIds) && u.fromProjectIds.length) {
      (l.usage || []).forEach(t => {
        if (!t.deleted && t.usageType === 'transfer_out' && t.toProjectId === u.projectId &&
          t.productId === u.productId && t.date === u.date) { t.deleted = true; t.updatedAt = nowISO(); }
      });
    }
    u.deleted = true; u.updatedAt = nowISO(); u.updatedBy = cfg.deviceId;
    if (u.usageType === 'self_use') {
      const rec = (l.records || []).find(r => !r.deleted && r.flowKind === 'self_use' && r.date === u.date && r.sourceId === u.productId && r.amount === (u.cost || 0));
      if (rec) { rec.deleted = true; rec.updatedAt = nowISO(); }
    }
    await saveLedger(l, cfg); await markPending(cfg);
    return { ok: true };
  }

  // 编辑采购单：批次未消耗可改数量/金额并同步库存与流水；已消耗只允许改供应商/备注/日期
  async function pmEditPurchase(id, patch, cfg) {
    const l = await getLedger();
    const p = (l.purchases || []).find(x => x.id === id && !x.deleted);
    if (!p) throw new Error('采购单不存在');
    const batches = (l.inventory || []).filter(b => !b.deleted && b.purchaseId === id);
    const locked = batches.some(b => (b.inQty || 0) !== (b.remainQty || 0));
    const wantQty = patch.qty != null ? Math.max(0, Number(patch.qty) || 0) : p.qty;
    const wantTotal = patch.total != null ? fen(patch.total) : p.total;
    const moneyChanged = wantQty !== p.qty || wantTotal !== p.total || (patch.freight != null && fen(patch.freight) !== p.freight);
    if (locked && moneyChanged) throw new Error('该批次已被消耗，数量/金额不可改；只能改供应商/备注/日期。如需调整请先作废未被消耗部分或重新录入');
    const freight = patch.freight != null ? fen(patch.freight) : p.freight;
    const inCost = wantTotal + (l.pmConfig && l.pmConfig.freightInCost !== false ? freight : 0);
    const unitCost = wantQty > 0 ? Math.round(inCost / wantQty) : 0;
    Object.assign(p, {
      qty: wantQty, total: wantTotal, freight, unitCost,
      supplier: patch.supplier !== undefined ? String(patch.supplier).trim() : p.supplier,
      date: patch.date || p.date, note: patch.note !== undefined ? String(patch.note).trim() : p.note,
      updatedAt: nowISO(), updatedBy: cfg.deviceId
    });
    if (!locked && batches.length) {
      batches.forEach(b => { b.inQty = wantQty; b.remainQty = wantQty; b.unitCost = unitCost; b.inDate = p.date; b.updatedAt = nowISO(); });
      const rec = (l.records || []).find(r => !r.deleted && r.flowKind === 'purchase' && r.date === p.date && r.amount === (p.total || 0));
      if (rec && moneyChanged) { rec.amount = wantTotal; rec.date = p.date; rec.updatedAt = nowISO(); }
    }
    await saveLedger(l, cfg); await markPending(cfg);
    return { ok: true };
  }

  // 编辑出库：只允许改日期/分类/备注（数量与成本锁定，避免库存错乱）；要改请作废后重录
  async function pmEditUsage(id, patch, cfg) {
    const l = await getLedger();
    const u = (l.usage || []).find(x => x.id === id && !x.deleted);
    if (!u) throw new Error('出库记录不存在');
    u.date = patch.date || u.date;
    if (patch.expenseCategory !== undefined) u.expenseCategory = String(patch.expenseCategory).trim() || null;
    if (patch.note !== undefined) u.note = String(patch.note).trim();
    u.updatedAt = nowISO(); u.updatedBy = cfg.deviceId;
    if (u.usageType === 'self_use') {
      const rec = (l.records || []).find(r => !r.deleted && r.flowKind === 'self_use' && r.date === u.date && r.sourceId === u.productId && r.amount === (u.cost || 0));
      if (rec) { rec.date = u.date; if (patch.expenseCategory !== undefined) rec.category = u.expenseCategory || rec.category; rec.updatedAt = nowISO(); }
    }
    await saveLedger(l, cfg); await markPending(cfg);
    return { ok: true };
  }

  // ---------- 资产 / 负债 ----------
  async function addAccount(input, cfg, kind) {
    const l = await getLedger();
    const key = kind === 'liability' ? 'liabilities' : 'accounts';
    const ent = Object.assign(baseEntity(input, cfg), {
      name: (input.name || '未命名').trim(), type: input.type || 'other',
      balance: fen(input.balance), note: (input.note || '').trim()
    });
    l[key].push(ent);
    await saveLedger(l, cfg); await markPending(cfg);
    return ent;
  }
  async function updateAccount(id, patch, cfg, kind) {
    const l = await getLedger();
    const key = kind === 'liability' ? 'liabilities' : 'accounts';
    const i = l[key].findIndex(a => a.id === id);
    if (i < 0) throw new Error('不存在');
    const merged = Object.assign({}, l[key][i], patch, { id, createdAt: l[key][i].createdAt, updatedAt: nowISO(), updatedBy: cfg.deviceId });
    if (patch.balance !== undefined) merged.balance = fen(patch.balance);
    l[key][i] = merged;
    await saveLedger(l, cfg); await markPending(cfg);
    return merged;
  }
  async function deleteAccount(id, cfg, kind) {
    const l = await getLedger();
    const key = kind === 'liability' ? 'liabilities' : 'accounts';
    const e = l[key].find(a => a.id === id);
    if (!e) return;
    e.deleted = true; e.updatedAt = nowISO(); e.updatedBy = cfg.deviceId;
    l.records.forEach(r => { if (r.accountId === id) { r.accountId = null; r.updatedAt = nowISO(); } });
    await saveLedger(l, cfg); await markPending(cfg);
  }

  // ---------- 借欠款 ----------
  async function addLoan(input, cfg) {
    const l = await getLedger();
    const ent = Object.assign(baseEntity(input, cfg), {
      direction: input.direction === 'borrow' ? 'borrow' : 'lend',
      person: (input.person || '未填写').trim(), amount: fen(input.amount),
      date: input.date || nowISO().slice(0, 10), dueDate: input.dueDate || '',
      note: (input.note || '').trim(), status: 'open', settledDate: ''
    });
    l.loans.push(ent);
    await saveLedger(l, cfg); await markPending(cfg);
    return ent;
  }
  async function updateLoan(id, patch, cfg) {
    const l = await getLedger();
    const i = l.loans.findIndex(x => x.id === id);
    if (i < 0) throw new Error('不存在');
    const merged = Object.assign({}, l.loans[i], patch, { id, createdAt: l.loans[i].createdAt, updatedAt: nowISO(), updatedBy: cfg.deviceId });
    if (patch.amount !== undefined) merged.amount = fen(patch.amount);
    l.loans[i] = merged;
    await saveLedger(l, cfg); await markPending(cfg);
    return merged;
  }
  async function settleLoan(id, cfg, settled) {
    const l = await getLedger();
    const e = l.loans.find(x => x.id === id);
    if (!e) return;
    e.status = settled ? 'settled' : 'open';
    e.settledDate = settled ? nowISO().slice(0, 10) : '';
    e.updatedAt = nowISO(); e.updatedBy = cfg.deviceId;
    await saveLedger(l, cfg); await markPending(cfg);
  }
  async function deleteLoan(id, cfg) {
    const l = await getLedger();
    const e = l.loans.find(x => x.id === id);
    if (!e) return;
    e.deleted = true; e.updatedAt = nowISO(); e.updatedBy = cfg.deviceId;
    await saveLedger(l, cfg); await markPending(cfg);
  }

  // ---------- 黄金买卖 ----------
  async function addGoldTrade(input, cfg) {
    const l = await getLedger();
    const ent = Object.assign(baseEntity(input, cfg), {
      type: input.type === 'sell' ? 'sell' : 'buy',
      date: input.date || nowISO().slice(0, 10),
      grams: Number(input.grams) || 0,          // 克数
      price: Number(input.price) || 0,          // 成交单价（元/克）
      fee: Number(input.fee) || 0,              // 手续费（元）
      note: (input.note || '').trim()
    });
    l.goldTrades = l.goldTrades || [];
    l.goldTrades.push(ent);
    await saveLedger(l, cfg); await markPending(cfg);
    return ent;
  }
  async function updateGoldTrade(id, patch, cfg) {
    const l = await getLedger();
    const i = (l.goldTrades || []).findIndex(x => x.id === id);
    if (i < 0) throw new Error('不存在');
    const merged = Object.assign({}, l.goldTrades[i], patch, { id, createdAt: l.goldTrades[i].createdAt, updatedAt: nowISO(), updatedBy: cfg.deviceId });
    ['grams', 'price', 'fee'].forEach(k => { if (patch[k] !== undefined) merged[k] = Number(patch[k]) || 0; });
    l.goldTrades[i] = merged;
    await saveLedger(l, cfg); await markPending(cfg);
    return merged;
  }
  async function deleteGoldTrade(id, cfg) {
    const l = await getLedger();
    const e = (l.goldTrades || []).find(x => x.id === id);
    if (!e) return;
    e.deleted = true; e.updatedAt = nowISO(); e.updatedBy = cfg.deviceId;
    await saveLedger(l, cfg); await markPending(cfg);
  }
  async function setGoldPrice(obj, cfg) {
    const l = await getLedger();
    l.goldPrice = Object.assign({}, l.goldPrice || {}, obj, { updatedAt: nowISO() });
    await saveLedger(l, cfg); await markPending(cfg);
    return l.goldPrice;
  }

  // ---------- 预算 / 分类 ----------
  // 安全更新账本级元信息（内部重新读最新账本，避免用过期快照覆盖）
  async function setLedgerMeta(patch, cfg) {
    const l = await getLedger();
    Object.assign(l, patch);
    await saveLedger(l, cfg); await markPending(cfg);
    return l;
  }
  async function setBudget(month, amount, cfg) {
    const l = await getLedger();
    l.budgets = l.budgets || {}; l.budgets[month] = fen(amount);
    await saveLedger(l, cfg); await markPending(cfg);
  }
  async function setCategories(cats, cfg) {
    const l = await getLedger(); l.categories = cats;
    await saveLedger(l, cfg); await markPending(cfg);
  }
  // 删除一个分类。policy: 'keep' 保留历史记录的分类名（仍可按此分类查询）；
  // 'reclassify' 把使用该分类的记录改为「其他」。返回受影响记录数。
  async function deleteCategory(type, name, policy, cfg) {
    const l = await getLedger();
    const list = (l.categories && l.categories[type]) || [];
    if (list.indexOf(name) < 0) return 0;
    let affected = 0;
    if (policy === 'reclassify') {
      const fallback = (l.categories && l.categories[type] || []).includes('其他') ? '其他' : (list.find(c => c !== name) || '其他');
      (l.records || []).forEach(r => {
        if (!r.deleted && r.type === type && r.category === name) {
          r.category = fallback;
          r.updatedAt = nowISO(); r.updatedBy = cfg.deviceId;
          affected++;
        }
      });
    }
    l.categories[type] = list.filter(c => c !== name);
    await saveLedger(l, cfg); await markPending(cfg);
    return affected;
  }
  // 分类排序：把 name 移动到同类型的 targetIndex 位置
  async function reorderCategory(type, name, targetIndex, cfg) {
    const l = await getLedger();
    const list = (l.categories && l.categories[type]) || [];
    const from = list.indexOf(name);
    if (from < 0 || targetIndex < 0 || targetIndex >= list.length || from === targetIndex) return;
    const next = list.slice();
    next.splice(from, 1);
    next.splice(targetIndex, 0, name);
    l.categories[type] = next;
    await saveLedger(l, cfg); await markPending(cfg);
  }

  function summary(l) {
    const live = arr => (arr || []).filter(x => !x.deleted);
    const assetTotal = live(l.accounts).reduce((s, a) => s + (a.balance || 0), 0);
    const liabilityTotal = live(l.liabilities).reduce((s, a) => s + (a.balance || 0), 0);
    const lendOpen = live(l.loans).filter(x => x.direction === 'lend' && x.status === 'open').reduce((s, x) => s + (x.amount || 0), 0);
    const borrowOpen = live(l.loans).filter(x => x.direction === 'borrow' && x.status === 'open').reduce((s, x) => s + (x.amount || 0), 0);
    // 黄金持仓市值（元 -> 分）计入总资产
    let goldGrams = 0;
    live(l.goldTrades).forEach(t => { const g = Number(t.grams) || 0; goldGrams += (t.type === 'sell' ? -g : g); });
    const goldPrice = (l.goldPrice && Number(l.goldPrice.perGram) > 0) ? Number(l.goldPrice.perGram) : 0;
    const goldValue = Math.max(0, Math.round(goldGrams * goldPrice * 100));
    const totalAsset = assetTotal + goldValue;
    const netWorth = assetTotal + goldValue + lendOpen - liabilityTotal - borrowOpen;
    return { assetTotal, liabilityTotal, lendOpen, borrowOpen, netWorth, goldValue, totalAsset };
  }

  // ================= 数据分区单一注册表（v18.5）=================
  // 所有数据通道（GitHub 分块同步 / qzb 导出导入 / qing 原生导出）都以这里为权威清单。
  // 以后新增任何数据模块，只需在下方登记一次，就自动被「上传/拉取/导出/导入」全覆盖，
  // 不再出现"某处加了字段但同步或导出漏掉"的不对应问题。
  //   arrays        —— 数组型实体分区（每个实体独立 SHA 乐观锁）
  //   meta          —— 挂在 meta 块上的标量/对象字段
  //   qzbTopLevels  —— 在 qzb 兼容格式里有独立顶层字段的数组（其余归入 pm）
  const DATA_LAYOUT = {
    arrays: [
      'records', 'accounts', 'liabilities', 'loans', 'goldTrades',
      'projects', 'products', 'prepaid', 'purchases', 'inventory', 'usage', 'sales', 'pmRules',
      'appConsumes', 'appSales', 'projectItems', 'recharges', 'platformIncomes',
      'installments', 'rateHistories', 'installmentOverrides'
    ],
    meta: [
      'displayName', 'categories', 'budgets', 'devices', 'splitPeople', 'feeRate',
      'paymentMethods', 'lastPaymentMethod', 'paymentMethodTombstones', 'paymentMethodAddedAt',
      'catMeta', 'quickAmounts', 'p2pSource', 'goldPrice', 'pmSeeded', 'pmConfig', 'installParams'
    ],
    qzbTopLevels: ['records', 'accounts', 'liabilities', 'loans', 'goldTrades']
  };
  const PART_KEYS = DATA_LAYOUT.arrays;

  // ================= 资产负债 / 分期摊还 API（v19.0）=================
  // 摊还计算委托给纯函数 amort.js（window.Amort）；store 只负责持久化与账本明细联动。
  function _amort() { return global.Amort || (typeof Amort !== 'undefined' ? Amort : null); }

  // —— 贷款台账 CRUD ——
  async function addInstallment(input, cfg) {
    const l = await getLedger();
    const ent = Object.assign(baseEntity(input, cfg), {
      name: (input.name || '未命名贷款').trim(),
      type: input.type || '房贷',
      principal: fen(input.principal),                  // 元→分
      startDate: input.startDate || nowISO().slice(0, 10),
      periods: Math.max(1, Math.round(Number(input.periods) || 1)),
      method: input.method === 'equal_principal' ? 'equal_principal' : 'equal_payment',
      policy: input.policy === 'B' ? 'B' : 'A',
      rebase: input.rebase === 'keep_payment' ? 'keep_payment' : 'keep_term',
      liabilityAccountId: input.liabilityAccountId || '',
      payAccountId: input.payAccountId || '',
      note: (input.note || '').trim()
    });
    l.installments.push(ent);
    await saveLedger(l, cfg); await markPending(cfg);
    return ent;
  }
  async function updateInstallment(id, patch, cfg) {
    const l = await getLedger();
    const i = (l.installments || []).findIndex(x => x.id === id);
    if (i < 0) throw new Error('贷款不存在');
    const merged = Object.assign({}, l.installments[i], patch, { id, createdAt: l.installments[i].createdAt, updatedAt: nowISO(), updatedBy: cfg.deviceId });
    if (patch.principal !== undefined) merged.principal = fen(patch.principal);
    l.installments[i] = merged;
    await saveLedger(l, cfg); await markPending(cfg);
    return merged;
  }
  async function deleteInstallment(id, cfg) {
    const l = await getLedger();
    const e = (l.installments || []).find(x => x.id === id);
    if (!e) return;
    e.deleted = true; e.updatedAt = nowISO(); e.updatedBy = cfg.deviceId;
    // 关联利率/状态覆盖一并软删（不碰账本明细，已录流水保留）
    (l.rateHistories || []).filter(r => r.loanId === id).forEach(r => { r.deleted = true; r.updatedAt = e.updatedAt; });
    (l.installmentOverrides || []).filter(r => r.loanId === id).forEach(r => { r.deleted = true; r.updatedAt = e.updatedAt; });
    await saveLedger(l, cfg); await markPending(cfg);
  }
  async function setRateHistory(loanId, segments, cfg) {
    const l = await getLedger();
    // 整笔替换该贷款的利率段（软删旧的，写新的）
    (l.rateHistories || []).filter(r => r.loanId === loanId).forEach(r => { r.deleted = true; r.updatedAt = nowISO(); r.updatedBy = cfg.deviceId; });
    segments.forEach(s => {
      l.rateHistories.push(Object.assign(baseEntity({}, cfg), {
        loanId, startPeriod: Math.max(1, Math.round(Number(s.startPeriod) || 1)),
        annualRate: Number(s.annualRate) || 0, note: (s.note || '').trim()
      }));
    });
    await saveLedger(l, cfg); await markPending(cfg);
  }
  async function setInstallmentOverride(loanId, period, patch, cfg) {
    const l = await getLedger();
    let ov = (l.installmentOverrides || []).find(o => o.loanId === loanId && Number(o.period) === Number(period) && !o.deleted);
    if (!ov) {
      ov = Object.assign(baseEntity({}, cfg), { loanId, period: Number(period) });
      l.installmentOverrides.push(ov);
    }
    Object.assign(ov, patch, { updatedAt: nowISO(), updatedBy: cfg.deviceId });
    await saveLedger(l, cfg); await markPending(cfg);
    return ov;
  }

  // —— 账本参数（规格5.2 参数表）——惰性合并默认值，写 meta 走统一同步通道
  async function setInstallParams(patch, cfg) {
    const l = await getLedger();
    l.installParams = Object.assign(defaultInstallParams(), l.installParams || {}, patch || {});
    await saveLedger(l, cfg); await markPending(cfg);
    return l.installParams;
  }

  // —— 摊还计算（读内存账本，纯计算，不落库）——
  // 返回：{loan, rows(元), paid 汇总, summary}
  async function getSchedule(loanId) {
    const l = await getLedger();
    const loan = (l.installments || []).find(x => x.id === loanId && !x.deleted);
    if (!loan) return null;
    const A = _amort();
    if (!A) throw new Error('摊还引擎未加载（amort.js）');
    const loanY = Object.assign({}, loan, { principal: (loan.principal || 0) / 100 }); // 分→元
    const hist = (l.rateHistories || []).filter(r => !r.deleted);
    const ovs = (l.installmentOverrides || []).filter(o => !o.deleted);
    const rows = A.buildSchedule(loanY, hist, ovs, { rebase: loan.rebase });
    const paid = rows.filter(r => r.status === 'paid');
    const sum = f => Number(f).toFixed(2);
    return {
      loan: loanY, rows,
      summary: {
        periods: rows.length,
        paidPeriods: paid.length,
        paidPrincipal: sum(paid.reduce((s, r) => s + r.principalPart, 0)),
        paidInterest: sum(paid.reduce((s, r) => s + r.interestPart, 0)),
        // 剩余本金 = 最后一期已还后的剩余；未开始还款则为原始本金（第1期期初）
        remainPrincipal: paid.length ? sum(paid[paid.length - 1].remainBalance) : (rows.length ? sum(rows[0].beginBalance) : '0.00'),
        planInterest: sum(rows.filter(r => r.status !== 'paid').reduce((s, r) => s + r.interestPart, 0)),
        totalInterest: sum(rows.reduce((s, r) => s + r.interestPart, 0)),
        currentRate: rows.length ? rows[0].annualRate : 0
      }
    };
  }
  async function computeRebill(loanId, theoryRate, visiblePeriods) {
    const l = await getLedger();
    const loan = (l.installments || []).find(x => x.id === loanId && !x.deleted);
    if (!loan) return null;
    const A = _amort();
    const loanY = Object.assign({}, loan, { principal: (loan.principal || 0) / 100 });
    const hist = (l.rateHistories || []).filter(r => !r.deleted);
    const ovs = (l.installmentOverrides || []).filter(o => !o.deleted);
    return A.computePolicyB(loanY, hist, ovs, theoryRate, visiblePeriods);
  }

  // —— 分期每月自动录入到账本明细（幂等：sourceType=installment + sourceId + period 去重）——
  // 把某贷款【已到还款日】且尚未入账的期数，逐期生成账本明细（一条还款支出，含本金/利息拆分）
  async function syncInstallmentRecords(loanId, cfg) {
    const l = await getLedger();
    const loan = (l.installments || []).find(x => x.id === loanId && !x.deleted);
    if (!loan || !global.Amort) return { added: 0, skipped: 0 };
    const A = global.Amort;
    const loanY = Object.assign({}, loan, { principal: (loan.principal || 0) / 100 });
    const hist = (l.rateHistories || []).filter(r => !r.deleted);
    const ovs = (l.installmentOverrides || []).filter(o => !o.deleted);
    const rows = A.buildSchedule(loanY, hist, ovs, { rebase: loan.rebase });
    const today = nowISO().slice(0, 10);
    // 已入账的期数：records 里带 installment 来源标记
    const booked = new Set((l.records || []).filter(r => r && !r.deleted && r.sourceModule === 'asset' && r.sourceType === 'installment' && r.sourceId === loanId).map(r => Number(r.period)));
    let added = 0, skipped = 0;
    for (const row of rows) {
      if (row.dueDate > today) break;                 // 未到还款日不生成
      if (booked.has(row.period)) { skipped++; continue; }
      const recs = A.recordsForPeriod(loanY, row, { accountName: loan.payAccountId || '' });
      for (const rec of recs) {
        l.records.push(Object.assign(baseEntity({}, cfg), {
          type: rec.type, amount: fen(rec.amount), category: rec.category, note: rec.note,
          date: rec.date, accountId: loan.payAccountId || null,
          principalPart: fen(rec.principalPart), interestPart: fen(rec.interestPart),
          sourceModule: 'asset', sourceType: 'installment', sourceId: loanId,
          flowKind: 'installment', loanName: loan.name, period: row.period,
          unitFixed: true
        }));
        // 同步还款账户余额（支出扣减）
        if (loan.payAccountId) {
          const acc = (l.accounts || []).find(a => a.id === loan.payAccountId && !a.deleted);
          if (acc) { acc.balance = (acc.balance || 0) - fen(rec.amount); acc.updatedAt = nowISO(); acc.updatedBy = cfg.deviceId; }
        }
        added++;
      }
    }
    if (added) { await saveLedger(l, cfg); await markPending(cfg); }
    return { added, skipped };
  }

  // —— 五项对账校验 ——
  async function validateInstallments(loanId, params) {
    const l = await getLedger();
    const loan = (l.installments || []).find(x => x.id === loanId && !x.deleted);
    if (!loan || !global.Amort) return [];
    const A = global.Amort;
    const loanY = Object.assign({}, loan, { principal: (loan.principal || 0) / 100 });
    const hist = (l.rateHistories || []).filter(r => !r.deleted);
    const ovs = (l.installmentOverrides || []).filter(o => !o.deleted);
    // 由 records 反推复式分录：每期两条——
    //   本金：借【负债科目】principalPart，贷【现金】principalPart（冲减负债，不构成费用）
    //   利息：借【利息费用 E2001】interestPart，贷【现金】interestPart（当期费用）
    const journal = [];
    (l.records || []).filter(r => r && !r.deleted && r.sourceType === 'installment' && r.sourceId === loanId).forEach(r => {
      const pp = (r.principalPart || 0) / 100, ip = (r.interestPart || 0) / 100;
      if (pp) journal.push({ debit: pp, credit: pp, debitAccount: loan.liabilityAccountId || 'L3001', creditAccount: loan.payAccountId || 'A1001', type: 'principal' });
      if (ip) journal.push({ debit: ip, credit: ip, debitAccount: 'E2001', creditAccount: loan.payAccountId || 'A1001', type: 'interest' });
    });
    const p = Object.assign({}, l.installParams || {}, params || {});
    const checks = A.validate(loanY, hist, ovs, journal, p);
    // 尚无账本明细时，本金/利息对账没有可核对的来源：标记「待补录」而非误报差异
    const booked = (l.records || []).some(r => r && !r.deleted && r.sourceType === 'installment' && r.sourceId === loanId);
    if (!booked) checks.forEach(c => {
      if (c.id === 2 || c.id === 3) { c.ok = true; c.detail = '尚未补录账本明细，点「⟳ 补录明细」后自动核对'; }
    });
    return checks;
  }

  function exportParts(l) {
    const now = nowISO();
    const parts = {};
    PART_KEYS.forEach(k => {
      parts[k] = { kind: k, schemaVersion: SCHEMA, updatedAt: l.updatedAt || now, items: (l[k] || []).slice() };
    });
    // v18.5：meta 由单一注册表 DATA_LAYOUT.meta 驱动，新增字段登记一次即自动纳入同步。
    const metaDefaults = {
      paymentMethodTombstones: [], paymentMethodAddedAt: {},
      pmSeeded: l.pmSeeded === true, pmConfig: l.pmConfig || defaultPMConfig(),
      installParams: l.installParams || defaultInstallParams()
    };
    const meta = { kind: 'meta', schemaVersion: SCHEMA, updatedAt: l.updatedAt || now };
    DATA_LAYOUT.meta.forEach(k => { meta[k] = (k in metaDefaults) ? metaDefaults[k] : l[k]; });
    parts.meta = meta;
    return parts;
  }

  // v17.3 时间戳保底：同一毫秒内「先删后加」或「先加后删」时，确保后者严格晚于前者
  function pmAddStamp(l, name) {
    const t = (l.paymentMethodTombstones || []).find(x => x && x.name === name);
    let ts = nowISO();
    if (t && t.deletedAt && String(ts) <= String(t.deletedAt)) ts = new Date(Date.parse(t.deletedAt) + 1).toISOString();
    return ts;
  }
  function pmDelStamp(l, name) {
    const a = (l.paymentMethodAddedAt || {})[name];
    let ts = nowISO();
    if (a && String(ts) <= String(a)) ts = new Date(Date.parse(a) + 1).toISOString();
    return ts;
  }

  // v17.3 支付方式跨设备合并：
  // 候选名取并集（不丢任何设备新增的名称），但删除用墓碑按时间戳裁决——
  // 删除时间晚于该名称的添加时间 → 剔除；重新添加时间晚于删除时间 → 保留。
  // 这样「删除」能跨设备传播且不会被并集复活，「重新添加」也能压过旧墓碑。
  function mergePaymentMethods(local, part) {
    const PM_EPOCH = '1970-01-01T00:00:00.000Z';
    const added = Object.assign({}, local.paymentMethodAddedAt || {});
    Object.keys(part.paymentMethodAddedAt || {}).forEach(n => {
      const a = added[n], b = part.paymentMethodAddedAt[n];
      if (!a || String(b) > String(a)) added[n] = b;
    });
    const tomb = {};
    (local.paymentMethodTombstones || []).concat(part.paymentMethodTombstones || []).forEach(t => {
      if (!t || !t.name) return;
      if (!tomb[t.name] || String(t.deletedAt || '') > String(tomb[t.name].deletedAt || '')) tomb[t.name] = t;
    });
    const names = [];
    (local.paymentMethods || []).concat(part.paymentMethods || []).forEach(n => {
      if (n && names.indexOf(n) < 0) names.push(n);
    });
    names.forEach(n => { if (!added[n]) added[n] = PM_EPOCH; });
    const kept = names.filter(n => {
      const d = tomb[n] && tomb[n].deletedAt;
      return !d || String(added[n] || PM_EPOCH) > String(d);
    });
    return { methods: kept, tombstones: Object.keys(tomb).map(n => tomb[n]), addedAt: added };
  }

  // v16.9：合并远端数据块。applied 仅在【内容真正变化】时为 true——
  // 之前每次同步都 applied=true 导致 saveLedgerOf 刷新 updatedAt，
  // 下轮对比认为"本地变了"又推回云端，造成 GitHub 提交历史每分钟空转。
  function mergePartIntoLedger(local, part) {
    if (!part || part.schemaVersion > SCHEMA) return { applied: false, reason: 'version' };
    if (PART_KEYS.includes(part.kind) && Array.isArray(part.items)) {
      const before = JSON.stringify(local[part.kind] || []);
      const beforeConf = (local.conflicts || []).length;
      const m = mergeEntities(local[part.kind] || [], part.items, part.kind);
      local[part.kind] = m.list;
      (m.conflicts || []).forEach(c => {
        if (!local.conflicts.some(x => x.entity === c.entity && x.recordId === c.recordId)) local.conflicts.push(c);
      });
      const changed = JSON.stringify(local[part.kind] || []) !== before || (local.conflicts || []).length !== beforeConf;
      return { applied: changed, changed: m.changed };
    }
    if (part.kind === 'meta') {
      // v18.5：与 exportParts 共用 DATA_LAYOUT.meta，保证导出/合并两侧字段一一对应
      const META_FIELDS = DATA_LAYOUT.meta;
      const before = JSON.stringify(META_FIELDS.map(k => local[k]));
      if (part.displayName) local.displayName = part.displayName;
      if (part.categories && part.categories.expense?.length) local.categories = part.categories;
      if (part.budgets) local.budgets = Object.assign({}, part.budgets, local.budgets || {});
      if (part.devices) local.devices = Object.assign({}, part.devices, local.devices || {});
      if (Array.isArray(part.splitPeople) && part.splitPeople.length) local.splitPeople = part.splitPeople;
      if (typeof part.feeRate === 'number') local.feeRate = part.feeRate;
      // v17.3 支付方式：并集 + 墓碑时间戳裁决，删除可跨设备传播且不被复活
      if (Array.isArray(part.paymentMethods) || part.paymentMethodTombstones || part.paymentMethodAddedAt) {
        const pm = mergePaymentMethods(local, part);
        local.paymentMethods = pm.methods;
        local.paymentMethodTombstones = pm.tombstones;
        local.paymentMethodAddedAt = pm.addedAt;
      }
      if (typeof part.lastPaymentMethod === 'string' && part.lastPaymentMethod) local.lastPaymentMethod = part.lastPaymentMethod;
      // 上次选择若已被删除则清空，防止界面默认带出一个不存在的支付方式
      if (local.lastPaymentMethod && (local.paymentMethods || []).indexOf(local.lastPaymentMethod) < 0) local.lastPaymentMethod = '';
      if (part.catMeta && typeof part.catMeta === 'object') local.catMeta = part.catMeta;
      if (Array.isArray(part.quickAmounts) && part.quickAmounts.length) local.quickAmounts = part.quickAmounts;
      if (part.p2pSource && typeof part.p2pSource === 'object') local.p2pSource = part.p2pSource;
      if (part.goldPrice && typeof part.goldPrice === 'object') local.goldPrice = part.goldPrice;
      if (part.pmSeeded === true) local.pmSeeded = true;  // v11.0 预设项目播种标记
      if (part.pmConfig && typeof part.pmConfig === 'object') local.pmConfig = Object.assign(defaultPMConfig(), local.pmConfig || {}, part.pmConfig);
      if (part.installParams && typeof part.installParams === 'object') local.installParams = Object.assign(defaultInstallParams(), local.installParams || {}, part.installParams);
      const applied = JSON.stringify(META_FIELDS.map(k => local[k])) !== before;
      return { applied };
    }
    return { applied: false, reason: 'unknown-kind' };
  }

  async function mergeRemotePartsApply(part, cfg, bookId) {
    const id = bookId || (await getConfig()).activeBookId;
    const local = await getLedgerOf(id);
    const r = mergePartIntoLedger(local, part);
    if (r.applied) await saveLedgerOf(id, local, cfg);
    return r;
  }

  async function mergeRemoteLegacy(remote, cfg, bookId) {
    const id = bookId || (await getConfig()).activeBookId;
    const local = await getLedgerOf(id);
    if (!remote) return local;
    if ((remote.schemaVersion || 1) < SCHEMA) {
      if (Array.isArray(remote.records)) {
        const m = mergeEntities(local.records, remote.records, 'record');
        local.records = m.list; local.conflicts = (local.conflicts || []).concat(m.conflicts);
      }
      await saveLedgerOf(id, local, cfg); return local;
    }
    PART_KEYS.forEach(key => {
      const m = mergeEntities(local[key], remote[key], key);
      local[key] = m.list;
      (m.conflicts || []).forEach(c => {
        if (!local.conflicts.some(x => x.entity === c.entity && x.recordId === c.recordId)) local.conflicts.push(c);
      });
    });
    if (remote.displayName) local.displayName = remote.displayName;
    if (remote.categories && remote.categories.expense?.length) local.categories = remote.categories;
    local.devices = Object.assign({}, remote.devices || {}, local.devices || {});
    local.budgets = Object.assign({}, remote.budgets || {}, local.budgets || {});
    if (Array.isArray(remote.splitPeople) && remote.splitPeople.length) local.splitPeople = remote.splitPeople;
    if (typeof remote.feeRate === 'number') local.feeRate = remote.feeRate;
    // v17.3 支付方式：与分块同步同一套墓碑裁决规则，删除不再被复活
    if (Array.isArray(remote.paymentMethods) || remote.paymentMethodTombstones || remote.paymentMethodAddedAt) {
      const pm = mergePaymentMethods(local, remote);
      local.paymentMethods = pm.methods;
      local.paymentMethodTombstones = pm.tombstones;
      local.paymentMethodAddedAt = pm.addedAt;
    }
    if (typeof remote.lastPaymentMethod === 'string' && remote.lastPaymentMethod) local.lastPaymentMethod = remote.lastPaymentMethod;
    if (local.lastPaymentMethod && (local.paymentMethods || []).indexOf(local.lastPaymentMethod) < 0) local.lastPaymentMethod = '';
    await saveLedgerOf(id, local, cfg); return local;
  }

  async function resolveConflict(entity, recordId, choice, cfg) {
    const l = await getLedger();
    const idx = l.conflicts.findIndex(c => c.entity === entity && c.recordId === recordId);
    if (idx < 0) return;
    const c = l.conflicts[idx];
    const winner = choice === 'remote' ? c.remote : c.local;
    winner.updatedAt = nowISO(); winner.updatedBy = cfg.deviceId;
    const list = l[entity] || l.records;
    const ri = list.findIndex(x => x.id === recordId);
    if (ri >= 0) list[ri] = winner; else list.push(winner);
    l.conflicts.splice(idx, 1);
    await saveLedger(l, cfg); await markPending(cfg);
  }

  // ================= 注册表导出 / 合并 =================
  // v16.4 回归简洁：注册表写入【所有账本】(共享+个人)，让新设备「从 GitHub 恢复账本列表」
  // 能一次查回全部账本并直接同步。隐私不再靠"隐藏账本存在"，而靠强制加密兜底：
  // 数据块 AES-256-GCM 加密、密码不上传不落地，别人即使看到账本条目、读到密文文件，
  // 没有密码也无法解密、无法导出明文。注册表只含安全字段，绝不携带 token / 密码。
  // v16.9：第三个参数 tombstones（删除墓碑）随注册表同步，使删除跨设备生效。
  // 本地有 token 的保留 token。
  function exportRegistry(books, cfg, tombstones) {
    const reg = {
      format: 'qing-ledger-registry',
      schemaVersion: 4,
      appVersion: '16.13',
      updatedAt: nowISO(),
      updatedBy: cfg.deviceName || '设备',
      books: books.map(b => ({
        id: b.id, name: b.name, type: b.type, shared: !!b.shared, encrypted: !!b.encrypted,
        owner: b.owner, repo: b.repo, branch: b.branch, basePath: b.basePath,
        createdBy: b.createdBy, createdAt: b.createdAt, updatedAt: b.updatedAt
      }))
    };
    if (tombstones && tombstones.length) reg.tombstones = tombstones;
    return reg;
  }
  // 把远程注册表合并进本地：按 id 取 updatedAt 较新者；本地有 token 的保留 token。
  // v16.9：应用远程删除墓碑——账本 updatedAt 早于 deletedAt 时移除本地账本（跨设备删除传播）。
  async function mergeRegistry(remoteBooks, cfg, remoteTombstones) {
    if (!Array.isArray(remoteBooks)) return getBooks();
    let local = await getBooks();
    // 1) 应用远程墓碑
    if (Array.isArray(remoteTombstones) && remoteTombstones.length) {
      for (const t of remoteTombstones) {
        const b = local.find(x => x.id === t.id);
        if (b && (!b.updatedAt || Date.parse(b.updatedAt) <= (Date.parse(t.deletedAt) || 0))) {
          await removeBookLocal(b.id);
          local = await getBooks();
        }
      }
      // 合并墓碑列表（按 id 取最新 deletedAt），保证本机也能继续传播删除
      const mine = await getTombstones();
      const map = new Map(mine.map(t => [t.id, t]));
      remoteTombstones.forEach(t => {
        const cur = map.get(t.id);
        if (!cur || (Date.parse(t.deletedAt) || 0) > (Date.parse(cur.deletedAt) || 0)) map.set(t.id, t);
      });
      await txPut(KEY_TOMBSTONES, [...map.values()].slice(-200));
    }
    // 2) 墓碑中的账本不再从注册表加回
    const tombs = new Map((await getTombstones()).map(t => [t.id, t]));
    const map = new Map();
    local.forEach(b => map.set(b.id, b));
    remoteBooks.forEach(rb => {
      const t = tombs.get(rb.id);
      if (t && (!rb.updatedAt || Date.parse(rb.updatedAt) <= (Date.parse(t.deletedAt) || 0))) return; // 已删除，不加回
      const lb = map.get(rb.id);
      if (!lb) { map.set(rb.id, Object.assign({ token: '', sync: emptySync() }, rb)); return; }
      const tl = Date.parse(lb.updatedAt) || 0, tr = Date.parse(rb.updatedAt) || 0;
      const base = tr > tl ? Object.assign({}, lb, rb) : lb;
      base.token = lb.token || ''; // token 只保留本地的
      base.sync = lb.sync || emptySync();
      map.set(rb.id, base);
    });
    const merged = [...map.values()];
    await saveBooks(merged);
    return merged;
  }

  // ================= 密码（仅内存） =================
  function setBookPassword(bookId, password) { if (password) _passwords.set(bookId, password); else _passwords.delete(bookId); }
  function getBookPassword(bookId) { return _passwords.get(bookId) || ''; }
  function hasBookPassword(bookId) { return _passwords.has(bookId); }

  // ================= 导入导出 / 重置 =================
  // 导出为「本地轻账本APP」可识别的单个 qzb-p2p-v1 JSON 文件（双向兼容）。
  // format 参数：'qzb'（默认，本地APP格式）| 'qing'（本系统原生 ledger，保留全部元数据）
  async function exportJSON(format) {
    const l = await getLedger();
    if (format === 'qing') return JSON.stringify(l, null, 2);
    if (global.Compat && global.Compat.ledgerToQzb) {
      return JSON.stringify(global.Compat.ledgerToQzb(l, { device: cfgDeviceId(l) }), null, 2);
    }
    return JSON.stringify(l, null, 2);
  }
  function cfgDeviceId(l) { return (l && l.deviceId) || 'QZB-WEB'; }

  // 自动识别格式：本地APP(qzb-p2p-v1) 或 本系统原生 ledger，双向兼容导入。
  async function importJSON(text, cfg) {
    const data = JSON.parse(text);
    const fmt = global.Compat && global.Compat.detect ? global.Compat.detect(data) : 'qing';
    const local = await getLedger();
    let migrated;
    if (fmt === 'qzb') {
      migrated = global.Compat.qzbToLedger(data, local);
      migrated.ledgerId = local.ledgerId;
      migrated.conflicts = migrated.conflicts || [];
      migrated = migrate(migrated);
    } else if (fmt === 'qing') {
      if (!data || !Array.isArray(data.records)) throw new Error('文件格式不正确');
      data.ledgerId = local.ledgerId;
      data.conflicts = data.conflicts || [];
      migrated = migrate(data);
    } else {
      throw new Error('无法识别的JSON格式（既不是本地APP格式，也不是轻账本备份）');
    }
    await saveLedger(migrated, cfg); await markPending(cfg);
    migrated.__importFormat = fmt; // 供 UI 提示来源格式，不影响数据结构
    return migrated;
  }

  // ================= CSV 导入导出（表格软件可直接打开，金额一律「元」） =================
  // 列顺序固定；内部金额是「分」，导出 /100，导入 *100（fen()）。
  const CSV_COLS = [
    '日期', '类型', '金额(元)', '分类', '备注', '账户', '录入模式',
    '单价(元)', '数量', '成交额(元)', '费率(%)', '手续费(元)',
    '分摊人', '分摊总额(元)', '个人金额(元)', '记录ID', '创建时间'
  ];
  function csvCell(v) {
    let s = (v == null) ? '' : String(v);
    if (/[",\r\n]/.test(s)) s = '"' + s.replace(/"/g, '""') + '"';
    return s;
  }
  const fenToYuan = f => (Number(f || 0) / 100).toFixed(2);
  function parseCSV(text) {
    // 支持引号包裹、字段内逗号/换行、双引号转义（""）
    const rows = [];
    let row = [], field = '', inQuotes = false, s = String(text || '').replace(/^\uFEFF/, '');
    for (let i = 0; i < s.length; i++) {
      const c = s[i];
      if (inQuotes) {
        if (c === '"') {
          if (s[i + 1] === '"') { field += '"'; i++; }
          else inQuotes = false;
        } else field += c;
      } else {
        if (c === '"') inQuotes = true;
        else if (c === ',') { row.push(field); field = ''; }
        else if (c === '\n') { row.push(field); rows.push(row); row = []; field = ''; }
        else if (c === '\r') { /* 跳过，交给 \n */ }
        else field += c;
      }
    }
    if (field.length || row.length) { row.push(field); rows.push(row); }
    return rows.filter(r => r.some(x => String(x).trim() !== ''));
  }
  async function exportCSV() {
    const l = await getLedger();
    const accName = new Map((l.accounts || []).map(a => [a.id, a.name]));
    const live = (l.records || []).filter(r => !r.deleted)
      .slice().sort((a, b) => String(a.date).localeCompare(String(b.date)));
    const lines = [CSV_COLS.join(',')];
    live.forEach(r => {
      const mode = r.mode || 'direct';
      const modeLabel = { direct: '直接', unit: '单价×数量', xianyu: '闲鱼订单', split: '分摊' }[mode] || mode;
      lines.push([
        r.date || '', r.type === 'income' ? '收入' : '支出', fenToYuan(r.amount),
        r.category || '', r.note || '', r.accountId ? (accName.get(r.accountId) || '') : '',
        modeLabel,
        r.unitPrice != null ? fenToYuan(r.unitPrice) : '', r.quantity != null ? r.quantity : '',
        r.gross != null ? fenToYuan(r.gross) : '', r.feeRate != null ? r.feeRate : '',
        r.fee != null ? fenToYuan(r.fee) : '',
        Array.isArray(r.splitPeople) ? r.splitPeople.join('、') : '',
        r.splitTotal != null ? fenToYuan(r.splitTotal) : '',
        r.personalAmount != null ? fenToYuan(r.personalAmount) : '',
        r.id || '', r.createdAt || ''
      ].map(csvCell).join(','));
    });
    return '\uFEFF' + lines.join('\r\n'); // BOM + CRLF，Excel/WPS 打开中文不乱码
  }
  async function importCSV(text, cfg) {
    const rows = parseCSV(text);
    if (rows.length < 2) throw new Error('CSV 中没有数据行（第一行应为表头）');
    const header = rows[0].map(h => String(h).replace(/^\uFEFF/, '').trim());
    const idx = name => header.indexOf(name);
    const cDate = idx('日期'), cType = idx('类型'), cAmt = idx('金额(元)'), cCat = idx('分类');
    if (cDate < 0 || cType < 0 || cAmt < 0 || cCat < 0) throw new Error('CSV 表头缺少必需列（日期/类型/金额(元)/分类）');
    const col = (r, i) => (i >= 0 && r[i] != null) ? String(r[i]).trim() : '';
    const l = await getLedger();
    const accByName = new Map((l.accounts || []).filter(a => !a.deleted).map(a => [a.name, a.id]));
    const existing = new Set((l.records || []).map(r => r.id));
    const modeFromLabel = lbl => ({ '直接': 'direct', '单价×数量': 'unit', '单价*数量': 'unit', '闲鱼订单': 'xianyu', '分摊': 'split' }[lbl] || lbl || 'direct');
    let added = 0, skipped = 0;
    for (let i = 1; i < rows.length; i++) {
      const r = rows[i];
      const amountYuan = parseFloat(col(r, cAmt).replace(/[¥￥,\s]/g, ''));
      if (!isFinite(amountYuan) || amountYuan <= 0) { skipped++; continue; }
      const date = col(r, cDate);
      const type = col(r, cType).indexOf('收入') >= 0 ? 'income' : 'expense';
      const id = col(r, idx('记录ID'));
      if (id && existing.has(id)) { skipped++; continue; } // 按 ID 去重，避免重复导入
      const rec = {
        type, amount: fen(amountYuan), category: col(r, cCat) || '其他',
        note: col(r, idx('备注')),
        date: /^\d{4}-\d{2}-\d{2}$/.test(date) ? date : (date ? date : nowISO().slice(0, 10)),
        accountId: accByName.get(col(r, idx('账户'))) || null,
        mode: modeFromLabel(col(r, idx('录入模式')))
      };
      const v = (name, key, conv) => { const raw = col(r, idx(name)); if (raw === '') return; const n = conv(raw); if (isFinite(n)) rec[key] = n; };
      const toFen = x => fen(parseFloat(String(x).replace(/[¥￥,\s]/g, '')));
      v('单价(元)', 'unitPrice', toFen);
      v('数量', 'quantity', x => parseFloat(x));
      v('成交额(元)', 'gross', toFen);
      v('费率(%)', 'feeRate', x => parseFloat(String(x).replace('%', '')));
      v('手续费(元)', 'fee', toFen);
      v('分摊总额(元)', 'splitTotal', toFen);
      v('个人金额(元)', 'personalAmount', toFen);
      const people = col(r, idx('分摊人'));
      if (people) rec.splitPeople = people.split(/[、,，]/).map(p => p.trim()).filter(Boolean);
      // 复用 baseEntity：保留原 ID 与创建时间，便于跨设备幂等
      const entity = Object.assign(baseEntity({ id: id || undefined, createdAt: col(r, idx('创建时间')) || undefined }, cfg), rec);
      l.records.push(entity);
      if (entity.id) existing.add(entity.id);
      added++;
    }
    if (!added) {
      // 全部重复/无效：不写入也不算失败，交给 UI 给出清晰提示
      return { added: 0, skipped, allDuplicate: skipped > 0 };
    }
    await saveLedger(l, cfg); await markPending(cfg);
    return { added, skipped };
  }
  // 配置备份：含 GitHub token、账本定位与设备名，便于浏览器存储被清理后免重新生成 PAT。
  // 注意：账本密码永不落地，因此不在备份中；加密账本恢复后仍需重新输入密码。
  async function exportConfigJSON() {
    const cfg = await getConfig();
    const books = await getBooks();
    const safeBooks = books.map(b => ({
      id: b.id, name: b.name, type: b.type, shared: b.shared, encrypted: b.encrypted,
      owner: b.owner || '', repo: b.repo || '', branch: b.branch || '',
      basePath: b.basePath || '', token: b.token || ''
    }));
    return JSON.stringify({
      kind: 'qing-ledger-config', version: 1, exportedAt: nowISO(),
      github: Object.assign({}, cfg.github), registryPath: cfg.registryPath,
      deviceName: cfg.deviceName, autoSync: cfg.autoSync, intervalSec: cfg.intervalSec,
      activeBookId: cfg.activeBookId, books: safeBooks
    }, null, 2);
  }
  async function importConfigJSON(text) {
    const data = JSON.parse(text);
    if (!data || data.kind !== 'qing-ledger-config') throw new Error('不是轻账本配置备份文件');
    const cfg = await getConfig();
    if (data.github && data.github.token) {
      cfg.github = Object.assign({}, cfg.github, data.github);
    }
    if (data.registryPath) cfg.registryPath = data.registryPath;
    if (data.deviceName) cfg.deviceName = data.deviceName;
    if (typeof data.autoSync === 'boolean') cfg.autoSync = data.autoSync;
    if (typeof data.intervalSec === 'number') cfg.intervalSec = data.intervalSec;
    if (data.activeBookId) cfg.activeBookId = data.activeBookId;
    await txPut(KEY_CONFIG, cfg);
    // 恢复账本定位与各自的 token。
    // v16.2：个人账本不进共享注册表，只能靠配置备份恢复；因此这里必须支持
    // 【新建】本地尚不存在的账本条目（否则换设备后个人账本永远恢复不回来）。
    // 已有账本仍只补全定位/令牌，不覆盖本地数据。
    if (Array.isArray(data.books) && data.books.length) {
      const local = await getBooks();
      const map = new Map(local.map(b => [b.id, b]));
      for (const sb of data.books) {
        let b = map.get(sb.id);
        if (!b) {
          // 本地没有 → 新建账本条目（含空数据槽位），用备份里的 id 保持定位一致
          b = newBook({ name: sb.name, type: sb.type, shared: !!sb.shared, encrypted: !!sb.encrypted, createdBy: cfg.deviceId });
          b.id = sb.id;
          await addBook(b);
          map.set(b.id, b);
        }
        if (sb.owner) b.owner = sb.owner;
        if (sb.repo) b.repo = sb.repo;
        if (sb.branch) b.branch = sb.branch;
        if (sb.basePath) b.basePath = sb.basePath;
        if (sb.token) b.token = sb.token;
      }
      await saveBooks([...map.values()]);
    }
    return true;
  }
  // 用户在手势中主动请求持久化存储；返回浏览器是否授予
  async function requestPersistence() {
    if (navigator.storage && navigator.storage.persist) {
      try { return await navigator.storage.persist(); } catch (e) { return false; }
    }
    return false;
  }
  async function resetLedger(cfg) {
    // 关键：不能直接用 createLedger() 覆盖——那样旧实体没有墓碑，
    // 自动同步会把 GitHub 上的旧记录合并回来，用户会觉得"点了没反应"。
    // 正确做法：给所有未删实体打 tombstone（deleted=true + 新的 updatedAt），
    // 让同步层用"较新者胜"规则把删除传播到远端，实现真正的跨设备清空。
    const l = await getLedger();
    const ts = nowISO();
    ['records', 'accounts', 'liabilities', 'loans', 'goldTrades'].concat(PM_KEYS).forEach(k => {
      (l[k] || []).forEach(x => {
        if (!x.deleted) { x.deleted = true; x.updatedAt = ts; x.updatedBy = cfg.deviceId; }
      });
    });
    l.goldPrice = null;
    l.pmConfig = defaultPMConfig();
    l.budgets = {};
    l.conflicts = [];
    l.updatedAt = ts;
    await saveLedger(l, cfg);
    await markPending(cfg); // 标记待同步，让墓碑推送到 GitHub（若有自动同步随后触发）
  }

  // 仅清空本机：清空本机数据，但保留 GitHub 数据不动。
  // 做法：直接物理删除本机实体（不打墓碑！），并给当前账本打设备本地的 syncPaused 标志，
  // 同步层会跳过该账本，避免自动同步立刻把 GitHub 旧记录拉回来。
  // 关键：因为本机没有墓碑，恢复同步时 GitHub 旧记录会被正常拉回合并；
  // 清空期间新记的账拥有独立 id，恢复后与云端记录共存，不会误删云端。
  // 该标志不进注册表（exportRegistry 不含此字段），不影响其他设备。
  async function resetLedgerLocalOnly(cfg) {
    const l = await getLedger();
    const ts = nowISO();
    ['records', 'accounts', 'liabilities', 'loans', 'goldTrades'].concat(PM_KEYS).forEach(k => {
      l[k] = []; // 物理删除：彻底的本地清空，不留任何会推送到云端的删除标记
    });
    l.goldPrice = null; l.pmConfig = defaultPMConfig(); l.budgets = {}; l.conflicts = []; l.updatedAt = ts;
    await saveLedger(l, cfg);
    const books = await getBooks();
    const bookId = cfg.activeBookId || (books[0] && books[0].id);
    if (bookId) await updateBook(bookId, { syncPaused: true, syncPausedAt: ts });
  }
  // 恢复该账本同步：清除暂停标志，下次同步可正常进行
  async function resumeBookSync(bookId) {
    const id = bookId || (await getConfig()).activeBookId;
    if (id) await updateBook(id, { syncPaused: false, syncPausedAt: null });
  }

  // ================= 本地目录镜像 =================
  // 三种存储模式：
  //   native —— 安卓 APP，通过 QingNative JS 桥调用系统 SAF 自选文件夹（推荐、权限持久化）
  //   fsapi  —— 桌面 Chrome/Edge，通过 File System Access API 自选文件夹
  //   none   —— iOS Safari 等不支持的浏览器，降级为「导出本地备份」
  const KEY_DIRHANDLE = 'localDirHandle';
  const NATIVE = () => !!(global.QingNative && global.QingNative.fsSupported && global.QingNative.fsSupported());
  function storageMode() { return NATIVE() ? 'native' : (global.showDirectoryPicker ? 'fsapi' : 'none'); }
  async function getLocalDirHandle() { return (await txGet(KEY_DIRHANDLE)) || null; }
  async function setLocalDirHandle(h) { return txPut(KEY_DIRHANDLE, h); }
  async function clearLocalDirHandle() {
    if (NATIVE()) { try { global.QingNative.clearFolder(); } catch (e) {} }
    return txPut(KEY_DIRHANDLE, null);
  }
  function fsSupported() { return storageMode() !== 'none'; }
  // 安卓：读取当前已授权文件夹的可读路径（供 UI 显示保存位置）
  async function localDirPath() {
    if (NATIVE() && global.QingNative.folderPath) {
      try { return global.QingNative.folderPath() || ''; } catch (e) { return ''; }
    }
    const h = await getLocalDirHandle();
    return h && h.name ? h.name : '';
  }
  // 安卓：用系统文件选择器让用户自选 JSON 保存位置；网页端返回 null 由调用方降级
  function saveJsonNative(suggestedName, content) {
    if (!(NATIVE() && global.QingNative.saveJson)) return Promise.resolve(null);
    return new Promise((resolve) => {
      const cb = '__qingSave_' + Date.now();
      global[cb] = (res) => {
        delete global[cb];
        resolve(res && res.ok ? { ok: true, name: res.name, path: res.uri || res.name }
                              : { ok: false, error: (res && res.error) || '已取消' });
      };
      try { global.QingNative.saveJson(suggestedName, content, cb); }
      catch (e) { delete global[cb]; resolve({ ok: false, error: e.message || String(e) }); }
    });
  }

  // 安卓原生桥：让用户从系统文件管理器选 JSON 文件并读取内容（导入账本/配置）。
  // 返回 null 表示非原生环境，调用方应回退到 <input type=file>。
  function importJsonNative() {
    if (!(NATIVE() && global.QingNative.importJson)) return Promise.resolve(null);
    return new Promise((resolve) => {
      const cb = '__qingImport_' + Date.now();
      global[cb] = (res) => {
        delete global[cb];
        resolve(res && res.ok ? { ok: true, content: res.content, name: res.name }
                              : { ok: false, error: (res && res.error) || '已取消' });
      };
      try { global.QingNative.importJson(cb); }
      catch (e) { delete global[cb]; resolve({ ok: false, error: e.message || String(e) }); }
    });
  }

  // 统一入口：选本地文件夹，返回 handle（native 为 {native:true,name}）
  function pickLocalDir() {
    if (NATIVE()) {
      return new Promise((resolve, reject) => {
        const cb = '__qingPick_' + Date.now();
        global[cb] = (res) => {
          delete global[cb];
          if (res && res.ok) resolve({ native: true, name: res.name || '本地文件夹', path: res.path || res.name || '' });
          else reject(new Error((res && res.error) || '已取消'));
        };
        try { global.QingNative.pickFolder(cb); }
        catch (e) { delete global[cb]; reject(e); }
      });
    }
    if (global.showDirectoryPicker) return global.showDirectoryPicker({ mode: 'readwrite' });
    return Promise.reject(new Error('当前环境不支持选择文件夹'));
  }

  async function mirrorToLocalDir(cfg) {
    const h = await getLocalDirHandle();
    if (!h) return { ok: false, error: '未选择本地文件夹' };
    const l = await getLedger();
    const parts = exportParts(l);
    const files = [];
    for (const k of Object.keys(parts)) {
      files.push({ name: 'ledger-' + k + '.json', content: JSON.stringify(parts[k], null, 2) });
    }
    files.push({
      name: 'README-轻账本本地副本.txt',
      content: '轻账本本地副本（自动镜像，勿手动修改）\n生成时间：' + nowISO() +
               '\n权威数据仍以 GitHub 私有仓库为准。\n当前账本：' + ((activeBookName && activeBookName()) || '') + '\n'
    });

    // 安卓原生 SAF 写入
    if (h.native && NATIVE()) {
      return await new Promise((resolve) => {
        const cb = '__qingWrite_' + Date.now();
        global[cb] = (res) => {
          delete global[cb];
          resolve(res && res.ok ? { ok: true, at: res.at || nowISO(), mode: 'native' }
                                : { ok: false, error: (res && res.error) || '写入失败' });
        };
        try { global.QingNative.writeFiles(JSON.stringify(files), cb); }
        catch (e) { delete global[cb]; resolve({ ok: false, error: e.message || String(e) }); }
      });
    }

    // 桌面 File System Access API 写入
    try {
      const perm = await h.queryPermission({ mode: 'readwrite' });
      if (perm !== 'granted') {
        const req = await h.requestPermission({ mode: 'readwrite' });
        if (req !== 'granted') return { ok: false, error: '文件夹写入权限被拒绝' };
      }
      for (const f of files) {
        const fh = await h.getFileHandle(f.name, { create: true });
        const w = await fh.createWritable();
        await w.write(f.content);
        await w.close();
      }
      return { ok: true, at: nowISO(), mode: 'fsapi' };
    } catch (e) { return { ok: false, error: e.message || String(e) }; }
  }
  // 供 README 显示当前账本名（由 app.js 注入，避免循环依赖）
  let activeBookName = null;
  function setActiveBookNameGetter(fn) { activeBookName = fn; }
  async function storageHealth() {
    const out = { indexedDB: 'unknown', quota: null, persistent: null, estimate: null };
    try {
      await txPut('__health_test', Date.now());
      const v = await txGet('__health_test');
      out.indexedDB = v ? 'ok' : 'unknown';
      if (navigator.storage && navigator.storage.estimate) {
        const est = await navigator.storage.estimate();
        out.estimate = { usage: est.usage || 0, quota: est.quota || 0 };
      }
      if (navigator.storage && navigator.storage.persisted) out.persistent = await navigator.storage.persisted();
      if (navigator.storage && navigator.storage.persist) out.quota = 'api-available';
    } catch (e) { out.indexedDB = 'fail: ' + e.message; }
    return out;
  }

  global.Store = {
    SCHEMA, REGISTRY_PATH, PART_KEYS, DATA_LAYOUT,
    openDB, txGet, txPut, txDel, uuid, nowISO, fen, migrate, summary,
    createLedger, getLedger, saveLedger, getLedgerOf, saveLedgerOf,
    getConfig, saveConfig, markPending,
    getBooks, saveBooks, getBook, newBook, addBook, updateBook, deleteBook, getActiveBook, switchBook, hasAnyBook,
    exportRegistry, mergeRegistry, emptySync, getTombstones,
    setBookPassword, getBookPassword, hasBookPassword,
    addRecord, updateRecord, deleteRecord,
    addAccount, updateAccount, deleteAccount,
    addLoan, updateLoan, settleLoan, deleteLoan,
    addGoldTrade, updateGoldTrade, deleteGoldTrade, setGoldPrice,
    setBudget, setCategories, deleteCategory, reorderCategory, setLedgerMeta, mergeEntities, mergeRemoteLegacy, resolveConflict,
    exportParts, mergePartIntoLedger, mergeRemotePartsApply,
    exportJSON, importJSON, exportCSV, importCSV, exportConfigJSON, importConfigJSON, resetLedger, resetLedgerLocalOnly, resumeBookSync, requestPersistence,
    // v9.0 项目管理
    defaultPMConfig, PM_KEYS, PROJECT_TYPES, PRESET_PROJECTS, freshPresetProjects, ALL_PM_FEATURES,
    pmUpsert, pmRemove, pmGet, pmConfig,
    pmPurchaseIn, pmStockOf, pmConsume,
    pmAppConsume, pmAppSale, pmEditAppConsume, pmVoidAppConsume, pmEditAppSale, pmVoidAppSale,
    pmAddConsumeWithSale,
    pmVoidPurchase, pmVoidUsage, pmEditPurchase, pmEditUsage,
    pmAddRecharge, pmEditRecharge, pmVoidRecharge, pmEditSale, pmVoidSale,
    pmAddPlatformIncome, pmEditPlatformIncome, pmVoidPlatformIncome,
    // v18.0 统一口径计算（纯函数，供看板/卡片/操作流水/平台详情共用）
    pmLinkedPlatformIds, pmProjectMetrics, pmPlatformMetrics,
    // v18.2 孤儿数据扫描与清理（脏数据修复）
    pmScanOrphans, pmCleanOrphans,
    // v19.0 资产负债 / 分期摊还
    defaultInstallParams, setInstallParams, addInstallment, updateInstallment, deleteInstallment,
    setRateHistory, setInstallmentOverride, getSchedule, computeRebill,
    syncInstallmentRecords, validateInstallments,
    rememberPaymentMethod, addPaymentMethod, renamePaymentMethod, deletePaymentMethod,
    getLocalDirHandle, setLocalDirHandle, clearLocalDirHandle, fsSupported, storageMode, localDirPath,
    pickLocalDir, mirrorToLocalDir, saveJsonNative, importJsonNative, setActiveBookNameGetter, storageHealth
  };
})(window);
