# Eddy

Claude Code에서 Claude와 ChatGPT 구독의 Codex 모델을 한 세션에 연결하는 로컬 라우터입니다. `/model`에서 모델을 바꾸거나 Codex 모델을 지정한 하위 에이전트에 작업을 맡길 수 있습니다. Windows와 macOS를 대상으로 합니다.

## 에이전트로 설치하기

아래 문장의 `<저장소 URL>`을 이 저장소의 GitHub 주소로 바꿔 Codex나 Claude Code에 보내세요.

> <저장소 URL>의 Eddy를 내 컴퓨터에 설치해 줘. 저장소를 받아 AGENTS.md를 읽고, Claude Code 연결과 설치 확인까지 진행해 줘. 로그인 창이 필요하면 알려 줘.

Claude Code를 다시 열고 `/model`에서 GPT-6.2 Sol을 선택하세요. Claude 모델로 다시 바꾸면 같은 대화에서 이어서 작업할 수 있습니다. `/eddy`에서 Auto를 설정하고, 메뉴 오른쪽 위에서 Claude와 Codex의 5시간·주간 한도 사용률을 볼 수 있습니다.

## 설정

- Auto는 Claude를 주 모델로 쓸 때 Haiku로 다음 요청의 추론 수준을 판정합니다. `/eddy auto`로 켜거나 끕니다.
- 한도 사용률은 Eddy를 거친 Claude 응답의 한도 헤더와 Codex 응답 및 Codex App Server 조회에서 읽습니다. Claude 값은 Eddy를 거친 첫 Claude 요청 뒤에 표시됩니다. `/eddy usage`는 같은 값을 텍스트로 보여 줍니다.
- `node bin/eddy.js connect desktop`은 시스템에서 Eddy CA를 신뢰한 뒤 Claude Desktop의 활성 서드파티 프로필에 연결합니다. 데스크톱 앱을 다시 열면 Claude Code 작업의 모델 선택기를 사용할 수 있습니다.
- 라우터 설정은 Eddy 상태 디렉터리의 `config.json`에 있습니다. `chatgpt.models`로 허용 모델과 추론 수준을 조정하고 `webSearch.enabled`로 Codex 웹 검색 대체를 선택할 수 있습니다.
- `node bin/eddy.js disconnect cli` 또는 `disconnect desktop`으로 기존 연결 설정을 복원합니다. 앱을 다시 시작한 뒤 `node bin/eddy.js stop`으로 Eddy를 종료합니다.

설치와 수정 절차는 [AGENTS.md](AGENTS.md)를 참고하세요.
