import { performance } from "node:perf_hooks";
import { analyze, lexicalIndex } from "../../src/lib/regulatory/analysis";
import { seedWorkspaceDemo } from "../../src/lib/regulatory/demo";
import { checkSpan } from "../../src/lib/regulatory/span";
import { exportIndex, restoreIndex, WarmIndex } from "../../src/lib/regulatory/persistent-index";
import { recoverRun } from "../../src/lib/regulatory/recovery";
import { retrieveImpact } from "../../src/lib/regulatory/retrieval";
import { canonical, sha, type Regulation, type Run, type Unit } from "../../src/lib/regulatory/model";
import { execute, proposalHash } from "../../src/lib/regulatory/workflow";
import { document, law, now, on } from "../phase-ii/fixtures";
import oldSet from "../phase-iii/public-final.json";
import holdout from "./public-final.json";
import { readFileSync } from "node:fs";
import frozen from "./frozen-policy.json";

const methods = ["A", "B", "C", "D", "E"] as const;
type Method = typeof methods[number];
type Evaluation = {
  id: string; before: Regulation; after: Regulation; docs: Awaited<ReturnType<typeof document>>[];
  positives: Set<string>; passages: Set<string> | null;
};
const ratio = (a: number, b: number) => b ? a / b : null;
const quantiles = (samples: number[]) => {
  const sorted = [...samples].sort((a,b) => a-b);
  const quantile = (p: number) => sorted[Math.ceil(p * sorted.length) - 1] ?? null;
  return { p50: quantile(.5), p95: quantile(.95), p99: quantile(.99) };
};

async function regression(): Promise<Evaluation[]> {
  const docs = await Promise.all(oldSet.documents.map(d => document(d.id, d.title, d.excerpt, d.service)));
  return oldSet.queries.map(q => {
    const regs = q.regulations.map((version, i) => {
      const unit = (i ? q.after : q.before) as Unit | null;
      return { ...law(version, unit?.text ?? "", version.effective_date, q.service, unit ? [unit] : []), ...version, source: "egov" as const };
    });
    return { id: q.id, before: regs[0], after: regs[1], docs, passages: null,
      positives: new Set(Object.entries(q.labels).filter(([, value]) => value.label !== "NO_IMPACT").map(([key]) => key)) };
  });
}

async function finalSet(): Promise<Evaluation[]> {
  const docs = await Promise.all(holdout.documents.map(d => document(d.id, d.title,
    d.passages.map(p => p.text).join("\n"), d.service)));
  return holdout.sources.flatMap(group => group.queries.map(q => {
    const regs = group.versions.map((version, i) => {
      const unit = (i ? q.after : q.before) as Unit | null;
      return { ...law({ ...version, document_id: group.id }, unit?.text ?? "", version.effective_date,
        group.service, unit ? [unit] : []), ...version, source: "egov" as const };
    });
    const positiveDoc = docs.find(doc => doc.document_id === q.positive)!;
    return { id: q.id, before: regs[0], after: regs[1], docs, positives: new Set([q.positive]),
      passages: new Set(q.positivePassages.map(index => positiveDoc.segments[index]?.segment_id).filter((x): x is string => !!x)) };
  }));
}

function review(input: Evaluation, method: Method) {
  const { before, after, docs, id } = input;
  if (method === "A") return analyze(before, after, docs, on, id);
  if (method === "B") return retrieveImpact(before, after, docs, on, id);
  return recoverRun(before, after, docs, on, id, {}, method === "C" ? "union" : method === "D" ? "recovery" : "integrated");
}

