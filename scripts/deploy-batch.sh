#!/usr/bin/env bash
# papercraft.kr 묶음 배포 — Vercel 프로젝트 actioncraft-web 의 운영을 origin/main 에 맞춘다.
#
# 2026-12-17 대표님 결정(전역 지침 「Vercel 배포 횟수 — 하루 4번 묶음」): 운영 배포는 하루 4번(09·13·17·21시 한국시간)
# 묶어서만 나가고, 바뀐 것이 없으면 건너뛴다. 즉시 배포는 대표님이 명령할 때만. 문서만 바뀐 변경은 배포하지 않는다.
# 그래서 Vercel 깃 연동 자동 배포는 vercel.json 에서 껐고(12-01~17 에 59회, 그중 미리보기 41회) 이 파일이 맡는다.
#
#   scripts/deploy-batch.sh          정해진 시각에 launchd(com.agent.papercraft-deploy-batch)가 부르는 일.
#                                    대표님이 즉시 배포를 명령했을 때도 이것을 부른다(아무 워크트리에서나, origin/main 을 올린다)
#   scripts/deploy-batch.sh --check  지금 운영 커밋 · main · 다음 시각에 할 일을 보기만 한다
#   FORCE=1 scripts/deploy-batch.sh  처리 기록 · 조상 · 문서 판정을 건너뛰고 main 을 올린다(되돌린 판 · 갈래 판을 덮기로 정했을 때만)
#
# 판정: main 이 지난번에 처리한 커밋이면 끝(사람이 Vercel 에서 되돌린 판을 덮지 않는다) → 운영 커밋이 main 의 조상이 아니면 멈추고
# 알림(갈래에서 직접 올린 판) → 운영..main 이 문서뿐이면 처리한 것으로 적음 → 주소를 옮기지 않고 빌드 → 새 배포의 커밋 ·
# 그 사이 주소가 안 바뀌었는지 보고 주소를 옮김 → 주소 · 첫 화면을 확인, 틀리면 앞 배포로 되돌리고 알림.
# 배포처(Vercel)는 deploy · promote · 주소 읽기에만 쓴다 — 서버를 옮기면 그 셋만 바꾼다.
set -euo pipefail
cd "$(dirname "$0")/.."
ROOT="$PWD"
unset VERCEL_ORG_ID VERCEL_PROJECT_ID VERCEL_AUTOMATION_BYPASS_SECRET
SCOPE=brekarta-1023s-projects
PROJECT=actioncraft-web
HOST=www.papercraft.kr
# 운영 주소 전부 — promote 가 일부만 옮기고 실패해도 알아채게 하나하나 본다.
HOSTS=(www.papercraft.kr papercraft.kr www.actioncraft.co.kr actioncraft.co.kr)
# 배포 없이 넘어가는 변경: 문서 · 시험 · 에이전트 도구 · GitHub 작업 · 맨 위의 .md
NO_DEPLOY=(':(exclude)docs' ':(exclude)tests' ':(exclude)_bmad' ':(exclude).claude' ':(exclude).agents' ':(exclude).github' ':(exclude,glob)*.md')
STATE="$HOME/.agent-state/papercraft-deploy"
CURL=(curl -s --connect-timeout 10 --max-time 30)
AGENT_LOG="$HOME/agents-bd/bin/agent-log"

say() { echo "[$(TZ=Asia/Seoul date '+%F %T')] $*"; }
note() { say "$1"; "$AGENT_LOG" "papercraft 묶음 배포 · $1" >/dev/null 2>&1 || say "(agent-log 실패 — 대기열에 남았을 수 있다)"; }
note_once() { local f="$STATE/$1.alerted"; [ "$(cat "$f" 2>/dev/null)" = "$2" ] && { say "$3"; return; }; echo "$2" > "$f"; note "$3"; }
# 잠깐의 실패(읽기 · 빌드)는 같은 main 에 세 번까지 종료 5 로 끝낸다 — 래퍼가 10분 뒤 다시 부른다. 그 뒤로는 1
# (다음 시각에 한 번씩). 고장 난 커밋을 시각마다 세 번씩 빌드하지 않게 main 마다 센다.
retry_exit() { local n; n="$(awk -v m="$MAIN" '$1==m{print $2}' "$STATE/tries" 2>/dev/null || true)"; n=$((${n:-0} + 1)); echo "$MAIN $n" > "$STATE/tries"; [ "$n" -lt 3 ] && exit 5; exit 1; }
json() { node -e 'let s="";process.stdin.on("data",d=>s+=d).on("end",()=>{let v;try{v=new Function("d","return "+process.argv[1])(JSON.parse(s))}catch{process.exit(1)}if(v==null||v==="")process.exit(1);console.log(v)})' "$1"; }
short() { echo "${1:0:7}"; }
# 바뀐 파일이 하나도 없는 차이(빈 커밋 — 환경변수 반영용)는 문서뿐으로 치지 않는다.
docs_only() { local f; [ -n "$(git diff --name-only "$1" "$2")" ] || return 1; f="$(git diff --no-renames --name-only "$1" "$2" -- . "${NO_DEPLOY[@]}")" || return 1; [ -z "$f" ]; }

