import test from 'node:test';
import assert from 'node:assert/strict';
import {requestOrigin} from './access-policy.mjs';
const remote='https://example.tail123.ts.net';
test('exact private origin and localhost only',()=>{
 assert.equal(requestOrigin({host:'example.tail123.ts.net',origin:remote},remote),remote);
 assert.equal(requestOrigin({host:'localhost:5187'}), 'http://localhost:5187');
 assert.equal(requestOrigin({host:'evil.test',origin:remote},remote),null);
 assert.equal(requestOrigin({host:'example.tail123.ts.net',origin:'https://evil.test'},remote),null);
 assert.equal(requestOrigin({host:'example.tail123.ts.net'}),null);
 assert.equal(requestOrigin({host:'localhost:5187',origin:remote},remote),null);
});
