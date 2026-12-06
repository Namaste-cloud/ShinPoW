/**
 * ShinPoW Cloud Sync + Base L2 Auto-Anchoring Relayer (Cloudflare Worker)
 * ---------------------------------------------------------------------------
 * 1. 멀티 기기 실시간 원장 동기화 (Cloudflare KV, Longest Valid Chain 병합)
 * 2. Protocol v1 암호학 검증 통과 블록만 수락 (위변조/어뷰징 차단)
 * 3. 미앵커링 블록을 Base Sepolia / Base Mainnet ShinPoWAnchor.sol에 자동 기록
 */

import { Wallet, JsonRpcProvider, Contract } from 'ethers';

const PROTOCOL_MAGIC = 'SHINPOW';
const PROTOCOL_VERSION = 1;
const GENESIS_PREV_HASH = '0'.repeat(64);
const KV_KEY = 'shinpow_official_ledger_v1';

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

async function anchorUnanchoredBlocks(chains, env) {
  const newlyAnchored = [];
  if (!env.RELAYER_PRIVATE_KEY || !env.CONTRACT_ADDRESS) {
    return newlyAnchored;
  }

  const rpcUrl = env.BASE_RPC_URL || 'https://base-sepolia-rpc.publicnode.com';
  const chainIdNum = Number(env.BASE_CHAIN_ID || 84532);
  const networkName = env.BASE_NETWORK || 'base-sepolia';
  const explorerBase =
    networkName === 'base-mainnet' ? 'https://basescan.org' : 'https://sepolia.basescan.org';

  const provider = new JsonRpcProvider(rpcUrl, chainIdNum, { staticNetwork: true });
  const wallet = new Wallet(env.RELAYER_PRIVATE_KEY, provider);
  const contract = new Contract(env.CONTRACT_ADDRESS, ANCHOR_ABI, wallet);

  for (const sid of ['jihoon', 'leehyun']) {
    const chain = chains[sid] || [];
    for (const block of chain) {
      const oc = block.onchain;
      if (block.index === 0) continue;
      if (oc && oc.txHash && oc.matchesOnchain !== false) continue;
      if (oc && oc.alreadyOnchain && oc.matchesOnchain === true) continue;
      if (oc && oc.onchainConflict) continue;

      try {
        const chainIdHash = '0x' + (await sha256(block.chainId));
        const existing = await contract.anchoredBlocks(chainIdHash, BigInt(block.index));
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
          continue;
        }

        const tx = await contract.anchorBlock(
          chainIdHash,
          BigInt(block.index),
          '0x' + block.hash,
          '0x' + block.payloadHash,
          Number(block.reward?.amount || 0)
        );
        await tx.wait(1);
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
      } catch (err) {
        console.error(`Anchor failed for ${sid}#${block.index}:`, err?.shortMessage || err?.message);
      }
    }
  }
  return newlyAnchored;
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
          network: env.BASE_NETWORK || 'base-sepolia',
          contractAddress: env.CONTRACT_ADDRESS || '',
          relayerConfigured: Boolean(env.RELAYER_PRIVATE_KEY)
        },
        request
      );
    }

    if (url.pathname === '/api/ledger' && request.method === 'GET') {
      const raw = await env.SHINPOW_KV.get(KV_KEY);
      if (!raw) {
        return jsonResponse({ ok: true, empty: true, chains: null, solved: null }, request);
      }
      return jsonResponse({ ok: true, empty: false, ...JSON.parse(raw) }, request);
    }

    if (url.pathname === '/api/sync' && request.method === 'POST') {
      try {
        const body = await request.json();
        const incomingChains = body.chains || {};
        const incomingSolved = body.solved || {};

        const existingRaw = await env.SHINPOW_KV.get(KV_KEY);
        const existing = existingRaw ? JSON.parse(existingRaw) : { chains: {}, solved: {} };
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
              // 분기(포크) 보호: 이미 서버(및 온체인)에 저장된 접두사는 절대 덮어쓰지 않고 클라이언트가 Rebase 하도록 알림
              diverged[sid] = true;
            } else if (!Array.isArray(serverChain) || clientChain.length > serverChain.length) {
              mergedChains[sid] = mergeChainArrayWithOnchain(clientChain, serverChain || []);
            } else {
              mergedChains[sid] = mergeChainArrayWithOnchain(serverChain, clientChain);
            }
          }
        }

        let mergedSolved = mergeSolvedMaps(existing.solved, incomingSolved);
        const newlyAnchored = await anchorUnanchoredBlocks(mergedChains, env);

        // RPC 대기 중 다른 동시 요청이 먼저 기록한 블록/txHash가 유실되지 않도록 KV 재조회 후 병합 저장
        const latestRaw = await env.SHINPOW_KV.get(KV_KEY);
        if (latestRaw) {
          const latest = JSON.parse(latestRaw);
          mergedSolved = mergeSolvedMaps(latest.solved, mergedSolved);
          for (const sid of ['jihoon', 'leehyun']) {
            const latestChain = latest.chains?.[sid];
            const ourChain = mergedChains[sid];
            if (Array.isArray(latestChain) && Array.isArray(ourChain)) {
              if (!chainsDivergedFromServer(ourChain, latestChain) && latestChain.length > ourChain.length) {
                mergedChains[sid] = mergeChainArrayWithOnchain(latestChain, ourChain);
              } else {
                mergedChains[sid] = mergeChainArrayWithOnchain(ourChain, latestChain);
              }
            }
          }
        }

        const record = {
          chains: mergedChains,
          solved: mergedSolved,
          updatedAt: new Date().toISOString()
        };
        await env.SHINPOW_KV.put(KV_KEY, JSON.stringify(record));

        return jsonResponse({ ok: true, ...record, newlyAnchored, diverged }, request);
      } catch (err) {
        return jsonResponse({ ok: false, error: err?.message || '동기화 오류' }, request, 500);
      }
    }

    if (url.pathname === '/api/reset' && request.method === 'POST') {
      const pin = request.headers.get('X-Parent-Pin') || '';
      const expectedPin = env.PARENT_PIN || '2026';
      if (pin !== expectedPin) {
        return jsonResponse({ ok: false, error: 'PIN 불일치' }, request, 403);
      }
      await env.SHINPOW_KV.delete(KV_KEY);
      return jsonResponse({ ok: true, reset: true }, request);
    }

    return jsonResponse({ ok: false, error: 'Not Found' }, request, 404);
  },

  /**
   * Cloudflare Cron Trigger (05:25 & 05:55 KST)
   * GitHub Actions 무료 크론의 누락을 막기 위해 Cloudflare에서 직접 workflow_dispatch 호출
   */
  async scheduled(_controller, env) {
    if (!env.GH_DISPATCH_TOKEN) {
      console.warn('GH_DISPATCH_TOKEN not set; skipping daily-math dispatch');
      return;
    }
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
  }
};

