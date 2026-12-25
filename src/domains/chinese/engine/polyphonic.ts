/**
 * polyphonic — a curated contextual-reading override for Chinese 多音字
 * (polyphonic characters), layered on top of pinyin-pro's per-character
 * output in {@link getPinyin}.
 *
 * WHY THIS EXISTS
 * pinyin-pro segments a sentence and picks a reading per word, which already
 * resolves the COMMON polyphonic cases (银行→háng, 重生→chóng, 长久→cháng).
 * The data below corrects only the residue it gets wrong on the glyphs the
 * overlay annotates.
 *
 * SCOPE — DELIBERATELY TRIMMED TO THE SAFE SUBSET
 * The full rule set (ported from vrwarp/ruby-font-creator, which bakes the
 * same data into an OpenType `calt` GSUB table because a font cannot run a
 * segmenter at render time) was audited against pinyin-pro word by word. Two
 * findings shaped this trim:
 *
 *  1. pinyin-pro already reads the common Simplified polyphones correctly
 *     (地 0/28, 长 0/9, 倒 0/6, 兴 0/5, …). Overriding those is pure
 *     redundancy — it only adds collision risk — so they are DROPPED.
 *  2. Context-word matching mis-fires when a trigger is a substring of a
 *     different word: 和了→hú would fire on 温[和了], 好學→hào on 好[学校],
 *     调和→tiáo on 强[调和]谐, 教书→jiāo on 宗[教书]籍. The high-frequency,
 *     high-collision characters (得 着/著 地 长/長 还/還 好 为/為 和 差 教 …)
 *     are therefore DROPPED even where pinyin-pro errs, because a wrong
 *     override on running text is worse than a wrong reading on a rare word.
 *
 * What remains is the SAFE, HIGH-VALUE set: distinctive words pinyin-pro
 * genuinely mis-reads, where the trigger is not a plausible substring of a
 * common word. These cluster in two groups:
 *  - Traditional forms (樂, 傳, 難, 應, 創, 惡, 覺, 擔, 夾衣, 行, 重, 參/差 in
 *    參差) — pinyin-pro's phrase dictionary is Simplified-centric and misses
 *    these wholesale; and
 *  - a few rare/domain Simplified words it lacks (圣乐, 诗乐, 行传, 受难,
 *    圣都, 受创, 恶恶).
 *
 * Each entry's `words` list is pruned to ONLY the triggers pinyin-pro
 * actually gets wrong, so nothing here is redundant. (pinyin-pro mis-reads
 * non-polyphonic Traditional too; the content processor addresses that
 * wholesale by computing readings on the Simplified source — see
 * getPinyinSourceText in TraditionalConverter — which is outside this
 * override. The Traditional entries here apply to readings computed directly
 * on Traditional text, i.e. getNodeReadings without a pinyinSourceText.)
 */

interface PolyphonicAlternate {
  /** The reading to force, in tone-symbol form (matches pinyin-pro `toneType: 'symbol'`). */
  reading: string;
  /** Context words that select this reading; each contains the entry's character. */
  words: string[];
  /**
   * Longer phrases in which a trigger occurs only by straddling two other
   * words (进[行传]播). The longest match wins, so these cancel the override
   * and pinyin-pro's own reading stands. Each contains the entry's character
   * exactly once, at the position being protected.
   */
  except?: string[];
}

export interface PolyphonicEntry {
  /** The polyphonic character. */
  char: string;
  /** Its default reading (documentation/validation only — never forced). */
  base: string;
  alternates: PolyphonicAlternate[];
}

/**
 * The trimmed, safe override set (see file header). Every `words` entry is a
 * trigger pinyin-pro reads wrong and that is distinctive enough not to be a
 * substring of a common word with a different reading.
 */
