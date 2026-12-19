/**
 * ShinPoW Cloud Sync + Base L2 Auto-Anchoring Relayer (Cloudflare Worker + Durable Object SQLite)
 * ---------------------------------------------------------------------------
 * 1. 강한 일관성(Strong Consistency) 원장 저장소: Cloudflare Durable Object (SQLite)
 *    - 단일 직렬화 큐(mutationQueue)로 멀티 기기 동시 쓰기/릴레이어 Nonce 충돌 원천 차단
 *    - 기존 Cloudflare KV(SHINPOW_KV)에서 자동 1회 마이그레이션 + 쓰기 후 백업 미러링 유지
 * 2. Protocol v1 암호학 검증 통과 블록만 수락 (위변조/어뷰징 차단)
 * 3. 미앵커링 블록을 Base Mainnet ShinPoWAnchor.sol에 자동 기록
 */

import { DurableObject } from 'cloudflare:workers';
import { Wallet, JsonRpcProvider, Contract } from 'ethers';

const PROTOCOL_MAGIC = 'SHINPOW';
const PROTOCOL_VERSION = 1;
const GENESIS_PREV_HASH = '0'.repeat(64);
const KV_KEY = 'shinpow_official_ledger_v1';
const DO_SINGLETON_NAME = 'shinpow-official-ledger-v1';

const ANCHOR_ABI = [
  'function anchorBlock(bytes32 chainIdHash, uint256 blockIndex, bytes32 blockHash, bytes32 payloadHash, int16 rewardDelta) external',
  'function anchoredBlocks(bytes32 chainIdHash, uint256 blockIndex) view returns (bytes32 blockHash, bytes32 payloadHash, int16 rewardDelta, uint64 anchoredAt)'
];

function corsHeaders(request) {
  const origin = request.headers.get('Origin') || '*';
  return {
    'Access-Control-Allow-Origin': origin,
    'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
    'Access-Control-Allow-Headers': 'Content-Type, X-Parent-Pin',
    'Access-Control-Max-Age': '86400'
  };
}

function jsonResponse(data, request, status = 200) {
  return new Response(JSON.stringify(data), {
    status,
    headers: {
      'Content-Type': 'application/json; charset=utf-8',
      'Cache-Control': 'no-store, no-cache, must-revalidate',
      ...corsHeaders(request)
    }
  });
}

async function sha256(text) {
  const buf = new TextEncoder().encode(String(text));
  const hashBuffer = await crypto.subtle.digest('SHA-256', buf);
  return Array.from(new Uint8Array(hashBuffer))
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('');
}

function canonicalStringify(value) {
  if (value === null || typeof value !== 'object') return JSON.stringify(value);
  if (Array.isArray(value)) return '[' + value.map((i) => canonicalStringify(i)).join(',') + ']';
  const keys = Object.keys(value)
    .filter((k) => value[k] !== undefined)
    .sort();
  return '{' + keys.map((k) => JSON.stringify(k) + ':' + canonicalStringify(value[k])).join(',') + '}';
}

function buildHeaderPreimage(block) {
  return [
    PROTOCOL_MAGIC,
    `v${block.version}`,
    block.chainId,
    String(block.index),
    block.prevHash,
    block.timestamp,
    block.module,
    block.tier,
    String(block.reward.amount),
    block.reward.unit,
    block.payloadHash,
    block.difficulty,
    String(block.nonce)
  ].join('|');
}

async function verifyChain(chain, expectedChainId) {
  if (!Array.isArray(chain) || chain.length === 0) return false;
  for (let i = 0; i < chain.length; i++) {
    const b = chain[i];
    if (!b || b.version !== PROTOCOL_VERSION || b.index !== i) return false;
    if (expectedChainId && b.chainId !== expectedChainId) return false;
    if (i === 0) {
      if (b.prevHash !== GENESIS_PREV_HASH || b.module !== 'genesis' || b.tier !== 'GENESIS') return false;
    } else {
      if (b.prevHash !== chain[i - 1].hash) return false;
      if (!b.difficulty || !b.hash.startsWith(b.difficulty)) return false;
    }
    const pHash = await sha256(canonicalStringify(b.payload));
    if (pHash !== b.payloadHash) return false;
    const h = await sha256(buildHeaderPreimage(b));
    if (h !== b.hash) return false;
  }
  return true;
}

