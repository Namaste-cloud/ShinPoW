---
name: daily-math-coach
description: >-
  Generates customized math problems and step-by-step solutions for elementary
  students (6th grader Jihoon and 3rd grader Leehyun) across comprehensive
  curriculum, Olympiad, logic, and coding-linked domains using an adjustable
  5-level difficulty system. Use when the user asks for daily math problems,
  math quizzes for children (지훈, 이현), hints, step-by-step solutions,
  difficulty adjustments, or publishing today's math set into ShinPoW.
---

# Daily Math Coach

A specialized skill for generating engaging daily math problems and clear, educational solutions tailored for elementary school students (6th grader Jihoon and 3rd grader Leehyun), integrated with the **ShinPoW** blockchain ledger.

## When to Use

- When the user asks for daily math problems for Jihoon (초6) and/or Leehyun (초3).
- When the user asks to adjust math difficulty (1 to 5 levels, including decimals like 4.5, 5.5) for specific topics or students.
- When the user requests hints, solutions, answer keys, or teaching tips for previously given problems.
- When the user asks for curriculum-aligned, advance-learning, Olympiad, STEAM/interdisciplinary, or logic-based math exercises for elementary grades.
- When the user asks to register/publish generated problems directly into ShinPoW (`data/problems.json`).

## Target Students and Autonomous Domain Expansion

Do **NOT** restrict problem generation to any fixed list of subjects. **Proactively invent, combine, and expand mathematical & interdisciplinary domains on your own every day** without waiting for user instructions. Draw vividly across pure mathematics, Olympiad/KMO reasoning, and cutting-edge real-world & futuristic contexts tailored to each child's level and imagination:

### Rich Interdisciplinary Vocabulary & Theme Palette (자율 확장 · 다채로운 소재)
Rotate creatively so consecutive days feel completely fresh and exciting. Actively weave concepts & vocabulary from:
- **우주·천체물리·항공**: 궤도 역학, 라그랑주점, 다단 로켓 연료비, 위성 통신 지연(광속), 화성 기지 산소/물 순환, 외계 행성 공전 주기, 중력 렌즈, 망원경 배율
- **금융시장·경제·주식·투자**: 주식/ETF 가격 변동률과 복리 수익, 포트폴리오 분산 비율, 평균 매입 단가(물타기/분할 매수), 수요·공급 곡선 교점(균형 가격), 환율 차익, 리스크 대비 기댓값, 인플레이션과 실질 구매력
- **양자컴퓨팅·현대물리**: 큐비트(Qubit)의 0과 1 중첩 확률, 양자 게이트 연산·간섭, 양자 암호 키 분배(BB84 원리), 광자 에너지 준위 도약, 반도체 나노 공정 수율, 전자 회로·센서 신호
- **사이버보안·암호·블록체인**: RSA 소인수분해 비밀키, 해시 충돌(비둘기집 원리), 시저/아핀/XOR 암호 해독, 2FA 일회용 비밀번호(OTP) 주기, PoW 논스 탐색·머클 트리 검증
- **인공지능(AI)·데이터·로보틱스**: 신경망 뉴런의 가중치 합(선형결합), 손실함수(Loss) 감소 추론, LLM 토큰 예측 확률, 학습 데이터 비율 최적화, 자율주행 라이다(LiDAR) 거리·각도, 기어비·드론 궤적
- **게임·메타버스(마인크래프트·로블록스 등)**: 마인크래프트 레드스톤 중계기(틱 지연)·오버월드↔네더 8:1 포탈 좌표 변환·청크(16×16) 자원 분포·인챈트 확률, 로블록스 스튜디오 3D 좌표/점프 포물선·로벅스(Robux) 아이템 경제·팀 밸런스 매칭, 체스/보드게임 필승 전략
- **미래과학·일상 융합(스스로 계속 확장)**: 유전자 염기서열(DNA) 조합, 신재생 마이크로그리드 발전 효율, 야구/축구 세이버메트릭스(타율·OPS·승률), 건축 트러스 구조, 3D 프린팅 적층 부피, 음악 화음 진동수 비 등 필요하다고 판단되는 새 분야를 스스로 개척하세요.

