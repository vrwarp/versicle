/**
 * polyphonic override suite — the trimmed, safe 多音字 corrections layered on
 * top of pinyin-pro in getPinyin (see ./polyphonic.ts).
 *
 * Three layers of assertion:
 *  - applyPolyphonicOverrides() in isolation (pure, no pinyin-pro), pinning
 *    the context-word matching, first-occurrence position, shared-word merge,
 *    and code-point alignment;
 *  - getPinyin() end-to-end, proving the curated readings pinyin-pro gets
 *    wrong are corrected while the cases it already handles are untouched and
 *    the deliberately-dropped collision-prone characters do NOT over-fire;
 *  - an invariant that the curated set is non-redundant — every trigger word
 *    is one bare pinyin-pro actually reads differently.
 */
import { describe, it, expect, beforeAll } from 'vitest';
import { pinyin } from 'pinyin-pro';
import { ensurePinyin, getPinyin } from './PinyinGeometryEngine';
import {
  POLYPHONIC_ENTRIES,
  applyPolyphonicOverrides,
} from './polyphonic';

/** Reading at the first occurrence of `char` in `word`, via getPinyin. */
function reading(word: string, char: string): string {
  const cps = Array.from(word);
  return getPinyin(word)[cps.indexOf(char)];
}

describe('applyPolyphonicOverrides (pure, pinyin-pro independent)', () => {
  it('forces the alternate reading when a context word is present', () => {
    // 乐 base "lè"; 圣乐 selects "yuè" at index 1.
    expect(applyPolyphonicOverrides('圣乐', ['shèng', 'lè'])).toEqual(['shèng', 'yuè']);
  });

  it('leaves text with no context word untouched (same array values)', () => {
    expect(applyPolyphonicOverrides('快乐', ['kuài', 'lè'])).toEqual(['kuài', 'lè']);
  });

  it('does not mutate the input array', () => {
    const input = ['shèng', 'lè'];
    applyPolyphonicOverrides('圣乐', input);
    expect(input).toEqual(['shèng', 'lè']);
  });

  it('overrides only the FIRST occurrence of the char (惡惡 = wù è)', () => {
    // 惡 → wù via 惡惡; the trailing 惡 keeps pinyin-pro's default (è here).
    expect(applyPolyphonicOverrides('惡惡', ['è', 'è'])).toEqual(['wù', 'è']);
  });

  it('merges entries that share a context word (參差 → cēn cī)', () => {
    // 參 contributes index 0 → cēn; 差 contributes index 1 → cī.
    expect(applyPolyphonicOverrides('參差', ['shēn', 'chà'])).toEqual(['cēn', 'cī']);
  });

  it('resolves overlapping windows consistently (受創傷 keeps 創→chuāng)', () => {
    // 受創 (start 0, 創 at index 1) and 創傷 (start 1, 創 at index 0) both
    // target the same 創 — the override lands once, deterministically.
    expect(applyPolyphonicOverrides('受創傷', ['shòu', 'chuàng', 'shāng'])).toEqual([
      'shòu',
      'chuāng',
      'shāng',
    ]);
  });

  it('aligns by code point — an astral char before the word does not shift it', () => {
    const text = '\u{20000}圣乐'; // code points: [𠀀, 圣, 乐]
    expect(applyPolyphonicOverrides(text, ['\u{20000}', 'shèng', 'lè'])).toEqual([
      '\u{20000}',
      'shèng',
      'yuè',
    ]);
  });

  it('every entry character actually appears in each of its context words', () => {
    for (const entry of POLYPHONIC_ENTRIES) {
      for (const alt of entry.alternates) {
        for (const word of alt.words) {
          expect(Array.from(word)).toContain(entry.char);
        }
      }
    }
  });
});