WORK="$(mktemp -d "${TMPDIR:-/tmp}/pc-batch.XXXXXX")"
LOCK="$STATE/lock"
cleanup() { cd "$ROOT"; git worktree remove --force "$WORK/tree" >/dev/null 2>&1 || true; rm -rf "$WORK"; [ "${LOCKED:-}" = 1 ] && rm -rf "$LOCK" || true; }
trap cleanup EXIT
mkdir -p "$STATE" "$WORK/link"
(cd "$WORK/link" && vercel link --yes --project "$PROJECT" --scope "$SCOPE" >/dev/null 2>&1) || { note "✗ Vercel 프로젝트 $PROJECT 에 연결하지 못했다"; exit 4; }
in_link() { (cd "$WORK/link" && "$@"); }
live_id() { in_link vercel inspect "${1:-$HOST}" --scope "$SCOPE" --json 2>/dev/null | json 'd.id'; }
sha_of() { in_link vercel api "/v13/deployments/$1" --scope "$SCOPE" 2>/dev/null | json 'd.meta?.githubCommitSha??d.meta?.gitCommitSha'; }
# 커밋 기록이 없는 배포(손으로 올린 판)는 빈 커밋으로, 조회 자체가 실패하면 실패로 낸다 — 갈래 판으로 오판하지 않게.
live() { local id meta; id="$(live_id)" || return 1; meta="$(in_link vercel api "/v13/deployments/$id" --scope "$SCOPE" 2>/dev/null)" || return 1; echo "$id $(echo "$meta" | json 'd.meta?.githubCommitSha??d.meta?.gitCommitSha' || true)"; }
# 운영 주소가 모두 둘 가운데 하나인가 — 0 그렇다 · 1 다른 배포가 있다(사람이 올린 판) · 2 읽지 못했다.
hosts_in() { local h i; for h in "${HOSTS[@]}"; do i="$(live_id "$h")" || return 2; [ "$i" = "$1" ] || [ "$i" = "$2" ] || return 1; done; }
# 운영 주소 전부가 그 배포를 가리키는가.
all_on() { local h; for h in "${HOSTS[@]}"; do [ "$(live_id "$h" || true)" = "$1" ] || return 1; done; }
# 운영 주소 전부가 그 배포 · main 커밋이고 첫 화면이 200 인가.
# verify 배포id [커밋 — 없으면 main]
verify() {
  local got c h want="${2:-$MAIN}"; got="$(live || true)"
  [ "$got" = "$1 $want" ] || { echo "$HOST 가 ${got:-읽지 못함} (기대 $1 $want)"; return 1; }
  all_on "$1" || { echo "운영 주소 가운데 $1 이 아닌 것이 있다"; return 1; }
  c="$("${CURL[@]}" -o /dev/null -w '%{http_code}' "https://$HOST/" || echo 000)"
  [ "$c" = 200 ] || { echo "https://$HOST/ → $c"; return 1; }
}

case "${1:-}" in ""|--check) ;; *) echo "쓰는 법: scripts/deploy-batch.sh [--check]  (같은 커밋을 다시 올리려면 FORCE=1)" >&2; exit 2 ;; esac
# 래퍼는 가져온 main 을 MAIN_PIN 으로 넘긴다 — 다시 가져오지 않고, 같은 시각 안의 재시도도 그 커밋만 올린다.
if [ -n "${MAIN_PIN:-}" ]; then MAIN="$MAIN_PIN"
else git fetch -q origin || { say "origin 을 가져오지 못했다"; exit 4; }; MAIN="$(git rev-parse origin/main)"; fi
HANDLED="$(cat "$STATE/handled" 2>/dev/null || true)"
read -r PREV_ID PREV_SHA <<<"$(live || echo "")"

