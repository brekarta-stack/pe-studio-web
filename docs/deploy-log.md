# 운영 반영 기록

운영(papercraft.kr, Vercel actioncraft-web · Supabase actioncraft-web)에 반영한 일을 위에서부터 최신순으로 적는다.
main 병합은 깃 연동으로 1~2분 안에 운영 배포된다(2026-12-12 확인).

## 2026-12-12

- **#59 고객 키 채우기 1회 실행** (대표님 승인, 에이전트 실행). 빈 `quotes.org_key` 29건(전체 80건 중, 기관명 있는 건 0) →
  앱의 `customerKeyOf` 로 계산해 `org_key is null` 조건으로만 저장. 결과: 29건 채움(기관 도메인 `@…` 17 · 개인 메일 `mail:…` 12), 남은 빈 칸 0.
  실행 경로: Supabase SQL 편집기(관리자 세션이 없어 화면 버튼 대신, 같은 계산·같은 조건).
  되돌리기(이번에 채운 29건만 비움):
  ```sql
  update quotes set org_key = null where id in ('b65946d5-c432-4177-bb59-05ff100a7ca4','3b3b71ae-a4d2-4a60-a497-6edd42d984f7','ee9346ec-56b4-416d-9d1a-f1ce722b6a9a','33e468b8-88f9-4d9f-b39d-05db22f7e04a','7ae15bfb-a5ab-42fd-8f78-e30784f4eaa2','f9b02a98-80b3-41f3-b167-c4090fea0158','9c351736-4dc6-43cd-86ee-635b02c1dc6c','46335137-b96b-4393-9828-252d90467d9e','5b87b6a3-d70e-4e4e-aefa-9a7608c3df8e','8766bf45-fbce-4197-a57a-6c8334f671b8','d59dfd4a-9a1b-4eb7-9bf4-27e0778ab034','6e1577b2-f62d-4c57-9ba7-83a157ea9c25','2ddb4866-27bf-4ca8-941f-5a5d85fbe89a','fd4dbcda-078e-4a2a-ae5b-1e47d8007d01','a0d775fb-452b-4ac9-b4b9-69d55ff12e98','ec463de3-d37f-40a1-9fd3-692817590985','12eff2f4-cbbd-44e9-a1a9-125349343bca','2a5316af-b6d8-4f38-98c5-197a25f0c9cf','a3fc84fd-c648-4410-bae3-957e085d8137','83942d09-67ca-4968-a61c-25e0df165782','4b4dbd6a-b9ca-4ce3-b609-2aaaf48012cb','ff8031c1-2240-4e9f-b749-00380c375b9c','40385a0f-f794-4b05-b71f-e03331e204cc','fb2c860b-b385-4238-b251-c20474f0c2d8','d14edf91-8c53-4f1e-a097-b396bf97e760','f106a5f1-2b40-47fa-88c0-95988b752623','c9ec2cf1-d88b-44d9-a0cf-eee89060135b','c3fc675e-bd3b-4999-bf8a-8dbf008720d9','341a7abe-9682-4cb9-8159-760857b7fa4c');
  ```
- **PR #58 → #59 → #53 병합·운영 배포** (대표님 승인). 마지막 배포 dpl_AcT37tfLmLi1NbyXWKUCDBrS1bXN.
  되돌리기: Vercel 에서 2026-12-08 배포(dpl_Bn4V2EnTjTwXSSUCdzTvVSSnENNx)로 승격하거나 병합 커밋을 revert.
- #56(운영 계정 이전)은 대표님 준비(ADMIN_EMAIL·새 계정 확인·구글 재연결) 대기, 미병합.
