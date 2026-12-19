import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';

import { APP_CONFIG } from '../config.js';
import { sha256, sha256Pure, canonicalStringify, computeMerkleRoot } from '../src/core/crypto.js';
import {
  createGenesisBlock,
  mineBlock,
  verifyChain,
  summarizeChain,
  mergeDivergedChains,
  pickBetterOnchain
} from '../src/core/chain.js';
import {
  verifyAnswer,
  encryptAnswer,
  decryptAnswer,
  getMinedPartsForDay,
  computePendingMathReward,
  buildMathBlockPayload,
  parseProblemsPayload
} from '../src/modules/math/mathModule.js';
import {
  createActivityTx,
  buildActivityBlockSpec
} from '../src/modules/activity/activityModule.js';
import { DEFAULT_MATH_PROBLEMS } from '../src/modules/math/defaultProblems.js';
import { validateAndParseLedgerBundle } from '../src/adapters/storageAdapter.js';
import { mergeProblems } from '../src/adapters/feedAdapter.js';
import { hasLocalUnsyncedWork, mergeSolvedMaps } from '../src/adapters/cloudAdapter.js';
import {
  SELECTOR_ANCHOR_BLOCK,
  SELECTOR_ANCHOR_BATCH,
  encodeAnchorBlockCalldata,
  encodeAnchorBatchCalldata
} from '../src/adapters/onchainAdapter.js';
import {
  OTS_HEADER_MAGIC,
  OTS_VERSION,
  OTS_OP_SHA256,
  buildOtsProofBytes,
  bytesToBase64,
  base64ToBytes
} from '../src/adapters/opentimestampsAdapter.js';

test('SHA-256 pure JS fallback matches Web Crypto API', async () => {
  const vectors = ['', 'abc', 'SHINPOW|v1|test', '한글 수학 문제 테스트 123'];
  for (const input of vectors) {
    const webHash = await sha256(input);
    const pureHash = sha256Pure(input);
    assert.equal(pureHash, webHash, `Mismatch for input: ${input}`);
    assert.match(webHash, /^[0-9a-f]{64}$/);
  }
});

test('canonicalStringify is deterministic regardless of key order', () => {
  const a = { z: 1, a: { d: 4, b: 2 }, arr: [{ y: 1, x: 2 }] };
  const b = { arr: [{ x: 2, y: 1 }], a: { b: 2, d: 4 }, z: 1 };
  assert.equal(canonicalStringify(a), canonicalStringify(b));
});

const SAMPLE_DAY = {
  id: 'jh-sample-1',
  label: '2026-11-21 (토)',
  basic: {
    id: 'jh-sample-1-basic',
    topic: '원의 넓이 · 3등급',
    question: '반지름이 6cm인 원의 넓이는?',
    answerHash: 'f24f336a1882b3c73c67da95fede2497b8416d658091a0eff2c3c60d94cf0cb3'
  },
  adv: {
    id: 'jh-sample-1-adv',
    topic: '비례배분 · 4등급',
    question: '구슬 63개를 5:4로 나누면 차이?',
    answerHash: '155ac54c8346f193705ca6affa6a92f21c2f333f0a8375be14e2c3da3290cb16'
  }
};

test('Math answer hashing & verification handles units, spaces, and fractions accurately', async () => {
  const sample = await parseProblemsPayload(
    {
      jihoon: [
        {
          id: 't1',
          label: 'test',
          basic: { topic: '원의 넓이', question: 'Q1', answer: '111.6' },
          adv: { topic: '분수', question: 'Q2', answer: '3/8' }
        }
      ],
      leehyun: []
    },
    APP_CONFIG.protocol.answerSalt
  );
  assert.equal(await verifyAnswer(sample.jihoon[0].basic, '111.6 cm²', APP_CONFIG.protocol.answerSalt), true);
  assert.equal(await verifyAnswer(sample.jihoon[0].adv, ' 3/8 ', APP_CONFIG.protocol.answerSalt), true);
  assert.equal(await verifyAnswer(sample.jihoon[0].adv, '5/8', APP_CONFIG.protocol.answerSalt), false);
});

