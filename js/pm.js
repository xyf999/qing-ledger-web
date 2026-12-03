/* ============================================================
 * 轻账本 · 项目管理引擎 (pm.js)  v9.0
 * ------------------------------------------------------------
 * 纯前端，不上云。两块能力：
 *  1) 安全公式引擎：递归下降解析，只认数字/变量/+ - * / ( )，
 *     绝不使用 eval/new Function，杜绝任意代码执行。
 *     变量占位符：{销售额} {手续费} {成本} {运费} {数量} 等。
 *  2) 规则引擎智能录入：关键字/别名/正则/优先级 + 学习持久化。
 *     输入文本或语音转写，输出结构化单据草稿（带 confidence）。
 *     优先级：用户手动 > 已学习 > 手动规则 > 内置词典 > 默认值。
 * ============================================================ */
(function (global) {
  'use strict';

  // ==================== 安全公式引擎 ====================
  // 词法分析：把表达式切成 token。变量形如 {销售额}。
  function tokenize(expr) {
    const tokens = [];
    let i = 0;
    const s = String(expr || '');
    while (i < s.length) {
      const ch = s[i];
      if (/\s/.test(ch)) { i++; continue; }
      if (ch === '{') {
        const end = s.indexOf('}', i + 1);
        if (end < 0) throw new Error('公式变量缺少右花括号 }');
        const name = s.slice(i + 1, end).trim();
        if (!name) throw new Error('公式变量名不能为空');
        tokens.push({ t: 'var', v: name }); i = end + 1; continue;
      }
      if (/[0-9.]/.test(ch)) {
        let num = '';
        while (i < s.length && /[0-9.]/.test(s[i])) { num += s[i]; i++; }
        if ((num.match(/\./g) || []).length > 1) throw new Error('公式含非法数字：' + num);
        tokens.push({ t: 'num', v: parseFloat(num) }); continue;
      }
      if ('+-*/()'.includes(ch)) { tokens.push({ t: ch, v: ch }); i++; continue; }
      throw new Error('公式含非法字符「' + ch + '」，仅允许数字、{变量} 与 + - * / ( )');
    }
    return tokens;
  }

  // 递归下降：expr = term (('+'|'-') term)*; term = factor (('*'|'/') factor)*
  function buildParser(tokens, vars) {
    let pos = 0;
    const peek = () => tokens[pos];
    function factor() {
      const tk = peek();
      if (!tk) throw new Error('公式不完整：缺少操作数');
      if (tk.t === '-') { pos++; return -factor(); }
      if (tk.t === '+') { pos++; return factor(); }
      if (tk.t === 'num') { pos++; return tk.v; }
      if (tk.t === 'var') {
        pos++;
        const val = vars[tk.v];
        if (typeof val !== 'number' || !isFinite(val)) throw new Error('变量「' + tk.v + '」未提供有效数值');
        return val;
      }
      if (tk.t === '(') {
        pos++;
        const v = expr();
        if (!peek() || peek().t !== ')') throw new Error('公式括号不匹配');
        pos++;
        return v;
      }
      throw new Error('公式语法错误：位置 ' + pos + ' 出现「' + tk.v + '」');
    }
    function term() {
      let v = factor();
      while (peek() && (peek().t === '*' || peek().t === '/')) {
        const op = peek().t; pos++;
        const r = factor();
        if (op === '*') v = v * r;
        else { if (r === 0) throw new Error('公式除数为 0'); v = v / r; }
      }
      return v;
    }
    function expr() {
      let v = term();
      while (peek() && (peek().t === '+' || peek().t === '-')) {
        const op = peek().t; pos++;
        const r = term();
        v = op === '+' ? v + r : v - r;
      }
      return v;
    }
    return function run() {
      const v = expr();
      if (pos < tokens.length) throw new Error('公式末尾有多余内容');
      return v;
    };
  }

  // 校验公式合法性（编译一次，不执行）
  function validateFormula(expr) {
    try {
      const tokens = tokenize(expr);
      if (!tokens.length) return { ok: false, error: '公式为空' };
      const probe = {};
      tokens.forEach(t => { if (t.t === 'var') probe[t.v] = 0; });
      buildParser(tokens.slice(), probe)();
      // 收集变量
      const vars = [...new Set(tokens.filter(t => t.t === 'var').map(t => t.v))];
      return { ok: true, vars };
    } catch (e) { return { ok: false, error: e.message }; }
  }

  // 求值：expr 表达式，vars 变量表（键为中文名或自定义名），返回数值（元，保留2位）
  function evalFormula(expr, vars) {
    const tokens = tokenize(expr);
    if (!tokens.length) throw new Error('公式为空');
    const v = buildParser(tokens, vars || {})();
    if (!isFinite(v)) throw new Error('公式计算结果无效');
    return Math.round(v * 100) / 100;
  }

  // 变量占位符说明（用于界面实时预览提示）
  const VAR_HELP = ['销售额', '手续费', '成本', '运费', '数量', '售价', '利润'];

  // ==================== 规则引擎 ====================
  const CN_DIGIT = { 零: 0, 〇: 0, 一: 1, 二: 2, 两: 2, 三: 3, 四: 4, 五: 5, 六: 6, 七: 7, 八: 8, 九: 9 };
  const CN_UNIT = { 十: 10, 百: 100, 千: 1000, 万: 10000 };
  function cnNum(str) {
    let total = 0, section = 0, num = 0, matched = false;
    for (const ch of str) {
      if (CN_DIGIT[ch] !== undefined) { num = CN_DIGIT[ch]; matched = true; }
      else if (CN_UNIT[ch] !== undefined) {
        const u = CN_UNIT[ch];
        if (u === 10000) { section = (section + num) * u; total += section; section = 0; num = 0; }
        else { section += (num || 1) * u; num = 0; }
        matched = true;
      }
    }
    return matched ? total + section + num : null;
  }
  function toAmount(raw) {
    if (!raw) return null;
    const s = String(raw).replace(/[¥￥,\s]/g, '');
    if (/^\d+(\.\d+)?$/.test(s)) return parseFloat(s);
    if (s.indexOf('点') >= 0) {
      const [a, b] = s.split('点');
      const iv = a ? (cnNum(a) || 0) : 0;
      const dv = [...b].map(c => CN_DIGIT[c] !== undefined ? CN_DIGIT[c] : '').join('');
      if (dv) return parseFloat(iv + '.' + dv);
    }
    return cnNum(s);
  }

  // 内置词典（最低优先级）
  const BUILTIN = {
    incomeWords: ['卖', '售出', '卖出', '到账', '收入', '转卖', '出售', '卖了', '回款', '收款'],
    expenseWords: ['买', '采购', '充值', '付款', '支出', '花', '花费', '购入', '进货', '付了', '开销'],
    categories: {
      expense: {
        '餐饮': ['吃饭', '午餐', '晚餐', '早餐', '外卖', '饭店', '奶茶', '咖啡'],
        '交通': ['公交', '地铁', '打车', '出租车', '加油', '高铁', '车票'],
        '购物': ['买衣服', '日用品', '纸巾', '购物'],
        '数码': ['手机', '数码', '电脑', '耳机', '充电'],
        '居住': ['房租', '水电', '物业'],
        '日用': ['纸巾', '洗护', '日用']
      },
      income: {
        '兼职': ['闲鱼', '卖二手', '转卖', '兼职'],
        '工资': ['工资', '薪资'],
        '奖金': ['奖金'],
        '退款': ['退款', '退回']
      }
    }
  };

  function hitAny(text, words) {
    return (words || []).find(w => text.indexOf(String(w)) >= 0) || null;
  }

  // 从规则表（学习/手动）里找匹配：targetType 决定写入哪个字段
  function matchRules(text, rules, targetType) {
    const list = (rules || []).filter(r => !r.deleted && r.enabled !== false && r.targetType === targetType);
    // 高优先级优先，长关键字优先
    list.sort((a, b) => (b.priority || 0) - (a.priority || 0) || String(b.keyword).length - String(a.keyword).length);
    for (const r of list) {
      const kw = String(r.keyword || '').trim();
      if (!kw) continue;
      if (r.matchType === 'regex') {
        try { if (new RegExp(kw).test(text)) return r; } catch (_) { }
      } else if (r.matchType === 'exact') {
        if (text.trim() === kw) return r;
      } else {
        if (text.indexOf(kw) >= 0) return r;
      }
    }
    return null;
  }

  // 主解析入口：ctx = { projects, products, categories, rules, config }
  // 返回草稿对象：{ type, amount, qty, fee, freight, cost, price, category, projectId, productId, platform, date, note, matches:{}, confidence }
  function parse(text, ctx) {
    ctx = ctx || {};
    const raw = String(text || '').trim();
    const out = {
      type: 'expense', amount: null, qty: null, fee: null, freight: null,
      cost: null, price: null, category: '', projectId: '', productId: '',
      platform: '', date: '', note: raw, matches: {}, confidence: {}
    };
    if (!raw) return out;
    const cfg = ctx.config || {};
    const defaults = cfg.defaults || {};
    const rules = ctx.rules || [];

    // --- 收支判定（用户手动规则 > 学习 > 内置词典）---
    let typeRule = matchRules(raw, rules, 'income_expense');
    if (typeRule) {
      out.type = (typeRule.targetId === 'income' || typeRule.targetId === '收入') ? 'income' : 'expense';
      out.matches.type = 'rule';
    } else {
      const incHit = hitAny(raw, BUILTIN.incomeWords);
      const expHit = hitAny(raw, BUILTIN.expenseWords);
      if (incHit && (!expHit || raw.indexOf(incHit) >= raw.indexOf(expHit))) {
        out.type = 'income'; out.matches.type = 'builtin:' + incHit;
      } else if (expHit) {
        out.type = 'expense'; out.matches.type = 'builtin:' + expHit;
      }
    }
    out.confidence.type = out.matches.type ? 0.9 : 0.5;

    // --- 金额与费用项（正则）---
    // 手续费 / 运费 / 成本 / 售价 优先精确提取，避免被通用金额误抓
    function grab(labelPattern) {
      const re = new RegExp(labelPattern + '\\s*([¥￥]?\\s*\\d+(?:\\.\\d{1,2})?|[零〇一二两三四五六七八九十百千万]+(?:点[零〇一二两三四五六七八九]+)?)');
      const m = raw.match(re);
      return m ? toAmount(m[1]) : null;
    }
    out.fee = grab('(?:手续费|抽成|佣金|平台费)');
    out.freight = grab('(?:运费|邮费)');
    out.cost = grab('(?:成本|进价)');
    out.price = grab('(?:售价|单价|卖了|卖价)');
    // 数量
    const qtyM = raw.match(/(?:数量|买了|购入|进货)?\s*(\d+)\s*(?:个|件|台|本|斤|份|条|箱|双)/);
    if (qtyM) out.qty = parseInt(qtyM[1], 10);
    const multM = raw.match(/(\d+)\s*[×xX*]\s*(\d+(?:\.\d+)?)/);
    if (multM) {
      if (out.qty == null) out.qty = parseInt(multM[1], 10);
      if (out.price == null) out.price = parseFloat(multM[2]);
    }
    // 通用金额：取最后一个"数字+单位"，通常是成交额
    const all = [];
    const re = /([¥￥]?\s*\d+(?:\.\d{1,2})?|[零〇一二两三四五六七八九十百千万]+(?:点[零〇一二两三四五六七八九]+)?)\s*(?:块钱|块|元|RMB|rmb)?/g;
    let m;
    while ((m = re.exec(raw)) !== null) {
      const v = toAmount(m[1]);
      if (v != null && isFinite(v)) all.push({ v, raw: m[0].trim(), idx: m.index });
    }
    if (all.length) {
      // 优先用"售价/佣金"字段推算的成交额；否则用未被标注为费用项的最大金额
      const labeled = [out.fee, out.freight, out.cost, out.price].filter(x => x != null);
      const candidates = all.filter(a => !labeled.some(l => Math.abs(l - a.v) < 0.001));
      const pick = candidates.length ? candidates[candidates.length - 1] : all[all.length - 1];
      out.amount = pick.v;
      out.confidence.amount = 0.85;
    }

    // --- 平台 ---
    const platforms = ['闲鱼', '淘宝', '拼多多', '京东', '微信', '支付宝', '转转'];
    out.platform = hitAny(raw, platforms) || defaults.platform || '';

    // --- 项目匹配（规则 > 别名/名称）---
    let proj = matchRules(raw, rules, 'project');
    if (proj) { out.projectId = proj.targetId; out.matches.project = 'rule'; }
    else {
      const p = (ctx.projects || []).find(pj => !pj.deleted && (
        raw.indexOf(pj.name) >= 0 || (pj.aliasKeywords || []).some(k => raw.indexOf(String(k)) >= 0)
      ));
      if (p) { out.projectId = p.id; out.matches.project = p.name; }
    }
    out.confidence.project = out.projectId ? 0.9 : 0.4;

    // --- 产品匹配（规则 > 别名/名称）---
    let prod = matchRules(raw, rules, 'product');
    if (prod) { out.productId = prod.targetId; out.matches.product = 'rule'; }
    else {
      const p = (ctx.products || []).find(pd => !pd.deleted && (
        raw.indexOf(pd.name) >= 0 || (pd.aliasKeywords || []).some(k => raw.indexOf(String(k)) >= 0)
      ));
      if (p) { out.productId = p.id; out.matches.product = p.name; }
    }
    out.confidence.product = out.productId ? 0.9 : 0.4;

    // --- 分类匹配（规则 > 内置词典 > 默认值）---
    const cats = ctx.categories || {};
    const pool = out.type === 'income' ? (cats.income || []) : (cats.expense || []);
    let cat = matchRules(raw, rules, out.type === 'income' ? 'income_category' : 'expense_category');
    if (cat) { out.category = cat.targetId; out.matches.category = 'rule'; }
    else {
      let found = '';
      for (const c of pool) {
        const name = typeof c === 'string' ? c : c.name;
        const aliases = (typeof c === 'object' && c.aliases) || BUILTIN.categories[out.type]?.[name] || [];
        if (raw.indexOf(name) >= 0 || aliases.some(a => raw.indexOf(String(a)) >= 0)) { found = name; break; }
      }
      if (found) { out.category = found; out.matches.category = 'builtin'; }
    }
    if (!out.category) {
      out.category = out.type === 'income' ? (defaults.incomeCategory || '') : (defaults.expenseCategory || '');
    }
    out.confidence.category = out.matches.category ? 0.85 : 0.4;

    // --- 日期（相对日期）---
    if (/今天/.test(raw)) out.date = 'today';
    else if (/昨天/.test(raw)) out.date = 'yesterday';
    else {
      const dm = raw.match(/(\d{1,2})[月\/](\d{1,2})[日号]?/);
      if (dm) out.date = dm[0];
    }
    return out;
  }

  // 学习：把用户的修正记住（keyword -> target），写入规则（由 app 层持久化）
  function learnFromCorrection(text, field, targetId, targetType) {
    // 提取最有辨识度的关键字：优先产品/项目名命中词，否则取前 6 个汉字
    const kw = String(text || '').trim().slice(0, 8) || String(text || '').trim();
    return {
      id: '', keyword: kw, matchType: 'contains',
      targetType: targetType || field, targetId: String(targetId || ''),
      confidence: 1, priority: 50, source: 'learned', enabled: true,
      createdAt: new Date().toISOString()
    };
  }

  // ==================== 语音输入 ====================
  // 优先走安卓原生桥 QingNative（系统语音识别，WebView 里唯一可靠的方式），
  // 降级到浏览器 Web Speech API（iOS Safari / 桌面 Chrome 可用）。
  function hasNativeSpeech() {
    return !!(global.QingNative && typeof global.QingNative.speechRecognize === 'function');
  }
  const Speech = {
    supported() {
      if (hasNativeSpeech()) {
        try { if (global.QingNative.speechSupported()) return true; } catch (e) { }
      }
      return !!(global.SpeechRecognition || global.webkitSpeechRecognition);
    },
    // 返回 Promise<string>，识别到的文字；onPartial 可显示中间结果
    capture(lang, onPartial) {
      // 安卓原生桥
      if (hasNativeSpeech()) {
        return new Promise((resolve, reject) => {
          const cbName = '__pmSpeechCb_' + Math.random().toString(36).slice(2);
          let settled = false;
          global[cbName] = function (res) {
            if (settled) return; settled = true;
            try { delete global[cbName]; } catch (e) { }
            if (res && res.ok && res.text) {
              if (onPartial) onPartial(res.text);
              resolve(String(res.text).trim());
            } else {
              reject(new Error((res && res.error) || '语音识别失败'));
            }
          };
          try {
            global.QingNative.speechRecognize(cbName);
          } catch (e) {
            settled = true;
            try { delete global[cbName]; } catch (e2) { }
            reject(e);
          }
        });
      }
      // 浏览器 Web Speech API
      return new Promise((resolve, reject) => {
        if (!this.supported()) { reject(new Error('当前浏览器不支持语音输入，请用文本输入')); return; }
        const SR = global.SpeechRecognition || global.webkitSpeechRecognition;
        const rec = new SR();
        rec.lang = lang || 'zh-CN';
        rec.interimResults = true;
        rec.continuous = false;
        let finalText = '';
        rec.onresult = (ev) => {
          let interim = '';
          for (let i = ev.resultIndex; i < ev.results.length; i++) {
            const r = ev.results[i];
            if (r.isFinal) finalText += r[0].transcript;
            else interim += r[0].transcript;
          }
          if (onPartial && interim) onPartial((finalText + interim).trim());
        };
        rec.onerror = (ev) => reject(new Error('语音识别失败：' + (ev.error || '未知错误')));
        rec.onend = () => resolve(finalText.trim());
        try { rec.start(); } catch (e) { reject(e); }
      });
    }
  };

  global.PM = {
    // 公式
    tokenize, validateFormula, evalFormula, VAR_HELP,
    // 规则引擎
    parse, learnFromCorrection, toAmount, cnNum, BUILTIN,
    // 语音
    Speech
  };
})(window);