function mergeSolvedMaps(a = {}, b = {}) {
  const out = { jihoon: {}, leehyun: {} };
  for (const sid of ['jihoon', 'leehyun']) {
    const keys = new Set([...Object.keys(a[sid] || {}), ...Object.keys(b[sid] || {})]);
    for (const dayId of keys) {
      const sa = a[sid]?.[dayId] || {};
      const sb = b[sid]?.[dayId] || {};
      const mergedInputs = { ...(sa.inputs || {}), ...(sb.inputs || {}) };
      const entry = {
        basic: Boolean(sa.basic || sb.basic),
        adv: Boolean(sa.adv || sb.adv)
      };
      if (sa.challenge || sb.challenge) {
        entry.challenge = true;
      }
      if (Object.keys(mergedInputs).length > 0) {
        entry.inputs = mergedInputs;
      }
      out[sid][dayId] = entry;
    }
  }
  return out;
}

function onchainScore(onchain) {
  if (!onchain || typeof onchain !== 'object') return 0;
  if (onchain.txHash && onchain.matchesOnchain !== false) return 4;
  if (onchain.otsBase64) return 3;
  if (onchain.alreadyOnchain && onchain.matchesOnchain !== false) return 2;
  if (onchain.onchainConflict) return 1;
  return 1;
}

function pickBetterOnchain(a, b) {
  return onchainScore(b) > onchainScore(a) ? b : a;
}

function mergeChainArrayWithOnchain(baseChain = [], otherChain = []) {
  const out = structuredClone(baseChain);
  for (let i = 0; i < out.length; i++) {
    if (otherChain[i]?.hash === out[i]?.hash) {
      out[i].onchain = pickBetterOnchain(out[i].onchain, otherChain[i].onchain);
    }
  }
  return out;
}

function chainsDivergedFromServer(clientChain, serverChain) {
  if (!Array.isArray(serverChain) || serverChain.length === 0) return false;
  const maxPrefix = Math.min(clientChain.length, serverChain.length);
  for (let i = 0; i < maxPrefix; i++) {
    if (clientChain[i]?.hash !== serverChain[i]?.hash) {
      return true;
    }
  }
  return false;
}

function withTimeout(promise, ms, label = 'RPC timeout') {
  return Promise.race([
    promise,
    new Promise((_, reject) => setTimeout(() => reject(new Error(`${label} (${ms}ms)`)), ms))
  ]);
}

async function waitForReceiptBounded(provider, txHash, maxWaitMs = 8000) {
  const deadline = Date.now() + maxWaitMs;
  while (Date.now() < deadline) {
    try {
      const receipt = await withTimeout(provider.getTransactionReceipt(txHash), 3000, 'getTransactionReceipt');
      if (receipt) return receipt;
    } catch {
      // retry until deadline
    }
    await new Promise((r) => setTimeout(r, 900));
  }
  return null;
}