test('data/problems.json is valid JSON with SHA-256 hashed answers only (no plaintext answers)', async () => {
  const raw = await fs.readFile(path.resolve('data/problems.json'), 'utf8');
  const parsed = JSON.parse(raw);
  assert.ok(Array.isArray(parsed.jihoon));
  assert.ok(Array.isArray(parsed.leehyun));
  for (const sid of ['jihoon', 'leehyun']) {
    for (const day of parsed[sid]) {
      const partsToCheck = day.challenge ? ['basic', 'adv', 'challenge'] : ['basic', 'adv'];
      for (const part of partsToCheck) {
        assert.equal('answer' in day[part], false, `Plaintext answer leaked in ${day.id}.${part}`);
        assert.match(day[part].answerHash, /^[0-9a-f]{64}$/, `Invalid answerHash in ${day.id}.${part}`);
        if (day[part].answerEnc) {
          assert.match(day[part].answerEnc, /^[0-9a-f]+$/, `Invalid answerEnc hex in ${day.id}.${part}`);
        }
      }
    }
  }
});

test('Cumulative TIME rewards: +1 CORE, +2 BOOST, +3 MASTER, and zero double-claiming', async () => {
  const tiers = APP_CONFIG.tiers;

  // 1) Basic only -> CORE (+1 TIME)
  let r = computePendingMathReward({
    solvedDay: { basic: true, adv: false },
    minedParts: { basicMined: false, advMined: false },
    tiers
  });
  assert.deepEqual(r, { canMine: true, tier: 'CORE', rewardAmount: 1, parts: ['basic'] });

  // 2) Basic already mined, Adv now solved -> BOOST (+2 TIME)
  r = computePendingMathReward({
    solvedDay: { basic: true, adv: true },
    minedParts: { basicMined: true, advMined: false },
    tiers
  });
  assert.deepEqual(r, { canMine: true, tier: 'BOOST', rewardAmount: 2, parts: ['adv'] });

  // 3) Both solved before mining -> MASTER (+3 TIME)
  r = computePendingMathReward({
    solvedDay: { basic: true, adv: true },
    minedParts: { basicMined: false, advMined: false },
    tiers
  });
  assert.deepEqual(r, { canMine: true, tier: 'MASTER', rewardAmount: 3, parts: ['basic', 'adv'] });

  // 4) Both mined -> blocked
  r = computePendingMathReward({
    solvedDay: { basic: true, adv: true },
    minedParts: { basicMined: true, advMined: true },
    tiers
  });
  assert.equal(r.canMine, false);
  assert.equal(r.rewardAmount, 0);
});