export const POLYPHONIC_ENTRIES: readonly PolyphonicEntry[] = [
  // --- Rare / domain Simplified words pinyin-pro's dictionary lacks ---
  { char: '乐', base: 'lè', alternates: [{ reading: 'yuè', words: ['圣乐', '诗乐'] }] },
  { char: '传', base: 'chuán', alternates: [{ reading: 'zhuàn', words: ['行传'], except: ['进行传', '流行传', '举行传', '旅行传', '银行传', '行传播', '行传输', '行传统', '行传递', '行传送', '行传教', '行传染', '行传达', '行传承', '行传授', '行传唤', '行传说'] }] },
  { char: '难', base: 'nán', alternates: [{ reading: 'nàn', words: ['受难'], except: ['感受难', '接受难', '忍受难', '承受难', '享受难', '受难以', '受难度', '受难题'] }] },
  { char: '都', base: 'dōu', alternates: [{ reading: 'dū', words: ['圣都'], except: ['大圣都'] }] },
  { char: '创', base: 'chuàng', alternates: [{ reading: 'chuāng', words: ['受创'], except: ['享受创', '感受创', '接受创', '受创新', '受创作', '受创造', '受创意', '受创业', '受创建'] }] },
  { char: '恶', base: 'è', alternates: [{ reading: 'wù', words: ['恶恶'] }] },
  // 朝 is script-neutral; pinyin-pro mis-reads these literary words in both.
  { char: '朝', base: 'cháo', alternates: [{ reading: 'zhāo', words: ['朝露'] }] },

  // --- Traditional forms (pinyin-pro's phrase dictionary is Simplified-centric) ---
  { char: '樂', base: 'lè', alternates: [{ reading: 'yuè', words: ['音樂', '聖樂', '樂器', '詩樂'] }] },
  { char: '傳', base: 'chuán', alternates: [{ reading: 'zhuàn', words: ['行傳'], except: ['進行傳', '流行傳', '舉行傳', '旅行傳', '銀行傳', '行傳播', '行傳輸', '行傳統', '行傳遞', '行傳送', '行傳教', '行傳染', '行傳達', '行傳承', '行傳授', '行傳喚', '行傳說'] }] },
  { char: '難', base: 'nán', alternates: [{ reading: 'nàn', words: ['患難', '苦難', '受難', '災難', '難民', '遇難'], except: ['感受難', '接受難', '忍受難', '承受難', '享受難', '受難以', '受難度', '受難題', '困難民', '艱難民'] }] },
  { char: '應', base: 'yīng', alternates: [{ reading: 'yìng', words: ['回應', '應驗', '響應', '感應'] }] },
  { char: '創', base: 'chuàng', alternates: [{ reading: 'chuāng', words: ['創傷', '受創'], except: ['享受創', '感受創', '接受創', '受創新', '受創作', '受創造', '受創意', '受創業', '受創建'] }] },
  { char: '惡', base: 'è', alternates: [{ reading: 'wù', words: ['厭惡', '可惡', '惡惡'] }] },
  { char: '覺', base: 'jué', alternates: [{ reading: 'jiào', words: ['睡覺'] }] },
  { char: '擔', base: 'dān', alternates: [{ reading: 'dàn', words: ['重擔'], except: ['重擔心', '重擔憂', '重擔任', '重擔當', '重擔保'] }] },
  { char: '夾', base: 'jiā', alternates: [{ reading: 'jiá', words: ['夾衣'] }] },
  { char: '行', base: 'xíng', alternates: [{ reading: 'háng', words: ['銀行', '行業', '內行'], except: ['旅行業', '進行業', '執行業', '流行業', '國內行', '境內行', '室內行', '市內行', '體內行', '校內行', '車內行', '城內行', '島內行', '內行走', '內行駛', '內行程', '內行動', '內行車', '內行為'] }] },
  { char: '重', base: 'zhòng', alternates: [{ reading: 'chóng', words: ['重來', '重複', '重疊'], except: ['嚴重來', '沉重來', '沈重來', '重來自', '重複雜'] }] },
  // 參差 (cēncī): the Traditional pair pinyin-pro misses; Simplified 参差 it handles.
  { char: '參', base: 'shēn', alternates: [{ reading: 'cēn', words: ['參差'] }] },
  { char: '差', base: 'chà', alternates: [{ reading: 'cī', words: ['參差'] }] },

  // 一行 as a travelling party, and 应 "at the request of".
  {
    char: '行',
    base: 'xíng',
    alternates: [{
      reading: 'xíng',
      words: ['一行二人', '一行两人', '一行兩人', '一行三人', '一行四人', '一行五人', '一行六人', '一行七人', '一行八人'],
    }],
  },
  {
    char: '应',
    base: 'yìng',
    alternates: [{
      reading: 'yīng',
      words: ['应他的要求', '应她的要求', '应对方要求', '应读者要求', '应观众要求', '应客户要求'],
    }],
  },
  // 著 also writes Simplified 着; the verb senses pinyin-pro reads as zhù.
  {
    char: '著',
    base: 'zhù',
    alternates: [
      { reading: 'zháo', words: ['著急', '著火', '著涼', '著迷', '睡著', '找不著', '用不著'] },
      {
        reading: 'zhuó',
        words: ['著手', '著想', '著重', '著陸', '著落', '著實', '著眼', '衣著', '執著', '沉著', '附著'],
      },
    ],
  },
  // --- Everyday words pinyin-pro leaves on the character's default reading ---
  // Triggers were checked against every CC-CEDICT headword containing them;
  // `except` lists the running-text collisions a headword list cannot show.
  {
    char: '发',
    base: 'fā',
    alternates: [{
      reading: 'fà',
      words: [
        '黑发', '发丝', '发夹', '发梢', '发簪', '剃发', '金发碧眼', '金发女', '金发男', '一头金发',
        '红发女', '红发男', '一头红发', '理发店', '理发馆', '去理发', '染发剂', '洗发水', '洗发露',
        '护发素', '一头秀发', '的秀发', '披头散发', '千钧一发',
      ],
      except: [
        '黑发亮', '黑发光', '黑发霉', '黑发臭', '黑发紫', '黑发出', '黑发现', '黑发生',
      ],
    }],
  },
  {
    char: '传',
    base: 'chuán',
    alternates: [{
      reading: 'zhuàn',
      words: [
        '水浒传', '名人传',
      ],
    }],
  },
  {
    char: '傳',
    base: 'chuán',
    alternates: [{
      reading: 'zhuàn',
      words: [
        '水滸傳', '名人傳',
      ],
    }],
  },
  {
    char: '分',
    base: 'fēn',
    alternates: [{
      reading: 'fèn',
      words: [
        '知识分子', '积极分子', '犯罪分子', '恐怖分子', '不法分子', '极端分子', '武装分子', '反动分子',
        '福分',
      ],
      except: [
        '福分享', '福分开', '福分给',
      ],
    }],
  },
  {
    char: '分',
    base: 'fēn',
    alternates: [{
      reading: 'fèn',
      words: [
        '知識分子', '積極分子', '極端分子', '武裝分子', '反動分子',
      ],
    }],
  },
  {
    char: '空',
    base: 'kōng',
    alternates: [{
      reading: 'kòng',
      words: [
        '有空吗', '有空来', '有空再', '有空就', '有空的话', '有空去', '有空时', '闲空', '空暇',
      ],
    }],
  },
  {
    char: '空',
    base: 'kōng',
    alternates: [{
      reading: 'kòng',
      words: [
        '有空嗎', '有空來', '有空的話', '有空時', '閒空',
      ],
    }],
  },
  {
    char: '假',
    base: 'jiǎ',
    alternates: [{
      reading: 'jià',
      words: [
        '假日', '假条', '年假', '婚假', '销假', '准假',
      ],
      except: [
        '假日本', '假日军', '假日伪', '年假如', '年假装', '年假设', '年假冒', '年假使', '婚假如', '婚假装',
        '婚假设', '销假货', '销假冒', '销假药', '销假酒', '销假烟', '标准假',
      ],
    }],
  },
  {
    char: '假',
    base: 'jiǎ',
    alternates: [{
      reading: 'jià',
      words: [
        '假條', '銷假',
      ],
      except: [
        '銷假貨', '銷假冒', '銷假藥', '銷假酒', '銷假煙',
      ],
    }],
  },
  {
    char: '中',
    base: 'zhōng',
    alternates: [{
      reading: 'zhòng',
      words: [
        '中暑', '射中', '中箭', '选中', '中邪',
      ],
      except: [
        '中暑假', '中暑期', '中暑热', '注射中', '发射中', '照射中',  '投射中', '辐射中', '反射中', '折射中', '射中国',
        '空中箭', '手中箭', '其中箭', '大选中', '当选中', '竞选中', '评选中', '挑选中', '选中国', '选中文',
        '选中学', '中邪恶', '中邪念', '中邪教', '中邪灵',
      ],
    }],
  },
  {
    char: '中',
    base: 'zhōng',
    alternates: [{
      reading: 'zhòng',
      words: [
        '選中',
      ],
      except: [
        '大選中', '當選中', '競選中', '評選中', '挑選中', '選中國', '選中文', '選中學',
      ],
    }],
  },
  {
    char: '倒',
    base: 'dǎo',
    alternates: [{
      reading: 'dào',
      words: [
        '倒影', '倒茶', '倒立', '倒退', '倒酒', '倒计时', '倒垃圾', '倒叙', '倒挂', '倒是', '倒水', '倒也',
        '倒不如', '反倒',
      ],
      except: [
        '倒水中', '倒水里', '倒水面', '摔倒是', '晕倒是', '跌倒是', '打倒是', '推倒是', '病倒是', '倒是非',
        '摔倒也', '晕倒也', '跌倒也', '打倒也', '推倒也', '病倒也', '摔倒不如', '打倒不如', '相反倒',
      ],
    }],
  },
  {
    char: '倒',
    base: 'dǎo',
    alternates: [{
      reading: 'dào',
      words: [
        '倒計時', '倒敘', '倒掛',
      ],
    }],
  },
  {
    char: '乐',
    base: 'lè',
    alternates: [{
      reading: 'yuè',
      words: [
        '乐评', '乐手', '乐毅', '乐声', '仙乐', '乐官',
      ],
      except: [
        '快乐手', '欢乐声', '快乐声', '娱乐声', '快乐评',
      ],
    }],
  },
  {
    char: '樂',
    base: 'lè',
    alternates: [{
      reading: 'yuè',
      words: [
        '樂評', '樂手', '樂毅', '樂聲', '仙樂', '樂官',
      ],
      except: [
        '快樂手', '歡樂聲', '快樂聲', '娛樂聲', '快樂評',
      ],
    }],
  },
  {
    char: '都',
    base: 'dōu',
    alternates: [{
      reading: 'dū',
      words: [
        '京都', '古都', '魔都', '丰都',
      ],
      except: [
        '北京都', '南京都', '进京都', '蒙古都', '自古都', '考古都', '恶魔都', '妖魔都', '病魔都', '邪魔都',
        '群魔都', '魔都是',
      ],
    }],
  },
  {
    char: '都',
    base: 'dōu',
    alternates: [{
      reading: 'dū',
      words: [
        '豐都',
      ],
    }],
  },
  {
    char: '差',
    base: 'chà',
    alternates: [{
      reading: 'chāi',
      words: [
        '差派', '差人去', '差人来', '差人到',
      ],
    }],
  },
  {
    char: '差',
    base: 'chà',
    alternates: [{
      reading: 'chāi',
      words: [
        '差人來',
      ],
    }],
  },
  {
    char: '数',
    base: 'shù',
    alternates: [{
      reading: 'shǔ',
      words: [
        '数一数', '数星星', '数钱', '数羊', '数了数', '数不尽', '细数',
      ],
      except: [
        '多数钱', '少数钱', '系数钱',
      ],
    }],
  },
  {
    char: '數',
    base: 'shù',
    alternates: [{
      reading: 'shǔ',
      words: [
        '數一數', '數星星', '數錢', '數羊', '數了數', '數不盡', '細數',
      ],
      except: [
        '多數錢', '少數錢', '係數錢',
      ],
    }],
  },
  {
    char: '数',
    base: 'shù',
    alternates: [{
      reading: 'shuò',
      words: [
        '数见不鲜',
      ],
    }],
  },
  {
    char: '數',
    base: 'shù',
    alternates: [{
      reading: 'shuò',
      words: [
        '數見不鮮',
      ],
    }],
  },
  {
    char: '重',
    base: 'zhòng',
    alternates: [{
      reading: 'chóng',
      words: [
        '重写', '重做', '重组', '重振', '重拾', '重获', '重塑', '重燃', '重归', '重聚', '重开', '重回',
        '重置', '重造', '重洋',
      ],
      except: [
        '着重写', '注重写', '侧重写', '注重做', '着重做', '注重塑', '着重塑', '注重组', '注重开', '着重开',
        '注重回', '严重组', '严重开', '严重造', '隆重开', '尊重组',
      ],
    }],
  },
  {
    char: '重',
    base: 'zhòng',
    alternates: [{
      reading: 'chóng',
      words: [
        '重寫', '重組', '重獲', '重歸', '重開',
      ],
      except: [
        '著重寫', '注重寫', '側重寫', '注重組', '注重開', '著重開', '嚴重組', '嚴重開', '隆重開', '尊重組',
      ],
    }],
  },
  {
    char: '种',
    base: 'zhǒng',
    alternates: [{
      reading: 'zhòng',
      words: [
        '种植', '种花', '种田', '种下', '种痘', '种庄稼', '种葡萄', '抢种', '种粮',
      ],
      except: [
        '种植物', '种植被', '种下场', '种下流',  '品种下', '物种下', '品种植', '物种植', '种下降', '种花样', '种花招', '种田地', '一种花', '这种花', '那种花',
        '各种花', '几种花', '两种花', '三种花', '四种花', '多种花', '何种花', '某种花', '数种花', '每种花',
        '一种田', '这种田', '那种田', '各种田', '几种田', '两种田', '三种田', '四种田', '多种田', '何种田',
        '某种田', '数种田', '每种田', '一种下', '这种下', '那种下', '各种下', '几种下', '两种下', '三种下',
        '四种下', '多种下', '何种下', '某种下', '数种下', '每种下', '一种庄稼', '这种庄稼', '那种庄稼',
        '各种庄稼', '几种庄稼', '两种庄稼', '三种庄稼', '四种庄稼', '多种庄稼', '何种庄稼', '某种庄稼',
        '数种庄稼', '每种庄稼', '一种葡萄', '这种葡萄', '那种葡萄', '各种葡萄', '几种葡萄', '两种葡萄',
        '三种葡萄', '四种葡萄', '多种葡萄', '何种葡萄', '某种葡萄', '数种葡萄', '每种葡萄', '一种粮',
        '这种粮', '那种粮', '各种粮', '几种粮', '两种粮', '三种粮', '四种粮', '多种粮', '何种粮', '某种粮',
        '数种粮', '每种粮',
      ],
    }],
  },
  {
    char: '種',
    base: 'zhǒng',
    alternates: [{
      reading: 'zhòng',
      words: [
        '種植', '種花', '種田', '種下', '種痘', '種莊稼', '種葡萄', '搶種', '種糧',
      ],
      except: [
        '種植物', '種植被', '種下場', '種下流',  '品種下', '物種下', '品種植', '物種植', '種下降', '種花樣', '種花招', '種田地', '一種花', '這種花', '那種花',
        '各種花', '幾種花', '兩種花', '三種花', '四種花', '多種花', '何種花', '某種花', '數種花', '每種花',
        '一種田', '這種田', '那種田', '各種田', '幾種田', '兩種田', '三種田', '四種田', '多種田', '何種田',
        '某種田', '數種田', '每種田', '一種下', '這種下', '那種下', '各種下', '幾種下', '兩種下', '三種下',
        '四種下', '多種下', '何種下', '某種下', '數種下', '每種下', '一種莊稼', '這種莊稼', '那種莊稼',
        '各種莊稼', '幾種莊稼', '兩種莊稼', '三種莊稼', '四種莊稼', '多種莊稼', '何種莊稼', '某種莊稼',
        '數種莊稼', '每種莊稼', '一種葡萄', '這種葡萄', '那種葡萄', '各種葡萄', '幾種葡萄', '兩種葡萄',
        '三種葡萄', '四種葡萄', '多種葡萄', '何種葡萄', '某種葡萄', '數種葡萄', '每種葡萄', '一種糧',
        '這種糧', '那種糧', '各種糧', '幾種糧', '兩種糧', '三種糧', '四種糧', '多種糧', '何種糧', '某種糧',
        '數種糧', '每種糧',
      ],
    }],
  },
  {
    char: '转',
    base: 'zhuǎn',
    alternates: [{
      reading: 'zhuàn',
      words: [
        '打转', '转了一圈',
      ],
      except: [
        '拨打转', '打转移', '打转账',
      ],
    }],
  },
  {
    char: '轉',
    base: 'zhuǎn',
    alternates: [{
      reading: 'zhuàn',
      words: [
        '打轉', '轉了一圈',
      ],
      except: [
        '撥打轉', '打轉移', '打轉賬',
      ],
    }],
  },
  {
    char: '应',
    base: 'yìng',
    alternates: [{
      reading: 'yīng',
      words: [
        '一应俱全', '理应受', '理应如此',
      ],
    }],
  },
  {
    char: '好',
    base: 'hǎo',
    alternates: [{
      reading: 'hào',
      words: [
        '偏好', '好事者',
      ],
    }],
  },
  {
    char: '调',
    base: 'tiáo',
    alternates: [{
      reading: 'diào',
      words: [
        '调兵',
      ],
    }],
  },
  {
    char: '弹',
    base: 'tán',
    alternates: [{
      reading: 'dàn',
      words: [
        '弹珠', '弹孔',
      ],
    }],
  },
  {
    char: '处',
    base: 'chù',
    alternates: [{
      reading: 'chǔ',
      words: [
        '处在', '身处',
      ],
      except: [
        '身处处', '藏身处', '蔽身处', '容身处', '栖身处', '安身处', '好处在', '坏处在', '用处在', '深处在',
        '到处在', '何处在', '高处在', '远处在', '别处在', '四处在', '益处在', '难处在', '妙处在', '此处在',
        '长处在', '短处在',
      ],
    }],
  },
  {
    char: '干',
    base: 'gān',
    alternates: [{
      reading: 'gàn',
      words: [
        '干嘛', '干架',
      ],
      except: [
        '饼干嘛',
      ],
    }],
  },
  {
    char: '觉',
    base: 'jué',
    alternates: [{
      reading: 'jiào',
      words: [
        '睡个好觉', '睡大觉', '睡懒觉', '睡个觉', '睡好觉', '睡不着觉',
      ],
    }],
  },
  {
    char: '覺',
    base: 'jué',
    alternates: [{
      reading: 'jiào',
      words: [
        '睡個好覺', '睡大覺', '睡懶覺', '睡個覺', '睡好覺', '睡不著覺',
      ],
    }],
  },
  {
    char: '系',
    base: 'xì',
    alternates: [{
      reading: 'jì',
      words: [
        '系鞋带', '系领带', '系腰带', '系围裙', '系安全带', '系好安全带', '系着',
      ],
      except: [
        '联系着', '维系着', '关系着', '牵系着', '心系着', '情系着',
      ],
    }],
  },
  {
    char: '系',
    base: 'xì',
    alternates: [{
      reading: 'jì',
      words: [
        '系領帶', '系圍裙', '系安全帶',
      ],
    }],
  },
  {
    char: '相',
    base: 'xiāng',
    alternates: [{
      reading: 'xiàng',
      words: [
        '相片',
      ],
      except: [
        '互相片',
      ],
    }],
  },
  {
    char: '将',
    base: 'jiāng',
    alternates: [{
      reading: 'jiàng',
      words: [
        '麻将', '干将',
      ],
      except: [
        '大麻将', '若干将',
      ],
    }],
  },
  {
    char: '將',
    base: 'jiāng',
    alternates: [{
      reading: 'jiàng',
      words: [
        '麻將', '干將',
      ],
      except: [
        '大麻將', '若干將',
      ],
    }],
  },
  {
    char: '朝',
    base: 'cháo',
    alternates: [{
      reading: 'zhāo',
      words: [
        '今朝', '一朝一夕', '朝三暮四', '朝令夕改', '有朝一日', '朝思暮想',
      ],
      except: [
        '如今朝', '今朝廷', '今朝鲜', '今朝着', '今朝野',
      ],
    }],
  },
  {
    char: '鲜',
    base: 'xiān',
    alternates: [{
      reading: 'xiǎn',
      words: [
        '朝鲜',
      ],
      except: [
        '朝鲜花', '朝鲜红', '朝鲜艳',
      ],
    }],
  },
  {
    char: '鮮',
    base: 'xiān',
    alternates: [{
      reading: 'xiǎn',
      words: [
        '朝鮮',
      ],
      except: [
        '朝鮮花', '朝鮮紅', '朝鮮豔',
      ],
    }],
  },
  {
    char: '降',
    base: 'jiàng',
    alternates: [{
      reading: 'xiáng',
      words: [
        '降服',
      ],
      except: [
        '降服务', '下降服',
      ],
    }],
  },
  {
    char: '宿',
    base: 'sù',
    alternates: [{
      reading: 'xiǔ',
      words: [
        '一宿',
      ],
      except: [
        '一宿舍', '一宿命', '一宿敌', '一宿管', '一宿主', '一宿怨',
      ],
    }],
  },
  {
    char: '难',
    base: 'nán',
    alternates: [{
      reading: 'nàn',
      words: [
        '遭难', '蒙难', '劫难', '非难', '七灾八难',
      ],
      except: [
        '遭难以', '并非难', '绝非难', '非难事', '非难以', '非难民', '非难道', '非难得', '非难题',
      ],
    }],
  },
  {
    char: '難',
    base: 'nán',
    alternates: [{
      reading: 'nàn',
      words: [
        '遭難', '蒙難', '劫難', '非難', '七災八難',
      ],
      except: [
        '遭難以', '並非難', '絕非難', '非難事', '非難以', '非難民', '非難道', '非難得', '非難題',
      ],
    }],
  },
  {
    char: '创',
    base: 'chuàng',
    alternates: [{
      reading: 'chuāng',
      words: [
        '创可贴',
      ],
    }],
  },
  {
    char: '創',
    base: 'chuàng',
    alternates: [{
      reading: 'chuāng',
      words: [
        '創可貼',
      ],
    }],
  },
  {
    char: '恶',
    base: 'è',
    alternates: [{
      reading: 'wù',
      words: [
        '恨恶', '痛恶',
      ],
      except: [
        '恨恶人', '恨恶霸', '恨恶势', '恨恶魔', '恨恶行',
      ],
    }],
  },
  {
    char: '惡',
    base: 'è',
    alternates: [{
      reading: 'wù',
      words: [
        '恨惡', '痛惡',
      ],
      except: [
        '恨惡人', '恨惡霸', '恨惡勢', '恨惡魔', '恨惡行',
      ],
    }],
  },
  {
    char: '率',
    base: 'lǜ',
    alternates: [{
      reading: 'shuài',
      words: [
        '率先',
      ],
      except: [
        '效率先', '概率先', '汇率先', '利率先', '税率先', '比率先', '频率先', '几率先', '速率先',
      ],
    }],
  },
  {
    char: '挑',
    base: 'tiāo',
    alternates: [{
      reading: 'tiǎo',
      words: [
        '挑起',
      ],
      except: [
        '挑起担', '挑起水', '挑起大梁', '挑起重', '挑起扁', '挑起行', '挑起箩', '挑起了担', '挑起了重',
        '挑起来',
      ],
    }],
  },
  {
    char: '吐',
    base: 'tǔ',
    alternates: [{
      reading: 'tù',
      words: [
        '吐血', '呕吐',
      ],
    }],
  },
  {
    char: '吐',
    base: 'tǔ',
    alternates: [{
      reading: 'tù',
      words: [
        '嘔吐',
      ],
    }],
  },
  {
    char: '盛',
    base: 'shèng',
    alternates: [{
      reading: 'chéng',
      words: [
        '盛饭', '盛满',
      ],
      except: [
        '茂盛满', '丰盛满', '旺盛满', '丰盛饭',
      ],
    }],
  },
  {
    char: '盛',
    base: 'shèng',
    alternates: [{
      reading: 'chéng',
      words: [
        '盛飯', '盛滿',
      ],
      except: [
        '茂盛滿', '豐盛滿', '旺盛滿', '豐盛飯',
      ],
    }],
  },
  {
    char: '屏',
    base: 'píng',
    alternates: [{
      reading: 'bǐng',
      words: [
        '屏住',
      ],
    }],
  },
  {
    char: '咽',
    base: 'yàn',
    alternates: [{
      reading: 'yè',
      words: [
        '呜咽', '哽咽',
      ],
    }],
  },
  {
    char: '咽',
    base: 'yàn',
    alternates: [{
      reading: 'yè',
      words: [
        '嗚咽',
      ],
    }],
  },
  {
    char: '勒',
    base: 'lè',
    alternates: [{
      reading: 'lēi',
      words: [
        '勒死',
      ],
    }],
  },
  {
    char: '着',
    base: 'zhe',
    alternates: [{
      reading: 'zhuó',
      words: [
        '穿着打扮',
      ],
    }],
  },
  {
    char: '著',
    base: 'zhù',
    alternates: [{
      reading: 'zhuó',
      words: [
        '穿著打扮',
      ],
    }],
  },
  {
    char: '泊',
    base: 'bó',
    alternates: [{
      reading: 'pō',
      words: [
        '湖泊',
      ],
    }],
  },
  {
    char: '喝',
    base: 'hē',
    alternates: [{
      reading: 'hè',
      words: [
        '大喝一声',
      ],
    }],
  },
  {
    char: '喝',
    base: 'hē',
    alternates: [{
      reading: 'hè',
      words: [
        '大喝一聲',
      ],
    }],
  },
  {
    char: '钉',
    base: 'dīng',
    alternates: [{
      reading: 'dìng',
      words: [
        '钉十字架', '钉在', '钉死', '钉住', '钉上十字架',
      ],
      except: [
        '铁钉在', '图钉在', '铆钉在', '螺钉在', '中钉在',
      ],
    }],
  },
  {
    char: '釘',
    base: 'dīng',
    alternates: [{
      reading: 'dìng',
      words: [
        '釘十字架', '釘在', '釘死', '釘住', '釘上十字架',
      ],
      except: [
        '鐵釘在', '圖釘在', '鉚釘在', '螺釘在', '中釘在',
      ],
    }],
  },
  {
    char: '涨',
    base: 'zhǎng',
    alternates: [{
      reading: 'zhàng',
      words: [
        '涨红',
      ],
      except: [
        '涨红包', '上涨红',
      ],
    }],
  },
  {
    char: '漲',
    base: 'zhǎng',
    alternates: [{
      reading: 'zhàng',
      words: [
        '漲紅',
      ],
      except: [
        '漲紅包', '上漲紅',
      ],
    }],
  },
  {
    char: '只',
    base: 'zhī',
    alternates: [{
      reading: 'zhǐ',
      words: [
        '只争朝夕',
      ],
    }],
  },
  {
    char: '只',
    base: 'zhī',
    alternates: [{
      reading: 'zhǐ',
      words: [
        '只爭朝夕',
      ],
    }],
  },
  {
    char: '蒙',
    base: 'méng',
    alternates: [{
      reading: 'mēng',
      words: [
        '蒙骗',
      ],
    }],
  },
  {
    char: '撒',
    base: 'sā',
    alternates: [{
      reading: 'sǎ',
      words: [
        '撒种',
      ],
    }],
  },
  {
    char: '撒',
    base: 'sā',
    alternates: [{
      reading: 'sǎ',
      words: [
        '撒種',
      ],
    }],
  },
  {
    char: '结',
    base: 'jié',
    alternates: [{
      reading: 'jiē',
      words: [
        '结果子',
      ],
      except: [
        '结果子弹', '结果子女', '结果子公司', '结果子孙',
      ],
    }],
  },
  {
    char: '結',
    base: 'jié',
    alternates: [{
      reading: 'jiē',
      words: [
        '結果子',
      ],
      except: [
        '結果子彈', '結果子女', '結果子公司', '結果子孫',
      ],
    }],
  },
  {
    char: '着',
    base: 'zhe',
    alternates: [{
      reading: 'zháo',
      words: [
        '找不着', '用不着', '犯不着', '够不着', '摸不着', '见不着', '管得着', '用得着',
      ],
    }],
  },
  {
    char: '著',
    base: 'zhù',
    alternates: [{
      reading: 'zháo',
      words: [
        '找不著', '用不著', '犯不著', '夠不著', '摸不著', '見不著', '管得著', '用得著',
      ],
    }],
  },
  {
    char: '着',
    base: 'zhe',
    alternates: [{
      reading: 'zhāo',
      words: [
        '棋高一着',
      ],
    }],
  },
  {
    char: '著',
    base: 'zhù',
    alternates: [{
      reading: 'zhāo',
      words: [
        '棋高一著',
      ],
    }],
  },
  {
    char: '了',
    base: 'liǎo',
    alternates: [{
      reading: 'liǎo',
      words: [
        '去得了', '办得了', '受得了', '走得了', '跑得了', '逃得了', '吃得了', '离得了', '少得了', '免得了',
        '做得了', '干得了', '忘得了', '管得了', '帮得了', '救得了', '瞒得了',
      ],
    }],
  },
  {
    char: '了',
    base: 'liǎo',
    alternates: [{
      reading: 'liǎo',
      words: [
        '辦得了', '離得了', '幹得了', '幫得了', '瞞得了',
      ],
    }],
  },
  {
    char: '还',
    base: 'hái',
    alternates: [{
      reading: 'huán',
      words: [
        '还书', '还钱',
      ],
      except: [
        '还书写',
      ],
    }],
  },
  {
    char: '为',
    base: 'wèi',
    alternates: [{
      reading: 'wéi',
      words: [
        '视为', '变为', '命名为', '定为', '最为', '尤为', '名为', '译为', '转为', '设为', '选为', '列为',
        '评为', '封为', '沦为', '立为', '尊为', '贬为', '升为', '奉为', '膏为', '为人正直', '为人处世',
      ],
      except: [
        '一定为', '决定为', '肯定为', '必定为', '坚定为', '重视为', '影视为', '报名为', '电视为',
      ],
    }],
  },
  {
    char: '长',
    base: 'cháng',
    alternates: [{
      reading: 'zhǎng',
      words: [
        '长出', '长得', '长满', '长高', '船长', '局长', '店长', '舰长', '长女', '长幼', '长胖', '十夫长',
        '千夫长',
      ],
      except: [
        '长得多', '擅长得', '当局长', '结局长', '布局长', '全局长', '格局长', '延长出', '延长得', '特长得',
      ],
    }],
  },
  {
    char: '長',
    base: 'cháng',
    alternates: [{
      reading: 'zhǎng',
      words: [
        '長出', '長得', '長滿', '長高', '船長', '局長', '店長', '鎮長', '縣長', '省長', '村長', '科長',
        '組長', '營長', '艦長', '社長', '州長', '長女', '長幼', '長胖', '十夫長', '千夫長', '百夫長',
      ],
      except: [
        '長得多', '擅長得', '當局長', '結局長', '佈局長', '全局長', '格局長', '延長出', '延長得', '特長得',
        '鄉鎮長',
      ],
    }],
  },
  {
    char: '行',
    base: 'xíng',
    alternates: [{
      reading: 'háng',
      words: [
        '排行', '改行', '央行', '投行', '琴行',
      ],
      except: [
        '排行动', '排行程', '排行走', '安排行', '改行为', '改行动', '改行程', '中央行', '修改行',
      ],
    }],
  },
  {
    char: '曾',
    base: 'céng',
    alternates: [{
      reading: 'zēng',
      words: [
        '曾国藩', '曾国荃', '曾子曰', '曾先生', '曾小姐', '曾巩', '姓曾', '曾侯乙', '曾老师', '曾女士',
        '曾太太',
      ],
      except: [
        '曾先生病', '百姓曾', '老百姓曾',
      ],
    }],
  },
  {
    char: '曾',
    base: 'céng',
    alternates: [{
      reading: 'zēng',
      words: [
        '曾國藩', '曾國荃', '曾鞏', '曾老師',
      ],
    }],
  },
  {
    char: '教',
    base: 'jiào',
    alternates: [{
      reading: 'jiāo',
      words: [
        '教书', '教给', '教课', '教孩子', '教他', '教她', '教我', '教你',
      ],
      except: [
        '宗教书', '佛教书', '道教书', '督教书', '请教书', '求教书', '主教书', '回教书', '新教书', '调教书',
        '管教书', '国教书', '宗教给', '佛教给', '道教给', '督教给', '请教给', '求教给', '主教给', '回教给',
        '新教给', '调教给', '管教给', '国教给', '宗教我', '佛教我', '道教我', '督教我', '请教我', '求教我',
        '主教我', '回教我', '新教我', '调教我', '管教我', '国教我', '宗教他', '佛教他', '道教他', '督教他',
        '请教他', '求教他', '主教他', '回教他', '新教他', '调教他', '管教他', '国教他', '宗教她', '佛教她',
        '道教她', '督教她', '请教她', '求教她', '主教她', '回教她', '新教她', '调教她', '管教她', '国教她',
        '宗教你', '佛教你', '道教你', '督教你', '请教你', '求教你', '主教你', '回教你', '新教你', '调教你',
        '管教你', '国教你', '宗教孩子', '佛教孩子', '道教孩子', '督教孩子', '请教孩子', '求教孩子',
        '主教孩子', '回教孩子', '新教孩子', '调教孩子', '管教孩子', '国教孩子', '教书籍', '教书信',
        '教你死我活',
      ],
    }],
  },
  {
    char: '教',
    base: 'jiào',
    alternates: [{
      reading: 'jiāo',
      words: [
        '教書', '教給', '教課',
      ],
      except: [
        '宗教書', '佛教書', '道教書', '督教書', '請教書', '求教書', '主教書', '回教書', '新教書', '調教書',
        '管教書', '國教書', '宗教給', '佛教給', '道教給', '督教給', '請教給', '求教給', '主教給', '回教給',
        '新教給', '調教給', '管教給', '國教給', '教書籍', '教書信',
      ],
    }],
  },
  {
    char: '背',
    base: 'bèi',
    alternates: [{
      reading: 'bēi',
      words: [
        '背书包', '背着书包', '背起行囊', '背起十字架', '背起他的十字架', '背十字架', '背着十字架', '背债',
      ],
    }],
  },
  {
    char: '背',
    base: 'bèi',
    alternates: [{
      reading: 'bēi',
      words: [
        '背書包',
      ],
    }],
  },
  {
    char: '便',
    base: 'biàn',
    alternates: [{
      reading: 'biàn',
      words: [
        '便宜行事',
      ],
    }],
  },
  {
    char: '扇',
    base: 'shàn',
    alternates: [{
      reading: 'shān',
      words: [
        '扇风',
      ],
      except: [
        '电扇风', '风扇风',
      ],
    }],
  },
  {
    char: '扇',
    base: 'shàn',
    alternates: [{
      reading: 'shān',
      words: [
        '扇風',
      ],
      except: [
        '電扇風', '風扇風',
      ],
    }],
  },
  {
    char: '好',
    base: 'hǎo',
    alternates: [{
      reading: 'hǎo',
      words: [
        '好学生', '好学校', '好战士', '好客人', '好色彩', '好动作', '好奇怪',
      ],
    }],
  },
  {
    char: '的',
    base: 'de',
    alternates: [{
      reading: 'de',
      words: [
        '的确认', '的确定', '的士兵',
      ],
    }],
  },
  {
    char: '长',
    base: 'cháng',
    alternates: [{
      reading: 'zhǎng',
      words: [
        '长着', '长成', '越长越',
      ],
      except: [
        '特长成', '延长成',
      ],
    }],
  },
  {
    char: '長',
    base: 'cháng',
    alternates: [{
      reading: 'zhǎng',
      words: [
        '長著', '長成', '越長越',
      ],
      except: [
        '特長成', '延長成',
      ],
    }],
  },
  {
    char: '重',
    base: 'zhòng',
    alternates: [{
      reading: 'chóng',
      words: [
        '重又',
      ],
    }],
  },
  {
    char: '还',
    base: 'hái',
    alternates: [{
      reading: 'huán',
      words: [
        '还款', '还了钱', '还了书', '还了债',
      ],
    }],
  },
  {
    char: '中',
    base: 'zhōng',
    alternates: [{
      reading: 'zhòng',
      words: [
        '中了一枪', '中了毒', '中了圈套', '中了计', '中了枪', '中了弹', '中了奖', '中了邪',
      ],
    }],
  },
  {
    char: '中',
    base: 'zhōng',
    alternates: [{
      reading: 'zhòng',
      words: [
        '中了一槍', '中了計', '中了槍', '中了彈', '中了獎',
      ],
    }],
  },
  {
    char: '转',
    base: 'zhuǎn',
    alternates: [{
      reading: 'zhuàn',
      words: [
        '转了转', '转个不停',
      ],
    }],
  },
  {
    char: '轉',
    base: 'zhuǎn',
    alternates: [{
      reading: 'zhuàn',
      words: [
        '轉了轉', '轉個不停',
      ],
    }],
  },
  {
    char: '教',
    base: 'jiào',
    alternates: [{
      reading: 'jiāo',
      words: [
        '教唱歌', '教会了我', '教会了他', '教会了你',
      ],
    }],
  },
  {
    char: '教',
    base: 'jiào',
    alternates: [{
      reading: 'jiāo',
      words: [
        '教會了我', '教會了他', '教會了你',
      ],
    }],
  },
  {
    char: '发',
    base: 'fā',
    alternates: [{
      reading: 'fā',
      words: [
        '明白发生', '头发现', '头发生', '长发生', '长发展', '长发育',
      ],
    }],
  },
  {
    char: '相',
    base: 'xiāng',
    alternates: [{
      reading: 'xiāng',
      words: [
        '真相信',
      ],
    }],
  },
  {
    char: '背',
    base: 'bèi',
    alternates: [{
      reading: 'bēi',
      words: [
        '背着孩子', '背着包', '背着行李',
      ],
    }],
  },
  {
    char: '数',
    base: 'shù',
    alternates: [{
      reading: 'shǔ',
      words: [
        '数到三', '数到十', '一数到',
      ],
    }],
  },
  {
    char: '數',
    base: 'shù',
    alternates: [{
      reading: 'shǔ',
      words: [
        '數到三', '數到十', '一數到',
      ],
    }],
  },
  {
    char: '倒',
    base: 'dǎo',
    alternates: [{
      reading: 'dào',
      words: [
        '倒了一杯', '倒了杯', '倒出', '倒进',
      ],
      except: [
        '跌倒出', '摔倒进', '跌倒进',
      ],
    }],
  },
  {
    char: '倒',
    base: 'dǎo',
    alternates: [{
      reading: 'dào',
      words: [
        '倒進',
      ],
      except: [
        '摔倒進', '跌倒進',
      ],
    }],
  },
  {
    char: '干',
    base: 'gān',
    alternates: [{
      reading: 'gàn',
      words: [
        '干得好', '干得不错', '干得漂亮', '干点什么', '干了什么', '干了些', '干了一件',
      ],
    }],
  },
  {
    char: '为',
    base: 'wèi',
    alternates: [{
      reading: 'wéi',
      words: [
        '不为所动', '称之为', '视之为', '为王', '为师', '为妻', '为荣', '为耻', '为伴', '为敌',
      ],
      except: [
        '为王子', '为王后', '为王国', '为王室', '为王先', '为王位', '为王朝', '为王的', '为师父', '为师傅',
        '为师生', '为师长', '为师母', '为荣誉', '为荣耀', '为敌人', '为敌军', '为敌方', '为伴侣', '为伴奏',
        '为妻子', '为妻儿',
      ],
    }],
  },
  {
    char: '血',
    base: 'xuè',
    alternates: [{
      reading: 'xiě',
      words: [
        '血淋淋',
      ],
    }],
  },
  {
    char: '露',
    base: 'lù',
    alternates: [{
      reading: 'lòu',
      words: [
        '露了一手',
      ],
    }],
  },
  {
    char: '逮',
    base: 'dǎi',
    alternates: [{
      reading: 'dài',
      words: [
        '逮捕',
      ],
    }],
  },
  {
    char: '茄',
    base: 'qié',
    alternates: [{
      reading: 'jiā',
      words: [
        '雪茄',
      ],
    }],
  },
  {
    char: '旋',
    base: 'xuán',
    alternates: [{
      reading: 'xuàn',
      words: [
        '旋风',
      ],
    }],
  },
  {
    char: '旋',
    base: 'xuán',
    alternates: [{
      reading: 'xuàn',
      words: [
        '旋風',
      ],
    }],
  },
  {
    char: '舍',
    base: 'shè',
    alternates: [{
      reading: 'shě',
      words: [
        '舍不得', '舍己',
      ],
      except: [
        '宿舍不得', '校舍不得',
      ],
    }],
  },
  {
    char: '臭',
    base: 'chòu',
    alternates: [{
      reading: 'xiù',
      words: [
        '乳臭未乾',
      ],
    }],
  },
  {
    char: '粘',
    base: 'nián',
    alternates: [{
      reading: 'zhān',
      words: [
        '粘着',
      ],
      except: [
        '粘着剂', '粘着力', '粘着性',
      ],
    }],
  },
  {
    char: '粘',
    base: 'nián',
    alternates: [{
      reading: 'zhān',
      words: [
        '粘著',
      ],
      except: [
        '粘著劑', '粘著力', '粘著性',
      ],
    }],
  },
  {
    char: '呱',
    base: 'guā',
    alternates: [{
      reading: 'gū',
      words: [
        '呱呱坠地',
      ],
    }],
  },
  {
    char: '呱',
    base: 'guā',
    alternates: [{
      reading: 'gū',
      words: [
        '呱呱墜地',
      ],
    }],
  },
  {
    char: '尉',
    base: 'wèi',
    alternates: [{
      reading: 'yù',
      words: [
        '尉迟',
      ],
    }],
  },
  {
    char: '尉',
    base: 'wèi',
    alternates: [{
      reading: 'yù',
      words: [
        '尉遲',
      ],
    }],
  },
  {
    char: '圈',
    base: 'quān',
    alternates: [{
      reading: 'juàn',
      words: [
        '圈养',
      ],
    }],
  },
  {
    char: '圈',
    base: 'quān',
    alternates: [{
      reading: 'juàn',
      words: [
        '圈養',
      ],
    }],
  },
  {
    char: '得',
    base: 'dé',
    alternates: [{
      reading: 'de',
      words: [
        '值得',
      ],
    }],
  },
  {
    char: '应',
    base: 'yìng',
    alternates: [{
      reading: 'yīng',
      words: [
        '不应以', '不应再', '不应被', '不应将', '不应把', '不应受', '不应成', '不应只', '不应在',
      ],
    }],
  },
];

