import assert from 'node:assert/strict';
import test from 'node:test';
import { EduScrollStore } from '../store.ts';
import { ensureDemoAccount, verifyPassword } from './identity.ts';

test('ensureDemoAccount seeds eduscroll@gmail.com idempotently with valid scrypt credentials', () => {
  const memStore = new EduScrollStore(':memory:');
  const first = ensureDemoAccount(memStore, {});
  assert.ok(first);
  assert.equal(first.email, 'eduscroll@gmail.com');
  assert.equal(first.displayName, 'EduScroll');
  assert.equal(first.preferredLocale, 'ar');
  assert.equal(verifyPassword('EduScroll2026!', first.passwordSalt, first.passwordHash), true);
  assert.equal(verifyPassword('WrongPassword!', first.passwordSalt, first.passwordHash), false);

  const second = ensureDemoAccount(memStore, {});
  assert.ok(second);
  assert.equal(second.id, first.id);
});

test('ensureDemoAccount respects DEMO_ACCOUNT_ENABLED=false and DEMO_ACCOUNT_PASSWORD override', () => {
  const disabledStore = new EduScrollStore(':memory:');
  const skipped = ensureDemoAccount(disabledStore, { DEMO_ACCOUNT_ENABLED: 'false' });
  assert.equal(skipped, null);
  assert.equal(disabledStore.findUserByEmail('eduscroll@gmail.com'), undefined);

  const customStore = new EduScrollStore(':memory:');
  const custom = ensureDemoAccount(customStore, {
    DEMO_ACCOUNT_EMAIL: 'judge@eduscroll.test',
    DEMO_ACCOUNT_PASSWORD: 'CustomJudgePassword99!',
  });
  assert.ok(custom);
  assert.equal(custom.email, 'judge@eduscroll.test');
  assert.equal(verifyPassword('CustomJudgePassword99!', custom.passwordSalt, custom.passwordHash), true);
  assert.equal(verifyPassword('EduScroll2026!', custom.passwordSalt, custom.passwordHash), false);
});