test('Protocol v1 Genesis -> Mine -> Verify -> Detect tampering', async () => {
  const stu = APP_CONFIG.students.jihoon;
  const genesis = await createGenesisBlock({
    chainId: stu.chainId,
    studentId: stu.id,
    studentName: stu.name,
    rewardUnit: APP_CONFIG.rewardUnit,
    timestamp: APP_CONFIG.protocol.genesisTimestamp,
    note: APP_CONFIG.protocol.genesisNote
  });

  const day = SAMPLE_DAY;
  const block1 = await mineBlock({
    prevBlock: genesis,
    chainId: stu.chainId,
    module: 'math',
    tier: 'CORE',
    reward: { amount: 1, unit: 'TIME' },
    payload: buildMathBlockPayload({ day, parts: ['basic'] }),
    difficulty: '00'
  });

  assert.equal(block1.index, 1);
  assert.equal(block1.prevHash, genesis.hash);
  assert.ok(block1.hash.startsWith('00'));

  const block2 = await mineBlock({
    prevBlock: block1,
    chainId: stu.chainId,
    module: 'math',
    tier: 'BOOST',
    reward: { amount: 2, unit: 'TIME' },
    payload: buildMathBlockPayload({ day, parts: ['adv'] }),
    difficulty: '00'
  });

  const chain = [genesis, block1, block2];
  const mined = getMinedPartsForDay(chain, day.id);
  assert.deepEqual(mined, { basicMined: true, advMined: true, allMined: true });

  const stats = summarizeChain(chain);
  assert.equal(stats.totalReward, 3);
  assert.equal(stats.coreCount, 1);
  assert.equal(stats.boostCount, 1);
  assert.equal(stats.height, 2);

  // Full verification passes
  const check = await verifyChain(chain, stu.chainId);
  assert.equal(check.valid, true);
  assert.equal(check.height, 2);
  assert.match(check.merkleRoot, /^[0-9a-f]{64}$/);

  // Adding onchain metadata AFTER mining does NOT invalidate the block hash
  block2.onchain = { txHash: '0x' + 'ab'.repeat(32), network: 'base-sepolia' };
  const checkAfterAnchor = await verifyChain(chain, stu.chainId);
  assert.equal(checkAfterAnchor.valid, true);

  // Tamper reward -> detected!
  const tamperedReward = structuredClone(chain);
  tamperedReward[1].reward.amount = 999;
  const resReward = await verifyChain(tamperedReward, stu.chainId);
  assert.equal(resReward.valid, false);
  assert.equal(resReward.failIndex, 1);

  // Tamper payload -> detected!
  const tamperedPayload = structuredClone(chain);
  tamperedPayload[2].payload.label = 'HACKED';
  const resPayload = await verifyChain(tamperedPayload, stu.chainId);
  assert.equal(resPayload.valid, false);
  assert.equal(resPayload.failIndex, 2);
});

test('Ledger restore validates both student chains cryptographically', async () => {
  const jGen = await createGenesisBlock({
    chainId: APP_CONFIG.students.jihoon.chainId,
    studentId: 'jihoon',
    studentName: '신지훈'
  });
  const lGen = await createGenesisBlock({
    chainId: APP_CONFIG.students.leehyun.chainId,
    studentId: 'leehyun',
    studentName: '신이현'
  });

  const validBundle = JSON.stringify({
    format: 'shinpow-ledger-v1',
    chains: { jihoon: [jGen], leehyun: [lGen] }
  });

  const restored = await validateAndParseLedgerBundle(validBundle, APP_CONFIG.students);
  assert.equal(restored.verifiedSummaries.jihoon.valid, true);
  assert.equal(restored.verifiedSummaries.leehyun.valid, true);

  const badChain = structuredClone(jGen);
  badChain.hash = 'ff'.repeat(32);
  await assert.rejects(
    validateAndParseLedgerBundle(JSON.stringify({ chains: { jihoon: [badChain], leehyun: [lGen] } }), APP_CONFIG.students),
    /검증 실패/
  );
});

test('Problem JSON import hashes plaintext answers & mergeProblems avoids duplicates', async () => {
  const incomingJson = {
    jihoon: [
      {
        id: 'jh-2026-11-20',
        label: '2026-11-20',
        basic: { topic: '소수 나눗셈', question: '12.6 / 0.3 = ?', answer: '42' },
        adv: { topic: '비례식', question: '3:5 = 21:x', answer: '35' }
      }
    ],
    leehyun: []
  };

  const parsed = await parseProblemsPayload(incomingJson, APP_CONFIG.protocol.answerSalt);
  assert.equal(parsed.jihoon.length, 1);
  assert.equal('answer' in parsed.jihoon[0].basic, false);
  assert.match(parsed.jihoon[0].basic.answerHash, /^[0-9a-f]{64}$/);
  assert.equal(await verifyAnswer(parsed.jihoon[0].basic, '42', APP_CONFIG.protocol.answerSalt), true);

  const existing = structuredClone(DEFAULT_MATH_PROBLEMS);
  const firstMerge = mergeProblems(existing, parsed, ['jihoon', 'leehyun']);
  assert.equal(firstMerge.addedCount, 1);
  assert.equal(existing.jihoon[0].id, 'jh-2026-11-20');

  // Re-merging identical problem yields 0 changes
  const secondMerge = mergeProblems(existing, parsed, ['jihoon', 'leehyun']);
  assert.equal(secondMerge.addedCount, 0);
  assert.equal(secondMerge.updatedCount, 0);
});

