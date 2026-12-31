/* ============================================================
 * 轻账本 · 智能提取引擎 (extract.js)  v17 智能日期版
 * ------------------------------------------------------------
 * 纯前端、不上云：输入一句话，提取 {金额, 收支, 分类, 备注, 日期, 账户}
 * 以及录入模式 {单价×数量, 闲鱼订单}，输出带 confidence 与 details，
 * 供用户确认后再录入（绝不自动写入）。
 *
 * v17 关键修复（用户反馈）：
 *  1) 日期数字不再被当金额：先识别并 mask 掉日期片段，再做金额提取。
 *     "26年11月1日，早餐2元" -> 日期2026-11-01、金额2（旧版会误取26）。
 *  2) 日期不再残留在备注：mask 后的文本才进入备注清洗。
 *  3) 日期规则大幅补全：两位年份、M月D日/号、N号补当前月、
 *     上/下/本月N号、上/本周X、星期X、N天前/周前/月前、中文数字。
 *  4) 收支语义规则：充值=支出、收入=收益、闲鱼/咸鱼卖=收入、
 *     采购=支出、卖=收入、买在交易语境=收入（日常=支出）。
 *
 * 覆盖场景：
 *  - "今天中午吃饭花了35块5"        -> 支出 35.5 餐饮
 *  - "26年11月1日，早餐2元"          -> 2026-11-01 支出 2 餐饮
 *  - "上个月3号，工资5000"           -> 上月3号 收入 5000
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

  // ---------- 金额提取 ----------
  const MONEY_RE = /([¥￥]?\s*\d+(?:\.\d{1,2})?|[零〇一二两三四五六七八九十百千万]+(?:\s*点\s*[零〇一二两三四五六七八九]+)?)\s*(?:块钱|块|元| RMB|rmb|刀)?/g;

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

  // ================= v17 日期解析 =================
  const WEEK_MAP = { '日': 0, '天': 0, '一': 1, '二': 2, '三': 3, '四': 4, '五': 5, '六': 6, '1': 1, '2': 2, '3': 3, '4': 4, '5': 5, '6': 6, '7': 7 };
  const NUM = '([零〇一二两三四五六七八九十]{1,4}|\\d{1,4})';

  function cnToNum(s) {
    if (s == null) return null;
    if (/^\d+$/.test(s)) return parseInt(s, 10);
    const v = cnNumberToValue(s);
    return (v === null || v === 0) ? null : v;
  }

  /**
   * 解析文本中的日期，返回 { date:'YYYY-MM-DD', raws:[匹配到的日期片段] }。
   * raws 用于把日期从金额提取与备注中屏蔽，避免日期数字被当金额/留在备注。
   */
  function detectDateDetail(text, now) {
    now = now || new Date();
    const Y = now.getFullYear(), M = now.getMonth() + 1, D = now.getDate();
    const pad = n => String(n).padStart(2, '0');
    const fmt = (y, m, d) => {
      // v21.8 修复：目标月天数不足时（如「上个月31号」遇 2 月）钳到当月最后一天，避免溢出到下月
      const maxD = new Date(y, m, 0).getDate();
      const dt = new Date(y, m - 1, Math.max(1, Math.min(d, maxD)));
      return dt.getFullYear() + '-' + pad(dt.getMonth() + 1) + '-' + pad(dt.getDate());
    };
    const shiftDays = n => { const d = new Date(Y, M - 1, D + n); return fmt(d.getFullYear(), d.getMonth() + 1, d.getDate()); };
    const addMonths = (y, m, n) => { const d = new Date(y, m - 1 + n, 1); return [d.getFullYear(), d.getMonth() + 1]; };

    const cands = [];
    const add = (re, fn, pri) => {
      const m = re.exec(text);
      if (!m) return;
      let date = null;
      try { date = fn(m); } catch (e) { date = null; }
      if (date) cands.push({ date, raw: m[0], start: m.index, end: m.index + m[0].length, pri });
    };

    // A. Y年M月D日 / 两位年份补 20xx（26年 -> 2026）
    add(new RegExp(NUM + '\\s*年\\s*' + NUM + '\\s*月\\s*' + NUM + '\\s*[日号]'), m => {
      let y = cnToNum(m[1]); if (y == null) return null;
      if (y < 100) y += 2000;
      const mo = cnToNum(m[2]), d = cnToNum(m[3]);
      if (mo == null || d == null || mo < 1 || mo > 12 || d < 1 || d > 31) return null;
      return fmt(y, mo, d);
    }, 100);

    // B. 上上月/上月/下月/本月/这月 N号
    add(new RegExp('(上上|上|下下|下|本|这|当)\\s*个?月\\s*' + NUM + '\\s*[日号]'), m => {
      const p = m[1], d = cnToNum(m[2]);
      if (d == null || d < 1 || d > 31) return null;
      const off = p === '上上' ? -2 : p === '上' ? -1 : p === '下下' ? 2 : p === '下' ? 1 : 0;
      const [yy, mm] = addMonths(Y, M, off);
      return fmt(yy, mm, d);
    }, 95);

    // C. 上上周X/上周X/本周X/这周X/下周X/周X/星期X
    add(new RegExp('(上上|上|下下|下|本|这|当)?\\s*(?:周|星期)\\s*([日天一二三四五六1-7])'), m => {
      const p = m[1] || '', w = WEEK_MAP[m[2]];
      if (w === undefined) return null;
      const curDow = (now.getDay() + 6) % 7; // 0=周一
      const monday = new Date(Y, M - 1, D - curDow);
      const off = p === '上上' ? -2 : p === '上' ? -1 : p === '下下' ? 2 : p === '下' ? 1 : 0;
      const dayIdx = (w === 0) ? 6 : w - 1; // 周一=0 ... 周六=5 周日=6
      const target = new Date(monday.getFullYear(), monday.getMonth(), monday.getDate() + off * 7 + dayIdx);
      return fmt(target.getFullYear(), target.getMonth() + 1, target.getDate());
    }, 92);

    // D. M月D日 / M月D号（补当前年）
    add(new RegExp(NUM + '\\s*月\\s*' + NUM + '\\s*[日号]'), m => {
      const mo = cnToNum(m[1]), d = cnToNum(m[2]);
      if (mo == null || d == null || mo < 1 || mo > 12 || d < 1 || d > 31) return null;
      return fmt(Y, mo, d);
    }, 90);

    // E. N天前 / N周前 / N个月前
    add(new RegExp(NUM + '\\s*天\\s*前'), m => { const n = cnToNum(m[1]); return n == null ? null : shiftDays(-n); }, 88);
    add(new RegExp(NUM + '\\s*周\\s*前'), m => { const n = cnToNum(m[1]); return n == null ? null : shiftDays(-7 * n); }, 88);
    add(new RegExp(NUM + '\\s*个?月\\s*前'), m => { const n = cnToNum(m[1]); if (n == null) return null; const [yy, mm] = addMonths(Y, M, -n); return fmt(yy, mm, D); }, 88);

    // F. 相对词
    const rels = [[/大前天/, -3], [/前天/, -2], [/昨天|昨日/, -1], [/今天|今日|当日|当天/, 0], [/明天|明日/, 1], [/后天/, 2], [/大后天/, 3]];
    for (const [re, off] of rels) {
      const m = re.exec(text);
      if (m) { cands.push({ date: shiftDays(off), raw: m[0], start: m.index, end: m.index + m[0].length, pri: 85 }); break; }
    }

    // G. 上个月/下个月（无具体日）-> 同日
    add(/(上上|上|下下|下)\s*个月/, m => {
      const p = m[1];
      const off = p === '上上' ? -2 : p === '上' ? -1 : p === '下下' ? 2 : 1;
      const [yy, mm] = addMonths(Y, M, off);
      return fmt(yy, mm, D);
    }, 80);

    // H. 单号 N号/N日（补当前月）—— 最低优先级，避免抢走上面更完整的匹配
    add(new RegExp(NUM + '\\s*[日号]'), m => {
      const d = cnToNum(m[1]);
      if (d == null || d < 1 || d > 31) return null;
      return fmt(Y, M, d);
    }, 50);

    if (!cands.length) return { date: fmt(Y, M, D), raws: [] };
    cands.sort((a, b) => b.pri - a.pri || a.start - b.start);
    const best = cands[0];
    // 收集所有互不重叠的日期片段用于 mask（长的优先，避免"26年11月1日"里的"1日"重复）
    const raws = [];
    const spans = cands.slice().sort((a, b) => a.start - b.start || (b.end - b.start) - (a.end - a.start));
    let cursor = -1;
    for (const c of spans) {
      if (c.start >= cursor) { raws.push(c.raw); cursor = c.end; }
    }
    return { date: best.date, raws };
  }

  function detectDate(text) { return detectDateDetail(text).date; }

  /** 把日期片段从文本里抹成空格（保持其它字符原样），供金额/备注使用。 */
  function maskRaws(text, raws) {
    let s = text;
    (raws || []).forEach(r => { if (r) s = s.split(r).join(' '); });
    return s;
  }

  // ---------- 收支关键词 ----------
  const INCOME_WORDS = ['工资', '薪水', '到账', '收到', '入账', '收入', '报销', '奖金', '红包', '返现', '退款', '卖', '兼职', '外快', '利息', '分红', '进项', '进账', '领', '发放', '闲鱼', '咸鱼', '收益'];
  const EXPENSE_WORDS = ['花', '买', '付', '支付', '交', '充', '还', '请客', '吃了', '吃', '用', '消费', '支', '出', '转账', '转给', '汇', '缴', '订', '打车', '点了', '开销', '花费', '支出', '采购', '进货'];
  // 交易/项目语境：此时"买/卖"都按收入流水处理
  const PROJECT_CONTEXT = /闲鱼|咸鱼|闲魚|鹹魚|二手|转卖|低买高卖|倒卖|带货|成本|售价|进价|利润|收益|返利|佣金|抽成|项目/;

  function detectType(text) {
    // 强语义规则（先命中先返回）
    if (/(收入|收益|到账|进账|返利|佣金|分红)/.test(text)) return 'income';
    if (/(闲鱼|咸鱼|闲魚|鹹魚)/.test(text)) return 'income';
    if (/(卖出|售出|卖了|转卖|卖)/.test(text)) return 'income';
    if (/(充值|预充值|预付款)/.test(text)) return 'expense';
    if (/(采购|进货|购入|入库)/.test(text)) return 'expense';
    if (/(买|买了)/.test(text)) return PROJECT_CONTEXT.test(text) ? 'income' : 'expense';
    // 打分兜底
    let incomeScore = 0, expenseScore = 0;
    INCOME_WORDS.forEach(w => { if (text.indexOf(w) >= 0) incomeScore++; });
    EXPENSE_WORDS.forEach(w => { if (text.indexOf(w) >= 0) expenseScore++; });
    if (/花了|付了|支出|消费|买了/.test(text)) expenseScore += 2;
    if (incomeScore > expenseScore) return 'income';
    if (expenseScore > incomeScore) return 'expense';
    return 'expense';
  }

  // ---------- 分类关键词映射 ----------
  const CATEGORY_RULES = [
    ['餐饮', ['吃', '饭', '餐', '外卖', '奶茶', '咖啡', '早餐', '午餐', '晚餐', '夜宵', '点餐', '食堂', '火锅', '烧烤', '食品', '零食', '水果', '买菜', '菜', '喝', '酒', '肯德基', '麦当劳', '星巴克', '瑞幸']],
    ['交通', ['打车', '地铁', '公交', '加油', '停车', '高铁', '火车', '机票', '飞机', '车费', '滴滴', '出租', '过路费', '共享单车', '加油费', '车票']],
    ['购物', ['买', '淘宝', '京东', '拼多多', '超市', '商场', '衣服', '鞋', '数码', '手机', '电脑', '购物', '网购', '快递', '采购']],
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
    const direct = allowed.find(c => c && c !== '其他' && text.indexOf(c) >= 0);
    if (direct) return direct;
    for (const [cat, words] of CATEGORY_RULES) {
      if (words.some(w => text.indexOf(w) >= 0)) {
        if (allowed.length && allowed.indexOf(cat) >= 0) return cat;
        if (!allowed.length) return cat;
      }
    }
    // v20.8 收入未命中具体分类时默认「兼职」
    if (type === 'income' && (!allowed.length || allowed.indexOf('兼职') >= 0)) return '兼职';
    return allowed[0] || '其他';
  }

  // ---------- 录入模式识别 ----------
  function unitMode(price, qty, raw) {
    if (!isFinite(price) || !isFinite(qty) || price <= 0 || qty <= 0) return { mode: 'direct' };
    const total = Math.round(price * qty * 100) / 100;
    return { mode: 'unit', unitPrice: price, quantity: qty, amount: total, unitRaw: raw };
  }

  function detectMode(text, feeRateDefault) {
    if (/闲鱼|咸鱼|闲魚|鹹魚|xianyu/i.test(text)) {
      const amounts = extractAmounts(text);
      const gross = amounts.length ? amounts.reduce((a, b) => b.value > a.value ? b : a).value : 0;
      let rate = (typeof feeRateDefault === 'number' && feeRateDefault > 0) ? feeRateDefault : 1.6;
      const rm = text.match(/(?:手续费|费率|抽成|佣金)\s*[¥￥]?\s*(\d+(?:\.\d{1,2})?)\s*%/);
      if (rm) rate = parseFloat(rm[1]);
      const feeYuan = Math.round(gross * rate) / 100;
      const net = Math.round((gross - feeYuan) * 100) / 100;
      return {
        mode: 'xianyu', type: 'income', categoryHint: '兼职',
        gross, feeRate: rate, fee: Math.round(feeYuan * 100), amount: net,
        modeNote: `闲鱼成交额¥${gross.toFixed(2)} 手续费¥${feeYuan.toFixed(2)}`
      };
    }
    let m = text.match(/(\d+(?:\.\d{1,2})?)\s*[×xX*乘]\s*(\d+(?:\.\d{1,2})?)/);
    if (m) return unitMode(parseFloat(m[1]), parseFloat(m[2]), m[0]);
    m = text.match(/单价\s*[¥￥]?\s*(\d+(?:\.\d{1,2})?)[^\d]{0,8}数量\s*[:：]?\s*(\d+(?:\.\d{1,2})?)/);
    if (m) return unitMode(parseFloat(m[1]), parseFloat(m[2]), m[0]);
    const spokenUnit = /每[个件份斤瓶本]\s*(\d+(?:\.\d{1,2})?)\s*(?:块钱|块|元)\s*(\d)(?:\s*[毛角])?/;
    const su = text.match(spokenUnit);
    if (su) {
      const price = parseFloat(su[1] + '.' + su[2]);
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

    // ★ v17：先解析并屏蔽日期，日期数字不再进入金额提取，也不残留备注
    const dateInfo = detectDateDetail(clean);
    const masked = maskRaws(clean, dateInfo.raws);

    const amounts = extractAmounts(masked);
    const modeInfo = detectMode(masked, context.feeRate);
    if (!amounts.length && modeInfo.mode !== 'xianyu') return { ok: false, error: '没有识别到金额，请补充金额后重试' };

    const amountObj = amounts.length ? amounts.reduce((a, b) => b.value > a.value ? b : a) : { value: 0, raw: '' };
    let type = modeInfo.type || detectType(masked);
    if (modeInfo.mode === 'xianyu') type = 'income';
    const allowed = cats[type] || [];
    const category = (modeInfo.categoryHint && allowed.indexOf(modeInfo.categoryHint) >= 0)
      ? modeInfo.categoryHint : detectCategory(masked, type, cats);
    const finalAmount = modeInfo.mode === 'direct' ? amountObj.value : modeInfo.amount;
    if (!isFinite(finalAmount) || finalAmount <= 0) return { ok: false, error: '没有识别到有效金额' };

    let note = cleanNote(masked, modeInfo.mode === 'direct' ? amountObj.raw : (modeInfo.unitRaw || ''));
    if (modeInfo.modeNote) note = modeInfo.modeNote + (note ? ' · ' + note : '');

    const modeLabel = { direct: '直接金额', unit: '单价×数量', xianyu: '闲鱼订单' }[modeInfo.mode] || '直接金额';
    const confidence = {
      amount: modeInfo.mode === 'direct' ? (amounts.length ? 0.95 : 0) : 0.9,
      type: (INCOME_WORDS.some(w => masked.indexOf(w) >= 0) || EXPENSE_WORDS.some(w => masked.indexOf(w) >= 0)) ? 0.9 : 0.6,
      category: (allowed.indexOf(category) >= 0 && CATEGORY_RULES.some(([c, ws]) => c === category && ws.some(w => masked.indexOf(w) >= 0))) ? 0.9 : 0.55
    };
    return {
      ok: true,
      type,
      amount: finalAmount,
      amountYuan: Number(finalAmount).toFixed(2).replace(/\.00$/, ''),
      category,
      note,
      date: dateInfo.date,
      dateRaws: dateInfo.raws,
      accountId: detectAccount(masked, accounts),
      rawText: clean,
      mode: modeInfo.mode,
      modeLabel,
      unitPrice: modeInfo.unitPrice,
      quantity: modeInfo.quantity,
      gross: modeInfo.gross,
      feeRate: modeInfo.feeRate,
      fee: modeInfo.fee,
      allAmounts: amounts,
      confidence
    };
  }

  /** "预付款充值300收入200" -> 在第二个金额前的"收入"处切开成两笔（含"或者"的列举式不拆）。 */
  function splitIncomeMarkers(text) {
    if (/或者|或是|或者是|或/.test(text)) return text;
    return text.replace(/(\d+(?:\.\d{1,2})?)\s*(元|块|块钱)?\s*(收入)/g, (m, n, u, kw) => n + (u || '') + '；' + kw);
  }

  /**
   * 多笔解析："26年11月1日，早餐2元。预付款充值300收入200；昨天公交2元"
   * 按 换行/分号/句号/逗号/顿号 切分成短句，每句独立 parse。
   * 日期词（今天/昨天/具体日期）由 detectDateDetail 逐句解析；无日期词的句子继承上文最近日期。
   */
  function parseMulti(text, context) {
    context = context || {};
    const raw = String(text || '').trim();
    if (!raw) return { ok: false, error: '请输入内容', items: [] };
    const clean = splitIncomeMarkers(raw);
    const segments = clean
      .split(/[\n\r]+|[；;。，,、]+/)
      .map(s => s.trim())
      .filter(s => s.length > 0);
    const items = [];
    let lastDate = null;
    segments.forEach(seg => {
      const di = detectDateDetail(seg);
      if (di.raws.length) lastDate = di.date;       // 先记日期，即便该句无金额
      const r = parse(seg, context);
      if (!r.ok) return;
      if (!di.raws.length && lastDate) r.date = lastDate; // 无日期词：继承上文
      let nt = (r.note || '').trim();
      nt = nt.replace(/^我?(今天|今日|昨天|昨日|前天|明天|明日)/, m => m.startsWith('我') ? '我' : '');
      nt = nt.replace(/^(然后|接着|还有|以及|另外)[，,、]?\s*/, '').trim();
      r.note = nt || r.note;
      items.push(r);
    });
    if (!items.length) return { ok: false, error: '没有识别到有效金额，请检查输入', items: [] };
    return { ok: true, items, count: items.length };
  }

  global.Extract = {
    parse, parseMulti, extractAmounts, cnNumberToValue, parseAmountLoose,
    detectType, detectCategory, detectDate, detectDateDetail, detectAccount, detectMode, maskRaws
  };
})(window);
