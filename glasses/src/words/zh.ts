// 中文.
import type { Words } from './en.ts';
export const zh: Words = {
  // on the glasses
  holdAndSpeak: '按住说话', speak: '请说话', letGo: '松开发送', tapToSend: '轻点发送', writingDown: '正在转成文字', heardNothing: '没有听到声音。请再试一次。',
  thinking: '思考中 {s} 秒', searching: '正在搜索：{what}', reading: '正在阅读 {what}', drawing: '正在画图', lookingAt: '正在找图片', usingTool: '使用 {what}', mayUse: '要使用 {what} 吗？', stopped: '已停止',
  setUpOnPhone: '请在手机的 Even App 里打开 coding，添加一个密钥。', tapAgain: '轻点重试',
  newChat: '新对话', chats: '对话', model: '模型', writeSilently: '无声输入', picture: '图片', language: '语言', menu: '菜单', older: '更早的对话', noChats: '还没有对话', back: '返回',
  nextTitle: '接下来做什么？', byVoice: '语音提问', allow: '允许', deny: '不允许', always: '始终允许', onGlasses: '用戒指输入', onPhone: '用手机输入', typeOnPhone: '请在手机的输入框里打字。',
  otherWord: '换一个词', finishWord: '补全词语', space: '确认', erase: '删除', send: '发送', digits: '数字', letters: '按词输入', spell: '逐个字母输入', lookAtPhone: '请看手机。', or: '或：{what}',
  takePhoto: '拍照', fromAlbum: '从相册选择', drawSomething: '说出想画的内容', lastPicture: '最近一张图片', whatIsThis: '这是什么？',
  automatic: '自动',

  // the phone: chats
  message: '输入消息', today: '今天', yesterday: '昨天', lastWeek: '过去 7 天', onGlassesNow: '眼镜当前画面', glassesOff: '眼镜未连接', noChatsYet: '按住镜腿或戒指说话，也可以在下方打字。',
  settings: '设置', close: '关闭', deleteChat: '删除对话', deleteChatAsk: '永久删除“{name}”？', cancel: '取消', thoughtFor: '思考了 {s} 秒', thought: '思考过程', copy: '复制', copied: '已复制', tryAgain: '重试', stop: '停止', sources: '来源',
  effort: '思考程度', effortOff: '不思考', off: '关闭', effortLow: '较少', effortMedium: '中等', effortHigh: '较多', noModel: '选择模型',

  // the phone: the first minute
  welcome: '和任意模型对话', welcomeAbout: '用你自己的密钥。对着眼镜说话，答案就显示在眼前。', chooseService: '你有哪家的密钥？', doesAll: '回答问题、语音转文字、生成图片', doesHear: '回答问题、语音转文字', doesDraw: '回答问题、生成图片', doesAnswer: '回答问题',
  oneKeyIsEnough: '一个密钥就够了。OpenAI、Gemini、Groq 和 Mistral 还能把你说的话转成文字。', pasteKey: '粘贴 API 密钥', checking: '正在检查密钥', keyWorks: '密钥可用，共 {n} 个模型。', ready: '准备好了', readyAbout: '按住镜腿或戒指说话，松开就会发送。', done: '完成', needVoice: '{name} 不能把语音转成文字。可以再添加一个能转文字的密钥，或者改用打字。', addVoice: '添加语音转文字的密钥', later: '以后再说', whereKeys: '密钥在 {where} 创建。长按输入框即可粘贴。',

  // the phone: settings
  services: '服务', servicesAbout: '密钥只留在这部手机上，也只会发给它所属的服务。', add: '添加', key: 'API 密钥', changeKey: '更换密钥', deleteKey: '删除密钥', deleteKeyAsk: '删除 {name} 的密钥？', models: '模型', addModel: '输入名称添加模型', refresh: '重新获取模型列表', search: '搜索，或输入模型名称', use: '使用“{name}”', noKeys: '还没有密钥', keySafety: 'Even App 会把密钥以明文存在这部手机上，不算安全。请使用设了限额的密钥。',
  ownAddress: '其他地址', ownAddressAbout: '自己的服务，或列表中没有的服务', ownAddressNote: '按服务提供的样子粘贴地址，包括 https。你的密钥和问题会发送到那里，请只填写你信任的地址。如果不需要密钥，随便写一个词即可。', talksLike: '接口类型', checkIt: '检查', badAddress: '地址不完整，应以 https 开头。', addressSilent: '无法连接 {name}。地址正确吗？该服务必须允许网页请求（CORS）。', noList: '该服务不提供模型列表。请在下方输入名称添加模型。',
  pictureOnPhone: '眼镜没有接收这张图片。可在手机上查看。',
  noPictures: '眼镜目前无法接收图片（{why}）。请在眼镜上关闭 coding 再重新打开。',
  tapSpeaks: '轻点也可说话',
  tapSpeaksAbout: '适用于长按在眼镜上另有用途时',

  // the prompter
  prompter: '提词', prompterAbout: '聆听对话并提示该说什么', prompterRuns: '正在聆听', prompterNote: '眼镜会聆听对话，并自动显示简短提示：该说的话、数字或人名。请添加可供参考的内容。', prompterLaw: '开启期间会一直聆听。请告知对方：许多地方的法律有此要求。声音会发送到你的语音服务，文字会发送到你的模型。', prompterListens: '正在聆听，提示会自动出现。', prompterSent: '已发送语音：{time}', prompterHold: '我记住最近一分半钟，但不发送。长按后松开即可获得提示。', withoutMaterial: '不用资料', material: '资料', sheetName: '名称，例如“周一会议”', sheetHow: '对话内容', sheetHowHint: '谁参加、你想要什么、应如何帮助', sheetText: '参考内容', sheetTextHint: '在此粘贴文本：笔记、价格、答案、讲稿', loadFile: '载入文件（文本、Word）', badFile: '无法读取此文件，请粘贴其文本。', autoHints: '自动提示', autoHintsAbout: '关闭时：在你长按或轻点之前不发送任何内容，届时会一并参考最近一分半钟的对话。', startOnGlasses: '在眼镜上开始', deleteSheet: '删除资料',

  voice: '语音输入', whoWrites: '语音转文字服务', autoVoice: '从你有密钥的服务里选最好的。当前：{name}', autoVoiceNone: '还没有可用的服务，请添加密钥', live: '边说边显示文字', atTheEnd: '说完后显示文字', spokenLanguage: '你说的语言', anyLanguage: '自动识别', wordsToKnow: '专用词汇', wordsAbout: '希望它写对的名字和术语，每行一个。', microphone: '麦克风', micGlasses: '眼镜', micPhone: '手机', pause: '轻点说话时，停顿多久后发送', seconds: '{s} 秒', tryIt: '试一试', tryAbout: '轻点，说句话，再轻点一次。', keyFor: '{name} 的密钥',
  tools: '工具', useTools: '使用工具', toolsAbout: '模型会在需要时自己使用。', web: '联网搜索', webAbout: '查找最新信息', wiki: 'Wikipedia', wikiAbout: '查资料，还能显示真实照片', weather: '天气', weatherAbout: '任何地方现在和未来几天的天气', place: '我的位置', placeAbout: '用于“附近”这类问题，默认关闭', pictures: '图片', picturesAbout: '画简图，也能生成图片', memory: '记忆', memoryAbout: '记住你告诉它的事，所有对话通用', searchWith: '搜索方式', searchAuto: '用模型自带的搜索，或下面填了密钥的服务', searchModel: '模型自带的搜索', askFirst: '更改内容前先询问', askFirstAbout: '服务器的工具要做读取以外的事时，会先在眼镜上问你。', forget: '忘记', nothingRemembered: '还没有内容。可以说“记住……”。',
  painter: '图片生成服务', painterAuto: '使用你有密钥的服务。当前：{name}', painterNone: '还没有可用的服务。画简图和找照片不需要密钥。', painterModel: '图片模型',
  servers: '服务器', serversAbout: 'MCP 服务器能给模型更多工具。', readyServers: '可直接使用', ownServer: '其他服务器', serverName: '名称', serverAddress: '地址', serverKey: '密钥（如果需要）', viaModel: 'Even App 只允许这个页面直接连接“可直接使用”里的服务器。其他地址由模型所属的服务代为连接，只有 Anthropic、OpenAI 和 xAI 支持。工具更改内容之前，只有 OpenAI 会先问你。', viaModelNow: '现在可用：所选模型来自 {name}。', viaModelNot: '现在不可用：请选择 Anthropic、OpenAI 或 xAI 的模型。', deleteServer: '删除服务器', aboutExa: '搜索网络，阅读网页', aboutTrivago: '酒店和价格', aboutFerryhopper: '渡轮和时刻表', aboutDeepwiki: '讲解开源项目', aboutContext7: '编程文档', aboutMslearn: 'Microsoft 的文档', aboutHuggingface: 'AI 模型和数据',
  instructions: '自定义指令', instructionsAbout: '希望每个模型都知道的事，或希望它怎样回答。', instructionsNone: '无', phrases: '常用语', phrasesAbout: '不用开口就能发送，在眼镜的“无声输入”里选择。每行一句。', ideas: '推荐接下来的问题', ideasAbout: '回答之后，给出两三个简短的问题供你选择。',
  languageAbout: '用于眼镜和这个页面。你用什么语言提问，就用什么语言回答。', likePhone: '跟随手机', gestures: '手势', gesturesAbout: '长按的作用由 Even 应用决定。如果另有用途，请打开“轻点也可说话”。',
  gestureHold: '按住', gestureHoldDoes: '说话，松开就会发送', gestureTap: '轻点', gestureTapDoes: '查看其他操作。回答时：停止', gestureSwipe: '滑动', gestureSwipeDoes: '上下浏览对话', gestureDouble: '轻点两下', gestureDoubleDoes: '返回对话列表。再次：退出', gestureMenu: '轻点后按住', gestureMenuDoes: '打开菜单',
  tilt: '抬头低头翻页', tiltAbout: '实验功能，还没有在真正的眼镜上试过。一般建议关闭。', privacy: '隐私', privacyAbout: 'coding 没有服务器。你说的和写的内容会从这部手机直接发给你选择的服务。对话只留在这部手机上。', deleteAll: '删除所有对话', deleteAllAsk: '永久删除全部 {n} 个对话？', version: '版本',

  // what goes wrong
  noNetwork: '没有网络连接。你的问题已保留。', badKey: '{name} 不接受这个密钥。', noCredit: '{name}：额度用完了，或者请求太多。', notFound: '{name} 没有这个模型。', refused: '{name} 返回错误 {code}。', says: '返回信息：{what}', emptyAnswer: '回答是空的。', brokeOff: '回答中断了。', blocked: '当前网络用不了 {name}。请换一个服务，或换一个网络。', noVoiceKey: '还没有能把语音转成文字的服务。请在手机上添加密钥：设置 > 语音输入。', noMic: '麦克风没有启动。请允许 Even App 使用麦克风。', tooLong: '等待时间太长。', notKept: '手机没能保存。是不是存储空间满了？', badServer: '这个服务器的回应不符合 MCP 协议。', noPlace: '手机没有提供你的位置。', unreachable: '无法连接 {name}。',
};