test('Base on-chain ABI calldata encoding matches ShinPoWAnchor.sol fixed-word layout', async () => {
  const stu = APP_CONFIG.students.jihoon;
  const genesis = await createGenesisBlock({
    chainId: stu.chainId,
    studentId: stu.id,
    studentName: stu.name
  });
  const block1 = await mineBlock({
    prevBlock: genesis,
    chainId: stu.chainId,
    module: 'math',
    tier: 'MASTER',
    reward: { amount: 3, unit: 'TIME' },
    payload: { dayId: 'test', label: 'test', parts: ['adv', 'basic'] },
    difficulty: '00'
  });

  const singleData = await encodeAnchorBlockCalldata(block1);
  // 0x + 8 hex selector + 5 * 64 hex words = 2 + 8 + 320 = 330 chars
  assert.ok(singleData.startsWith(SELECTOR_ANCHOR_BLOCK));
  assert.equal(singleData.length, 330);

  // Verify negative rewardDelta (-2 TIME game usage) encodes as two's complement int256
  const gameBlock = await mineBlock({
    prevBlock: block1,
    chainId: stu.chainId,
    module: 'game',
    tier: 'GAME',
    reward: { amount: -2, unit: 'TIME' },
    payload: { label: '마인크래프트 20분', activities: [] },
    difficulty: '00'
  });
  const negData = await encodeAnchorBlockCalldata(gameBlock);
  assert.ok(negData.startsWith(SELECTOR_ANCHOR_BLOCK));
  assert.equal(negData.length, 330);
  assert.ok(negData.endsWith('f'.repeat(63) + 'e'), 'Expected -2 two-complement word');

  const root = await computeMerkleRoot([block1.hash, gameBlock.hash]);
  const batchData = await encodeAnchorBatchCalldata({
    chainId: stu.chainId,
    fromIndex: 1,
    toIndex: 2,
    merkleRoot: root
  });
  // 0x + 8 hex selector + 4 * 64 hex words = 2 + 8 + 256 = 266 chars
  assert.ok(batchData.startsWith(SELECTOR_ANCHOR_BATCH));
  assert.equal(batchData.length, 266);
});

test('Adapter ABI selectors match solc-compiled ShinPoWAnchor artifact', async () => {
  const artifact = JSON.parse(await fs.readFile(path.resolve('contracts/artifacts/ShinPoWAnchor.json'), 'utf8'));
  const ids = artifact.methodIdentifiers;
  assert.equal(SELECTOR_ANCHOR_BLOCK, '0x' + ids['anchorBlock(bytes32,uint256,bytes32,bytes32,int16)']);
  assert.equal(SELECTOR_ANCHOR_BATCH, '0x' + ids['anchorBatchRoot(bytes32,uint256,uint256,bytes32)']);
});

