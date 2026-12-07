import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createScreeningUI, screeningForm, screeningResults } from '../public/crm-screening.mjs';
import { agentCollaboration } from '../public/agent-collaboration.mjs';
import { installAgentDom } from './helpers/agent-dom.mjs';
const defer = () => {
  let resolve, reject;
  const promise = new Promise((a, b) => {
    resolve = a;
    reject = b;
  });
  return {
    promise,
    resolve,
    reject
  };
};
const tick = () => new Promise(r => setTimeout(r, 5));
const base = (extra = {}) => ({
  id: 'r1',
  project_id: 'p1',
  owner_id: 'u',
  version: 1,
  mode: 'live',
  status: 'running',
  settings: {
    rubric_confirmed: true
  },
  active_until: 1,
  total: 1,
  candidates: [],
  events: [],
  ...extra
});
function harness(api, role = {
  id: 'u',
  role: 'admin'
}) {
  const root = {
    innerHTML: '',
    querySelector: () => null
  };
  globalThis.document = {
    querySelector: () => root
  };
  const calls = [],
    toasts = [];
  let refreshed = 0;
  const ui = createScreeningUI({
    getProject: id => ({
      id,
      owner_id: 'u',
      name: id,
      brief: '产品简介'
    }),
    getRole: () => role,
    api: async (a, v) => {
      calls.push([a, v]);
      if (a === 'screening.status') return {
        youtubeConfigured: true,
        modelConfigured: true,
        modelName: 'model',
        batchSize: 20
      };
      if (a === 'screening.list') return {
        items: []
      };
      return api(a, v);
    },
    refreshCRM: async () => {
      refreshed++;
    },
    toast: m => toasts.push(m)
  });
  return {
    ui,
    root,
    calls,
    toasts,
    get refreshed() {
      return refreshed;
    },
    async click(action, id = '', fields = {}) {
      const target = {
        dataset: {
          screeningAction: action,
          candidate: id
        },
        closest: () => target
      };
      root.querySelector = s => fields[s] ?? null;
      await root.onclick({
        target,
        preventDefault() {}
      });
    },
    async submit(values) {
      const form = {
        dataset: {
          screeningForm: 'create'
        },
        elements: Object.fromEntries(Object.entries(values).map(([k, value]) => [k, {
          value
        }]))
      };
      await root.onsubmit({
        target: form,
        preventDefault() {}
      });
    }
  };
}
test('form contains only brief snapshot and YouTube list fields, escaped', () => {
  const html = screeningForm({
    brief: '<script>x</script>'
  });
  assert.equal((html.match(/<textarea/g) || []).length, 2);
  assert.match(html, /maxlength="5000"/);
  assert.match(html, /maxlength="300000"/);
  assert.ok(!html.includes('<script>'));
});
test('result distinguishes failed stages and model verdicts and rejects unsafe source URLs', () => {
  const html = screeningResults(base({
    candidates: [{
      id: 'c',
      stage: 'failed',
      body: {
        channel: {
          title: '<img src=x>',
          subscribers: null
        },
        evidence: {
          docs: [{
            id: 'x',
            url: 'javascript:alert(1)',
            text: 'evil'
          }]
        },
        assessment: {
          verdict: 'not_fit',
          reason: '<svg>'
        }
      }
    }]
  }));
  assert.match(html, /读取或处理失败/);
  assert.match(html, /暂不符合/);
  assert.match(html, /&lt;img/);
  assert.ok(!html.includes('href="javascript:'));
});
test('results explain code-only provider errors without requiring stored error prose', () => {
  for (const [errorCode, message] of [
    ['MODEL_OUTPUT_TRUNCATED', '模型输出被截断，本次结果未采用'],
    ['MODEL_AUTH_ERROR', '模型服务鉴权失败，请在“我的 API”检查连接和访问权限'],
    ['YOUTUBE_TIMEOUT', 'YouTube 资料读取超时，可手动重试'],
    ['MODEL_RATE_LIMIT', '模型服务请求过于频繁，任务已暂停'],
  ]) {
    const html = screeningResults(base({candidates:[{id:'c',stage:'failed',body:{errorCode,failedStage:'collect'}}]}));
    // Errors remain readable in the result card and in the separately opened drawer.
    assert.ok(html.includes(message));
    assert.ok(agentCollaboration(base({candidates:[{id:'c',stage:'failed',body:{errorCode,failedStage:'collect'}}]})).includes(message));
  }
  const html = screeningResults(base({candidates:[{id:'c',stage:'failed',body:{errorCode:'<script>unknown</script>',failedStage:'collect'}}]}));
  assert.match(html, /&lt;script&gt;unknown/);
  assert.doesNotMatch(html, /<script>/);
});
test('read-only users can browse without paid calls or create controls', async () => {
  const h = harness(() => base(), {
    id: 'other',
    role: 'member'
  });
  await h.ui.open('p1');
  h.ui.afterRender();
  assert.match(h.ui.render(), /仅查看/);
  assert.ok(!h.ui.render().includes('data-screening-form="create"'));
  assert.equal(h.calls.filter(([a]) => a === 'screening.advance').length, 0);
});
test('stale project list success and errors never repaint or toast', async () => {
  const pending = defer();
  const h = harness(() => {});
  const original = h.ui; // override below with independent deferred API
  const root = h.root;
  let first = true;
  const ui = createScreeningUI({
    getProject: id => ({
      id,
      brief: id,
      owner_id: 'u'
    }),
    getRole: () => ({
      id: 'u',
      role: 'admin'
    }),
    api: async a => a === 'screening.status' ? {} : first ? (first = false, pending.promise) : {
      items: []
    },
    refreshCRM() {},
    toast: m => h.toasts.push(m)
  });
  const old = ui.open('p1');
  await ui.open('p2');
  pending.reject(Error('old failure'));
  await old;
  assert.ok(!root.innerHTML.includes('old failure'));
  assert.equal(h.toasts.length, 0);
  original.leave();
  ui.leave();
});
test('create retries reuse request ID and changed payload receives new ID; parser keeps valid rows', async () => {
  let creates = 0;
  const h = harness(a => {
    if (a === 'screening.create') {
      creates++;
      throw Error('network');
    }
  });
  await h.ui.open('p1');
  h.ui.afterRender();
  const input = {
    brief_override: 'brief',
    input_text: '@valid\ninvalid\n@valid'
  };
  await h.submit(input);
  await h.submit(input);
  assert.equal(h.calls.filter(([a]) => a === 'screening.create')[0][1].request_id, h.calls.filter(([a]) => a === 'screening.create')[1][1].request_id);
  assert.match(h.root.innerHTML, /第 2 行/);
  await h.submit({
    ...input,
    brief_override: 'changed'
  });
  assert.notEqual(h.calls.filter(([a]) => a === 'screening.create')[0][1].request_id, h.calls.filter(([a]) => a === 'screening.create')[2][1].request_id);
  assert.equal(creates, 3);
  h.ui.leave();
});
test('running reopen requires continue, single advance in flight and leave prevents next', async () => {
  const pending = defer();
  const h = harness(a => a === 'screening.get' ? base() : a === 'screening.advance' ? pending.promise : base());
  await h.ui.open('p1');
  h.ui.afterRender();
  await h.click('select', 'r1');
  await tick();
  assert.equal(h.calls.filter(([a]) => a === 'screening.advance').length, 0);
  await h.click('continue');
  await new Promise(r => setTimeout(r, 175));
  await h.click('continue');
  assert.equal(h.calls.filter(([a]) => a === 'screening.advance').length, 1);
  h.ui.leave();
  pending.resolve(base({
    version: 2
  }));
  await tick();
  assert.equal(h.calls.filter(([a]) => a === 'screening.advance').length, 1);
});
function note(h, id, value = '人工核实后关联') {
  h.root.oninput({
    target: {
      dataset: {
        screeningNote: id
      },
      value
    }
  });
}
function check(h, key) {
  h.root.onchange({
    target: {
      dataset: {
        screeningCheck: key
      },
      checked: true
    }
  });
}
const humanCandidate = (extra = {}) => ({
  id: 'c1',
  stage: 'human',
  version: 4,
  body: {
    channel: {
      id: 'UC' + 'ab'.repeat(11),
      title: 'channel'
    },
    expiresAt: '2099-01-01T00:00:00Z',
    assessment: {
      verdict: 'consider'
    },
    review: {
      action: 'ready_for_human'
    }
  },
  ...extra
});
test('pause waits for in-flight checkpoint, reads current version and never schedules another advance', async () => {
  const pending = defer();
  let latest = base();
  const h = harness((a, v) => {
    if (a === 'screening.get') return latest;
    if (a === 'screening.advance') return pending.promise;
    if (a === 'screening.pause') {
      assert.equal(v.version, 3);
      latest = base({
        version: 4,
        status: 'paused'
      });
      return latest;
    }
  });
  await h.ui.open('p1');
  h.ui.afterRender();
  await h.click('select', 'r1');
  await h.click('continue');
  await new Promise(r => setTimeout(r, 175));
  const paused = h.click('pause');
  latest = base({
    version: 3
  });
  pending.resolve(base({
    version: 2
  }));
  await paused;
  await new Promise(r => setTimeout(r, 175));
  assert.equal(h.calls.filter(([a]) => a === 'screening.advance').length, 1);
  assert.match(h.root.innerHTML, /已暂停/);
  h.ui.leave();
});
test('batch_complete stops locally and never opens a new batch automatically', async () => {
  const h = harness(a => a === 'screening.advance' ? base({
    status: 'batch_complete',
    active_until: 20,
    total: 40
  }) : base());
  await h.ui.open('p1');
  h.ui.afterRender();
  await h.click('select', 'r1');
  await h.click('continue');
  await new Promise(r => setTimeout(r, 350));
  assert.equal(h.calls.filter(([a]) => a === 'screening.advance').length, 1);
  assert.equal(h.calls.filter(([a]) => a === 'screening.next_batch').length, 0);
  assert.match(h.root.innerHTML, /确认开放下一批/);
  h.ui.leave();
});
test('unknown retry requires explicit billing confirmation and failed retry respects server allowance', async () => {
  const c = humanCandidate({
    stage: 'unknown_outcome',
    body: {
      retryable: true
    }
  });
  const h = harness(() => base({
    candidates: [c]
  }));
  await h.ui.open('p1');
  h.ui.afterRender();
  await h.click('select', 'r1');
  await h.click('retry', 'c1');
  assert.equal(h.calls.filter(([a]) => a === 'screening.retry').length, 0);
  check(h, 'retry-c1');
  await h.click('retry', 'c1');
  const input = h.calls.find(([a]) => a === 'screening.retry')[1];
  assert.equal(input.confirm_unknown, true);
  assert.equal(input.candidate_version, 4);
  h.ui.leave();
});
test('unknown planner requires checkbox and uses resume then plan with confirmation; max planner offers manual criteria', async () => {
  let run = base({
    status: 'paused',
    settings: {
      plan_error: 'MODEL_OUTCOME_UNKNOWN'
    },
    planner_calls: 1
  });
  const h = harness(a => a === 'screening.resume' ? run = {
    ...run,
    status: 'needs_plan',
    version: 2
  } : a === 'screening.plan' ? run = {
    ...run,
    status: 'needs_confirmation',
    version: 3,
    rubric: {
      product: 'p',
      content_goal: 'g',
      unknowns: []
    }
  } : run);
  await h.ui.open('p1');
  h.ui.afterRender();
  await h.click('select', 'r1');
  await h.click('plan');
  assert.equal(h.calls.filter(([a]) => a === 'screening.plan').length, 0);
  check(h, 'planner');
  await h.click('plan');
  assert.deepEqual(h.calls.filter(([a]) => ['screening.resume', 'screening.plan'].includes(a)).map(([a]) => a), ['screening.resume', 'screening.plan']);
  assert.equal(h.calls.find(([a]) => a === 'screening.plan')[1].confirm_unknown, true);
  assert.match(h.root.innerHTML, /内容目标/);
  assert.ok(!h.root.innerHTML.includes('<pre>'));
  h.ui.leave();
  const manual = harness(() => base({
    status: 'needs_plan',
    planner_calls: 2,
    settings: {
      plan_error: 'PLANNER_LIMIT'
    }
  }));
  await manual.ui.open('p1');
  manual.ui.afterRender();
  await manual.click('select', 'r1');
  assert.match(manual.root.innerHTML, /手动填写筛选标准/);
  manual.ui.leave();
});
test('human attachment sends only IDs versions note acknowledgement and chosen match; reloads and refreshes CRM', async () => {
  const c = humanCandidate();
  c.body.assessment.verdict = 'insufficient';
  let tries = 0;
  const h = harness(a => {
    if (a === 'screening.attach') {
      tries++;
      return tries === 1 ? {
        needs_selection: true,
        matches: [{
          id: 'existing',
          name: 'A',
          owner_id: 'other'
        }]
      } : {
        creator_id: 'existing',
        link_id: 'link',
        project_id: 'p1'
      };
    }
    return base({
      candidates: [c]
    });
  });
  await h.ui.open('p1');
  h.ui.afterRender();
  await h.click('select', 'r1');
  await h.click('attach', 'c1');
  assert.equal(tries, 0);
  note(h, 'c1');
  await h.click('attach', 'c1');
  assert.equal(tries, 0);
  check(h, 'ack-c1');
  await h.click('attach', 'c1');
  assert.equal(tries, 1);
  await h.click('attach', 'c1', {
    '[data-screening-selection="c1"]': {
      value: 'existing'
    }
  });
  assert.equal(tries, 2);
  const input = h.calls.filter(([a]) => a === 'screening.attach').at(-1)[1];
  assert.deepEqual(input, {
    run_id: 'r1',
    version: 1,
    candidate_id: 'c1',
    candidate_version: 4,
    note: '人工核实后关联',
    acknowledge_gaps: true,
    existing_creator_id: 'existing'
  });
  assert.equal(h.refreshed, 1);
  h.ui.leave();
});
test('ready consider only requires ordinary note; hold and reject do not refresh CRM; notes survive retry failure', async () => {
  let fail = true;
  const h = harness(a => {
    if (a === 'screening.attach' && fail) {
      fail = false;
      throw Error('retryable network');
    }
    return a === 'screening.attach' ? {
      creator_id: 'c',
      link_id: 'l',
      project_id: 'p1'
    } : base({
      candidates: [humanCandidate()]
    });
  });
  await h.ui.open('p1');
  h.ui.afterRender();
  await h.click('select', 'r1');
  note(h, 'c1', 'keep note');
  await h.click('attach', 'c1');
  assert.match(h.root.innerHTML, /retryable network/);
  await h.click('attach', 'c1');
  assert.equal(h.calls.filter(([a]) => a === 'screening.attach').at(-1)[1].note, 'keep note');
  assert.ok(!('acknowledge_gaps' in h.calls.filter(([a]) => a === 'screening.attach').at(-1)[1]));
  await h.click('hold', 'c1');
  await h.click('reject', 'c1');
  assert.deepEqual(h.calls.filter(([a]) => a === 'screening.decide').map(([, v]) => v.decision), ['hold', 'reject']);
  assert.equal(h.refreshed, 1);
  h.ui.leave();
});
test('expired and demo cannot attach and stale attachment cannot refresh CRM', async () => {
  for (const extra of [{
    candidates: [humanCandidate({
      stage: 'expired'
    })]
  }, {
    mode: 'demo',
    candidates: [humanCandidate()]
  }]) {
    const h = harness(() => base(extra));
    await h.ui.open('p1');
    h.ui.afterRender();
    await h.click('select', 'r1');
    note(h, 'c1');
    await h.click('attach', 'c1');
    assert.equal(h.calls.filter(([a]) => a === 'screening.attach').length, 0);
    h.ui.leave();
  }
  const pending = defer();
  const h = harness(a => a === 'screening.attach' ? pending.promise : base({
    candidates: [humanCandidate()]
  }));
  await h.ui.open('p1');
  h.ui.afterRender();
  await h.click('select', 'r1');
  note(h, 'c1');
  const attached = h.click('attach', 'c1');
  h.ui.leave();
  await h.ui.open('p2');
  pending.resolve({
    creator_id: 'c',
    link_id: 'l',
    project_id: 'p1'
  });
  await attached;
  assert.equal(h.refreshed, 0);
  assert.equal(h.toasts.length, 0);
  h.ui.leave();
});
test('candidate detail uses dedicated retained events, escaped citations, safe model provenance, and ignores old response', async () => {
  const c = humanCandidate(),
    pending = defer(),
    detail = {
      innerHTML: ''
    };
  const h = harness((a, v) => v?.candidate_id ? pending.promise : base({
    candidates: [c]
  }));
  await h.ui.open('p1');
  h.ui.afterRender();
  await h.click('select', 'r1');
  const request = h.click('evidence', 'c1', {
    '[data-screening-detail="c1"]': detail
  });
  await h.click('new');
  pending.resolve(base({
    candidateEvents: [{
      id: 'e',
      kind: 'model',
      summary: {
        model: 'reported',
        action: 'ready_for_human'
      }
    }]
  }));
  await request;
  assert.equal(detail.innerHTML, '');
  assert.equal(h.calls.filter(([a, v]) => a === 'screening.get' && v.candidate_id === 'c1').length, 1);
  h.ui.leave();
});
test('demo ignores form and unknown usage remains unknown; unprocessed never becomes rejected', async () => {
  const h = harness(a => a === 'screening.create' ? base({
    mode: 'demo',
    status: 'needs_plan',
    settings: {}
  }) : base({
    mode: 'demo',
    status: 'needs_confirmation',
    settings: {},
    rubric: {
      product: 'demo',
      content_goal: 'demo'
    }
  }));
  await h.ui.open('p1');
  h.ui.afterRender();
  await h.click('demo');
  const input = h.calls.find(([a]) => a === 'screening.create')[1];
  assert.equal(input.mode, 'demo');
  assert.equal(input.input_text.split('\n').length, 3);
  assert.match(input.brief_override, /虚构/);
  assert.match(h.root.innerHTML, /合成脚本示例，未调用模型或\s*YouTube，不能入库/);
  const result = screeningResults(base({
    candidates: [{
      id: 'c',
      stage: 'collect',
      body: {}
    }],
    usage: {
      total_tokens: null,
      model_events: 1,
      unknown_model_events: 1
    }
  }));
  assert.match(result, /总 tokens 未知/);
  assert.match(result, /当前阶段：读取公开资料/);
  assert.match(result, /尚未形成完整匹配理由/);
  assert.doesNotMatch(result, /data-result-group="not_fit"/);
  h.ui.leave();
});
test('planner confirmation is scoped to selected run and consumed after attempt',async()=>{let run=base({status:'paused',settings:{plan_error:'MODEL_OUTCOME_UNKNOWN'}});const h=harness(a=>a==='screening.resume'?(run={...run,status:'needs_plan'}):run);await h.ui.open('p1');h.ui.afterRender();await h.click('select','r1');check(h,'planner');await h.click('select','r2');await h.click('plan');assert.equal(h.calls.filter(([a])=>a==='screening.plan').length,0);check(h,'planner');await h.click('plan');assert.equal(h.calls.filter(([a])=>a==='screening.plan').length,1);await h.click('plan');assert.equal(h.calls.filter(([a])=>a==='screening.plan').length,1);h.ui.leave();});
test('retry confirmation is consumed after attempt even if request remains unknown',async()=>{const h=harness(()=>base({candidates:[humanCandidate({stage:'unknown_outcome',body:{retryable:true}})]}));await h.ui.open('p1');h.ui.afterRender();await h.click('select','r1');check(h,'retry-c1');await h.click('retry','c1');await h.click('retry','c1');assert.equal(h.calls.filter(([a])=>a==='screening.retry').length,1);h.ui.leave();});
test('stale pause response cannot overwrite newly opened run',async()=>{const pending=defer();const h=harness((a,v)=>a==='screening.pause'?pending.promise:base({id:v?.run_id||'r1'}));await h.ui.open('p1');h.ui.afterRender();await h.click('select','r1');const request=h.click('pause');await tick();await h.ui.open('p2');h.ui.afterRender();await h.click('select','r2');pending.resolve(base({status:'paused',brief:'old'}));await request;assert.ok(!h.root.innerHTML.includes('已暂停'));h.ui.leave();});
test('leaving during planner resume prevents second paid plan request',async()=>{const pending=defer();const h=harness(a=>a==='screening.resume'?pending.promise:base({status:'paused',settings:{plan_error:'MODEL_OUTCOME_UNKNOWN'}}));await h.ui.open('p1');h.ui.afterRender();await h.click('select','r1');check(h,'planner');const request=h.click('plan');await h.ui.open('p2');pending.resolve(base({status:'needs_plan'}));await request;assert.equal(h.calls.filter(([a])=>a==='screening.plan').length,0);h.ui.leave();});
test('candidate pages retain cursor through sequential advance and expose stored event fields',async()=>{const h=harness((a,v)=>base({offset:v?.offset||0,nextOffset:(v?.offset||0)<50?50:null,events:[{id:'event',kind:'model',role:'reviewer',created_at:'2026-01-01',summary:{action:'revise_assessment',model:'safe-model',tool:'recent_uploads',reason:'review reason'}}],status:a==='screening.advance'?'batch_complete':'running'}));await h.ui.open('p1');h.ui.afterRender();await h.click('select','r1');await h.click('next');await h.click('continue');await new Promise(r=>setTimeout(r,175));assert.equal(h.calls.find(([a])=>a==='screening.advance')[1].offset,50);assert.match(h.root.innerHTML,/safe-model/);assert.match(h.root.innerHTML,/revise_assessment/);assert.match(h.root.innerHTML,/recent_uploads/);h.ui.leave();});
test('switching runs while advance is pending drops its response and does not continue automatically',async()=>{const pending=defer();const h=harness((a,v)=>a==='screening.advance'?pending.promise:base({id:v?.run_id||'r1',candidates:[{id:'c',stage:'human',body:{channel:{title:v?.run_id||'r1'}}}]}));await h.ui.open('p1');h.ui.afterRender();await h.click('select','r1');await h.click('continue');await new Promise(r=>setTimeout(r,175));await h.click('select','r2');pending.resolve(base({status:'paused',candidates:[{id:'old',stage:'failed',body:{channel:{title:'OLD RESPONSE'}}}]}));await new Promise(r=>setTimeout(r,175));assert.ok(!h.root.innerHTML.includes('OLD RESPONSE'));assert.match(h.root.innerHTML,/r2/);assert.equal(h.calls.filter(([a])=>a==='screening.advance').length,1);h.ui.leave();});
test('safe evidence rejects YouTube redirect endpoints and credentials while preserving exact escaped citations',async()=>{const c=humanCandidate();c.body.evidence={docs:[{id:'bad',url:'https://youtube.com/redirect?q=javascript:alert(1)',text:'<script>source</script>'},{id:'cred',url:'https://user:pass@youtube.com/watch?v=abcdefghijk',text:'secret'},{id:'good',url:'https://youtube.com/watch?v=abcdefghijk',text:'quoted <title>'}]};c.body.assessment.evidence=[{source_id:'good',quote:'quoted <title>'}];const detail={innerHTML:''};const h=harness(()=>base({candidates:[c],candidateEvents:[]}));await h.ui.open('p1');h.ui.afterRender();await h.click('select','r1');await h.click('evidence','c1',{'[data-screening-detail="c1"]':detail});assert.ok(!detail.innerHTML.includes('href="https://youtube.com/redirect'));assert.ok(!detail.innerHTML.includes('href="https://user:pass'));assert.match(detail.innerHTML,/quoted &lt;title&gt;/);assert.match(detail.innerHTML,/href="https:\/\/youtube.com\/watch/);h.ui.leave();});

test('task drawer is available before any candidates and opening it does not execute a provider step', async () => {
  const h = harness(() => base({sourceType:'discover',status:'discovering',total:0,candidates:[],discovery:{phase:'search',queries:[],searchCalls:{reserved:0,limit:5,completed:0,unknown:0,remaining:5}},events:[{id:'plan-event',role:'planner',kind:'model',candidate_id:null,summary:{model:'actual-reported'}}]}));
  const dom = installAgentDom(document);
  try {
    await h.ui.open('p1'); await h.click('select','r1'); await h.click('agent_task');
    assert.match(h.root.innerHTML,/data-screening-action="agent_task"/);
    assert.match(dom.current.content.innerHTML,/actual-reported/); assert.match(dom.current.content.innerHTML,/搜索已预约 0 \/ 5/);
    assert.equal(h.calls.filter(([a])=>a==='screening.get').length,1);
    assert.equal(h.calls.filter(([a])=>['screening.plan','screening.advance'].includes(a)).length,0);
    assert.doesNotMatch(h.root.innerHTML,/class="agent-candidate"/);
  } finally {h.ui.leave();}
});

test('candidate drawer reads by candidate ID and uses the dedicated off-page event history', async () => {
  const c=humanCandidate();let gets=0;
  const h=harness(()=>++gets===1?base({candidates:[c]}):base({version:2,candidates:[{id:'other',stage:'collect',body:{}}],candidate:c,candidateEvents:[{id:'historic',candidate_id:'c1',role:'reviewer',kind:'model',summary:{model:'dedicated-history-model'}}]}));
  const dom=installAgentDom(document);
  try{
    await h.ui.open('p1');await h.click('select','r1');await h.click('agent_candidate','c1');
    assert.equal(h.calls.at(-1)[1].candidate_id,'c1');
    assert.match(dom.current.content.innerHTML,/dedicated-history-model/);
    assert.match(dom.current.content.innerHTML,/data-agent-candidate="c1"/);
    assert.doesNotMatch(dom.current.content.innerHTML,/data-agent-candidate="other"/);
    assert.match(h.root.innerHTML,/正在复核的达人（当前页之外）/);
  }finally{h.ui.leave();}
});

test('Escape closes the drawer and restores the same candidate opener after workspace repaint', async () => {
  const c=humanCandidate(),h=harness(()=>base({candidates:[c],candidate:c})),dom=installAgentDom(document);
  const opener=dom.node({screeningAction:'agent_candidate',candidate:'c1'});
  try{
    await h.ui.open('p1');await h.click('select','r1');
    await h.click('agent_candidate','c1',{'[data-screening-action="agent_candidate"][data-candidate="c1"]':opener});
    assert.equal(document.activeElement,dom.current.closeButton);
    dom.current.oncancel({preventDefault(){}});
    assert.equal(dom.current,undefined);assert.equal(document.activeElement,opener);
  }finally{h.ui.leave();}
});

test('leaving closes the drawer and a late detail response cannot overwrite the new task', async () => {
  const pending=defer();
  const h=harness((a,v)=>v?.candidate_id==='c1'?pending.promise:base({id:v?.run_id??'r1',candidates:[humanCandidate()]}));
  const dom=installAgentDom(document);
  try{
    await h.ui.open('p1');await h.click('select','r1');const request=h.click('agent_candidate','c1');
    await tick();assert.equal(dom.current.open,true);await h.ui.open('p2');assert.equal(dom.current,undefined);
    await h.click('select','r2');await h.click('agent_task');
    const current=dom.current;
    pending.resolve(base({candidate:humanCandidate({body:{channel:{title:'LATE_OLD_TITLE'}}})}));await request;
    assert.equal(dom.current,current);assert.doesNotMatch(dom.current.content.innerHTML,/LATE_OLD_TITLE/);
    assert.doesNotMatch(h.root.innerHTML,/LATE_OLD_TITLE/);
    assert.equal(h.calls.filter(([a])=>a==='screening.advance').length,0);
  }finally{h.ui.leave();}
});

test('automatic steps update the open drawer while retaining its scroll and close focus', async () => {
  const c=humanCandidate({stage:'research'});let advanced=false;
  const h=harness((a)=>{
    if(a==='screening.advance')advanced=true;
    const row=advanced?humanCandidate({version:5,body:{...c.body,research:{notes:['UPDATED_RESEARCH_NOTE'],missing:[]}}}):c;
    return base({status:advanced?'batch_complete':'running',version:advanced?2:1,candidates:[row],candidate:row,candidateEvents:advanced?[{id:'done',candidate_id:'c1',role:'researcher',kind:'model',summary:{model:'executed-model'}}]:[]});
  });
  const dom=installAgentDom(document);
  try{
    await h.ui.open('p1');await h.click('select','r1');await h.click('continue');await h.click('agent_candidate','c1');
    const modal=dom.current;modal.scroll.scrollTop=88;
    await new Promise(resolve=>setTimeout(resolve,180));
    assert.equal(dom.current,modal);assert.equal(modal.scroll.scrollTop,88);assert.equal(document.activeElement,modal.closeButton);
    assert.match(modal.content.innerHTML,/UPDATED_RESEARCH_NOTE/);assert.match(modal.content.innerHTML,/executed-model/);
    assert.equal(h.calls.filter(([a])=>a==='screening.advance').length,1);
  }finally{h.ui.leave();}
});

test('an older drawer read cannot roll back a candidate updated by an automatic step', async () => {
  const pending=defer(),c=humanCandidate({stage:'research'});
  const h=harness((a,v)=>{
    if(a==='screening.advance')return base({version:2,status:'batch_complete',candidates:[humanCandidate({version:6,body:{...c.body,assessment:{verdict:'consider',reason:'NEW_CONFIRMED_OUTPUT'}}})]});
    if(v?.candidate_id)return pending.promise;
    return base({candidates:[c]});
  });
  const dom=installAgentDom(document);
  try{
    await h.ui.open('p1');await h.click('select','r1');await h.click('continue');const opening=h.click('agent_candidate','c1');
    await new Promise(resolve=>setTimeout(resolve,180));
    pending.resolve(base({version:1,candidates:[c],candidate:humanCandidate({version:4,body:{...c.body,assessment:{verdict:'not_fit',reason:'STALE_OUTPUT'}}})}));
    await opening;
    assert.match(dom.current.content.innerHTML,/NEW_CONFIRMED_OUTPUT/);assert.doesNotMatch(dom.current.content.innerHTML,/STALE_OUTPUT/);
  }finally{h.ui.leave();}
});

test('compact confirmation focuses the note, Escape preserves the draft and returns focus to its opener', async () => {
  const c=humanCandidate(),h=harness(()=>base({candidates:[c],candidate:c})),dom=installAgentDom(document);
  const input=dom.node(),opener=dom.node({screeningAction:'prepare_attach',candidate:'c1'}),slot={innerHTML:''};
  const fields={'[data-screening-note="c1"]':input,'[data-screening-action="prepare_attach"][data-candidate="c1"]':opener,'[data-screening-confirm="c1"]':slot};
  try{
    await h.ui.open('p1');await h.click('select','r1');await h.click('prepare_attach','c1',fields);
    assert.equal(document.activeElement,input);note(h,'c1','KEEP_CONFIRMATION_DRAFT');
    let prevented=false;h.root.onkeydown({key:'Escape',preventDefault(){prevented=true;}});
    assert.equal(prevented,true);assert.equal(document.activeElement,opener);
    await h.click('prepare_attach','c1',fields);assert.match(slot.innerHTML,/KEEP_CONFIRMATION_DRAFT/);
    assert.equal(h.calls.filter(([a])=>a==='screening.attach').length,0);
  }finally{h.ui.leave();}
});

test('read-only users can inspect the collaboration drawer and failed reads hide unverified detail', async () => {
  for(const scenario of ['viewer','missing']){
    const h=harness((a,v)=>{
      if(scenario==='missing'&&v?.candidate_id)throw Object.assign(Error('记录已不可用'),{code:'NOT_FOUND'});
      return base({candidates:[humanCandidate({body:{channel:{title:'UNVERIFIED_DETAIL'}}})],candidate:humanCandidate()});
    },{id:'u',role:scenario==='viewer'?'viewer':'admin'});
    const dom=installAgentDom(document);
    try{
      await h.ui.open('p1');await h.click('select','r1');await h.click('agent_candidate','c1');
      assert.equal(dom.current.open,true);
      if(scenario==='missing'){assert.match(dom.current.content.innerHTML,/记录已不可用/);assert.doesNotMatch(dom.current.content.innerHTML,/UNVERIFIED_DETAIL/);}
      assert.equal(h.calls.filter(([a])=>!['screening.get','screening.status','screening.list'].includes(a)).length,0);
    }finally{h.ui.leave();}
  }
});

function editCriteria(h, product) {
  const form = {
    dataset: {screeningForm: 'rubric'},
    elements: {product: {value: product}, content_goal: {value: 'draft goal'}}
  };
  h.root.oninput({target: {dataset: {}, closest: () => form}});
}

test('criteria edits stay with their current run and never replace another project planner output', async () => {
  let activeProject = 'p1';
  const rubric = product => ({product, content_goal: 'planned goal'});
  const h = harness((action, input) => {
    if (action === 'screening.create') activeProject = input.project_id;
    return base({project_id: activeProject, status: 'needs_confirmation', settings: {}, rubric: rubric(activeProject + ' planned product')});
  });
  await h.ui.open('p1');
  h.ui.afterRender();
  await h.click('select', 'r1');
  editCriteria(h, 'P1 PRIVATE CRITERIA DRAFT');
  await h.click('list');
  assert.match(h.root.innerHTML, /P1 PRIVATE CRITERIA DRAFT/);
  await h.ui.open('p2');
  h.ui.afterRender();
  await h.submit({brief_override: 'p2 brief', input_text: '@valid'});
  assert.match(h.root.innerHTML, /p2 planned product/);
  assert.ok(!h.root.innerHTML.includes('P1 PRIVATE CRITERIA DRAFT'));
  h.ui.leave();
});

test('successful create retires its request ID before another identical explicit new task', async () => {
  const h = harness(() => base({status: 'needs_confirmation', settings: {}, rubric: {product: 'p', content_goal: 'goal'}}));
  const values = {brief_override: 'same brief', input_text: '@valid'};
  await h.ui.open('p1');
  h.ui.afterRender();
  await h.submit(values);
  await h.click('new');
  await h.submit(values);
  const ids = h.calls.filter(([a]) => a === 'screening.create').map(([, v]) => v.request_id);
  assert.equal(ids.length, 2);
  assert.notEqual(ids[0], ids[1]);
  h.ui.leave();
});

test('expired candidate from_aliases creates a fresh request even with identical brief and inputs', async () => {
  const values = {brief_override: 'same brief', input_text: '@valid'};
  const h = harness(() => base({brief: values.brief_override, candidates: [humanCandidate({stage: 'expired', body: {inputAliases: [values.input_text]}})]}));
  await h.ui.open('p1');
  h.ui.afterRender();
  await h.submit(values);
  await h.click('from_aliases', 'c1');
  await h.submit(values);
  const ids = h.calls.filter(([a]) => a === 'screening.create').map(([, v]) => v.request_id);
  assert.equal(ids.length, 2);
  assert.notEqual(ids[0], ids[1]);
  h.ui.leave();
});

test('late planner result cannot replace criteria for a newly opened project', async () => {
  const oldPlan = defer();
  let plans = 0;
  const h = harness(action => action === 'screening.plan' && ++plans === 1 ? oldPlan.promise : base({status: 'needs_confirmation', settings: {}, rubric: {product: 'P2 FRESH CRITERIA', content_goal: 'goal'}}));
  await h.ui.open('p1');
  h.ui.afterRender();
  const first = h.submit({brief_override: 'first', input_text: '@first'});
  await tick();
  await h.ui.open('p2');
  h.ui.afterRender();
  await h.submit({brief_override: 'second', input_text: '@second'});
  oldPlan.resolve(base({status: 'needs_confirmation', settings: {}, rubric: {product: 'OLD LATE CRITERIA', content_goal: 'old'}}));
  await first;
  assert.match(h.root.innerHTML, /P2 FRESH CRITERIA/);
  assert.ok(!h.root.innerHTML.includes('OLD LATE CRITERIA'));
  h.ui.leave();
});

test('unrelated candidate advance retains expanded evidence, merged events and human note focus/caret', async () => {
  const pending = defer();
  const reviewed = humanCandidate();
  const original = base({candidates: [reviewed, {id: 'working', stage: 'research', body: {}}]});
  const h = harness((action, input) => action === 'screening.advance' ? pending.promise : input.candidate_id ? {...original, candidateEvents: [{id: 'retained', candidate_id: 'c1', kind: 'step', summary: {reason: 'older retained event'}}]} : original);
  await h.ui.open('p1');
  h.ui.afterRender();
  await h.click('select', 'r1');
  await h.click('continue');
  await new Promise(r => setTimeout(r, 175));
  let textarea = null;
  const detail = {
    html: '',
    set innerHTML(value) {
      this.html = value;
      const match = value.match(/data-screening-note="c1"[^>]*>([^<]*)<\/textarea>/);
      textarea = match ? {
        dataset: {screeningNote: 'c1'},
        value: match[1], selectionStart: 0, selectionEnd: 0,
        focus() { document.activeElement = this; },
        setSelectionRange(start, end, direction) { this.selectionStart = start; this.selectionEnd = end; this.selectionDirection = direction; }
      } : null;
    },
    get innerHTML() { return this.html; }
  };
  await h.click('evidence', 'c1', {'[data-screening-detail="c1"]': detail});
  let rootHTML = h.root.innerHTML;
  Object.defineProperty(h.root, 'innerHTML', {
    get: () => rootHTML,
    set(value) { rootHTML = value; detail.innerHTML = ''; document.activeElement = null; }
  });
  h.root.querySelector = selector => selector === '[data-screening-detail="c1"]' ? detail : selector === '[data-screening-note="c1"]' ? textarea : null;
  h.root.contains = node => node === textarea;
  textarea.value = 'review note in progress';
  h.root.oninput({target: textarea});
  textarea.focus();
  textarea.setSelectionRange(4, 11, 'backward');
  const originalTextarea = textarea;
  pending.resolve(base({version: 2, status: 'batch_complete', candidates: [reviewed, {id: 'working', stage: 'analyze', body: {}}], events: [{id: 'new', candidate_id: 'c1', kind: 'step', summary: {reason: 'new relevant event'}}]}));
  await tick();
  assert.match(detail.innerHTML, /资料与依据/);
  assert.match(detail.innerHTML, /older retained event/);
  assert.match(detail.innerHTML, /new relevant event/);
  assert.notEqual(textarea, originalTextarea);
  assert.equal(textarea.value, 'review note in progress');
  assert.equal(document.activeElement, textarea);
  assert.equal(textarea.selectionStart, 4);
  assert.equal(textarea.selectionEnd, 11);
  assert.equal(textarea.selectionDirection, 'backward');
  h.ui.leave();
});

test('advance clears expanded details when their candidate expires or leaves the current page', async () => {
  for (const candidates of [[humanCandidate({stage: 'expired'})], []]) {
    const pending = defer();
    const original = base({candidates: [humanCandidate()]});
    const h = harness(action => action === 'screening.advance' ? pending.promise : original);
    await h.ui.open('p1');
    h.ui.afterRender();
    await h.click('select', 'r1');
    await h.click('continue');
    await new Promise(r => setTimeout(r, 175));
    const detail = {innerHTML: ''};
    await h.click('evidence', 'c1', {'[data-screening-detail="c1"]': detail});
    assert.match(detail.innerHTML, /资料与依据/);
    let rootHTML = h.root.innerHTML;
    Object.defineProperty(h.root, 'innerHTML', {
      get: () => rootHTML,
      set(value) { rootHTML = value; detail.innerHTML = ''; }
    });
    pending.resolve(base({version: 2, status: 'batch_complete', candidates}));
    await tick();
    assert.equal(detail.innerHTML, '');
    h.ui.leave();
  }
});
