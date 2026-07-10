import { test } from 'node:test';
import assert from 'node:assert/strict';
import { PromptBuilder } from '../src/llm/prompt.js';

test('getRole maps sender presence to user/assistant', () => {
  const p = new PromptBuilder('role text');
  assert.equal(p.getRole('alice'), 'user');
  assert.equal(p.getRole(null), 'assistant');
});

test('inline role string is used verbatim when not a file path', () => {
  const p = new PromptBuilder('be helpful');
  assert.equal(p.role, 'be helpful');
});

test('getChatMLPrompt builds system + alternating roles', () => {
  const p = new PromptBuilder('SYS');
  const msgs = p.getChatMLPrompt('ARTICLE', [
    { senderId: 'alice', message: 'question' },
    { senderId: null, message: 'answer' },
  ]);
  assert.equal(msgs[0].role, 'system');
  assert.match(msgs[0].content, /SYS/);
  assert.match(msgs[0].content, /ARTICLE/);
  assert.deepEqual(
    msgs.slice(1).map((m) => m.role),
    ['user', 'assistant']
  );
  assert.equal(msgs[1].content, 'question');
});

test('no system message when role and article empty', () => {
  const p = new PromptBuilder('');
  const msgs = p.getChatMLPrompt(null, [{ senderId: 'a', message: 'hi' }]);
  assert.equal(msgs[0].role, 'user');
});

test('getQwenPrompt emits im_start markers', () => {
  const p = new PromptBuilder('SYS');
  const out = p.getQwenPrompt('ART', [{ senderId: 'a', message: 'q' }]);
  assert.match(out, /<\|im_start\|>system/);
  assert.match(out, /<\|im_start\|>assistant/);
});