test('Trustless activities enforce 0 TIME for memory/reading/study/project and OP_RETURN note in math blocks', async () => {
  const stu = APP_CONFIG.students.leehyun;
  const genesis = await createGenesisBlock({
    chainId: stu.chainId,
    studentId: stu.id,
    studentName: stu.name
  });

  // 1) Math block with optional OP_RETURN 1-line memory note
  const mathPayload = buildMathBlockPayload({
    day: SAMPLE_DAY,
    parts: ['basic', 'adv'],
    note: '곱셈과 나눗셈 둘 다 혼자 힘으로 풀었다!',
    mood: '😎'
  });
  assert.equal(mathPayload.note, '곱셈과 나눗셈 둘 다 혼자 힘으로 풀었다!');
  const block1 = await mineBlock({
    prevBlock: genesis,
    chainId: stu.chainId,
    module: 'math',
    tier: 'MASTER',
    reward: { amount: 3, unit: 'TIME' },
    payload: mathPayload,
    difficulty: '00'
  });

  // 2) Self-attested memory/reading/study/project MUST always be 0 TIME
  const txMemory = createActivityTx({
    category: 'memory',
    title: '가족과 한강 자전거',
    memo: '노을이 정말 예뻤다!',
    mood: '🤩',
    tags: '#가족 #추억'
  });
  const txReading = createActivityTx({
    category: 'reading',
    title: '해리포터와 마법사의 돌',
    durationMinutes: 40,
    memo: '호그와트 입학 장면이 재미있었다.',
    tags: '#독서 #판타지'
  });
  assert.equal(txMemory.timeDelta, 0);
  assert.equal(txReading.timeDelta, 0);
  assert.deepEqual(txReading.tags, ['독서', '판타지']);

  const memSpec = buildActivityBlockSpec(txMemory);
  assert.equal(memSpec.module, 'memory');
  assert.equal(memSpec.rewardAmount, 0);

  const block2 = await mineBlock({
    prevBlock: block1,
    chainId: stu.chainId,
    module: memSpec.module,
    tier: memSpec.tier,
    reward: { amount: memSpec.rewardAmount, unit: 'TIME' },
    payload: memSpec.payload,
    difficulty: '00'
  });

  const readSpec = buildActivityBlockSpec(txReading);
  assert.equal(readSpec.module, 'reading');
  assert.equal(readSpec.tier, 'READING');
  assert.equal(readSpec.rewardAmount, 0);

  const block3 = await mineBlock({
    prevBlock: block2,
    chainId: stu.chainId,
    module: readSpec.module,
    tier: readSpec.tier,
    reward: { amount: readSpec.rewardAmount, unit: 'TIME' },
    payload: readSpec.payload,
    difficulty: '00'
  });

  const chain = [genesis, block1, block2, block3];
  const verifyRes = await verifyChain(chain, stu.chainId);
  assert.equal(verifyRes.valid, true);

  // Tampering with the OP_RETURN note inside block1 must break payloadHash verification!
  const tamperedNote = structuredClone(chain);
  tamperedNote[1].payload.note = '변조된 추억';
  const tamperedRes = await verifyChain(tamperedNote, stu.chainId);
  assert.equal(tamperedRes.valid, false);
  assert.equal(tamperedRes.failIndex, 1);

  const stats = summarizeChain(chain);
  assert.equal(stats.earnedTime, 3);
  assert.equal(stats.spentTime, 0);
  assert.equal(stats.balanceTime, 3);
  assert.equal(stats.moduleCounts.math, 1);
  assert.equal(stats.moduleCounts.memory, 1);
  assert.equal(stats.moduleCounts.reading, 1);
});

test('OpenTimestamps (.ots) binary proof framing & Base64 round-trip', () => {
  const sampleDigest = 'ab'.repeat(32);
  const fakeCalendar = new Uint8Array([0xf0, 0x08, 0x01, 0x02, 0x03, 0x04, 0x05, 0x06, 0x07, 0x08]);
  const proof = buildOtsProofBytes(sampleDigest, fakeCalendar);

  assert.equal(proof.length, OTS_HEADER_MAGIC.length + 2 + 32 + fakeCalendar.length);
  assert.deepEqual(proof.slice(0, OTS_HEADER_MAGIC.length), OTS_HEADER_MAGIC);
  assert.equal(proof[OTS_HEADER_MAGIC.length], OTS_VERSION);
  assert.equal(proof[OTS_HEADER_MAGIC.length + 1], OTS_OP_SHA256);

  const b64 = bytesToBase64(proof);
  const restored = base64ToBytes(b64);
  assert.deepEqual(restored, proof);

  const chainWithOts = [
    { index: 0, reward: { amount: 0 }, onchain: null },
    { index: 1, reward: { amount: 1 }, onchain: { provider: 'opentimestamps', otsBase64: b64 } }
  ];
  const stats = summarizeChain(chainWithOts);
  assert.equal(stats.anchoredCount, 1);
  assert.equal(stats.unanchoredCount, 0);
});

