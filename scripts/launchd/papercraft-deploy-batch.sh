#!/bin/sh
# papercraft 묶음 배포 래퍼 — launchd(com.agent.papercraft-deploy-batch)가 09·13·17·21시(한국시간)에 부른다.
# 설치된 곳은 ~/deploy-runner/bin/ 이고 이 파일이 원본이다(고치면 거기로 복사한다 — 설치는 AGENTS.md 「배포」).
# 클론 밖에 두는 까닭: 전용 클론을 origin/main 으로 맞춘 뒤 그 안의 scripts/deploy-batch.sh 를 부른다.
# 그 파일을 깨뜨리는 커밋이 올라가도 이 파일이 종료 코드를 보고 알린다.
CLONE="$HOME/deploy-runner/papercraft-deploy"
notify() { "$HOME/agents-bd/bin/agent-log" "papercraft 묶음 배포 · ✗ $1 — 로그: ~/Library/Logs/agent/papercraft-deploy-batch.log" >/dev/null 2>&1; }

# 잠에서 깬 맥이 놓친 회차를 뒤늦게 돌리지 않는다 — 정해진 시각(09·13·17·21시) 뒤 20분 안에만 돈다.
case "$(date +%H)" in 09|13|17|21) [ "$(date +%M)" -lt 20 ] ;; *) false ;; esac || { echo "[$(date '+%F %T')] 정해진 배포 시각이 아니라 건너뛴다"; exit 0; }
cd "$CLONE" 2>/dev/null || { notify "전용 클론 $CLONE 이 없다. main 을 합쳐도 운영에 나가지 않는다"; exit 4; }
# 가져오기 · Vercel 연결 같은 잠깐의 실패는 이 회차 안에서 10분 간격으로 세 번까지 해 본다.
started=$(date +%s)   # 잠에서 깨 늦어진 재시도는 하지 않는다 — 시작 뒤 50분이 넘으면 그만둔다
late() { [ $(( $(date +%s) - started )) -ge 3000 ]; }
synced=0
for try in 1 2 3; do
  if git fetch -q origin && git reset -q --hard origin/main; then synced=1; break; fi
  [ "$try" -lt 3 ] && ! late && { echo "[$(date '+%F %T')] 가져오기 실패 — 10분 뒤 다시"; sleep 600; }
done
if [ "$synced" != 1 ]; then
  notify "전용 클론을 origin/main 으로 맞추지 못했다(네트워크 · 인증). 이번 시각은 건너뛴다"; exit 4
fi
# 이 방식을 들인 커밋이 main 에 오기 전에는 깃 연동이 배포한다 — 할 일이 없다.
[ -f scripts/deploy-batch.sh ] || { echo "[$(date '+%F %T')] main 에 scripts/deploy-batch.sh 가 아직 없다 — 건너뛴다"; exit 0; }
# 잠깐의 실패(종료 5 — 읽기 · 빌드, 4 — Vercel 연결)면 같은 회차 안에서 10분 뒤 두 번까지 다시 해 본다 — 21시 실패가 다음 날 09시로
# 밀리지 않게. 다시 할 때도 처음 가져온 main(MAIN_PIN)만 올린다. 몇 번 해 봤는지는 스크립트가 main 마다 세어 고장 난 커밋을 시각마다 거듭 빌드하지 않는다.
for try in 1 2 3; do
  MAIN_PIN="$(git rev-parse HEAD)" /bin/bash scripts/deploy-batch.sh
  rc=$?
  { [ "$rc" = 5 ] || [ "$rc" = 4 ]; } && [ "$try" -lt 3 ] && ! late || break
  echo "[$(date '+%F %T')] 잠깐의 실패 — 10분 뒤 다시 해 본다($try/3)"; sleep 600
done
# 0 끝 · 5 잠깐의 실패 · 1 실패(스크립트가 이미 알림) · 4 Vercel 연결 실패(이미 알림). 그 밖은 스크립트가 깨진 것이다.
case "$rc" in 0|1|4|5) ;; *) notify "scripts/deploy-batch.sh 가 종료 코드 $rc 로 끝났다(스크립트가 깨졌을 수 있다)" ;; esac
exit "$rc"
