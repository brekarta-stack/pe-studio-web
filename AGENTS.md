<!-- BEGIN:nextjs-agent-rules -->

# This is NOT the Next.js you know

This version has breaking changes — APIs, conventions, and file structure may all differ from your training data. Read the relevant guide in `node_modules/next/dist/docs/` (resolved from this file's directory; in monorepos the `next` package may not be visible from the repo root) before writing any code. Heed deprecation notices.

This block is written and re-added by `next dev` — verify at `node_modules/next/dist/server/lib/generate-agent-files.js`. Removing it from a diff only re-creates the uncommitted change; committing it with your work keeps the tree clean.

<!-- END:nextjs-agent-rules -->

## 배포 (2026-12-17 대표님 결정 — 하루 4번 묶음)

- Vercel 깃 연동 자동 배포는 `vercel.json` 의 `git.deploymentEnabled: false` 로 껐다. `main` 에 합쳐도, 갈래에 올려도 바로 배포되지 않는다.
- 운영(papercraft.kr, Vercel 프로젝트 `actioncraft-web`)은 맥 launchd `com.agent.papercraft-deploy-batch` 가 09 · 13 · 17 · 21시(한국시간)에 `scripts/deploy-batch.sh` 로 올린다. 운영 커밋..`origin/main` 이 문서(`docs/` · `tests/` · `_bmad/` · `.claude/` · `.agents/` · `.github/` · 맨 위 `*.md`)뿐이면 배포하지 않는다. 주소를 옮기기 전에 새 배포의 커밋을, 옮긴 뒤 주소와 첫 화면을 확인하고 틀리면 앞 배포로 되돌린 뒤 #agent-log 에 알린다. 읽기 · 빌드 · 연결이 잠깐 실패하면 같은 회차에 10분 간격으로 두 번 더 해 본다(한 커밋에 세 번까지).
- 보고에는 「다음 배포 시각에 나간다」고 적는다. 무엇이 나갈지는 `scripts/deploy-batch.sh --check`, 로그는 `~/Library/Logs/agent/papercraft-deploy-batch.log`.
- **즉시 배포는 대표님이 명령할 때만** `scripts/deploy-batch.sh`(아무 워크트리에서나 — origin/main 을 올린다). `vercel deploy --prod` 를 직접 부르지 않는다(문서에 남은 옛 안내도 이것으로 읽는다). 환경변수만 바꿔 같은 커밋을 다시 올릴 때는 `FORCE=1 scripts/deploy-batch.sh`.
- 미리보기는 사람이 볼 때만 손으로 만든다(`vercel deploy`).
- 설치(맥 한 번): `git clone https://github.com/brekarta-stack/pe-studio-web.git ~/deploy-runner/papercraft-deploy` → `cp scripts/launchd/papercraft-deploy-batch.sh ~/deploy-runner/bin/` → `cp scripts/launchd/com.agent.papercraft-deploy-batch.plist ~/Library/LaunchAgents/` → `launchctl bootstrap gui/$(id -u) ~/Library/LaunchAgents/com.agent.papercraft-deploy-batch.plist`. 처리 기록은 `~/.agent-state/papercraft-deploy/`.
