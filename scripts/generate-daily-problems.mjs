#!/usr/bin/env node
/**
 * ShinPoW Daily Gemini Pro Math Problem Generator (100% Automated)
 * ---------------------------------------------------------------------------
 * 1. .agents/skills/daily-math-coach/SKILL.md 전체 지침을 시스템 프롬프트로 로드
 * 2. data/difficulty.json에서 지훈·이현의 현재 난이도 & 포커스 메모 자동 로드
 * 3. Gemini 2.5 Pro(우선) -> 2.5 Flash(폴백)로 Spark 수준의 심층 사고력 문제 생성
 * 4. 모델 내부 자체 검산(verificationSteps)을 강제하여 수학적 오류 차단
 * 5. 평문 정답을 즉시 SHA-256 answerHash로 변환 후 data/problems.json에 반영
 */

import fs from 'node:fs/promises';
import path from 'node:path';
import { APP_CONFIG } from '../config.js';
import { normalizeProblemEntry } from '../src/modules/math/mathModule.js';

const API_KEY = process.env.GEMINI_API_KEY;
if (!API_KEY) {
  console.error('✗ GEMINI_API_KEY 환경변수가 설정되지 않았습니다.');
  process.exit(1);
}

const MODELS = (
  process.env.GEMINI_MODEL ||
  'gemini-3.1-pro-preview,gemini-3.8-flash,gemini-3.7-flash,gemini-3.6-flash,gemini-3.5-flash,gemini-3-flash-preview'
)
  .split(',')
  .map((m) => m.trim())
  .filter(Boolean);