/** word → (code-point index within the word → forced reading; null keeps pinyin-pro's). */
type WordOverrides = Map<number, string | null>;

let lookup: Map<string, WordOverrides> | null = null;
let maxWordCodePoints = 0;
/** First characters of the trigger words: a window can only match when it starts with one. */
const triggerInitials = new Set<string>();

/**
 * Build (once) the context-word lookup from {@link POLYPHONIC_ENTRIES}.
 * For each trigger word, the FIRST occurrence of the entry's character is the
 * position overridden — so a word with the character twice (恶恶 = wù'è) only
 * forces the leading one, leaving the rest to pinyin-pro. Entries that share a
 * trigger word (参差 forces both 参→cēn and 差→cī) merge their positions.
 */
function buildLookup(): Map<string, WordOverrides> {
  const map = new Map<string, WordOverrides>();
  for (const entry of POLYPHONIC_ENTRIES) {
    for (const alt of entry.alternates) {
      const targets: [string, string | null][] = [
        ...alt.words.map((word): [string, string] => [word, alt.reading]),
        ...(alt.except ?? []).map((word): [string, null] => [word, null]),
      ];
      for (const [word, reading] of targets) {
        const wordCps = Array.from(word);
        const index = wordCps.indexOf(entry.char);
        if (index < 0) continue; // defensive: word must contain the character
        maxWordCodePoints = Math.max(maxWordCodePoints, wordCps.length);
        let overrides = map.get(word);
        if (!overrides) {
          overrides = new Map<number, string>();
          map.set(word, overrides);
          triggerInitials.add(wordCps[0]);
        }
        overrides.set(index, reading);
      }
    }
  }
  return map;
}