describe('getPinyin polyphonic correction (end-to-end with pinyin-pro)', () => {
  beforeAll(async () => {
    await ensurePinyin();
  });

  it('corrects the rare/domain Simplified words pinyin-pro lacks', () => {
    expect(reading('圣乐', '乐')).toBe('yuè');
    expect(reading('诗乐', '乐')).toBe('yuè');
    expect(reading('行传', '传')).toBe('zhuàn');
    expect(reading('受难', '难')).toBe('nàn');
    expect(reading('圣都', '都')).toBe('dū');
    expect(reading('受创', '创')).toBe('chuāng');
    expect(reading('朝露', '朝')).toBe('zhāo');
  });

  it('corrects the Traditional forms pinyin-pro mis-reads wholesale', () => {
    expect(reading('聖樂', '樂')).toBe('yuè');
    expect(reading('行傳', '傳')).toBe('zhuàn');
    expect(reading('受難', '難')).toBe('nàn');
    expect(reading('回應', '應')).toBe('yìng');
    expect(reading('睡覺', '覺')).toBe('jiào');
    expect(reading('重擔', '擔')).toBe('dàn');
    expect(reading('銀行', '行')).toBe('háng');
    expect(reading('重來', '重')).toBe('chóng');
    expect(reading('參差', '參')).toBe('cēn');
    expect(reading('參差', '差')).toBe('cī');
  });

  it('does not regress the cases pinyin-pro already handles (no override added)', () => {
    expect(reading('银行', '行')).toBe('háng');
    expect(reading('重生', '重')).toBe('chóng');
    expect(reading('音乐', '乐')).toBe('yuè');
    expect(reading('首都', '都')).toBe('dū');
    expect(reading('觉得', '得')).toBe('de');
    expect(reading('睡着', '着')).toBe('zháo');
  });

  it('does not over-fire on unrelated text or dropped collision-prone chars', () => {
    expect(reading('快乐', '乐')).toBe('lè');
    expect(reading('你好世界', '好')).toBe('hǎo');
    // 长/地 were intentionally dropped — pinyin-pro already reads them right,
    // and a blunt override would mis-fire on running text like 成长期.
    expect(reading('成长期', '长')).toBe('zhǎng');
    expect(reading('地上', '地')).toBe('dì');
  });
});

describe('curated set is non-redundant (trim invariant)', () => {
  beforeAll(async () => {
    await ensurePinyin();
  });

  it('every trigger word is one bare pinyin-pro reads differently', () => {
    for (const entry of POLYPHONIC_ENTRIES) {
      for (const alt of entry.alternates) {
        for (const word of alt.words) {
          const idx = Array.from(word).indexOf(entry.char);
          const bare = pinyin(word, { type: 'array', toneType: 'symbol' })[idx];
          // If bare pinyin-pro already produced the alternate, the entry would
          // be dead weight — keep the set honest by failing here.
          expect(bare, `${word} (${entry.char}) is redundant`).not.toBe(alt.reading);
        }
      }
    }
  });
});

describe('regression: override triggers straddling two other words', () => {
  beforeAll(async () => {
    await ensurePinyin();
  });

  it.each([
    ['进行传播', '传', 'chuán'],
    ['流行传统文化', '传', 'chuán'],
    ['感受难以形容', '难', 'nán'],
    ['接受难度更高的任务', '难', 'nán'],
    ['享受创作的过程', '创', 'chuàng'],
    ['孙大圣都看见了', '都', 'dōu'],
    ['明朝早期', '朝', 'cháo'],
    ['清朝早年', '朝', 'cháo'],
    ['進行傳播', '傳', 'chuán'],
    ['感受難以形容', '難', 'nán'],
    ['困難民眾', '難', 'nán'],
    ['享受創作', '創', 'chuàng'],
    ['嚴重擔心', '擔', 'dān'],
    ['旅行業', '行', 'xíng'],
    ['進行業務', '行', 'xíng'],
    ['國內行程', '行', 'xíng'],
    ['嚴重來自', '重', 'zhòng'],
  ])('%s keeps %s as %s', (text, char, expected) => {
    expect(reading(text, char)).toBe(expected);
  });

  it('still corrects the real words those triggers stand for', () => {
    expect(reading('使徒行传', '传')).toBe('zhuàn');
    expect(reading('耶稣受难', '难')).toBe('nàn');
    expect(reading('內行人', '行')).toBe('háng');
  });
});

describe('regression: 夹 forced to jiá outside lined garments', () => {
  beforeAll(async () => {
    await ensurePinyin();
  });

  it.each(['夹克', '夹杂', '夹道', '夹攻', '夾克', '夾雜', '夾道', '夾攻'])('%s reads jiā', (word) => {
    expect(getPinyin(word)[0]).toBe('jiā');
  });

  it('夾衣 reads jiá', () => {
    expect(getPinyin('夾衣')[0]).toBe('jiá');
  });
});