async function anchorUnanchoredBlocks(chains, env, { maxBlocks = 3, budgetMs = 16000 } = {}) {
  const newlyAnchored = [];
  const anchorErrors = [];
  if (!env.RELAYER_PRIVATE_KEY || !env.CONTRACT_ADDRESS) {
    return { newlyAnchored, anchorErrors };
  }

  const primaryRpc = env.BASE_RPC_URL || 'https://base-rpc.publicnode.com';
  const rpcCandidates =
    (env.BASE_NETWORK || 'base-mainnet') === 'base-mainnet'
      ? [...new Set([primaryRpc, 'https://base-rpc.publicnode.com', 'https://mainnet.base.org'])]
      : [primaryRpc];

  const chainIdNum = Number(env.BASE_CHAIN_ID || 8453);
  const networkName = env.BASE_NETWORK || 'base-mainnet';
  const explorerBase =
    networkName === 'base-mainnet' ? 'https://basescan.org' : 'https://sepolia.basescan.org';

  const deadline = Date.now() + budgetMs;
  let processed = 0;

  for (const sid of ['jihoon', 'leehyun']) {
    const chain = chains[sid] || [];
    for (const block of chain) {
      if (processed >= maxBlocks || Date.now() > deadline) break;
      const oc = block.onchain;
      if (block.index === 0) continue;
      if (oc && oc.txHash && oc.matchesOnchain !== false) continue;
      if (oc && oc.alreadyOnchain && oc.matchesOnchain === true) continue;
      if (oc && oc.onchainConflict) continue;

      processed++;
      const chainIdHash = '0x' + (await sha256(block.chainId));
      let blockHandled = false;

      for (const rpcUrl of rpcCandidates) {
        if (Date.now() > deadline) break;
        const provider = new JsonRpcProvider(rpcUrl, chainIdNum, { staticNetwork: true });
        try {
          const wallet = new Wallet(env.RELAYER_PRIVATE_KEY, provider);
          const contract = new Contract(env.CONTRACT_ADDRESS, ANCHOR_ABI, wallet);

          const existing = await withTimeout(
            contract.anchoredBlocks(chainIdHash, BigInt(block.index)),
            5000,
            'anchoredBlocks'
          );
          if (existing && existing.anchoredAt && Number(existing.anchoredAt) > 0) {
            const matchesOnchain =
              String(existing.blockHash || '').toLowerCase() === ('0x' + block.hash).toLowerCase();
            if (matchesOnchain) {
              block.onchain = {
                provider: 'base',
                mode: 'single',
                network: networkName,
                contractAddress: env.CONTRACT_ADDRESS,
                txHash: oc?.txHash || null,
                alreadyOnchain: true,
                matchesOnchain: true,
                explorerUrl: oc?.txHash
                  ? `${explorerBase}/tx/${oc.txHash}`
                  : `${explorerBase}/address/${env.CONTRACT_ADDRESS}`,
                anchoredAt: new Date(Number(existing.anchoredAt) * 1000).toISOString()
              };
            } else {
              block.onchain = {
                provider: 'base',
                mode: 'single',
                network: networkName,
                contractAddress: env.CONTRACT_ADDRESS,
                txHash: null,
                alreadyOnchain: false,
                onchainConflict: true,
                onchainBlockHash: existing.blockHash,
                explorerUrl: `${explorerBase}/address/${env.CONTRACT_ADDRESS}`,
                anchoredAt: new Date(Number(existing.anchoredAt) * 1000).toISOString()
              };
            }
            blockHandled = true;
            break;
          }

          const tx = await withTimeout(
            contract.anchorBlock(
              chainIdHash,
              BigInt(block.index),
              '0x' + block.hash,
              '0x' + block.payloadHash,
              Number(block.reward?.amount || 0)
            ),
            7000,
            'anchorBlock'
          );

          await waitForReceiptBounded(provider, tx.hash, 6000);
          block.onchain = {
            provider: 'base',
            mode: 'single',
            network: networkName,
            contractAddress: env.CONTRACT_ADDRESS,
            txHash: tx.hash,
            matchesOnchain: true,
            explorerUrl: `${explorerBase}/tx/${tx.hash}`,
            anchoredAt: new Date().toISOString()
          };
          newlyAnchored.push({ studentId: sid, index: block.index, txHash: tx.hash });
          blockHandled = true;
          break;
        } catch (err) {
          const msg = err?.shortMessage || err?.message || String(err);
          console.error(`Anchor failed (${rpcUrl}) for ${sid}#${block.index}:`, msg);
          anchorErrors.push({ studentId: sid, index: block.index, rpcUrl, error: msg });
        } finally {
          try {
            provider.destroy();
          } catch {}
        }
      }
      if (!blockHandled) {
        // 다음 동기화 또는 크론에서 자동 재시도
      }
    }
  }
  return { newlyAnchored, anchorErrors };
}