function getLookup(): Map<string, WordOverrides> {
  if (!lookup) lookup = buildLookup();
  return lookup;
}

const charSet = (chars: string): ReadonlySet<string> => new Set(Array.from(chars));
const wordSet = (words: string): ReadonlySet<string> => new Set(words.split(' '));

/** Doubled nouns and measures after which 地 is the noun "ground" or starts one (人人/地位). */
const DOUBLED_NOUNS = charSet('爸妈媽爷爺奶哥姐弟妹叔伯姑舅婶嬸公婆太娃宝寶人家处處天种種块塊片亩畝村乡鄉户戶国國城县縣省星扫掃拖');
/** Doubled verbs that take the noun 地 and what is on or under it (看看/地上). */
const LOOKING_VERBS = charSet('看瞧望摸指拍踩敲擦瞅想挖找');
/** Two-character words that take adverbial 地. */
const ADVERB_STEMS = wordSet(
  '高兴 高興 飞快 飛快 认真 認真 突然 忽然 迅速 仔细 仔細 小心 安静 安靜 平静 平靜 冷静 冷靜 温柔 溫柔 愉快 快乐 快樂 ' +
    '兴奋 興奮 激动 激動 愤怒 憤怒 生气 生氣 悲伤 悲傷 难过 難過 痛苦 惊讶 驚訝 吃惊 吃驚 焦急 着急 著急 紧张 緊張 ' +
    '严肃 嚴肅 郑重 鄭重 诚恳 誠懇 真诚 真誠 热情 熱情 亲切 親切 骄傲 驕傲 得意 满意 滿意 坚定 堅定 坚决 堅決 勇敢 ' +
    '努力 耐心 细心 細心 专心 專心 用力 使劲 使勁 拼命 不停 不断 不斷 不住 清楚 明显 明顯 慢慢 轻轻 輕輕 悄悄 ' +
    '无奈 無奈 疯狂 瘋狂 猛烈 强烈 強烈 深深 顺利 順利 成功 简单 簡單 直接 随意 隨意 随便 隨便 惊恐 驚恐 恐惧 恐懼 ' +
    '好奇 礼貌 禮貌 恭敬 虔诚 虔誠 翼翼 兴兴 興興',
);
/** Second characters of 地 nouns (地位, 地图), and the verbs that share them (理解, 主动). */
const GROUND_NOUN_TAILS = charSet('位区區球铁鐵图圖震理形势勢质質主产產毯狱獄址方标標段域基界窖牢道铺鋪面板点點');
const GROUND_TAIL_VERBS = wordSet(
  '理解 理会 理會 理了 主动 主動 主张 主張 产生 產生 面对 面對 面向 质问 質問 质疑 質疑 区分 區分 区别 區別 ' +
    '标出 標出 标明 標明 道歉 道谢 道謝 道别 道別 点头 點頭 点了 點了 点着 點著 点燃 點燃 点起 點起 形容 铺开 鋪開',
);

