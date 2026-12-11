# Eddy

Claude 앱(Claude Desktop)의 Code 탭에서 Claude와 ChatGPT 구독의 Codex 모델을 한 대화 안에서 바꿔 가며 쓰게 해 주는 로컬 프로그램입니다. 모델 선택기에 GPT-6.2 Sol, GPT-6.2 Astra, GPT-6.1 Terra, GPT-6 Luna가 추가되고, 입력창 아래에서 추론 강도 Auto와 Claude·Codex 한도 사용률을 볼 수 있습니다. Windows와 macOS를 지원합니다.

필요한 것: Claude 앱, ChatGPT 구독(Plus 이상), Node.js 24 이상, Git, Codex CLI(`npm install -g @openai/codex`).

## 에이전트에게 설치 맡기기

아래 문장을 Claude나 Codex에 그대로 보내세요.

> https://github.com/damagethundercat/eddy 의 Eddy를 내 컴퓨터에 설치해 줘. 저장소를 받아 AGENTS.md대로 진행하고, 로그인 창이나 확인 창이 뜨면 알려 줘.

## 직접 설치하기

터미널(Windows는 PowerShell, Mac은 터미널 앱)에서 실행합니다.

```
git clone https://github.com/damagethundercat/eddy.git
cd eddy
node bin/eddy.js install
```

설치 중 두 번만 직접 하면 됩니다.

1. 브라우저에 ChatGPT 로그인 창이 뜨면 로그인합니다.
2. Eddy 인증서를 신뢰할지 묻는 시스템 창이 뜨면 허용합니다. Mac은 암호를 물을 수 있습니다.

설치가 끝나면 Claude 앱을 완전히 종료했다가 다시 열고, Code 탭에서 새 세션을 엽니다. 모델 선택기에서 GPT-6.2 Sol을 고르고, Claude 모델로 돌아와도 같은 대화를 이어 갈 수 있습니다.

## 쓰는 법

- 입력창 아래 `Auto`는 Claude 모델을 쓸 때 요청마다 추론 강도를 정해 줍니다. 누르면 켜고 끕니다.
- `⚙` 또는 `/eddy`로 설정 메뉴를 엽니다. 오른쪽 위에 Claude와 Codex의 5시간·주간 한도 사용률이 보입니다. Claude 값은 Eddy를 거친 첫 Claude 요청 뒤에 나타납니다.
- Eddy는 컴퓨터에 로그인할 때 자동으로 켜집니다. Claude 앱은 Eddy가 꺼져 있으면 연결되지 않으니, 문제가 생기면 `node bin/eddy.js status`로 확인하고 `node bin/eddy.js start`로 켭니다.
- 업데이트: `node bin/eddy.js update`
- 제거: `node bin/eddy.js uninstall` 후 Claude 앱을 다시 엽니다.
- 터미널의 Claude Code에서도 쓰려면 `node bin/eddy.js connect cli`를 추가로 실행합니다.
- 허용 모델과 추론 수준은 상태 폴더(기본 `~/.eddy`)의 `config.json`에서 `chatgpt.models`로 바꿀 수 있습니다.

자세한 구조와 문제 해결은 [AGENTS.md](AGENTS.md)에 있습니다.
