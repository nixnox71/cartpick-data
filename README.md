# cartpick-data — 카트픽 '오늘의 특가' 하루 1회 수집 저장소

카트픽 앱은 쿠팡·마트몰을 직접 긁지 않고, 이 저장소의 `data/daily-picks.json` 한 장만 받습니다.
GitHub Actions 가 매일 06:00(KST)에 인기 생필품 15종의 마트 기준가·온라인 최저가를 에누리 가격비교에서 수집해
`data/daily-picks.json` 을 새로 커밋합니다.

| 파일 | 내용 |
|---|---|
| `data/daily-picks.json` | 오늘의 특가 15종 (마트 기준가·온라인 최저가·판매처·배송비·절약액·`updatedAt`) |
| `fetch-daily-picks.mjs` | 수집 스크립트 (의존성 없음, Node 18+) |
| `.github/workflows/daily-picks.yml` | 매일 21:00 UTC(06:00 KST) + 수동 실행(`workflow_dispatch`) |

앱 기본 주소(설정에서 바꿀 수 있음):
`https://raw.githubusercontent.com/nixnox71/cartpick-data/main/data/daily-picks.json`

## 1단계 — 저장소 만들기 (5분)

1. `https://github.com/new` 에서 새 저장소를 만듭니다.
   - 이름: `cartpick-data` · **Public** (무료 계정에서 Pages를 쓸 때도 공개여야 합니다)
2. 만든 저장소에 이 폴더의 파일을 올립니다.
   - `data/daily-picks.json`
   - `fetch-daily-picks.mjs`
   - `README.md`
3. 워크플로 파일은 웹 화면에서 점(.)으로 시작하는 폴더를 끌어올릴 수 없으므로 직접 만듭니다.
   - `Add file` → `Create new file`
   - 파일 이름에 `.github/workflows/daily-picks.yml` 을 그대로 입력
   - 이 폴더의 `.github/workflows/daily-picks.yml` 내용을 붙여 넣고 `Commit changes`

끝입니다. 다음 06:00(KST)에 자동으로 `data/daily-picks.json` 이 갱신되고,
앱의 기본 Raw 주소에서 바로 받아 갑니다.

## 2단계(선택) — 지금 한 번 돌려 보기

1. 저장소 → `Actions` → `daily-picks` → `Run workflow`
2. 1분쯤 뒤 `data/daily-picks.json` 의 `updatedAt` 이 바뀝니다.
3. 앱 → 설정 → **오늘의 특가 서버** → `지금 새로고침` (또는 특가 화면 새로고침)

## 3단계(선택) — 쿠팡 파트너스 키를 넣으면 쿠팡 가격이 1순위

쿠팡 검색 페이지는 봇 요청을 403 으로 막고 에누리 판매처 목록에도 쿠팡이 없어서, 키가 없을 때는
에누리에서 확인한 실제 최저가(G마켓·옥션·11번가·롯데ON·SSG·신세계몰 등)를 씁니다.
키를 넣으면 다음 실행부터 쿠팡 파트너스 Open API 상품 가격을 먼저 봅니다.

저장소 → `Settings` → `Secrets and variables` → `Actions` → `New repository secret`:

- `COUPANG_ACCESS_KEY`
- `COUPANG_SECRET_KEY`
- `COUPANG_SUB_ID` (선택)

## GitHub Pages 주소로 쓰고 싶을 때

`Settings` → `Pages` → `Source` 를 `Deploy from a branch` → `main` / `/ (root)` 로 켜면
`https://nixnox71.github.io/cartpick-data/data/daily-picks.json` 도 쓸 수 있습니다.
앱 설정의 **daily-picks.json 주소**에 그 주소를 넣고 `주소 저장`을 누르면 됩니다.