/** Verbs and adjectives that take a 得 complement, and what such a complement starts with. */
const COMPLEMENT_HEADS = charSet('跑走飞飛说說看听聽写寫做睡吃喝玩活过過长長笑哭累忙热熱冷疼痛气氣吓嚇急穿站坐唱读讀打画畫变變来來');
const COMPLEMENT_STARTS = charSet('很太更真不快慢对對多少早晚高远遠近清香漂美像非十极極特那这這满滿');
const COMPLEMENT_STEMS = wordSet(
  '高兴 高興 激动 激動 兴奋 興奮 难过 難過 紧张 緊張 感动 感動 惊讶 驚訝 害怕 愤怒 憤怒 疲倦 漂亮 清楚 安静 安靜',
);
/** Subjects and adverbs before modal 得 (děi), and the verbs that mark it as modal. */
const MODAL_LEFT = charSet('我你您他她们們就也还還总總都又');
const MODAL_VERBS = charSet('去走做把找想说說赶趕给給让讓跟等看问問用');

/** Verbs before the Traditional durative 著 (Simplified 着). */
const DURATIVE_VERBS = charSet('說聽看走沿接隨拿帶笑哭坐站躺抱想等跟望對朝向順含有活穿戴握指唱叫拉推騎開閉盯提扶背牽舉跪守圍靠藏');
/** What follows 著 when it starts its own word instead (看/著名, 有/著作). */
const DURATIVE_BLOCKERS = charSet('名作述稱急火');
/** Second characters that keep a blocker with what follows (指著/名字, 看著/火光). */
const DURATIVE_OBJECT_TAILS = wordSet('名字 名單 名冊 作業 火把 火光 火焰 火車 火爐');