/**
 * Strongly Consistent Singleton Ledger Durable Object (SQLite-backed)
 * - 모든 읽기/쓰기가 단일 SQLite 인스턴스에서 즉시 일관성 보장 (KV 60초 지연 제거)
 * - mutationQueue 직렬화로 동시 /api/sync 및 Base Relayer Nonce 충돌 100% 차단
 */
export class LedgerDO extends DurableObject {
  constructor(ctx, env) {
    super(ctx, env);
    this.sql = ctx.storage.sql;
    this.mutationQueue = Promise.resolve();
    this.sql.exec(`
      CREATE TABLE IF NOT EXISTS ledger_state (
        id INTEGER PRIMARY KEY CHECK (id = 1),
        data TEXT NOT NULL,
        version INTEGER NOT NULL DEFAULT 1,
        updated_at TEXT NOT NULL
      )
    `);
  }

  enqueueMutation(fn) {
    const next = this.mutationQueue.then(fn, fn);
    this.mutationQueue = next.then(
      () => {},
      () => {}
    );
    return next;
  }

  readRow() {
    const cursor = this.sql.exec('SELECT data, version, updated_at FROM ledger_state WHERE id = 1');
    for (const row of cursor) {
      return row;
    }
    return null;
  }

  async ensureLoaded() {
    const row = this.readRow();
    if (row) {
      const parsed = JSON.parse(row.data);
      return {
        chains: parsed.chains || {},
        solved: parsed.solved || {},
        version: Number(row.version || 1),
        updatedAt: row.updated_at || parsed.updatedAt || new Date().toISOString()
      };
    }

    // 최초 1회 기존 Cloudflare KV에서 자동 마이그레이션
    if (this.env.SHINPOW_KV) {
      const kvRaw = await this.env.SHINPOW_KV.get(KV_KEY);
      if (kvRaw) {
        const parsed = JSON.parse(kvRaw);
        const now = parsed.updatedAt || new Date().toISOString();
        const payload = {
          chains: parsed.chains || {},
          solved: parsed.solved || {},
          updatedAt: now
        };
        this.sql.exec(
          'INSERT OR REPLACE INTO ledger_state (id, data, version, updated_at) VALUES (1, ?, ?, ?)',
          JSON.stringify(payload),
          1,
          now
        );
        return { ...payload, version: 1 };
      }
    }
    return null;
  }

  saveRecord({ chains, solved, prevVersion = 0 }) {
    const now = new Date().toISOString();
    const version = Number(prevVersion || 0) + 1;
    const payload = { chains, solved, updatedAt: now };
    const serialized = JSON.stringify(payload);
    this.sql.exec(
      'INSERT OR REPLACE INTO ledger_state (id, data, version, updated_at) VALUES (1, ?, ?, ?)',
      serialized,
      version,
      now
    );

    // 재해 복구용 KV 백업 미러링 (읽기 경로에는 사용되지 않음)
    if (this.env.SHINPOW_KV) {
      this.ctx.waitUntil(
        this.env.SHINPOW_KV.put(KV_KEY, serialized).catch((err) => {
          console.warn('KV backup mirror failed:', err?.message);
        })
      );
    }

    return { ...payload, version };
  }

