/* 轻账本 · 本地APP(qzb-p2p-v1) 双向兼容转换 (compat.js)
 * 目标：与本地「轻账本」APP 导出的单个 ledger.json 双向无损互通。
 * - 两边金额都以「分」存整数，直接透传，不做换算。
 * - 借欠款方向：本地 in(借入)/out(借出) <-> 本系统 borrow/lend。
 * - 时间戳：本地毫秒 <-> 本系统 ISO 字符串。
 * - 分类：本地 [{name,icon,color}] <-> 本系统 name[] + catMeta{icon,color}。
 * - auth/history/tombstones/goldPrice/goldTrades 原样保存到 p2pSource，导出时还原，保证往返无损。
 */
(function () {
  'use strict';
  const global = window;
  const QZB_FORMAT = 'qzb-p2p-v1';

  function uid() {
    return 'x' + Date.now().toString(36) + Math.random().toString(36).slice(2, 8);
  }
  function num(v, d) {
    const n = Number(v);
    return isFinite(n) ? n : (d || 0);
  }
  function toISO(v, fallback) {
    if (v == null || v === '') return fallback || new Date().toISOString();
    if (typeof v === 'number' || /^\d+$/.test(String(v))) {
      const n = Number(v);
      if (isFinite(n)) {
        const d = new Date(n < 1e12 ? n * 1000 : n); // 兼容秒/毫秒
        if (!isNaN(d.getTime())) return d.toISOString();
      }
    }
    return typeof v === 'string' ? v : fallback || new Date().toISOString();
  }
  function toMs(v) {
    if (v == null || v === '') return Date.now();
    if (typeof v === 'number') return v < 1e12 ? v * 1000 : v;
    const t = Date.parse(v);
    return isFinite(t) ? t : Date.now();
  }
  function detect(data) {
    if (!data || typeof data !== 'object') return 'unknown';
    if (data.format === QZB_FORMAT && data.payload && typeof data.payload === 'object') return 'qzb';
    if (Array.isArray(data.records) && (data.schemaVersion != null || data.ledgerId)) return 'qing';
    return 'unknown';
  }

  // ============ 本地APP -> 本系统 ledger ============
  function qzbToLedger(qzb, base) {
    if (!qzb || qzb.format !== QZB_FORMAT) throw new Error('不是本地APP格式(qzb-p2p-v1)');
    const p = qzb.payload || {};
    const l = Object.assign({}, base || {});
    const isoNow = new Date().toISOString();

    // 收支记录
    l.records = (Array.isArray(p.records) ? p.records : []).map(r => {
      const created = toISO(r.createdAt, isoNow);
      const o = {
        id: r.id || uid(),
        createdAt: created,
        updatedAt: toISO(r.updatedAt, created),
        updatedBy: r.updatedBy || null,
        deleted: !!r.deleted,
        type: r.type === 'income' ? 'income' : 'expense',
        amount: num(r.amount, 0),
        category: r.category || '其他',
        note: r.note || '',
        date: r.date || created.slice(0, 10),
        accountId: r.accountId || null,
        mode: r.mode || 'direct'
      };
      // 四种录入模式的元数据（本地APP未来可能有）
      ['unitPrice', 'quantity', 'gross', 'feeRate', 'fee', 'splitPeople', 'splitEach', 'splitTotal', 'personalAmount']
        .forEach(k => { if (r[k] != null) o[k] = r[k]; });
      // 保留未知字段以便无损往返
      Object.keys(r).forEach(k => { if (!(k in o)) o[k] = r[k]; });
      o._src = Object.assign({}, r);
      return o;
    });

    // 借欠款：in(别人欠我/借入标记) -> borrow? 采用直观映射：out=我借出=lend, in=我借入=borrow
    l.loans = (Array.isArray(p.loans) ? p.loans : []).map(r => {
      const created = toISO(r.createdAt, isoNow);
      const o = {
        id: r.id || uid(),
        createdAt: created,
        updatedAt: toISO(r.updatedAt, created),
        updatedBy: r.updatedBy || null,
        deleted: !!r.deleted,
        direction: r.direction === 'in' ? 'borrow' : 'lend',
        person: r.person || '未填写',
        amount: num(r.amount, 0),
        date: r.date || created.slice(0, 10),
        dueDate: r.dueDate || '',
        note: r.note || '',
        status: r.status || (Array.isArray(r.repayments) && r.repayments.length ? 'settled' : 'open'),
        settledDate: r.settledDate || ''
      };
      if (Array.isArray(r.repayments)) o.repayments = r.repayments;
      Object.keys(r).forEach(k => { if (!(k in o)) o[k] = r[k]; });
      o._src = Object.assign({}, r);
      return o;
    });

    // 资产/负债（本地APP结构样例为空，弹性解析并保留原始）
    l.accounts = (Array.isArray(p.assets) ? p.assets : []).map(a => ({
      id: a.id || uid(),
      createdAt: toISO(a.createdAt, isoNow),
      updatedAt: toISO(a.updatedAt, isoNow),
      updatedBy: a.updatedBy || null,
      deleted: !!a.deleted,
      name: a.name || a.title || '资产',
      balance: num(a.amount != null ? a.amount : a.balance, 0),
      note: a.note || '',
      icon: a.icon || a.type || 'other',
      _src: Object.assign({}, a)
    }));
    l.liabilities = (Array.isArray(p.debts) ? p.debts : []).map(a => ({
      id: a.id || uid(),
      createdAt: toISO(a.createdAt, isoNow),
      updatedAt: toISO(a.updatedAt, isoNow),
      updatedBy: a.updatedBy || null,
      deleted: !!a.deleted,
      name: a.name || a.title || '负债',
      balance: num(a.amount != null ? a.amount : a.balance, 0),
      note: a.note || '',
      icon: a.icon || a.type || 'other',
      _src: Object.assign({}, a)
    }));

    // 分类：name -> name[]，icon/color -> catMeta
    const cats = (p.settings && p.settings.cats) || {};
    const meta = {};
    ['expense', 'income'].forEach(t => {
      (Array.isArray(cats[t]) ? cats[t] : []).forEach(c => {
        if (c && typeof c === 'object' && c.name) {
          meta[c.name] = { icon: c.icon || '', color: c.color || '' };
        }
      });
    });
    const namesOf = arr => (Array.isArray(arr) ? arr : []).map(c => (typeof c === 'string' ? c : c && c.name)).filter(Boolean);
    l.categories = {
      expense: namesOf(cats.expense).length ? namesOf(cats.expense) : ['餐饮', '交通', '购物', '居住', '娱乐', '医疗', '教育', '人情', '旅行', '其他'],
      income: namesOf(cats.income).length ? namesOf(cats.income) : ['工资', '奖金', '兼职', '投资', '理财', '红包', '报销', '其他']
    };
    l.catMeta = meta;
    // v21.1 分类删除墓碑与添加时间随 qzb 往返，避免导入后已删除分类被复活
    if (p.settings && Array.isArray(p.settings.categoryTombstones)) l.categoryTombstones = p.settings.categoryTombstones.slice();
    if (p.settings && p.settings.categoryAddedAt && typeof p.settings.categoryAddedAt === 'object') l.categoryAddedAt = Object.assign({}, p.settings.categoryAddedAt);
    if (p.settings && Array.isArray(p.settings.quick)) l.quickAmounts = p.settings.quick.slice();

    // 黄金：本地APP原生结构 -> 本系统顶层（供 UI 使用），金额以「分」存整数
    l.goldPrice = (p.goldPrice && typeof p.goldPrice === 'object') ? Object.assign({}, p.goldPrice) : null;
    l.goldTrades = (Array.isArray(p.goldTrades) ? p.goldTrades : []).map(t => {
      const created = toISO(t.createdAt, isoNow);
      const o = {
        id: t.id || uid(),
        createdAt: created,
        updatedAt: toISO(t.updatedAt, created),
        updatedBy: t.updatedBy || null,
        deleted: !!t.deleted,
        type: t.type === 'sell' ? 'sell' : 'buy',
        date: t.date || created.slice(0, 10),
        grams: num(t.grams, 0),
        price: num(t.price, 0),
        fee: num(t.fee, 0),
        note: t.note || ''
      };
      Object.keys(t).forEach(k => { if (!(k in o)) o[k] = t[k]; });
      o._src = Object.assign({}, t);
      return o;
    });

    // 保留本地APP原生数据，导出时还原（无损往返）
    l.p2pSource = qzb;

    // v14.0：恢复项目管理数据（本系统扩展字段，本地APP会忽略，共享版间迁移可自动重建项目与默认值）
    // v18.5：数组清单改为从 Store.DATA_LAYOUT 派生（新增模块登记一次即自动往返），fallback 保持兼容
    const layout = (global.Store && global.Store.DATA_LAYOUT);
    const pm = p.pm;
    if (pm && typeof pm === 'object') {
      const pmArrays = layout
        ? layout.arrays.filter(k => (layout.qzbTopLevels || []).indexOf(k) < 0)
        : ['projects', 'products', 'prepaid', 'purchases', 'inventory', 'usage', 'sales', 'pmRules',
           'appConsumes', 'appSales', 'projectItems', 'recharges', 'platformIncomes'];
      pmArrays.forEach(k => { if (Array.isArray(pm[k])) l[k] = pm[k].slice(); });
      if (pm.pmConfig && typeof pm.pmConfig === 'object') l.pmConfig = pm.pmConfig;
      if (typeof pm.pmSeeded === 'boolean') l.pmSeeded = pm.pmSeeded;
      // v16.0 支付方式列表与上次选择随导入恢复；v17.3 连删除墓碑与添加时间一起恢复
      if (Array.isArray(pm.paymentMethods) && pm.paymentMethods.length) l.paymentMethods = pm.paymentMethods.slice();
      if (typeof pm.lastPaymentMethod === 'string') l.lastPaymentMethod = pm.lastPaymentMethod;
      if (Array.isArray(pm.paymentMethodTombstones)) l.paymentMethodTombstones = pm.paymentMethodTombstones.slice();
      if (pm.paymentMethodAddedAt && typeof pm.paymentMethodAddedAt === 'object') l.paymentMethodAddedAt = pm.paymentMethodAddedAt;
      // v18.5：预算/分摊人/手续费率原本只在 qing 原生格式里，qzb 往返会丢，这里一并恢复
      if (pm.budgets && typeof pm.budgets === 'object') l.budgets = pm.budgets;
      if (Array.isArray(pm.splitPeople) && pm.splitPeople.length) l.splitPeople = pm.splitPeople.slice();
      if (typeof pm.feeRate === 'number') l.feeRate = pm.feeRate;
      // v19.0 资产负债参数随 pm 往返
      if (pm.installParams && typeof pm.installParams === 'object') l.installParams = pm.installParams;
      // v20.9 年度存钱计划随 pm 往返
      if (pm.savingsPlan && typeof pm.savingsPlan === 'object') l.savingsPlan = pm.savingsPlan;
    }

    // 补齐本系统字段
    l.schemaVersion = l.schemaVersion || 4;
    l.ledgerId = l.ledgerId || uid();
    l.budgets = l.budgets || {};
    l.splitPeople = Array.isArray(l.splitPeople) && l.splitPeople.length ? l.splitPeople : ['我', '家人', '朋友'];
    l.feeRate = num(l.feeRate, 1.6);
    if (!Array.isArray(l.paymentMethods)) l.paymentMethods = ['现金', '支付宝', '微信', '银行卡', '信用卡'];
    if (typeof l.lastPaymentMethod !== 'string') l.lastPaymentMethod = '';
    if (!Array.isArray(l.paymentMethodTombstones)) l.paymentMethodTombstones = [];
    if (!l.paymentMethodAddedAt || typeof l.paymentMethodAddedAt !== 'object') l.paymentMethodAddedAt = {};
    l.conflicts = l.conflicts || [];
    l.updatedAt = isoNow;
    return l;
  }

  // ============ 本系统 ledger -> 本地APP qzb-p2p-v1（单个JSON） ============
  function ledgerToQzb(ledger, opts) {
    const base = (ledger && ledger.p2pSource && ledger.p2pSource.format === QZB_FORMAT) ? ledger.p2pSource : null;
    const o = opts || {};
    const isoNow = new Date().toISOString();

    const payload = {
      records: (ledger.records || []).filter(r => !r.deleted).map(r => {
        const rec = Object.assign({}, r._src || {}, {
          id: r.id || uid(),
          type: r.type === 'income' ? 'income' : 'expense',
          category: r.category || '其他',
          amount: num(r.amount, 0),
          date: r.date || '',
          note: r.note || '',
          createdAt: toMs(r.createdAt)
        });
        delete rec._src; delete rec.deleted; delete rec.updatedAt; delete rec.updatedBy;
        // 直接金额模式不输出 mode（与本地APP原始格式一致）；其余模式输出完整元数据
        if (r.mode && r.mode !== 'direct') {
          ['mode', 'unitPrice', 'quantity', 'gross', 'feeRate', 'fee', 'splitPeople', 'splitEach', 'splitTotal', 'personalAmount']
            .forEach(k => { if (r[k] != null) rec[k] = r[k]; });
        }
        // v14.0：项目流水归属字段随记录透传；unitFixed 必须保留，避免导入后被 v13 迁移重复除100。
        // 这些字段本地APP不识别会忽略，共享版间迁移可完整保留项目流水与账户自定义名。
        ['sourceModule', 'sourceType', 'sourceId', 'projectId', 'flowKind', 'accountName', 'unitFixed', 'paymentMethod', 'noCharge', 'chargeAmount']
          .forEach(k => { if (r[k] != null) rec[k] = r[k]; });
        return rec;
      }),
      loans: (ledger.loans || []).filter(r => !r.deleted).map(r => {
        const loan = Object.assign({}, r._src || {}, {
          id: r.id || uid(),
          direction: r.direction === 'borrow' ? 'in' : 'out',
          person: r.person || '未填写',
          amount: num(r.amount, 0),
          date: r.date || '',
          dueDate: r.dueDate || '',
          note: r.note || '',
          createdAt: toMs(r.createdAt),
          repayments: Array.isArray(r.repayments) ? r.repayments : []
        });
        delete loan._src; delete loan.deleted; delete loan.updatedAt; delete loan.updatedBy;
        delete loan.status; delete loan.settledDate;
        return loan;
      }),
      assets: (ledger.accounts || []).filter(a => !a.deleted).map(a => {
        const out = Object.assign({}, a._src || {}, {
          id: a.id || uid(), name: a.name || '资产', amount: num(a.balance, 0),
          note: a.note || '', createdAt: toMs(a.createdAt)
        });
        delete out._src; delete out.deleted; delete out.updatedAt; delete out.updatedBy; delete out.balance;
        return out;
      }),
      debts: (ledger.liabilities || []).filter(a => !a.deleted).map(a => {
        const out = Object.assign({}, a._src || {}, {
          id: a.id || uid(), name: a.name || '负债', amount: num(a.balance, 0),
          note: a.note || '', createdAt: toMs(a.createdAt)
        });
        delete out._src; delete out.deleted; delete out.updatedAt; delete out.updatedBy; delete out.balance;
        return out;
      }),
      goldTrades: buildGoldTrades(ledger, base),
      settings: buildSettings(ledger, base),
      goldPrice: buildGoldPrice(ledger, base),
      // v14.0：项目管理数据随导出保存，导入新APP可自动创建项目/产品/账户并恢复默认值。
      // 本地APP不识别 pm 字段会原样忽略，不影响双向兼容。
      // v18.5：数组清单从 Store.DATA_LAYOUT 派生，新增模块登记一次即自动纳入导出/导入往返。
      pm: buildPmPayload(ledger)
    };

    const prevRev = base && typeof base.rev === 'number' ? base.rev : -1;
    const rev = typeof o.rev === 'number' ? o.rev : prevRev + 1;
    const history = (base && Array.isArray(base.history)) ? base.history.slice() : [];
    history.push({ rev, updatedAt: isoNow, device: o.device || (base && base.auth && base.auth.superDeviceId) || 'QZB-WEB', payload });

    return {
      format: QZB_FORMAT,
      rev,
      updatedAt: isoNow,
      auth: base && base.auth ? base.auth : defaultAuth(),
      history,
      tombstones: buildTombstones(ledger, base),
      payload
    };
  }

  // v18.5：按单一注册表构造 pm 导出载荷，保证 qzb 往返与 qing/GitHub 一一对应。
  function buildPmPayload(ledger) {
    const layout = (global.Store && global.Store.DATA_LAYOUT);
    const pmArrays = layout
      ? layout.arrays.filter(k => (layout.qzbTopLevels || []).indexOf(k) < 0)
      : ['projects', 'products', 'prepaid', 'purchases', 'inventory', 'usage', 'sales', 'pmRules',
         'appConsumes', 'appSales', 'projectItems', 'recharges', 'platformIncomes'];
    const pm = {};
    pmArrays.forEach(k => { pm[k] = (ledger[k] || []).slice(); });
    pm.pmConfig = ledger.pmConfig || null;
    pm.pmSeeded = !!ledger.pmSeeded;
    // v16.0 支付方式列表与上次选择；v17.3 带删除墓碑，换机后删除不复活
    pm.paymentMethods = (ledger.paymentMethods || []).slice();
    pm.lastPaymentMethod = ledger.lastPaymentMethod || '';
    pm.paymentMethodTombstones = (ledger.paymentMethodTombstones || []).slice();
    pm.paymentMethodAddedAt = ledger.paymentMethodAddedAt || {};
    // v18.5：预算/分摊人/手续费率原本只在 qing 原生格式里，qzb 往返会丢，一并纳入
    pm.budgets = ledger.budgets || {};
    pm.splitPeople = (ledger.splitPeople || []).slice();
    pm.feeRate = typeof ledger.feeRate === 'number' ? ledger.feeRate : 1.6;
    // v19.0 资产负债参数随 pm 往返
    pm.installParams = ledger.installParams || null;
    // v20.9 年度存钱计划随 pm 往返
    pm.savingsPlan = ledger.savingsPlan || null;
    return pm;
  }

  function buildGoldTrades(ledger, base) {
    const arr = (ledger.goldTrades || []).filter(t => !t.deleted);
    if (!arr.length) return (base && base.payload && base.payload.goldTrades) || [];
    return arr.map(t => {
      const out = Object.assign({}, t._src || {}, {
        id: t.id || uid(),
        type: t.type === 'sell' ? 'sell' : 'buy',
        date: t.date || '',
        grams: num(t.grams, 0),
        price: num(t.price, 0),
        fee: num(t.fee, 0),
        note: t.note || '',
        createdAt: toMs(t.createdAt)
      });
      delete out._src; delete out.deleted; delete out.updatedAt; delete out.updatedBy;
      return out;
    });
  }
  function buildGoldPrice(ledger, base) {
    if (ledger.goldPrice && typeof ledger.goldPrice === 'object') return Object.assign({}, ledger.goldPrice);
    return (base && base.payload && base.payload.goldPrice) || null;
  }

  function buildSettings(ledger, base) {
    const s = (base && base.payload && base.payload.settings) || {};
    const meta = ledger.catMeta || {};
    const mk = arr => (Array.isArray(arr) ? arr : []).map(name => {
      const m = meta[name] || {};
      return { name, icon: m.icon || '', color: m.color || '' };
    });
    return Object.assign({}, s, {
      quick: (ledger.quickAmounts && ledger.quickAmounts.length) ? ledger.quickAmounts.slice() : (s.quick || [2, 5, 10, 20, 50, 100]),
      cats: {
        expense: mk(ledger.categories && ledger.categories.expense),
        income: mk(ledger.categories && ledger.categories.income)
      },
      categoryTombstones: (ledger.categoryTombstones || []).slice(),
      categoryAddedAt: Object.assign({}, ledger.categoryAddedAt || {}),
      modeNames: s.modeNames || { direct: '直接金额', calc: '单价 × 数量', xianyu: '闲鱼订单', split: '分摊记账' }
    });
  }

  function buildTombstones(ledger, base) {
    const t = (base && base.tombstones) || {};
    const out = {
      records: (t.records || []).slice(), assets: (t.assets || []).slice(),
      debts: (t.debts || []).slice(), goldTrades: (t.goldTrades || []).slice(),
      loans: (t.loans || []).slice()
    };
    ['records', 'loans', 'goldTrades'].forEach(k => {
      (ledger[k] || []).filter(x => x.deleted && x.id).forEach(x => {
        if (out[k].indexOf(x.id) < 0) out[k].push(x.id);
      });
    });
    return out;
  }

  function defaultAuth() {
    return {
      superHash: '', superDeviceId: 'QZB-WEB', adminHash: '', editHash: '',
      allowEdit: true, adminDeviceId: 'QZB-WEB',
      pwSalt: '', pwIter: 20000, pwFormat: 'pbkdf2-sha256'
    };
  }

  global.Compat = {
    QZB_FORMAT, detect, qzbToLedger, ledgerToQzb,
    formatName: d => detect(d) === 'qzb' ? '本地APP(qzb-p2p-v1)' : detect(d) === 'qing' ? '轻账本共享版' : '未知格式'
  };
})(window);