/** What stands before 只 when it is the measure word zhī (两只, 100只, 船只). */
const MEASURE_LEFT = /[\p{N}一二两三四五六七八九十百千万亿几这那哪每各某半整数多只船舰单双俩零另大小干]/u;
/** 只身, 只言片语, 只字不提: zhī without a numeral. */
const SINGLE_TAILS = charSet('身言字只');

/** What follows 还给 when 给 is "to" somebody: 把书还给我, not the filler of 还给忘了. */
const RECIPIENTS = charSet('我你您他她它人原图圖');
/** What somebody is taken for after 把…当. */
const ROLES = wordSet(
  '朋友 亲人 親人 孩子 傻子 外人 儿子 兒子 女儿 女兒 敌人 敵人 宝贝 寶貝 笑话 笑話 回事 一回 一个 一個',
);
const ADDRESSEES = charSet('我你您他她');

/** Whether the clause leading up to `i` disposes of an object with 把 or 将. */
function hasDisposal(cps: string[], i: number): boolean {
  for (let at = i - 1; at >= 0 && at >= i - 12 && /\p{Script=Han}/u.test(cps[at]); at--) {
    if (cps[at] === '把' || cps[at] === '将' || cps[at] === '將') return true;
  }
  return false;
}

/**
 * The reading the neighbouring characters give a structural particle, or null
 * when they do not settle it. pinyin-pro only knows 地/得/著 and the adverb 只
 * inside the phrases of its dictionary; elsewhere they fall back to the
 * content-word reading.
 */
