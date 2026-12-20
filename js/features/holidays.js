/**
 * 节日感知：公历 / 星期规则 / 农历（Intl 中国日历）节日识别 + 节日歌曲挑选
 * 命中节日时，每日推荐会优先掺入节日主题歌曲。
 */

import { API } from "../constants.js";

let chineseFmt = null;
try {
    chineseFmt = new Intl.DateTimeFormat("zh-CN-u-ca-chinese", { month: "numeric", day: "numeric" });
} catch (_) { /* 老引擎无中国历法：仅公历/星期节日生效 */ }

function lunarOf(date) {
    if (!chineseFmt) return null;
    try {
        const parts = chineseFmt.formatToParts(date);
        const monthPart = parts.find((x) => x.type === "month");
        const month = Number(monthPart && monthPart.value);
        const day = Number((parts.find((x) => x.type === "day") || {}).value);
        if (!Number.isFinite(month) || !Number.isFinite(day)) return null;
        // 闰月的"初一/十五"不算正日，跳过
        if (monthPart && String(monthPart.value).includes("闰")) return null;
        return { month, day };
    } catch (_) {
        return null;
    }
}

const SOLAR_RULES = [
    { key: "newyear", name: "元旦", emoji: "🎆", days: [[1, 1]], keywords: ["Happy New Year", "新年好", "第一天", "你要跳舞吗"] },
    { key: "valentine", name: "情人节", emoji: "💝", days: [[2, 14]], keywords: ["告白气球", "简单爱", "最浪漫的事", "Perfect", "Nothing's Gonna Change My Love For You"] },
    { key: "women", name: "女神节", emoji: "🌷", days: [[3, 8]], keywords: ["女人花", "铿锵玫瑰", "隐形的翅膀", "她"] },
    { key: "labor", name: "劳动节", emoji: "🌟", days: [[5, 1]], keywords: ["咱们工人有力量", "劳动最光荣", "真心英雄", "夜空中最亮的星"] },
    { key: "children", name: "儿童节", emoji: "🎠", days: [[6, 1]], keywords: ["虫儿飞", "菊次郎的夏天", "稻香", "大王叫我来巡山", "勇气"] },
    { key: "teachers", name: "教师节", emoji: "📚", days: [[9, 10]], keywords: ["每当我走过老师窗前", "长大后我就成了你", "奉献", "听我说谢谢你"] },
    { key: "national", name: "国庆节", emoji: "🇨🇳", days: [[10, 1], [10, 2], [10, 3]], keywords: ["我和我的祖国", "歌唱祖国", "今天是你的生日", "万疆", "红旗飘飘"] },
    { key: "halloween", name: "万圣节", emoji: "🎃", days: [[10, 31]], keywords: ["This Is Halloween", "万圣节", "黑色柳丁", "野蜂飞舞"] },
    { key: "xmas-eve", name: "平安夜", emoji: "🍎", days: [[12, 24]], keywords: ["平安夜", "Last Christmas", "We Wish You A Merry Christmas", "圣诞星"] },
    { key: "xmas", name: "圣诞节", emoji: "🎄", days: [[12, 25], [12, 26]], keywords: ["All I Want For Christmas Is You", "Jingle Bell Rock", "Last Christmas", "圣诞星", "Merry Christmas Mr. Lawrence"] },
    { key: "nye", name: "跨年", emoji: "🕛", days: [[12, 31]], keywords: ["难忘今宵", "明天会更好", "相亲相爱", "Happy New Year"] },
];

const WEEKDAY_RULES = [
    { key: "mother", name: "母亲节", emoji: "🌸", month: 5, weekday: 0, nth: 2, keywords: ["听妈妈的话", "鲁冰花", "烛光里的妈妈", "母亲"] },
    { key: "father", name: "父亲节", emoji: "👔", month: 6, weekday: 0, nth: 3, keywords: ["父亲写的散文诗", "单车", "父亲", "爸爸"] },
    { key: "thanks", name: "感恩节", emoji: "🍁", month: 11, weekday: 4, nth: 4, keywords: ["感恩的心", "感谢你", "听我说谢谢你"] },
];