describe('regression: everyday polyphonic words left on the default reading', () => {
  beforeAll(async () => {
    await ensurePinyin();
  });

  it.each([
    ['他率先发言', '率', 'shuài'],
    ['一头黑发', '发', 'fà'],
    ['水中的倒影', '倒', 'dào'],
    ['这倒是真的', '倒', 'dào'],
    ['重塑自我', '重', 'chóng'],
    ['重獲自由', '重', 'chóng'],
    ['种植葡萄', '种', 'zhòng'],
    ['種植葡萄', '種', 'zhòng'],
    ['数一数羊', '数', 'shǔ'],
    ['曾国藩家书', '曾', 'zēng'],
    ['朝鲜半岛', '鲜', 'xiǎn'],
    ['有朝一日', '朝', 'zhāo'],
    ['犯罪分子', '分', 'fèn'],
    ['被钉在墙上', '钉', 'dìng'],
    ['面带哽咽', '咽', 'yè'],
    ['央行宣布', '行', 'háng'],
    ['孩子长高了', '长', 'zhǎng'],
    ['老师教我们唱歌', '教', 'jiāo'],
    ['命名为海燕', '为', 'wéi'],
  ])('%s reads %s as %s', (text, char, expected) => {
    expect(reading(text, char)).toBe(expected);
  });

  it.each([
    ['工作效率先提高', '率', 'lǜ'],
    ['这种植物很美', '种', 'zhǒng'],
    ['他跌倒是意外', '倒', 'dǎo'],
    ['向他请教我的问题', '教', 'jiào'],
    ['好处在于简单', '处', 'chù'],
    ['严重造成损失', '重', 'zhòng'],
    ['当局长期忽视', '长', 'cháng'],
  ])('%s keeps %s as %s', (text, char, expected) => {
    expect(reading(text, char)).toBe(expected);
  });
});

describe('regression: adverbial 地 read as the noun dì', () => {
  beforeAll(async () => {
    await ensurePinyin();
  });

  it.each([
    ['他慢慢地走', '地', 'de'],
    ['静静地看着', '地', 'de'],
    ['她高兴地说', '地', 'de'],
    ['認真地說', '地', 'de'],
    ['小心翼翼地打开', '地', 'de'],
    ['轻轻地点了点头', '地', 'de'],
    ['认真地理解', '地', 'de'],
    ['人人地位平等', '地', 'dì'],
    ['仔细地图标注', '地', 'dì'],
    ['妈妈地里干活', '地', 'dì'],
    ['飞快地铁', '地', 'dì'],
  ])('%s reads %s as %s', (text, char, expected) => {
    expect(reading(text, char)).toBe(expected);
  });
});

describe('regression: 得 as complement marker and modal read as dé', () => {
  beforeAll(async () => {
    await ensurePinyin();
  });

  it.each([
    ['跑得很快', '得', 'de'],
    ['说得对', '得', 'de'],
    ['他高興得跳起來', '得', 'de'],
    ['看得很清楚', '得', 'de'],
    ['他得去上班', '得', 'děi'],
    ['你得好好学习', '得', 'děi'],
    ['還得看情況', '得', 'děi'],
    ['我得到了', '得', 'dé'],
    ['他得了病', '得', 'dé'],
    ['获得很多', '得', 'dé'],
    ['高兴得到了', '得', 'dé'],
  ])('%s reads %s as %s', (text, char, expected) => {
    expect(reading(text, char)).toBe(expected);
  });
});

describe('regression: Traditional 著 for 着 read as zhù', () => {
  beforeAll(async () => {
    await ensurePinyin();
  });

  it.each([
    ['他看著我', '著', 'zhe'],
    ['看著手機', '著', 'zhe'],
    ['沿著河走', '著', 'zhe'],
    ['別著急', '著', 'zháo'],
    ['睡著了', '著', 'zháo'],
    ['為你著想', '著', 'zhuó'],
    ['著名作家', '著', 'zhù'],
    ['有著名的人', '著', 'zhù'],
    ['名著', '著', 'zhù'],
  ])('%s reads %s as %s', (text, char, expected) => {
    expect(reading(text, char)).toBe(expected);
  });
});

