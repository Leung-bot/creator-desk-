import { z } from 'zod';
import { parseYouTubeInput } from '../../public/screening-input.mjs';
import { QUOTE_CURRENCIES, SAMPLE_SIZE } from '../../public/shared/evaluator-math.mjs';

export class EvaluatorError extends Error {
  constructor(code, message, status = 400) {
    super(message);
    this.code = code;
    this.status = status;
  }
}

export const CHANNEL_ID = /^UC[A-Za-z0-9_-]{22}$/;
export const VIDEO_ID = /^[A-Za-z0-9_-]{11}$/;
const money = z.number().finite().min(0).max(1e10);
const options = {
  mode: z.enum(['long', 'all']).default('long'),
  excludedVideoIds: z.array(z.string().regex(VIDEO_ID)).max(SAMPLE_SIZE).default([]),
  quoteAmount: money.nullish(),
  targetCpm: money.nullish(),
  currency: z.enum(QUOTE_CURRENCIES).default('USD'),
};

const SampleInput = z.object({
  ...options,
  input: z.string().trim().min(1).max(500),
  source: z.enum(['youtube', 'mock']).default('youtube'),
  refresh: z.boolean().default(false),
}).strict();

const SaveInput = z.object({
  ...options,
  channelId: z.string().regex(CHANNEL_ID),
  fetchedAt: z.string().datetime(),
  projectId: z.string().trim().min(1).max(80).optional(),
}).strict();

export function parseSampleInput(value) {
  const parsed = SampleInput.safeParse(value);
  if (!parsed.success) throw new EvaluatorError('INVALID_INPUT', '请核对链接、统计口径及报价。');
  return parsed.data;
}

export function parseSaveInput(value) {
  const parsed = SaveInput.safeParse(value);
  if (!parsed.success) throw new EvaluatorError('INVALID_INPUT', '请核对频道、样本时间、项目及报价。');
  return parsed.data;
}

export function parseEvaluatorReference(input) {
  const channelId = input.replace(/^\/?channel\//, '');
  try {
    return parseYouTubeInput(CHANNEL_ID.test(channelId) ? 'https://youtube.com/channel/' + channelId : input);
  } catch {
    throw new EvaluatorError('INVALID_REFERENCE', '请输入 YouTube 主页、频道 ID、@账号或视频链接。');
  }
}
