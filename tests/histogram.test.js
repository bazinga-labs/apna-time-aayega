import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  chartPointsFromAnalysis,
  commuteChartModel,
  sampleLeaveTimes,
  trafficBand,
} from '../src/lib/histogram.js';

const MIN = 60_000;

test('trafficBand compares a drive with Google usual time', () => {
  const usual = 30 * 60;
  assert.equal(trafficBand(30 * 60, usual), 'usual');
  assert.equal(trafficBand(27 * 60, usual), 'usual');
  assert.equal(trafficBand(40 * 60, usual), 'slower');
  assert.equal(trafficBand(50 * 60, usual), 'heavy');
  assert.equal(trafficBand(70 * 60, usual), 'jammed');
  assert.equal(trafficBand(40 * 60, null), 'unknown');
});

test('sampleLeaveTimes keeps the required grid and fills the gap from now', () => {
  const from = Date.parse('2026-12-02T18:00:00Z');
  const end = from + 8 * 60 * MIN;
  const required = [];
  for (let t = end - 90 * MIN; t <= end; t += 15 * MIN) required.push(t);
  const times = sampleLeaveTimes({ fromMs: from, endMs: end, required, maxPoints: 12 });
  for (const t of required) assert.ok(times.includes(t), 'window slots stay on the chart');
  assert.ok(times.length <= 12);
  assert.ok(times[0] < required[0], 'the open stretch before the window is sampled');
  assert.equal(times.at(-1), end);
  assert.deepEqual(sampleLeaveTimes({ fromMs: end, endMs: end, required }), []);
});

test('a required grid longer than the cap is not thinned', () => {
  const from = 0;
  const required = Array.from({ length: 20 }, (_, i) => (i + 1) * 15 * MIN);
  const times = sampleLeaveTimes({ fromMs: from, endMs: required.at(-1), required, maxPoints: 8 });
  assert.deepEqual(times, required);
});

test('commuteChartModel scales bars to the slowest leave time and marks the best one', () => {
  const eight = new Date(2026, 11, 2, 8, 0).getTime();
  const points = [
    { departTimeMs: eight, isNow: true, durationSeconds: 40 * 60, staticDurationSeconds: 30 * 60 },
    { departTimeMs: eight + 30 * MIN, isNow: false, durationSeconds: 30 * 60, staticDurationSeconds: 30 * 60 },
    { departTimeMs: eight + 60 * MIN, isNow: false, durationSeconds: 70 * 60, staticDurationSeconds: 30 * 60 },
  ];
  const model = commuteChartModel(points, { bestDepartTimeMs: eight + 30 * MIN });
  assert.equal(model.maxMinutes, 70);
  assert.deepEqual(model.bars.map((bar) => bar.leave), ['Now', '8:30', '9:00']);
  assert.deepEqual(model.bars.map((bar) => bar.band), ['slower', 'usual', 'jammed']);
  assert.equal(model.bars[2].heightPct, 100);
  assert.equal(model.bars[1].isBest, true);
  assert.match(model.bars[1].title, /Leave 8:30\sAM: 30 min/);
  assert.match(model.bars[0].title, /Usual 30 min/);
});

test('chartPointsFromAnalysis reads a chart, or older slot results', () => {
  const depart = new Date(2026, 11, 2, 9, 0).getTime();
  const fromChart = chartPointsFromAnalysis({
    chart: [{ departTimeMs: depart, isNow: false, durationSeconds: 1200, staticDurationSeconds: 1000 }],
    slots: [],
  });
  assert.equal(fromChart.length, 1);
  const fromSlots = chartPointsFromAnalysis({
    checkedAtMs: depart,
    nowDurationSeconds: 1800,
    nowTrafficDelaySeconds: 600,
    slots: [{ departTimeMs: depart + MIN, durationSeconds: 1500, trafficDelaySeconds: 0, isNow: false }],
  });
  assert.equal(fromSlots[0].isNow, true);
  assert.equal(fromSlots[0].staticDurationSeconds, 1200);
  assert.equal(fromSlots[1].staticDurationSeconds, 1500);
});