function particleReading(cps: string[], i: number): string | null {
  const prev = cps[i - 1] ?? '';
  const stem = (cps[i - 2] ?? '') + prev;
  const next = cps[i + 1] ?? '';
  switch (cps[i]) {
    case '地': {
      const doubled = prev !== '' && prev === cps[i - 2] && /\p{Script=Han}/u.test(prev) && !DOUBLED_NOUNS.has(prev);
      if (!doubled && !ADVERB_STEMS.has(stem)) return null;
      if (doubled && LOOKING_VERBS.has(prev) && (next === '上' || next === '下')) return null;
      if (GROUND_NOUN_TAILS.has(next) && !GROUND_TAIL_VERBS.has(next + (cps[i + 2] ?? ''))) return null;
      return 'de';
    }
    case '得':
      if (MODAL_LEFT.has(prev) && (MODAL_VERBS.has(next) || (next === '好' && cps[i + 2] === '好'))) return 'děi';
      if (COMPLEMENT_HEADS.has(prev) && COMPLEMENT_STARTS.has(next)) return 'de';
      if (COMPLEMENT_STEMS.has(stem) && next !== '到' && next !== '了') return 'de';
      return null;
    case '只':
      // 万一, 唯一 and 统一 end in a 一 that counts nothing.
      if (prev === '一' && /[万萬唯惟统統]/u.test(cps[i - 2] ?? '') && /[能有剩会會是要用好得]/u.test(next)) return 'zhǐ';
      return MEASURE_LEFT.test(prev) || SINGLE_TAILS.has(next) ? null : 'zhǐ';
    case '还':
    case '還': {
      if (next !== '给' && next !== '給') return null;
      const after = cps[i + 2] ?? '';
      const to = after === '了' ? (cps[i + 3] ?? '') : after;
      return RECIPIENTS.has(to) && hasDisposal(cps, i) ? 'huán' : null;
    }
    case '当':
    case '當':
      return ROLES.has(next + (cps[i + 2] ?? '')) && hasDisposal(cps, i) ? 'dàng' : null;
    case '单':
    case '單': {
      // The surname opens its clause; 订单先生效 does not.
      if (/\p{Script=Han}/u.test(prev)) return null;
      const title = next + (cps[i + 2] ?? '');
      return (title === '先生' || title === '女士') && !/[成效产產]/u.test(cps[i + 3] ?? '') ? 'shàn' : null;
    }
    case '冲':
    case '衝':
      return (next === '着' || next === '著') && ADDRESSEES.has(cps[i + 2] ?? '') && !/[水浪雨流]/u.test(prev)
        ? 'chòng'
        : null;
    case '著':
      return DURATIVE_VERBS.has(prev) &&
        (!DURATIVE_BLOCKERS.has(next) || DURATIVE_OBJECT_TAILS.has(next + (cps[i + 2] ?? ''))) &&
        next + (cps[i + 2] ?? '') !== '書立'
        ? 'zhe'
        : null;
    default:
      return null;
  }
}