const LUNAR_RULES = [
    { key: "chuxi", name: "除夕", emoji: "🧨", isChuxi: true, keywords: ["恭喜发财", "难忘今宵", "春节序曲", "相亲相爱"] },
    { key: "spring", name: "春节", emoji: "🏮", lunar: [1, 1], keywords: ["恭喜发财", "春节序曲", "好运来", "大中国", "新年好"] },
    { key: "lantern", name: "元宵节", emoji: "🏮", lunar: [1, 15], keywords: ["卖汤圆", "正月十五", "十五的月亮", "花灯"] },
    { key: "dragon", name: "端午节", emoji: "🐉", lunar: [5, 5], keywords: ["龙船调", "离骚", "赛龙舟", "端午"] },
    { key: "qixi", name: "七夕", emoji: "🌌", lunar: [7, 7], keywords: ["告白气球", "今天你要嫁给我", "喜欢你", "简单爱", "最浪漫的事"] },
    { key: "midautumn", name: "中秋节", emoji: "🥮", lunar: [8, 15], keywords: ["水调歌头", "月亮代表我的心", "城里的月光", "彩云追月", "爷爷为我打月饼"] },
    { key: "chongyang", name: "重阳节", emoji: "⛰️", lunar: [9, 9], keywords: ["九月九的酒", "外婆的澎湖湾", "重阳节"] },
    { key: "laba", name: "腊八节", emoji: "🥣", lunar: [12, 8], keywords: ["腊八粥", "暖暖", "雪人"] },
];

function shapeHoliday(rule, date) {
    return {
        key: rule.key,
        name: rule.name,
        emoji: rule.emoji,
        keywords: rule.keywords,
        dateKey: `${date.getFullYear()}-${date.getMonth() + 1}-${date.getDate()}`,
    };
}

/** 返回今日节日 { key, name, emoji, keywords }，无节日返回 null */
export function getHolidayInfo(date = new Date()) {
    const m = date.getMonth() + 1;
    const d = date.getDate();
    for (const rule of SOLAR_RULES) {
        if (rule.days.some(([rm, rd]) => rm === m && rd === d)) return shapeHoliday(rule, date);
    }
    for (const rule of WEEKDAY_RULES) {
        if (rule.month === m && date.getDay() === rule.weekday && Math.ceil(d / 7) === rule.nth) {
            return shapeHoliday(rule, date);
        }
    }
    const lunar = lunarOf(date);
    if (lunar) {
        for (const rule of LUNAR_RULES) {
            if (rule.isChuxi) {
                // 除夕 = 明天是正月初一
                const next = lunarOf(new Date(date.getTime() + 24 * 3600 * 1000));
                if (next && next.month === 1 && next.day === 1) return shapeHoliday(rule, date);
                continue;
            }
            if (rule.lunar && rule.lunar[0] === lunar.month && rule.lunar[1] === lunar.day) {
                return shapeHoliday(rule, date);
            }
        }
    }
    return null;
}

const BAD_FEST_NAME = /伴奏|纯音乐|无人声|ktv|remix|0\.9x|加速|升调|降调|铃声/i;

/** 按节日关键词搜索网易云，轮转取词保证曲目多样，返回最多 limit 首 */
export async function buildHolidaySongs(holiday, limit = 6) {
    const groups = await Promise.all(holiday.keywords.slice(0, 5).map(async (kw) => {
        try {
            const r = await API.search(kw, "netease", 5, 1);
            return Array.isArray(r) ? r.filter((s) => s && s.name && !BAD_FEST_NAME.test(s.name)) : [];
        } catch (_) {
            return [];
        }
    }));
    const picked = [];
    const seen = new Set();
    const keyOf = (s) => `${s.source || "netease"}:${s.id || s.url_id || s.name}`;
    for (let round = 0; round < 5 && picked.length < limit; round++) {
        for (const list of groups) {
            const s = list[round];
            if (!s || picked.length >= limit) continue;
            const k = keyOf(s);
            if (seen.has(k)) continue;
            seen.add(k);
            picked.push(s);
        }
    }
    return picked;
}
