import { normalizeLanguageCode } from '../language-utils';

export type ChineseScript = 'simplified' | 'traditional';

/**
 * Common characters that differ between the scripts, pairwise. A character
 * that is ordinary in BOTH scripts (后, 里, 几, 台, 面, 云, 秘) is left out: it
 * says nothing about which one the text is in.
 */
const SIMPLIFIED = '们这说时对国个为过还开关长门问间见现点头动样话给让经无从车东书学实当发听觉种将与战争爱乡红绿蓝线级纪纯细终结语请谁读课谈论记许设证识诗试该误风龙马鸟鱼页钱银铁错锦儿义乐师岁归寻张强忆总传伤产亲仅价华单卖卢卫厂历压县双变叶号员响团园图圆场块坏报声处备够夺奋妇妈孙宁宝审写宫导层岛币帅帮广庆应庙弃弹灵灭灯热爷猎环画疗监盖盘矿确礼离积稳笔类紧织绍绝续维网罗罚联脑脚脸舰节苏荣药获营萧虑虽补装观视规觅计订认讨训议讲访评词译详贝负贡财责败货质贪购贯贵费资赏赛赵赶跃转轮轻载较辑输边达迁运进远连迟适选递逻遗邓郑释针钟钢钥铜链锁镇镜阳阴阵阶际陆陈险随隐难顶项顺须顾顿预领频题颜额饭饮饰馆驶驾骂验骑鸡麦黄齐齿刘杨吴';
const TRADITIONAL = '們這說時對國個為過還開關長門問間見現點頭動樣話給讓經無從車東書學實當發聽覺種將與戰爭愛鄉紅綠藍線級紀純細終結語請誰讀課談論記許設證識詩試該誤風龍馬鳥魚頁錢銀鐵錯錦兒義樂師歲歸尋張強憶總傳傷產親僅價華單賣盧衛廠歷壓縣雙變葉號員響團園圖圓場塊壞報聲處備夠奪奮婦媽孫寧寶審寫宮導層島幣帥幫廣慶應廟棄彈靈滅燈熱爺獵環畫療監蓋盤礦確禮離積穩筆類緊織紹絕續維網羅罰聯腦腳臉艦節蘇榮藥獲營蕭慮雖補裝觀視規覓計訂認討訓議講訪評詞譯詳貝負貢財責敗貨質貪購貫貴費資賞賽趙趕躍轉輪輕載較輯輸邊達遷運進遠連遲適選遞邏遺鄧鄭釋針鐘鋼鑰銅鏈鎖鎮鏡陽陰陣階際陸陳險隨隱難頂項順須顧頓預領頻題顏額飯飲飾館駛駕罵驗騎雞麥黃齊齒劉楊吳';

const onlyIn = (script: string, other: string): Set<string> => {
    const shared = new Set(other);
    return new Set([...script].filter((character) => !shared.has(character)));
};
const SIMPLIFIED_ONLY = onlyIn(SIMPLIFIED, TRADITIONAL);
const TRADITIONAL_ONLY = onlyIn(TRADITIONAL, SIMPLIFIED);

/** Enough text to settle the vote, without scanning a whole chapter. */
const SAMPLE_CHARACTERS = 2000;

/**
 * Which script a Chinese book is written in, or null for a book in another
 * language. The text decides: book languages are stored without their region
 * ('zh'), and a converted book often keeps the tag of its original. The tag's
 * own script or region breaks a tie, and Traditional is the last resort.
 */
export function chineseScriptOf(
    language: string | undefined,
    texts: Iterable<string> = [],
): ChineseScript | null {
    if (normalizeLanguageCode(language) !== 'zh') return null;

    let balance = 0;
    let scanned = 0;
    for (const text of texts) {
        for (const character of text.slice(0, SAMPLE_CHARACTERS - scanned)) {
            if (SIMPLIFIED_ONLY.has(character)) balance++;
            else if (TRADITIONAL_ONLY.has(character)) balance--;
        }
        scanned += text.length;
        if (scanned >= SAMPLE_CHARACTERS) break;
    }
    if (balance !== 0) return balance > 0 ? 'simplified' : 'traditional';

    const subtags = (language ?? '').toLowerCase().split(/[-_]/);
    if (subtags.includes('hant')) return 'traditional';
    return subtags.some((tag) => ['hans', 'cn', 'sg', 'my', 'chs', 'zhs'].includes(tag))
        ? 'simplified'
        : 'traditional';
}

/**
 * The stand-in names the app itself gives untitled files (`Section 4`,
 * `Chapter 4`, `Cover`), in the language of the book.
 */
export function chineseStandInTitle(title: string, script: ChineseScript): string {
    if (title.trim() === 'Cover') return '封面';
    const [, kind, number] = /^(Section|Chapter) (\d+)$/.exec(title.trim()) ?? [];
    if (!kind) return title;
    if (kind === 'Chapter') return `第${number}章`;
    return script === 'simplified' ? `第${number}节` : `第${number}節`;
}
