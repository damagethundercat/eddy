# Eddy 설치와 수정

사용자는 Claude 앱(Claude Desktop)을 주로 쓴다. 설치 목표는 앱의 Code 탭에서 Codex 모델과 Eddy 메뉴가 보이는 것이다. "Claude 연결", "Claude Code 연결"은 Claude 앱 연결을 뜻하며 `install`이 모두 처리한다.

터미널 연결(`connect cli`)은 하지 않는다. 사용자가 "터미널에서도" 쓰겠다고 분명히 요청할 때만 연결한다. 이 연결은 그 컴퓨터의 모든 터미널 Claude Code(Paseo 같은 에이전트 실행기 포함)를 Eddy로 보내므로, Eddy가 꺼지면 그쪽도 끊긴다는 점을 먼저 알린다.

## 설치

1. 필요한 프로그램을 확인한다: Node.js 24 이상, Git, Codex CLI. 없으면 사용자에게 설치를 안내한다(Codex: `npm install -g @openai/codex`). 셸의 기본 `node`가 24보다 낮으면(nvm·Homebrew를 함께 쓰는 Mac 등) `nvm use 24`로 바꾸거나 Node 24의 전체 경로로 이후 명령을 실행한다. Eddy는 설치할 때 쓴 Node와 Codex 경로를 기억해 자동 시작과 앱에서도 같은 것을 쓴다.
2. 저장소를 계속 둘 폴더에 복제한다(`git clone https://github.com/damagethundercat/eddy.git`). 설치 후 이 폴더를 옮기면 다시 설치해야 한다.
3. 저장소에서 `node bin/eddy.js install`을 실행한다. 다시 실행해도 안전하며 끝난 단계는 건너뛴다. 진행 순서는 인증서 생성, ChatGPT 로그인, Eddy 시작과 로그인 시 자동 시작 등록, Claude 앱용 Eddy 메뉴 등록, 인증서 신뢰와 Claude Desktop 연결, Sol 하위 에이전트 추가다.
   - ChatGPT 로그인은 브라우저 창에서 사용자가 직접 마친다. 사용자에게 창이 열린다고 알리고 기다린다. 셸이 시간 초과로 끊기면 로그인을 마친 뒤 `install`을 다시 실행한다.
   - 인증서 신뢰는 OS 확인 창(Mac은 암호)에서 사용자가 허용한다. 거절하거나 실패하면 `install`이 멈추고 이유를 출력한다. 허용 후 다시 실행한다.
   - Claude Desktop에 활성 서드파티 설정이 없으면 Eddy용 설정을 새로 만든다. 기존 설정이 있으면 프록시 값만 바꾸고 해제할 때 원래대로 돌린다.
4. 끝나면 사용자에게 Claude 앱을 완전히 종료했다가 다시 열고(Mac: 메뉴 막대 Claude → Quit Claude, Windows: 트레이 아이콘 → 종료), Code 탭에서 새 세션을 열어 모델 선택기의 GPT-6.2 Sol과 입력창 아래 Auto·⚙를 확인하라고 안내한다. 에이전트가 직접 확인하려면 `node bin/eddy.js doctor`에서 `router`, `autostart`, `desktopCaTrusted`, `connected.desktop`이 모두 정상인지 본다.

설치 단계를 수동으로 나눠 실행할 필요는 없다. 개별 명령(`setup`, `login`, `start`, `autostart`, `connect desktop|mod|cli`)은 문제 해결용이다.

## 주의

- Eddy 메뉴(Auto, /eddy, 한도 표시)는 Claude 앱이 띄운 세션에서만 작동한다. 같은 설정을 읽는 터미널·에이전트 실행기의 Claude Code에는 영향을 주지 않는다.
- Claude Desktop은 연결된 Eddy가 꺼져 있으면 Claude에 요청을 보내지 않는다. 그래서 `install`이 로그인 시 자동 시작을 등록한다. `stop`은 다음 로그인 전까지 앱을 끊는다.
- 로그인 파일 내용이나 인증 토큰을 출력하지 않는다.
- 사용자 승인 없이 인증서 신뢰를 우회하거나 OS 보안 설정을 바꾸지 않는다.

## 문제 해결과 업데이트

- 서버 인증서는 1년짜리이며, Eddy가 만료 한 달 전에 같은 CA로 새로 발급한다. 신뢰를 다시 승인할 필요는 없다.
- `node bin/eddy.js doctor`로 Node·Codex 경로, 인증서, 로그인, 라우터, 자동 시작, 연결 상태를 확인한다.
- `node bin/eddy.js logs 30`에서 라우팅 실패 이유를 확인한다. `CHATGPT ... -> 200`은 Codex가 받은 요청이고, Claude로 대체된 요청은 따로 표시된다.
- 앱이 연결되지 않으면 먼저 `status`로 Eddy가 켜져 있는지 보고, 꺼져 있으면 `start`한다.
- `node bin/eddy.js update`는 작업 트리가 깨끗할 때 fast-forward로 받고 실행 중인 Eddy를 재시작한다. 이후 Claude 앱을 다시 연다.
- `node bin/eddy.js uninstall`은 Desktop·메뉴·터미널 연결, 자동 시작, 인증서 신뢰, 수정하지 않은 Sol 에이전트를 되돌린다. 로그인과 인증서가 있는 상태 폴더(기본 `~/.eddy`)는 남긴다.

## 구조와 검증

- `bin/eddy.js`가 명령을 제공한다. `src/switch.js`는 연결(desktop, mod, cli)과 인증서 신뢰를, `src/autostart.js`는 로그인 시 자동 시작(macOS LaunchAgent, Windows 예약 작업)을 다룬다.
- `src/router.js`와 `src/routing.js`가 모델 경로를 결정하고 `src/providers/chatgpt`가 Messages와 Responses 형식을 변환한다. `src/quota.js`가 한도 값을 모은다.
- `src/bootstrap.js`가 모델 선택지를 추가한다. `mod/hooks`가 Auto, 상태 및 한도 사용률 패널을 렌더링한다.
- `npm test`와 `npm run test:mod`(`claude` CLI 필요)를 검증한다. Windows PowerShell에서 npm 스크립트 실행이 차단되면 `npm.cmd`를 사용한다.
- 통합 테스트는 다른 포트와 별도 `EDDY_HOME`, `CLAUDE_CONFIG_DIR`을 사용한다.
- 배포 대상에는 인증서, 로그, OAuth 파일 및 실제 사용자 설정을 포함하지 않는다.
