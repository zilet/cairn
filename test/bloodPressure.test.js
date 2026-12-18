import { beforeEach, test } from "node:test";
import assert from "node:assert/strict";
import { runWithTimeZone } from "../dist/tz.js";
import { bpSeries } from "../dist/repo/bp-series.js";
import { marker, repo, resetTables, seedHealthDoc } from "./_seed.js";

beforeEach(() => {
  resetTables("blood_pressure_readings", "health_documents", "health_directives");
});

test("bpRead separates clinic from home and compares disjoint repeated home series", () => {
  const row = (date, sys, source = "manual") => ({ measured_at: date, systolic: sys, diastolic: 75, source });
  const rows = [row("2026-03-01", 130), row("2026-03-02", 131), row("2026-03-03", 129),
    row("2026-10-01", 114), row("2026-10-02", 112), row("2026-10-03", 113), row("2026-10-04", 144, "mychart")];
  const read = repo.bpRead(rows);
  assert.equal(read.trajectory.from.systolic, 130);
  assert.equal(read.trajectory.to.systolic, 113);
  assert.equal(read.trajectory.dir, "improving");
  assert.match(read.read, /3 readings across 3 days/);
  assert.match(read.read, /Clinic reading 144\/75/);
  assert.equal(repo.bpRead(rows.slice(-2)).trajectory, null);
  assert.equal(repo.bpRead([rows[0], rows[0]]).home.days, 1);
});

test("bpRead flags an elevated reading without alarm", () => {
  repo.addBloodPressureReading({ measured_at: "2026-06-24T08:00", systolic: 134, diastolic: 86 });
  const read = repo.bpRead(repo.listBloodPressureReadings(12));
  assert.equal(read.category, "high");
  assert.equal(read.tone, "watch");
  assert.equal(read.trajectory, null);
});

test("manual BP readings are stored as point-in-time vitals and projected into markers", () => {
  const row = repo.addBloodPressureReading({
    measured_at: "2026-06-24T07:15",
    systolic: 128,
    diastolic: 78,
    pulse: 62,
    position: "seated",
  });
  assert.equal(row.measured_at, "2026-06-24 07:15:00");

  const rows = repo.listBloodPressureReadings();
  assert.equal(rows.length, 1);
  assert.equal(rows[0].systolic, 128);
  assert.equal(rows[0].pulse, 62);

  const { markers } = repo.getMarkerHistory();
  const sys = markers.find((m) => m.name === "Systolic BP");
  const dia = markers.find((m) => m.name === "Diastolic BP");
  const pulse = markers.find((m) => m.name === "Pulse");
  assert.ok(sys, "systolic BP appears as a marker");
  assert.ok(dia, "diastolic BP appears as a marker");
  assert.ok(pulse, "pulse appears as a marker when present");
  assert.equal(sys.latest.value, 128);
  assert.equal(dia.latest.value, 78);
  assert.equal(pulse.latest.value, 62);
  assert.equal(sys.group, "vitals");
  assert.equal(dia.group, "vitals");
  assert.equal(sys.latest.kind, "vitals");
});

test("imported MyChart-style BP strings split into systolic and diastolic markers", () => {
  seedHealthDoc("2026-06-20", [marker("Blood Pressure", "134/82", { unit: "mmHg" })], "other");
  const { markers } = repo.getMarkerHistory();
  const sys = markers.find((m) => m.name === "Systolic BP");
  const dia = markers.find((m) => m.name === "Diastolic BP");

  assert.ok(sys, "systolic marker created from 134/82");
  assert.ok(dia, "diastolic marker created from 134/82");
  assert.equal(sys.latest.value, 134);
  assert.equal(dia.latest.value, 82);
  assert.equal(sys.unit, "mmHg");
  assert.equal(dia.unit, "mmHg");
});

test("fallback BP timestamp uses the active device timezone for date and time", () => {
  const instant = new Date("2026-06-24T03:15:00Z");
  const measuredAt = runWithTimeZone("America/Los_Angeles", () => repo.normalizeBpMeasuredAt(null, instant));
  assert.equal(measuredAt, "2026-06-23 20:15:00");
});

test("BP readings participate in connected-brain directive derivation", () => {
  repo.addBloodPressureReading({
    measured_at: "2026-06-24T07:15",
    systolic: 138,
    diastolic: 84,
  });

  const out = repo.deriveDirectives();
  const markers = out.directives.map((d) => d.marker);
  assert.ok(markers.includes("Systolic BP") || markers.includes("Diastolic BP"));
});

