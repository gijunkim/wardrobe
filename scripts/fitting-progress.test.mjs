import test from 'node:test';
import assert from 'node:assert/strict';
import {consumeProgress,progressLines,catalogProgress,clearProgress} from './fitting-progress.mjs';
test('progress only exposes fixed stages and discards private tool payloads',()=>{
 const receive=progressLines(e=>consumeProgress('job',e));
 receive('{"type":"turn.st');receive('arted"}\n');
 receive(JSON.stringify({type:'item.started',item:{type:'mcp_tool_call',tool:'image_gen',arguments:'private input',result:'private image'}})+'\n');
 const c={tryOns:[{id:'job',status:'running'}]};
 const shown=catalogProgress(c);
 assert.equal(shown.tryOns[0].progress.stage,'generating');
 assert.equal(JSON.stringify(shown).includes('private'),false);
 assert.equal(c.tryOns[0].progress,undefined);
 clearProgress('job');assert.equal(catalogProgress(c).tryOns[0].progress,null);
});
test('oversized and malformed events do not prevent subsequent progress',()=>{
 const events=[];const receive=progressLines(e=>events.push(e));
 receive('x'.repeat(300000));receive('\ninvalid\n{"type":"turn.started"}\n');
 assert.deepEqual(events,[{type:'turn.started'}]);
});

test('Codex 0.177.3 turn and commentary events advance progress without exposing text', () => {
  const stage = () => catalogProgress({ tryOns: [{ id: 'new' }] }).tryOns[0].progress.stage;
  for (const event of [
    { type: 'item.completed', item: { type: 'agent_message', phase: 'commentary', text: 'secret' } },
    ...['imageGeneration', 'image_generation'].map(type => ({ type: 'item.started', item: { type } })),
  ]) {
    consumeProgress('new', { type: 'turn.started' });
    assert.equal(stage(), 'creating');
    consumeProgress('new', event);
    assert.equal(stage(), 'generating');
    clearProgress('new');
  }
});
