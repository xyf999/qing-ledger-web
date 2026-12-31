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
  function todayStr() { const d = new Date(); return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0'); }
  function fen(v) { const n = Math.round(Number(v) * 100); return isFinite(n) ? n : 0; }

  function defaultCategories() {
    return {
      expense: ['餐饮', '交通', '购物', '居住', '娱乐', '医疗', '教育', '人情', '旅行', '其他'],
      income: ['工资', '奖金', '兼职', '理财', '红包', '报销', '其他']
    };
  }

  // v21.1 收支分类跨设备安全合并（与 v17.3 支付方式同构，按 支出/收入 类型分别裁决）：
  // 候选名取并集（任何设备新增的分类都不会被另一端的旧列表覆盖删除），
  // 删除用墓碑按时间戳裁决——删除时间晚于添加时间→剔除，重新添加时间晚于删除时间→复活。
  const CAT_EPOCH = '1970-01-01T00:00:00.000Z';
  function catKey(type, name) { return (type === 'income' ? 'income:' : 'expense:') + name; }
  function catAddStamp(l, type, name) {
    const t = (l.categoryTombstones || []).find(x => x && x.type === type && x.name === name);
    let ts = nowISO();
    if (t && t.deletedAt && String(ts) <= String(t.deletedAt)) ts = new Date(Date.parse(t.deletedAt) + 1).toISOString();
    return ts;
  }
  function catDelStamp(l, type, name) {
    const a = (l.categoryAddedAt || {})[catKey(type, name)];
    let ts = nowISO();
    if (a && String(ts) <= String(a)) ts = new Date(Date.parse(a) + 1).toISOString();
    return ts;
  }
  function mergeCategories(local, part) {
    const added = Object.assign({}, (local && local.categoryAddedAt) || {});
    Object.keys((part && part.categoryAddedAt) || {}).forEach(k => {
      const a = added[k], b = part.categoryAddedAt[k];
      if (!a || String(b) > String(a)) added[k] = b;
    });
    const tomb = {};
    ((local && local.categoryTombstones) || []).concat((part && part.categoryTombstones) || []).forEach(t => {
      if (!t || !t.name) return;
      const k = catKey(t.type, t.name);
      if (!tomb[k] || String(t.deletedAt || '') > String(tomb[k].deletedAt || '')) tomb[k] = Object.assign({}, t);
    });
    const namesOf = (src, type) => (src && Array.isArray(src[type]) ? src[type] : []);
    const out = { expense: [], income: [] };
    ['expense', 'income'].forEach(type => {
      const names = [];
      namesOf(local && local.categories, type).concat(namesOf(part && part.categories, type)).forEach(n => {
        if (n && names.indexOf(n) < 0) names.push(n);
      });
      names.forEach(n => { const k = catKey(type, n); if (!added[k]) added[k] = CAT_EPOCH; });
      out[type] = names.filter(n => {
        const k = catKey(type, n);
        const d = tomb[k] && tomb[k].deletedAt;
        return !d || String(added[k] || CAT_EPOCH) > String(d);
      });
      if (!out[type].length || out[type].indexOf('其他') < 0) out[type].push('其他');
    });
    return { categories: out, tombstones: Object.keys(tomb).map(k => tomb[k]), addedAt: added };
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
      // v21.1 收支分类可安全新增/删除：跨设备并集 + 删除墓碑，新增分类不再被云端旧列表覆盖删除
      categoryTombstones: [],   // [{ type:'expense'|'income', name, deletedAt }]
      categoryAddedAt: {},      // { ['expense:'+name | 'income:'+name]: ISO }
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
      installParams: null,     // 参数（对象）：policy/rebase/tolerance/monthlyIncome/currency — 默认见 defaultInstallParams()
      // v20.9 存钱计划（对象，金额单位均为「元」）：
      // { monthlyIncome, annualTarget, savePercent, mode, emergencyMonths, fixedExpenses:[{id,name,amount,category}], createdAt }
      savingsPlan: null
    };
  }

  // 资产负债模块默认参数
  function defaultInstallParams() {
    return { policy: 'A', rebase: 'keep_term', tolerance: 0.01, monthlyIncome: 0, currency: 'CNY' };
  }

  // v20.9 存钱计划默认配置（金额单位：元）；v21.2 固定支出与创建时间；v21.3 薪资来源优先取薪资记录
  function defaultSavingsPlan() {
    return { monthlyIncome: 0, incomeMode: 'salary', annualTarget: 0, savePercent: 0, mode: 'amount', emergencyMonths: 3, fixedExpenses: [], createdAt: '' };
  }

  // 项目管理默认配置（字段显隐/排序/别名/默认值 + 公式 + 默认分类）
  function defaultPMConfig() {
    return {
      fieldVisibility: {},   // { sale: { buyer:false, freight:true }, ... }
      fieldOrder: {},        // { sale: ['date','product','qty','price','fee',...] }
      fieldAliases: {},      // { fee: '闲鱼抽成', buyer: '买家' }
      defaults: { incomeCategory: '兼职', saleIncomeCategory: '兼职' }, // { project:'', platform:'闲鱼', expenseCategory:'', rechargeExpenseCategory:'', incomeCategory:'兼职', saleIncomeCategory:'兼职' }
      formula: '({销售额}-{手续费})-{成本}-{运费}',
      freightInCost: true,   // 运费计入产品成本
      xianyuRate: 1.6,      // v11.0 闲鱼手续费率（%），可在自定义里修改
      lastUsed: {},          // 上次选择（项目/产品/账户/分类/平台）
      customCategories: { expense: [], income: [] }, // v21.9 预充值平台自定义分类（独立于账本分类表，不改动历史单据）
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
    // v21.1 分类墓碑与添加时间：老账本补 1970，任何删除时间都能盖过它
    if (!Array.isArray(l.categoryTombstones)) l.categoryTombstones = [];
    if (!l.categoryAddedAt || typeof l.categoryAddedAt !== 'object' || Array.isArray(l.categoryAddedAt)) l.categoryAddedAt = {};
    const CAT_EPOCH = '1970-01-01T00:00:00.000Z';
    l.categories = l.categories || defaultCategories();
    l.categories.expense = Array.isArray(l.categories.expense) ? l.categories.expense : [];
    l.categories.income = Array.isArray(l.categories.income) ? l.categories.income : [];
    ['expense', 'income'].forEach(type => {
      (l.categories[type] || []).forEach(name => {
        const k = catKey(type, name);
        if (!l.categoryAddedAt[k]) l.categoryAddedAt[k] = CAT_EPOCH;
      });
    });
    // 应用墓碑：删除时间晚于添加时间的，从候选列表剔除（「其他」保底始终保留）
    ['expense', 'income'].forEach(type => {
      l.categories[type] = (l.categories[type] || []).filter(name => {
        const t = (l.categoryTombstones || []).find(x => x && x.type === type && x.name === name);
        return !t || !t.deletedAt || String(l.categoryAddedAt[catKey(type, name)] || CAT_EPOCH) > String(t.deletedAt);
      });
      if (!l.categories[type].length || l.categories[type].indexOf('其他') < 0) l.categories[type].push('其他');
    });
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
    // v20.8 默认分类配置惰性补齐：收入默认「兼职」；仅补缺失/空值，不覆盖用户已设值
    l.pmConfig.defaults = Object.assign({}, defaultPMConfig().defaults, l.pmConfig.defaults || {});
    if (!l.pmConfig.defaults.incomeCategory) l.pmConfig.defaults.incomeCategory = '兼职';
    if (!l.pmConfig.defaults.saleIncomeCategory) l.pmConfig.defaults.saleIncomeCategory = '兼职';
    if (!Array.isArray(l.pmConfig.customTemplates)) l.pmConfig.customTemplates = [];
    // v21.9 自定义分类惰性补齐：旧账本无此字段时补空，绝不覆盖已有分类
    if (!l.pmConfig.customCategories || typeof l.pmConfig.customCategories !== 'object') l.pmConfig.customCategories = {};
    if (!Array.isArray(l.pmConfig.customCategories.expense)) l.pmConfig.customCategories.expense = [];
    if (!Array.isArray(l.pmConfig.customCategories.income)) l.pmConfig.customCategories.income = [];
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
  // v20.2 作废充值防倒挂：回退充值前先校验该平台余额是否足够，不足则阻止并说明已被消耗多少。
  // 避免"作废项目里的充值流水 → 平台余额被扣成负数（倒挂）"。
  function assertRechargeVoidable(l, rch) {
    if (!rch || !rch.accountId) return;
    const acc = (l.prepaid || []).find(a => a.id === rch.accountId && !a.deleted);
    if (!acc) return;
    const bal = pmBalanceOf(l, rch.accountId), amt = (rch.amount || 0) + (rch.fee || 0);
    if (bal < amt) {
      const consumed = amt - bal;
      throw new Error('无法作废：平台「' + (acc.platform || '') + '」当前余额 ' + (bal / 100).toFixed(2) +
        ' 元，本笔充值 ' + (amt / 100).toFixed(2) + ' 元中已有 ' + (consumed / 100).toFixed(2) +
        ' 元被消耗/支出，作废会导致余额倒挂。请先核对平台流水，或选择与余额相符的记录作废。');
    }
  }
  function voidRechargeInLedger(l, rch, cfg) {
    assertRechargeVoidable(l, rch);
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
    // v20.3 作废后按权威公式校准余额，确保与「记充值总额 − 消耗金额」一致
    if (rch.accountId) {
      const acc = (l.prepaid || []).find(a => a.id === rch.accountId && !a.deleted);
      if (acc) acc.balance = pmBalanceOf(l, rch.accountId);
    }
  }
  // v21.6 按 allocs 精确退回原库存批次（替代新建无主回退批次，防止批次错位导致采购单永远删不掉）
  // 返回 true 表示已按批次精确回退；无 allocs 的历史单据返回 false，由调用方走原回退逻辑。
  function restoreStockByAllocs(l, doc, ts, cfg, noteLabel) {
    if (!Array.isArray(doc.allocs) || !doc.allocs.length) return false;
    l.inventory = l.inventory || [];
    doc.allocs.forEach(al => {
      const q = Number(al.qty) || 0;
      if (q <= 0) return;
      const b = l.inventory.find(x => x.id === al.batchId && !x.deleted);
      if (b) {
        b.remainQty = (b.remainQty || 0) + q;
        b.updatedAt = ts; b.updatedBy = cfg.deviceId;
      } else {
        // 原批次已不存在/被软删：新建仍关联原 purchaseId 的回退批次，保留来源归属与单号追溯
        l.inventory.push(Object.assign(baseEntity({}, cfg), {
          productId: doc.productId, projectId: al.projectId || doc.projectId || '',
          purchaseId: al.purchaseId || '', inQty: q, remainQty: q,
          unitCost: al.unitCost != null ? al.unitCost : Math.round((al.cost || 0) / q),
          inDate: doc.date || ts.slice(0, 10), unitFixed: true, note: noteLabel
        }));
      }
    });
    return true;
  }

  // 作废销售单：回退库存 + 清出库留痕 + 软删收入流水 + 软删销售单
  function voidSaleInLedger(l, sale, cfg) {
    const ts = nowISO();
    const qty = sale.qty || 0;
    // v20.7 跨项目销售作废：按 transferOutIds 把回退批次归还各原来源项目并软删调拨记录，
    // 与成本转嫁口径一致；历史销售单无此字段时回退到 sale.projectId，行为不变。
    const outs = (Array.isArray(sale.transferOutIds) && sale.transferOutIds.length)
      ? (l.usage || []).filter(t => !t.deleted && sale.transferOutIds.indexOf(t.id) >= 0)
      : [];
    const backRows = [];
    let remainQty = qty, remainCost = sale.cost || 0;
    outs.forEach(t => {
      const q = Math.min(remainQty, t.qty || 0);
      if (q <= 0) return;
      backRows.push({ projectId: t.projectId || '', qty: q, cost: t.cost || 0 });
      remainQty -= q; remainCost -= (t.cost || 0);
    });
    if (remainQty > 0) backRows.push({ projectId: sale.projectId || '', qty: remainQty, cost: Math.max(0, remainCost) });
    (l.inventory = l.inventory || []);
    if (!restoreStockByAllocs(l, sale, ts, cfg, '作废销售回退')) {
      backRows.forEach(row => {
        if (row.qty <= 0) return;
        const unitCost = Math.round(row.cost / row.qty);
        l.inventory.push(Object.assign(baseEntity({}, cfg), {
          productId: sale.productId, projectId: row.projectId, purchaseId: '',
          inQty: row.qty, remainQty: row.qty, unitCost, inDate: sale.date || ts.slice(0, 10),
          unitFixed: true, note: '作废销售回退'
        }));
      });
    }
    outs.forEach(t => { t.deleted = true; t.updatedAt = ts; t.updatedBy = cfg.deviceId; });
    (l.usage || []).forEach(u => {
      if (!u.deleted && u.usageType === 'sale' && u.productId === sale.productId &&
        u.date === sale.date && u.qty === qty && (!u.sourceId || u.sourceId === sale.id)) { u.deleted = true; u.updatedAt = ts; u.updatedBy = cfg.deviceId; }
    });
    const rec = (l.records || []).find(x => !x.deleted && x.sourceType === 'sale' && x.sourceId === sale.id);
    if (rec) { rec.deleted = true; rec.updatedAt = ts; rec.updatedBy = cfg.deviceId; }
    sale.deleted = true; sale.updatedAt = ts; sale.updatedBy = cfg.deviceId;
  }

  // ---------- 账目 ----------
  // v24.0 无余额流水账：报表有效金额（分）
  //   现金流父账单（isAmortized）：支付日全额记账户变动，但不重复计入报表
  //   成本子账单（isAmortCost）：每月 1 号计入报表、不扣账户（noCharge 仅表示不扣账户）
  //   其余沿用历史口径（noCharge 留痕不计）
  function recEffFen(r) {
    if (!r || r.deleted) return 0;
    if (r.isAmortCost) return r.amount || 0;
    if (r.isAmortized || r.noCharge) return 0;
    return r.amount || 0;
  }
  function addMonthsFirstDay(ym, delta) {
    const [y, m] = String(ym || '').split('-').map(Number);
    if (!y || !m) return '';
    const d = new Date(y, m - 1 + delta, 1);
    return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-01`;
  }
  // 父账单 → 生成 N 条每月成本子账单（幂等：先软删旧子账单写墓碑）
  async function buildAmortChildren(parentId, cfg) {
    const l = await getLedger();
    const p = l.records.find(x => x.id === parentId && !x.deleted);
    if (!p || !p.isAmortized) return 0;
    const n = Math.min(120, Math.max(2, Number(p.amortizationMonths) || Number(p.amortization_months) || 3));
    const myFen = p.amortMyCostFen != null ? p.amortMyCostFen
      : (p.myShareAmount != null ? p.myShareAmount : (p.amount || 0));
    const base = Math.floor(myFen / n);
    const ts = nowISO();
    (l.records || []).forEach(r => {
      if (!r.deleted && r.isAmortCost && r.parentId === parentId) {
        r.deleted = true; r.deletedAt = ts; r.deletedBy = cfg.deviceId;
        r.updatedAt = ts; r.updatedBy = cfg.deviceId;
      }
    });
    const ym = String(p.date || ts.slice(0, 10)).slice(0, 7);
    for (let i = 1; i <= n; i++) {
      const amt = i === n ? Math.max(0, myFen - base * (n - 1)) : base;
      if (amt <= 0) continue;
      const child = Object.assign(baseEntity({}, cfg), {
        type: p.type, amount: amt, category: p.category,
        date: addMonthsFirstDay(ym, i - 1),
        note: `${p.note || '摊销'}（摊销 ${i}/${n}）`,
        accountId: null, paymentMethod: p.paymentMethod,
        mode: p.mode || 'direct',
        personalAmount: amt, splitTotal: amt,
        noCharge: true, isAmortCost: true, parentId: parentId, amortIndex: i,
        sourceModule: 'amortization', sourceId: parentId
      });
      l.records.push(child);
    }
    await saveLedger(l, cfg); await markPending(cfg);
    return n;
  }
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
      category: String(input.category || '').trim() || (input.type === 'income' ? pmDefaultCategory(l, 'income') : '其他'),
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
      // v20.6 自用留痕标记：自用成本已在采购时计费，此流水仅作用途/支出分类留痕，不重复计入收支
      noCharge: input.noCharge ? true : undefined,
      chargeAmount: input.chargeAmount != null ? input.chargeAmount : undefined,
      // v11.0 项目归属：预充值/收益/自用等流水标记所属项目，供按项目查收支
      projectId: input.projectId || undefined,
      flowKind: input.flowKind || undefined,  // recharge/platform_income/purchase/sale/self_use 等
      accountName: (input.accountName || '').trim() || undefined, // v14.0 自定义账户/平台名称（充值和收益流水）
      unitFixed: input.unitFixed || undefined, // v13.0 金额单位修复标记（项目管理流水）
      // v16.0 支付方式（支付宝/微信/某行银行卡/信用卡等）
      paymentMethod: (input.paymentMethod || '').trim() || undefined,
      // v24.0 无余额流水账：多人分摊自定义金额 + 周期摊销（现金流父账单 / 成本子账单）
      isShared: input.isShared ? true : undefined,
      myShareAmount: input.myShareAmount != null ? input.myShareAmount : undefined,
      othersShareAmount: input.othersShareAmount != null ? input.othersShareAmount : undefined,
      splitCustom: input.splitCustom || undefined,
      isAmortized: input.isAmortized ? true : undefined,
      amortizationMonths: input.amortizationMonths != null ? input.amortizationMonths : undefined,
      monthlyCost: input.monthlyCost != null ? input.monthlyCost : undefined,
      amortMyCostFen: input.amortMyCostFen != null ? input.amortMyCostFen : undefined,
      amortTotalFen: input.amortTotalFen != null ? input.amortTotalFen : undefined,
      is_amortized: input.is_amortized ? true : undefined,
      amortization_months: input.amortization_months != null ? input.amortization_months : undefined,
      monthly_cost: input.monthly_cost != null ? input.monthly_cost : undefined,
      is_shared: input.is_shared ? true : undefined,
      my_share_amount: input.my_share_amount != null ? input.my_share_amount : undefined,
      others_share_amount: input.others_share_amount != null ? input.others_share_amount : undefined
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
    // v24.0 编辑摊销父账单：他人承担金额不变，我的应付随总额找平，并重建每月成本子账单
    if (merged.isAmortized) {
      const others = merged.othersShareAmount != null ? merged.othersShareAmount : (old.othersShareAmount || 0);
      if (merged.amount !== old.amount) {
        merged.myShareAmount = Math.max(0, merged.amount - others);
        merged.amortMyCostFen = merged.myShareAmount;
        merged.monthlyCost = Math.ceil(merged.myShareAmount / Math.max(2, Number(merged.amortizationMonths) || 3));
        if (patch.note === undefined) merged.note = (merged.note || '').replace(/摊销\d+期·每月报表¥[\d.,]+/, '') +
          ` · 摊销${merged.amortizationMonths}期·每月报表¥${(merged.monthlyCost / 100).toFixed(2)}`;
      }
    }
    l.records[i] = merged;
    await saveLedger(l, cfg); await markPending(cfg);
    if (merged.isAmortized && (merged.amount !== old.amount || merged.date !== old.date || merged.type !== old.type || merged.category !== old.category)) {
      await buildAmortChildren(merged.id, cfg);
    }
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
    const ts = nowISO();
    r.deleted = true; r.updatedAt = ts; r.updatedBy = cfg.deviceId;
    // v24.0 删除摊销父账单 → 其成本子账单一并软删（写墓碑同步）
    if (r.isAmortized) {
      (l.records || []).forEach(c => {
        if (!c.deleted && c.isAmortCost && c.parentId === r.id) {
          c.deleted = true; c.deletedAt = ts; c.deletedBy = cfg.deviceId;
          c.updatedAt = ts; c.updatedBy = cfg.deviceId;
        }
      });
    }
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
  // v21.9 预充值平台分类候选：账本分类 + 平台自定义分类合并去重（纯函数）
  // kind = 'income' | 'expense'（其他值按 expense 处理）
  function pmCategoryOptions(l, kind) {
    const k = kind === 'income' ? 'income' : 'expense';
    const base = ((l && l.categories && l.categories[k]) || []);
    const custom = ((l && l.pmConfig && l.pmConfig.customCategories && l.pmConfig.customCategories[k]) || []);
    return [...new Set([...base, ...custom].map(x => typeof x === 'string' ? x : ((x && x.name) || '')).filter(Boolean))];
  }
  // v21.9 记忆用户手输的新分类：只登记进 pmConfig.customCategories，不改账本分类表、不动历史单据
  async function pmRememberCustomCategory(kind, name, cfg) {
    const nm = String(name || '').trim();
    const k = kind === 'income' ? 'income' : 'expense';
    const l = await getLedger();
    if (!nm) return l.pmConfig;
    const cur = (l.pmConfig && l.pmConfig.customCategories) || {};
    const list = Array.isArray(cur[k]) ? cur[k].slice() : [];
    const base = ((l.categories || {})[k] || []).map(x => typeof x === 'string' ? x : ((x && x.name) || '')).filter(Boolean);
    if (base.indexOf(nm) >= 0 || list.indexOf(nm) >= 0) return l.pmConfig;
    list.push(nm);
    return pmConfig({ customCategories: Object.assign({}, cur, { [k]: list }) }, cfg);
  }
  // v20.8 统一默认分类解析（纯函数）：
  // kind = 'recharge'(记充值支出) | 'sale'(记销售/销售额收入) | 'income'(通用收入) | 'expense'(通用支出)
  function pmDefaultCategory(l, kind) {
    const d = (l && l.pmConfig && l.pmConfig.defaults) || {};
    const pick = (want, list, fallback) => {
      if (want && (!list.length || list.indexOf(want) >= 0)) return want;
      if (fallback && (!list.length || list.indexOf(fallback) >= 0)) return fallback;
      return list[0] || fallback || '其他';
    };
    if (kind === 'recharge') return pick(d.rechargeExpenseCategory || d.expenseCategory, pmCategoryOptions(l, 'expense'), '其他');
    if (kind === 'sale') return pick(d.saleIncomeCategory || d.incomeCategory, pmCategoryOptions(l, 'income'), '兼职');
    if (kind === 'income') return pick(d.incomeCategory, pmCategoryOptions(l, 'income'), '兼职');
    return pick(d.expenseCategory, pmCategoryOptions(l, 'expense'), '其他');
  }

  async function pmConfig(patch, cfg) {
    const l = await getLedger();
    const next = Object.assign(defaultPMConfig(), l.pmConfig || {}, patch || {});
    // v20.8 defaults 按键深合并：避免只改某个默认分类时把 platform/incomeCategory 等其他默认项清空
    if (patch && patch.defaults) next.defaults = Object.assign({}, (l.pmConfig && l.pmConfig.defaults) || {}, patch.defaults);
    next.defaults = Object.assign({}, defaultPMConfig().defaults, next.defaults || {});
    // v21.9 自定义分类按键深合并：避免只更新支出/收入一侧时冲掉另一侧
    if (patch && patch.customCategories) {
      const prev = (l.pmConfig && l.pmConfig.customCategories) || {};
      const d = defaultPMConfig().customCategories;
      next.customCategories = {
        expense: Array.isArray(patch.customCategories.expense || prev.expense) ? (patch.customCategories.expense || prev.expense).slice() : d.expense.slice(),
        income: Array.isArray(patch.customCategories.income || prev.income) ? (patch.customCategories.income || prev.income).slice() : d.income.slice()
      };
    }
    l.pmConfig = next;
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
  // v21.6 采购单可读编号：CG-YYYYMMDD-序号（按当日已有编号递增，保证同日唯一）
  function nextPurchaseBillNo(l, date) {
    const d = String(date || nowISO().slice(0, 10)).replace(/-/g, '');
    const prefix = 'CG-' + d + '-';
    let maxN = 0;
    (l.purchases || []).forEach(p => {
      if (!p.deleted && p.billNo && String(p.billNo).indexOf(prefix) === 0) {
        const n = parseInt(String(p.billNo).slice(prefix.length), 10);
        if (isFinite(n) && n > maxN) maxN = n;
      }
    });
    return prefix + String(maxN + 1).padStart(3, '0');
  }
  // 历史无 billNo 的采购单：按同日 createdAt 顺序计算稳定展示编号（纯计算不落库）
  function pmPurchaseBillNoOf(l, p) {
    if (!p) return '';
    if (p.billNo) return p.billNo;
    const peers = (l.purchases || []).filter(x => !x.deleted && x.date === p.date)
      .sort((a, b) => String(a.createdAt || '').localeCompare(String(b.createdAt || '')) || String(a.id).localeCompare(String(b.id)));
    const idx = peers.findIndex(x => x.id === p.id);
    return 'CG-' + String(p.date || '').replace(/-/g, '') + '-' + String(idx >= 0 ? idx + 1 : 1).padStart(3, '0');
  }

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
      note: (input.note || '').trim(), unitCost, unitFixed: true,
      billNo: nextPurchaseBillNo(l, input.date || nowISO().slice(0, 10))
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
    const allocs = []; // v21.6：精确记录扣了哪个批次（采购单），作废时可原路退回原批次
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
      allocs.push({ batchId: b.id, purchaseId: b.purchaseId || '', projectId: b.projectId || '', qty: take, unitCost: b.unitCost || 0, cost: c });
    }
    // 跨项目挪用留痕：来源项目自动生成「调拨出库」usage 记录（成本划归使用方，不重复记支出）
    // v20.7：同时返回 transferOutIds 供使用方单据精确关联，作废时可逐笔回退到原来源项目
    const date = (opts && opts.date) || nowISO().slice(0, 10);
    (l.usage = l.usage || []);
    const transferOutIds = [];
    parts.forEach(pt => {
      if (pid && pt.projectId && pt.projectId !== pid) {
        const ent = Object.assign(baseEntity({}, cfg), {
          productId, qty: pt.qty, usageType: 'transfer_out',
          projectId: pt.projectId, toProjectId: pid, cost: pt.cost,
          date, expenseCategory: null, unitFixed: true
        });
        l.usage.push(ent);
        transferOutIds.push(ent.id);
      }
    });
    await saveLedger(l, cfg); await markPending(cfg);
    return { consumed, cost, parts, transferOutIds, allocs };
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
    // v21.8 修复：编辑充值也要做防倒挂校验（原来只有作废校验），
    // 否则充值 1000 已消耗 800 后改成 100 会把余额打成负数，导致之后所有作废都被拒绝。
    if (oldAcc) {
      const oldAmt = (rch.amount || 0) + (rch.fee || 0);
      const balBefore = pmBalanceOf(l, oldAcc.id);
      const after = oldAcc.id === newAcc.id ? balBefore - oldAmt + amount + fee : balBefore - oldAmt;
      if (after < 0) {
        throw new Error('无法修改：平台「' + (oldAcc.platform || '') + '」本笔充值已有 ' +
          ((oldAmt - Math.max(0, balBefore)) / 100).toFixed(2) + ' 元被消耗/支出，改小金额或更换平台会导致余额倒挂');
      }
      oldAcc.balance = (oldAcc.balance || 0) - (rch.amount || 0); oldAcc.updatedAt = ts; oldAcc.updatedBy = cfg.deviceId;
    }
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

  // v20.2 历史错配充值自动迁回：
  // 把「projectId 指向项目 P、但 accountId 不在 P 关联平台中」的充值，连同平台余额流水、
  // 账本支出流水一起迁到 P 的第一个关联平台，保持余额守恒（来源平台扣回、目标平台加回）。
  // 若来源平台余额不足以扣回（迁回会导致倒挂），或 P 无关联平台，则跳过并列入 skipped 清单。
  // 迁移后 rch.accountId 落入关联平台，天然幂等，重复执行不会重复迁移。
  async function pmRepairMislinkedRecharges(cfg) {
    const l = await getLedger();
    const accounts = (l.prepaid || []).filter(a => !a.deleted && a.kind === 'account');
    const byId = id => accounts.find(a => a.id === id);
    const moved = [], skipped = [];
    const ts = nowISO();
    for (const rch of (l.recharges || []).filter(x => !x.deleted && x.projectId)) {
      const linked = pmLinkedPlatformIds(l, rch.projectId);
      if (!linked.length) {
        skipped.push({ id: rch.id, amount: rch.amount || 0, reason: '项目无关联平台' });
        continue;
      }
      if (linked.includes(rch.accountId)) continue; // 已归属正确平台
      const fromAcc = byId(rch.accountId), toAcc = byId(linked[0]);
      if (!fromAcc || !toAcc) {
        skipped.push({ id: rch.id, amount: rch.amount || 0, reason: '来源或目标平台不存在' });
        continue;
      }
      const amt = rch.amount || 0;
      if ((fromAcc.balance || 0) < amt) {
        skipped.push({ id: rch.id, amount: amt, from: fromAcc.platform, to: toAcc.platform,
          reason: '来源平台余额不足（' + ((fromAcc.balance || 0) / 100).toFixed(2) + ' < ' + (amt / 100).toFixed(2) + ' 元）' });
        continue;
      }
      // 余额守恒迁回
      fromAcc.balance = (fromAcc.balance || 0) - amt; fromAcc.updatedAt = ts; fromAcc.updatedBy = cfg.deviceId;
      toAcc.balance = (toAcc.balance || 0) + amt; toAcc.updatedAt = ts; toAcc.updatedBy = cfg.deviceId;
      // 平台余额流水
      (l.prepaid || []).forEach(t => {
        if (!t.deleted && t.kind === 'txn' && (t.id === rch.txnId || t.sourceId === rch.id)) {
          t.accountId = toAcc.id; t.updatedAt = ts; t.updatedBy = cfg.deviceId;
        }
      });
      // 账本支出流水（只改平台名，金额含手续费不变）
      const rec = (l.records || []).find(x => !x.deleted && (x.id === rch.flowRecordId || x.sourceId === rch.id));
      if (rec) { rec.accountName = toAcc.platform || ''; rec.updatedAt = ts; rec.updatedBy = cfg.deviceId; }
      // 充值权威实体
      rch.accountId = toAcc.id; rch.platformName = toAcc.platform || '';
      rch.updatedAt = ts; rch.updatedBy = cfg.deviceId;
      moved.push({ id: rch.id, amount: amt, from: fromAcc.platform, to: toAcc.platform });
    }
    if (moved.length) { await saveLedger(l, cfg); await markPending(cfg); }
    return { moved, skipped };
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
  // v20.4：关联两种建立方式（项目 platformRefs / 平台 projectId）双向对称解析，
  // 保证无论从项目侧还是平台侧录入，单据都同时带正确的 accountId 与 projectId，两侧看到同一条。
  function pmLinkedProjectOf(l, accountId) {
    const acc = (l.prepaid || []).find(a => a.id === accountId && !a.deleted && a.kind === 'account');
    if (acc && acc.projectId && (l.projects || []).some(p => p.id === acc.projectId && !p.deleted)) return acc.projectId;
    const proj = (l.projects || []).find(p => !p.deleted && Array.isArray(p.platformRefs) && p.platformRefs.includes(accountId));
    return proj ? proj.id : '';
  }
  function pmResolveLink(l, input) {
    let accountId = input.accountId || '';
    let projectId = input.projectId || '';
    if (accountId && !projectId) {
      projectId = pmLinkedProjectOf(l, accountId);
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
      category: opts.category || '兼职', consumeId: c.id, unitFixed: true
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
      date, note: (input.note || '').trim() || '销售额', category: input.category || pmDefaultCategory(l, 'sale'),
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
      amount, date, note: String(input.note || '').trim(), category: input.category || pmDefaultCategory(l, 'income'),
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

  // v20.3 平台余额权威公式：余额 = 记充值金额总额(含手续费) − 消耗金额
  // 记充值 = recharges 之和(amount+fee)；消耗 = 录入消耗(appConsumes) + 余额支付采购等直接扣余额的 prepaid(consume) 流水。
  // 用 sourceId 去重，避免 appConsumes 派生的 prepaid 流水被重复扣减。
  // 与平台详情「累计充值」「消耗合计」口径完全一致，用户可直接相减核对；不依赖易漂移的 acc.balance 增量字段。
  function pmConsumeOf(l, accountId) {
    const own = x => !x.deleted && x.accountId === accountId;
    const consumes = (l.appConsumes || []).filter(own);
    const consumeIds = new Set(consumes.map(x => x.id));
    const appC = consumes.reduce((s, x) => s + (x.amount || 0), 0);
    const extraTxn = (l.prepaid || []).filter(t =>
      !t.deleted && t.kind === 'txn' && t.accountId === accountId && t.type === 'consume' &&
      !consumeIds.has(t.sourceId) && !consumeIds.has(t.id)
    ).reduce((s, t) => s + (t.amount || 0), 0);
    return appC + extraTxn;
  }
  function pmBalanceOf(l, accountId) {
    const own = x => !x.deleted && x.accountId === accountId;
    const recharge = (l.recharges || []).filter(own).reduce((s, x) => s + (x.amount || 0) + (x.fee || 0), 0);
    return recharge - pmConsumeOf(l, accountId);
  }
  // 一键按公式重算所有平台余额并写回 acc.balance（幂等，仅改派生余额字段，不动任何单据），
  // 供导出/同步/防倒挂校验等依赖 acc.balance 的路径对齐。
  async function pmRecalcPlatformBalances(cfg) {
    const l = await getLedger();
    const ts = nowISO();
    const accounts = (l.prepaid || []).filter(a => !a.deleted && a.kind === 'account');
    const changes = [];
    accounts.forEach(a => {
      const target = pmBalanceOf(l, a.id);
      const old = a.balance || 0;
      if (old !== target) {
        a.balance = target; a.updatedAt = ts; a.updatedBy = cfg.deviceId;
        changes.push({ id: a.id, platform: a.platform || '', from: old, to: target });
      }
    });
    if (changes.length) { await saveLedger(l, cfg); await markPending(cfg); }
    return { changes, total: accounts.length };
  }

  // ============ v20.5 继承历史流水：平台下归属已删项目的单据重挂到新项目 ============
  // 场景：删除关联项目P后新建项目Q并关联同一平台A，P时期的历史单据仍带 projectId=P(已删)，
  //       导致平台A详情看得到全部、新项目Q操作流水却看不到，两侧口径不一致。
  // 勾选继承后，把这些单据（含派生账本明细与平台余额流水）的 projectId 改为 Q，使两侧完全对齐。
  // 只改归属字段，不动金额/日期/平台归属，故平台余额公式与账本明细金额均不受影响。
  function pmInheritableFlows(l, accountId) {
    const live = new Set((l.projects || []).filter(p => !p.deleted).map(p => p.id));
    const dead = pid => !!pid && !live.has(pid);
    const ownDead = x => !x.deleted && x.accountId === accountId && dead(x.projectId);
    const recharges = (l.recharges || []).filter(ownDead);
    const consumes = (l.appConsumes || []).filter(ownDead);
    const sales = (l.appSales || []).filter(ownDead);
    const incomes = (l.platformIncomes || []).filter(ownDead);
    const main = [...recharges, ...consumes, ...sales, ...incomes];
    const linkedIds = new Set();
    main.forEach(e => { if (e.flowRecordId) linkedIds.add(e.flowRecordId); if (e.txnId) linkedIds.add(e.txnId); if (e.id) linkedIds.add(e.id); });
    const txns = (l.prepaid || []).filter(t => !t.deleted && t.kind === 'txn' && dead(t.projectId) &&
      (ownDead(t) || linkedIds.has(t.id) || linkedIds.has(t.sourceId)));
    const acc = (l.prepaid || []).find(a => a.id === accountId && !a.deleted && a.kind === 'account');
    const pname = (acc && acc.platform) || '';
    const recs = (l.records || []).filter(r => !r.deleted && dead(r.projectId) && (
      linkedIds.has(r.id) || linkedIds.has(r.sourceId) ||
      (pname && r.accountName === pname && ['recharge', 'platform_income', 'app_sale'].indexOf(r.flowKind) >= 0)
    ));
    const business = recharges.length + consumes.length + sales.length + incomes.length;
    return {
      recharges: recharges.length, consumes: consumes.length, sales: sales.length, incomes: incomes.length,
      txns: txns.length, recs: recs.length, business,
      total: business + txns.length + recs.length
    };
  }
  async function pmInheritOrphanFlows(accountId, targetProjectId, cfg) {
    const l = await getLedger();
    const proj = (l.projects || []).find(p => p.id === targetProjectId && !p.deleted);
    if (!proj) throw new Error('目标项目不存在或已删除');
    const acc = (l.prepaid || []).find(a => a.id === accountId && !a.deleted && a.kind === 'account');
    if (!acc) throw new Error('预充值平台不存在或已删除');
    const live = new Set((l.projects || []).filter(p => !p.deleted).map(p => p.id));
    const dead = pid => !!pid && !live.has(pid);
    const ownDead = x => !x.deleted && x.accountId === accountId && dead(x.projectId);
    const ts = nowISO();
    const upd = e => { if (e && !e.deleted) { e.projectId = targetProjectId; e.updatedAt = ts; e.updatedBy = cfg.deviceId; } };
    let n = 0;
    const main = [];
    ['recharges', 'appConsumes', 'appSales', 'platformIncomes'].forEach(coll => {
      (l[coll] || []).filter(ownDead).forEach(e => { upd(e); main.push(e); n++; });
    });
    const linkedIds = new Set();
    main.forEach(e => { if (e.flowRecordId) linkedIds.add(e.flowRecordId); if (e.txnId) linkedIds.add(e.txnId); if (e.id) linkedIds.add(e.id); });
    (l.prepaid || []).filter(t => !t.deleted && t.kind === 'txn' && dead(t.projectId) &&
      (ownDead(t) || linkedIds.has(t.id) || linkedIds.has(t.sourceId))
    ).forEach(t => { upd(t); n++; });
    const pname = acc.platform || '';
    (l.records || []).filter(r => !r.deleted && dead(r.projectId) && (
      linkedIds.has(r.id) || linkedIds.has(r.sourceId) ||
      (pname && r.accountName === pname && ['recharge', 'platform_income', 'app_sale'].indexOf(r.flowKind) >= 0)
    )).forEach(r => { upd(r); n++; });
    if (n > 0) { await saveLedger(l, cfg); await markPending(cfg); }
    return { changed: n, accountId, targetProjectId };
  }

  // ============ v20.6 自愈：历史「采购+自用」重复计费修正 ============
  // 旧版在「记自用」时除写 usage 出库单据外，又额外记了一笔 flowKind='self_use' 的支出流水，
  // 与采购支出重复计费同一笔成本。这里把这类历史重复支出流水转为 0 元不计费留痕
  // （保留支出分类、日期、成本金额到 chargeAmount 与备注），幂等、写墓碑随同步传播。
  // 只处理项目模块生成的 self_use 流水，绝不碰用户手工记账。
  async function pmDedupeSelfUseCharges(cfg) {
    const l = await getLedger();
    const ts = nowISO();
    const changes = [];
    (l.records || []).forEach(r => {
      if (r.deleted || r.flowKind !== 'self_use' || r.sourceModule !== 'project_mgmt') return;
      if (r.noCharge || !(r.amount > 0)) return;
      const old = r.amount;
      r.chargeAmount = old;
      r.amount = 0;
      r.noCharge = true;
      r.note = (r.note || '') + '（成本 ' + (old / 100).toFixed(2) + ' 元已含在采购支出，此处仅留痕不重复计费）';
      r.updatedAt = ts; r.updatedBy = cfg.deviceId;
      changes.push({ id: r.id, from: old, to: 0 });
    });
    if (changes.length) { await saveLedger(l, cfg); await markPending(cfg); }
    return { changes, total: changes.length };
  }

  // v20.7 跨项目成本转嫁核算：以 transfer_out 调拨记录为唯一依据（每笔转出有且仅有一个 toProjectId）。
  // A 项目转出库存 → 转出成本从 A 扣除；B 项目转入并自用/销售/损耗 → 转入成本计入 B。
  // 总账仍只保留采购时的一笔真实支出，项目维度按实际消耗方归属，不重复计费、不漏记成本。
  function pmCostTransferOf(l, projectId) {
    const usages = (l.usage || []).filter(x => !x.deleted);
    const sum = arr => arr.reduce((s, x) => s + (x.cost || 0), 0);
    const transferOut = sum(usages.filter(u => u.usageType === 'transfer_out' && u.projectId === projectId));
    const transferIn = sum(usages.filter(u => u.usageType === 'transfer_out' && u.toProjectId === projectId));
    return { transferOut, transferIn, transferNet: transferIn - transferOut };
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
    const purchaseGross = sum(purchases, x => (x.total || 0) + (x.freight || 0));
    const costXfer = pmCostTransferOf(l, projectId);
    // v20.7 净采购成本 = 本项目原始采购 − 调拨转出 + 调拨转入（成本按实际消耗方归属）
    const purchaseCost = purchaseGross - costXfer.transferOut + costXfer.transferIn;
    const saleIncome = sum(sales, x => x.income || 0);
    const saleProfit = sum(sales, x => x.profit || 0);
    const selfUseCost = sum(usages.filter(u => u.usageType === 'self_use'), u => u.cost || 0);
    const income = linked ? (appSale - consume) : manualIncome;    // 累计收益 / 收益合计
    const gross = linked ? income : saleProfit;                     // 毛利
    // v20.6 总投入 = 充值(含手续费) + 净采购(含运费、含跨项目转嫁)。自用成本已包含在采购成本里，不重复计入（自用仅留痕）。
    const totalCost = linked ? (recharge + purchaseCost) : purchaseCost;
    const totalIncome = linked ? appSale : saleIncome;              // 总收入
    // v18.1 毛利率 = 收益合计 ÷ 总投入（旧版为 ÷ 消耗额，分母改为全部计费项）
    const marginBase = linked ? totalCost : purchaseCost;
    const margin = marginBase > 0 ? gross / marginBase : 0;
    const net = linked ? (appSale - recharge) : (manualIncome - recharge); // 净收益
    const balance = platformIds.reduce((s, id) => s + pmBalanceOf(l, id), 0);
    return {
      linked, platformIds, recharge, rechargeFee, consume, appSale, manualIncome,
      purchaseGross, transferOutCost: costXfer.transferOut, transferInCost: costXfer.transferIn,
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
    const consume = pmConsumeOf(l, accountId);
    const appSale = sum((l.appSales || []).filter(own));
    const manualIncome = sum((l.platformIncomes || []).filter(own));
    return {
      balance: pmBalanceOf(l, accountId), recharge, consume, appSale, manualIncome,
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

  // —— v21.6 采购流水精确定位（替代原来只按 日期+金额 猜流水导致删错/删不掉的 bug）——
  // 优先按 sourceId === p.id 精确匹配；历史未绑定（sourceId 为空）流水按同日同额有效采购单排位一一对应，不串单。
  function findPurchaseRecordsIn(l, p) {
    if (!p) return [];
    const isPRec = r => r && !r.deleted && (r.sourceType === 'purchase' || r.flowKind === 'purchase');
    const exact = (l.records || []).filter(r => isPRec(r) && r.sourceId === p.id);
    if (exact.length) return exact;
    const unbound = (l.records || []).filter(r => isPRec(r) && !r.sourceId &&
      r.date === p.date && (r.amount === (p.total || 0) || r.amount === (p.total || 0) + (p.freight || 0)));
    if (!unbound.length) return [];
    // 只把「未绑定 sourceId 的有效采购单」与「未绑定流水」按录入先后一一配对，已有专属绑定的采购单不参与抢占
    const hasBound = x => (l.records || []).some(r => isPRec(r) && r.sourceId === x.id);
    const sortByCreated = (a, b) => String(a.createdAt || '').localeCompare(String(b.createdAt || '')) || String(a.id).localeCompare(String(b.id));
    const legacyPeers = (l.purchases || []).filter(x => !x.deleted && x.date === p.date &&
      (x.total === (p.total || 0) || x.total + (x.freight || 0) === (p.total || 0)) && !hasBound(x)).sort(sortByCreated);
    unbound.sort(sortByCreated);
    const idx = legacyPeers.findIndex(x => x.id === p.id);
    const pick = (idx >= 0 && idx < unbound.length) ? unbound[idx] : unbound[0];
    return pick ? [pick] : [];
  }

  function findPurchaseTxnsIn(l, p) {
    if (!p) return [];
    const isCTxn = t => t && !t.deleted && t.kind === 'txn' && t.type === 'consume';
    const exact = (l.prepaid || []).filter(t => isCTxn(t) && (t.sourceId === p.id || t.purchaseId === p.id));
    if (exact.length) return exact;
    if (!p.accountId) return [];
    const cands = (l.prepaid || []).filter(t => isCTxn(t) && !t.sourceId && !t.purchaseId &&
      t.accountId === p.accountId && t.date === p.date && t.amount === (p.total || 0));
    return cands.length ? [cands[0]] : [];
  }

  // 孤儿采购账本流水：带 purchase 标记，但已不被任何未作废采购单认领（典型为历史作废未删干净的残留流水）
  function pmFindOrphanPurchaseRecords(l) {
    const claimed = new Set();
    (l.purchases || []).filter(p => !p.deleted).forEach(p => findPurchaseRecordsIn(l, p).forEach(r => claimed.add(r.id)));
    return (l.records || []).filter(r => r && !r.deleted && (r.sourceType === 'purchase' || r.flowKind === 'purchase') && !claimed.has(r.id));
  }

  async function pmCleanOrphanPurchaseRecords(cfg) {
    const l = await getLedger();
    const orphans = pmFindOrphanPurchaseRecords(l);
    if (!orphans.length) return { removed: 0, amountFen: 0 };
    const ts = nowISO();
    let amountFen = 0;
    orphans.forEach(r => { r.deleted = true; r.updatedAt = ts; r.updatedBy = cfg.deviceId; amountFen += (r.amount || 0); });
    await saveLedger(l, cfg); await markPending(cfg);
    return { removed: orphans.length, amountFen };
  }

  // 采购作废影响预览：批次占用、关联出库/自用/销售（新数据按 allocs 精确命中，历史数据按项目/产品候选）、将删流水与退款
  function pmPurchaseVoidPreview(l, id) {
    const p = (l.purchases || []).find(x => x.id === id && !x.deleted);
    if (!p) return null;
    const allBatches = (l.inventory || []).filter(b => b.purchaseId === id);
    const batchIds = new Set(allBatches.map(b => b.id));
    const liveBatches = allBatches.filter(b => !b.deleted);
    const inQty = liveBatches.reduce((s, b) => s + (b.inQty || 0), 0);
    const remainQty = liveBatches.reduce((s, b) => s + (b.remainQty || 0), 0);
    const projName = pid => (l.projects || []).find(x => x.id === pid && !x.deleted)?.name || (pid ? '未知项目' : '未指定项目');
    const prodName = (l.products || []).find(x => x.id === p.productId && !x.deleted)?.name || '未指定产品';
    const outsMap = {};
    (l.usage || []).forEach(t => { if (!t.deleted && t.usageType === 'transfer_out') outsMap[t.id] = t; });
    const involvesProj = (doc, toPid) => {
      if (doc.projectId === p.projectId && String(doc.date || '') >= String(p.date || '')) return true;
      if (Array.isArray(doc.fromProjectIds) && doc.fromProjectIds.includes(p.projectId)) return true;
      if (Array.isArray(doc.transferOutIds) && doc.transferOutIds.some(tid => outsMap[tid] && outsMap[tid].projectId === p.projectId)) return true;
      return Object.values(outsMap).some(t => t.projectId === p.projectId && t.toProjectId === toPid && t.productId === doc.productId);
    };
    const downstream = [];
    (l.usage || []).filter(u => !u.deleted && u.usageType !== 'transfer_out' && u.productId === p.productId).forEach(u => {
      const hasAllocs = Array.isArray(u.allocs) && u.allocs.length > 0;
      const exact = hasAllocs && u.allocs.some(a => batchIds.has(a.batchId) || (a.purchaseId && a.purchaseId === id));
      if (exact) downstream.push({ kind: 'usage', id: u.id, key: 'usage:' + u.id, date: u.date, qty: u.qty || 0, cost: u.cost || 0,
        typeLabel: u.usageType === 'self_use' ? '自用' : (u.usageType === 'loss' ? '损耗' : '出库'),
        projName: projName(u.projectId), exact: true, selected: true });
      else if (!hasAllocs && involvesProj(u, u.projectId))
        downstream.push({ kind: 'usage', id: u.id, key: 'usage:' + u.id, date: u.date, qty: u.qty || 0, cost: u.cost || 0,
          typeLabel: u.usageType === 'self_use' ? '自用' : (u.usageType === 'loss' ? '损耗' : '出库'),
          projName: projName(u.projectId), exact: false, selected: true });
    });
    (l.sales || []).filter(s => !s.deleted && s.productId === p.productId).forEach(s => {
      const hasAllocs = Array.isArray(s.allocs) && s.allocs.length > 0;
      const exact = hasAllocs && s.allocs.some(a => batchIds.has(a.batchId) || (a.purchaseId && a.purchaseId === id));
      if (exact) downstream.push({ kind: 'sale', id: s.id, key: 'sale:' + s.id, date: s.date, qty: s.qty || 0, cost: s.cost || 0,
        typeLabel: '销售', projName: projName(s.projectId), exact: true, selected: true });
      else if (!hasAllocs && involvesProj(s, s.projectId))
        downstream.push({ kind: 'sale', id: s.id, key: 'sale:' + s.id, date: s.date, qty: s.qty || 0, cost: s.cost || 0,
          typeLabel: '销售', projName: projName(s.projectId), exact: false, selected: true });
    });
    downstream.sort((a, b) => String(a.date).localeCompare(String(b.date)));
    const recs = findPurchaseRecordsIn(l, p);
    const txns = findPurchaseTxnsIn(l, p);
    const payAcc = p.accountId ? (l.prepaid || []).find(a => a.id === p.accountId) : null;
    const totalLiveStock = (l.inventory || []).filter(b => !b.deleted).reduce((s, b) => s + (b.remainQty || 0), 0);
    return {
      purchase: p, billNo: pmPurchaseBillNoOf(l, p), prodName, projName: projName(p.projectId),
      inQty, remainQty, usedQty: Math.max(0, inQty - remainQty),
      downstream, exactCount: downstream.filter(d => d.exact).length,
      recs, recAmountFen: recs.reduce((s, r) => s + (r.amount || 0), 0),
      txns, payAccName: payAcc ? payAcc.platform || payAcc.name || '预充值平台' : '', txnAmountFen: txns.reduce((s, t) => s + (t.amount || 0), 0),
      totalLiveStock, targetStockAfter: totalLiveStock - inQty,
      hasUsage: downstream.length > 0 || inQty !== remainQty
    };
  }

  // 作废采购单（v21.6 重写）：
  //   opts.cascadeKeys：要一并作废的下游单据键数组（['usage:<id>', 'sale:<id>']）。
  //     不传时默认采用预览中 selected=true 的下游；传 [] 表示用户明确不勾选任何下游（仅删本单及库存）。
  //   无论批次是否被消耗都允许作废：级联作废勾选的下游单据后，软删本采购全部批次，
  //   并做「总库存净减少 = 本单入库量」守恒校正（吸收历史无主回退批次差异），精确删除账本支出流水、
  //   软删平台余额扣款流水并按公式恢复平台余额，全程一次事务落库，删除墓碑同步其他设备。
  async function pmVoidPurchase(id, cfg, opts) {
    const l = await getLedger();
    const p = (l.purchases || []).find(x => x.id === id && !x.deleted);
    if (!p) throw new Error('采购单不存在或已作废');
    const o = opts || {};
    const ts = nowISO(), uid = cfg.deviceId;
    const pv = pmPurchaseVoidPreview(l, id);
    const cascadeKeys = Array.isArray(o.cascadeKeys) ? o.cascadeKeys : pv.downstream.filter(d => d.selected && d.exact).map(d => d.key);

    // 1) 库存守恒基准：作废前全库可用库存与本单批次入库总量
    const stockBefore = (l.inventory || []).filter(b => !b.deleted).reduce((s, b) => s + (b.remainQty || 0), 0);
    const preBatchIds = new Set((l.inventory || []).map(b => b.id));
    const inQtyTotal = (l.inventory || []).filter(b => !b.deleted && b.purchaseId === id).reduce((s, b) => s + (b.inQty || 0), 0);

    // 2) 级联作废勾选的下游单据（内联操作同一 l，不重复读写库）
    let voidedUsage = 0, voidedSales = 0;
    cascadeKeys.forEach(key => {
      const i = key.indexOf(':'); const kind = key.slice(0, i), kid = key.slice(i + 1);
      if (kind === 'usage') {
        const u = (l.usage || []).find(x => x.id === kid && !x.deleted && x.usageType !== 'transfer_out');
        if (u) { voidUsageInLedger(l, u, ts, cfg); voidedUsage++; }
      } else if (kind === 'sale') {
        const s = (l.sales || []).find(x => x.id === kid && !x.deleted);
        if (s) { voidSaleInLedger(l, s, cfg); voidedSales++; }
      }
    });

    // 3) 软删本采购单全部未删批次（库存直接扣除剩余量，不再产生新无主批次）
    (l.inventory || []).filter(b => !b.deleted && b.purchaseId === id).forEach(b => {
      b.deleted = true; b.updatedAt = ts; b.updatedBy = uid;
    });

    // 4) 库存守恒校正：实际比目标多出的部分 = stockAfter - (stockBefore - inQtyTotal)。
    //    只回收本次新产生的回退批次（默认），可选同时清理历史无主回退批次（cleanOrphanFallback）。
    //    若级联作废了跨批次出库把货退回了其他未删采购批次，属于正常退回，目标库存已相应提高，不会误扣其他批次。
    const stockAfter = (l.inventory || []).filter(b => !b.deleted).reduce((s, b) => s + (b.remainQty || 0), 0);
    let excess = stockAfter - (stockBefore - inQtyTotal);
    if (excess > 0) {
      let pool = (l.inventory || []).filter(b => !b.deleted && !preBatchIds.has(b.id) && (b.remainQty || 0) > 0);
      if (o.cleanOrphanFallback) {
        const orphanFb = (l.inventory || []).filter(b => !b.deleted && preBatchIds.has(b.id) && !b.purchaseId &&
          /回退/.test(b.note || '') && (b.remainQty || 0) > 0);
        pool = pool.concat(orphanFb.filter(x => pool.every(y => y.id !== x.id)));
      }
      // 仅回收本采购单相关的回退批次（本单批次或本产品的回退批次），绝不碰其他无关产品批次
      pool = pool.filter(b => b.productId === p.productId);
      pool.sort((a, b) => String(b.createdAt || '').localeCompare(String(a.createdAt || '')));
      for (const b of pool) {
        if (excess <= 0) break;
        const take = Math.min(b.remainQty, excess);
        b.remainQty -= take; excess -= take; b.updatedAt = ts; b.updatedBy = uid;
        if (b.remainQty === 0 && b.inQty > 0) { b.deleted = true; b.updatedAt = ts; b.updatedBy = uid; }
      }
    }

    // 5) 平台余额支付：软删关联的余额扣款流水（含 sourceId 精确绑定与历史回退），按权威公式恢复平台余额
    const txns = findPurchaseTxnsIn(l, p);
    txns.forEach(t => { t.deleted = true; t.updatedAt = ts; t.updatedBy = uid; });
    let balanceRestoredFen = 0;
    if (p.payType === 'balance' || txns.length) {
      const accIds = new Set(txns.map(t => t.accountId).concat(p.accountId ? [p.accountId] : []));
      accIds.forEach(aid => {
        const acc = (l.prepaid || []).find(a => a.id === aid && !a.deleted && a.kind === 'account');
        if (acc) { acc.balance = pmBalanceOf(l, aid); acc.updatedAt = ts; acc.updatedBy = uid; }
      });
      balanceRestoredFen = txns.reduce((s, t) => s + (t.amount || 0), 0);
    }

    // 6) 软删采购单关联的账本支出流水（优先 sourceId 精确绑定，兼容历史未绑定排位配对）
    const recs = findPurchaseRecordsIn(l, p);
    recs.forEach(r => { r.deleted = true; r.updatedAt = ts; r.updatedBy = uid; });

    p.deleted = true; p.updatedAt = ts; p.updatedBy = uid;
    await saveLedger(l, cfg); await markPending(cfg);
    return { ok: true, removedRecords: recs.length, removedTxns: txns.length, balanceRestoredFen, voidedUsage, voidedSales };
  }

  // 作废出库：回退库存并清流水；不动历史批次，改为新建一个回退批次
  // v20.7 跨项目回退归属还原：优先按 usage.transferOutIds 精确找到对应「调拨出库」，
  // 把回退批次按来源项目分别归还（原 A 的货回 A、自有货回自己），同步软删这些调拨记录，
  // 使成本转嫁与库存归属一起回滚；兼容无 transferOutIds 的历史数据（按产品/日期/目标项目匹配）。
  function voidUsageInLedger(l, u, ts, cfg) {
    const qty = u.qty || 0;
    const outs = (Array.isArray(u.transferOutIds) && u.transferOutIds.length)
      ? (l.usage || []).filter(t => !t.deleted && u.transferOutIds.indexOf(t.id) >= 0)
      : (Array.isArray(u.fromProjectIds) && u.fromProjectIds.length)
        ? (l.usage || []).filter(t => !t.deleted && t.usageType === 'transfer_out' &&
            t.toProjectId === u.projectId && t.productId === u.productId && t.date === u.date)
        : [];
    const backRows = [];
    let remainQty = qty, remainCost = u.cost || 0;
    outs.forEach(t => {
      const q = Math.min(remainQty, t.qty || 0);
      if (q <= 0) return;
      backRows.push({ projectId: t.projectId || '', qty: q, cost: t.cost || 0 });
      remainQty -= q; remainCost -= (t.cost || 0);
    });
    if (remainQty > 0) {
      const fallbackPid = (Array.isArray(u.fromProjectIds) && u.fromProjectIds[0]) || u.projectId || '';
      backRows.push({ projectId: fallbackPid, qty: remainQty, cost: Math.max(0, remainCost) });
    }
    (l.inventory = l.inventory || []);
    if (!restoreStockByAllocs(l, u, ts, cfg, '作废出库回退')) {
      backRows.forEach(row => {
        if (row.qty <= 0) return;
        const uc = row.qty > 0 ? Math.round(row.cost / row.qty) : 0;
        l.inventory.push(Object.assign(baseEntity({}, cfg), {
          productId: u.productId, projectId: row.projectId, purchaseId: '',
          inQty: row.qty, remainQty: row.qty, unitCost: uc,
          inDate: u.date || ts.slice(0, 10), unitFixed: true, note: '作废出库回退'
        }));
      });
    }
    outs.forEach(t => { t.deleted = true; t.updatedAt = ts; t.updatedBy = cfg.deviceId; });
    u.deleted = true; u.updatedAt = ts; u.updatedBy = cfg.deviceId;
    if (u.usageType === 'self_use') {
      // v20.6 留痕流水按 sourceId=usage.id 精确匹配；兼容历史以 productId 为 sourceId 的旧流水
      const rec = (l.records || []).find(r => !r.deleted && r.flowKind === 'self_use' &&
        (r.sourceId === u.id || (r.date === u.date && r.sourceId === u.productId && (r.amount === (u.cost || 0) || r.chargeAmount === (u.cost || 0)))));
      if (rec) { rec.deleted = true; rec.updatedAt = ts; rec.updatedBy = cfg.deviceId; }
    }
  }

  async function pmVoidUsage(id, cfg) {
    const l = await getLedger();
    const u = (l.usage || []).find(x => x.id === id && !x.deleted);
    if (!u) throw new Error('出库记录不存在或已作废');
    voidUsageInLedger(l, u, nowISO(), cfg);
    await saveLedger(l, cfg); await markPending(cfg);
    return { ok: true };
  }

  // 编辑采购单：批次未消耗可改数量/金额并同步库存与流水（v21.6 用改前快照定位流水，按 ID 优先精确更新）
  async function pmEditPurchase(id, patch, cfg) {
    const l = await getLedger();
    const p = (l.purchases || []).find(x => x.id === id && !x.deleted);
    if (!p) throw new Error('采购单不存在');
    const batches = (l.inventory || []).filter(b => !b.deleted && b.purchaseId === id);
    const locked = batches.some(b => (b.inQty || 0) !== (b.remainQty || 0));
    const wantQty = patch.qty != null ? Math.max(0, Number(patch.qty) || 0) : p.qty;
    const wantTotal = patch.total != null ? fen(patch.total) : p.total;
    const moneyChanged = wantQty !== p.qty || wantTotal !== p.total || (patch.freight != null && fen(patch.freight) !== p.freight);
    if (locked && moneyChanged) throw new Error('该批次已被出库/销售消耗，数量与金额锁定（避免库存错乱）。如需整张调整，可先点「作废」（可连同关联出库一起作废）后重新录入');
    const prevSnap = Object.assign({}, p);
    const freight = patch.freight != null ? fen(patch.freight) : p.freight;
    // v21.8 修复：与 pmPurchaseIn 使用同一运费入成本条件，避免关闭后编辑重建 unitCost 扭曲库存成本
    const inCost = wantTotal + (cfg.pmFreightInCost !== false && l.pmConfig && l.pmConfig.freightInCost !== false ? freight : 0);
    const unitCost = wantQty > 0 ? Math.round(inCost / wantQty) : 0;
    Object.assign(p, {
      qty: wantQty, total: wantTotal, freight, unitCost,
      supplier: patch.supplier !== undefined ? String(patch.supplier).trim() : p.supplier,
      date: patch.date || p.date, note: patch.note !== undefined ? String(patch.note).trim() : p.note,
      updatedAt: nowISO(), updatedBy: cfg.deviceId
    });
    if (!locked && batches.length) {
      const ts = nowISO();
      batches.forEach(b => { b.inQty = wantQty; b.remainQty = wantQty; b.unitCost = unitCost; b.inDate = p.date; b.updatedAt = ts; b.updatedBy = cfg.deviceId; });
      // 先按改前快照/ID 定位原流水，再写入新金额（修复原来先改 p.total 再按新金额找旧流水找不到的 bug）
      const recs = findPurchaseRecordsIn(l, prevSnap);
      if (!recs.length) recs.push(...findPurchaseRecordsIn(l, p));
      const uniq = [...new Set(recs.map(r => r.id))].map(rid => recs.find(r => r.id === rid));
      uniq.forEach(rec => {
        rec.amount = wantTotal; rec.sourceId = p.id; rec.sourceType = 'purchase'; rec.flowKind = 'purchase';
        rec.updatedAt = ts; rec.updatedBy = cfg.deviceId;
      });
      // 同步平台余额扣款流水与平台余额（公式自动重算）
      const txns = findPurchaseTxnsIn(l, prevSnap);
      txns.forEach(t => { t.amount = wantTotal; t.sourceId = p.id; t.purchaseId = p.id; t.updatedAt = ts; t.updatedBy = cfg.deviceId; });
      if (txns.length && p.accountId) {
        const acc = (l.prepaid || []).find(a => a.id === p.accountId && !a.deleted);
        if (acc) { acc.balance = pmBalanceOf(l, acc.id); acc.updatedAt = ts; acc.updatedBy = cfg.deviceId; }
      }
    }
    // v21.8 修复：批次已锁定（已被出库/销售）时仍允许改日期，日期变化必须同步到账本流水与平台扣款流水
    if (p.date !== prevSnap.date) {
      const ts = nowISO();
      const recs = findPurchaseRecordsIn(l, prevSnap);
      if (!recs.length) recs.push(...findPurchaseRecordsIn(l, p));
      [...new Set(recs.map(r => r.id))].map(rid => recs.find(r => r.id === rid)).forEach(rec => {
        rec.date = p.date; rec.updatedAt = ts; rec.updatedBy = cfg.deviceId;
      });
      findPurchaseTxnsIn(l, prevSnap).forEach(t => { t.date = p.date; t.updatedAt = ts; t.updatedBy = cfg.deviceId; });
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
      const rec = (l.records || []).find(r => !r.deleted && r.flowKind === 'self_use' &&
        (r.sourceId === u.id || (r.date === u.date && r.sourceId === u.productId && (r.amount === (u.cost || 0) || r.chargeAmount === (u.cost || 0)))));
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
    const l = await getLedger();
    const prev = l.categories || { expense: [], income: [] };
    l.categoryAddedAt = l.categoryAddedAt || {};
    // 只给本次真正新增的分类打时间戳，且保证晚于可能的旧墓碑 → 重新添加能压过删除
    ['expense', 'income'].forEach(type => {
      const before = prev[type] || [], after = (cats && cats[type]) || [];
      after.forEach(n => { if (before.indexOf(n) < 0) l.categoryAddedAt[catKey(type, n)] = catAddStamp(l, type, n); });
    });
    l.categories = cats;
    await saveLedger(l, cfg); await markPending(cfg);
    return l.categories;
  }
  // 删除一个分类。policy: 'keep' 保留历史记录的分类名（仍可按此分类查询）；
  // 'reclassify' 把使用该分类的记录改为「其他」。返回受影响记录数。
  // v21.1：写删除墓碑，让删除能跨设备传播且不被其他设备的旧列表并集复活。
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
    const delAt = catDelStamp(l, type, name);
    l.categories[type] = list.filter(c => c !== name);
    l.categoryTombstones = (l.categoryTombstones || []).filter(t => !(t && t.type === type && t.name === name));
    l.categoryTombstones.push({ type, name, deletedAt: delAt });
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
      'installments', 'rateHistories', 'installmentOverrides', 'salaryRecords', 'salaryTemplates'
    ],
    meta: [
      'displayName', 'categories', 'categoryTombstones', 'categoryAddedAt', 'budgets', 'devices', 'splitPeople', 'feeRate',
      'paymentMethods', 'lastPaymentMethod', 'paymentMethodTombstones', 'paymentMethodAddedAt',
      'catMeta', 'quickAmounts', 'p2pSource', 'goldPrice', 'pmSeeded', 'pmConfig', 'installParams', 'savingsPlan'
    ],
    qzbTopLevels: ['records', 'accounts', 'liabilities', 'loans', 'goldTrades']
  };
  const PART_KEYS = DATA_LAYOUT.arrays;

  // ================= 资产负债 / 分期摊还 API（v19.0）=================
  // 摊还计算委托给纯函数 amort.js（window.Amort）；store 只负责持久化与账本明细联动。
  function _amort() { return global.Amort || (typeof Amort !== 'undefined' ? Amort : null); }

  // v22.0 计算某笔分期贷款的当前月供（元）：按日期利率段/暂停事件优先，否则按利率历史表
  function loanMonthlyPaymentYuan(l, loan) {
    const A = _amort();
    if (!A || !loan) return 0;
    const loanY = Object.assign({}, loan, { principal: (Number(loan.principal) || 0) / 100, defaultMonthlyPayment: (Number(loan.defaultMonthlyPaymentFen) || 0) / 100 });
    let rows = [];
    try {
      if (Array.isArray(loan.rateSegments) && loan.rateSegments.length) {
        rows = A.previewLoan(loanY, loan.rateSegments, loan.suspendEvents || [], {}).rows;
      } else {
        const hist = (l.rateHistories || []).filter(r => !r.deleted && r.loanId === loan.id);
        const ovs = (l.installmentOverrides || []).filter(o => !o.deleted && o.loanId === loan.id);
        rows = A.buildSchedule(loanY, hist, ovs, { rebase: loan.rebase });
      }
    } catch (e) { rows = []; }
    const next = rows.find(r => r.status !== 'paid' && !r.suspend) || rows.find(r => r.status !== 'paid') || rows[0];
    return next ? Math.round((Number(next.payment) || 0) * 100) / 100 : 0;
  }

  // v22.0 分期贷款 → 存钱计划每月固定支出联动（loanId 精确绑定；用户手填金额优先）
  function syncLoanFixedExpense(l, loan, opts) {
    const o = opts || {};
    if (!loan || loan.deleted) return false;
    const plan = Object.assign(defaultSavingsPlan(), l.savingsPlan || {});
    const list = normFixedExpenses(plan.fixedExpenses).slice();
    const pay = loanMonthlyPaymentYuan(l, loan);
    const name = `${(loan.type || '贷款')}·${loan.name}（月供）`;
    const idx = list.findIndex(x => x.loanId === loan.id);
    if (idx >= 0) {
      const cur = list[idx];
      if (cur.manualAmount) {
        if (cur.name !== name) { cur.name = name; l.savingsPlan = Object.assign(plan, { fixedExpenses: list, updatedAt: nowISO() }); return true; }
        return false;
      }
      if (!o.keepAmount && (cur.amount !== pay || cur.name !== name)) {
        cur.amount = pay; cur.name = name; cur.category = '分期还款';
        l.savingsPlan = Object.assign(plan, { fixedExpenses: list, updatedAt: nowISO() });
        return true;
      }
      return false;
    }
    // 保护用户已手工添加的同名/包含贷款名的固定支出：不重复插入、不覆盖手填数据
    const dup = list.find(x => !x.loanId && (x.name === name || (loan.name && x.name.indexOf(loan.name) >= 0)));
    if (dup) return false;
    if (!(pay > 0)) return false;
    list.push({ id: 'fxloan_' + loan.id, loanId: loan.id, name, amount: pay, category: '分期还款' });
    l.savingsPlan = Object.assign(plan, { fixedExpenses: list, updatedAt: nowISO() });
    return true;
  }

  // v22.0 启动时幂等补齐：所有未删除分期的按日期利率段与每月固定支出（不覆盖手填金额/已录数据）
  async function syncAllLoanFixedExpenses(cfg) {
    const l = await getLedger();
    let changed = false;
    (l.installments || []).filter(x => !x.deleted).forEach(loan => {
      if (!Array.isArray(loan.rateSegments) || !loan.rateSegments.length) {
        loan.rateSegments = rateHistoriesToSegments(l, loan);
        changed = true;
      }
      if (loan.includeInSavingsPlan !== false && syncLoanFixedExpense(l, loan)) changed = true;
    });
    if (changed) { await saveLedger(l, cfg); await markPending(cfg); }
    return changed;
  }

  // v22.0 规范化按生效日期利率段 / 暂停还款事件（惰性字段，历史贷款为空数组不影响原口径）
  function normRateSegments(arr) {
    if (!Array.isArray(arr)) return [];
    return arr.filter(s => s && (s.effectiveDate || s.startPeriod != null) && (s.effectiveDate ? /^\d{4}-\d{2}-\d{2}$/.test(String(s.effectiveDate)) : true))
      .map(s => {
        const sp = Number(s.startPeriod) >= 1 ? Math.round(Number(s.startPeriod)) : null;
        const eff = s.effectiveDate ? String(s.effectiveDate) : '';
        const o = { effectiveDate: eff, annualRate: Number(s.annualRate) || 0,
          monthlyPayment: Number(s.monthlyPayment) > 0 ? Math.round(Number(s.monthlyPayment) * 100) / 100 : 0,
          note: String(s.note || '').trim() };
        if (sp != null) o.startPeriod = sp;
        if (s.endPeriod != null && s.endPeriod !== '' && isFinite(Number(s.endPeriod)) && Number(s.endPeriod) >= 1) {
          o.endPeriod = Math.max(sp || 1, Math.round(Number(s.endPeriod)));
        }
        return o;
      })
      .sort((a, b) => (a.startPeriod || 0) - (b.startPeriod || 0) || a.effectiveDate.localeCompare(b.effectiveDate));
  }
  function normSuspendEvents(arr) {
    if (!Array.isArray(arr)) return [];
    return arr.filter(e => e && Number(e.startPeriod) >= 1)
      .map(e => ({
        type: 'SUSPEND',
        startPeriod: Math.max(1, Math.round(Number(e.startPeriod) || 1)),
        endPeriod: Math.max(Math.round(Number(e.startPeriod) || 1), Math.round(Number(e.endPeriod != null ? e.endPeriod : e.startPeriod) || 1)),
        fixedAmount: Number(e.fixedAmount != null ? e.fixedAmount : 0.01),
        ratePolicy: ['FREEZE', 'ACCRUE', 'ARREARS'].indexOf(e.ratePolicy) >= 0 ? e.ratePolicy : 'FREEZE',
        note: String(e.note || '').trim()
      }));
  }
  function rateHistoriesToSegments(l, loan) {
    const A = _amort();
    if (!A) return [];
    return (l.rateHistories || []).filter(r => !r.deleted && r.loanId === loan.id)
      .sort((a, b) => Number(a.startPeriod) - Number(b.startPeriod))
      .map(r => {
        const sp = Math.max(1, Number(r.startPeriod) || 1);
        const o = { effectiveDate: A.addMonths(loan.startDate || nowISO().slice(0, 10), sp - 1), startPeriod: sp,
          annualRate: Number(r.annualRate) || 0,
          monthlyPayment: Number(r.monthlyPayment) > 0 ? Math.round(Number(r.monthlyPayment) * 100) / 100 : 0, note: r.note || '' };
        if (r.endPeriod != null && r.endPeriod !== '' && Number(r.endPeriod) >= 1) o.endPeriod = Math.max(sp, Math.round(Number(r.endPeriod)));
        return o;
      });
  }

  // —— 贷款台账 CRUD ——
  async function addInstallment(input, cfg) {
    const l = await getLedger();
    const principalFen = fen(input.principal);
    const startDate = input.startDate || nowISO().slice(0, 10);
    const ent = Object.assign(baseEntity(input, cfg), {
      name: (input.name || '未命名贷款').trim(),
      type: input.type || '房贷',
      principal: principalFen,                          // 元→分
      startDate: startDate,
      periods: Math.max(1, Math.round(Number(input.periods) || 1)),
      method: input.method === 'equal_principal' ? 'equal_principal' : 'equal_payment',
      policy: input.policy === 'B' ? 'B' : 'A',
      rebase: input.rebase === 'keep_payment' ? 'keep_payment' : 'keep_term',
      liabilityAccountId: input.liabilityAccountId || '',
      payAccountId: input.payAccountId || '',
      note: (input.note || '').trim(),
      // v22.0 扩展字段（元→分，全部惰性，老数据无此字段按 0 处理）
      totalPriceFen: fen(input.totalPrice != null && input.totalPrice !== '' ? input.totalPrice : (principalFen / 100 + (Number(input.downPayment) || 0))),
      downPaymentFen: fen(input.downPayment),
      paidPrincipalFen: fen(input.paidPrincipal),
      paidInterestFen: fen(input.paidInterest),
      paidPeriods: Math.max(0, Math.round(Number(input.paidPeriods) || 0)),
      dayCountBasis: Number(input.dayCountBasis) === 365 ? 365 : 360,
      includeInSavingsPlan: input.includeInSavingsPlan !== false,
      rateSegments: normRateSegments(input.rateSegments),
      suspendEvents: normSuspendEvents(input.suspendEvents),
      lastBillPrincipalFen: fen(input.lastBillPrincipal),
      lastBillInterestFen: fen(input.lastBillInterest),
      lastBillPeriod: Math.max(0, Math.round(Number(input.lastBillPeriod) || 0)),
      defaultMonthlyPaymentFen: fen(input.defaultMonthlyPayment), // v22.4 默认月供成本（元→分）
      // v24.0 多模式记账：消费分期 / 现金借款、手续费录入方式与首期还款日
      loanKind: input.loanKind === 'borrow' ? 'borrow' : 'consumption',
      feeMode: input.feeMode || 'rate',
      feeValueFen: fen(input.feeValue),
      firstDueDate: input.firstDueDate || ''
    });
    // v20.1 负债联动：贷款必定对应一个负债科目（余额=本金），随每期本金自动冲减。
    // 用户指定且该负债仍存在 → 直接以它承载本贷款（余额重置为本金）；
    // 否则自动新建并回填 ent.liabilityAccountId。
    let liab = ent.liabilityAccountId ? (l.liabilities || []).find(a => a.id === ent.liabilityAccountId && !a.deleted) : null;
    if (liab) {
      liab.balance = principalFen;
      liab.type = 'loan';
      liab.updatedAt = nowISO(); liab.updatedBy = cfg.deviceId;
    } else {
      liab = Object.assign(baseEntity({}, cfg), {
        name: `${ent.type}·${ent.name}（本金）`,
        type: 'loan', balance: principalFen,
        note: '分期贷款自动生成，每期本金自动冲减；对应摊还计划',
        autoFromInstallment: ent.id
      });
      (l.liabilities = l.liabilities || []).push(liab);
      ent.liabilityAccountId = liab.id;
    }
    l.installments.push(ent);
    if (ent.includeInSavingsPlan !== false) syncLoanFixedExpense(l, ent);
    await saveLedger(l, cfg); await markPending(cfg);
    return ent;
  }

  // v20.1 负债联动补齐：为历史贷款（无有效负债科目者）补建负债，余额=本金−已入账本金。
  // 只新建缺失项，不改动用户已有负债科目的余额，避免影响已录入数据。
  async function ensureInstallmentLiabilities(cfg) {
    const l = await getLedger();
    let changed = false;
    (l.installments || []).filter(x => !x.deleted).forEach(loan => {
      const liab = (l.liabilities || []).find(a => a.id === loan.liabilityAccountId && !a.deleted);
      if (liab) return; // 已有有效负债科目 → 用户数据优先，不碰
      const bookedPrincipal = (l.records || []).filter(r => r && !r.deleted && r.sourceType === 'installment' && r.sourceId === loan.id)
        .reduce((s, r) => s + (r.principalPart || 0), 0);
      const remain = Math.max(0, (loan.principal || 0) - bookedPrincipal);
      const ent = Object.assign(baseEntity({}, cfg), {
        name: `${loan.type || '贷款'}·${loan.name}（本金）`,
        type: 'loan', balance: remain,
        note: '分期贷款自动补建，每期本金自动冲减',
        autoFromInstallment: loan.id
      });
      (l.liabilities = l.liabilities || []).push(ent);
      loan.liabilityAccountId = ent.id;
      changed = true;
    });
    if (changed) { await saveLedger(l, cfg); await markPending(cfg); }
    return changed;
  }
  async function updateInstallment(id, patch, cfg) {
    const l = await getLedger();
    const i = (l.installments || []).findIndex(x => x.id === id);
    if (i < 0) throw new Error('贷款不存在');
    const merged = Object.assign({}, l.installments[i], patch, { id, createdAt: l.installments[i].createdAt, updatedAt: nowISO(), updatedBy: cfg.deviceId });
    if (patch.principal !== undefined) merged.principal = fen(patch.principal);
    // v22.0 用户手填的金额字段（元→分）原样覆盖，自动值仅作辅助、绝不覆盖手填
    ['totalPrice', 'downPayment', 'paidPrincipal', 'paidInterest', 'lastBillPrincipal', 'lastBillInterest', 'defaultMonthlyPayment'].forEach(k => {
      if (patch[k] !== undefined) merged[k + 'Fen'] = fen(patch[k]);
    });
    if (patch.paidPeriods !== undefined) merged.paidPeriods = Math.max(0, Math.round(Number(patch.paidPeriods) || 0));
    if (patch.lastBillPeriod !== undefined) merged.lastBillPeriod = Math.max(0, Math.round(Number(patch.lastBillPeriod) || 0));
    if (patch.dayCountBasis !== undefined) merged.dayCountBasis = Number(patch.dayCountBasis) === 365 ? 365 : 360;
    if (patch.includeInSavingsPlan !== undefined) merged.includeInSavingsPlan = patch.includeInSavingsPlan !== false;
    if (patch.rateSegments !== undefined) merged.rateSegments = normRateSegments(patch.rateSegments);
    if (patch.suspendEvents !== undefined) merged.suspendEvents = normSuspendEvents(patch.suspendEvents);
    l.installments[i] = merged;
    if (merged.includeInSavingsPlan !== false) syncLoanFixedExpense(l, merged);
    else {
      const plan = Object.assign(defaultSavingsPlan(), l.savingsPlan || {});
      const list = normFixedExpenses(plan.fixedExpenses).filter(x => x.loanId !== id);
      if (list.length !== (plan.fixedExpenses || []).length) l.savingsPlan = Object.assign(plan, { fixedExpenses: list, updatedAt: nowISO() });
    }
    await saveLedger(l, cfg); await markPending(cfg);
    return merged;
  }
  // v21.5 删除分期影响预览（纯函数）：列出该分期已生成的还贷款明细、还款账户扣款、自动/原有关联负债科目
  function installmentDeletePreview(l, id) {
    const loan = ((l && l.installments) || []).find(x => x.id === id) || null;
    const recs = ((l && l.records) || []).filter(r => r && !r.deleted && r.sourceId === id &&
      (r.sourceType === 'installment' || r.flowKind === 'installment'));
    const amountFen = recs.filter(r => r.type !== 'income').reduce((s, r) => s + (r.amount || 0), 0);
    const principalFen = recs.reduce((s, r) => s + (r.principalPart || 0), 0);
    const interestFen = recs.reduce((s, r) => s + (r.interestPart || 0), 0);
    const accMap = {};
    recs.filter(r => r.type !== 'income').forEach(r => {
      const aid = r.accountId || (loan && loan.payAccountId) || '';
      if (aid) accMap[aid] = (accMap[aid] || 0) + (r.amount || 0);
    });
    const accounts = Object.keys(accMap).map(aid => {
      const a = (l.accounts || []).find(x => x.id === aid);
      return { id: aid, name: a ? a.name : '原还款账户', refundFen: accMap[aid], exists: !!(a && !a.deleted) };
    });
    const liabilities = (l.liabilities || []).filter(x => !x.deleted &&
      (x.autoFromInstallment === id || (loan && x.id === loan.liabilityAccountId)));
    const autoLiabs = liabilities.filter(x => x.autoFromInstallment === id);
    const sharedLiabs = liabilities.filter(x => x.autoFromInstallment !== id);
    const rateCount = (l.rateHistories || []).filter(r => !r.deleted && r.loanId === id).length;
    const overrideCount = (l.installmentOverrides || []).filter(r => !r.deleted && r.loanId === id).length;
    return {
      loan, recordsCount: recs.length, amountFen, principalFen, interestFen,
      accounts, autoLiabs, sharedLiabs, rateCount, overrideCount,
      refundTotalFen: accounts.filter(a => a.exists).reduce((s, a) => s + a.refundFen, 0),
      hasGenerated: recs.length > 0 || autoLiabs.length > 0 || overrideCount > 0
    };
  }

  // v21.5 deleteInstallment(id, cfg, opts)：
  //   不传 opts（或 removeGenerated:false）→ 保持原行为：仅软删分期/利率段/覆盖，保留已录账本明细。
  //   opts.removeGenerated === true → 连同该分期自动生成的还贷款账本明细一起软删（墓碑同步其他设备）；
  //     opts.restoreAccounts !== false（默认 true）：把当期扣掉的还款账户余额退回；
  //     opts.removeAutoLiability !== false（默认 true）：软删分期自动创建的负债科目（autoFromInstallment===id）；
  //     opts.restoreLiability !== false（默认 true）：对用户原有关联负债科目，把已冲减的本金加回（未删的自动负债同理）。
  async function deleteInstallment(id, cfg, opts) {
    const l = await getLedger();
    const e = (l.installments || []).find(x => x.id === id);
    if (!e) return null;
    const o = opts || {};
    const now = nowISO(), uid = cfg && cfg.deviceId;
    const pv = installmentDeletePreview(l, id);
    const summary = { removedRecords: 0, restoredAccountAmount: 0, removedLiabilities: 0, restoredLiabilityAmount: 0, keptRecords: 0 };

    e.deleted = true; e.updatedAt = now; e.updatedBy = uid;
    // 关联利率/状态覆盖一并软删
    (l.rateHistories || []).filter(r => r.loanId === id).forEach(r => { r.deleted = true; r.updatedAt = now; r.updatedBy = uid; });
    (l.installmentOverrides || []).filter(r => r.loanId === id).forEach(r => { r.deleted = true; r.updatedAt = now; r.updatedBy = uid; });

    if (o.removeGenerated) {
      const restoreAcc = o.restoreAccounts !== false;
      const restoreLiab = o.restoreLiability !== false;
      const rmAutoLiab = o.removeAutoLiability !== false;
      (l.records || []).forEach(r => {
        if (!r || r.deleted || r.sourceId !== id || (r.sourceType !== 'installment' && r.flowKind !== 'installment')) return;
        if (restoreAcc && r.type !== 'income') {
          const aid = r.accountId || e.payAccountId;
          const acc = aid ? (l.accounts || []).find(a => a.id === aid && !a.deleted) : null;
          if (acc) { acc.balance = (acc.balance || 0) + (r.amount || 0); acc.updatedAt = now; acc.updatedBy = uid; summary.restoredAccountAmount += (r.amount || 0); }
        }
        r.deleted = true; r.updatedAt = now; r.updatedBy = uid;
        summary.removedRecords++;
      });
      // 自动创建的负债科目：整个删除则无需恢复余额；选择保留则恢复已冲减本金
      (l.liabilities || []).forEach(li => {
        if (li.deleted) return;
        const isAuto = li.autoFromInstallment === id;
        const isLinked = li.id === e.liabilityAccountId;
        if (!isAuto && !isLinked) return;
        if (isAuto && rmAutoLiab) {
          li.deleted = true; li.updatedAt = now; li.updatedBy = uid; summary.removedLiabilities++;
        } else if (restoreLiab) {
          li.balance = (li.balance || 0) + pv.principalFen;
          li.updatedAt = now; li.updatedBy = uid; summary.restoredLiabilityAmount += pv.principalFen;
        }
      });
    } else {
      summary.keptRecords = pv.recordsCount;
    }
    // v22.0 清理该分期自动计入的每月固定支出；用户手动改过金额的转为独立固定支出保留
    const plan = Object.assign(defaultSavingsPlan(), l.savingsPlan || {});
    const fx = normFixedExpenses(plan.fixedExpenses);
    const fx2 = fx.map(x => {
      if (x.loanId !== id) return x;
      if (x.manualAmount) { const c = Object.assign({}, x); delete c.loanId; delete c.manualAmount; return c; }
      return null;
    }).filter(Boolean);
    if (JSON.stringify(fx2) !== JSON.stringify(fx)) l.savingsPlan = Object.assign(plan, { fixedExpenses: fx2, updatedAt: now });
    await saveLedger(l, cfg); await markPending(cfg);
    return summary;
  }
  async function setRateHistory(loanId, segments, cfg) {
    const l = await getLedger();
    // 整笔替换该贷款的利率段（软删旧的，写新的）
    (l.rateHistories || []).filter(r => r.loanId === loanId).forEach(r => { r.deleted = true; r.updatedAt = nowISO(); r.updatedBy = cfg.deviceId; });
    segments.forEach(s => {
      const sp = Math.max(1, Math.round(Number(s.startPeriod) || 1));
      const rec = Object.assign(baseEntity({}, cfg), {
        loanId, startPeriod: sp,
        annualRate: Number(s.annualRate) || 0,
        monthlyPayment: Number(s.monthlyPayment) > 0 ? Math.round(Number(s.monthlyPayment) * 100) / 100 : 0,
        note: (s.note || '').trim()
      });
      if (s.endPeriod != null && s.endPeriod !== '' && isFinite(Number(s.endPeriod)) && Number(s.endPeriod) >= 1) {
        rec.endPeriod = Math.max(sp, Math.round(Number(s.endPeriod)));
      }
      l.rateHistories.push(rec);
    });
    // v22.0 同步按生效日期利率段并重算自动计入存钱计划的月供固定支出
    const loan = (l.installments || []).find(x => x.id === loanId && !x.deleted);
    if (loan) {
      loan.rateSegments = rateHistoriesToSegments(l, loan);
      if (loan.includeInSavingsPlan !== false) syncLoanFixedExpense(l, loan);
    }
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
  // 清除某一期的手填覆盖（恢复自动计算），写墓碑跨设备同步
  async function clearInstallmentOverride(loanId, period, cfg) {
    const l = await getLedger();
    const ov = (l.installmentOverrides || []).find(o => o.loanId === loanId && Number(o.period) === Number(period) && !o.deleted);
    if (ov) { ov.deleted = true; ov.updatedAt = nowISO(); ov.updatedBy = cfg.deviceId; }
    await saveLedger(l, cfg); await markPending(cfg);
    return !!ov;
  }
  // 清除某期之后（不含该期）的全部手填覆盖，让后续各期按新的余额自动重算，写墓碑跨设备同步
  async function clearInstallmentOverridesAfter(loanId, period, cfg) {
    const l = await getLedger();
    const after = Number(period);
    let count = 0;
    for (const ov of (l.installmentOverrides || [])) {
      if (ov.loanId === loanId && !ov.deleted && Number(ov.period) > after) {
        ov.deleted = true; ov.updatedAt = nowISO(); ov.updatedBy = cfg.deviceId; count++;
      }
    }
    await saveLedger(l, cfg); await markPending(cfg);
    return count;
  }

  // —— 账本参数（规格5.2 参数表）——惰性合并默认值，写 meta 走统一同步通道
  async function setInstallParams(patch, cfg) {
    const l = await getLedger();
    l.installParams = Object.assign(defaultInstallParams(), l.installParams || {}, patch || {});
    await saveLedger(l, cfg); await markPending(cfg);
    return l.installParams;
  }

  // ================= v21.3 薪资独立记录（每月金额不同 + 组成明细 + 补税/退税）=================
  // 金额单位：元（与 savingsPlan 一致；区别于 records 的「分」）。独立保存，不自动生成账本明细，零改动已录入数据。
  // 明细 dir：plus=应发（基本工资/绩效/补贴等）、minus=扣缴（社保/公积金/个税等）、
  //          tax_refund=退税（加回实发）、tax_back=补税（扣减实发）。
  const SALARY_DIRS = ['plus', 'minus', 'tax_refund', 'tax_back'];
  const SALARY_ITEM_TEMPLATES = [
    { name: '基本工资', amount: 0, dir: 'plus' }, { name: '绩效奖金', amount: 0, dir: 'plus' },
    { name: '补贴', amount: 0, dir: 'plus' }, { name: '加班费', amount: 0, dir: 'plus' },
    { name: '社保', amount: 0, dir: 'minus' }, { name: '公积金', amount: 0, dir: 'minus' },
    { name: '个税', amount: 0, dir: 'minus' }, { name: '补税', amount: 0, dir: 'tax_back' },
    { name: '退税', amount: 0, dir: 'tax_refund' }, { name: '其他扣款', amount: 0, dir: 'minus' }
  ];
  const SALARY_DIR_NAMES = { plus: '应发', minus: '扣缴', tax_refund: '退税', tax_back: '补税' };
  function normSalaryItems(items) {
    if (!Array.isArray(items)) return [];
    return items.map(x => ({
      name: String((x && x.name) || '').trim(),
      amount: Math.round(((Number(x && x.amount) || 0) + Number.EPSILON) * 100) / 100,
      dir: SALARY_DIRS.indexOf(x && x.dir) >= 0 ? x.dir : 'plus'
    })).filter(x => x.name || x.amount);
  }
  function salarySummary(rec) {
    const items = normSalaryItems(rec && rec.items);
    const sum = dir => Math.round((items.filter(i => i.dir === dir).reduce((s, i) => s + i.amount, 0) + Number.EPSILON) * 100) / 100;
    const gross = sum('plus'), deduction = sum('minus'), taxRefund = sum('tax_refund'), taxBack = sum('tax_back');
    const net = Math.round((gross - deduction + taxRefund - taxBack + Number.EPSILON) * 100) / 100;
    return { items, gross, deduction, taxRefund, taxBack, taxNet: Math.round((taxRefund - taxBack + Number.EPSILON) * 100) / 100, net };
  }
  // v21.7 总金额自动找平：按实发(net)或应发(gross)口径，把未对应明细的差额自动记入「其他部分」
  const SALARY_OTHER_NAME = '其他部分';
  const _salR2 = n => Math.round((n + Number.EPSILON) * 100) / 100;
  function salaryTotalHasVal(totalAmount) {
    return totalAmount !== '' && totalAmount !== null && totalAmount !== undefined && isFinite(Number(totalAmount));
  }
  function salaryTotalDiff(items, totalAmount, totalMode) {
    const mode = totalMode === 'gross' ? 'gross' : 'net';
    if (!salaryTotalHasVal(totalAmount)) return { hasTotal: false, mode, total: 0, base: 0, diff: 0, dir: 'plus', amount: 0 };
    const total = _salR2(Number(totalAmount));
    // 「其他部分」本身就是找平桶：计算基数时先剔除，保证重复计算/重复保存幂等（绝不把上次补差再累加）
    const keep = normSalaryItems(items).filter(i => i.name !== SALARY_OTHER_NAME);
    const s = salarySummary({ items: keep });
    const base = mode === 'gross' ? s.gross : s.net;
    const diff = _salR2(total - base);
    // 实发口径负差额用「扣缴」冲减实发；应发口径必须用「应发」负金额冲减（minus 只进扣缴，不影响 gross）
    const dir = mode === 'gross' ? 'plus' : (diff < 0 ? 'minus' : 'plus');
    const itemAmount = mode === 'gross' ? diff : Math.abs(diff);
    return { hasTotal: true, mode, total, base, diff, dir, itemAmount, amount: Math.abs(diff) };
  }
  function applySalaryTotal(items, totalAmount, totalMode) {
    const d = salaryTotalDiff(items, totalAmount, totalMode);
    const keep = normSalaryItems(items).filter(i => i.name !== SALARY_OTHER_NAME);
    if (!d.hasTotal) return normSalaryItems(items);
    if (Math.abs(d.diff) >= 0.005) keep.push({ name: SALARY_OTHER_NAME, amount: d.itemAmount, dir: d.dir });
    return normSalaryItems(keep);
  }
  function salaryRecordsOf(l) {
    return ((l && l.salaryRecords) || []).filter(r => !r.deleted)
      .sort((a, b) => String(b.month || '').localeCompare(String(a.month || '')) || String(b.createdAt || '').localeCompare(String(a.createdAt || '')));
  }
  function salaryMonthlyAverages(l, months) {
    const n = Math.max(1, Math.min(24, Number(months) || 6));
    const list = salaryRecordsOf(l);
    const latest = list.length ? salarySummary(list[0]).net : 0;
    const active = list.filter(r => salarySummary(r).net > 0).slice(0, n);
    const avg = active.length ? Math.round((active.reduce((s, r) => s + salarySummary(r).net, 0) / active.length + Number.EPSILON) * 100) / 100 : 0;
    return {
      count: list.length, latest, avg, sampleMonths: active.length, items: list,
      source: active.length > 1 ? `薪资记录（近 ${active.length} 个月实发均）` : (active.length === 1 ? '薪资记录（最近 1 个月实发）' : '')
    };
  }
  async function saveSalaryRecord(input, cfg) {
    const l = await getLedger();
    const p = input || {};
    const month = String(p.month || (p.payDate || '').slice(0, 7) || todayStr().slice(0, 7)).slice(0, 7);
    const totalMode = p.totalMode === 'gross' ? 'gross' : 'net';
    const hasTotal = salaryTotalHasVal(p.totalAmount);
    const items = applySalaryTotal(p.items, hasTotal ? Number(p.totalAmount) : '', totalMode);
    if (!items.length) throw new Error('薪资组成明细不能为空');
    const s = salarySummary({ items });
    const arr = Array.isArray(l.salaryRecords) ? l.salaryRecords.slice() : [];
    const id = p.id || ('sal_' + Date.now().toString(36) + Math.random().toString(36).slice(2, 6));
    const idx = arr.findIndex(x => x.id === id);
    const rec = {
      id, month, payDate: String(p.payDate || ''), items: s.items,
      totalAmount: hasTotal ? _salR2(Number(p.totalAmount)) : null, totalMode: hasTotal ? totalMode : '',
      gross: s.gross, deduction: s.deduction, taxRefund: s.taxRefund, taxBack: s.taxBack, taxNet: s.taxNet, net: s.net,
      note: String(p.note || ''), createdAt: (idx >= 0 && arr[idx].createdAt) || todayStr(),
      updatedAt: nowISO(), updatedBy: cfg && cfg.deviceId, deleted: false
    };
    if (idx >= 0) arr[idx] = rec; else arr.push(rec);
    l.salaryRecords = arr;
    await saveLedger(l, cfg); await markPending(cfg);
    return rec;
  }
  async function deleteSalaryRecord(id, cfg) {
    const l = await getLedger();
    const e = (l.salaryRecords || []).find(x => x.id === id && !x.deleted);
    if (!e) return false;
    e.deleted = true; e.updatedAt = nowISO(); e.updatedBy = cfg && cfg.deviceId;
    await saveLedger(l, cfg); await markPending(cfg);
    return true;
  }

  // ================= v21.4 薪资组成模板（后台自定义保存 / 修改 / 删除，每月一键套用固定组成部分）=================
  // 模板 = 一整套薪资组成明细（名称 + 固定金额 + 类别），自定义模板落库在 salaryTemplates，
  // 内置模板为只读示例；删除均写墓碑，跨设备同步、导出/导入自动覆盖（已登记 DATA_LAYOUT.arrays）。
  const SALARY_BUILTIN_TEMPLATES = [
    { id: 'stpl_basic', name: '标准月薪结构', builtin: true, items: [
      { name: '基本工资', amount: 0, dir: 'plus' }, { name: '绩效奖金', amount: 0, dir: 'plus' },
      { name: '社保', amount: 0, dir: 'minus' }, { name: '公积金', amount: 0, dir: 'minus' },
      { name: '个税', amount: 0, dir: 'minus' }
    ]},
    { id: 'stpl_tax', name: '含补税 / 退税', builtin: true, items: [
      { name: '基本工资', amount: 0, dir: 'plus' }, { name: '社保', amount: 0, dir: 'minus' },
      { name: '公积金', amount: 0, dir: 'minus' }, { name: '个税', amount: 0, dir: 'minus' },
      { name: '补税', amount: 0, dir: 'tax_back' }, { name: '退税', amount: 0, dir: 'tax_refund' }
    ]}
  ];
  function salaryTemplatesOf(l) {
    const arr = (l && l.salaryTemplates) || [];
    const deleted = new Set(arr.filter(t => t.deleted).map(t => t.id));
    const builtin = SALARY_BUILTIN_TEMPLATES.filter(t => !deleted.has(t.id))
      .map(t => ({ id: t.id, name: t.name, builtin: true, items: normSalaryItems(t.items), createdAt: '', updatedAt: '' }));
    const custom = arr.filter(t => !t.deleted).map(t => ({
      id: t.id, name: String(t.name || '未命名模板'), builtin: false,
      items: normSalaryItems(t.items), createdAt: t.createdAt || '', updatedAt: t.updatedAt || ''
    }));
    return builtin.concat(custom);
  }
  async function saveSalaryTemplate(input, cfg) {
    const l = await getLedger();
    const p = input || {};
    const items = normSalaryItems(p.items);
    if (!items.length) throw new Error('模板组成明细不能为空');
    const name = String(p.name || '').trim() || '自定义模板';
    const arr = Array.isArray(l.salaryTemplates) ? l.salaryTemplates.slice() : [];
    const id = p.id || ('stpl_' + Date.now().toString(36) + Math.random().toString(36).slice(2, 6));
    const idx = arr.findIndex(x => x.id === id);
    const rec = {
      id, name, items, builtin: false,
      createdAt: (idx >= 0 && arr[idx].createdAt) || todayStr(),
      updatedAt: nowISO(), updatedBy: cfg && cfg.deviceId, deleted: false
    };
    if (idx >= 0) arr[idx] = rec; else arr.push(rec);
    l.salaryTemplates = arr;
    await saveLedger(l, cfg); await markPending(cfg);
    return rec;
  }
  async function deleteSalaryTemplate(id, cfg) {
    const l = await getLedger();
    const arr = Array.isArray(l.salaryTemplates) ? l.salaryTemplates.slice() : [];
    const idx = arr.findIndex(x => x.id === id);
    if (idx >= 0) {
      if (arr[idx].deleted) return false;
      arr[idx].deleted = true; arr[idx].updatedAt = nowISO(); arr[idx].updatedBy = cfg && cfg.deviceId;
    } else if (SALARY_BUILTIN_TEMPLATES.some(t => t.id === id)) {
      arr.push({ id, deleted: true, updatedAt: nowISO(), updatedBy: cfg && cfg.deviceId });
    } else return false;
    l.salaryTemplates = arr;
    await saveLedger(l, cfg); await markPending(cfg);
    return true;
  }

  // ================= v20.9 存钱计划与薪资规划引擎（纯计算，不落库）=================
  // 设计口径：
  //   1) 目标可用「一年存多少钱」或「想存住薪资的百分之几」两种视角设定，二者自动双向换算；
  //   2) 月薪基数优先级（v21.3）：薪资记录实发月均 > 计划内手动填写 > 账本参数「月税后收入」> 近 3~6 个有收入月份的实际月均；
  //   3) 分配比例以经典 50/30/20 为基线，随目标存钱率自适应（储蓄率越高、弹性消费越先压缩），
  //      三类百分比之和恒等于 100%；目标存钱率 > 70% 视为不可持续，给出 80% 上限与分期/增收方案；
  //   4) 结合当前实际收支与分类，给出达成诊断、可执行削减建议与分步骤后续方案。
  async function setSavingsPlan(patch, cfg) {
    const l = await getLedger();
    const p = patch || {};
    const base = Object.assign(defaultSavingsPlan(), l.savingsPlan || {});
    if (Array.isArray(p.fixedExpenses)) {
      // v22.0 用户手动改动分期联动固定支出的金额 → 标记 manualAmount，后续以手填为准
      const prev = normFixedExpenses(base.fixedExpenses);
      const incoming = p.fixedExpenses.map(x => {
        const old = prev.find(o => o.id === x.id);
        if (old && old.loanId && Number(x.amount) !== Number(old.amount)) return Object.assign({}, x, { manualAmount: true });
        return x;
      });
      base.fixedExpenses = normFixedExpenses(incoming);
    }
    if ('createdAt' in p) base.createdAt = String(p.createdAt || '');
    l.savingsPlan = Object.assign(base, p, { fixedExpenses: base.fixedExpenses, updatedAt: nowISO() });
    if (!l.savingsPlan.createdAt) {
      const d = new Date();
      l.savingsPlan.createdAt = d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0');
    }
    await saveLedger(l, cfg); await markPending(cfg);
    return l.savingsPlan;
  }

  // v21.2 固定支出项规范化（金额单位：元）
  function normFixedExpenses(list) {
    const r2 = x => Math.round(((Number(x) || 0) + Number.EPSILON) * 100) / 100;
    if (!Array.isArray(list)) return [];
    return list.map((x, i) => {
      const o = {
        id: String((x && x.id) || ('fx' + Date.now().toString(36) + i)),
        name: String((x && x.name) || '').trim() || '未命名固定支出',
        amount: r2(Math.max(0, Number(x && x.amount) || 0)),
        category: String((x && x.category) || '').trim()
      };
      // v22.0 分期贷款自动联动标记：loanId 精确绑定，manualAmount 表示用户手动改过金额（以手填为准）
      if (x && x.loanId) o.loanId = String(x.loanId);
      if (x && x.manualAmount) o.manualAmount = true;
      return o;
    }).filter(x => x.amount > 0);
  }

  // 固定支出项 → 某月分类实际支出匹配（优先指定分类，其次同名分类，最后关键词；每个分类只认领一次）
  function matchFixedActual(fx, catMap, used) {
    const r2 = x => Math.round(((Number(x) || 0) + Number.EPSILON) * 100) / 100;
    const keys = Object.keys(catMap || {});
    const take = k => {
      if (used && used.has(k)) return 0;
      if (used) used.add(k);
      return r2(catMap[k]);
    };
    const name = String((fx && fx.name) || '').trim();
    if (fx.category && catMap[fx.category] != null) return take(fx.category);
    if (name && catMap[name] != null) return take(name);
    const hits = keys.filter(k => name && (k.indexOf(name) >= 0 || (name.length >= 3 && name.indexOf(k) >= 0)));
    if (hits.length) return r2(hits.reduce((s, k) => s + take(k), 0));
    return 0;
  }

  function computeSavingsPlan(l, opts) {
    const o = opts || {};
    const r2 = x => Math.round(((Number(x) || 0) + Number.EPSILON) * 100) / 100;
    const clamp = (x, a, b) => Math.min(b, Math.max(a, x));
    const plan = Object.assign(defaultSavingsPlan(), (l && l.savingsPlan) || {});
    const fixedItems = normFixedExpenses(plan.fixedExpenses);
    const fixedTotal = r2(fixedItems.reduce((s, x) => s + x.amount, 0));
    const mode = plan.mode === 'percent' ? 'percent' : 'amount';
    const emergencyMonths = clamp(Math.round(Number(plan.emergencyMonths) || 3), 1, 12);
    const recs = ((l && l.records) || []).filter(r => !r.deleted);
    const eff = r => recEffFen(r) / 100; // records 金额单位为分，noCharge 留痕不计
    const yuan = x => '¥' + r2(x).toFixed(2).replace(/\.00$/, '');

    // —— 月薪基数（v21.3：存款计划直接调用已保存的薪资记录实发月均）——
    let income = 0, incomeSource = '', sampleMonths = 0;
    const salaryInfo = salaryMonthlyAverages(l, 6);
    const manualMode = plan.incomeMode === 'manual';
    if (!manualMode && salaryInfo.avg > 0) {
      income = salaryInfo.avg; incomeSource = salaryInfo.source; sampleMonths = salaryInfo.sampleMonths;
    } else if (r2(plan.monthlyIncome) > 0) {
      income = r2(plan.monthlyIncome); incomeSource = '计划内手动填写的月税后薪资';
    } else if (salaryInfo.avg > 0) {
      income = salaryInfo.avg; incomeSource = salaryInfo.source; sampleMonths = salaryInfo.sampleMonths;
    }
    if (!(income > 0)) {
      const pInc = r2((l && l.installParams && l.installParams.monthlyIncome) || 0);
      if (pInc > 0) { income = pInc; incomeSource = '账本参数「月税后收入」'; }
    }
    if (!(income > 0)) {
      // 取近 6 个自然月中有收入记录的月份平均（不把空月拉低）
      const now = new Date();
      const buckets = {};
      recs.filter(r => r.type === 'income').forEach(r => {
        const mk = (r.date || '').slice(0, 7);
        if (!mk) return;
        buckets[mk] = (buckets[mk] || 0) + eff(r);
      });
      const keys = Object.keys(buckets).sort().slice(-6);
      const active = keys.filter(k => buckets[k] > 0);
      if (active.length) {
        income = r2(active.reduce((s, k) => s + buckets[k], 0) / active.length);
        sampleMonths = active.length;
        incomeSource = `近 ${active.length} 个有收入月份的实际月均（自动估算）`;
      }
    }
    if (!(income > 0)) incomeSource = '未设置（请填写月税后薪资，或先记一笔收入）';

    // —— 目标双向换算：年薪金额 ⇄ 存钱百分比 ——
    const annualGross = r2(income * 12);
    let annualTarget = r2(plan.annualTarget);
    let savePercent = r2(plan.savePercent);
    if (mode === 'percent') {
      annualTarget = annualGross > 0 ? r2(annualGross * clamp(savePercent, 0, 100) / 100) : 0;
    } else if (annualGross > 0 && annualTarget > 0) {
      savePercent = r2(annualTarget / annualGross * 100);
    } else if (annualGross > 0 && savePercent > 0 && annualTarget <= 0) {
      annualTarget = r2(annualGross * clamp(savePercent, 0, 100) / 100);
    }
    const targetSet = annualTarget > 0 || savePercent > 0;
    const monthlySave = r2(annualTarget / 12);
    const targetSavePct = annualGross > 0 ? clamp(monthlySave / income * 100, 0, 100) : 0;

    // —— 百分比金额划分（50/30/20 自适应，三者合计 = 收入；v21.2 自定义固定支出优先占位）——
    const sPct = targetSavePct;
    let necessaryPct, flexPct, effSavePct, overStretched = false;
    if (sPct <= 40) { necessaryPct = 50; flexPct = 50 - sPct; effSavePct = sPct; }
    else if (sPct <= 70) { necessaryPct = 100 - sPct - 10; flexPct = 10; effSavePct = sPct; }
    else { necessaryPct = 15; flexPct = 5; effSavePct = 80; overStretched = true; }
    let effSaveAmount = r2(income * effSavePct / 100);
    let necessaryAmount = r2(income * necessaryPct / 100);
    let flexAmount = r2(income * flexPct / 100);
    let fixedSqueeze = 0;
    // 固定支出属于「必要支出」的明细：先由必要支出额度覆盖，不够再压缩弹性消费，仍不够则挤占储蓄
    if (fixedTotal > 0 && income > 0) {
      const spendable = r2(income - effSaveAmount);
      if (fixedTotal > necessaryAmount) {
        necessaryAmount = fixedTotal;
        flexAmount = r2(Math.max(0, spendable - fixedTotal));
        if (fixedTotal > spendable) {
          fixedSqueeze = r2(fixedTotal - spendable);
          effSaveAmount = r2(Math.max(0, income - fixedTotal));
          necessaryAmount = r2(Math.min(fixedTotal, income));
          flexAmount = 0;
        }
      }
      necessaryPct = r2(necessaryAmount / income * 100);
      flexPct = r2(flexAmount / income * 100);
      effSavePct = r2(effSaveAmount / income * 100);
    }

    // 应急金：现金类科目余额与「应急月数 × 必要支出」的差额，从储蓄里优先拨备
    const cashNow = r2(((l && l.accounts) || []).filter(a => !a.deleted &&
      (a.type === 'cash' || a.type === 'savings' || /现金|活期|余额|储蓄|备用/.test(a.name || '')))
      .reduce((s, a) => s + (a.balance || 0), 0) / 100);
    const emergencyTarget = r2(necessaryAmount * emergencyMonths);
    const emergencyGap = r2(Math.max(0, emergencyTarget - cashNow));
    const emergencyMonthly = emergencyGap > 0 ? r2(Math.min(effSaveAmount * 0.2, emergencyGap / 6)) : 0;
    const longTermMonthly = r2(Math.max(0, effSaveAmount - emergencyMonthly));

    const allocation = [
      { key: 'save', name: '强制储蓄 / 投资', pct: effSavePct, amount: effSaveAmount, color: '#16a34a',
        desc: overStretched ? '目标超 70%，暂按可持续上限 80% 规划（含应急拨备）' :
          (fixedSqueeze > 0 ? `固定支出 ${yuan(fixedTotal)} 已挤占储蓄空间 ${yuan(fixedSqueeze)}，实际可存降至 ${yuan(effSaveAmount)}` : '发薪日先存后花，含应急金拨备') },
      { key: 'necessary', name: '必要支出（居住·餐饮·交通·水电）', pct: necessaryPct, amount: necessaryAmount, color: '#4f46e5',
        desc: fixedTotal > 0 ? `含已设 ${fixedItems.length} 项固定支出合计 ${yuan(fixedTotal)}，其余 ${yuan(Math.max(0, necessaryAmount - fixedTotal))} 供刚性生活开销` : '刚性生活成本上限，优先保障' },
      { key: 'flex', name: '弹性消费（购物·娱乐·社交）', pct: flexPct, amount: flexAmount, color: '#f59e0b',
        desc: `日均约 ${yuan(flexAmount / 30)}，可自由调节` }
    ];

    // —— 实际收支对比（本月/所选月由 opts 显式传入，0 也算明确值）——
    let actualIncome = r2(o.actualIncome), actualExpense = r2(o.actualExpense);
    if (o.actualIncome === undefined && o.actualExpense === undefined) {
      const now = new Date();
      const months = [];
      for (let i = 0; i < 3; i++) {
        const d = new Date(now.getFullYear(), now.getMonth() - i, 1);
        months.push(`${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`);
      }
      const mInc = {}, mExp = {};
      recs.forEach(r => {
        const mk = (r.date || '').slice(0, 7);
        if (months.indexOf(mk) < 0) return;
        if (r.type === 'income') mInc[mk] = (mInc[mk] || 0) + eff(r);
        else if (r.type === 'expense') mExp[mk] = (mExp[mk] || 0) + eff(r);
      });
      // v21.8：月度实际收入同样纳入薪资记录实发（替代同月账本工资类收入，防重复）
      months.forEach(mk => {
        const si = salaryMonthIncome(l, mk);
        if (si.hasSalary) mInc[mk] = r2((mInc[mk] || 0) + si.salNet - si.ledgerWage);
      });
      const n = new Set([...Object.keys(mInc), ...Object.keys(mExp)].filter(k => mInc[k] > 0 || mExp[k] > 0)).size || 1;
      actualIncome = r2(Object.values(mInc).reduce((s, x) => s + x, 0) / n);
      actualExpense = r2(Object.values(mExp).reduce((s, x) => s + x, 0) / n);
    }
    const byCat = o.byCat || (() => {
      const m = {};
      recs.filter(r => r.type === 'expense').forEach(r => { m[r.category || '其他'] = (m[r.category || '其他'] || 0) + eff(r); });
      return Object.entries(m).map(([name, amount]) => ({ name, amount: r2(amount) })).sort((a, b) => b.amount - a.amount);
    })();
    const topCats = (Array.isArray(byCat) ? byCat : Object.entries(byCat).map(([name, amount]) => ({ name, amount })))
      .map(c => ({ name: c.name, amount: r2(c.amount || 0) })).sort((a, b) => b.amount - a.amount);
    const actualMonthlySave = r2(actualIncome - actualExpense);
    const actualSaveRate = actualIncome > 0 ? r2(actualMonthlySave / actualIncome * 100) : 0;
    const gap = r2(monthlySave - actualMonthlySave);
    const spendCap = r2(necessaryAmount + flexAmount);
    const spendOver = r2(Math.max(0, actualExpense - spendCap));
    const achievePct = monthlySave > 0 ? r2(actualMonthlySave / monthlySave * 100) : 0;
    const status = !targetSet ? 'none' : overStretched ? 'infeasible' :
      gap <= 0 ? 'ontrack' : gap <= monthlySave * 0.1 ? 'close' : 'behind';

    // —— 可执行建议 ——
    const advice = [];
    const add = (kind, ico, text) => advice.push({ kind, ico, text });
    if (!(income > 0)) {
      add('warn', '💵', '先到分析页填写「月税后薪资」，或记下收入，才能按薪资生成百分比金额划分。');
    }
    if (!targetSet) {
      add('warn', '🎯', `按经典 50/30/20 给出建议：储蓄 ${yuan(effSaveAmount)}、必要支出 ${yuan(necessaryAmount)}、弹性消费 ${yuan(flexAmount)}。设定一年存钱金额或存钱百分比后，会自动改为按目标分配。`);
    } else if (overStretched) {
      add('warn', '🚨', `目标存钱率 ${r2(sPct)}% 超过 70%，几乎不留生活空间，难以长期坚持。建议先按 80% 上限（每月 ${yuan(effSaveAmount)}）执行，差额 ${yuan(monthlySave - effSaveAmount)} 通过增收或把达成周期延长至 ${Math.ceil(annualTarget / Math.max(1, effSaveAmount))} 个月来补齐。`);
    }
    if (targetSet && income > 0) {
      if (status === 'ontrack') add('good', '✅', `按当前收支，每月可结余 ${yuan(actualMonthlySave)}（存钱率 ${r2(actualSaveRate)}%），已达成每月需存 ${yuan(monthlySave)} 的目标，全年可存 ${yuan(Math.max(annualTarget, actualMonthlySave * 12))}。`);
      else if (status === 'close') add('warn', '🟡', `距离每月存 ${yuan(monthlySave)} 仅差 ${yuan(gap)}（达成 ${Math.round(achievePct)}%），稍微收紧弹性消费即可达标。`);
      else add('warn', '⚠️', `每月需存 ${yuan(monthlySave)}，按当前实际结余 ${yuan(actualMonthlySave)} 还差 ${yuan(gap)}（达成 ${Math.round(achievePct)}%），需要调整支出或增加收入。`);
    }
    if (actualExpense > 0 && income > 0) {
      if (spendOver > 0) {
        const cutNames = topCats.slice(0, 2).map(c => `「${c.name}」`).join('、') || '大额支出';
        add('warn', '✂️', `建议月支出上限 ${yuan(spendCap)}（必要 ${yuan(necessaryAmount)}＋弹性 ${yuan(flexAmount)}），当前月均支出超 ${yuan(spendOver)}。优先从 ${cutNames} 合计压缩 ${yuan(spendOver)}，即可腾出目标月存。`);
      } else if (actualExpense > necessaryAmount) {
        add('good', '🛍️', `月均支出 ${yuan(actualExpense)} 在预算上限 ${yuan(spendCap)} 内，但已超过必要支出 ${yuan(necessaryAmount)}，弹性消费 ${yuan(actualExpense - necessaryAmount)} 仍有优化空间。`);
      } else {
        add('good', '🧾', `月均支出 ${yuan(actualExpense)} 控制在必要支出 ${yuan(necessaryAmount)} 以内，节流表现优秀。`);
      }
      if (gap > flexAmount && flexAmount > 0) {
        add('warn', '📈', `仅靠压缩弹性消费（每月最多 ${yuan(flexAmount)}）还填不平 ${yuan(gap)} 的缺口，建议每月增收 ${yuan(gap - flexAmount)}，或把 ${yuan(annualTarget)} 的年目标分摊到 ${Math.ceil(annualTarget / Math.max(1, actualMonthlySave))} 个月完成。`);
      }
    }
    if (fixedTotal > 0) {
      if (fixedSqueeze > 0) add('warn', '🧱', `已设 ${fixedItems.length} 项固定支出合计 ${yuan(fixedTotal)}，已超出可花额度并挤占储蓄 ${yuan(fixedSqueeze)}，实际每月最多只能存 ${yuan(effSaveAmount)}；建议下调固定支出或提高月收入。`);
      else add('info', '🧱', `固定支出 ${fixedItems.length} 项合计 ${yuan(fixedTotal)}（占收入 ${income > 0 ? r2(fixedTotal / income * 100) : 0}%），已优先计入必要支出；其余必要支出额度 ${yuan(Math.max(0, necessaryAmount - fixedTotal))}、弹性消费 ${yuan(flexAmount)}。`);
    }
    if (emergencyGap > 0) {
      add('info', '🛟', `应急备用金建议备足 ${emergencyMonths} 个月必要支出（${yuan(emergencyTarget)}），当前现金类约 ${yuan(cashNow)}，还差 ${yuan(emergencyGap)}；每月先从储蓄拨 ${yuan(emergencyMonthly)}，其余 ${yuan(longTermMonthly)} 用于长期储蓄/投资。`);
    } else if (emergencyTarget > 0) {
      add('good', '🛟', `应急备用金已达 ${emergencyMonths} 个月必要支出（${yuan(emergencyTarget)}），储蓄可全额转入长期目标。`);
    }

    // —— 后续方案（分步骤、带具体金额）——
    const steps = [];
    if (income > 0) {
      steps.push(`发薪日第一时间把 ${yuan(monthlySave)} 自动转入独立储蓄账户（先存后花），剩余 ${yuan(Math.max(0, income - monthlySave))} 再安排当月开支。`);
      if (fixedTotal > 0) steps.push(`固定支出 ${fixedItems.map(f => `${f.name} ${yuan(f.amount)}`).join('、')} 合计 ${yuan(fixedTotal)} 优先预留，月末在「超支 / 合理」页逐项核对实际与预算。`);
      steps.push(`必要支出封顶 ${yuan(necessaryAmount)}，弹性消费封顶 ${yuan(flexAmount)}（日均约 ${yuan(flexAmount / 30)}）；大额非必要消费前先核对当月剩余额度。`);
      if (spendOver > 0) steps.push(`本月先从 ${topCats.slice(0, 2).map(c => `「${c.name}」`).join('、') || '最大支出分类'} 压缩 ${yuan(spendOver)}，把月均支出降到 ${yuan(spendCap)} 以内。`);
      steps.push(`每月末用「分析」核对一次存钱达成率；连续 3 个月达标后，可把年目标上调 10% 或将多出的结余转入投资。`);
      if (emergencyGap > 0) steps.push(`先攒够 ${emergencyMonths} 个月必要支出 ${yuan(emergencyTarget)} 作应急金（每月拨 ${yuan(emergencyMonthly)}），补足后把这笔拨备并入长期储蓄。`);
      if (gap > flexAmount && flexAmount > 0) steps.push(`若支出已无压缩空间，优先提升月收入 ${yuan(gap - flexAmount)}，或与当前节奏匹配把目标周期延长至 ${Math.ceil(annualTarget / Math.max(1, actualMonthlySave))} 个月。`);
    } else {
      steps.push('先在分析页填写月税后薪资，或记下第一笔收入，再设定一年存钱金额或存钱百分比。');
    }

    // —— v21.2：创建计划后的每月记录 + 本月自动核对（纯汇总历史记录，不改动任何账本数据）——
    const checkMonth = o.month || (() => { const d = new Date(); return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0'); })();
    const monthlyRecords = savingsMonthlyRecords(l, plan, { monthlySave, upTo: checkMonth, limit: 36 });
    const monthCheck = savingsMonthCheck(l, plan, {
      month: checkMonth, monthlySave, necessaryAmount, flexAmount,
      spendCap, monthlyRecords, allocation
    });

    return {
      income, incomeSource, sampleMonths, incomeMode: manualMode ? 'manual' : 'salary',
      salaryAvg: salaryInfo.avg, salaryLatest: salaryInfo.latest, salaryCount: salaryInfo.count,
      salaryItems: salaryInfo.items,
      annualGross, annualTarget, savePercent, mode,
      monthlySave, targetSavePct, targetSet, overStretched,
      necessaryPct, flexPct, effSavePct, necessaryAmount, flexAmount, effSaveAmount,
      fixedItems, fixedTotal, fixedSqueeze, createdAt: plan.createdAt || '',
      emergencyMonths, cashNow, emergencyTarget, emergencyGap, emergencyMonthly, longTermMonthly,
      allocation, actualIncome, actualExpense, actualMonthlySave, actualSaveRate,
      gap, spendCap, spendOver, achievePct, status, topCats, advice, steps,
      checkMonth, monthlyRecords, monthCheck
    };
  }

  // v21.8 薪资记录纳入月度收入（不写账本流水、不破坏已录入数据）：
  // 某月有薪资记录时，用其「实发」替代该月账本里的工资类收入（分类含工资/薪资/薪酬），
  // 其余账本收入（兼职/奖金等）照常相加；无薪资记录的月份完全沿用账本原口径。
  const SALARY_WAGE_RE = /工资|薪资|薪酬/;
  function salaryMonthIncome(l, mk) {
    const r2 = x => Math.round(((Number(x) || 0) + Number.EPSILON) * 100) / 100;
    const sRecs = ((l && l.salaryRecords) || []).filter(r => !r.deleted && String(r.month || '') === mk);
    const salNet = r2(sRecs.reduce((s, r) => s + (salarySummary(r).net || 0), 0));
    const wageFen = ((l && l.records) || []).filter(r => !r.deleted && r.type === 'income' &&
      (r.date || '').slice(0, 7) === mk && SALARY_WAGE_RE.test(r.category || ''))
      .reduce((s, r) => s + recEffFen(r), 0);
    return { hasSalary: sRecs.length > 0, salaryCount: sRecs.length, salNet, ledgerWage: r2(wageFen / 100) };
  }
  // v21.2 每月记录：按自然月汇总账本真实收入/支出 + 薪资记录实发，自动套用存钱计划目标与固定支出（不改历史数据）
  function savingsMonthlyRecords(l, planInput, opts) {
    const o = opts || {};
    const r2 = x => Math.round(((Number(x) || 0) + Number.EPSILON) * 100) / 100;
    const plan = Object.assign(defaultSavingsPlan(), (l && l.savingsPlan) || {}, planInput || {});
    const fixed = normFixedExpenses(plan.fixedExpenses);
    const recs = ((l && l.records) || []).filter(r => !r.deleted);
    const eff = r => recEffFen(r) / 100;
    const buckets = {};
    recs.forEach(r => {
      const mk = (r.date || '').slice(0, 7);
      if (!/^\d{4}-\d{2}$/.test(mk)) return;
      const b = buckets[mk] || (buckets[mk] = { income: 0, expense: 0, byCat: {}, count: 0 });
      const v = eff(r);
      b.count++;
      if (r.type === 'income') b.income += v;
      else if (r.type === 'expense') { b.expense += v; const c = r.category || '其他'; b.byCat[c] = (b.byCat[c] || 0) + v; }
    });
    // 默认汇总全部有记录的月份（便于回溯历史各月超支/合理）；仅显式 sinceCreate 时从创建月算起
    const startMk = o.sinceCreate ? String(plan.createdAt || '').slice(0, 7) : '';
    const target = r2(o.monthlySave);
    // v21.8：把只记了薪资、账本暂无流水的月份也纳入月度列表（收入=薪资实发）
    const salaryMonths = ((l && l.salaryRecords) || []).filter(r => !r.deleted).map(r => String(r.month || '').slice(0, 7));
    let keys = Array.from(new Set([...Object.keys(buckets), ...salaryMonths]))
      .filter(k => /^\d{4}-\d{2}$/.test(k) && (!startMk || k >= startMk) && (!o.upTo || k <= o.upTo)).sort();
    if (o.limit) keys = keys.slice(-o.limit);
    const fixedBudgetByCat = {};
    fixed.forEach(fx => { if (fx.category) fixedBudgetByCat[fx.category] = (fixedBudgetByCat[fx.category] || 0) + fx.amount; });
    return keys.reverse().map(mk => {
      const b = buckets[mk] || { income: 0, expense: 0, byCat: {}, count: 0 };
      const inc = r2(b.income), exp = r2(b.expense);
      const si = salaryMonthIncome(l, mk);
      const otherIncome = r2(b.income - si.ledgerWage);
      const adjIncome = si.hasSalary ? r2(otherIncome + si.salNet) : inc;
      const cats = Object.entries(b.byCat).map(([name, amount]) => ({ name, amount: r2(amount) })).sort((a, b2) => b2.amount - a.amount);
      const reason = expenseReasonableness(cats, { income: Math.round(adjIncome * 100), expense: Math.round(exp * 100) });
      const used = new Set();
      const fixedItems = fixed.map(fx => {
        const actual = matchFixedActual(fx, b.byCat, used);
        const diff = r2(actual - fx.amount);
        return { id: fx.id, name: fx.name, category: fx.category, budget: fx.amount, actual, diff,
          status: actual <= 0 ? 'none' : (diff > fx.amount * 0.02 + 0.01 ? 'over' : 'ok') };
      });
      const catChecks = cats.map(c => {
        const g = reason.groups.find(x => x.categories.some(y => y.name === c.name));
        const cap = fixedBudgetByCat[c.name] != null ? r2(fixedBudgetByCat[c.name]) : null;
        let status = 'ok';
        if (cap != null && c.amount > cap * 1.02 + 0.01) status = 'over';
        else if (g && g.status === 'high') status = 'over';
        else if (g && g.status === 'low') status = 'low';
        return { name: c.name, amount: c.amount, pct: exp > 0 ? r2(c.amount / exp * 100) : 0, cap, status,
          group: g ? g.name : '其他 / 未归类' };
      });
      const adjNet = r2(adjIncome - exp);
      const adjStatus = !target ? 'no_target' : adjNet >= target ? 'ontrack' : adjNet >= target * 0.9 ? 'close' : 'behind';
      return {
        month: mk, income: adjIncome, expense: exp, net: adjNet, actualSave: adjNet, targetSave: target,
        salaryIncome: si.hasSalary ? si.salNet : 0, ledgerWageReplaced: si.hasSalary ? si.ledgerWage : 0,
        achieved: target > 0 && adjNet >= target,
        achievePct: target > 0 ? r2(adjNet / target * 100) : 0,
        status: adjStatus, categories: cats, fixedItems, catChecks,
        overCats: catChecks.filter(c => c.status === 'over'),
        okCats: catChecks.filter(c => c.status === 'ok'),
        reason, count: b.count + si.salaryCount, ledgerCount: b.count
      };
    });
  }

  // v21.2 指定月份的「超支 / 合理」核对：固定支出逐项、计划三项额度、分类逐项
  function savingsMonthCheck(l, planInput, opts) {
    const o = opts || {};
    const r2 = x => Math.round(((Number(x) || 0) + Number.EPSILON) * 100) / 100;
    const yuan = x => '¥' + r2(x).toLocaleString('zh-CN', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
    const plan = Object.assign(defaultSavingsPlan(), (l && l.savingsPlan) || {}, planInput || {});
    const rec = (o.monthlyRecords || []).find(x => x.month === o.month) || null;
    const inc = rec ? rec.income : 0, exp = rec ? rec.expense : 0, net = r2(inc - exp);
    const needBudget = r2(o.necessaryAmount), flexBudget = r2(o.flexAmount), saveBudget = r2(o.monthlySave);
    const fixedItems = rec ? rec.fixedItems : normFixedExpenses(plan.fixedExpenses).map(fx => ({
      id: fx.id, name: fx.name, category: fx.category, budget: fx.amount, actual: 0, diff: -fx.amount, status: 'none'
    }));
    const groups = rec && rec.reason ? rec.reason.groups : expenseReasonableness(rec ? rec.categories : [], { income: Math.round(inc * 100), expense: Math.round(exp * 100) }).groups;
    const needKeys = ['debt', 'housing', 'living'];
    const actualNeed = r2(groups.filter(g => needKeys.indexOf(g.key) >= 0).reduce((s, g) => s + g.amount / 100, 0));
    const actualFlex = r2(groups.filter(g => needKeys.indexOf(g.key) < 0).reduce((s, g) => s + g.amount / 100, 0));
    const mkItem = (key, name, budget, actual, isSave) => {
      const diff = r2(actual - budget);
      const status = isSave
        ? (budget <= 0 ? 'none' : (diff >= -0.01 ? 'ok' : 'short'))
        : (actual <= 0 ? 'none' : (diff > budget * 0.02 + 0.01 ? 'over' : 'ok'));
      return { key, name, budget, actual, diff, status };
    };
    const planItems = [
      mkItem('necessary', '必要支出（含固定支出）', needBudget, actualNeed, false),
      mkItem('flex', '弹性消费', flexBudget, actualFlex, false),
      mkItem('save', '强制储蓄（本月结余）', saveBudget, net, true)
    ];
    const catChecks = rec ? rec.catChecks : [];
    const overItems = [...fixedItems.filter(x => x.status === 'over').map(x => ({ ...x, scope: '固定支出' })),
      ...planItems.filter(x => x.status === 'over' || x.status === 'short').map(x => ({ ...x, scope: '计划额度' })),
      ...catChecks.filter(x => x.status === 'over').map(x => ({ name: x.name, budget: x.cap, actual: x.amount, diff: x.cap != null ? r2(x.amount - x.cap) : null, status: 'over', scope: '分类' }))];
    const okItems = [...fixedItems.filter(x => x.status === 'ok').map(x => ({ ...x, scope: '固定支出' })),
      ...planItems.filter(x => x.status === 'ok').map(x => ({ ...x, scope: '计划额度' })),
      ...catChecks.filter(x => x.status === 'ok').map(x => ({ name: x.name, actual: x.amount, status: 'ok', scope: '分类' }))];
    const spendOver = r2(Math.max(0, exp - (needBudget + flexBudget)));
    const saveShort = r2(Math.max(0, saveBudget - net));
    const overTotal = r2(spendOver + saveShort);
    const notes = [];
    if (!rec || !rec.count) notes.push(`${o.month || '本月'}暂无账本收支记录，记一笔后会自动纳入计划并给出超支/合理核对。`);
    else if (overTotal > 0) {
      const worst = overItems.filter(x => x.diff > 0).sort((a, b) => b.diff - a.diff).slice(0, 2).map(x => `「${x.name}」`).join('、');
      notes.push(`${o.month} 实际收入 ${yuan(inc)}、支出 ${yuan(exp)}、结余 ${yuan(net)}，合计超支/缺口 ${yuan(overTotal)}。` +
        (worst ? `主要超出：${worst}，建议优先核对并压降。` : '建议核对下方各项。'));
    } else notes.push(`${o.month} 实际收入 ${yuan(inc)}、支出 ${yuan(exp)}、结余 ${yuan(net)}，各项均在计划额度内，支出结构合理。`);
    if (rec && rec.salaryIncome > 0) {
      notes.push(`本月薪资 ${yuan(rec.salaryIncome)} 已按「💼 薪资」记录计入收入（账本不新增流水）` +
        (rec.ledgerWageReplaced > 0 ? `，同月账本工资类收入 ${yuan(rec.ledgerWageReplaced)} 已由薪资记录替代以防重复` : '') + '。');
    }
    return { month: o.month || '', income: inc, expense: exp, net, hasData: !!(rec && rec.count),
      fixedItems, planItems, catChecks, overItems, okItems, overTotal, spendOver, saveShort, notes, reason: rec ? rec.reason : null };
  }

  // —— v21.0 支出占比合理性分析（纯函数，按语义归组，兼容自定义分类名）——
  // 参考经典 50/30/20 与常见家庭理财基准，给出「占支出比」合理区间 + 「占收入比」红线。
  // byCat: [{name, amount(分)}] 或 {name: 分}；opts: {income(分), expense(分), label}
  const EXPENSE_GROUPS = [
    { key: 'debt', name: '贷款 / 债务', icon: '🏦', color: '#dc2626', low: 0, high: 20, incRedline: 25,
      re: /贷款|房贷|车贷|还款|月供|按揭|花呗|借呗|信用卡|分期|利息|债务|负债/,
      desc: '月供、利息等刚性债务，建议不超过支出 20%（且不超过收入 25%）' },
    { key: 'housing', name: '住房 / 房租', icon: '🏠', color: '#4f46e5', low: 15, high: 35, incRedline: 30,
      re: /房租|租房|住房|居住|物业|水电|燃气|水费|电费|宽带|网费|话费|通讯|房费|租金/,
      desc: '房租、物业、水电等居住成本，建议不超过支出 35%（且不超过收入 30%）' },
    { key: 'living', name: '生活必需', icon: '🍚', color: '#0d9488', low: 25, high: 55, incRedline: 0,
      re: /餐饮|吃饭|生活|日用|交通|通勤|公交|地铁|加油|医疗|医药|医院|健康|教育|学费|学习|书|保险|买菜|超市|菜场/,
      desc: '餐饮、交通、医疗、教育等刚性生活成本' },
    { key: 'fun', name: '娱乐 / 弹性', icon: '🎮', color: '#f59e0b', low: 0, high: 20, incRedline: 0,
      re: /娱乐|购物|旅行|旅游|游戏|社交|人情|休闲|影音|电影|聚餐|咖啡|奶茶|运动|爱好|礼物|红包|KTV|会员|服饰|美妆/,
      desc: '购物、娱乐、旅行等可自由调节的弹性消费' },
    { key: 'other', name: '其他 / 未归类', icon: '📦', color: '#64748b', low: 0, high: 10, incRedline: 0,
      re: null,
      desc: '未命中上述分组的分类，可统一命名以便更精准分析' }
  ];
  function expenseReasonableness(byCatInput, opts) {
    const o = opts || {};
    const r2 = x => Math.round(((Number(x) || 0) + Number.EPSILON) * 100) / 100;
    const yuan = x => '¥' + r2(x / 100).toLocaleString('zh-CN', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
    const entries = Array.isArray(byCatInput)
      ? byCatInput.map(x => [String(x.name || ''), Number(x.amount) || 0])
      : Object.entries(byCatInput || {}).map(([k, v]) => [String(k), Number(v) || 0]);
    const total = entries.reduce((s, x) => s + Math.max(0, x[1]), 0);
    const expense = o.expense > 0 ? o.expense : total;
    const income = Math.max(0, o.income || 0);
    const matched = {};
    const groups = EXPENSE_GROUPS.map(g => {
      const cats = [];
      entries.forEach(([name, amount]) => {
        if (amount <= 0) return;
        const hit = g.re ? g.re.test(name) : true;
        // other 组仅收纳未被前面任一组认领的分类
        if (!g.re && matched[name]) return;
        if (hit) { cats.push({ name, amount }); matched[name] = g.key; }
      });
      const amount = cats.reduce((s, c) => s + c.amount, 0);
      const expPct = expense > 0 ? r2(amount / expense * 100) : 0;
      const incPct = income > 0 ? r2(amount / income * 100) : null;
      let status = 'none';
      if (amount > 0) {
        if (expPct > g.high + 0.05) status = 'high';
        else if (g.low > 0 && expPct < g.low - 0.05) status = 'low';
        else status = 'ok';
      }
      const overAmount = status === 'high' ? Math.max(0, Math.round(amount - expense * g.high / 100)) : 0;
      let advice = status === 'none' ? '暂无该类支出。' : '';
      if (status === 'high') {
        advice = `占支出 ${expPct}%，高于建议上限 ${g.high}%，超出约 ${yuan(overAmount)}，建议优先压缩。`;
        if (g.incRedline > 0 && incPct != null && incPct > g.incRedline)
          advice += ` 且占收入 ${incPct}%，超过 ${g.incRedline}% 常见红线。`;
      } else if (status === 'low') {
        advice = `仅占支出 ${expPct}%，低于常见 ${g.low}%（可能分类口径偏细或统计不全），可核对是否漏记。`;
      } else if (status === 'ok') {
        advice = `占支出 ${expPct}%，处于建议区间 ${g.low}%~${g.high}%，比例合理。`;
        if (g.incRedline > 0 && incPct != null && incPct > g.incRedline)
          advice += ` 但占收入 ${incPct}% 已超 ${g.incRedline}% 红线，需留意。`;
      }
      return { key: g.key, name: g.name, icon: g.icon, color: g.color, low: g.low, high: g.high,
        incRedline: g.incRedline, desc: g.desc, categories: cats.sort((a, b) => b.amount - a.amount),
        amount, expPct, incPct, status, overAmount, advice };
    });
    const byKey = {}; groups.forEach(g => { byKey[g.key] = g; });
    const highGroups = groups.filter(g => g.status === 'high');
    const rigidIncPct = income > 0 ? r2((byKey.housing.amount + byKey.debt.amount) / income * 100) : null;
    const notes = [];
    let status = 'none';
    if (expense > 0) {
      if (rigidIncPct != null && rigidIncPct > 50) {
        status = 'bad';
        notes.push(`🏠 住房＋债务合计占收入 ${rigidIncPct}%，超过 50% 刚性负担红线，房租与月供压力偏大，建议控制新增负债或考虑调整居住成本。`);
      }
      if (highGroups.length) {
        if (status !== 'bad') status = 'warn';
        const saveSum = highGroups.reduce((s, g) => s + g.overAmount, 0);
        notes.push(`⚖️ ${highGroups.map(g => g.name).join('、')} 占比偏高，合计超出建议区间约 ${yuan(saveSum)}，优先从这几类压缩可最快改善结余。`);
      }
      if (byKey.fun.expPct > 20) {
        if (status === 'none') status = 'warn';
        notes.push(`🎮 娱乐 / 弹性消费占支出 ${byKey.fun.expPct}%，建议控制在 20% 以内，把省下的额度转入储蓄目标。`);
      }
      if (status === 'none') {
        status = 'good';
        notes.push('✅ 房租、贷款、生活、娱乐等各项占比均在合理区间，支出结构健康，可把结余稳步投入存钱计划。');
      }
    }
    return { groups, byKey, total, expense, income, highGroups, rigidIncPct, notes, status };
  }

  // —— 摊还计算（读内存账本，纯计算，不落库）——
  // 返回：{loan, rows(元), paid 汇总, summary}
  async function getSchedule(loanId) {
    const l = await getLedger();
    const loan = (l.installments || []).find(x => x.id === loanId && !x.deleted);
    if (!loan) return null;
    const A = _amort();
    if (!A) throw new Error('摊还引擎未加载（amort.js）');
    const loanY = Object.assign({}, loan, { principal: (loan.principal || 0) / 100, defaultMonthlyPayment: (Number(loan.defaultMonthlyPaymentFen) || 0) / 100 }); // 分→元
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
    const loanY = Object.assign({}, loan, { principal: (loan.principal || 0) / 100, defaultMonthlyPayment: (Number(loan.defaultMonthlyPaymentFen) || 0) / 100 });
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
    const loanY = Object.assign({}, loan, { principal: (loan.principal || 0) / 100, defaultMonthlyPayment: (Number(loan.defaultMonthlyPaymentFen) || 0) / 100 });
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
        // v20.1 负债联动：本金部分冲减对应负债科目余额（幂等，仅本次新增期数才扣减）
        if (loan.liabilityAccountId && rec.principalPart) {
          const liab = (l.liabilities || []).find(a => a.id === loan.liabilityAccountId && !a.deleted);
          if (liab) {
            liab.balance = Math.max(0, (liab.balance || 0) - fen(rec.principalPart));
            liab.updatedAt = nowISO(); liab.updatedBy = cfg.deviceId;
          }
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
    const loanY = Object.assign({}, loan, { principal: (loan.principal || 0) / 100, defaultMonthlyPayment: (Number(loan.defaultMonthlyPaymentFen) || 0) / 100 });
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
      categoryTombstones: l.categoryTombstones || [], categoryAddedAt: l.categoryAddedAt || {},
      pmSeeded: l.pmSeeded === true, pmConfig: l.pmConfig || defaultPMConfig(),
      installParams: l.installParams || defaultInstallParams(),
      savingsPlan: l.savingsPlan || defaultSavingsPlan()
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
      // v21.1：分类改为并集 + 删除墓碑合并，新增分类不再被云端旧列表覆盖删除
      if (part.categories || Array.isArray(part.categoryTombstones) || part.categoryAddedAt) {
        const mc = mergeCategories(local, part);
        local.categories = mc.categories;
        local.categoryTombstones = mc.tombstones;
        local.categoryAddedAt = mc.addedAt;
      }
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
      // v21.9 修复：pmConfig.defaults 原为整块替换，云端/旧设备若无 rechargeExpenseCategory 等键，
      // 会把本机刚设的支出默认分类整块抹掉、退回「兼职/其他」。改为按键深合并（远端有值才覆盖），
      // 自定义分类候选取并集，保证任一设备新增的自定义分类都不丢、支出默认不再被冲回。
      if (part.pmConfig && typeof part.pmConfig === 'object') {
        const lp = local.pmConfig || defaultPMConfig();
        const rp = part.pmConfig;
        const merged = Object.assign(defaultPMConfig(), lp, rp);
        merged.defaults = Object.assign({}, lp.defaults || {}, rp.defaults || {});
        const lcc = lp.customCategories || {}, rcc = rp.customCategories || {};
        merged.customCategories = {
          expense: [...new Set([...(Array.isArray(lcc.expense) ? lcc.expense : []), ...(Array.isArray(rcc.expense) ? rcc.expense : [])])],
          income: [...new Set([...(Array.isArray(lcc.income) ? lcc.income : []), ...(Array.isArray(rcc.income) ? rcc.income : [])])]
        };
        local.pmConfig = merged;
      }
      if (part.installParams && typeof part.installParams === 'object') local.installParams = Object.assign(defaultInstallParams(), local.installParams || {}, part.installParams);
      // v21.8 修复：savingsPlan 登记在 DATA_LAYOUT.meta 却从未合并，导致新设备拉不到存钱计划，
      // 反而用默认计划覆盖云端。按 updatedAt/createdAt 时间戳裁决：本地空取远端，谁新听谁。
      if (part.savingsPlan && typeof part.savingsPlan === 'object') {
        const lp = Object.assign(defaultSavingsPlan(), local.savingsPlan || {});
        const rp = part.savingsPlan;
        const lt = Date.parse(lp.updatedAt || lp.createdAt || '') || 0;
        const rt = Date.parse(rp.updatedAt || rp.createdAt || '') || 0;
        const localEmpty = !lp.createdAt && !lp.annualTarget && !lp.savePercent && !lp.monthlyIncome && !(lp.fixedExpenses || []).length;
        // 远端是空默认计划时不写入本地，避免无意义的 applied=true / 推送
        const remoteHasPlan = !!(rp.createdAt || rp.updatedAt || rp.annualTarget || rp.savePercent || rp.monthlyIncome || (rp.fixedExpenses || []).length);
        if (remoteHasPlan && (localEmpty || rt > lt || (rt === lt && lt === 0 && !!rp.createdAt))) {
          local.savingsPlan = Object.assign({}, lp, rp);
        }
      }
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
    if (remote.categories) {
      const mc = mergeCategories(local, remote);
      local.categories = mc.categories;
      local.categoryTombstones = mc.tombstones;
      local.categoryAddedAt = mc.addedAt;
    }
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
    // v24.0 成本子账单不单独进 CSV（由父账单的摊销期数推导），避免重复计费
    const live = (l.records || []).filter(r => !r.deleted && !r.isAmortCost)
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
    // v21.8 修复：改用 DATA_LAYOUT.arrays 单一注册表，确保分期、利率历史、薪资与模板等
    // 后续新增模块同样被打墓碑，不会被同步从云端复活（原来漏了 5 类数组）。
    DATA_LAYOUT.arrays.forEach(k => {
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
    DATA_LAYOUT.arrays.forEach(k => {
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
    addRecord, updateRecord, deleteRecord, buildAmortChildren, recEffFen,
    addAccount, updateAccount, deleteAccount,
    addLoan, updateLoan, settleLoan, deleteLoan,
    addGoldTrade, updateGoldTrade, deleteGoldTrade, setGoldPrice,
    setBudget, setCategories, deleteCategory, reorderCategory, mergeCategories, setLedgerMeta, mergeEntities, mergeRemoteLegacy, resolveConflict,
    exportParts, mergePartIntoLedger, mergeRemotePartsApply,
    exportJSON, importJSON, exportCSV, importCSV, exportConfigJSON, importConfigJSON, resetLedger, resetLedgerLocalOnly, resumeBookSync, requestPersistence,
    // v9.0 项目管理
    defaultPMConfig, PM_KEYS, PROJECT_TYPES, PRESET_PROJECTS, freshPresetProjects, ALL_PM_FEATURES,
    pmUpsert, pmRemove, pmGet, pmConfig, pmDefaultCategory, pmCategoryOptions, pmRememberCustomCategory,
    pmPurchaseIn, pmStockOf, pmConsume,
    pmPurchaseBillNoOf, pmPurchaseVoidPreview, pmFindOrphanPurchaseRecords, pmCleanOrphanPurchaseRecords,
    pmAppConsume, pmAppSale, pmEditAppConsume, pmVoidAppConsume, pmEditAppSale, pmVoidAppSale,
    pmAddConsumeWithSale,
    pmVoidPurchase, pmVoidUsage, pmEditPurchase, pmEditUsage,
    pmAddRecharge, pmEditRecharge, pmVoidRecharge, pmRepairMislinkedRecharges, pmEditSale, pmVoidSale,
    pmAddPlatformIncome, pmEditPlatformIncome, pmVoidPlatformIncome,
    // v18.0 统一口径计算（纯函数，供看板/卡片/操作流水/平台详情共用）
    pmLinkedPlatformIds, pmLinkedProjectOf, pmCostTransferOf, pmProjectMetrics, pmPlatformMetrics,
    pmBalanceOf, pmConsumeOf, pmRecalcPlatformBalances, pmInheritableFlows, pmInheritOrphanFlows, pmDedupeSelfUseCharges,
    // v18.2 孤儿数据扫描与清理（脏数据修复）
    pmScanOrphans, pmCleanOrphans,
    // v19.0 资产负债 / 分期摊还
    defaultInstallParams, setInstallParams, addInstallment, ensureInstallmentLiabilities, updateInstallment, deleteInstallment, installmentDeletePreview,
    loanMonthlyPaymentYuan, syncLoanFixedExpense, syncAllLoanFixedExpenses,
    // v20.9 存钱计划与薪资规划；v21.2 固定支出 + 每月记录 + 超支/合理核对
    defaultSavingsPlan, setSavingsPlan, computeSavingsPlan, savingsMonthlyRecords, savingsMonthCheck,
    // v21.3 薪资独立记录（组成明细 + 补税/退税，供存钱计划直接调用）
    SALARY_DIRS, SALARY_ITEM_TEMPLATES, SALARY_DIR_NAMES, SALARY_OTHER_NAME, normSalaryItems, salarySummary,
    salaryTotalHasVal, salaryTotalDiff, applySalaryTotal,
    salaryRecordsOf, salaryMonthlyAverages, saveSalaryRecord, deleteSalaryRecord,
    SALARY_BUILTIN_TEMPLATES, salaryTemplatesOf, saveSalaryTemplate, deleteSalaryTemplate,
    // v21.0 支出占比合理性分析
    EXPENSE_GROUPS, expenseReasonableness,
    setRateHistory, setInstallmentOverride, clearInstallmentOverride, clearInstallmentOverridesAfter, getSchedule, computeRebill,
    syncInstallmentRecords, validateInstallments,
    rememberPaymentMethod, addPaymentMethod, renamePaymentMethod, deletePaymentMethod,
    getLocalDirHandle, setLocalDirHandle, clearLocalDirHandle, fsSupported, storageMode, localDirPath,
    pickLocalDir, mirrorToLocalDir, saveJsonNative, importJsonNative, setActiveBookNameGetter, storageHealth
  };
})(window);