async function discoverFallbackModels(triedSet) {
  try {
    const res = await fetch(
      `https://generativelanguage.googleapis.com/v1beta/models?key=${encodeURIComponent(API_KEY)}`,
      { signal: AbortSignal.timeout(15000) }
    );
    if (!res.ok) return [];
    const data = await res.json();
    return (data.models || [])
      .filter((m) => Array.isArray(m.supportedGenerationMethods) && m.supportedGenerationMethods.includes('generateContent'))
      .map((m) => String(m.name || '').replace(/^models\//, ''))
      .filter((name) => /^gemini-/i.test(name) && !/(embedding|tts|image|audio|vision|robotics|computer-use)/i.test(name))
      .filter((name) => !triedSet.has(name))
      .sort()
      .reverse()
      .slice(0, 5);
  } catch {
    return [];
  }
}

function getKstDateInfo(overrideDate) {
  const days = ['일', '월', '화', '수', '목', '금', '토'];
  let dateStr;
  let dayName;
  if (overrideDate && /^\d{4}-\d{2}-\d{2}$/.test(overrideDate)) {
    dateStr = overrideDate;
    const d = new Date(`${overrideDate}T12:00:00+09:00`);
    dayName = days[d.getUTCDay()];
  } else {
    const nowKst = new Date(Date.now() + 9 * 60 * 60 * 1000);
    const yyyy = nowKst.getUTCFullYear();
    const mm = String(nowKst.getUTCMonth() + 1).padStart(2, '0');
    const dd = String(nowKst.getUTCDate()).padStart(2, '0');
    dateStr = `${yyyy}-${mm}-${dd}`;
    dayName = days[nowKst.getUTCDay()];
  }
  return { dateStr, label: `${dateStr} (${dayName})` };
}

async function callGemini(model, systemPrompt, userPrompt) {
  const endpoint = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent?key=${encodeURIComponent(API_KEY)}`;
  const retryDelaysMs = [5000, 15000, 30000];
  let lastErr = null;

  for (let attempt = 0; attempt <= retryDelaysMs.length; attempt++) {
    const res = await fetch(endpoint, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      signal: AbortSignal.timeout(60000),
      body: JSON.stringify({
        system_instruction: { parts: [{ text: systemPrompt }] },
        contents: [{ role: 'user', parts: [{ text: userPrompt }] }],
        generationConfig: {
          temperature: 0.7,
          responseMimeType: 'application/json'
        }
      })
    });

    if (res.ok) {
      const data = await res.json();
      const text = data?.candidates?.[0]?.content?.parts?.[0]?.text;
      if (!text) throw new Error(`${model}: 응답 텍스트 없음`);
      return JSON.parse(text);
    }

    const errBody = await res.text();
    lastErr = new Error(`${model} HTTP ${res.status}: ${errBody.slice(0, 260)}`);
    const isQuotaExhausted = res.status === 429 && /exceeded your current quota/i.test(errBody);
    const isTransient = !isQuotaExhausted && (res.status === 429 || res.status === 500 || res.status === 503 || res.status === 504);
    if (!isTransient || attempt === retryDelaysMs.length) {
      throw lastErr;
    }
    const waitMs = retryDelaysMs[attempt];
    console.warn(`! ${model} 일시 혼잡(HTTP ${res.status}), ${waitMs / 1000}초 후 재시도 (${attempt + 1}/${retryDelaysMs.length})...`);
    await new Promise((r) => setTimeout(r, waitMs));
  }

  throw lastErr;
}

async function main() {
  const { dateStr, label } = getKstDateInfo(process.env.TARGET_DATE);
  const problemsPath = path.resolve('data/problems.json');
  const difficultyPath = path.resolve('data/difficulty.json');
  const skillPath = path.resolve('.agents/skills/daily-math-coach/SKILL.md');

  const [skillPrompt, rawProblems, rawDiff] = await Promise.all([
    fs.readFile(skillPath, 'utf8'),
    fs.readFile(problemsPath, 'utf8'),
    fs.readFile(difficultyPath, 'utf8').catch(() => '{}')
  ]);

  const db = JSON.parse(rawProblems);
  const forceRegen = String(process.env.FORCE_REGENERATE || '').toLowerCase() === 'true';
  const jhId = `jh-${dateStr}`;
  const lhId = `lh-${dateStr}`;
  const alreadyHasToday =
    Array.isArray(db.jihoon) &&
    Array.isArray(db.leehyun) &&
    db.jihoon.some((p) => p.id === jhId) &&
    db.leehyun.some((p) => p.id === lhId);

  if (alreadyHasToday && !forceRegen) {
    console.log(`✓ ${label} 문제가 이미 등록되어 있어 건너뜁니다. (중복 출제 방지)`);
    return;
  }

  const diff = JSON.parse(rawDiff || '{}');

  const jBasic = process.env.JIHOON_BASIC_LEVEL || String(diff.jihoon?.basicLevel ?? 3);
  const jAdv = process.env.JIHOON_ADV_LEVEL || String(diff.jihoon?.advLevel ?? 4);
  const jChallenge = process.env.JIHOON_CHALLENGE_LEVEL || String(diff.jihoon?.challengeLevel ?? 5);
  const lBasic = process.env.LEEHYUN_BASIC_LEVEL || String(diff.leehyun?.basicLevel ?? 3.5);
  const lAdv = process.env.LEEHYUN_ADV_LEVEL || String(diff.leehyun?.advLevel ?? 4.5);
  const lChallenge = process.env.LEEHYUN_CHALLENGE_LEVEL || String(diff.leehyun?.challengeLevel ?? 5);
  const topicHint = (process.env.TOPIC_HINT || '').trim();
  const jFocus = diff.jihoon?.focusNote || '';
  const lFocus = diff.leehyun?.focusNote || '';

  const recentTopics = {
    jihoon: (db.jihoon || [])
      .slice(0, 8)
      .flatMap((d) => [d.basic?.topic, d.adv?.topic, d.challenge?.topic])
      .filter(Boolean),
    leehyun: (db.leehyun || [])
      .slice(0, 8)
      .flatMap((d) => [d.basic?.topic, d.adv?.topic, d.challenge?.topic])
      .filter(Boolean)
  };

  const userPrompt = `
오늘 날짜: ${label}
신지훈(초6)과 신이현(초3)을 위해 각각 **하루 3문제(기본 · 심화 · 도전 5단계)**로 구성된 오늘의 ShinPoW 수학 문제 세트를 생성하고, 반드시 순수 JSON 객체만 반환하세요.

[난이도 및 진도 포커스 설정]
- 신지훈 기본(basic): Level ${jBasic} / 심화(adv): Level ${jAdv} / 도전(challenge): **Level ${jChallenge} (5단계)** ${jFocus ? `\n  → 범위 포커스: ${jFocus}` : ''}
- 신이현 기본(basic): Level ${lBasic} / 심화(adv): Level ${lAdv} / 도전(challenge): **Level ${lChallenge} (5단계)** ${lFocus ? `\n  → 범위 포커스: ${lFocus}` : ''}
${topicHint ? `- 오늘의 특별 테마 힌트: ${topicHint}` : ''}

[자율 분야 확장 & 다채로운 어휘·배경 지침]
- 정해진 소수 분야에만 머물지 말고, **매일 스스로 새로운 학문·산업·테크·문화 분야를 개척하여 문제 주제를 확장**하세요.
- 특히 다음과 같은 현대적·미래적 개념과 생생한 어휘가 자연스럽게 녹아들도록 다양화하세요:
  · **우주/항공**: 궤도 역학, 위성 통신 지연, 화성 기지 자원 순환, 로켓 다단 연료비, 행성 공전 주기
  · **금융시장/주식**: 주가 등락률과 복리, ETF 포트폴리오 분산 비율, 평균 매입가, 수요·공급 균형 가격, 환율·기댓값
  · **양자/첨단물리**: 큐비트(Qubit) 중첩 확률, 양자 간섭/키 분배, 광자 에너지 준위, 반도체 나노 수율
  · **사이버보안/암호/블록체인**: RSA 소인수분해 비밀키, 해시 충돌(비둘기집 원리), XOR/시저 암호, OTP 주기, PoW 논스
  · **인공지능(AI)/데이터**: 신경망 가중합, 손실함수(Loss) 감소, 토큰 예측 확률, 학습 데이터 비율, 자율주행 센서
  · **게임/메타버스**: 마인크래프트(레드스톤 틱·네더 8:1 포탈 좌표·청크·인챈트 확률), 로블록스(3D 점프 좌표·로벅스 경제·매칭 확률), 보드게임 필승 전략
  · **기타 자율 확장**: 바이오/DNA 조합, 신재생 에너지, 스포츠 세이버메트릭스, 건축/물류, 음악 진동수 등
- 한 세트 내의 3문제(basic, adv, challenge)도 서로 **전혀 다른 수학 단원 + 전혀 다른 스토리 분야**로 조합하세요.

[최근 출제된 단원 (중복·연속 패턴 피하기)]
- 신지훈 최근: ${recentTopics.jihoon.join(', ') || '없음'}
- 신이현 최근: ${recentTopics.leehyun.join(', ') || '없음'}

[절대 지켜야 할 문제 퀄리티 기준]
1. 단순 사칙연산 1단계 대입 문제(예: "24×3×15는?")는 절대 금지합니다.
2. **challenge(3번째 문제, 5단계)**는 단순 계산량을 늘린 문제가 아니라, 영재원·KMO 입문처럼 발상의 전환, 불변량, 최단경로, 전략 게임, 고급 융합 추론이 필요한 **진짜 5단계 최고난도 문제**로 출제하세요. (풀이 검증을 더욱 꼼꼼히 수행하세요!)
3. 각 문제의 question은 문단 줄바꿈(\\n\\n)을 활용해 읽기 편하게 구성하고, 제목([문제 제목])을 첫 줄에 넣으세요. LaTeX 문법($...$, \\frac 등)은 웹 화면에 기호 그대로 노출되므로 절대 사용하지 말고, 대신 x², ×, ÷, 3/8 같은 깔끔한 일반 수학 표기를 사용하세요.
4. question 맨 끝에는 반드시 "(숫자만 입력)" 또는 "(예: 3/8 형태로 입력)" 안내를 포함하세요.
5. answer는 단위 없이 유일한 숫자 또는 기약분수 문자열(예: "6", "10.8", "3/8")만 넣고, 반드시 verificationSteps에 직접 검산·경계값(최솟값/최댓값 범위·유일성) 확인을 적은 뒤 모순이 없고 최종 answer가 100% 일치하는지 검증하세요.

[출력 JSON 스키마]
{
  "jihoon": {
    "id": "jh-${dateStr}",
    "label": "${label}",
    "basic": { "topic": "단원명 · ${jBasic}등급", "question": "...", "verificationSteps": "...", "answer": "..." },
    "adv": { "topic": "단원명 · ${jAdv}등급", "question": "...", "verificationSteps": "...", "answer": "..." },
    "challenge": { "topic": "단원명 · ${jChallenge}등급", "question": "...", "verificationSteps": "...", "answer": "..." }
  },
  "leehyun": {
    "id": "lh-${dateStr}",
    "label": "${label}",
    "basic": { "topic": "단원명 · ${lBasic}등급", "question": "...", "verificationSteps": "...", "answer": "..." },
    "adv": { "topic": "단원명 · ${lAdv}등급", "question": "...", "verificationSteps": "...", "answer": "..." },
    "challenge": { "topic": "단원명 · ${lChallenge}등급", "question": "...", "verificationSteps": "...", "answer": "..." }
  }
}
`.trim();

  let generated = null;
  let usedModel = '';
  let lastErr = null;
  const tried = new Set();
  const tryModels = async (list) => {
    for (const model of list) {
      if (tried.has(model)) continue;
      tried.add(model);
      try {
        generated = await callGemini(model, skillPrompt, userPrompt);
        usedModel = model;
        return true;
      } catch (err) {
        lastErr = err;
        console.warn(`! ${model} 실패, 다음 모델로 폴백 시도: ${err.message}`);
      }
    }
    return false;
  };

  await tryModels(MODELS);
  if (!generated) {
    const discovered = await discoverFallbackModels(tried);
    if (discovered.length > 0) {
      console.warn(`! 동적 모델 탐색 폴백 시도: ${discovered.join(', ')}`);
      await tryModels(discovered);
    }
  }

  if (!generated) {
    throw new Error(`모든 Gemini 모델 호출 실패: ${lastErr?.message}`);
  }

  const salt = APP_CONFIG.protocol.answerSalt;
  for (const sid of ['jihoon', 'leehyun']) {
    if (!generated[sid]) throw new Error(`${sid} 문제 객체가 누락되었습니다.`);
    // normalizeProblemEntry strips plaintext answer & verificationSteps, keeping only answerHash
    const entry = await normalizeProblemEntry(sid, generated[sid], salt, 0);
    if (!Array.isArray(db[sid])) db[sid] = [];
    const existingIdx = db[sid].findIndex((p) => p.id === entry.id);
    if (existingIdx >= 0) {
      db[sid][existingIdx] = entry;
    } else {
      db[sid].unshift(entry);
    }
  }

  db.schemaVersion = db.schemaVersion || 1;
  db.updatedAt = new Date().toISOString();

  await fs.writeFile(problemsPath, JSON.stringify(db, null, 2) + '\n', 'utf8');
  console.log(`✓ ${usedModel}로 ${label} Spark급 문제 자동 생성 및 SHA-256 해시 반영 완료!`);
}

main().catch((err) => {
  console.error(`✗ 생성 실패: ${err.message}`);
  process.exit(1);
});