test('Daily 3-problem mode: Challenge Level 5 (+3 TIME), cumulative +6 TIME max, & answerEnc round-trip', async () => {
  const parsed = await parseProblemsPayload(
    {
      jihoon: [
        {
          id: 'jh-3p-test',
          label: '2026-12-03 (목)',
          basic: { topic: '일차함수와 주식 · 3등급', question: 'Q1', answer: '15000' },
          adv: { topic: '도형의 닮음과 마인크래프트 · 4등급', question: 'Q2', answer: '20' },
          challenge: { topic: '양자·RSA 보안 · 5등급', question: 'Q3', answer: '3/8' }
        }
      ],
      leehyun: []
    },
    APP_CONFIG.protocol.answerSalt
  );

  const day = parsed.jihoon[0];
  assert.equal('answer' in day.challenge, false);
  assert.match(day.challenge.answerHash, /^[0-9a-f]{64}$/);
  assert.equal(await decryptAnswer(day.basic.id, day.basic.answerEnc, APP_CONFIG.protocol.answerSalt), '15000');
  assert.equal(await decryptAnswer(day.challenge.id, day.challenge.answerEnc, APP_CONFIG.protocol.answerSalt), '3/8');
  assert.equal(await verifyAnswer(day.challenge, ' 3/8 ', APP_CONFIG.protocol.answerSalt), true);

  // Arbitrary length UTF-8 round-trip
  const longText = '양자컴퓨터와 블록체인 3/8 테스트 값 확인 완료';
  const encLong = await encryptAnswer('custom-utf8', longText, APP_CONFIG.protocol.answerSalt);
  assert.equal(await decryptAnswer('custom-utf8', encLong, APP_CONFIG.protocol.answerSalt), longText);

  const tiers = APP_CONFIG.tiers;
  const avail = ['basic', 'adv', 'challenge'];

  // Challenge alone -> CHALLENGE (+3 TIME)
  let pending = computePendingMathReward({
    solvedDay: { basic: false, adv: false, challenge: true },
    minedParts: { basicMined: false, advMined: false, challengeMined: false },
    tiers,
    availableParts: avail
  });
  assert.deepEqual(pending, { canMine: true, tier: 'CHALLENGE', rewardAmount: 3, parts: ['challenge'] });

  // Basic + Adv on a 3-problem day -> COMBO (+3 TIME), NOT MASTER!
  pending = computePendingMathReward({
    solvedDay: { basic: true, adv: true, challenge: false },
    minedParts: { basicMined: false, advMined: false, challengeMined: false },
    tiers,
    availableParts: avail
  });
  assert.deepEqual(pending, { canMine: true, tier: 'COMBO', rewardAmount: 3, parts: ['basic', 'adv'] });

  // All 3 solved -> MASTER (+6 TIME)
  pending = computePendingMathReward({
    solvedDay: { basic: true, adv: true, challenge: true },
    minedParts: { basicMined: false, advMined: false, challengeMined: false },
    tiers,
    availableParts: avail
  });
  assert.deepEqual(pending, { canMine: true, tier: 'MASTER', rewardAmount: 6, parts: ['basic', 'adv', 'challenge'] });

  // Mine block with all 3 parts and verify Protocol v1 integrity
  const stu = APP_CONFIG.students.jihoon;
  const genesis = await createGenesisBlock({
    chainId: stu.chainId,
    studentId: stu.id,
    studentName: stu.name,
    rewardUnit: APP_CONFIG.rewardUnit,
    timestamp: APP_CONFIG.protocol.genesisTimestamp,
    note: APP_CONFIG.protocol.genesisNote
  });
  const block1 = await mineBlock({
    prevBlock: genesis,
    chainId: stu.chainId,
    module: 'math',
    tier: pending.tier,
    reward: { amount: pending.rewardAmount, unit: 'TIME' },
    payload: buildMathBlockPayload({ day, parts: pending.parts }),
    difficulty: '00'
  });

  const chain = [genesis, block1];
  const check = await verifyChain(chain, stu.chainId);
  assert.equal(check.valid, true);

  const mined = getMinedPartsForDay(chain, day.id, day);
  assert.deepEqual(mined, { basicMined: true, advMined: true, challengeMined: true, allMined: true });

  const stats = summarizeChain(chain);
  assert.equal(stats.totalReward, 6);
  assert.equal(stats.masterCount, 1);

  // mergeProblems detects answerEnc / challenge addition on existing dayId
  const existing = {
    jihoon: [
      {
        id: 'jh-3p-test',
        label: '2026-12-03 (목)',
        basic: { ...day.basic, answerEnc: undefined },
        adv: { ...day.adv, answerEnc: undefined }
      }
    ],
    leehyun: []
  };
  const merged = mergeProblems(existing, parsed, ['jihoon', 'leehyun']);
  assert.equal(merged.updatedCount, 1);
  assert.ok(existing.jihoon[0].challenge);
  assert.ok(existing.jihoon[0].basic.answerEnc);
});