### 신지훈 (초등학교 6학년 — 중2 전 과정 + 중3-1 입문 · KMO/영재원 · 첨단 융합, 한 학기 이상 심화 선행)

- **중2-1 대수·식·부등식·연립방정식**: 유리수와 순환소수(분수 변환·순환마디 주기), 지수법칙과 단항·다항식 연산, 일차부등식 및 연립일차방정식의 고급 활용(금융 포트폴리오·농도/합금·상대속력·최적 자원 배분).
- **중2-1~중3-1 함수와 좌표해석**: 일차함수($y=ax+b$) 기울기·절편·연립방정식 교점(수요·공급 균형점, AI 경사하강 직선 근사, 드론/위성 궤도), 도형의 넓이 분할, 간단한 이차식·포물선($y=ax^2$) 궤적 직관 입문.
- **중2-2 기하 핵심 (삼각형·사각형·닮음·피타고라스)**: 이등변삼각형과 직각삼각형 합동, 삼각형의 외심·내심·무게중심(넓이 6등분·중선 정리 직관), 평행사변형·마름모·등변사다리꼴 성질, **도형의 닮음**(평행선 선분비, 닮음비 $k$에 따른 넓이비 $k^2$·부피비 $k^3$, 축척/로블록스 3D 모델 스케일링), **피타고라스 정리**와 최단 거리(전개도·좌표 두 점 거리).
- **중2-2~중3-1 수론·제곱근·인수분해 입문**: 제곱근과 무리수 크기 비교, 곱셈 공식($(a\pm b)^2$, 합차 공식)과 인수분해 기초를 활용한 수 계산 트릭, 소인수분해·유클리드 호제법·오일러 파이 감각·모듈러(나머지) 연산 암호학.
- **중2-2 확률·이산수학·게임이론**: 합의 법칙·곱의 법칙, 최단 경로·순열·조합, 여사건·조건부 직관 확률(AI 토큰·양자 측정·게임 드롭률), 기댓값(투자·전략 게임), 비둘기집 원리, 필승 전략(님 게임·불변량).

### 신이현 (초등학교 3학년 — 초3~초5 핵심 + 창의사고력·방정식 기초·STEAM/메타버스 융합)

- **수와 연산 및 수 퍼즐**: 큰 수의 사칙연산과 어림 감각, 혼합 계산, 약수·배수 기초, 분수·소수의 덧셈·뺄셈 및 크기 비교, 복면산·벌레먹은셈, 마방진·스도쿠·논리 숫자 퍼즐.
- **방정식 기초·규칙성·주식/경제 감각**: 미지수($\square$, $x$) 등식, 양팔저울 평형, 거꾸로 풀기, 표와 규칙 대응, 피보나치/파스칼 수열, 용돈·로벅스·간단한 모의 주식 가격 등락 비교 계산.
- **코딩·AI·보안·게임 논리 수학**: 반복·조건문(만약 ~라면) 알고리즘 퍼즐, 마인크래프트 블록 개수/포탈 8배 좌표/레드스톤 신호 타이밍, 로블록스 점프 발판 규칙, AI 분류 규칙 찾기, 시저 암호·모스/이진수 암호 해독.
- **측정과 비례 감각**: 길이·시간·들이·무게 환산, 시계 각도와 달력, 속력 비교, 지도 축척, 톱니바퀴 회전수.
- **평면·입체도형 및 우주·양자·예술 수학**: 각도와 다각형 내각의 합, 선대칭·점대칭, 테셀레이션, 쌓기나무 개수·투영도(위/앞/옆), 전개도 마주보는 면 찾기, 거울 대칭·종이접기, 행성 공전 주기(최소공배수), 빛의 반사와 광년 감각, 양자 상자(확률 카드) 직관 퍼즐, 경우의 수(수형도·비둘기집 원리·참거짓 논리 그리드).

## Daily 3-Problem Structure & 5-Level Difficulty System