  async fetch(request) {
    const url = new URL(request.url);

    if (url.pathname === '/api/ledger' && request.method === 'GET') {
      const rec = await this.ensureLoaded();
      if (!rec) {
        return jsonResponse(
          { ok: true, empty: true, storage: 'durable-object-sqlite', chains: null, solved: null },
          request
        );
      }
      return jsonResponse({ ok: true, empty: false, storage: 'durable-object-sqlite', ...rec }, request);
    }

    if (url.pathname === '/api/sync' && request.method === 'POST') {
      let body;
      try {
        body = await request.json();
      } catch {
        return jsonResponse({ ok: false, error: '잘못된 JSON 요청' }, request, 400);
      }

      return this.enqueueMutation(async () => {
        try {
          const incomingChains = body.chains || {};
          const incomingSolved = body.solved || {};

          const existing = (await this.ensureLoaded()) || { chains: {}, solved: {}, version: 0 };
          const mergedChains = { ...(existing.chains || {}) };
          const diverged = {};

          for (const [sid, expectedChainId] of [
            ['jihoon', 'shinpow:jihoon'],
            ['leehyun', 'shinpow:leehyun']
          ]) {
            const clientChain = incomingChains[sid];
            const serverChain = mergedChains[sid];

            if (Array.isArray(clientChain) && clientChain.length > 0) {
              const valid = await verifyChain(clientChain, expectedChainId);
              if (!valid) {
                return jsonResponse({ ok: false, error: `${sid} 체인 무결성 검증 실패` }, request, 400);
              }

              if (chainsDivergedFromServer(clientChain, serverChain)) {
                diverged[sid] = true;
              } else if (!Array.isArray(serverChain) || clientChain.length > serverChain.length) {
                mergedChains[sid] = mergeChainArrayWithOnchain(clientChain, serverChain || []);
              } else {
                mergedChains[sid] = mergeChainArrayWithOnchain(serverChain, clientChain);
              }
            }
          }

          const mergedSolved = mergeSolvedMaps(existing.solved, incomingSolved);

          const dataChangedBeforeAnchor =
            !existing.version ||
            canonicalStringify(mergedChains) !== canonicalStringify(existing.chains || {}) ||
            canonicalStringify(mergedSolved) !== canonicalStringify(existing.solved || {});

          // 1단계: 실제 변화가 있을 때만 Base RPC 대기 전에 먼저 SQLite에 안전하게 커밋
          let saved = dataChangedBeforeAnchor
            ? this.saveRecord({
                chains: mergedChains,
                solved: mergedSolved,
                prevVersion: existing.version
              })
            : {
                chains: mergedChains,
                solved: mergedSolved,
                version: existing.version,
                updatedAt: existing.updatedAt
              };

          // 2단계: 직렬화된 락 안에서 미앵커링 블록을 Base Mainnet에 기록 후 txHash 커밋
          const beforeOnchainSnapshot = canonicalStringify(mergedChains);
          const { newlyAnchored, anchorErrors } = await anchorUnanchoredBlocks(mergedChains, this.env);
          if (newlyAnchored.length > 0 || canonicalStringify(mergedChains) !== beforeOnchainSnapshot) {
            saved = this.saveRecord({
              chains: mergedChains,
              solved: mergedSolved,
              prevVersion: saved.version
            });
          }

          return jsonResponse(
            { ok: true, storage: 'durable-object-sqlite', ...saved, newlyAnchored, anchorErrors, diverged },
            request
          );
        } catch (err) {
          return jsonResponse({ ok: false, error: err?.message || '동기화 오류' }, request, 500);
        }
      });
    }

    if (url.pathname === '/api/anchor' && request.method === 'POST') {
      return this.enqueueMutation(async () => {
        try {
          const existing = await this.ensureLoaded();
          if (!existing) {
            return jsonResponse({ ok: true, empty: true, newlyAnchored: [] }, request);
          }
          const chains = structuredClone(existing.chains || {});
          const beforeSnapshot = JSON.stringify(chains);
          const { newlyAnchored, anchorErrors } = await anchorUnanchoredBlocks(chains, this.env);
          let version = existing.version;
          if (newlyAnchored.length > 0 || JSON.stringify(chains) !== beforeSnapshot) {
            const saved = this.saveRecord({
              chains,
              solved: existing.solved || {},
              prevVersion: existing.version
            });
            version = saved.version;
          }
          return jsonResponse(
            { ok: true, storage: 'durable-object-sqlite', version, newlyAnchored, anchorErrors },
            request
          );
        } catch (err) {
          return jsonResponse({ ok: false, error: err?.message || '앵커링 오류' }, request, 500);
        }
      });
    }

    if (url.pathname === '/api/reset' && request.method === 'POST') {
      const pin = request.headers.get('X-Parent-Pin') || '';
      const expectedPin = this.env.PARENT_PIN || '2026';
      if (pin !== expectedPin) {
        return jsonResponse({ ok: false, error: 'PIN 불일치' }, request, 403);
      }
      return this.enqueueMutation(async () => {
        this.sql.exec('DELETE FROM ledger_state WHERE id = 1');
        if (this.env.SHINPOW_KV) {
          await this.env.SHINPOW_KV.delete(KV_KEY).catch(() => {});
        }
        return jsonResponse({ ok: true, reset: true }, request);
      });
    }

    return jsonResponse({ ok: false, error: 'Not Found' }, request, 404);
  }
}