function score(inputs: Evaluation[]) {
  return Object.fromEntries(methods.map(method => {
    let tp = 0, fp = 0, fn = 0, positives = 0, candidateTP = 0, recallK = 0, queueSize = 0;
    let pTP = 0, pFP = 0, pFN = 0;
    const failures: { query: string; documentId: string; expected: boolean }[] = [];
    const times: number[] = [];
    for (const input of inputs) {
      let run: Run | undefined;
      for (let repeat = 0; repeat < 6; repeat++) {
        const start = performance.now();
        run = review(input, method);
        times.push(performance.now() - start);
      }
      const hitRows = run!.impacts.filter(item => item.kind !== "NO_IMPACT");
      const hit = [...new Set(hitRows.map(item => item.documentId))];
      const candidatePool = new Set((run!.recovery?.candidates ?? run!.obligationEvidence?.candidates ?? run!.impacts).map(item => item.documentId));
      for (const doc of input.docs) {
        const key = doc.document_id;
        const expected = input.positives.has(key);
        const observed = hit.includes(key);
        if (expected) {
          positives++;
          if (candidatePool.has(key)) candidateTP++;
          if (hit.slice(0, 5).includes(key)) recallK++;
          if (observed) tp++; else fn++;
        } else if (observed) fp++;
        if (expected !== observed) failures.push({ query: input.id, documentId: key, expected });
      }
      if (input.passages) {
        const positions = new Set(hitRows.map(row => row.segmentId));
        for (const position of input.passages) { if (positions.has(position)) pTP++; else pFN++; }
        pFP += [...positions].filter(position => !input.passages!.has(position)).length;
      }
      queueSize += hitRows.length;
    }
    return [method, { document: {tp,fp,fn,precision:ratio(tp,tp+fp),recall:ratio(tp,tp+fn),f1:ratio(2*tp,2*tp+fp+fn),
      candidateRecall:ratio(candidateTP,positives),recallAt5:ratio(recallK,positives)},
      passage: inputs.some(i => i.passages) ? {tp:pTP,fp:pFP,fn:pFN,f1:ratio(2*pTP,2*pTP+pFP+pFN)} : null,
      queueSize, timingMs: quantiles(times), externalCalls: 0, paidCost: 0, failures }];
  }));
}

async function edits() {
  let retained = 0, unchanged = 0, correct = 0, verifiedQuotes = 0, denied = 0, missed = 0, wrong = 0, applyWithoutApproval = 0;
  const editPairs = [["30日間","60日間"], ["32日間","45日間"], ["30日間","30営業日"], ["30日間","三十日間"]];
  for (const [a,b] of editPairs) {
    const state = await seedWorkspaceDemo(now);
    const lawTitle = "架空市点検要領";
    state.regulations = [law({ document_id:"synthetic-span", version_id:"v1", title:lawTitle },
      "第3条 点検記録は"+a+"保存する。", "2024-01-01", "通所介護"),
      law({ document_id:"synthetic-span", version_id:"v2", title:lawTitle },
      "第3条 点検記録は"+b+"保存する。", "2025-01-01", "通所介護")];
    const base = await document("actual","架空手順",lawTitle+"第3条に従う。点検記録は"+a+"保存する。\n台帳はそのまま保管する。","通所介護");
    const decoy = await document("decoy","参考",lawTitle+"第3条の最新版を確認する。","通所介護");
    state.documents = [base,decoy];
    const actor = { id:"synthetic-iv", role:"reviewer" as const };
    await execute(state, actor, {action:"analyze",before:"v1",after:"v2",engine:"recovery"}, now,on);
    const run=state.runs[0], impact=run.impacts.find(item=>item.kind==="DIRECT_IMPACT");
    if (!impact) { missed++; continue; }
    if (impact.documentId !== base.document_id) { wrong++; continue; }
    await execute(state,actor,{action:"propose",runId:run.id,changeId:impact.changeId,segmentId:impact.segmentId},now,on);
    const proposal=state.proposals[0], proposalId=proposal.patch.proposal_id;
    try { await execute(state,actor,{action:"apply",proposalId},now,on); applyWithoutApproval++; }
    catch (error) { if ((error as Error).message !== "APPROVAL_REQUIRED") throw error; denied++; }
    const expected=base.segments[0].text.replace(a,b);
    const span=proposal.span!;
    checkSpan(span,base,base.segments[0],expected,span.evidence_ids);
    await execute(state,actor,{action:"review",decision:"approve",proposalId,confirmed:true,decisionHash:proposalHash(proposal),
      reason:"架空データの確認"},now,on);
    const result=await execute(state,actor,{action:"apply",proposalId},now,on);
    const revised=state.documents.find(item=>item.document_version===result.afterVersion)!;
    if (revised.segments[0].text===expected) correct++; else wrong++;
    verifiedQuotes+=proposal.patch.source_citations.filter(c=>state.regulations.some(r=>r.version_id===c.version_id &&
      r.normalized_content.some(u=>u.path===c.path && u.text===c.quote))).length;
    unchanged++;
    if (revised.segments[1].content_hash===base.segments[1].content_hash) retained++;
  }
  return { cases:editPairs.length, correct, wrong, missed, verifiedQuotes, expectedQuotes:editPairs.length*2, retained, unchanged,
    deniedUnapproved:denied, appliedUnapproved:applyWithoutApproval };
}