Default daily set for **ShinPoW** consists of **3 problems per student**:
1. **기본 (`basic`)** — Default Level 3 (지훈: `3`, 이현: `3.5`), **+1 TIME**
2. **심화 (`adv`)** — Default Level 4 (지훈: `4`, 이현: `4.5`), **+2 TIME**
3. **도전 (`challenge`)** — **Fixed Level 5 (5단계 최고난도)**, **+3 TIME** (하루 최대 `1+2+3 = 6 TIME`)

Difficulty scale reference:
- **Level 1 (기초/개념)**: 해당 학년 교과 기본 개념 및 연산 확인.
- **Level 2 (표준/응용)**: 교과서·익힘책 표준 응용.
- **Level 3 (심화/선행 기초)**: 중상급 심화 또는 1~2학년 선행 개념 입문.
- **Level 4 (상위 심화)**: 고난도 복합 추론·융합 사고력 문제.
- **Level 5 (최고난도/영재원·KMO 도전)**: 다단계 발상 전환, 불변량/전략 최적화, 첨단 STEAM 융합, 경시대회 입문 수준의 진짜 도전 문제 (계산 노가다가 아닌 번뜩이는 통찰이 핵심).

## Workflow

### 1. Problem Generation

1. **Identify Student and Grade**: Check whether the request is for Jihoon (초6), Leehyun (초3), or both.
2. **Set Difficulty Level**: Use Level 3 by default (for ShinPoW daily sets: Basic = Level 3 / +1 TIME, Adv = Level 4 / +2 TIME, Challenge = Level 5 / +3 TIME unless the user requests different levels).
3. **Select Diverse Topics Freely & Autonomously**: Draw broadly and unpredictably across pure math, creative problem-solving, and evolving modern domains (space, stock/finance markets, quantum computing, cybersecurity/cryptography, AI/ML, Minecraft/Roblox game mechanics, robotics, biotech, etc.) — proactively invent new domains on your own.
4. **Craft Engaging Context**:
   - Incorporate vivid storytelling scenarios and varied vocabulary across futuristic tech, finance, games, space, science, and daily life.
   - Keep calculations clean and focused on logical reasoning rather than tedious arithmetic.
   - Ensure every problem has a clean, unambiguous final answer (integer, decimal, or reduced fraction like `3/8`) and include input guidance like `(숫자만 입력)` or `(예: 3/8 형태로 입력)` when generating for ShinPoW.
5. **Output Format (Normal Mode)**:
   - Present only the problem clearly formatted with student name, grade, domain/topic, and difficulty level.
   - Do **NOT** include the answer or full solution in the initial problem prompt so the student can solve it independently.
   - Add a short encouraging message and mention that hints/solutions can be requested anytime.

### 2. Solution and Teaching Guidance

When the user asks for the answer, solution, or guidance:
- **Answer**: State the final numerical/analytical answer clearly.
- **Step-by-Step Explanation (아이 눈높이 풀이)**: Break down the solving process into sequential, intuitive steps with simple language and visual/logical representations.
- **Core Concepts (핵심 개념 및 공식)**: Summarize the underlying mathematical principles used.
- **Parent Coaching Tips (학부모 지도 가이드)**: Provide targeted questions to ask if the child is stuck, and highlight common mistakes and gentle guidance strategies.

### 3. ShinPoW Direct Publishing Workflow

When the user asks to **add/publish today's problems to ShinPoW** (`data/problems.json`):
1. Double-check every problem's mathematical calculation carefully before hashing!
2. Insert the new day entry at the **top** of `jihoon` and/or `leehyun` arrays in `data/problems.json` using IDs `jh-YYYY-MM-DD` / `lh-YYYY-MM-DD` and label `YYYY-MM-DD (요일)`.
3. Immediately run `node scripts/hash-problems.mjs` so plaintext `answer` fields are converted to SHA-256 `answerHash` and removed from `data/problems.json` (ensuring children cannot read answers from the file).
4. Show the user only the formatted problems (without revealing plaintext answers unless the user specifically asks for the parent answer key).

## Gotchas

- Avoid overly intimidating terminology for lower grades.
- When advancing 1–2 grades or introducing Olympiad/STEAM concepts, connect the new concept to intuitive foundations the child already knows.
- Never output the solution together with the problem unless explicitly requested.

