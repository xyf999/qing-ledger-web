/* ============================================================
 * 轻账本 · 资产负债摊还引擎 (amort.js)  v1.0
 * ------------------------------------------------------------
 * 对应《个人资产负债账本 · 实现规格说明书 v1.0》
 * 纯计算模块：无 DOM / 无 IndexedDB 依赖，金额单位统一为「元」，
 * round 到分（0.01 元）；落库/账本明细转换由 store.js 负责（×100 转分）。
 * 实现 6.1 基础公式 / 6.2 利率分段 / 6.3 政策A / 6.4 政策B / 6.5 舍入。
 * 所有函数为纯函数，便于用示例贷款 L001 逐格验收。
 * ============================================================ */
(function (global) {
  'use strict';

  // round 到分（元，2 位小数），规避浮点误差
  function round2(x) {
    if (!isFinite(x)) return 0;
    return Math.round((Number(x) + Number.EPSILON) * 100) / 100;
  }

  // Excel PMT：等额本息月供（流出为负）。pmt(r,n,pv) = -pv*r/(1-(1+r)^-n)
  function pmt(r, n, pv) {
    if (n <= 0) return 0;
    if (Math.abs(r) < 1e-12) return -pv / n;
    const f = Math.pow(1 + r, n);
    return -pv * r * f / (f - 1);
  }

  // EDATE：日期加 n 个月，月末溢出回退到当月最后一天
  function addMonths(dateStr, months) {
    const d = new Date(dateStr);
    if (isNaN(d.getTime())) return dateStr;
    const day = d.getUTCDate();
    const target = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + months, 1));
    const lastDay = new Date(Date.UTC(target.getUTCFullYear(), target.getUTCMonth() + 1, 0)).getUTCDate();
    target.setUTCDate(Math.min(day, lastDay));
    return target.toISOString().slice(0, 10);
  }

  // 利率分段匹配：取 startPeriod ≤ k 中最大的一段；匹配不到报错（禁止默认利率）
  function rateAt(histories, loanId, k) {
    const segs = (histories || []).filter(h => h.loanId === loanId && !h.deleted && Number(h.startPeriod) <= k);
    if (!segs.length) throw new Error('利率历史断档：贷款 ' + loanId + ' 第 ' + k + ' 期无适用利率');
    let best = segs[0], bestPay = null;
    segs.forEach(s => {
      if (Number(s.startPeriod) > Number(best.startPeriod)) best = s;
      const payOk = !(s.endPeriod != null && s.endPeriod !== '' && k > Number(s.endPeriod));
      if (payOk && Number(s.monthlyPayment) > 0 && (!bestPay || Number(s.startPeriod) > Number(bestPay.startPeriod))) bestPay = s;
    });
    return { annualRate: Number(best.annualRate) || 0, startPeriod: Number(best.startPeriod),
      monthlyPayment: bestPay ? Number(bestPay.monthlyPayment) : 0 };
  }

  // 利率历史合法性：同贷款同生效期数禁止重复；必须有第1期
  function validateRates(histories, loanId) {
    const segs = (histories || []).filter(h => h.loanId === loanId && !h.deleted);
    const seen = new Set();
    for (const s of segs) {
      const sp = Number(s.startPeriod);
      if (seen.has(sp)) return { ok: false, error: '利率历史重叠：生效期数 ' + sp + ' 重复' };
      seen.add(sp);
    }
    if (!seen.has(1)) return { ok: false, error: '利率历史断档：缺少第 1 期起始利率' };
    return { ok: true };
  }

  /**
   * 生成摊还计划（政策A口径）。
   * loan: {id,name,principal(元),startDate,periods,method:'equal_payment'|'equal_principal',rebase}
   * histories: 利率历史； overrides:[{loanId,period,status,actualDate,actualAmount}]
   * opts: { rebase:'keep_payment'|'keep_term' } —— 覆盖 loan.rebase
   *        keep_term（默认）：变动期用剩余期数重算月供；keep_payment：沿用首期月供、末期结清。
   */
  function buildSchedule(loan, histories, overrides, opts) {
    opts = opts || {};
    // v22.0 事件驱动状态机（利率按生效日期分段 / 暂停还款三口径 / 按天分段计息 / 末期平账）
    // 只有当贷款显式配置了按日期利率段或暂停事件时才启用，历史贷款口径完全不变。
    if (loan && ((Array.isArray(loan.rateSegments) && loan.rateSegments.length) ||
                 (Array.isArray(loan.suspendEvents) && loan.suspendEvents.length))) {
      const segs = (Array.isArray(loan.rateSegments) && loan.rateSegments.length) ? loan.rateSegments
        : (histories || []).filter(h => h.loanId === loan.id && !h.deleted)
            .map(h => ({ effectiveDate: addMonths(loan.startDate, Math.max(0, (Number(h.startPeriod) || 1) - 1)), annualRate: Number(h.annualRate) || 0 }));
      // 调用方（store.js / getSchedule）传入的 loan.principal 已是「元」，此处不可再除以 100
      // 逐期手填金额（installmentOverrides）随 opts.overrides 传入，纳入递推、手填优先
      const v2 = generateScheduleV2(Object.assign({}, loan), segs, loan.suspendEvents || [],
        Object.assign({}, opts, { overrides: overrides }));
      const ovs = new Map((overrides || []).filter(o => o.loanId === loan.id).map(o => [Number(o.period), o]));
      return v2.rows.map(x => {
        const ov = ovs.get(x.period);
        const status = (ov && ov.status) || (x.suspend ? 'suspend' : 'planned');
        return {
          loanId: loan.id, period: x.period, dueDate: x.dueDate,
          annualRate: x.annualRate, rateStartPeriod: x.rateStartPeriod, monthlyRate: x.annualRate / 12,
          beginBalance: x.beginBalance, payment: x.payment, principalPart: x.principal,
          interestPart: x.interest, remainBalance: x.balance,
          status: status, suspend: x.suspend, ratePolicy: x.ratePolicy, manual: x.manual,
          arrearsDelta: x.arrearsDelta, arrearsBalance: x.arrearsBalance,
          actualDate: (ov && ov.actualDate) || '',
          actualAmount: (ov && ov.actualAmount != null) ? ov.actualAmount : (status === 'paid' ? x.payment : 0)
        };
      });
    }
    const n = Number(loan.periods) || 0;
    const principal = Number(loan.principal) || 0;
    const method = loan.method === 'equal_principal' ? 'equal_principal' : 'equal_payment';
    const rebase = opts.rebase || loan.rebase || 'keep_term';
    const ovs = new Map((overrides || []).filter(o => o.loanId === loan.id).map(o => [Number(o.period), o]));
    const rows = [];
    let cumPrincipal = 0;
    const firstRate = rateAt(histories, loan.id, 1);
    const defPay = Number(loan.defaultMonthlyPayment) || 0; // 默认月供成本（元），历史口径兼容
    for (let k = 1; k <= n; k++) {
      const rate = rateAt(histories, loan.id, k);
      const r = rate.annualRate / 12;
      const begin = round2(principal - cumPrincipal);
      let payment, interest, principalPart;
      if (k < n && (rate.monthlyPayment > 0 || defPay > 0)) {
        // 自定义固定月供成本：按当期利率计息，本金＝月供−利息，余额据此递推
        payment = round2(rate.monthlyPayment > 0 ? rate.monthlyPayment : defPay);
        interest = round2(begin * r);
        if (begin <= 0) { payment = 0; interest = 0; principalPart = 0; }
        else if (payment - interest >= begin) principalPart = begin;
        else principalPart = round2(payment - interest);
      } else if (method === 'equal_principal') {
        principalPart = round2(principal / n);
        interest = round2(begin * r);
        payment = round2(principalPart + interest);
      } else {
        if (rebase === 'keep_payment') {
          payment = round2(-pmt(firstRate.annualRate / 12, n, principal));
        } else {
          payment = round2(-pmt(r, n - k + 1, begin));
        }
        interest = round2(begin * r);
        principalPart = round2(payment - interest);
      }
      if (k === n) principalPart = round2(begin); // 末期倒挤
      const ov = ovs.get(k);
      let dueDate = addMonths(loan.startDate, k);
      let manual = false;
      // 逐期手填覆盖（手填优先）：可单独改月供/本金/利息，改动本金后后续余额按手填本金递推
      if (ov) {
        const hasP = ov.principalPart != null && isFinite(Number(ov.principalPart));
        const hasI = ov.interestPart != null && isFinite(Number(ov.interestPart));
        const hasPay = ov.payment != null && isFinite(Number(ov.payment));
        if (hasP) { principalPart = round2(Number(ov.principalPart)); manual = true; }
        if (hasI) { interest = round2(Number(ov.interestPart)); manual = true; }
        if (hasPay) { payment = round2(Number(ov.payment)); manual = true; }
        else if (hasP || hasI) payment = round2(principalPart + interest);
        if (ov.dueDate) dueDate = String(ov.dueDate).slice(0, 10);
      }
      const remain = round2(begin - principalPart);
      const status = (ov && ov.status) || 'planned';
      rows.push({
        loanId: loan.id,
        period: k,
        dueDate: dueDate,
        annualRate: rate.annualRate,
        rateStartPeriod: rate.startPeriod,
        monthlyRate: r,
        beginBalance: begin,
        payment: payment,
        principalPart: principalPart,
        interestPart: interest,
        remainBalance: remain,
        status: status,
        manual: manual,
        actualDate: (ov && ov.actualDate) || (status === 'paid' ? addMonths(loan.startDate, k) : ''),
        actualAmount: (ov && ov.actualAmount != null) ? ov.actualAmount : (status === 'paid' ? payment : 0)
      });
      cumPrincipal = round2(cumPrincipal + principalPart);
    }
    return rows;
  }

  // 政策B：以追溯利率全程重算理论总利息 + 差额 + 一次性调整
  // 口径与配套模板一致：理论总利息用闭式公式（月供×期数−本金），避免逐期 round 累计误差；
  // 「口径A总利息」= 已录入摊还表中【已还期实际利息 + 剩余计划期利息】，即系统里已生成的行数。
  function computePolicyB(loan, histories, overrides, theoryRate, visiblePeriods) {
    const R = Number(theoryRate);
    const n = Number(loan.periods), principal = Number(loan.principal);
    const method = loan.method === 'equal_principal' ? 'equal_principal' : 'equal_payment';
    const r = R / 12;
    let theoryInterest;
    if (method === 'equal_payment') {
      // 模板 C13：round2( round2(-PMT(R/12,n,P)) × n − P )
      const pay = round2(-pmt(r, n, principal));
      theoryInterest = round2(pay * n - principal);
    } else {
      // 等额本金闭式：利息 = 月利率 × 本金 × (n+1)/2（规格 6.1 逐期求和的闭式）
      theoryInterest = round2(r * principal * (n + 1) / 2);
    }
    const schedA = buildSchedule(loan, histories, overrides, { rebase: 'keep_term' });
    const scope = (visiblePeriods && visiblePeriods > 0) ? schedA.slice(0, visiblePeriods) : schedA;
    const paidInterestA = round2(scope.filter(x => x.status === 'paid').reduce((s, x) => s + x.interestPart, 0));
    const planInterestA = round2(scope.filter(x => x.status !== 'paid').reduce((s, x) => s + x.interestPart, 0));
    const actualPlusPlan = round2(paidInterestA + planInterestA);
    const diff = round2(theoryInterest - actualPlusPlan);
    return {
      theoryRate: R,
      theoryTotalInterest: theoryInterest,
      paidInterestA: paidInterestA,
      planInterestA: planInterestA,
      actualPlusPlanInterest: actualPlusPlan,
      diff: diff, // 正=费用增加(借方)，负=冲回(贷方)
      adjustmentEntry: { account: 'E2001R', direction: diff >= 0 ? 'debit' : 'credit', amount: Math.abs(diff) }
    };
  }

  // 五项对账校验
  function validate(loan, histories, overrides, journal, params) {
    params = params || {};
    const tol = Number(params.tolerance) || 0.01;
    let sched;
    try { sched = buildSchedule(loan, histories, overrides, {}); }
    catch (e) { return [{ id: 0, name: '摊还计划', ok: false, detail: e.message }]; }
    const paid = sched.filter(x => x.status === 'paid');
    const out = [];
    const unbalanced = (journal || []).filter(e => Math.abs(round2(e.debit) - round2(e.credit)) > tol);
    out.push({ id: 1, name: '分录借贷平衡', ok: unbalanced.length === 0, detail: unbalanced.length ? unbalanced.length + ' 笔不平衡' : '全部平衡' });
    const schedPrincipal = round2(paid.reduce((s, x) => s + x.principalPart, 0));
    const loanDebit = round2((journal || []).filter(e => e.debitAccount === (loan.liabilityAccountId || 'L3001')).reduce((s, e) => s + e.debit, 0));
    out.push({ id: 2, name: '已还本金=负债科目借方累计', ok: Math.abs(schedPrincipal - loanDebit) <= tol, detail: schedPrincipal + ' vs ' + loanDebit });
    const schedInterest = round2(paid.reduce((s, x) => s + x.interestPart, 0));
    const expBal = round2((journal || []).filter(e => (e.debitAccount || '').indexOf('E2001') === 0).reduce((s, e) => s + e.debit, 0));
    out.push({ id: 3, name: '已还利息=利息费用科目', ok: Math.abs(schedInterest - expBal) <= tol, detail: schedInterest + ' vs ' + expBal });
    out.push({ id: 5, name: '原始本金=第1期期初余额', ok: Math.abs(round2(loan.principal) - round2(sched[0] ? sched[0].beginBalance : 0)) <= tol, detail: loan.principal + ' vs ' + (sched[0] ? sched[0].beginBalance : 0) });
    if (params.openingNet != null && params.income != null && params.expense != null) {
      const expected = round2(params.openingNet + params.income - params.expense);
      out.push({ id: 4, name: '净资产=期初净值+收入−支出', ok: Math.abs(round2(params.netWorth) - expected) <= tol, detail: params.netWorth + ' vs ' + expected });
    }
    return out;
  }

  // 某期还款 → 账本明细（月供全额作支出，本金/利息拆分写入元数据；去重靠 sourceId+period）
  function recordsForPeriod(loan, row, opts) {
    opts = opts || {};
    return [{
      type: 'expense',
      amount: round2(row.payment),
      category: opts.category || '分期还款',
      note: `${loan.name} 第${row.period}期（本金${row.principalPart.toFixed(2)}＋利息${row.interestPart.toFixed(2)}）`,
      date: row.actualDate || row.dueDate,
      principalPart: row.principalPart,
      interestPart: row.interestPart,
      sourceModule: 'asset', sourceType: 'installment', sourceId: loan.id,
      flowKind: 'installment', loanName: loan.name, period: row.period,
      unitFixed: true, accountName: opts.accountName || ''
    }];
  }

  // ==================== v22.0 事件驱动逐期状态机 ====================
  // 依据《等额本息还款计算逻辑说明》：利率按生效日期分段 + 暂停还款三口径
  // + 利率切换期按天分段计息 + 末期吸收舍入误差 + 反推利率对账。
  // 金额单位：元；逐期 round2 到分，末期倒挤保证逐期本金之和严格等于贷款本金。

  function daysBetween(a, b) {
    const t1 = Date.parse(a), t2 = Date.parse(b);
    if (!isFinite(t1) || !isFinite(t2)) return 0;
    return Math.round((t2 - t1) / 86400000);
  }

  // 文档第八节：反推利率（月利率 ≈ 本期利息 ÷ 上期剩余本金；年化 = 月利率 × 12）
  // 绝不能用「利息 ÷ 贷款总金额」当分母，否则会把利率算低近一半。
  function impliedRate(interest, prevBalance) {
    const i = Number(interest), b = Number(prevBalance);
    if (!isFinite(i) || !isFinite(b) || b <= 0) return 0;
    return (i / b) * 12; // 年化小数，如 0.036 表示 3.6%
  }

  // 已知「本金 / 期数 / 月供」反推年利率（等额本息二分法；等额本金闭式）
  function solveRateByPayment(principal, periods, payment, method) {
    const P = Number(principal), n = Math.round(Number(periods)), M = Number(payment);
    if (!isFinite(P) || P <= 0 || !n || n < 1 || !isFinite(M) || M <= 0) return null;
    if (method === 'equal_principal') {
      const r = (M - P / n) / P;
      return r >= 0 ? Math.min(r * 12, 12) : 0;
    }
    if (M <= P / n + 1e-9) return 0; // 月供只够还本金 → 零利率
    if (M >= P) return null;         // 一期还清或月供≥本金，无法反推
    let lo = 0, hi = 1;              // 月利率 0 ~ 100%
    for (let it = 0; it < 200; it++) {
      const mid = (lo + hi) / 2;
      if (-pmt(mid, n, P) > M) hi = mid; else lo = mid; // 月供高于目标 → 利率偏高
    }
    return ((lo + hi) / 2) * 12;
  }

  // 文档第二节：annuity(P, annualRate, n) = P × r × (1+r)^n ÷ ((1+r)^n − 1)
  function annuity(P, annualRate, n) {
    const r = Number(annualRate) / 12;
    if (n <= 0) return 0;
    if (Math.abs(r) < 1e-12) return P / n;
    const f = Math.pow(1 + r, n);
    return P * r * f / (f - 1);
  }

  // 文档第六节：利率生效日落在还款周期中间，按天分段计息
  function splitInterest(balance, segStart, segEnd, rateOld, rateNew, switchDate, basis) {
    const b = Number(basis) === 365 ? 365 : 360;
    const daysOld = Math.max(0, daysBetween(segStart, switchDate));
    const daysNew = Math.max(0, daysBetween(switchDate, segEnd));
    return round2(balance * rateOld / b * daysOld + balance * rateNew / b * daysNew);
  }

  // 期数区间模式判定：任一段显式设置了 endPeriod 即视为区间模式
  function isRangeModeSegments(segments) {
    return (segments || []).some(s => s && s.endPeriod != null && s.endPeriod !== '' && isFinite(Number(s.endPeriod)));
  }

  // 由 effectiveDate 推算 startPeriod（无显式 startPeriod 时兼容旧数据）
  function segStartPeriodOf(s, startDate) {
    if (s && s.startPeriod != null && Number(s.startPeriod) >= 1) return Math.round(Number(s.startPeriod));
    if (s && s.effectiveDate && startDate) {
      const a = String(startDate).slice(0, 10).split('-').map(Number);
      const b = String(s.effectiveDate).slice(0, 10).split('-').map(Number);
      if (a.length === 3 && b.length === 3 && a[0] && b[0]) {
        return Math.max(1, (b[0] - a[0]) * 12 + (b[1] - a[1]) + 1);
      }
    }
    return 1;
  }

  // 区间模式：第 k 期匹配「startPeriod ≤ k ≤ endPeriod」的区间（重叠时取起始期最大者）；
  // 月供成本只在区间内生效，区间未填月供或未覆盖时回落到默认月供成本（再空则按还款方式自动算）；
  // 年利率未被区间覆盖时沿用最近的前一段利率（兜底首段利率），保证不断档。
  function rangeSegAt(segments, k, startDate, defaultPay) {
    const list = (segments || []).filter(Boolean).map((s, idx) => {
      const sp = segStartPeriodOf(s, startDate);
      const ep = (s.endPeriod != null && s.endPeriod !== '' && isFinite(Number(s.endPeriod))) ? Math.max(sp, Math.round(Number(s.endPeriod))) : Infinity;
      return {
        sp, ep, idx,
        annualRate: isFinite(Number(s.annualRate)) ? Number(s.annualRate) : null,
        monthlyPayment: Number(s.monthlyPayment) > 0 ? Number(s.monthlyPayment) : null,
        effectiveDate: s.effectiveDate || addMonths(startDate || '2026-01-01', sp - 1)
      };
    }).sort((a, b) => a.sp - b.sp || a.idx - b.idx);
    const covering = list.filter(s => s.sp <= k && k <= s.ep);
    let best = covering.length ? covering[covering.length - 1] : null;
    const defP = Number(defaultPay) > 0 ? Number(defaultPay) : 0;
    if (best) {
      let rate = best.annualRate;
      if (rate == null) {
        for (let i = list.length - 1; i >= 0; i--) { if (list[i].sp <= k && list[i].annualRate != null) { rate = list[i].annualRate; break; } }
      }
      return { annualRate: rate != null ? rate : 0, monthlyPayment: best.monthlyPayment != null ? best.monthlyPayment : defP,
        effectiveDate: best.effectiveDate, segStartPeriod: best.sp };
    }
    let prev = null;
    for (let i = 0; i < list.length; i++) { if (list[i].sp <= k) prev = list[i]; else break; }
    const fb = prev || list[0];
    return { annualRate: fb && fb.annualRate != null ? fb.annualRate : 0,
      monthlyPayment: defP, effectiveDate: fb ? fb.effectiveDate : addMonths(startDate || '2026-01-01', k - 1),
      segStartPeriod: fb ? fb.sp : k };
  }

  // 按生效日期取利率段：effectiveDate ≤ date 中生效日期最近的一段
  function rateSegmentAt(segments, date) {
    const valid = (segments || []).filter(s => s && s.effectiveDate && String(s.effectiveDate) <= String(date));
    if (!valid.length) return null;
    let best = valid[0];
    valid.forEach(s => { if (String(s.effectiveDate) > String(best.effectiveDate)) best = s; });
    return { annualRate: Number(best.annualRate) || 0, effectiveDate: String(best.effectiveDate), monthlyPayment: Number(best.monthlyPayment) || 0 };
  }

  /**
   * 事件驱动逐期状态机（文档第五节主循环）。
   * loan: { principal(元), totalPeriods, startDate, dayCountBasis:360|365, method }
   * rateSegments: [{ effectiveDate:'YYYY-MM-DD', annualRate:0.036 }]（支持任意次调整）
   * events: [{ type:'SUSPEND', startPeriod, endPeriod, fixedAmount:0.01,
   *            ratePolicy:'FREEZE'|'ACCRUE'|'ARREARS' }]
   *   FREEZE  = 口径A 停息挂账（不计息、本金不变、0.01 计入已还）
   *   ACCRUE  = 口径B 照计挂账/负摊还（照常计息，利息滚入本金，恢复后月供上涨）
   *   ARREARS = 口径C 照计欠息（本金不变，差额记应收利息，恢复后先补欠息）
   */
  function generateScheduleV2(loan, rateSegments, events, opts) {
    opts = opts || {};
    const n = Math.max(1, Math.round(Number(loan.totalPeriods || loan.periods) || 1));
    const basis = Number(loan.dayCountBasis) === 365 ? 365 : 360;
    const method = loan.method === 'equal_principal' ? 'equal_principal' : 'equal_payment';
    const startDate = loan.startDate || new Date().toISOString().slice(0, 10);
    // 区间模式（任一段带 endPeriod）：按「第 X～Y 期」精确匹配，月供成本不跨区间延续；旧数据（无 endPeriod）保持原向下填充口径不变
    const rawRange = isRangeModeSegments(rateSegments);
    const rawSegs = (rateSegments || []).filter(s => s && (s.effectiveDate || s.startPeriod != null) &&
      (isFinite(Number(s.annualRate)) || isFinite(Number(s.monthlyPayment))))
      .map(s => Object.assign({
        effectiveDate: String(s.effectiveDate || addMonths(startDate, Math.max(0, (Number(s.startPeriod) || 1) - 1))).slice(0, 10),
        annualRate: isFinite(Number(s.annualRate)) ? Number(s.annualRate) : null,
        monthlyPayment: Number(s.monthlyPayment) > 0 ? Number(s.monthlyPayment) : null
      }, s.startPeriod != null ? { startPeriod: Number(s.startPeriod) } : {},
         s.endPeriod != null && s.endPeriod !== '' ? { endPeriod: Number(s.endPeriod) } : {}))
      .sort((a, b) => a.effectiveDate.localeCompare(b.effectiveDate));
    let carryRate = 0, carryPay = Number(loan.defaultMonthlyPayment) > 0 ? Number(loan.defaultMonthlyPayment) : 0;
    const segs = rawRange ? rawSegs : rawSegs.map(s => {
      if (s.annualRate != null) carryRate = s.annualRate;
      if (s.monthlyPayment != null) carryPay = s.monthlyPayment;
      return Object.assign({}, s, { annualRate: carryRate, monthlyPayment: carryPay });
    });
    const evts = (events || []).filter(e => e && e.type === 'SUSPEND');
    // 逐期手填覆盖：{period, payment, principalPart, interestPart} —— 手填优先，且改动本金后后续余额按手填本金递推
    const ovMap = new Map((opts.overrides || []).filter(o => o && o.loanId === loan.id && Number(o.period) >= 1)
      .map(o => [Number(o.period), o]));
    let balance = round2(Number(loan.principal) || 0);
    let arrears = 0;
    let lastRateStartPeriod = 1;
    const seenRates = new Set();
    const rows = [];
    for (let k = 1; k <= n; k++) {
      let periodStart = addMonths(startDate, k - 1);
      let periodEnd = addMonths(startDate, k);
      // 利率段落在哪一期由「期初日」决定；落在本期中途的生效日由 midSwitch 按天分段计息
      const cur = rawRange ? rangeSegAt(segs, k, startDate, loan.defaultMonthlyPayment)
        : (rateSegmentAt(segs, periodStart) || rateSegmentAt(segs, periodEnd)
        || (segs[0] || { annualRate: 0, effectiveDate: periodStart }));
      if (rawRange) { lastRateStartPeriod = cur.segStartPeriod || k; }
      else if (!seenRates.has(cur.effectiveDate)) { seenRates.add(cur.effectiveDate); lastRateStartPeriod = k; }
      const r = cur.annualRate; // 年利率；月利率 = r / 12
      const ev = evts.find(e => Number(e.startPeriod) <= k && k <= (e.endPeriod != null ? Number(e.endPeriod) : Number(e.startPeriod)));
      const fixed = ev ? Math.max(0, Number(ev.fixedAmount != null ? ev.fixedAmount : 0.01)) : 0;
      const begin = balance;
      let interest = 0, principal = 0, payment = 0, arrearsDelta = 0;
      // 利率生效日落在周期中间：按天分段计息（区间模式按期对齐，不做月中分段）
      const midSwitch = rawRange ? null : segs.find(s => s.effectiveDate > periodStart && s.effectiveDate < periodEnd);
      const baseInterest = () => midSwitch
        ? splitInterest(begin, periodStart, periodEnd,
            (rateSegmentAt(segs, periodStart) || cur).annualRate, cur.annualRate, midSwitch.effectiveDate, basis)
        : round2(begin * r / 12);
      if (ev && ev.ratePolicy === 'FREEZE') {
        // 口径A 停息挂账：不计息，本金不变，fixedAmount 计入已还
        interest = 0; principal = 0; payment = fixed;
      } else if (ev && ev.ratePolicy === 'ACCRUE') {
        // 口径B 照计挂账（负摊还）：principal = payment − interest < 0，balance 增加
        interest = baseInterest();
        payment = fixed;
        principal = round2(payment - interest);
        balance = round2(begin - principal);
      } else if (ev) {
        // 口径C 照计欠息：本金不变，差额记入应收利息，恢复后先补欠息
        interest = baseInterest();
        payment = fixed;
        principal = 0;
        arrearsDelta = round2(Math.max(0, interest - payment));
        arrears = round2(arrears + arrearsDelta);
      } else {
        const remainPeriods = n - k + 1;
        interest = baseInterest();
        if (k === n) {
          // 末期平账：吸收每期舍入误差，一次还清剩余本金与累计欠息
          principal = begin;
          payment = round2(principal + interest + arrears);
          arrearsDelta = -arrears;
          arrears = 0;
        } else if (cur.monthlyPayment > 0) {
          // 自定义固定月供成本：每期按该段月供还款，利息按当期利率与期初余额算，本金＝月供−利息，余额据此递推
          payment = round2(cur.monthlyPayment);
          if (begin <= 0) { payment = 0; interest = 0; principal = 0; }
          else if (payment - interest >= begin) {
            // 本期即可结清剩余本金与欠息
            principal = begin;
            payment = round2(principal + interest + arrears);
            arrearsDelta = -arrears; arrears = 0;
          } else principal = round2(payment - interest);
        } else if (method === 'equal_principal') {
          principal = round2(begin / remainPeriods);
          payment = round2(principal + interest);
        } else {
          payment = round2(annuity(begin, cur.annualRate, remainPeriods));
          principal = round2(payment - interest);
        }
        balance = round2(begin - principal);
      }
      // 逐期手填覆盖（手填优先）：可单独改月供/本金/利息，改动本金后余额按手填本金递推
      const ov = ovMap.get(k);
      let manual = false;
      if (ov) {
        const hasP = ov.principalPart != null && isFinite(Number(ov.principalPart));
        const hasI = ov.interestPart != null && isFinite(Number(ov.interestPart));
        const hasPay = ov.payment != null && isFinite(Number(ov.payment));
        if (hasP) { principal = round2(Number(ov.principalPart)); manual = true; }
        if (hasI) { interest = round2(Number(ov.interestPart)); manual = true; }
        if (hasPay) { payment = round2(Number(ov.payment)); manual = true; }
        else if (hasP || hasI) payment = round2(principal + interest);
        if (hasP) balance = round2(begin - principal); // 手填本金驱动后续余额
        if (ov.dueDate) periodEnd = String(ov.dueDate).slice(0, 10);
      }
      rows.push({
        period: k, dueDate: periodEnd, payment, interest, principal, balance, beginBalance: begin,
        annualRate: cur.annualRate, effectiveDate: cur.effectiveDate, rateStartPeriod: lastRateStartPeriod,
        suspend: !!ev, ratePolicy: ev ? ev.ratePolicy : '', manual,
        arrearsDelta, arrearsBalance: arrears, dayCountBasis: basis
      });
    }
    return { rows, basis, dayCountBasis: basis };
  }

  // 摊还预览汇总：首/末期月供、总还款、总利息、总本金、期末余额与逐期明细
  function previewLoan(loan, rateSegments, events, opts) {
    const res = generateScheduleV2(loan, rateSegments, events, opts);
    const rows = res.rows;
    return {
      rows, basis: res.basis,
      firstPayment: rows.length ? rows[0].payment : 0,
      lastPayment: rows.length ? rows[rows.length - 1].payment : 0,
      totalPayment: round2(rows.reduce((s, x) => s + x.payment, 0)),
      totalInterest: round2(rows.reduce((s, x) => s + x.interest, 0)),
      totalPrincipal: round2(rows.reduce((s, x) => s + x.principal, 0)),
      finalBalance: rows.length ? rows[rows.length - 1].balance : 0
    };
  }

  const Amort = {
    round2, pmt, annuity, addMonths, rateAt, validateRates, buildSchedule, computePolicyB, validate, recordsForPeriod,
    impliedRate, solveRateByPayment, splitInterest, rateSegmentAt, rangeSegAt, isRangeModeSegments, generateScheduleV2, previewLoan
  };
  if (typeof window !== 'undefined') window.Amort = Amort;
  if (typeof module !== 'undefined' && module.exports) module.exports = Amort;
})();