function getLedgerStub(env) {
  const id = env.LEDGER_DO.idFromName(DO_SINGLETON_NAME);
  return env.LEDGER_DO.get(id);
}

export default {
  async fetch(request, env) {
    if (request.method === 'OPTIONS') {
      return new Response(null, { status: 204, headers: corsHeaders(request) });
    }

    const url = new URL(request.url);

    if (url.pathname === '/api/health' && request.method === 'GET') {
      return jsonResponse(
        {
          ok: true,
          storage: 'durable-object-sqlite',
          network: env.BASE_NETWORK || 'base-mainnet',
          contractAddress: env.CONTRACT_ADDRESS || '',
          relayerConfigured: Boolean(env.RELAYER_PRIVATE_KEY)
        },
        request
      );
    }

    if (
      url.pathname === '/api/ledger' ||
      url.pathname === '/api/sync' ||
      url.pathname === '/api/anchor' ||
      url.pathname === '/api/reset'
    ) {
      const stub = getLedgerStub(env);
      return stub.fetch(request);
    }

    return jsonResponse({ ok: false, error: 'Not Found' }, request, 404);
  },

  /**
   * Cloudflare Cron Trigger (05:25 & 05:55 KST)
   * 1. GitHub Actions daily-math.yml workflow_dispatch 호출
   * 2. 혹시 일시적 RPC 장애로 누락된 미앵커링 블록이 있다면 자동 재시도
   */
  async scheduled(_controller, env) {
    if (env.GH_DISPATCH_TOKEN) {
      const res = await fetch(
        'https://api.github.com/repos/Namaste-cloud/ShinPoW/actions/workflows/daily-math.yml/dispatches',
        {
          method: 'POST',
          headers: {
            Authorization: `Bearer ${env.GH_DISPATCH_TOKEN}`,
            Accept: 'application/vnd.github+json',
            'User-Agent': 'shinpow-worker-cron',
            'Content-Type': 'application/json'
          },
          body: JSON.stringify({
            ref: 'main',
            inputs: { force: 'false' }
          })
        }
      );
      console.log('GitHub daily-math dispatch status:', res.status);
    } else {
      console.warn('GH_DISPATCH_TOKEN not set; skipping daily-math dispatch');
    }

    try {
      const stub = getLedgerStub(env);
      const anchorRes = await stub.fetch('https://shinpow-do.internal/api/anchor', { method: 'POST' });
      console.log('Scheduled auto-anchor check:', anchorRes.status);
    } catch (err) {
      console.warn('Scheduled auto-anchor check failed:', err?.message);
    }
  }
};