test('Multi-device chain divergence safely rebases unpushed blocks and preserves real txHash', async () => {
  const stu = APP_CONFIG.students.leehyun;
  const genesis = await createGenesisBlock({
    chainId: stu.chainId,
    studentId: stu.id,
    studentName: stu.name,
    rewardUnit: APP_CONFIG.rewardUnit,
    timestamp: APP_CONFIG.protocol.genesisTimestamp,
    note: APP_CONFIG.protocol.genesisNote
  });

  const dayA = {
    id: 'lh-day-a',
    label: '2026-12-04',
    basic: { topic: 'A1', answerHash: 'a'.repeat(64) },
    adv: { topic: 'A2', answerHash: 'b'.repeat(64) }
  };
  const dayB = {
    id: 'lh-day-b',
    label: '2026-12-05',
    basic: { topic: 'B1', answerHash: 'c'.repeat(64) },
    adv: { topic: 'B2', answerHash: 'd'.repeat(64) }
  };

  // Device A mined dayA.basic on server and anchored #1 with txHash
  const serverB1 = await mineBlock({
    prevBlock: genesis,
    chainId: stu.chainId,
    module: 'math',
    tier: 'CORE',
    reward: { amount: 1, unit: 'TIME' },
    payload: buildMathBlockPayload({ day: dayA, parts: ['basic'] }),
    difficulty: '00'
  });
  serverB1.onchain = { txHash: '0x' + '11'.repeat(32), matchesOnchain: true };
  const serverChain = [genesis, serverB1];

  // Device B diverged from genesis: mined (dayA.basic + dayA.adv) AND dayB.basic
  const localB1 = await mineBlock({
    prevBlock: genesis,
    chainId: stu.chainId,
    module: 'math',
    tier: 'MASTER',
    reward: { amount: 3, unit: 'TIME' },
    payload: buildMathBlockPayload({ day: dayA, parts: ['basic', 'adv'] }),
    difficulty: '00'
  });
  localB1.onchain = { txHash: null, alreadyOnchain: true };
  const localB2 = await mineBlock({
    prevBlock: localB1,
    chainId: stu.chainId,
    module: 'math',
    tier: 'CORE',
    reward: { amount: 1, unit: 'TIME' },
    payload: buildMathBlockPayload({ day: dayB, parts: ['basic'] }),
    difficulty: '00'
  });
  const localChain = [genesis, localB1, localB2];

  const { mergedChain, rebasedCount } = await mergeDivergedChains({ localChain, serverChain });
  // dayA.basic is stripped (already on server #1), so dayA.adv (+2) becomes #2, dayB.basic (+1) becomes #3
  assert.equal(rebasedCount, 2);
  assert.equal(mergedChain.length, 4);
  assert.equal(mergedChain[1].hash, serverB1.hash);
  assert.equal(mergedChain[1].onchain.txHash, serverB1.onchain.txHash);
  assert.deepEqual(mergedChain[2].payload.parts, ['adv']);
  assert.equal(mergedChain[2].reward.amount, 2);
  assert.equal(mergedChain[2].tier, 'BOOST');
  assert.deepEqual(mergedChain[3].payload.parts, ['basic']);
  assert.equal(mergedChain[3].payload.dayId, 'lh-day-b');

  const verifyRes = await verifyChain(mergedChain, stu.chainId);
  assert.equal(verifyRes.valid, true);

  // pickBetterOnchain never downgrades real txHash to null alreadyOnchain
  const kept = pickBetterOnchain(
    { txHash: null, alreadyOnchain: true },
    { txHash: '0x' + 'aa'.repeat(32), matchesOnchain: true }
  );
  assert.equal(kept.txHash, '0x' + 'aa'.repeat(32));
});

