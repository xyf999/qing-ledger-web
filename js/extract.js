/* ============================================================
 * 轻账本 · 智能提取引擎 (extract.js)
 * ------------------------------------------------------------
 * 纯前端、不上云：输入一句话，提取 {金额, 收支, 分类, 备注, 日期, 账户}
 * 以及录入模式 {单价×数量, 闲鱼订单}，输出带 confidence 与 details，
 * 供用户确认后再录入（绝不自动写入）。
 *
 * 覆盖场景：
 *  - "今天中午吃饭花了35块5"        -> 支出 35.5 餐饮
 *  - "工资到账 12000 元"             -> 收入 12000 工资
 *  - "买菜用了三十五元"               -> 中文数字
 *  - "买了3个苹果每个12块5"          -> 单价×数量 12.5×3=37.5 购物
 *  - "3×12.5" / "单价12.5 数量3"     -> 单价×数量 37.5
 *  - "闲鱼卖手机200块 手续费1.6%"    -> 闲鱼订单 兼职收入 到账 196.8
 * ============================================================ */
(function (global) {
  'use strict';

  // ---------- 中文数字 ----------
  const CN_DIGIT = { 零: 0, 〇: 0, 一: 1, 二: 2, 两: 2, 三: 3, 四: 4, 五: 5, 六: 6, 七: 7, 八: 8, 九: 9 };
  const CN_UNIT = { 十: 10, 百: 100, 千: 1000, 万: 10000 };

  function cnNumberToValue(str) {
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

  // ---------- 金额提取 ----------
  const MONEY_RE = /([¥￥]?\s*\d+(?:\.\d{1,2})?|[零〇一二两三四五六七八九十百千万]+(?:\s*点\s*[零〇一二两三四五六七八九]+)?)\s*(?:块钱|块|元| RMB|rmb|刀)?/g;

  function parseAmountLoose(raw) {
    if (!raw) return null;
    const s = raw.replace(/[¥￥\s]/g, '');
    if (/^\d+(\.\d+)?$/.test(s)) return parseFloat(s);
    if (s.indexOf('点') >= 0) {
      const [intPart, decPart] = s.split('点');
      const iv = intPart ? (cnNumberToValue(intPart) ?? 0) : 0;
      const dv = [...decPart].map(c => CN_DIGIT[c] !== undefined ? CN_DIGIT[c] : '').join('');
      if (dv) return parseFloat(iv + '.' + dv);
    }
    return cnNumberToValue(s);
  }

  function extractAmounts(text) {
    const out = [];
    // 口语金额："35块5"/"35元5"/"35块5毛" -> 35.5（尾数当角）
    const spoken = /(\d+(?:\.\d{1,2})?)\s*(?:块钱|块|元)\s*(\d)\s*(?:毛|角)?/g;
    let sm;
    while ((sm = spoken.exec(text)) !== null) {
      const val = parseFloat(sm[1] + '.' + sm[2]);
      if (isFinite(val)) out.push({ value: Math.round(val * 100) / 100, raw: sm[0].trim(), index: sm.index });
    }
    const s = out.length ? text.replace(spoken, ' ') : text;
    const re = new RegExp(MONEY_RE.source, 'g');
    let m;
    while ((m = re.exec(s)) !== null) {
      // 中文数字必须带货币单位才算金额，避免"一句话"的"一"被误判
      const isCn = /[零〇一二两三四五六七八九十百千万]/.test(m[1]);
      if (isCn) {
        const hasUnit = /块钱|块|元|RMB|rmb|刀|毛|角/.test(m[0]) || /^(?:块钱|块|元|RMB|rmb|刀|毛|角)/.test(s.slice(m.index + m[0].length));
        if (!hasUnit) continue;
      }
      const val = parseAmountLoose(m[1]);
      if (val !== null && val > 0 && isFinite(val)) {
        out.push({ value: Math.round(val * 100) / 100, raw: m[0].trim(), index: m.index });
      }
    }
    return out.sort((a, b) => a.index - b.index);
  }

  // ---------- 收支关键词 ----------
  const INCOME_WORDS = ['工资', '薪水', '到账', '收到', '入账', '收入', '报销', '奖金', '红包', '返现', '退款', '卖', '兼职', '外快', '利息', '分红', '进项', '进账', '领', '发放', '闲鱼', '咸鱼'];
  const EXPENSE_WORDS = ['花', '买', '付', '支付', '交', '充', '还', '请客', '吃了', '吃', '用', '消费', '支', '出', '转账', '转给', '汇', '缴', '订', '打车', '点了', '开销', '花费', '支出'];

  // ---------- 分类关键词映射 ----------
  const CATEGORY_RULES = [
    ['餐饮', ['吃', '饭', '餐', '外卖', '奶茶', '咖啡', '早餐', '午餐', '晚餐', '夜宵', '点餐', '食堂', '火锅', '烧烤', '食品', '零食', '水果', '买菜', '菜', '喝', '酒', '肯德基', '麦当劳', '星巴克', '瑞幸']],
    ['交通', ['打车', '地铁', '公交', '加油', '停车', '高铁', '火车', '机票', '飞机', '车费', '滴滴', '出租', '过路费', '共享单车', '加油费', '车票']],
    ['购物', ['买', '淘宝', '京东', '拼多多', '超市', '商场', '衣服', '鞋', '数码', '手机', '电脑', '购物', '网购', '快递']],
    ['居住', ['房租', '水电', '物业', '电费', '水费', '燃气', '宽带', '房贷', '租金', '住宿', '酒店']],
    ['娱乐', ['电影', '游戏', 'KTV', '唱歌', '娱乐', '会员', '视频', '音乐', '门票', '旅游', '景区', '网红']],
    ['医疗', ['医院', '药', '看病', '体检', '挂号', '医疗', '牙', '诊所', '买药']],
    ['教育', ['学费', '书', '培训', '课程', '教育', '考试', '补习', '网课', '报名费']],
    ['人情', ['红包', '礼金', '请客', '随礼', '份子', '礼物', '送给', '转给', '借给', '还人情']],
    ['旅行', ['旅行', '出游', '机票', '酒店', '民宿', '景点', '度假']],
    ['工资', ['工资', '薪水', '发薪', '薪资', '月薪']],
    ['奖金', ['奖金', '年终奖', '绩效']],
    ['兼职', ['兼职', '外快', '副业', '接单', '稿费', '闲鱼', '咸鱼']],
    ['理财', ['理财', '基金', '股票', '利息', '分红', '收益', '投资']],
    ['红包', ['红包', '微信红包', '抢到']],
    ['报销', ['报销', '报销款']]
  ];

  function detectCategory(text, type, categories) {
    const allowed = (categories && categories[type]) || [];
    // 1) 自定义分类：分类名直接出现在文本里，优先命中
    const direct = allowed.find(c => c && c !== '其他' && text.indexOf(c) >= 0);
    if (direct) return direct;
    // 2) 内置规则
    for (const [cat, words] of CATEGORY_RULES) {
      if (words.some(w => text.indexOf(w) >= 0)) {
        if (allowed.length && allowed.indexOf(cat) >= 0) return cat;
        if (!allowed.length) return cat;
      }
    }
    return allowed[0] || '其他';
  }

  function detectType(text) {
    let incomeScore = 0, expenseScore = 0;
    INCOME_WORDS.forEach(w => { if (text.indexOf(w) >= 0) incomeScore++; });
    EXPENSE_WORDS.forEach(w => { if (text.indexOf(w) >= 0) expenseScore++; });
    if (/收入|到账|收到|工资|报销|退款|闲鱼|咸鱼|卖出|卖了/.test(text)) incomeScore += 2;
    if (/花了|付了|支出|消费|买了/.test(text)) expenseScore += 2;
    if (incomeScore > expenseScore) return 'income';
    if (expenseScore > incomeScore) return 'expense';
    return 'expense';
  }

  // ---------- 录入模式识别：单价×数量 / 闲鱼订单 ----------
  function unitMode(price, qty, raw) {
    if (!isFinite(price) || !isFinite(qty) || price <= 0 || qty <= 0) return { mode: 'direct' };
    const total = Math.round(price * qty * 100) / 100;
    return { mode: 'unit', unitPrice: price, quantity: qty, amount: total, unitRaw: raw };
  }

  function detectMode(text, feeRateDefault) {
    // 1) 闲鱼 / 咸鱼订单 —— 默认按「兼职」收入，金额为扣除手续费后的净额
    if (/闲鱼|咸鱼|闲魚|鹹魚|xianyu/i.test(text)) {
      const amounts = extractAmounts(text);
      const gross = amounts.length ? amounts.reduce((a, b) => b.value > a.value ? b : a).value : 0;
      let rate = (typeof feeRateDefault === 'number' && feeRateDefault > 0) ? feeRateDefault : 1.6;
      const rm = text.match(/(?:手续费|费率|抽成|佣金)\s*[¥￥]?\s*(\d+(?:\.\d{1,2})?)\s*%/);
      if (rm) rate = parseFloat(rm[1]);
      const feeYuan = Math.round(gross * rate) / 100;           // 元，保留2位
      const net = Math.round((gross - feeYuan) * 100) / 100;    // 元
      return {
        mode: 'xianyu', type: 'income', categoryHint: '兼职',
        gross, feeRate: rate, fee: Math.round(feeYuan * 100), amount: net,
        modeNote: `闲鱼成交额¥${gross.toFixed(2)} 手续费¥${feeYuan.toFixed(2)}`
      };
    }
    // 2) 单价 × 数量
    let m = text.match(/(\d+(?:\.\d{1,2})?)\s*[×xX*乘]\s*(\d+(?:\.\d{1,2})?)/);
    if (m) return unitMode(parseFloat(m[1]), parseFloat(m[2]), m[0]);
    m = text.match(/单价\s*[¥￥]?\s*(\d+(?:\.\d{1,2})?)[^\d]{0,8}数量\s*[:：]?\s*(\d+(?:\.\d{1,2})?)/);
    if (m) return unitMode(parseFloat(m[1]), parseFloat(m[2]), m[0]);
    // 口语单价："每个12块5" / "每斤8块8" —— 尾数当角，单价=12.5
    const spokenUnit = /每[个件份斤瓶本]\s*(\d+(?:\.\d{1,2})?)\s*(?:块钱|块|元)\s*(\d)(?:\s*[毛角])?/;
    const su = text.match(spokenUnit);
    if (su) {
      const price = parseFloat(su[1] + '.' + su[2]);
      // 数量：优先"买了/买N个"，再退回句首数字
      const qm = text.match(/(?:买|买了|要|来)\s*(\d+(?:\.\d{1,2})?)\s*[个件份斤瓶本]/) || text.match(/(\d+(?:\.\d{1,2})?)\s*[个件份斤瓶本]/);
      const qty = qm ? parseFloat(qm[1]) : 1;
      return unitMode(price, qty, su[0] + (qm ? qm[0] : ''));
    }
    m = text.match(/(\d+(?:\.\d{1,2})?)\s*(?:块钱|块|元)?\s*(?:一个|一件|一份|每[个件份斤瓶本])[^\d]{0,8}(?:买|要|来|买了|共)?\s*(\d+(?:\.\d{1,2})?)\s*[个件份斤瓶本]/);
    if (m) return unitMode(parseFloat(m[1]), parseFloat(m[2]), m[0]);
    m = text.match(/(?:买|要|来|买了)\s*(\d+(?:\.\d{1,2})?)\s*[个件份斤瓶本][^\d]{0,8}(\d+(?:\.\d{1,2})?)\s*(?:块钱|块|元)?\s*(?:一个|一件|每[个件份])?/);
    if (m) return unitMode(parseFloat(m[2]), parseFloat(m[1]), m[0]);
    return { mode: 'direct' };
  }

  // ---------- 日期提取 ----------
  function detectDate(text) {
    const now = new Date();
    const fmt = d => {
      const y = d.getFullYear(), m = String(d.getMonth() + 1).padStart(2, '0'), day = String(d.getDate()).padStart(2, '0');
      return y + '-' + m + '-' + day;
    };
    const shift = n => { const d = new Date(now); d.setDate(d.getDate() + n); return fmt(d); };
    if (/前天/.test(text)) return shift(-2);
    if (/昨天/.test(text)) return shift(-1);
    if (/今天|今日/.test(text)) return shift(0);
    const md = text.match(/(\d{1,2})\s*月\s*(\d{1,2})\s*[日号]?/);
    if (md) {
      let m = parseInt(md[1], 10), d = parseInt(md[2], 10);
      if (m >= 1 && m <= 12 && d >= 1 && d <= 31) return fmt(new Date(now.getFullYear(), m - 1, d));
    }
    return fmt(now);
  }

  // ---------- 账户提示 ----------
  function detectAccount(text, accounts) {
    if (!Array.isArray(accounts)) return null;
    for (const a of accounts) {
      if (a.deleted) continue;
      if (text.indexOf(a.name) >= 0) return a.id;
    }
    const hints = { '微信': '微信', '支付宝': '支付宝', '现金': '现金', '银行卡': '银行卡', '信用卡': '信用卡' };
    for (const key of Object.keys(hints)) {
      if (text.indexOf(key) >= 0) {
        const found = accounts.find(a => !a.deleted && a.name.indexOf(key) >= 0);
        if (found) return found.id;
      }
    }
    return null;
  }

  // ---------- 备注清洗 ----------
  function cleanNote(text, amountRaw) {
    let s = text.trim();
    if (amountRaw) s = s.replace(amountRaw, '');
    s = s.replace(/[，。！？、；,!?;]/g, ' ').replace(/\s+/g, ' ').trim();
    return s.slice(0, 60);
  }

  // ---------- 主入口 ----------
  function parse(text, context) {
    context = context || {};
    const cats = context.categories || { expense: ['餐饮', '交通', '购物', '其他'], income: ['工资', '奖金', '其他'] };
    const accounts = context.accounts || [];
    const clean = String(text || '').trim();
    if (!clean) return { ok: false, error: '请输入内容' };

    const amounts = extractAmounts(clean);
    const modeInfo = detectMode(clean, context.feeRate);
    if (!amounts.length && modeInfo.mode !== 'xianyu') return { ok: false, error: '没有识别到金额，请补充金额后重试' };

    const amountObj = amounts.length ? amounts.reduce((a, b) => b.value > a.value ? b : a) : { value: 0, raw: '' };
    let type = modeInfo.type || detectType(clean);
    if (modeInfo.mode === 'xianyu') type = 'income';
    const allowed = cats[type] || [];
    const category = (modeInfo.categoryHint && allowed.indexOf(modeInfo.categoryHint) >= 0)
      ? modeInfo.categoryHint : detectCategory(clean, type, cats);
    const finalAmount = modeInfo.mode === 'direct' ? amountObj.value : modeInfo.amount;
    if (!isFinite(finalAmount) || finalAmount <= 0) return { ok: false, error: '没有识别到有效金额' };

    let note = cleanNote(clean, modeInfo.mode === 'direct' ? amountObj.raw : (modeInfo.unitRaw || ''));
    if (modeInfo.modeNote) note = modeInfo.modeNote + (note ? ' · ' + note : '');

    const modeLabel = { direct: '直接金额', unit: '单价×数量', xianyu: '闲鱼订单' }[modeInfo.mode] || '直接金额';
    const confidence = {
      amount: modeInfo.mode === 'direct' ? (amounts.length ? 0.95 : 0) : 0.9,
      type: (INCOME_WORDS.some(w => clean.indexOf(w) >= 0) || EXPENSE_WORDS.some(w => clean.indexOf(w) >= 0)) ? 0.9 : 0.6,
      category: (allowed.indexOf(category) >= 0 && CATEGORY_RULES.some(([c, ws]) => c === category && ws.some(w => clean.indexOf(w) >= 0))) ? 0.9 : 0.55
    };
    return {
      ok: true,
      type,
      amount: finalAmount,                                              // 元（入账金额：unit=总价, xianyu=净额）
      amountYuan: Number(finalAmount).toFixed(2).replace(/\.00$/, ''),
      category,
      note,
      date: detectDate(clean),
      accountId: detectAccount(clean, accounts),
      rawText: clean,
      mode: modeInfo.mode,
      modeLabel,
      unitPrice: modeInfo.unitPrice,                                    // 元
      quantity: modeInfo.quantity,
      gross: modeInfo.gross,                                            // 元（闲鱼成交额）
      feeRate: modeInfo.feeRate,                                        // %
      fee: modeInfo.fee,                                                // 分
      allAmounts: amounts,
      confidence
    };
  }

  /**
   * 多笔解析：把「今天早餐15元，午餐30块，晚餐25；昨天公交2元」拆成多笔。
   * 按 换行 / 分号 / 句号 / 逗号 / 顿号 切分成短句，每句独立 parse。
   * 日期词（今天/昨天）由 detectDate 逐句解析；无日期词时继承上文出现过的日期词。
   */
  function parseMulti(text, context) {
    context = context || {};
    const clean = String(text || '').trim();
    if (!clean) return { ok: false, error: '请输入内容', items: [] };
    const segments = clean
      .split(/[\n\r]+|[；;。，,、]+/)
      .map(s => s.trim())
      .filter(s => s.length > 0);
    const items = [];
    let lastDate = null; // 上文最近一次显式日期词解析出的日期
    segments.forEach(seg => {
      const r = parse(seg, context);
      if (!r.ok) return;
      const hasDateWord = /(今天|今日|昨天|昨日|前天|明天|明日|\d{1,2}\s*月)/.test(seg);
      if (hasDateWord) lastDate = r.date;
      else if (lastDate) r.date = lastDate; // 无日期词：继承上文日期
      // 去掉句首的时间词/连接词（可带"我"前缀），如"我今天兼职收入" → "我兼职收入"
      let nt = (r.note || '').trim();
      nt = nt.replace(/^我?(今天|今日|昨天|昨日|前天|明天|明日)/, m => m.startsWith('我') ? '我' : '');
      nt = nt.replace(/^(然后|接着|还有|以及|另外)[，,、]?\s*/, '').trim();
      r.note = nt || r.note;
      items.push(r);
    });
    if (!items.length) return { ok: false, error: '没有识别到有效金额，请检查输入', items: [] };
    return { ok: true, items, count: items.length };
  }

  global.Extract = { parse, parseMulti, extractAmounts, cnNumberToValue, parseAmountLoose, detectType, detectCategory, detectDate, detectAccount, detectMode };
})(window);