async function indexes(input: Evaluation) {
  const change = review(input,"A").changes.find(item=>item.substantive)!;
  const rows = [];
  for(const size of [100,500,1000,5000,10000]) for(const rate of [.01,.10]) {
    const before: Evaluation["docs"] = [], after: Evaluation["docs"] = [];
    for(let offset=0;offset<size;offset+=500) {
      const old = Array.from({length:Math.min(500,size-offset)},(_,i)=>"点検内容"+(offset+i)+"は通所記録で共有する。");
      const updated = old.map((v,i)=>(offset+i)%Math.round(1/rate)===0 ? v.replace("通所記録","変更記録"):v);
      before.push(await document("scale-"+offset,"合成",old.join("\n"),"規模試験"));
      after.push(await document("scale-"+offset,"合成",updated.join("\n"),"規模試験","next-"+offset));
    }
    const groups=Array.from({length:Math.ceil(size/5000)},(_,i)=>({prior:before.slice(i*10,(i+1)*10),next:after.slice(i*10,(i+1)*10)}));
    const trials = Array.from({length:8},()=>({full:0,warm:0,persistent:0,parseMs:0,restoreMs:0,serializedMs:0,indexMs:0,byteCount:0,fullEmbeddings:0,incrementalEmbeddings:0}));
    let equivalent = true;
    for (const [shard, group] of groups.entries()) {
      const scope="bench-"+shard;
      const primed=restoreIndex([],group.prior,scope);
      lexicalIndex(group.prior,primed.cache,scope);
      const cache=new WarmIndex();
      cache.publish(primed,1);
      const snapshot=exportIndex(primed,group.prior);
      for(const row of trials) {
        let start=performance.now();
        const full=lexicalIndex(group.next);
        row.full+=performance.now()-start;
        start=performance.now();
        const warm=cache.read(scope)!;
        const warmIndex=lexicalIndex(group.next,warm.cache,scope);
        row.warm+=performance.now()-start;
        const encodedStart=performance.now(), wire=JSON.stringify(snapshot);
        row.serializedMs+=performance.now()-encodedStart;
        row.byteCount+=Buffer.byteLength(wire);
        start=performance.now();
        const payload=JSON.parse(wire);
        const parsed=performance.now();
        const restored=restoreIndex(payload,group.next,scope);
        const indexed=performance.now();
        const persistent=lexicalIndex(group.next,restored.cache,scope);
        const done=performance.now();
        row.parseMs+=parsed-start; row.restoreMs+=indexed-parsed; row.indexMs+=done-indexed; row.persistent+=done-start;
        row.fullEmbeddings+=full.stats.embedded; row.incrementalEmbeddings+=persistent.stats.embedded;
        const ranking=(idx:typeof full)=>idx.candidates(input.before,input.after,change).map(value=>[value.segment.segment_id,value.bm25,value.vector]);
        equivalent &&= canonical(ranking(full))===canonical(ranking(warmIndex)) && canonical(ranking(full))===canonical(ranking(persistent));
      }
    }
    rows.push({size,rate,shards:groups.length,samples:trials.length,equivalent,
      bytes:trials[0].byteCount, embeddings:{full:trials[0].fullEmbeddings,incremental:trials[0].incrementalEmbeddings},
      timingMs:Object.fromEntries((["full","warm","persistent","parseMs","restoreMs","serializedMs","indexMs"] as const)
        .map(k=>[k,quantiles(trials.map(row=>row[k]))])),
      databaseMs:null,networkMs:null });
  }
  return rows;
}

async function main() {
  if (sha(readFileSync("src/lib/regulatory/recovery.ts")) !== frozen.policySha ||
      sha(readFileSync("evaluation/phase-iv/public-final.json")) !== frozen.datasetSha) throw new Error("Phase IV held-out evaluation policy or labels changed");
  const [previous, latest] = await Promise.all([regression(), finalSet()]);
  const result = { version:"phase-iv/1", node:process.version,
    scope:{regressionPairs:previous.length*previous[0].docs.length,finalPairs:latest.length*latest[0].docs.length,
      publicRewriteMeasured:false, humanWorkloadMeasured:false},
    regression:score(previous), publicFinal:score(latest),
    syntheticRewrite:await edits(), index:await indexes(previous[0]) };
  console.log(JSON.stringify(result,null,2));
}
void main().catch(error=>{console.error(error);process.exitCode=1;});
