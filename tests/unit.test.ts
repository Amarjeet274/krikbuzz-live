import test from "node:test";
import assert from "node:assert/strict";
import {
  fresh,
  applyDelivery,
  overs,
  rate,
  points,
  bucketFor,
  canPredict,
  factAnswer,
  abusive,
  randomDelivery,
} from "../server/src/domain.ts";
const legal = (batRuns: number, wicket = false) => ({
  kind: "legal" as const,
  batRuns,
  wicket,
});
test("wide and no-ball count runs, not legal balls, and lock predictions", () => {
  let s = fresh();
  let b = applyDelivery(s, { kind: "wide", batRuns: 0, wicket: false });
  assert.equal(b.next.runs, 1);
  assert.equal(b.next.legalBalls, 0);
  assert.equal(b.next.seq, 1);
  assert.equal(canPredict(b.next, 1, 1), false);
  assert.equal(canPredict(b.next, 1, 2), true);
  b = applyDelivery(b.next, { kind: "no-ball", batRuns: 4, wicket: false });
  assert.equal(b.next.runs, 6);
  assert.equal(b.next.legalBalls, 0);
  assert.equal(b.next.batters[0].runs, 4);
});
test("six legal deliveries close an over including extras", () => {
  let s = applyDelivery(fresh(), {
    kind: "wide",
    batRuns: 0,
    wicket: false,
  }).next;
  for (let i = 0; i < 5; i++) s = applyDelivery(s, legal(1)).next;
  const b = applyDelivery(s, legal(4));
  assert.equal(b.completedRuns, 10);
  assert.equal(b.settle, true);
  assert.equal(b.ball.score.overs, "1.0");
  assert.equal(b.next.overStarted, false);
  assert.equal(canPredict(b.next, 1, 2), true);
  assert.equal(b.next.overRuns, 0);
  assert.equal(b.next.seq, 7);
});
test("overs and run rate are based on legal balls", () => {
  assert.equal(overs(64), "10.4");
  assert.equal(rate(64, 64), 6);
  assert.equal(rate(5, 0), 0);
});
test("wickets, strike rotation and batter stats", () => {
  let s = fresh();
  s = applyDelivery(s, legal(1)).next;
  assert.equal(s.striker, 1);
  assert.equal(s.batters[0].runs, 1);
  s = applyDelivery(s, legal(0, true)).next;
  assert.equal(s.wickets, 1);
  assert.equal(s.striker, 2);
  assert.equal(s.batters[1].out, true);
  assert.equal(s.bowlers[0].wickets, 1);
});
test("innings loops after ten wickets; global seq never resets", () => {
  let s = fresh();
  for (let i = 0; i < 9; i++) s = applyDelivery(s, legal(0, true)).next;
  const b = applyDelivery(s, legal(0, true));
  assert.equal(b.ball.inningsEnd, true);
  assert.equal(b.ball.score.wickets, 10);
  assert.equal(b.next.innings, 2);
  assert.equal(b.next.seq, 10);
  assert.equal(b.next.runs, 0);
  assert.equal(b.next.previous?.wickets, 10);
  assert.equal(applyDelivery(b.next, legal(4)).ball.seq, 11);
});
test("20-over innings closes after 120 legal deliveries", () => {
  let s = fresh();
  for (let i = 0; i < 119; i++) s = applyDelivery(s, legal(0)).next;
  const b = applyDelivery(s, legal(6));
  assert.equal(b.ball.score.overs, "20.0");
  assert.equal(b.ball.score.runs, 6);
  assert.equal(b.next.innings, 2);
  assert.equal(b.next.seq, 120);
});
test("prediction scoring matrix and boundaries", () => {
  assert.equal(bucketFor(5), "0-5");
  assert.equal(bucketFor(6), "6-10");
  assert.equal(bucketFor(10), "6-10");
  assert.equal(bucketFor(11), "11+");
  assert.equal(points("0-5", "0-5"), 10);
  assert.equal(points("0-5", "6-10"), 3);
  assert.equal(points("0-5", "11+"), 0);
  assert.equal(points("11+", "6-10"), 3);
});
test("prediction windows reject past, distant and wrong innings", () => {
  const s = fresh();
  assert.equal(canPredict(s, 1, 1), true);
  assert.equal(canPredict(s, 1, 2), false);
  assert.equal(canPredict(s, 2, 1), false);
  assert.equal(canPredict(s, 1, 21), false);
});
test("grounded questions and unsupported refusal", () => {
  const s = applyDelivery(fresh(), legal(4)).next;
  assert.match(factAnswer(s, "Who is the top scorer?")!, /4 runs/);
  assert.match(factAnswer(s, "current run rate?")!, /24.00/);
  assert.equal(factAnswer(s, "Who won the World Cup yesterday?"), null);
  assert.equal(factAnswer(s, "Will the team win?"), null);
});
test("abuse fallback rejects insults and allows match banter", () => {
  assert.equal(abusive("you are an idiot"), true);
  assert.equal(abusive("what a glorious six!"), false);
});
test("long simulator run preserves invariants", () => {
  let s = fresh();
  for (let i = 1; i <= 3000; i++) {
    const result = applyDelivery(s, randomDelivery());
    s = result.next;
    assert.equal(s.seq, i);
    assert.ok(s.wickets < 10);
    assert.ok(s.legalBalls < 120);
    assert.equal(
      result.ball.score.runs,
      result.ball.score.bowlers.reduce((a, b) => a + b.runs, 0),
    );
  }
});
