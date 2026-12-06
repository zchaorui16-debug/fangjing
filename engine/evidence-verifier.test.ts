import {test} from "node:test";
import assert from "node:assert/strict";
import {verifyAnswerEvidence,historyDemand} from "./evidence-verifier.ts";
import {mockMessage} from "./fixtures.ts";
test("natural price questions probe history, while purchase evidence cannot establish a price",async()=>{
 assert(historyDemand("我买那张卡花了多少钱？").probe);
 const source={...mockMessage("card","我在书店买了一张观展卡。"),version:1,deletedAt:null};
 const result=await verifyAnswerEvidence("我买那张卡花了多少钱？",[source],{allowedSubjects:[source.subjectId],current:()=>source,excluded:new Set(),adapter:{async evaluate(){return {needHistory:true,support:[{id:source.id,version:1,start:0,end:source.content.length,status:"supported",reason:"fake model",subjectId:source.subjectId,eventAt:source.eventAt}]};}}});
 assert(!result.decisions[0].allowInjection);
 assert(result.decisions[0].reasons.includes("purchase-does-not-prove-price"));
});
test("a model cannot crop negation, change source versions, or bypass source permissions",async()=>{
 const source={...mockMessage("negative","我不喜欢安静的餐厅。"),version:2,deletedAt:null};
 const proposal={id:source.id,version:2,start:2,end:10,status:"supported",reason:"fake",subjectId:source.subjectId,eventAt:source.eventAt};
 const options={allowedSubjects:[source.subjectId],current:()=>source,excluded:new Set<string>(),adapter:{async evaluate(){return {needHistory:true,support:[proposal]};}}};
 const result=await verifyAnswerEvidence("我喜欢怎样的餐厅？",[source],options);
 assert(!result.decisions[0].allowInjection);
 assert(result.decisions[0].reasons.includes("span-loses-negation-scope"));
 const denied=await verifyAnswerEvidence("我喜欢怎样的餐厅？",[source],{...options,allowedSubjects:[]});
 assert.equal(denied.decisions.length,0);
 const stale=await verifyAnswerEvidence("我喜欢怎样的餐厅？",[source],{...options,current:()=>({...source,version:3})});
 assert(!stale.decisions[0].citationValid);
});
