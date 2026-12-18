import { test } from 'node:test';
import assert from 'node:assert/strict';
import { boot, Client } from './helper.js';

test('chat endpoint requires login and answers a signed-in student', async () => {
  const { base, close } = await boot();
  try {
    const anon = new Client(base);
    assert.equal((await anon.post('/api/student/chat', { messages: [{ role: 'user', content: 'hi' }] })).status, 401);

    const c = new Client(base);
    const login = await c.post('/api/student/auth/login', { email: 'student@campus.test', password: 'Student#12345' });
    assert.equal(login.status, 200);
    const ok = await c.post('/api/student/chat', {
      messages: [{ role: 'user', content: 'When is my next bus?' }],
      lang: 'en',
    });
    // tests run without an AI key: the chat must say so (409 ai_disabled), never answer with canned text
    assert.equal(ok.status, 409);
    assert.equal(ok.body.code, 'ai_disabled');
    assert.equal(ok.body.reply, undefined);
    assert.equal((await c.post('/api/student/chat', { messages: [] })).status, 400);
  } finally {
    await close();
  }
});
