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
    let best = segs[0];
    segs.forEach(s => { if (Number(s.startPeriod) > Number(best.startPeriod)) best = s; });
    return { annualRate: Number(best.annualRate) || 0, startPeriod: Number(best.startPeriod) };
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
    const n = Number(loan.periods) || 0;
    const principal = Number(loan.principal) || 0;
    const method = loan.method === 'equal_principal' ? 'equal_principal' : 'equal_payment';
    const rebase = opts.rebase || loan.rebase || 'keep_term';
    const ovs = new Map((overrides || []).filter(o => o.loanId === loan.id).map(o => [Number(o.period), o]));
    const rows = [];
    let cumPrincipal = 0;
    const firstRate = rateAt(histories, loan.id, 1);
    for (let k = 1; k <= n; k++) {
      const rate = rateAt(histories, loan.id, k);
      const r = rate.annualRate / 12;
      const begin = round2(principal - cumPrincipal);
      let payment, interest, principalPart;
      if (method === 'equal_principal') {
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
      const remain = round2(begin - principalPart);
      const ov = ovs.get(k);
      const status = (ov && ov.status) || 'planned';
      rows.push({
        loanId: loan.id,
        period: k,
        dueDate: addMonths(loan.startDate, k),
        annualRate: rate.annualRate,
        rateStartPeriod: rate.startPeriod,
        monthlyRate: r,
        beginBalance: begin,
        payment: payment,
        principalPart: principalPart,
        interestPart: interest,
        remainBalance: remain,
        status: status,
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

  const Amort = { round2, pmt, addMonths, rateAt, validateRates, buildSchedule, computePolicyB, validate, recordsForPeriod };
  if (typeof window !== 'undefined') window.Amort = Amort;
  if (typeof module !== 'undefined' && module.exports) module.exports = Amort;
})();
