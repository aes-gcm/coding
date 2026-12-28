// 日本語.
import type { Words } from './en.ts';
export const ja: Words = {
  // on the glasses
  holdAndSpeak: '押したまま話す', speak: '話してください', letGo: '離すと送信', tapToSend: 'タップで送信', writingDown: '文字にしています', heardNothing: '何も聞き取れませんでした。もう一度お試しください。',
  thinking: '考え中 {s}秒', searching: '検索中：{what}', reading: '{what}を読んでいます', drawing: '描いています', lookingAt: '画像を探しています', usingTool: '{what}を使用', mayUse: '{what}を使いますか？', stopped: '停止しました',
  setUpOnPhone: 'スマホのEvenアプリでcodingを開き、キーを追加してください。', tapAgain: 'タップで再試行',
  newChat: '新しいチャット', chats: 'チャット', model: 'モデル', writeSilently: '声を出さずに入力', picture: '画像', language: '言語', menu: 'メニュー', older: '以前のチャット', noChats: 'チャットはまだありません', back: '戻る',
  nextTitle: '次はどうしますか？', byVoice: '声で入力', allow: '許可', deny: '許可しない', always: '常に許可', onGlasses: 'リングで入力', onPhone: 'スマホで入力', typeOnPhone: 'スマホの入力欄に書いてください。',
  otherWord: '別の候補', finishWord: '続きを補完', space: '確定', erase: '削除', send: '送信', digits: '数字', letters: '単語で入力', spell: '1文字ずつ入力', lookAtPhone: 'スマホを見てください。', or: 'または：{what}',
  takePhoto: '写真を撮る', fromAlbum: 'アルバムから選ぶ', drawSomething: '描いてほしいものを話す', lastPicture: '最後の画像', whatIsThis: 'これは何ですか？',
  automatic: '自動',

  // the phone: chats
  message: 'メッセージ', today: '今日', yesterday: '昨日', lastWeek: '過去7日間', onGlassesNow: 'グラスに表示中', glassesOff: 'グラスが接続されていません', noChatsYet: 'テンプルかリングを押したまま話すか、下に入力してください。',
  settings: '設定', close: '閉じる', deleteChat: 'チャットを削除', deleteChatAsk: '「{name}」を完全に削除しますか？', cancel: 'キャンセル', thoughtFor: '{s}秒考えました', thought: '考えた内容', copy: 'コピー', copied: 'コピーしました', tryAgain: 'やり直す', stop: '停止', sources: '出典',
  effort: '考える深さ', effortOff: '考えない', off: 'オフ', effortLow: '浅め', effortMedium: 'ふつう', effortHigh: '深め', noModel: 'モデルを選択',

  // the phone: the first minute
  welcome: 'どのモデルとも話せます', welcomeAbout: 'お持ちのキーで使えます。グラスに話しかけると、答えが目の前に表示されます。', chooseService: 'どのサービスのキーをお持ちですか？', doesAll: '回答、文字起こし、画像生成', doesHear: '回答、文字起こし', doesDraw: '回答、画像生成', doesAnswer: '回答',
  oneKeyIsEnough: 'キーは1つで十分です。OpenAI、Gemini、Groq、Mistralなら、話した内容の文字起こしもできます。', pasteKey: 'APIキーを貼り付け', checking: 'キーを確認しています', keyWorks: 'キーは有効です。{n}個のモデルを使えます。', ready: '準備ができました', readyAbout: 'テンプルかリングを押したまま話してください。離すと送信されます。', done: '完了', needVoice: '{name}は文字起こしに対応していません。文字起こし用のキーも追加するか、話す代わりに文字で入力してください。', addVoice: '文字起こし用のキーを追加', later: 'あとで', whereKeys: 'キーは{where}で作成できます。入力欄を長押しすると貼り付けられます。',

  // the phone: settings
  services: 'サービス', servicesAbout: 'キーはこのスマホだけに保存され、該当するサービスにだけ送られます。', add: '追加', key: 'APIキー', changeKey: 'キーを変更', deleteKey: 'キーを削除', deleteKeyAsk: '{name}のキーを削除しますか？', models: 'モデル', addModel: '名前を入力してモデルを追加', refresh: 'モデル一覧を更新', search: '検索、またはモデル名を入力', use: '「{name}」を使う', noKeys: 'キー未登録', keySafety: 'Evenアプリはキーを暗号化せずにこのスマホに保存します。安全な保管場所ではないため、利用上限を設定したキーを使ってください。',
  ownAddress: '別のアドレス', ownAddressAbout: '自分のサービス、または一覧にないサービス', ownAddressNote: 'サービスが示すアドレスを https から貼り付けてください。キーと質問はそこへ送られます。信頼できるものだけを入力してください。キーが不要なら、好きな言葉を入力してください。', talksLike: 'API の形式', checkIt: '確認', badAddress: 'アドレスが不完全です。https で始まります。', addressSilent: '{name}に接続できません。アドレスは正しいですか？サービスがウェブページからのリクエスト（CORS）を許可している必要があります。', noList: 'このサービスはモデルの一覧を提供していません。下に名前を入力して追加してください。',
  pictureOnPhone: 'メガネがこの画像を受け取れませんでした。スマホで見られます。',
  noPictures: 'メガネが今は画像を受け取れません（{why}）。メガネで coding を閉じて、もう一度開いてください。',
  tapSpeaks: 'タップでも話す',
  tapSpeaksAbout: '長押しがメガネで別の動作になっている場合に',

  // the prompter
  prompter: 'プロンプター', prompterAbout: '会話を聞いて、話す内容を表示', prompterRuns: '今、聞いています', prompterNote: 'メガネが会話を聞き、短いヒントを自動で表示します。言うべきこと、数字、名前など。参考にする内容を追加してください。', prompterLaw: '使用中はずっと音声を聞いています。相手に伝えてください。多くの場所で法律上必要です。音声は音声サービスへ、文字はモデルへ送られます。', prompterListens: '聞いています。ヒントは自動で出ます。', prompterSent: '送信した音声：{time}', prompterHold: '直前の1分半を覚えていますが、送信はしません。長押しして離すとヒントが出ます。', withoutMaterial: '資料なし', material: '資料', sheetName: '名前（例：月曜の会議）', sheetHow: '会話の内容', sheetHowHint: '参加者、目的、どう助けてほしいか', sheetText: '参考にする内容', sheetTextHint: 'ここにテキストを貼り付け：メモ、価格、回答、台本', loadFile: 'ファイルを読み込む（テキスト、Word）', badFile: 'このファイルは読めません。テキストを貼り付けてください。', autoHints: '自動でヒントを出す', autoHintsAbout: 'オフ：長押しかタップするまで何も送信しません。そのとき直前の1分半も使います。', startOnGlasses: 'メガネで開始', deleteSheet: '資料を削除',

  voice: '音声入力', whoWrites: '文字起こしに使うサービス', autoVoice: 'キーがあるサービスの中で一番よいもの。現在：{name}', autoVoiceNone: 'まだありません。キーを追加してください', live: '話しながら文字を表示', atTheEnd: '話し終わってから文字を表示', spokenLanguage: '話す言語', anyLanguage: '自動で判別', wordsToKnow: '単語登録', wordsAbout: '正しく書いてほしい名前や用語を、1行に1つずつ入力します。', microphone: 'マイク', micGlasses: 'グラス', micPhone: 'スマホ', pause: 'タップで話すとき、黙ってから送信するまで', seconds: '{s}秒', tryIt: '試してみる', tryAbout: 'タップして何か話し、もう一度タップします。', keyFor: '{name}のキー',
  tools: 'ツール', useTools: 'ツールを使う', toolsAbout: '役に立つときに、モデルが自分で使います。', web: 'ウェブ検索', webAbout: '新しい情報を調べます', wiki: 'Wikipedia', wikiAbout: '調べものをして、実際の写真も表示します', weather: '天気', weatherAbout: '各地の今と数日先までの天気を調べます', place: '現在地', placeAbout: '「近くの店」のような質問に使います。初期設定はオフです', pictures: '画像', picturesAbout: '絵を描いたり、画像を生成したりします', memory: 'メモリ', memoryAbout: '伝えたことを覚えて、どのチャットでも使います', searchWith: '検索方法', searchAuto: 'モデル自身の検索か、下のサービスのキーを使います', searchModel: 'モデル自身の検索', askFirst: '変更の前に確認', askFirstAbout: 'サーバーのツールが読み取り以外のことをするときは、先にグラスで確認します。', forget: '削除', nothingRemembered: 'まだ何もありません。「覚えておいて」と話しかけてください。',
  painter: '画像生成に使うサービス', painterAuto: 'キーがあるサービスを使います。現在：{name}', painterNone: 'まだありません。簡単な絵や写真はキーがなくても使えます。', painterModel: '画像生成モデル',
  servers: 'サーバー', serversAbout: 'MCPサーバーを使うと、モデルのツールが増えます。', readyServers: 'すぐに使えるサーバー', ownServer: '別のサーバー', serverName: '名前', serverAddress: 'アドレス', serverKey: 'キー（必要な場合）', viaModel: 'Evenアプリの制限で、このページから直接つなげるのは「すぐに使えるサーバー」だけです。ほかのアドレスには、モデルのサービスが代わりに接続します。対応しているのはAnthropic、OpenAI、xAIだけです。ツールが何かを変更する前に確認するのは、OpenAIだけです。', viaModelNow: '今は使えます。選んだモデルは{name}のものです。', viaModelNot: '今は使えません。Anthropic、OpenAI、xAIのモデルを選んでください。', deleteServer: 'サーバーを削除', aboutExa: 'ウェブ検索、ページの読み取り', aboutTrivago: 'ホテルと料金', aboutFerryhopper: 'フェリーと時刻表', aboutDeepwiki: 'オープンソースの解説', aboutContext7: 'プログラミングの資料', aboutMslearn: 'Microsoftの技術資料', aboutHuggingface: 'AIのモデルとデータ',
  instructions: 'カスタム指示', instructionsAbout: 'どのモデルにも知っておいてほしいことや、答え方の希望を書きます。', instructionsNone: 'なし', phrases: '定型文', phrasesAbout: '声を出さずに送れる文です。グラスの「声を出さずに入力」に表示されます。1行に1つずつ入力します。', ideas: '次の質問を提案', ideasAbout: '回答のあとに、短い質問の候補を2、3個表示します。',
  languageAbout: 'グラスとこのページの言語です。回答は質問した言語で返ってきます。', likePhone: 'スマホと同じ', gestures: 'ジェスチャー', gesturesAbout: '長押しの動作は Even アプリで決まります。別の動作になっている場合は「タップでも話す」をオンにしてください。',
  gestureHold: '長押し', gestureHoldDoes: '押したまま話す。離すと送信', gestureTap: 'タップ', gestureTapDoes: 'ほかの操作を表示。回答中は停止', gestureSwipe: 'スワイプ', gestureSwipeDoes: 'チャットを上下に移動', gestureDouble: 'ダブルタップ', gestureDoubleDoes: 'チャット一覧に戻る。そこでは終了', gestureMenu: 'タップしてから長押し', gestureMenuDoes: 'メニューを開く',
  tilt: '顔の上げ下げでページをめくる', tiltAbout: '実験中の機能で、実際のグラスではまだ試していません。ふだんはオフをおすすめします。', privacy: 'プライバシー', privacyAbout: 'codingにはサーバーがありません。話した内容や書いた内容は、選んだサービスへこのスマホから直接送られます。チャットはこのスマホにだけ保存されます。', deleteAll: 'すべてのチャットを削除', deleteAllAsk: 'チャット{n}件をすべて完全に削除しますか？', version: 'バージョン',

  // what goes wrong
  noNetwork: '接続がありません。質問は残っています。', badKey: '{name}がキーを受け付けませんでした。', noCredit: '{name}：残高がないか、リクエストが多すぎます。', notFound: '{name}にこのモデルはありません。', refused: '{name}がエラー{code}を返しました。', says: '詳細：{what}', emptyAnswer: '回答が空でした。', brokeOff: '回答が途中で切れました。', blocked: 'このネットワークでは{name}を使えません。別のサービスか、別のネットワークを選んでください。', noVoiceKey: '文字起こしができるサービスがまだありません。スマホの「設定」の「音声入力」でキーを追加してください。', noMic: 'マイクが起動しませんでした。Evenアプリにマイクの使用を許可してください。', tooLong: '時間がかかりすぎました。', notKept: 'スマホに保存できませんでした。空き容量を確認してください。', badServer: 'サーバーからMCPサーバーとしての応答がありませんでした。', noPlace: 'スマホから現在地を取得できませんでした。', unreachable: '{name}に接続できません。',
};
