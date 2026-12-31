/* ============================================================
 * 轻账本 · GitHub 同步层 (sync.js)  v4 — 多账本 + 注册表 + 加密
 * ------------------------------------------------------------
 * 唯一连接方式：GitHub 私有仓库 + Contents API。不上任何云。
 *
 * 远程结构（每个账本）：
 *   主仓库（全局 github 配置）：
 *     registry/books.json          账本注册表（不含 token/密码）
 *   账本 A（books/<id>/）：
 *     manifest.json                版本索引 + 各块 sha + 加密标志/校验器
 *     records/accounts/liabilities/loans/meta.json   数据块（可加密）
 *   账本 B（另一个仓库/目录）…      每个账本可有独立的 owner/repo/token
 *
 * 健壮性：
 *  A. 分块独立 SHA 乐观锁，冲突隔离。
 *  B. manifest 记录各块 sha + schemaVersion，版本守卫防新数据被旧结构覆盖。
 *  C. 加密账本：块上传前 AES-GCM 加密，密码不上传；manifest 带 verifier。
 *  D. 本地优先 + 离线队列 + 指数退避 + 合并后续传。
 *  E. 换设备：用同一 PAT 从主仓库拉注册表，恢复账本列表。
 * ============================================================ */
(function (global) {
  'use strict';

  const API = 'https://api.github.com';
  const sleep = ms => new Promise(r => setTimeout(r, ms));

  function configured(cfg) { const g = cfg.github || {}; return !!(g.owner && g.repo && g.token); }

  // ================= v8.0 隐私与访问权限 =================
  // 权限强制源 = GitHub 仓库协作者角色（服务端 403 兜底，应用内不另建可绕过的软权限表）。
  // 角色映射：admin→owner(所有者)、push/maintain→editor(编辑)、pull/triage→viewer(只读)、none→无权限。
  // 一次 GET /repos/{owner}/{repo} 同时拿到 private 与 permissions，短缓存避免限流。
  const ROLE = { OWNER: 'owner', EDITOR: 'editor', VIEWER: 'viewer', NONE: 'none' };
  const ROLE_LABEL = { owner: '所有者', editor: '编辑', viewer: '只读', none: '无权限' };
  const _accessCache = new Map();
  const ACCESS_TTL = 60000;
  function _accessKey(ctx) { const g = ctx.github || {}; return [g.owner, g.repo, g.token].join('|'); }
  function roleFromPerm(d) {
    const p = (d && d.permissions) || {};
    if (p.admin) return ROLE.OWNER;
    if (p.push || p.maintain) return ROLE.EDITOR;
    if (p.pull || p.triage) return ROLE.VIEWER;
    return ROLE.NONE;
  }
  // 探测某仓库（ctx）的私有性与当前 token 用户的角色。
  async function checkRepoAccess(ctx, force) {
    const g = (ctx && ctx.github) || {};
    if (!(g.owner && g.repo && g.token)) return { ok: false, error: '仓库信息不完整', role: ROLE.NONE };
    const key = _accessKey(ctx);
    const cached = _accessCache.get(key);
    if (!force && cached && Date.now() - cached.at < ACCESS_TTL) return cached.data;
    try {
      const owner = encodeURIComponent(g.owner), repo = encodeURIComponent(g.repo);
      const r = await requestWithRetry('/repos/' + owner + '/' + repo, { method: 'GET' }, ctx);
      const d = r.data || {};
      const role = roleFromPerm(d);
      const data = {
        ok: true,
        private: !!d.private,
        role,
        roleName: d.role_name || role,
        canWrite: role === ROLE.OWNER || role === ROLE.EDITOR,
        canAdmin: role === ROLE.OWNER,
        fullName: d.full_name || (g.owner + '/' + g.repo),
        error: null
      };
      _accessCache.set(key, { at: Date.now(), data });
      return data;
    } catch (e) {
      return { ok: false, error: e.message || String(e), role: ROLE.NONE };
    }
  }
  // ================= v17 密码权威判据 =================
  // 问题背景：旧逻辑"本地 verifier 优先 + 每次同步重新造锁覆盖云端"，会导致
  // 某台设备内存密码不同就把云端锁改成它那套，而本地锁又永远不刷新——
  // 于是出现"安卓一个密码、苹果另一套密码"且两端各认各的、永不收敛。
  // 根治：以【能否用输入密码解开云端数据密文】为唯一权威判据。数据块是
  // 用真实密码 AES-GCM 加密的，不受 verifier 污染影响；解开即密码正确。
  // 成功时用正确密码重建 verifier 并写回本地+云端，自愈历史分叉。
  // 返回 { ok, verifier, manifest, hasEncryptedData, reason }
  async function judgePasswordByCloudData(ctx, pwd, manifest) {
    const bp = basePath(ctx);
    manifest = manifest || await fetchFile(bp + '/manifest.json', ctx);
    const blocks = (manifest && manifest.data && manifest.data.blocks) || null;
    const keys = blocks ? Object.keys(blocks) : [];
    let sawEncrypted = false;
    for (const k of keys) {
      try {
        const f = await fetchFile(bp + '/' + k + '.json', ctx);
        if (f && f.data && f.data.__enc === 1) {
          sawEncrypted = true;
          try {
            const plain = await Crypto2.decrypt(f.data, pwd);
            if (plain) return { ok: true, verifier: await Crypto2.makeVerifier(pwd), manifest };
          } catch (_) { /* 该块密码不符，试下一个 */ }
        }
      } catch (_) { /* 单块拉取失败，继续试其余块 */ }
    }
    return { ok: false, manifest, hasEncryptedData: sawEncrypted };
  }

  // v17：加密账本验密（进入账本 / 删除二次确认共用）。
  // 有网+仓库：以云端数据密文为权威 → 解开即通过并自愈 verifier；解不开即拒绝。
  // 无网/空账本/拉取失败：回退 verifier（本地优先，其次远程），保证离线可用。
  async function verifyBookPassword(book, pwd) {
    if (!book) return { ok: false, error: '账本不存在' };
    if (!book.encrypted) return { ok: true };
    if (!pwd) return { ok: false, error: '请输入账本密码' };
    // 本会话已用同一密码解锁过 → 直接通过
    if (Store.hasBookPassword(book.id) && Store.getBookPassword(book.id) === pwd) return { ok: true };

    const cfg = await Store.getConfig();
    const ctx = ctxForBook(cfg, book);
    const online = (typeof navigator === 'undefined' || navigator.onLine !== false)
      && !!(ctx.github.owner && ctx.github.repo && ctx.github.token);

    if (online) {
      try {
        const j = await judgePasswordByCloudData(ctx, pwd);
        if (j.ok) {
          const good = j.verifier;
          // 自愈本地锁：无论本机旧锁是否被污染，都更新成正确校验器
          try {
            if (JSON.stringify(book.verifier) !== JSON.stringify(good)) {
              await Store.updateBook(book.id, { verifier: good });
              book.verifier = good;
            }
          } catch (_) {}
          // 自愈云端锁：若远程 verifier 解不开正确密码，后台改正（失败不影响进入）
          const mf = j.manifest;
          if (mf && mf.data && mf.data.verifier) {
            const remoteOk = await Crypto2.verifyPassword(mf.data.verifier, pwd);
            if (!remoteOk) {
              (async () => {
                try {
                  const fresh = await fetchFile(basePath(ctx) + '/manifest.json', ctx);
                  const obj = fresh && fresh.data ? Object.assign({}, fresh.data) : makeManifest(ctx, {}, book);
                  obj.encrypted = true; obj.verifier = good;
                  await writeFile(basePath(ctx) + '/manifest.json', ctx, obj, fresh ? fresh.sha : null, '校正账本密码校验器');
                } catch (_) {}
              })();
            }
          }
          return { ok: true };
        }
        // v17.2：数据密文解不开，但可能是【存量改密码账本】——校验器已是新密码、数据块还停留在旧密码。
        // 此时若直接判"密码错误"，用户会永远进不去、账本无内存密码→同步永远跳过→"从未同步"死锁。
        // 判定办法：查 verifier（本地优先、其次云端），能解开输入密码 = 用户当下的合法密码，放行并在
        // 后台把云端数据块用该密码重加密自愈；verifier 也解不开 = 真密码错误，拒绝（不误伤）。
        if (j.hasEncryptedData) {
          let vfy = book.verifier || null;
          if (!vfy) {
            try {
              const mf = j.manifest || await fetchFile(basePath(ctx) + '/manifest.json', ctx);
              vfy = mf && mf.data && mf.data.verifier ? mf.data.verifier : null;
            } catch (_) {}
          }
          let verifierOk = false;
          if (vfy) { try { verifierOk = await Crypto2.verifyPassword(vfy, pwd); } catch (_) {} }
          if (verifierOk) {
            // 合法密码，但云端块仍是旧密码加密 → 放行。进入后 syncBook 的逐块兜底自愈
            // 会用当前密码重推解不开的块（见 syncBook 中 remoteUnreadable 分支），并校正校验器。
            const good = await Crypto2.makeVerifier(pwd);
            try { await Store.updateBook(book.id, { verifier: good }); book.verifier = good; } catch (_) {}
            return { ok: true, legacyRekey: true };
          }
          return { ok: false, error: '密码不正确（无法解开云端账目数据）' };
        }
        // 无加密数据块（空账本/纯本机）→ 落到下方 verifier 回退
      } catch (_) { /* 网络异常 → 回退 verifier */ }
    }

    // ---- 回退：verifier 校验（本地优先，其次远程），保证离线可用 ----
    let verifier = book.verifier || null;
    if (!verifier) {
      if (!(ctx.github.owner && ctx.github.repo && ctx.github.token)) {
        return { ok: false, error: '该账本未保存密码校验器，且未配置仓库信息，无法校验密码' };
      }
      try {
        const mf = await fetchFile(basePath(ctx) + '/manifest.json', ctx);
        verifier = mf && mf.data && mf.data.verifier;
        if (verifier) { try { await Store.updateBook(book.id, { verifier }); } catch (_) {} }
      } catch (e) {
        return { ok: false, error: '无法校验密码（' + (e.message || String(e)) + '）；请联网后重试' };
      }
    }
    if (!verifier) return { ok: false, error: '没有密码校验器，无法校验密码；请联网后先打开该账本解锁一次' };
    const ok = await Crypto2.verifyPassword(verifier, pwd);
    return ok ? { ok: true } : { ok: false, error: '密码不正确' };
  }

  // ================= v16.11 删除账本 → 云端数据一并删除 =================
  // 纯函数：从整棵 git tree 中剔除指定目录下的条目（供单测）
  // entries: [{path, mode, type, sha}]，prefix 形如 'books/xxx/'
  function pruneTreeEntries(entries, prefix) {
    return (entries || []).filter(e => !(e.path === prefix.replace(/\/$/, '') || e.path.startsWith(prefix)));
  }
  // 删除某账本在 GitHub 上的整个数据目录（basePath/ 下全部文件）。
  // 用 Git Data API 拉整棵树 → 剔除该目录 → 重建树 → 单次提交 → 更新分支引用，
  // 无论目录里有多少文件都只产生 1 个提交。
  async function deleteBookRemote(book) {
    const cfg = await Store.getConfig();
    const ctx = ctxForBook(cfg, book);
    const g = (ctx && ctx.github) || {};
    if (!(g.owner && g.repo && g.token)) return { ok: false, error: '未配置仓库信息，云端数据未删除' };
    const owner = encodeURIComponent(g.owner), repo = encodeURIComponent(g.repo);
    const branch = g.branch || 'main';
    const dir = basePath(ctx);
    // v16.12：整个"读引用→建树→提交→推引用"序列最多尝试 3 次。
    // 删除要经过多次网络往返（约几秒），期间任何设备/自动同步推了新提交，
    // 最后 PATCH 引用就会报 "Update is not a fast forward"——重新读最新引用再来一遍即可。
    for (let attempt = 0; attempt < 3; attempt++) {
      try {
        // 1) 分支引用 → 最新提交 → 根树
        const ref = await requestWithRetry('/repos/' + owner + '/' + repo + '/git/ref/heads/' + encodeURIComponent(branch), { method: 'GET' }, ctx);
        const commitSha = ref.data && ref.data.object && ref.data.object.sha;
        if (!commitSha) return { ok: false, error: '分支 ' + branch + ' 不存在（空仓库无提交）' };
        const commit = await requestWithRetry('/repos/' + owner + '/' + repo + '/git/commits/' + commitSha, { method: 'GET' }, ctx);
        const treeSha = commit.data && commit.data.tree && commit.data.tree.sha;
        // 2) 整棵树（recursive 拿到全部文件）
        const tree = await requestWithRetry('/repos/' + owner + '/' + repo + '/git/trees/' + treeSha + '?recursive=1', { method: 'GET' }, ctx);
        const entries = (tree.data && tree.data.tree) || [];
        const removed = entries.filter(e => e.type === 'blob' && e.path.startsWith(dir + '/')).length;
        if (!removed) return { ok: true, removed: 0 }; // 目录本来就不存在，视为成功
        // 3) 重建树：剔除该目录下的全部条目
        const kept = pruneTreeEntries(entries, dir + '/').map(e => ({ path: e.path, mode: e.mode, type: e.type, sha: e.sha }));
        const newTree = await requestWithRetry('/repos/' + owner + '/' + repo + '/git/trees', {
          method: 'POST', headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ tree: kept })
        }, ctx);
        // 4) 提交并推进分支
        const newCommit = await requestWithRetry('/repos/' + owner + '/' + repo + '/git/commits', {
          method: 'POST', headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ message: '轻账本 · 删除账本数据 ' + dir + ' · ' + (ctx.deviceName || '设备'), tree: newTree.data.sha, parents: [commitSha] })
        }, ctx);
        await requestWithRetry('/repos/' + owner + '/' + repo + '/git/refs/heads/' + encodeURIComponent(branch), {
          method: 'PATCH', headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ sha: newCommit.data.sha })
        }, ctx);
        return { ok: true, removed: removed };
      } catch (e) {
        const msg = e.message || String(e);
        // 远端被并发更新（非快进）→ 稍等后重读最新引用重试
        if (/fast forward|已被其他设备更新/i.test(msg) && attempt < 2) { await sleep(800); continue; }
        return { ok: false, error: msg, removed: 0 };
      }
    }
    return { ok: false, error: '重试 3 次仍失败：远端提交频繁变动，请稍后再试', removed: 0 };
  }

  // 列出仓库协作者（需 admin 权限者可见全部；否则 GitHub 返回 403，降级提示）
  async function listCollaborators(ctx) {
    const g = (ctx && ctx.github) || {};
    if (!(g.owner && g.repo && g.token)) return { ok: false, error: '仓库信息不完整' };
    try {
      const owner = encodeURIComponent(g.owner), repo = encodeURIComponent(g.repo);
      const r = await requestWithRetry('/repos/' + owner + '/' + repo + '/collaborators?per_page=100', { method: 'GET' }, ctx);
      const list = (r.data || []).map(u => ({
        login: u.login,
        role: roleFromPerm(u.permissions || {}),
        roleName: u.role_name || null
      }));
      return { ok: true, members: list };
    } catch (e) { return { ok: false, error: e.message || String(e) }; }
  }

  // 把账本定位覆盖到全局配置，得到该账本的同步上下文（token 为空则继承全局）
  // v16.4：所有账本统一用同一套注册表；个人账本未显式指定仓库/token 时继承全局配置。
  function ctxForBook(cfg, book) {
    if (!book) return cfg;
    return {
      deviceName: cfg.deviceName, deviceId: cfg.deviceId,
      github: {
        owner: book.owner || cfg.github.owner,
        repo: book.repo || cfg.github.repo,
        branch: book.branch || cfg.github.branch || 'main',
        basePath: book.basePath || ('books/' + book.id),
        filePath: cfg.github.filePath || 'ledger.json',
        token: book.token || cfg.github.token
      }
    };
  }
  function basePath(ctx) { return ((ctx.github.basePath || 'ledger') + '').replace(/^\/+|\/+$/g, ''); }
  function legacyPath(ctx) { return ((ctx.github.filePath || 'ledger.json') + '').replace(/^\/+|\/+$/g, ''); }

  function encode(str) {
    const bytes = new TextEncoder().encode(str);
    let bin = '';
    for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode.apply(null, bytes.subarray(i, i + 0x8000));
    return btoa(bin);
  }
  function decode(b64) {
    const bin = atob((b64 || '').replace(/\s/g, ''));
    const bytes = Uint8Array.from(bin, c => c.charCodeAt(0));
    return new TextDecoder().decode(bytes);
  }

  function apiFetch(path, options, ctx) {
    return fetch(API + path, Object.assign({}, options, {
      headers: Object.assign({
        'Accept': 'application/vnd.github+json',
        'X-GitHub-Api-Version': '2022-11-28',
        'Authorization': 'Bearer ' + ctx.github.token
      }, options.headers || {})
    }));
  }
  function classify(resp, text) {
    let msg = ''; try { msg = (JSON.parse(text).message) || ''; } catch (_) { msg = text || ''; }
    if (resp.status === 401) return Object.assign(new Error('Token 无效或已过期，请重新生成 Fine-grained PAT。'), { code: 401 });
    if (resp.status === 403 && /rate limit/i.test(msg)) return Object.assign(new Error('GitHub API 限流，已自动退避重试。'), { code: 403 });
    if (resp.status === 403) return new Error('没有权限访问该仓库：' + msg);
    if (resp.status === 404) return Object.assign(new Error('仓库或文件不存在（仓库需为私有且已创建，Token 需勾选 Contents 读写）。'), { code: 404 });
    if (resp.status === 409) return Object.assign(new Error('远程已被其他设备更新，正在自动合并…'), { code: 409 });
    if (resp.status === 422) return new Error('提交被拒绝：' + msg);
    return new Error('GitHub 请求失败 (' + resp.status + ')：' + msg);
  }
  async function requestWithRetry(path, options, ctx) {
    const MAX = 4; let lastErr;
    for (let attempt = 0; attempt < MAX; attempt++) {
      let resp;
      try { resp = await apiFetch(path, options, ctx); }
      catch (e) {
        lastErr = new Error('网络不可达，已离线保存，恢复网络后自动重试。');
        if (attempt < MAX - 1) { await sleep(1000 * Math.pow(2, attempt)); continue; }
        throw lastErr;
      }
      const text = await resp.text();
      if (resp.ok) return { data: text ? JSON.parse(text) : null };
      const err = classify(resp, text);
      if ((resp.status === 429 || resp.status >= 500) && attempt < MAX - 1) { lastErr = err; await sleep(1000 * Math.pow(2, attempt)); continue; }
      throw err;
    }
    throw lastErr || new Error('请求失败');
  }

  function contentPath(fullPath, ctx) {
    const owner = encodeURIComponent(ctx.github.owner);
    const repo = encodeURIComponent(ctx.github.repo);
    const file = fullPath.split('/').map(encodeURIComponent).join('/');
    return `/repos/${owner}/${repo}/contents/${file}`;
  }
  async function fetchFile(fullPath, ctx) {
    const branch = ctx.github.branch || 'main';
    try {
      const { data } = await requestWithRetry(contentPath(fullPath, ctx) + '?ref=' + encodeURIComponent(branch), { method: 'GET' }, ctx);
      return { data: JSON.parse(decode(data.content)), sha: data.sha };
    } catch (e) { if (e.code === 404) return null; throw e; }
  }
  async function writeFile(fullPath, ctx, obj, sha, message) {
    const branch = ctx.github.branch || 'main';
    const body = {
      message: message || ('轻账本同步 · ' + (ctx.deviceName || '设备') + ' · ' + fullPath),
      content: encode(JSON.stringify(obj, null, 2)),
      branch: branch
    };
    if (sha) body.sha = sha;
    return requestWithRetry(contentPath(fullPath, ctx), { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }, ctx);
  }

  // 规范化比较：忽略 updatedAt 等易变元数据，只比实际数据
  function stableJson(obj) {
    if (!obj || typeof obj !== 'object') return JSON.stringify(obj);
    const clone = JSON.parse(JSON.stringify(obj));
    delete clone.updatedAt;
    if (clone.items && Array.isArray(clone.items)) {
      clone.items = clone.items.map(it => { const c = Object.assign({}, it); delete c.updatedAt; return c; });
    }
    return JSON.stringify(clone);
  }

  function makeManifest(ctx, blocks, book) {
    const m = {
      format: 'qing-ledger-manifest',
      schemaVersion: Store.SCHEMA,
      appVersion: '4.0',
      updatedAt: new Date().toISOString(),
      updatedBy: ctx.deviceName || '设备',
      blocks: blocks
    };
    if (book && book.encrypted) m.encrypted = true; // verifier 由 syncBook 注入
    return m;
  }

  // ---------- 加密辅助 ----------
  function passwordFor(book) { return Store.getBookPassword(book.id); }
  async function encryptPart(obj, book) {
    if (!book.encrypted) return obj;
    const pwd = passwordFor(book);
    if (!pwd) throw new Error('加密账本「' + book.name + '」需要先解锁（输入密码）');
    return await Crypto2.encrypt(obj, pwd);
  }
  async function decryptPart(obj, book) {
    if (!book.encrypted) return obj;
    if (obj && obj.__enc === 1) {
      const pwd = passwordFor(book);
      if (!pwd) throw new Error('加密账本「' + book.name + '」需要先解锁（输入密码）');
      return await Crypto2.decrypt(obj, pwd);
    }
    return obj; // 兼容：曾经的明文块
  }

  let _syncing = false;

  // ================= 账本注册表同步 =================
  async function syncRegistry(options) {
    options = options || {};
    const cfg = await Store.getConfig();
    if (!configured(cfg)) return { ok: false, error: '未设置主仓库（Owner/Repo/Token）' };
    const ctx = ctxForBook(cfg, null);
    const path = cfg.registryPath || Store.REGISTRY_PATH;
    let result = { ok: true, added: 0 };
    try {
      const remote = await fetchFile(path, ctx);
      let remoteVer = 0;
      if (remote && remote.data && Array.isArray(remote.data.books)) {
        remoteVer = Date.parse(remote.data.updatedAt) || 0;
        const before = await Store.getBooks();
        const merged = await Store.mergeRegistry(remote.data.books, cfg, remote && remote.data && remote.data.tombstones);
        result.added = merged.length - before.length;
      }
      // 本地注册表比远程新（或有变化）才推送（v16.9：含删除墓碑对比）
      const books = await Store.getBooks();
      const tombs = await Store.getTombstones();
      const localReg = Store.exportRegistry(books, cfg, tombs);
      const localVer = Date.parse(localReg.updatedAt) || 0;
      const remoteTombs = remote && remote.data && Array.isArray(remote.data.tombstones) ? remote.data.tombstones : [];
      const needPush = !remote || localVer > remoteVer
        || (remote && JSON.stringify(remote.data.books) !== JSON.stringify(localReg.books))
        || (remote && JSON.stringify(remoteTombs) !== JSON.stringify(tombs));
      if (needPush) {
        let sha = remote ? remote.sha : null;
        for (let round = 0; round < 4; round++) {
          try {
            const reg = Store.exportRegistry(await Store.getBooks(), cfg, await Store.getTombstones());
            const wr = await writeFile(path, ctx, reg, sha, '更新账本注册表（不含 Token）');
            sha = wr.data.content.sha;
            result.pushed = true;
            break;
          } catch (e) {
            if (e.code === 409) {
              // v21.8 修复：注册表冲突时先把云端新增账本/墓碑合并到本地，再重推，避免覆盖并发新增的账本条目
              const f = await fetchFile(path, ctx);
              if (f && f.data) await Store.mergeRegistry(f.data.books, cfg, f.data.tombstones);
              sha = f ? f.sha : null; continue;
            }
            throw e;
          }
        }
      }
      return result;
    } catch (e) {
      return { ok: false, error: e.message || String(e) };
    }
  }

  // 换设备/恢复：从主仓库拉注册表（含共享+个人账本），合并到本地（不推送）
  // v16.4：注册表含所有账本，新设备填主仓库+Token 即可一次查回全部账本并直接同步。
  // 隐私靠强制加密兜底：没有账本密码，别人拉不到、解不开、导不出明文数据。
  async function restoreBooks(options) {
    options = options || {};
    const cfg = await Store.getConfig();
    if (!configured(cfg)) return { ok: false, error: '请先设置主仓库 Owner/Repo/Token' };
    const ctx = ctxForBook(cfg, null);
    const path = cfg.registryPath || Store.REGISTRY_PATH;
    try {
      const remote = await fetchFile(path, ctx);
      if (!remote || !remote.data || !Array.isArray(remote.data.books)) return { ok: true, found: 0, message: '主仓库中没有账本注册表' };
      const before = await Store.getBooks();
      const merged = await Store.mergeRegistry(remote.data.books, cfg, remote && remote.data && remote.data.tombstones);
      // 若当前无激活账本，激活第一个
      const nowCfg = await Store.getConfig();
      if (!nowCfg.activeBookId && merged.length) await Store.switchBook(merged[0].id);
      return { ok: true, found: remote.data.books.length, added: merged.length - before.length, books: merged };
    } catch (e) { return { ok: false, error: e.message || String(e) }; }
  }

  // ================= 单个账本同步 =================
  async function syncBook(bookId, options) {
    options = options || {};
    const cfg = await Store.getConfig();
    const book = await Store.getBook(bookId);
    if (!book) return { skipped: true, reason: '账本不存在' };
    const ctx = ctxForBook(cfg, book);
    if (!(ctx.github.owner && ctx.github.repo && ctx.github.token)) return { skipped: true, reason: '该账本未配置完整的仓库信息' };
    if (!navigator.onLine) {
      book.sync.lastError = '离线，数据已保存在本机'; await Store.updateBook(book.id, { sync: book.sync });
      if (options.onStatus) options.onStatus('offline', '离线，恢复网络后自动同步');
      return { offline: true };
    }

    // v8.0 隐私与权限强制校验（服务端角色为强制源，应用内提前拦截并给出友好提示）
    const access = await checkRepoAccess(ctx);
    if (!access.ok) {
      book.sync.lastError = '仓库权限校验失败：' + access.error;
      await Store.updateBook(book.id, { sync: book.sync });
      return { ok: false, skipped: true, reason: '仓库权限校验失败：' + access.error };
    }
    if (!access.private) {
      const msg = '「' + book.name + '」所在仓库为公开仓库，隐私策略要求必须私有，已停止同步。请把仓库设为 Private 后重试。';
      book.sync.lastError = msg; await Store.updateBook(book.id, { sync: book.sync });
      if (options.onStatus) options.onStatus('error', msg);
      return { ok: false, skipped: true, reason: msg };
    }
    if (access.role === ROLE.NONE) {
      const msg = '当前 Token 用户对「' + book.name + '」所在仓库无任何访问权限，请让仓库所有者添加你为协作者。';
      return { ok: false, skipped: true, reason: msg };
    }
    // 强制加密：未加密账本拒绝同步，提示开启加密
    if (!book.encrypted) {
      const msg = '「' + book.name + '」未启用密码加密，隐私策略要求所有账本加密，已停止同步。请到「账本管理 → 编辑」开启加密并设置密码。';
      book.sync.lastError = msg; await Store.updateBook(book.id, { sync: book.sync });
      if (options.onStatus) options.onStatus('error', msg);
      return { ok: false, skipped: true, reason: msg };
    }
    const readOnly = !access.canWrite; // 只读角色：仅拉取，不推送

    let result = { ok: true, bookId, pushed: [], pulled: [], readOnly: readOnly, role: access.role };
    try {
      if (options.onStatus) options.onStatus('syncing', '同步「' + book.name + '」' + (readOnly ? '（只读）' : '') + '…');
      const bp = basePath(ctx);

      // 加密账本：确保已解锁
      if (book.encrypted) {
        const pwd = passwordFor(book);
        if (!pwd) throw new Error('加密账本「' + book.name + '」需要先解锁（输入密码）');
      }

      let manifest = await fetchFile(bp + '/manifest.json', ctx);
      let manifestSha = manifest ? manifest.sha : null;
      // v17：verifier 稳定化——沿用远程已有校验器，不再每轮 makeVerifier 重新造锁覆盖云端。
      // （重新造锁会把云端权威锁改成"本机当前密码那套"，正是两端密码分叉的根因。）
      // 仅在远程尚无 verifier（首次同步/迁移）时才用当前密码生成一次。
      let verifierToWrite = (manifest && manifest.data && manifest.data.verifier) || null;

      // 版本守卫
      if (manifest && manifest.data && (manifest.data.schemaVersion || 1) > Store.SCHEMA) {
        throw new Error('远程账本版本(' + manifest.data.schemaVersion + ')高于本应用(' + Store.SCHEMA + ')，请升级应用后再同步。');
      }
      // 加密一致性守卫：远程加密但本地未标记加密 -> 拒绝，避免写坏数据
      if (manifest && manifest.data && manifest.data.encrypted && !book.encrypted) {
        throw new Error('远程账本已启用加密，本地账本未解锁/未启用加密，已停止同步以免覆盖。');
      }
      // v17 密码校验：以云端数据密文为权威。verifier 可能因历史 bug 被污染，
      // 不能再用它一票否决正确密码——先用 verifier 快验，不通过再用数据块权威复核并自愈。
      if (book.encrypted) {
        const pwd = passwordFor(book);
        let verifierOk = true;
        if (manifest && manifest.data && manifest.data.verifier) {
          verifierOk = await Crypto2.verifyPassword(manifest.data.verifier, pwd);
        }
        if (!verifierOk) {
          const j = await judgePasswordByCloudData(ctx, pwd, manifest);
          if (j.ok) {
            verifierToWrite = j.verifier; // 用正确密码自愈校验器
            try { await Store.updateBook(book.id, { verifier: j.verifier }); } catch (_) {}
          } else if (j.hasEncryptedData) {
            throw new Error('账本密码错误，无法解锁「' + book.name + '」。');
          }
        }
      }

      // 旧单文件迁移（该 basePath 下无 manifest 但有 ledger.json）
      if (!manifest) {
        const legacy = await fetchFile(legacyPath(ctx), ctx);
        if (legacy && legacy.data && Array.isArray(legacy.data.records)) {
          await Store.mergeRemoteLegacy(legacy.data, cfg, book.id);
          const l = await Store.getLedgerOf(book.id);
          const parts = Store.exportParts(l);
          const blocks = {};
          for (const k of Object.keys(parts)) {
            const payload = await encryptPart(parts[k], book);
            const wr = await writeFile(bp + '/' + k + '.json', ctx, payload, null, '迁移旧账本 → ' + k);
            blocks[k] = { sha: wr.data.content.sha, updatedAt: parts[k].updatedAt };
          }
          const mf = makeManifest(ctx, blocks, book);
          mf.verifier = verifierToWrite || (book.encrypted ? await Crypto2.makeVerifier(passwordFor(book)) : null);
          verifierToWrite = mf.verifier;
          manifest = { data: mf };
          const mr = await writeFile(bp + '/manifest.json', ctx, mf, null, '创建版本索引 manifest');
          manifestSha = mr.data.content.sha;
          result.migrated = true;
        }
      }

      // 逐块：拉取(解密) -> 合并 -> (加密)推送
      const partsLocal = Store.exportParts(await Store.getLedgerOf(book.id));
      const blocks = (manifest && manifest.data && manifest.data.blocks) ? Object.assign({}, manifest.data.blocks) : {};
      for (const k of Object.keys(partsLocal)) {
        const fp = bp + '/' + k + '.json';
        const remote = await fetchFile(fp, ctx);
        let blockSha = remote ? remote.sha : (blocks[k] && blocks[k].sha) || null;

        // v17.1：尝试用当前密码解云端块；解不开可能是"刚改密码、块还是旧密码"的中间态。
        // 此时不中断同步，而是把该块当作"需要重加密覆盖"，用本地全量明文以新密码重推。
        let remotePlain = null;
        let remoteUnreadable = false;
        if (remote && remote.data) {
          try {
            remotePlain = await decryptPart(remote.data, book);
          } catch (e) {
            remoteUnreadable = true;
          }
          if (remotePlain) await Store.mergeRemotePartsApply(remotePlain, cfg, book.id);
        }

        const mergedPart = Store.exportParts(await Store.getLedgerOf(book.id))[k];
        const remoteJson = remoteUnreadable ? null : (remote && remote.data ? stableJson(remotePlain) : '');
        const localJson = stableJson(mergedPart);
        // 解不开的块强制视为需要推送（用新密码重加密覆盖）
        const needPush = remoteUnreadable || !remote || remoteJson !== localJson;

        // 只读角色：仅拉取合并到本地，绝不推送（本地改动只本机保留，界面会提示无上传权限）
        if (needPush && readOnly) {
          result.pulled.push(k + '(本地改动未上传:只读)');
          continue;
        }

        if (needPush) {
          let pushed = false;
          for (let round = 0; round < 4; round++) {
            try {
              const cur = Store.exportParts(await Store.getLedgerOf(book.id))[k];
              const payload = await encryptPart(cur, book);
              // v16.2：个人账本不把账本名写进 commit（多人可见仓库的 commit 历史会泄露"有个个人账本"）
              const commitLabel = book.shared ? book.name : '个人账本';
              const wr = await writeFile(fp, ctx, payload, blockSha, '轻账本 · ' + commitLabel + ' · ' + k);
              blockSha = wr.data.content.sha;
              pushed = true; result.pushed.push(k);
              break;
            } catch (e) {
              if (e.code === 409) {
                const fresh = await fetchFile(fp, ctx);
                if (fresh) {
                  // v21.8 修复：并发写入/改密后旧块可能解不开，不能让异常中断整本同步
                  let plain = null;
                  try { plain = await decryptPart(fresh.data, book); } catch (_) { plain = null; }
                  if (plain) await Store.mergeRemotePartsApply(plain, cfg, book.id);
                  blockSha = fresh.sha; continue;
                }
                blockSha = null; continue;
              }
              throw e;
            }
          }
          if (!pushed) result.errors = (result.errors || []).concat(k + ': 推送重试失败');
        } else {
          result.pulled.push(k);
        }
        blocks[k] = { sha: blockSha, updatedAt: mergedPart.updatedAt };
      }

      // 更新 manifest（含加密标志/校验器）
      const freshManifest = await fetchFile(bp + '/manifest.json', ctx);
      manifestSha = freshManifest ? freshManifest.sha : manifestSha;
      const mf = makeManifest(ctx, blocks, book);
      // v21.8 修复：首次同步的加密账本若没有 manifest 且未走旧文件迁移，必须补写 verifier，
      // 否则换设备离线解锁会报「没有密码校验器」
      mf.verifier = verifierToWrite || (freshManifest && freshManifest.data && freshManifest.data.verifier) ||
        (book.encrypted ? await Crypto2.makeVerifier(passwordFor(book)) : null);
      verifierToWrite = mf.verifier;
      const mfRemote = freshManifest && freshManifest.data ? freshManifest.data : null;
      const verifierChanged = !!mfRemote && JSON.stringify(mfRemote.verifier) !== JSON.stringify(mf.verifier);
      if (!readOnly && (!mfRemote || mfRemote.schemaVersion !== mf.schemaVersion || JSON.stringify(mfRemote.blocks) !== JSON.stringify(blocks) || !!mfRemote.encrypted !== !!mf.encrypted || verifierChanged)) {
        for (let round = 0; round < 4; round++) {
          try {
            await writeFile(bp + '/manifest.json', ctx, mf, manifestSha, '更新版本索引 manifest');
            break;
          } catch (e) {
            if (e.code === 409) { const f = await fetchFile(bp + '/manifest.json', ctx); manifestSha = f ? f.sha : null; continue; }
            throw e;
          }
        }
      }

      // v21.8 修复：块推送重试失败时不得报「已同步」、清 pending/lastError，否则用户误以为云端已存
      const pushErrMsg = (result.errors || []).length ? result.errors.join('；') : null;
      if (pushErrMsg) {
        result.ok = false; result.error = pushErrMsg;
        await Store.updateBook(book.id, { sync: { lastSyncAt: new Date().toISOString(), lastError: pushErrMsg, pending: true, schemaVersion: Store.SCHEMA, layout: 'parts-v4' } });
        const curErr = await Store.getConfig();
        if (curErr.activeBookId === book.id) {
          curErr.sync.pending = true; curErr.sync.lastError = pushErrMsg; curErr.sync.lastSyncAt = new Date().toISOString();
          await Store.saveConfig(curErr);
        }
        if (options.onStatus) options.onStatus('error', pushErrMsg);
        return result;
      }
      await Store.updateBook(book.id, {
        sync: { lastSyncAt: new Date().toISOString(), lastError: null, pending: false, schemaVersion: Store.SCHEMA, layout: 'parts-v4' },
        // v8.0：把探测到的角色/私有状态缓存到设备本地字段（不进注册表）
        myRole: access.role, repoPrivate: access.private, accessCheckedAt: new Date().toISOString()
      });
      // 若这是当前激活账本，同步 cfg.sync 视图
      const cur = await Store.getConfig();
      if (cur.activeBookId === book.id) {
        cur.sync.pending = false; cur.sync.lastError = null; cur.sync.lastSyncAt = new Date().toISOString(); cur.sync.layout = 'parts-v4';
        await Store.saveConfig(cur);
      }
      if (options.onStatus) options.onStatus('synced', '已同步 · ' + new Date().toLocaleTimeString('zh-CN'));
      return result;
    } catch (e) {
      await Store.updateBook(book.id, { sync: { lastError: e.message || String(e), pending: true } });
      const cur = await Store.getConfig();
      if (cur.activeBookId === book.id) { cur.sync.lastError = e.message || String(e); cur.sync.pending = true; await Store.saveConfig(cur); }
      result = { ok: false, error: e.message || String(e) };
      if (options.onStatus) options.onStatus('error', result.error);
      return result;
    }
  }

  // ================= v17.1 改密码：整本重新加密 =================
  // 旧版改密码只换 verifier、不重加密数据块 → 新密码解不开旧块 → 同步永久卡死（"从未同步"）。
  // 正确流程：① 用【当前内存里的旧密码】拉取并合并云端所有块（拿到最新全量明文）
  //          ② 用【新密码】把本地全量明文重新加密并推送所有块
  //          ③ 用新密码生成 verifier 写进 manifest
  // 调用方必须在 rekey 成功后再 setBookPassword(newPwd)，确保步骤①能用旧密码解云端。
  async function rekeyBook(bookId, newPwd) {
    const cfg = await Store.getConfig();
    const book = await Store.getBook(bookId);
    if (!book) return { ok: false, error: '账本不存在' };
    if (!book.encrypted) return { ok: false, error: '账本未加密，无需重加密' };
    if (!newPwd || String(newPwd).length < 4) return { ok: false, error: '新密码至少 4 位' };
    const ctx = ctxForBook(cfg, book);
    if (!(ctx.github.owner && ctx.github.repo && ctx.github.token)) {
      return { ok: false, error: '该账本未配置仓库，无法重加密云端', offline: true };
    }
    if (!navigator.onLine) return { ok: false, error: '离线，请联网后再改密码', offline: true };
    // 防护1：内存必须已有旧密码（用户须先解锁进入账本再改密码），否则无法解云端旧块合并，
    // 直接重推本地明文会覆盖掉云端其它设备的改动 → 拒绝，避免数据丢失。
    if (!Store.hasBookPassword(book.id)) {
      return { ok: false, error: '请先用当前密码解锁进入该账本，再修改密码（否则无法安全迁移云端数据）' };
    }
    const bp = basePath(ctx);

    try {
      // ① 拉取云端 manifest + 所有块，用当前旧密码解密合并到本地（拿到最新全量明文）
      const manifest = await fetchFile(bp + '/manifest.json', ctx);
      const mfData = manifest && manifest.data ? manifest.data : {};
      const blocks = mfData.blocks || {};
      let decryptedAny = 0, encCount = 0;
      for (const k of Object.keys(blocks)) {
        try {
          const f = await fetchFile(bp + '/' + k + '.json', ctx);
          if (f && f.data && f.data.__enc === 1) encCount++;
          if (f && f.data) {
            const plain = await decryptPart(f.data, book); // 用内存旧密码
            if (plain && typeof plain === 'object') {
              decryptedAny++;
              await Store.mergeRemotePartsApply(plain, cfg, book.id);
            }
          }
        } catch (e) {
          // 单块用旧密码解不开：跳过该块合并（可能是损坏或被污染的块），不中断整本 rekey
        }
      }
      // 防护2：云端有加密块但旧密码一个都解不开 → 旧密码不对/账本已被另一套密码改过，
      // 此时用本地明文覆盖会丢数据。拒绝并提示用原始密码解锁后再改。
      if (encCount > 0 && decryptedAny === 0) {
        return { ok: false, error: '当前密码无法解开云端账目（可能账本已被其它设备改过密码）。请用原始密码解锁同步后，再修改密码。' };
      }

      // ② 用新密码把本地全量明文重新加密并推送所有块
      const parts = Store.exportParts(await Store.getLedgerOf(book.id));
      const newBlocks = {};
      for (const k of Object.keys(parts)) {
        const fp = bp + '/' + k + '.json';
        let payload = await Crypto2.encrypt(parts[k], newPwd); // 显式用新密码
        let sha = null;
        const remote = await fetchFile(fp, ctx);
        if (remote) sha = remote.sha;
        let pushed = false;
        for (let round = 0; round < 4; round++) {
          try {
            const wr = await writeFile(fp, ctx, payload, sha, '更换账本密码 · 重新加密 ' + k);
            sha = wr.data.content.sha; pushed = true;
            break;
          } catch (e) {
            if (e.code === 409) {
              // v21.8 修复：改密遇并发提交必须用旧密码重拉合并并重建新密码密文，解不开则中止，绝不覆盖对方数据
              const fresh = await fetchFile(fp, ctx);
              sha = fresh ? fresh.sha : null;
              let merged = false;
              if (fresh && fresh.data) {
                try {
                  const plain = await decryptPart(fresh.data, book);
                  if (plain && typeof plain === 'object') {
                    await Store.mergeRemotePartsApply(plain, cfg, book.id);
                    merged = true;
                  }
                } catch (_) { merged = false; }
              }
              if (fresh && fresh.data && fresh.data.__enc === 1 && !merged) {
                throw new Error('并发设备已更新云端加密块且旧密码无法解密，已停止改密以免覆盖对方数据，请先同步后再试');
              }
              if (merged) payload = await Crypto2.encrypt(Store.exportParts(await Store.getLedgerOf(book.id))[k], newPwd);
              continue;
            }
            throw e;
          }
        }
        if (!pushed) throw new Error('块 ' + k + ' 重加密推送失败');
        newBlocks[k] = { sha, updatedAt: parts[k].updatedAt };
      }

      // ③ 写新 verifier 到 manifest（显式用新密码生成）
      const verifier = await Crypto2.makeVerifier(newPwd);
      const mf = makeManifest(ctx, newBlocks, book);
      mf.encrypted = true; mf.verifier = verifier;
      const freshMf = await fetchFile(bp + '/manifest.json', ctx);
      let mfSha = freshMf ? freshMf.sha : null;
      for (let round = 0; round < 4; round++) {
        try {
          await writeFile(bp + '/manifest.json', ctx, mf, mfSha, '更换账本密码 · 更新校验器');
          break;
        } catch (e) {
          if (e.code === 409) { const f = await fetchFile(bp + '/manifest.json', ctx); mfSha = f ? f.sha : null; continue; }
          throw e;
        }
      }
      // ④ 更新本地 verifier（内存密码由调用方在成功后 setBookPassword）
      await Store.updateBook(book.id, { verifier });
      return { ok: true, verifier, blocks: Object.keys(newBlocks) };
    } catch (e) {
      return { ok: false, error: e.message || String(e) };
    }
  }

  // ================= 总同步入口：注册表 + 所有账本 =================
  async function sync(options) {
    options = options || {};
    if (_syncing) return { skipped: true };
    const cfg = await Store.getConfig();
    if (!configured(cfg)) return { skipped: true, reason: '未配置 GitHub' };
    _syncing = true;
    const out = { ok: true, registry: null, books: [] };
    try {
      if (options.onStatus) options.onStatus('syncing', '同步账本列表…');
      out.registry = await syncRegistry(options);
      const books = await Store.getBooks();
      const targets = options.bookId ? books.filter(b => b.id === options.bookId) : books;
      for (const b of targets) {
        // v7.9：本机"仅清空本机"的账本暂停同步，GitHub 数据保持原样；恢复同步后旧记录会被拉回本机
        if (b.syncPaused) {
          out.books.push({ bookId: b.id, name: b.name, skipped: true, reason: '本机已清空并暂停同步（GitHub 数据保留，恢复后拉回）' });
          continue;
        }
        if (b.encrypted && !Store.hasBookPassword(b.id)) {
          out.books.push({ bookId: b.id, name: b.name, skipped: true, reason: '加密账本未解锁' });
          continue;
        }
        const r = await syncBook(b.id, options);
        out.books.push(r);
      }
      if (out.books.some(r => r.ok === false)) out.ok = false;
    } finally { _syncing = false; }
    return out;
  }

  async function checkConnection(cfgOrCtx) {
    const ctx = cfgOrCtx && cfgOrCtx.github ? cfgOrCtx : await Store.getConfig();
    if (!configured(ctx)) return { ok: false, error: '未配置 GitHub' };
    try {
      const r = await requestWithRetry('/user', { method: 'GET' }, ctx);
      const login = r.data && r.data.login;
      // v8.0：同时探测主仓库私有性与当前用户角色
      const access = await checkRepoAccess(ctx, true);
      return {
        ok: true, user: login,
        private: access.ok ? access.private : null,
        role: access.ok ? access.role : ROLE.NONE,
        roleLabel: access.ok ? ROLE_LABEL[access.role] : '未知',
        canWrite: access.ok ? access.canWrite : false,
        accessError: access.ok ? null : access.error
      };
    } catch (e) { return { ok: false, error: e.message }; }
  }

  async function listCommits(cfg, perPage, book) {
    const ctx = ctxForBook(cfg, book);
    const owner = encodeURIComponent(ctx.github.owner), repo = encodeURIComponent(ctx.github.repo);
    const bp = basePath(ctx);
    const path = `/repos/${owner}/${repo}/commits?path=${encodeURIComponent(bp)}&per_page=${perPage || 15}`;
    try {
      const { data } = await requestWithRetry(path, { method: 'GET' }, ctx);
      return (data || []).map(c => ({ sha: c.sha, date: c.commit.author.date, message: c.commit.message, author: c.commit.author.name }));
    } catch (e) { return []; }
  }

  global.Sync = {
    configured, ctxForBook, sync, syncBook, syncRegistry, restoreBooks,
    checkConnection, listCommits, encode, decode, basePath, legacyPath,
    fetchFile, writeFile, makeManifest, basePathOf: basePath,
    // v8.0 隐私与权限
    checkRepoAccess, listCollaborators, ROLE, ROLE_LABEL,
    // v16.9 删除账本密码校验 / v17 密码权威判据
    verifyBookPassword, judgePasswordByCloudData, rekeyBook,
    // v16.11 删除账本 → 云端数据一并删除
    deleteBookRemote, pruneTreeEntries
  };
})(window);
