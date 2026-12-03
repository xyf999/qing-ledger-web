/* ============================================================
 * 轻账本 · 账本加密模块 (crypto.js)
 * ------------------------------------------------------------
 * 用途：个人账本即使存放在"多人可见的共享仓库"里，别人也打不开。
 * 算法：PBKDF2(password, salt, 150000, SHA-256) -> AES-256-GCM
 * 安全要点：
 *   - 密码永不写入本地配置、永不上传 GitHub，只在内存中派生密钥。
 *   - 每个账本一个随机 salt；密文自带 salt + iv，自包含可独立解密。
 *   - 用 GCM 认证标签，密码错误会直接解密失败（不会被篡改）。
 * 依赖：浏览器 Web Crypto API（crypto.subtle）。
 * ============================================================ */
(function (global) {
  'use strict';

  const ITER = 150000;
  const enc = new TextEncoder();
  const dec = new TextDecoder();

  function available() { return !!(global.crypto && global.crypto.subtle); }

  function toB64(buf) {
    const bytes = new Uint8Array(buf);
    let bin = '';
    for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode.apply(null, bytes.subarray(i, i + 0x8000));
    return btoa(bin);
  }
  function fromB64(b64) {
    const bin = atob((b64 || '').replace(/\s/g, ''));
    return Uint8Array.from(bin, c => c.charCodeAt(0));
  }
  function randomBytes(n) { return global.crypto.getRandomValues(new Uint8Array(n)); }

  async function deriveKey(password, saltBytes, iter) {
    const material = await crypto.subtle.importKey('raw', enc.encode(String(password)), 'PBKDF2', false, ['deriveKey']);
    return crypto.subtle.deriveKey(
      { name: 'PBKDF2', salt: saltBytes, iterations: iter || ITER, hash: 'SHA-256' },
      material,
      { name: 'AES-GCM', length: 256 },
      false,
      ['encrypt', 'decrypt']
    );
  }

  // 内存缓存：password+salt -> CryptoKey（避免每次同步重复 PBKDF2 慢派生）
  const _keyCache = new Map();
  async function cachedKey(password, saltB64, iter) {
    const k = password + '|' + saltB64 + '|' + (iter || ITER);
    if (_keyCache.has(k)) return _keyCache.get(k);
    const key = await deriveKey(password, fromB64(saltB64), iter);
    if (_keyCache.size > 20) _keyCache.clear();
    _keyCache.set(k, key);
    return key;
  }
  function clearCache() { _keyCache.clear(); }

  // 加密任意 JSON 可序列化对象，返回自包含密文对象
  async function encrypt(obj, password) {
    if (!available()) throw new Error('当前环境不支持加密（需要 HTTPS 或 localhost）');
    if (!password) throw new Error('未设置账本密码');
    const salt = randomBytes(16);
    const iv = randomBytes(12);
    const saltB64 = toB64(salt);
    const key = await cachedKey(password, saltB64, ITER);
    const plain = enc.encode(JSON.stringify(obj));
    const cipher = await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, key, plain);
    return {
      __enc: 1,
      alg: 'AES-256-GCM',
      iter: ITER,
      salt: saltB64,
      iv: toB64(iv),
      data: toB64(cipher)
    };
  }

  // 解密密文对象；密码错误或数据被篡改会抛错
  async function decrypt(encObj, password) {
    if (!available()) throw new Error('当前环境不支持解密（需要 HTTPS 或 localhost）');
    if (!encObj || encObj.__enc !== 1) throw new Error('数据不是加密格式');
    if (!password) throw new Error('需要输入账本密码才能解锁');
    const key = await cachedKey(password, encObj.salt, encObj.iter || ITER);
    const plain = await crypto.subtle.decrypt(
      { name: 'AES-GCM', iv: fromB64(encObj.iv) },
      key,
      fromB64(encObj.data)
    );
    return JSON.parse(dec.decode(plain));
  }

  // 生成密码校验器：用密码加密一段固定文本，存到 manifest。
  // 换设备输入密码后，能解开校验器即密码正确。
  async function makeVerifier(password) {
    return encrypt({ check: 'qing-ledger-password-ok-v1' }, password);
  }
  async function verifyPassword(verifier, password) {
    try {
      const r = await decrypt(verifier, password);
      return !!(r && r.check === 'qing-ledger-password-ok-v1');
    } catch (e) { return false; }
  }

  global.Crypto2 = {
    available, encrypt, decrypt, makeVerifier, verifyPassword,
    clearCache, toB64, fromB64, ITER
  };
})(window);