if [ "${1:-}" = --check ]; then
  echo "main $(short "$MAIN") · 운영 $(short "${PREV_SHA:-?}") · 처리 기록 $(short "${HANDLED:-없음}")"
  [ ! -f "$STATE/rollback" ] || echo "⚠ 되돌리기 대기: $(cat "$STATE/rollback") (새 배포 앞 배포) — 다음 회차가 먼저 확인 · 되돌린다"
  if [ -z "${PREV_SHA:-}" ]; then echo "운영 커밋을 읽지 못함"
  elif [ "$PREV_SHA" = "$MAIN" ]; then echo "main 과 같다"
  elif [ "$HANDLED" = "$MAIN" ]; then echo "main 은 이미 처리했다(되돌린 판이면 main 이 움직일 때까지 둔다)"
  elif ! git merge-base --is-ancestor "$PREV_SHA" "$MAIN" 2>/dev/null; then echo "운영이 main 의 조상이 아니다(갈래에서 올린 판)"
  elif docs_only "$PREV_SHA" "$MAIN"; then echo "뒤는 문서뿐, 배포하지 않는다"
  else echo "다음 시각에 배포한다($(git rev-list --count "$PREV_SHA..$MAIN")커밋)"; fi
  exit 0
fi

if ! mkdir "$LOCK" 2>/dev/null; then
  owner="$(cat "$LOCK/pid" 2>/dev/null || true)"
  if { [ -n "$owner" ] && kill -0 "$owner" 2>/dev/null; } || { [ -z "$owner" ] && [ -z "$(find "$LOCK" -maxdepth 0 -mmin +120)" ]; }; then
    say "다른 묶음 배포가 진행 중이다(pid ${owner:-적기 전}) — 이번은 건너뛴다"; exit 0
  fi
  rm -rf "$LOCK"; mkdir "$LOCK" || exit 0
fi
LOCKED=1; echo $$ > "$LOCK/pid"

# 되돌리기 기록(rollback = "새 배포 앞 배포")은 주소를 옮기기 전에 적고 확인이 끝나면 지운다. 남아 있으면 앞 회차가
# 주소를 옮긴 뒤 확인 · 되돌리기를 끝내지 못한 것이다 — 그것부터 마무리한다.
if [ -f "$STATE/rollback" ] && read -r BAD_ID GOOD_ID BAD_SHA < "$STATE/rollback"; then
  r=0; hosts_in "$BAD_ID" "$GOOD_ID" || r=$?
  [ "$r" != 2 ] || { say "운영 주소를 읽지 못해 되돌리기를 미룬다"; exit 5; }
  # 다른 배포가 섞였다 — 사람이 옮긴 주소를 덮지 않고, 실패한 배포가 남았을 수 있으니 기록을 두고 알린다.
  [ "$r" != 1 ] || { note_once rollback-mixed "$BAD_ID" "⚠ 운영 주소에 $BAD_ID · $GOOD_ID 가 아닌 배포가 섞여 자동으로 되돌리지 않는다 — 사람이 본다(다 정리되면 $STATE/rollback 을 지운다)"; exit 1; }
  if all_on "$BAD_ID" && verify "$BAD_ID" "${BAD_SHA:-$MAIN}" >/dev/null; then rm -f "$STATE/rollback"   # 확인 전에 끊겼을 뿐 — 그대로 둔다
  elif ! all_on "$GOOD_ID"; then
    in_link vercel promote "$GOOD_ID" --yes --scope "$SCOPE" >/dev/null 2>&1 || true
    all_on "$GOOD_ID" || { note_once rollback "$BAD_ID" "✗ 운영이 아직 확인에 실패한 $BAD_ID 다 — $GOOD_ID 로 되돌리지 못했다. 잠시 뒤 다시 해 본다(직접: vercel promote $GOOD_ID --scope $SCOPE)"; retry_exit; }
    rm -f "$STATE/rollback"
    note "✓ 운영을 앞 배포 $GOOD_ID 로 되돌렸다(확인에 실패했던 $BAD_ID). 그 커밋은 다음 시각에 다시 해 본다"; exit 1
  else rm -f "$STATE/rollback"; say "운영은 이미 앞 배포 $GOOD_ID 다 — 이번 시각은 배포하지 않는다"; exit 1
  fi
fi

[ -n "${PREV_ID:-}" ] || { note_once read "$MAIN" "✗ 운영 배포를 읽지 못했다 — 잠시 뒤 · 다음 시각에 다시 해 본다"; retry_exit; }
if [ "${FORCE:-}" != 1 ]; then
  [ "$HANDLED" != "$MAIN" ] || { say "main $(short "$MAIN") 은 이미 처리했다"; exit 0; }
  if [ "$PREV_SHA" = "$MAIN" ]; then
    why="$(verify "$PREV_ID")" || { note_once verify "$MAIN" "✗ 이미 $(short "$MAIN") 이지만 확인에 실패했다($why) — 앞 판으로 되돌릴지 사람이 정한다"; exit 1; }
    echo "$MAIN" > "$STATE/handled"; say "이미 $(short "$MAIN")"; exit 0
  fi
  if [ -z "$PREV_SHA" ] || ! git merge-base --is-ancestor "$PREV_SHA" "$MAIN" 2>/dev/null; then
    note_once diverged "$MAIN:$PREV_SHA" "⚠ 운영($PREV_ID, 커밋 $(short "${PREV_SHA:-없음}"))이 main 의 조상이 아니라 배포하지 않았다 — 갈래에서 직접 올린 판이다. 그 작업을 main 에 합치면 다음 시각에 나간다. 그래도 덮으려면 FORCE=1 scripts/deploy-batch.sh"
    exit 1
  fi
  if docs_only "$PREV_SHA" "$MAIN"; then echo "$MAIN" > "$STATE/handled"; say "$(short "$PREV_SHA")..$(short "$MAIN") 은 문서뿐이라 배포하지 않는다"; exit 0; fi