/** The dictionary readings {@link particleReading} may replace. */
const PARTICLE_FALLBACKS: ReadonlySet<string> = new Set([
  'dì', 'dé', 'zhù', 'zhī', 'hái', 'dāng', 'chōng', 'dān',
]);

/**
 * Apply the curated polyphonic overrides to a per-code-point `pinyinArray`
 * (as produced by pinyin-pro for `text`). Returns a new array; the input is
 * not mutated. `pinyinArray` MUST be aligned one entry per code point of
 * `text` (the contract of {@link getPinyin}).
 *
 * Longer context words win over shorter ones at the same position, so a more
 * specific match (目的地) is not clobbered by a shorter one (地上).
 */
export function applyPolyphonicOverrides(text: string, pinyinArray: string[]): string[] {
  const map = getLookup();
  if (map.size === 0) return pinyinArray;

  const cps = Array.from(text);
  // position-in-text → { reading, wordLen } of the winning (longest) match.
  let pending: Map<number, { reading: string | null; wordLen: number }> | null = null;

  for (let start = 0; start < cps.length; start++) {
    if (!triggerInitials.has(cps[start])) continue;
    const maxLen = Math.min(maxWordCodePoints, cps.length - start);
    for (let len = 2; len <= maxLen; len++) {
      const word = cps.slice(start, start + len).join('');
      const overrides = map.get(word);
      if (!overrides) continue;
      for (const [offset, reading] of overrides) {
        const pos = start + offset;
        if (pos >= pinyinArray.length) continue;
        if (!pending) pending = new Map();
        const existing = pending.get(pos);
        if (!existing || len > existing.wordLen) {
          pending.set(pos, { reading, wordLen: len });
        }
      }
    }
  }

  for (let i = 0; i < cps.length; i++) {
    if (!PARTICLE_FALLBACKS.has(pinyinArray[i])) continue;
    const reading = particleReading(cps, i);
    if (!reading) continue;
    if (!pending) pending = new Map();
    // A particle belongs to the word on its left, so it beats a trigger that
    // starts at it (看著/手機, not 著手).
    pending.set(i, { reading, wordLen: 0 });
  }

  if (!pending) return pinyinArray;
  const result = pinyinArray.slice();
  for (const [pos, { reading }] of pending) {
    if (reading && result[pos]) result[pos] = reading;
  }
  return result;
}
