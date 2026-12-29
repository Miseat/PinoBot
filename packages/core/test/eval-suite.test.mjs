import test from 'node:test';
import assert from 'node:assert/strict';
import { runEvalSuite } from '../../../ops/run-eval.mjs';

test('Eval Suite: 64 例离线行为与红队安全评测全部通过（100%）', async () => {
  const report = await runEvalSuite();
  assert.ok(report.total >= 60, `评测用例应 >= 60，实际 ${report.total}`);
  assert.equal(report.failed, 0, `存在失败用例: ${report.failures.map((f) => `${f.name}: ${f.error}`).join('; ')}`);
  assert.equal(report.securityPassed, report.securityTotal);
});
