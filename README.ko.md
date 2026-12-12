# Eddy

[English](README.md) | **한국어**

Claude 앱(Claude Desktop)에서 ChatGPT 구독의 Codex 모델을 Claude와 같은 대화 안에서 쓰게 해 주는 프로그램입니다. Eddy는 Codex 모델 목록을 자동으로 반영해 최신 Sol, Astra, Terra, Luna 모델을 Code 탭의 모델 선택기에 추가합니다. Claude와 GPT를 바꿔 가며 대화를 이어 갈 수 있고, 입력창 아래에서 추론 강도 자동 조절(Auto)과 Claude·Codex 한도 사용률을 볼 수 있습니다.

Windows와 macOS를 지원합니다.

## 필요한 것

- Claude 앱(Claude Desktop)
- Codex가 포함된 ChatGPT 구독(Plus 이상)
- Node.js 24 이상, Git
- Codex CLI: `npm install -g @openai/codex`

## 에이전트에게 설치 맡기기

아래 문장을 Claude나 Codex에 그대로 보내세요.

> https://github.com/damagethundercat/eddy 의 Eddy를 내 컴퓨터에 설치해 줘. 저장소를 받아 AGENTS.md대로 진행하고, 로그인 창이나 확인 창이 뜨면 알려 줘.

## 직접 설치하기

터미널(Windows는 PowerShell, Mac은 터미널 앱)에서 실행합니다.

```sh
git clone https://github.com/damagethundercat/eddy.git
cd eddy
node bin/eddy.js install
```

설치 중 직접 할 일은 두 가지입니다.

1. 브라우저에 ChatGPT 로그인 창이 뜨면 로그인합니다.
2. Eddy 인증서를 신뢰할지 묻는 시스템 창이 뜨면 허용합니다. Mac은 암호를 물을 수 있습니다.

설치가 끝나면 Claude 앱을 완전히 종료했다가 다시 열고, Code 탭에서 새 세션을 엽니다. 모델 선택기에서 Codex 모델을 고른 뒤 Claude 모델로 돌아와도 같은 대화를 이어 갈 수 있습니다.

기본 `node`가 24보다 낮다면(Mac에서 nvm·Homebrew를 쓰면 흔합니다) `nvm use 24` 등으로 Node 24를 쓴 상태에서 실행하세요.

## 쓰는 법

- 입력창 아래 **Auto**는 Claude 모델을 쓸 때 요청마다 추론 강도를 정해 줍니다. 누르면 켜고 끕니다.
- **⚙** 또는 `/eddy`로 설정을 엽니다. 오른쪽 위에 Claude와 Codex의 5시간·주간 한도 사용률이 보입니다. Claude 값은 Eddy를 거친 첫 Claude 요청 뒤에 나타납니다.
- Eddy는 컴퓨터에 로그인할 때 자동으로 켜집니다. Eddy가 꺼져 있으면 Claude 앱이 연결되지 않으니, 문제가 생기면 `node bin/eddy.js status`로 확인하고 `node bin/eddy.js start`로 켭니다.
- 업데이트: `node bin/eddy.js update`
- 제거: `node bin/eddy.js uninstall` 후 Claude 앱을 다시 엽니다.
- Eddy는 Claude 앱 세션에서만 작동합니다. 터미널의 Claude Code도 Eddy를 거치게 하려면 `node bin/eddy.js connect cli`를 실행합니다. 이 컴퓨터의 모든 터미널 Claude Code(에이전트 실행기 포함)에 적용됩니다.
- Sol·Astra·Terra·Luna의 새 버전은 자동으로 추가됩니다. Eddy가 시작할 때와 6시간마다 Codex 모델 목록을 읽습니다(Claude 앱을 다시 열면 보입니다). 상태 폴더(기본 `~/.eddy`)의 `config.json`에서 `chatgpt.effortCap`으로 계열별 추론 강도 상한을(예: `{"astra":"high"}`), `chatgpt.models`로 자동 목록 대신 쓸 목록을 정할 수 있습니다.

## 작동 방식

Eddy는 Claude 앱용 로컬 프록시입니다. 내 컴퓨터에서 만든 인증서를 신뢰해 앱이 Anthropic에 보내는 요청을 읽고, GPT 모델 요청은 ChatGPT 로그인으로 Codex에 보내며, 나머지는 그대로 Anthropic에 전달합니다. 인증서와 로그인 정보는 `~/.eddy`에만 있고, `uninstall`하면 신뢰와 연결이 해제됩니다.

에이전트용 상세 절차와 문제 해결은 [AGENTS.md](AGENTS.md)에 있습니다.

## 라이선스

[MIT](LICENSE)
