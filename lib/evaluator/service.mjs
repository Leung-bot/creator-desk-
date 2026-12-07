import { evaluate } from '../../public/shared/evaluator-math.mjs';
import {
  candidateIdentityKeys, matchCreatorIdentities, readScopedCreatorIdentitySnapshot, verifiedHandle,
} from '../screening/creator-identity.mjs';
import { lookupSample, pruneEvaluatorCache, storeSample } from './cache.mjs';
import { EvaluatorError, parseEvaluatorReference, parseSampleInput, parseSaveInput } from './input.mjs';
import { readEvaluatorMock } from './mock.mjs';
import { createEvaluatorYouTube } from './youtube.mjs';

function liveAllowed(runtime) {
  if (!runtime.evaluatorApproved) {
    throw new EvaluatorError('LIVE_NOT_ENABLED', '真实 YouTube 样本测算尚未启用。可以先加载模拟样本。', 503);
  }
}

function requireMember(actor) {
  if (!actor?.id) throw new EvaluatorError('LOGIN_REQUIRED', '请先登录团队工作台。', 401);
  if (actor.role !== 'admin' && actor.role !== 'member') {
    throw new EvaluatorError('FORBIDDEN', '仅查看角色不能拉取测算样本或写入 CRM。', 403);
  }
}

async function crmMatch(db, sample) {
  const body = { channel: sample.channel, inputAliases: sample.inputAliases };
  const { rows } = await readScopedCreatorIdentitySnapshot(db, candidateIdentityKeys(body));
  const { items, conflictingIds } = matchCreatorIdentities(rows, body);
  if (items.some(row => row.do_not_contact)) {
    return { status: 'do_not_contact', creatorId: items.length === 1 ? items[0].id : null };
  }
  if (conflictingIds.length || items.length > 1) return { status: 'conflict', creatorId: null };
  if (items.length === 1) return { status: 'matched', creatorId: items[0].id };
  return { status: 'new', creatorId: null };
}

async function readSnapshot(db, input, ref, runtime, clock) {
  const now = clock().getTime();
  await pruneEvaluatorCache(db, now);
  const previous = await lookupSample(db, input.source, ref, now);
  if (previous?.fresh && !input.refresh) return { snapshot: previous.snapshot, cache: 'cached' };
  let sample;
  try {
    if (input.source === 'mock') {
      sample = await readEvaluatorMock(ref, clock);
    } else {
      const youtube = createEvaluatorYouTube({ apiKey: runtime.youtubeKey, fetcher: runtime.fetcher, clock });
      sample = await youtube.read(ref);
    }
  } catch (error) {
    if (previous && error instanceof EvaluatorError && (error.status === 429 || error.status >= 500)) {
      return { snapshot: previous.snapshot, cache: 'stale', refreshError: error.message };
    }
    throw error;
  }
  const snapshot = {
    ...sample,
    source: input.source,
    inputAliases: ref.kind === 'handle' ? ['@' + ref.value] : [],
  };
  await storeSample(db, input.source, ref, snapshot);
  return { snapshot, cache: 'fresh' };
}

export async function getEvaluatorSample({ db, actor, rawInput, runtime = {}, clock = () => new Date() }) {
  requireMember(actor);
  const input = parseSampleInput(rawInput);
  const ref = parseEvaluatorReference(input.input);
  if (input.source === 'youtube') {
    if(runtime.resolveEvaluatorCredentials)runtime={...runtime,...await runtime.resolveEvaluatorCredentials()};
    liveAllowed(runtime);
    if (!runtime.youtubeKey) throw new EvaluatorError('YOUTUBE_NOT_CONFIGURED', '尚未配置 YouTube 数据服务。', 503);
  }
  const result = await readSnapshot(db, input, ref, runtime, clock);
  const crm = input.source === 'mock' ? { status: 'demo', creatorId: null } : await crmMatch(db, result.snapshot);
  return { ...result, crm, report: evaluate(result.snapshot, input) };
}

async function linkStatus(db, creatorId, projectId) {
  return db.prepare('SELECT id,archived_at FROM crm_links WHERE creator_id=? AND project_id=?').bind(creatorId, projectId).first();
}

export async function saveEvaluatorResult({ db, actor, rawInput, crm, runtime = {}, clock = () => new Date() }) {
  requireMember(actor);
  if(runtime.resolveEvaluatorCredentials)runtime={...runtime,...await runtime.resolveEvaluatorCredentials()};
  liveAllowed(runtime);
  const input = parseSaveInput(rawInput);
  const ref = parseEvaluatorReference(input.channelId);
  const current = await lookupSample(db, 'youtube', ref, clock().getTime());
  if (!current?.fresh || current.snapshot.fetchedAt !== input.fetchedAt) {
    throw new EvaluatorError('SAMPLE_CHANGED', '样本已更新或过期，请重新拉取后再保存。', 409);
  }
  const { snapshot } = current;
  const match = await crmMatch(db, snapshot);
  if (match.status === 'do_not_contact') throw new EvaluatorError('DO_NOT_CONTACT', '此达人已标记不再联系。', 409);
  if (match.status === 'conflict') throw new EvaluatorError('CRM_IDENTITY_CONFLICT', '检测到多个可能的达人档案，请先在达人库核对。', 409);
  if (input.projectId) {
    const project = await db.prepare('SELECT id FROM crm_projects WHERE id=?').bind(input.projectId).first();
    if (!project) throw new EvaluatorError('PROJECT_NOT_FOUND', '项目已不存在，请刷新团队数据后重试。', 404);
  }

  const report = evaluate(snapshot, input);
  const context = [
    'YouTube 统计时间 ' + snapshot.fetchedAt,
    report.mode === 'long' ? '超过 3 分钟的普通视频' : '各时长普通视频',
    report.sampleCount + ' 条样本',
    '中位播放 ' + (report.medianViews ?? '缺失'),
    '平均播放 ' + (report.meanViews === null ? '缺失' : Math.round(report.meanViews)),
    ...(report.estimatedCpm === null ? [] : ['预估 CPM ' + input.currency + ' ' + report.estimatedCpm.toFixed(2)]),
  ].join(' · ');

  let creatorId = match.creatorId;
  if (!creatorId) {
    const saved = await crm('creator.save', {
      name: snapshot.channel.title,
      platform: 'YouTube',
      handle: verifiedHandle(snapshot),
      profile_url: 'https://youtube.com/channel/' + snapshot.channel.id,
      followers: snapshot.channel.subscribers === null ? '' : String(snapshot.channel.subscribers),
      source: 'CreatorDesk 合作测算',
      note: context,
    });
    creatorId = saved.id;
  }
  if (!input.projectId) return { creatorId };
  const existing = await linkStatus(db, creatorId, input.projectId);
  if (existing?.archived_at) throw new EvaluatorError('PROJECT_LINK_ARCHIVED', '此达人曾移出该项目，请在项目的已移出名单中处理。', 409);
  if (existing) return { creatorId, linkId: existing.id, projectId: input.projectId, alreadyLinked: true };
  const linked = await crm('link.save', {
    creator_id: creatorId,
    project_id: input.projectId,
    require_contactable: true,
    quote: input.quoteAmount == null ? '' : input.quoteAmount.toFixed(2),
    currency: input.currency,
    note: context,
  });
  return { creatorId, linkId: linked.id, projectId: input.projectId };
}
