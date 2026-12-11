# Eddy 설치와 수정

## 설치

1. 사용자가 받은 저장소 주소를 확인하고, 계속 두고 쓸 폴더에 Git으로 복제한다. Windows와 macOS에서 Node.js 24 이상, Git, Claude Code, Codex CLI, OpenSSL이 필요하다. Windows의 인증서 스크립트는 Git for Windows에 포함된 OpenSSL도 찾는다. 셸의 기본 `node`가 24보다 낮으면(nvm·Homebrew를 함께 쓰는 Mac 등) `nvm use 24`로 전환하거나 Node 24의 전체 경로로 이후 모든 `bin/eddy.js` 명령을 실행한다. `connect cli`를 실행한 Node 경로가 `EDDY_NODE`로 저장되어, Claude 앱이 Eddy를 다시 켤 때도 그 Node를 쓴다.
2. 저장소에서 `node bin/eddy.js setup`을 실행한다. 사용자 홈의 `.eddy`에 로컬 CA와 서버 인증서를 만든 뒤 JSON 진단 결과를 출력한다. `EDDY_HOME`으로 테스트용 저장소를 따로 지정할 수 있다. 기본 프록시와 관리 포트는 각각 8890과 8891이다.
3. 사용자가 브라우저 로그인을 승인하면 `node bin/eddy.js login`을 실행한다. ChatGPT 로그인은 Codex CLI의 브라우저 화면에서 사용자가 마친다. Eddy 전용 Codex 프로필은 `.eddy/codex`에 있고 Codex가 그 프로필의 인증을 갱신한다.
4. `node bin/eddy.js start`와 `node bin/eddy.js connect cli`를 실행한다. 기존 설정의 백업 경로가 출력된다. Claude Code를 새로 열고 `/model`의 GPT-6.2 Sol로 짧은 요청을 보낸 후 Claude 모델로 돌아와 직전 대화를 이어 간다. `node bin/eddy.js logs 10`에서 그 요청이 Codex에 도달했는지 확인한다. Claude로 대체된 요청은 상태에 표시된다.
5. 사용자가 하위 에이전트를 원하면 `examples/eddy-sol.md`를 Claude Code 설정 디렉터리의 `agents`에 복사한다. 동일한 이름의 기존 파일은 보존한다. `CLAUDE_CONFIG_DIR`을 사용 중이면 그 경로를 따른다. 자동 위임 지침이 필요하면 프로젝트의 `CLAUDE.md`에 사용자가 원하는 위임 기준을 추가한다.

Claude Desktop은 사용자가 요청할 때 연결한다. 활성 서드파티 프로필이 있는지 `doctor`로 확인한다. 사용자가 OS의 신뢰 설정을 승인한다. Windows에서는 현재 사용자 루트 인증서 저장소에, macOS에서는 로그인 키체인에 Eddy의 `certs/ca.pem`을 서버 인증용으로 신뢰 등록한다. `doctor`에서 `desktopCaTrusted`를 확인한 다음 `node bin/eddy.js connect desktop`을 실행한다. Desktop의 Auto와 `/eddy`는 `connect cli`가 Claude Code 사용자 `settings.json`의 `env.CLAUDE_CODE_PLUGIN_DIRS`에 넣은 Eddy `mod` 경로로 표시된다. 기존 경로는 유지되고 Eddy 경로가 뒤에 붙는다. 앱을 다시 시작하고 새 로컬 Code 세션을 열어 확인한다.

## 문제 해결과 업데이트

- `node bin/eddy.js doctor`와 `where`로 프로필, 인증서 및 실제 프록시 설정을 확인한다. 로그인 파일 내용이나 인증 토큰을 출력하지 않는다.
- `node bin/eddy.js logs 30`에서 라우팅 실패 이유를 확인한다. Codex API가 수락한 요청과 Claude로 대체된 요청을 구분한다.
- `disconnect cli` 또는 `disconnect desktop`은 해당 연결이 설정한 값을 복원한다. 연결 해제 후 Claude를 다시 시작한다. Eddy가 실행 중이면 `stop`으로 종료한다.
- 버전을 올릴 때는 기존 작업 중인 세션을 먼저 끝낸다. `stop` 후 `node bin/eddy.js update`를 실행하면 작업 트리가 깨끗할 때만 fast-forward한다. 변경 사항이 있으면 로컬 브랜치에 커밋해 보관하고 필요한 변경을 병합한다. 업데이트 후 테스트, `start`, `doctor`를 실행한다.

## 구조와 검증

- `bin/eddy.js`와 `src/switch.js`가 설치와 연결을 다룬다.
- `src/router.js`와 `src/routing.js`가 모델 경로를 결정하고 `src/providers/chatgpt`가 Messages와 Responses 형식을 변환한다.
- `src/bootstrap.js`가 모델 선택지를 추가한다. `mod/hooks`가 Auto, 상태 및 한도 사용률 패널을 렌더링하고 `src/quota.js`가 한도 값을 모은다.
- `npm test`와 `npm run test:mod`를 검증한다. Windows PowerShell에서 npm 스크립트 실행이 차단되면 `npm.cmd`를 사용한다.
- 통합 테스트는 다른 포트와 별도 `EDDY_HOME`, `CLAUDE_CONFIG_DIR`을 사용한다. Windows와 macOS에서 각각 CLI 모델 전환, Sol 하위 에이전트 도구 호출, 웹 검색, Desktop 선택기와 복원을 확인한다.
- 배포 대상에는 인증서, 로그, OAuth 파일 및 실제 사용자 설정을 포함하지 않는다. 파일과 Git 이력을 모두 검토한 뒤 게시한다.
