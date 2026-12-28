// 한국어.
import type { Words } from './en.ts';
export const ko: Words = {
  // on the glasses
  holdAndSpeak: '누른 채로 말하기', speak: '말씀하세요', letGo: '손을 떼면 보내요', tapToSend: '탭하면 보내요', writingDown: '글로 옮기는 중', heardNothing: '아무 소리도 들리지 않았어요. 다시 시도해 주세요.',
  thinking: '{s}초째 생각 중', searching: '검색 중: {what}', reading: '{what} 읽는 중', drawing: '그리는 중', lookingAt: '사진 찾는 중', usingTool: '{what} 사용', mayUse: '{what} 사용을 허용할까요?', stopped: '중지됨',
  setUpOnPhone: '휴대폰의 Even 앱에서 coding을 열고 키를 추가해 주세요.', tapAgain: '탭해서 다시 시도',
  newChat: '새 대화', chats: '대화', model: '모델', writeSilently: '소리 없이 입력', picture: '이미지', language: '언어', menu: '메뉴', older: '이전 대화', noChats: '아직 대화가 없어요', back: '뒤로',
  nextTitle: '이제 뭘 할까요?', byVoice: '말로 입력', allow: '허용', deny: '허용 안 함', always: '항상 허용', onGlasses: '링으로 입력', onPhone: '휴대폰으로 입력', typeOnPhone: '휴대폰의 입력란에 써 주세요.',
  otherWord: '다른 단어', finishWord: '단어 완성', space: '띄어쓰기', erase: '지우기', send: '보내기', digits: '숫자', letters: '단어로 입력', spell: '한 글자씩 입력', lookAtPhone: '휴대폰을 봐 주세요.', or: '또는: {what}',
  takePhoto: '사진 찍기', fromAlbum: '앨범에서 선택', drawSomething: '그릴 내용 말하기', lastPicture: '마지막 이미지', whatIsThis: '이게 뭐예요?',
  automatic: '자동',

  // the phone: chats
  message: '메시지', today: '오늘', yesterday: '어제', lastWeek: '지난 7일', onGlassesNow: '지금 안경 화면', glassesOff: '안경이 연결되지 않았어요', noChatsYet: '안경다리나 링을 누른 채로 말하거나, 아래에 써 보세요.',
  settings: '설정', close: '닫기', deleteChat: '대화 삭제', deleteChatAsk: '“{name}” 대화를 완전히 삭제할까요?', cancel: '취소', thoughtFor: '{s}초 동안 생각함', thought: '생각한 내용', copy: '복사', copied: '복사했어요', tryAgain: '다시 시도', stop: '중지', sources: '출처',
  effort: '생각하는 정도', effortOff: '생각 안 함', off: '끔', effortLow: '조금', effortMedium: '보통', effortHigh: '많이', noModel: '모델 선택',

  // the phone: the first minute
  welcome: '어떤 모델과도 대화할 수 있어요', welcomeAbout: '가지고 있는 키로 쓰면 돼요. 안경에 대고 말하면 답이 눈앞에 보여요.', chooseService: '어느 서비스의 키가 있나요?', doesAll: '답변, 받아쓰기, 이미지 생성', doesHear: '답변, 받아쓰기', doesDraw: '답변, 이미지 생성', doesAnswer: '답변',
  oneKeyIsEnough: '키는 하나면 충분해요. OpenAI, Gemini, Groq, Mistral 키로는 받아쓰기도 할 수 있어요.', pasteKey: 'API 키 붙여넣기', checking: '키 확인 중', keyWorks: '키가 잘 작동해요. 모델 {n}개를 쓸 수 있어요.', ready: '준비됐어요', readyAbout: '안경다리나 링을 누른 채로 말하세요. 손을 떼면 보내요.', done: '완료', needVoice: '{name}에서는 받아쓰기를 할 수 없어요. 받아쓰기용 키를 추가하거나, 말하는 대신 글로 써 주세요.', addVoice: '받아쓰기용 키 추가', later: '나중에', whereKeys: '키는 {where}에서 만들 수 있어요. 입력란을 길게 누르면 붙여넣을 수 있어요.',

  // the phone: settings
  services: '서비스', servicesAbout: '키는 이 휴대폰에만 저장되고, 해당 서비스에만 보내요.', add: '추가', key: 'API 키', changeKey: '키 변경', deleteKey: '키 삭제', deleteKeyAsk: '{name} 키를 삭제할까요?', models: '모델', addModel: '이름으로 모델 추가', refresh: '모델 목록 새로고침', search: '검색하거나 모델 이름 입력', use: '“{name}” 사용', noKeys: '키 없음', keySafety: 'Even 앱은 키를 암호화하지 않고 이 휴대폰에 저장해요. 안전한 보관함이 아니니 사용 한도를 정해 둔 키를 쓰세요.',
  ownAddress: '다른 주소', ownAddressAbout: '내 서비스 또는 목록에 없는 서비스', ownAddressNote: '서비스가 알려 준 주소를 https까지 그대로 붙여 넣으세요. 키와 질문이 그곳으로 전송되니 믿을 수 있는 주소만 입력하세요. 키가 필요 없으면 아무 단어나 쓰세요.', talksLike: 'API 형식', checkIt: '확인', badAddress: '주소가 완전하지 않아요. https로 시작해야 해요.', addressSilent: '{name}에 연결할 수 없어요. 주소가 맞나요? 서비스가 웹페이지의 요청(CORS)을 허용해야 해요.', noList: '이 서비스는 모델 목록을 제공하지 않아요. 아래에서 이름으로 추가하세요.',
  pictureOnPhone: '안경이 이 그림을 받지 못했어요. 휴대폰에서 볼 수 있어요.',
  noPictures: '지금은 안경이 그림을 받지 못해요({why}). 안경에서 coding을 닫았다가 다시 여세요.',
  tapSpeaks: '탭으로도 말하기',
  tapSpeaksAbout: '안경에서 길게 누르기가 다른 동작일 때',

  // the prompter
  prompter: '프롬프터', prompterAbout: '대화를 듣고 할 말을 보여 줘요', prompterRuns: '지금 듣고 있어요', prompterNote: '안경이 대화를 듣고 짧은 힌트를 스스로 보여 줘요. 할 말, 숫자, 이름 등이에요. 참고할 내용을 넣어 주세요.', prompterLaw: '켜져 있는 동안 계속 들어요. 상대방에게 알려 주세요. 많은 곳에서 법으로 정해져 있어요. 소리는 음성 서비스로, 글은 모델로 전송돼요.', prompterListens: '듣고 있어요. 힌트는 저절로 나와요.', prompterSent: '지금까지 보낸 음성: {time}', prompterHold: '최근 1분 30초를 기억하고 아무것도 보내지 않아요. 길게 눌렀다 떼면 힌트가 나와요.', withoutMaterial: '자료 없이', material: '자료', sheetName: '이름, 예: “월요일 회의”', sheetHow: '대화 내용', sheetHowHint: '누가 참여하는지, 원하는 것, 도와줄 방법', sheetText: '참고할 내용', sheetTextHint: '여기에 글을 붙여 넣으세요: 메모, 가격, 답변, 대본', loadFile: '파일 불러오기(텍스트, Word)', badFile: '이 파일은 읽을 수 없어요. 글을 붙여 넣으세요.', autoHints: '저절로 힌트 주기', autoHintsAbout: '끄면 길게 누르거나 탭할 때까지 아무것도 보내지 않아요. 그때 최근 1분 30초도 함께 반영돼요.', startOnGlasses: '안경에서 시작', deleteSheet: '자료 삭제',

  voice: '음성 입력', whoWrites: '받아쓰기 서비스', autoVoice: '키가 있는 서비스 중 가장 좋은 것을 써요. 현재: {name}', autoVoiceNone: '아직 없어요. 키를 추가해 주세요', live: '말하는 동안 글자가 보여요', atTheEnd: '말이 끝나면 글자가 보여요', spokenLanguage: '말하는 언어', anyLanguage: '자동 감지', wordsToKnow: '단어 등록', wordsAbout: '정확히 받아써야 할 이름과 용어를 한 줄에 하나씩 써 주세요.', microphone: '마이크', micGlasses: '안경', micPhone: '휴대폰', pause: '탭해서 말할 때, 말을 멈춘 뒤 보내기까지', seconds: '{s}초', tryIt: '테스트해 보기', tryAbout: '탭하고 아무 말이나 한 다음, 다시 탭하세요.', keyFor: '{name} 키',
  tools: '도구', useTools: '도구 사용', toolsAbout: '도움이 될 때 모델이 알아서 써요.', web: '웹 검색', webAbout: '새로운 정보를 찾아요', wiki: 'Wikipedia', wikiAbout: '자료를 찾고 실제 사진도 보여 줘요', weather: '날씨', weatherAbout: '어디든 지금과 앞으로 며칠의 날씨를 알려 줘요', place: '내 위치', placeAbout: '“내 근처” 같은 질문에 써요. 직접 켜기 전에는 꺼져 있어요', pictures: '이미지', picturesAbout: '그림을 그리거나 이미지를 생성해요', memory: '메모리', memoryAbout: '말해 준 내용을 모든 대화에서 기억해요', searchWith: '검색 방법', searchAuto: '모델의 자체 검색이나 아래 서비스의 키를 써요', searchModel: '모델의 자체 검색', askFirst: '변경하기 전에 물어보기', askFirstAbout: '서버의 도구가 읽기 외에 다른 일을 하려고 하면 먼저 안경에서 물어봐요.', forget: '지우기', nothingRemembered: '아직 없어요. “이거 기억해 줘”라고 말해 보세요.',
  painter: '이미지 생성 서비스', painterAuto: '키가 있는 서비스를 써요. 현재: {name}', painterNone: '아직 없어요. 간단한 그림과 사진은 키가 없어도 돼요.', painterModel: '이미지 모델',
  servers: '서버', serversAbout: 'MCP 서버를 쓰면 모델의 도구가 늘어나요.', readyServers: '바로 쓸 수 있는 서버', ownServer: '다른 서버', serverName: '이름', serverAddress: '주소', serverKey: '키(필요한 경우)', viaModel: 'Even 앱에서는 이 페이지가 ‘바로 쓸 수 있는 서버’에만 직접 연결할 수 있어요. 다른 주소에는 모델을 제공하는 서비스가 대신 연결해요. Anthropic, OpenAI, xAI에서만 가능해요. 도구가 무언가를 바꾸기 전에 물어보는 곳은 OpenAI뿐이에요.', viaModelNow: '지금 쓸 수 있어요. 선택한 모델의 서비스: {name}.', viaModelNot: '지금은 쓸 수 없어요. Anthropic, OpenAI, xAI 중 한 곳의 모델을 선택하세요.', deleteServer: '서버 삭제', aboutExa: '웹 검색, 페이지 읽기', aboutTrivago: '호텔과 가격', aboutFerryhopper: '페리와 시간표', aboutDeepwiki: '오픈소스 프로젝트 설명', aboutContext7: '프로그래밍 문서', aboutMslearn: 'Microsoft 기술 문서', aboutHuggingface: 'AI 모델과 데이터',
  instructions: '맞춤 지침', instructionsAbout: '모든 모델이 알아 둘 내용이나 원하는 답변 방식을 써 주세요.', instructionsNone: '없음', phrases: '자주 쓰는 문구', phrasesAbout: '말하지 않고 보낼 수 있는 문구예요. 안경의 ‘소리 없이 입력’에 나와요. 한 줄에 하나씩 써 주세요.', ideas: '다음 질문 추천', ideasAbout: '답변이 끝나면 골라서 물어볼 짧은 질문을 두세 개 보여 줘요.',
  languageAbout: '안경과 이 페이지의 언어예요. 답변은 질문한 언어로 나와요.', likePhone: '휴대폰 설정과 같게', gestures: '제스처', gesturesAbout: '길게 누르기의 동작은 Even 앱에서 정해요. 다른 동작이면 “탭으로도 말하기”를 켜세요.',
  gestureHold: '길게 누르기', gestureHoldDoes: '누른 채로 말하기. 손을 떼면 보내요', gestureTap: '탭', gestureTapDoes: '다른 할 일 보기. 답변 중에는 중지', gestureSwipe: '스와이프', gestureSwipeDoes: '대화를 위아래로 이동', gestureDouble: '두 번 탭', gestureDoubleDoes: '대화 목록으로. 목록에서는 종료', gestureMenu: '탭한 다음 길게 누르기', gestureMenuDoes: '메뉴 열기',
  tilt: '고개를 들거나 숙여 페이지 넘기기', tiltAbout: '실험 기능이에요. 실제 안경에서는 아직 써 본 적이 없으니 웬만하면 꺼 두세요.', privacy: '개인정보 보호', privacyAbout: 'coding에는 서버가 없어요. 말하고 쓴 내용은 선택한 서비스로 이 휴대폰에서 바로 전송돼요. 대화는 이 휴대폰에만 남아요.', deleteAll: '모든 대화 삭제', deleteAllAsk: '대화 {n}개를 모두 완전히 삭제할까요?', version: '버전',

  // what goes wrong
  noNetwork: '인터넷에 연결되어 있지 않아요. 질문은 남아 있어요.', badKey: '{name}에서 키가 거부됐어요.', noCredit: '{name}: 크레딧이 없거나 요청이 너무 많아요.', notFound: '{name}에는 이 모델이 없어요.', refused: '{name}에서 오류가 났어요({code}).', says: '오류 내용: {what}', emptyAnswer: '답변이 비어 있어요.', brokeOff: '답변이 중간에 끊겼어요.', blocked: '이 네트워크에서는 {name} 서비스를 쓸 수 없어요. 다른 서비스나 다른 네트워크를 써 보세요.', noVoiceKey: '아직 받아쓰기를 할 수 있는 서비스가 없어요. 휴대폰의 설정 > 음성 입력에서 키를 추가해 주세요.', noMic: '마이크가 켜지지 않았어요. Even 앱에 마이크를 허용해 주세요.', tooLong: '시간이 너무 오래 걸렸어요.', notKept: '휴대폰에 저장하지 못했어요. 저장 공간이 부족한지 확인해 보세요.', badServer: '서버가 MCP 서버로 응답하지 않았어요.', noPlace: '휴대폰에서 위치를 가져오지 못했어요.', unreachable: '{name}에 연결할 수 없어요.',
};