test('hasLocalUnsyncedWork avoids polling POST loops on onchainConflict & reordered solved keys', () => {
  const conflictBlock = {
    index: 1,
    onchain: { txHash: null, alreadyOnchain: false, onchainConflict: true }
  };
  const alreadyBlock = {
    index: 2,
    onchain: { txHash: null, alreadyOnchain: true, matchesOnchain: true }
  };
  const unanchoredBlock = { index: 3, onchain: null };

  const localChains = {
    jihoon: [{ index: 0 }, conflictBlock, alreadyBlock],
    leehyun: [{ index: 0 }]
  };
  const serverChains = structuredClone(localChains);

  // Reordered day keys in localSolved vs serverSolved must NOT look unsynced
  const localSolved = {
    jihoon: { 'day-2': { basic: true, adv: false }, 'day-1': { basic: true, adv: true } },
    leehyun: {}
  };
  const serverSolved = {
    jihoon: { 'day-1': { adv: true, basic: true }, 'day-2': { adv: false, basic: true } },
    leehyun: {}
  };

  assert.equal(
    hasLocalUnsyncedWork({ localChains, serverChains, localSolved, serverSolved }),
    false
  );

  // Local solved answer not yet on server triggers push
  const localSolvedMore = mergeSolvedMaps(localSolved, {
    jihoon: { 'day-3': { basic: true, adv: false } },
    leehyun: {}
  });
  assert.equal(
    hasLocalUnsyncedWork({ localChains, serverChains, localSolved: localSolvedMore, serverSolved }),
    true
  );

  // Truly unanchored block only triggers push when allowAnchorRetry is true or local is ahead
  const withNull = {
    jihoon: [{ index: 0 }, conflictBlock, alreadyBlock, unanchoredBlock],
    leehyun: [{ index: 0 }]
  };
  assert.equal(
    hasLocalUnsyncedWork({ localChains: withNull, serverChains, localSolved, serverSolved }),
    true
  );
  assert.equal(
    hasLocalUnsyncedWork({
      localChains: withNull,
      serverChains: structuredClone(withNull),
      localSolved,
      serverSolved,
      allowAnchorRetry: false
    }),
    false
  );
  assert.equal(
    hasLocalUnsyncedWork({
      localChains: withNull,
      serverChains: structuredClone(withNull),
      localSolved,
      serverSolved,
      allowAnchorRetry: true
    }),
    true
  );
});

