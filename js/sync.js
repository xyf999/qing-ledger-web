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
        const merged = await Store.mergeRegistry(remote.data.books, cfg);
        result.added = merged.length - before.length;
      }
      // 本地注册表比远程新（或有变化）才推送
      const books = await Store.getBooks();
      const localReg = Store.exportRegistry(books, cfg);
      const localVer = Date.parse(localReg.updatedAt) || 0;
      const needPush = !remote || localVer > remoteVer || (remote && JSON.stringify(remote.data.books) !== JSON.stringify(localReg.books));
      if (needPush) {
        let sha = remote ? remote.sha : null;
        for (let round = 0; round < 4; round++) {
          try {
            const reg = Store.exportRegistry(await Store.getBooks(), cfg);
            const wr = await writeFile(path, ctx, reg, sha, '更新账本注册表（不含 Token）');
            sha = wr.data.content.sha;
            result.pushed = true;
            break;
          } catch (e) {
            if (e.code === 409) { const f = await fetchFile(path, ctx); sha = f ? f.sha : null; continue; }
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
      const merged = await Store.mergeRegistry(remote.data.books, cfg);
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

      // 加密账本：确保已解锁，并在 manifest 中写入 verifier
      let verifierToWrite = null;
      if (book.encrypted) {
        const pwd = passwordFor(book);
        if (!pwd) throw new Error('加密账本「' + book.name + '」需要先解锁（输入密码）');
        verifierToWrite = await Crypto2.makeVerifier(pwd);
      }

      let manifest = await fetchFile(bp + '/manifest.json', ctx);
      let manifestSha = manifest ? manifest.sha : null;

      // 版本守卫
      if (manifest && manifest.data && (manifest.data.schemaVersion || 1) > Store.SCHEMA) {
        throw new Error('远程账本版本(' + manifest.data.schemaVersion + ')高于本应用(' + Store.SCHEMA + ')，请升级应用后再同步。');
      }
      // 加密一致性守卫：远程加密但本地未标记加密 -> 拒绝，避免写坏数据
      if (manifest && manifest.data && manifest.data.encrypted && !book.encrypted) {
        throw new Error('远程账本已启用加密，本地账本未解锁/未启用加密，已停止同步以免覆盖。');
      }
      // 密码校验
      if (book.encrypted && manifest && manifest.data && manifest.data.verifier) {
        const ok = await Crypto2.verifyPassword(manifest.data.verifier, passwordFor(book));
        if (!ok) throw new Error('账本密码错误，无法解锁「' + book.name + '」。');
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
          mf.verifier = verifierToWrite;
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

        if (remote && remote.data) {
          const plain = await decryptPart(remote.data, book);
          if (plain) await Store.mergeRemotePartsApply(plain, cfg, book.id);
        }

        const mergedPart = Store.exportParts(await Store.getLedgerOf(book.id))[k];
        const remoteJson = remote && remote.data ? stableJson(await decryptPart(remote.data, book).catch(() => null)) : '';
        const localJson = stableJson(mergedPart);
        const needPush = !remote || remoteJson !== localJson;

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
                if (fresh) { const plain = await decryptPart(fresh.data, book); if (plain) await Store.mergeRemotePartsApply(plain, cfg, book.id); blockSha = fresh.sha; continue; }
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
      mf.verifier = verifierToWrite || (freshManifest && freshManifest.data && freshManifest.data.verifier) || null;
      const mfRemote = freshManifest && freshManifest.data ? freshManifest.data : null;
      if (!readOnly && (!mfRemote || mfRemote.schemaVersion !== mf.schemaVersion || JSON.stringify(mfRemote.blocks) !== JSON.stringify(blocks) || !!mfRemote.encrypted !== !!mf.encrypted)) {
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
    checkRepoAccess, listCollaborators, ROLE, ROLE_LABEL
  };
})(window);