describe('regression: adverb 只 read as the measure word zhī', () => {
  beforeAll(async () => {
    await ensurePinyin();
  });

  it.each([
    ['他只说了一句', '只', 'zhǐ'],
    ['只剩下我', '只', 'zhǐ'],
    ['我只想回家', '只', 'zhǐ'],
    ['只听一声巨响', '只', 'zhǐ'],
    ['两只眼睛', '只', 'zhī'],
    ['100只羊', '只', 'zhī'],
    ['只身一人', '只', 'zhī'],
    ['船只', '只', 'zhī'],
    ['这只猫', '只', 'zhī'],
  ])('%s reads %s as %s', (text, char, expected) => {
    expect(reading(text, char)).toBe(expected);
  });
});

describe('regression: words split by a neighbouring polyphonic phrase', () => {
  beforeAll(async () => {
    await ensurePinyin();
  });

  it.each([
    ['他是好学生', '好', 'hǎo'],
    ['他的确认信', '的', 'de'],
    ['我的士兵', '的', 'de'],
    ['我真相信你', '相', 'xiāng'],
    ['舍不得离开', '舍', 'shě'],
    ['宿舍不得喧哗', '舍', 'shè'],
    ['警方逮捕他', '逮', 'dài'],
    ['值得一看', '得', 'de'],
    ['以他为例', '为', 'wéi'],
    ['为王子祝福', '为', 'wèi'],
  ])('%s reads %s as %s', (text, char, expected) => {
    expect(reading(text, char)).toBe(expected);
  });
});

describe('regression: particle rules firing on a neighbouring noun', () => {
  it.each([
    ['看看地上的血', '地', 'dì'],
    ['想想地下的事', '地', 'dì'],
    ['悄悄地上了楼', '地', 'de'],
    ['有些只会抱怨', '只', 'zhǐ'],
    ['他拿著書走了', '著', 'zhe'],
    ['她指著名字問', '著', 'zhe'],
    ['他們看著火光', '著', 'zhe'],
    ['他看著名的畫', '著', 'zhù'],
  ])('%s reads %s as %s', (text, char, expected) => {
    expect(reading(text, char)).toBe(expected);
  });
});

describe('regression: readings only the surrounding clause settles', () => {
  it.each([
    ['把书还给我', '还', 'huán'],
    ['請將錢還給他', '還', 'huán'],
    ['把这事还给忘了', '还', 'hái'],
    ['他还给我写信', '还', 'hái'],
    ['把他当朋友', '当', 'dàng'],
    ['把他送到当地', '当', 'dāng'],
    ['单先生来了', '单', 'shàn'],
    ['订单先生效', '单', 'dān'],
    ['他冲着我笑', '冲', 'chòng'],
    ['河水冲着他的脚', '冲', 'chōng'],
  ])('%s reads %s as %s', (text, char, expected) => {
    expect(reading(text, char)).toBe(expected);
  });
});

describe('regression: 只 after the 一 of 万一 and 唯一', () => {
  it.each([
    ['万一只剩我', 'zhǐ'],
    ['唯一只会做的菜', 'zhǐ'],
    ['三万一只羊', 'zhī'],
  ])('%s reads 只 as %s', (text, expected) => {
    expect(reading(text, '只')).toBe(expected);
  });
});

describe('regression: 宿, 种, 中 and 降 triggers straddling two words', () => {
  it.each([
    ['这一宿命无法改变', '宿', 'sù'],
    ['他是唯一宿敌', '宿', 'sù'],
    ['本地品种下降', '种', 'zhǒng'],
    ['外来物种植入', '种', 'zhǒng'],
    ['品種下降', '種', 'zhǒng'],
    ['光线投射中的影子', '中', 'zhōng'],
    ['销量下降服装积压', '降', 'jiàng'],
    ['凑合了一宿', '宿', 'xiǔ'],
  ])('%s reads %s as %s', (text, char, expected) => {
    expect(reading(text, char)).toBe(expected);
  });
});

describe('regression: 一行 as a party and 应 at a request', () => {
  it.each([
    ['他们一行三人', '行', 'xíng'],
    ['他們一行五人抵達', '行', 'xíng'],
    ['应对方要求取消', '应', 'yīng'],
    ['应对变化', '应', 'yìng'],
  ])('%s reads %s as %s', (text, char, expected) => {
    expect(reading(text, char)).toBe(expected);
  });
});