fi

say "$(short "$PREV_SHA") → $(short "$MAIN") 배포"
# FORCE=1(환경변수만 바꿔 다시 올릴 때)은 Vercel 이 앞 빌드를 다시 쓰지 않게 --force 로 새로 빌드한다.
REBUILD=(); [ "${FORCE:-}" != 1 ] || REBUILD=(--force)
git worktree add -q --detach "$WORK/tree" "$MAIN"
(cd "$WORK/tree" && vercel link --yes --project "$PROJECT" --scope "$SCOPE" >/dev/null 2>&1) || { note "✗ 배포 폴더를 Vercel 에 연결하지 못했다"; exit 4; }
# 주소를 옮기지 않고 만든다 — 빌드가 실패해도, 그 사이 사람이 다른 판을 올려도 운영은 그대로다.
if ! (cd "$WORK/tree" && vercel deploy --prod --skip-domain --yes --json --scope "$SCOPE" ${REBUILD[@]+"${REBUILD[@]}"}) > "$WORK/deploy.json" 2> "$WORK/deploy.log"; then
  note_once fail "$MAIN" "✗ $(short "$MAIN") 빌드 · 배포가 실패했다(운영은 $(short "$PREV_SHA") 그대로). 잠시 뒤 · 다음 시각에 다시 해 본다. 끝: $(tail -3 "$WORK/deploy.log" | tr '\n' ' ')"
  retry_exit
fi
ID="$(json '(d.deployment??d).id' < "$WORK/deploy.json")" || { note "✗ 배포 id 를 읽지 못했다 — scripts/deploy-batch.sh --check 로 본다"; exit 1; }
# 조회가 실패한 것(잠깐)과 값이 다른 것(사람이 볼 일)을 가른다.
got="$(sha_of "$ID")" || { note_once read "$MAIN" "✗ 새 배포 $ID 의 커밋을 읽지 못했다 — 잠시 뒤 다시 해 본다"; retry_exit; }
[ "$got" = "$MAIN" ] || { note "✗ 새 배포 $ID 의 커밋이 $(short "$MAIN") 가 아니라 주소를 옮기지 않았다"; exit 1; }
got="$(live_id)" || { note_once read "$MAIN" "✗ 운영 주소를 읽지 못했다 — 잠시 뒤 다시 해 본다"; retry_exit; }
[ "$got" = "$PREV_ID" ] || { note "⚠ 빌드하는 동안 운영 주소가 $PREV_ID 에서 바뀌어 $(short "$MAIN")($ID)로 옮기지 않았다 — 다음 시각에 다시 본다"; exit 1; }
why=""
echo "$ID $PREV_ID $MAIN" > "$STATE/rollback"   # 주소를 옮긴 뒤 끊겨도 다음 회차가 확인 · 되돌리기를 이어 하게 먼저 적는다
in_link vercel promote "$ID" --yes --scope "$SCOPE" > "$WORK/promote.log" 2>&1 || why="promote 실패: $(tail -2 "$WORK/promote.log" | tr '\n' ' ')"
if [ -n "$why" ] || ! why="$(verify "$ID")"; then
  now="$(live_id || true)"
  if [ "$now" = "$ID" ] || [ "$now" = "$PREV_ID" ]; then in_link vercel promote "$PREV_ID" --yes --scope "$SCOPE" >/dev/null 2>&1 || true; fi
  if all_on "$PREV_ID"; then
    rm -f "$STATE/rollback"
    note "✗ $(short "$MAIN") 확인 실패($why) — 앞 배포 $PREV_ID 로 되돌렸다"; exit 1
  fi
  note "✗ $(short "$MAIN") 확인 실패($why) — 앞 배포 $PREV_ID 로 되돌리지 못했다. 잠시 뒤 다시 해 본다(직접: vercel promote $PREV_ID --scope $SCOPE)"
  exit 5
fi
echo "$MAIN" > "$STATE/handled"
rm -f "$STATE"/*.alerted "$STATE/rollback"
note "✓ 운영 $(short "$PREV_SHA") → $(short "$MAIN") ($ID) — 맨 위: $(git log -1 --format=%s "$MAIN")"