test("BP validation rejects implausible or inverted readings", () => {
  assert.throws(
    () => repo.addBloodPressureReading({ systolic: 78, diastolic: 90 }),
    /diastolic must be below systolic/
  );
  assert.throws(
    () => repo.addBloodPressureReading({ systolic: 310, diastolic: 90 }),
    /systolic and diastolic BP required/
  );
});

test("bloodPressureHistory preserves id and note and bpSeries summarizes clinic series", () => {
  repo.addBloodPressureReading({
    measured_at: "2026-06-20T09:00",
    systolic: 138,
    diastolic: 86,
    source: "clinic",
    note: "office cuff",
  });
  repo.addBloodPressureReading({
    measured_at: "2026-06-24T08:00",
    systolic: 142,
    diastolic: 88,
    source: "mychart",
    note: "follow-up visit",
  });
  const history = repo.bloodPressureHistory();
  assert.equal(history.length, 2);
  assert.equal(typeof history[0].id, "number");
  assert.equal(history[0].note, "follow-up visit");
  assert.equal(history[1].note, "office cuff");

  const read = repo.bpRead(history);
  assert.equal(read.home, null);
  assert.equal(read.clinic_series.systolic, 140);
  assert.equal(read.clinic_series.diastolic, 87);
  assert.equal(read.clinic_series.readings, 2);
  assert.equal(read.clinic_series.days, 2);
  assert.equal(read.clinic_series.start, "2026-06-20");
  assert.equal(read.clinic_series.at, "2026-06-24");
  assert.equal(read.label, "Clinic average");
});

test("bpRead emits white_coat_note when settled home average is >= 10 mmHg below clinic systolic", () => {
  const row = (date, sys, dia = 74, source = "manual") => ({ measured_at: date, systolic: sys, diastolic: dia, source });
  const settledWithWhiteCoat = [
    row("2026-06-01", 116),
    row("2026-06-02", 118),
    row("2026-06-03", 114),
    row("2026-06-04", 136, 84, "mychart"),
    row("2026-06-05", 140, 86, "clinic"),
  ];
  const whiteCoatRead = repo.bpRead(settledWithWhiteCoat);
  assert.match(whiteCoatRead.white_coat_note, /white-coat/i);

  // Unsettled home series (only 2 days) must not emit white_coat_note.
  const unsettled = [row("2026-06-01", 116), row("2026-06-02", 118), row("2026-06-04", 140, 86, "clinic")];
  assert.equal(repo.bpRead(unsettled).white_coat_note, null);

  // Latest clinic normalized (< 10 mmHg over home) must not emit white_coat_note.
  const normalizedClinic = [
    row("2026-06-01", 116),
    row("2026-06-02", 118),
    row("2026-06-03", 114),
    row("2026-06-04", 142, 84, "clinic"),
    row("2026-06-10", 120, 76, "clinic"),
  ];
  assert.equal(repo.bpRead(normalizedClinic).white_coat_note, null);
});

test("bpRead broadens improving trajectory for drops from elevated/high baseline and classifies clinic-only readings", () => {
  const row = (date, sys, dia = 76, source = "manual") => ({ measured_at: date, systolic: sys, diastolic: dia, source });
  const rows = [
    row("2026-03-01", 148, 90),
    row("2026-03-02", 147, 89),
    row("2026-03-03", 149, 91),
    row("2026-06-01", 124, 78),
    row("2026-06-02", 123, 77),
    row("2026-06-03", 125, 79),
  ];
  const dropRead = repo.bpRead(rows);
  assert.equal(dropRead.category, "elevated");
  assert.equal(dropRead.trajectory.dir, "improving");

  const clinicOnly = repo.bpRead([row("2026-06-15", 115, 72, "clinic")]);
  assert.equal(clinicOnly.home, null);
  assert.equal(clinicOnly.category, "optimal");
  assert.equal(clinicOnly.tone, "strong");
  assert.equal(clinicOnly.label, "Clinic reading");
  assert.equal(clinicOnly.white_coat_note, null);
});

test("bpSeries ignores malformed/non-array inputs safely", () => {
  const empty = bpSeries(null);
  assert.equal(empty.home, null);
  assert.equal(empty.clinic, null);
  const filtered = bpSeries([
    null,
    { id: 1, measured_at: "bad-date", systolic: 120, diastolic: 80, source: "manual" },
    { id: 2, measured_at: "2026-06-01T08:00", systolic: "122", diastolic: "78", source: "manual" },
  ]);
  assert.equal(filtered.home.systolic, 122);
  assert.equal(filtered.home.diastolic, 78);
});
