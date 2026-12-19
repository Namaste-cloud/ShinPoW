/**
 * ShinPoW Cloud Sync + Auto-Anchor Adapter (Cloudflare Worker API)
 * ---------------------------------------------------------------------------
 * 모든 기기(아이패드·스마트폰·PC)에서 동일한 지훈/이현 체인을 실시간 동기화하고,
 * 새 블록 채굴 시 서버 Relayer를 통해 Base L2에 자동으로 온체인 기록합니다.
 */

import { canonicalStringify } from '../core/crypto.js';

function timeoutSignal(ms) {
  if (typeof AbortSignal !== 'undefined' && typeof AbortSignal.timeout === 'function') {
    return AbortSignal.timeout(ms);
  }
  return undefined;
}

export function mergeSolvedMaps(a = {}, b = {}, studentIds = ['jihoon', 'leehyun']) {
  const out = {};
  for (const sid of studentIds) {
    out[sid] = {};
    const keys = new Set([...Object.keys(a[sid] || {}), ...Object.keys(b[sid] || {})]);
    for (const dayId of keys) {
      const sa = a[sid]?.[dayId] || {};
      const sb = b[sid]?.[dayId] || {};
      const mergedInputs = { ...(sa.inputs || {}), ...(sb.inputs || {}) };
      const entry = {
        basic: Boolean(sa.basic || sb.basic),
        adv: Boolean(sa.adv || sb.adv)
      };
      if (sa.challenge || sb.challenge) entry.challenge = true;
      if (Object.keys(mergedInputs).length > 0) entry.inputs = mergedInputs;
      out[sid][dayId] = entry;
    }
  }
  return out;
}

function getOnchainScore(onchain) {
  if (!onchain || typeof onchain !== 'object') return 0;
  if (onchain.txHash && onchain.matchesOnchain !== false) return 4;
  if (onchain.otsBase64) return 3;
  if (onchain.alreadyOnchain && onchain.matchesOnchain !== false) return 2;
  if (onchain.onchainConflict) return 1;
  return 1;
}

export function hasLocalUnsyncedWork({
  localChains = {},
  serverChains = {},
  localSolved = {},
  serverSolved = {},
  studentIds = ['jihoon', 'leehyun'],
  allowAnchorRetry = false
} = {}) {
  for (const sid of studentIds) {
    const lc = localChains?.[sid] || [];
    const sc = serverChains?.[sid] || [];
    if (lc.length > sc.length) return true;
    for (let i = 1; i < lc.length; i++) {
      const lo = lc[i]?.onchain;
      const so = sc[i]?.onchain;
      if (getOnchainScore(lo) > getOnchainScore(so)) return true;
      // onchainConflict / alreadyOnchain / txHash / otsBase64 are already resolved on server;
      // only retry when onchain is genuinely null on both sides and caller allows retry
      if (allowAnchorRetry && !lo && !so) return true;
    }
  }
  const mergedWithServer = mergeSolvedMaps(localSolved, serverSolved, studentIds);
  const normalizedServer = mergeSolvedMaps({}, serverSolved, studentIds);
  return canonicalStringify(mergedWithServer) !== canonicalStringify(normalizedServer);
}

export async function fetchCloudLedger(cloudConfig, { timeoutMs = 4000 } = {}) {
  if (!cloudConfig?.enabled || !cloudConfig?.apiUrl) {
    return { ok: false, skipped: true };
  }
  try {
    const res = await fetch(`${cloudConfig.apiUrl.replace(/\/$/, '')}/api/ledger`, {
      method: 'GET',
      cache: 'no-store',
      signal: timeoutSignal(timeoutMs)
    });
    if (!res.ok) return { ok: false, error: `HTTP ${res.status}` };
    return await res.json();
  } catch (err) {
    return { ok: false, error: err?.message || '오프라인' };
  }
}

export async function syncCloudLedger({ cloudConfig, chains, solved, timeoutMs = 25000 } = {}) {
  if (!cloudConfig?.enabled || !cloudConfig?.apiUrl) {
    return { ok: false, skipped: true };
  }
  try {
    const res = await fetch(`${cloudConfig.apiUrl.replace(/\/$/, '')}/api/sync`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      signal: timeoutSignal(timeoutMs),
      body: JSON.stringify({ chains, solved })
    });
    const data = await res.json();
    if (!res.ok || !data.ok) {
      return { ok: false, error: data.error || `HTTP ${res.status}` };
    }
    return data;
  } catch (err) {
    return { ok: false, error: err?.message || '네트워크 오프라인' };
  }
}

export async function resetCloudLedger({ cloudConfig, parentPin }) {
  if (!cloudConfig?.enabled || !cloudConfig?.apiUrl) {
    return { ok: false, skipped: true };
  }
  try {
    const res = await fetch(`${cloudConfig.apiUrl.replace(/\/$/, '')}/api/reset`, {
      method: 'POST',
      headers: { 'X-Parent-Pin': String(parentPin || '') }
    });
    return await res.json();
  } catch (err) {
    return { ok: false, error: err?.message || '오프라인' };
  }
}

