import { expect, it } from 'vitest';
import { assertCompleteTap } from '../../scripts/sql-test-results.ts';

it('accepts only a complete positive SQL plan, ignoring psql status lines', () => {
  expect(() => { assertCompleteTap('BEGIN\n1..2\nok 1 - positive control\nok 2 - access denied\nROLLBACK\n'); }).not.toThrow();
});
it.each(['', '1..25\n', '1..2\nok 1 - partial\n', '1..1\nnot ok 1 - denied\n', '1..1\nok 1 # SKIP dependency\n', '1..1\nok 1 # TODO later\n', '1..0\n', '1..2\nok 1\nok 1\n', '1..1\nok 1\nBail out!\n', '1..1\n1..1\nok 1\n'])('rejects incomplete or nonpassing TAP %j', (tap: string) => {
  expect(() => { assertCompleteTap(tap); }).toThrow();
});
