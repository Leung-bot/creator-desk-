import { EvaluatorError } from './input.mjs';

const id = 'UC' + 'CreatorDeskDemo'.padEnd(22, '0');
const handle = '@creatordesk-demo';

const samples = [
  ['本月户外装备实测', 47900, 'PT9M14S'],
  ['一件装备怎样用够三年', 52600, 'PT12M21S'],
  ['一分钟收纳演示', 143500, 'PT59S'],
  ['周末步道的拍摄准备', 35500, 'PT7M8S'],
  ['直播回放 · 装备问答', 19200, 'PT42M', { live: true }],
  ['小预算相机的户外实拍', 63800, 'PT10M43S'],
  ['这家店的四件好用小物', 29500, 'PT6M8S'],
  ['五款背包对比', 247000, 'PT15M10S'],
  ['频道介绍', 49100, 'PT4M15S', { trailer: true }],
  ['三分钟装备速览', 80900, 'PT3M'],
  ['防雨装备的取舍', 74200, 'PT8M19S'],
  ['两种水壶使用对比', 56200, 'PT9M4S'],
  ['拍摄背包整理', 38900, 'PT6M48S'],
  ['入门指南', null, 'PT7M42S'],
];

export async function readEvaluatorMock(ref, clock) {
  const now = clock();
  const videos = samples.map(([title, views, duration, flags], index) => ({
    id: 'demo' + String(index + 1).padStart(7, '0'),
    title,
    views,
    duration,
    publishedAt: new Date(now.getTime() - (index * 3 + 2) * 86400000).toISOString(),
    available: true,
    ...flags,
  }));
  const matches = ref.kind === 'channel' ? ref.value === id
    : ref.kind === 'handle' ? '@' + ref.value === handle : videos.some(video => video.id === ref.value);
  if (!matches) throw new EvaluatorError('DEMO_REFERENCE', '模拟样本请使用 @creatordesk-demo。', 404);
  return { channel: { id, title: 'CreatorDesk 演示频道', handle, subscribers: 84200 }, videos, fetchedAt: now.toISOString() };
}
