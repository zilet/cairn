// @ts-check
// Progress chart palette and canvas drawing primitives.

// Axis words are Martian Mono, small (Atelier v2 charts); the system mono stands in
// until the face has loaded.
const CHART_AXIS_FONT = `9px "Martian Mono", ui-monospace, "SF Mono", Menlo, monospace`;

function withAlpha(hex: unknown, alpha: number): string {
  let value = String(hex || "").trim().replace("#", "");
  if (value.length === 3) value = value.split("").map((part) => part + part).join("");
  if (value.length < 6) return `rgba(0,0,0,${alpha})`;
  const r = Number.parseInt(value.slice(0, 2), 16);
  const g = Number.parseInt(value.slice(2, 4), 16);
  const b = Number.parseInt(value.slice(4, 6), 16);
  return `rgba(${r},${g},${b},${alpha})`;
}

function chartColors(): ProgressChartPalette {
  const styles = getComputedStyle(document.documentElement);
  const value = (name: string, fallback: string): string => styles.getPropertyValue(name).trim() || fallback;
  return {
    accent: value("--accent", "#b4552d"),
    sage: value("--sage", "#6e7f5c"),
    gold: value("--gold", "#c9a86a"),
    ink: value("--ink", "#211d17"),
    paper: value("--paper", "#f4efe7"),
    card: value("--card", "#fffdf8"),
    line2: value("--line-2", "#d8cfbd"),
    label: value("--muted", "#746c5c"),
  };
}

function progressChartTracePath(
  ctx: CanvasRenderingContext2D,
  xs: number[],
  ys: number[],
  slopes: number[],
  count: number,
): void {
  ctx.beginPath();
  ctx.moveTo(xs[0], ys[0]);
  for (let index = 0; index < count - 1; index++) {
    const dx = (xs[index + 1] - xs[index]) / 3;
    ctx.bezierCurveTo(
      xs[index] + dx,
      ys[index] + slopes[index] * dx,
      xs[index + 1] - dx,
      ys[index + 1] - slopes[index + 1] * dx,
      xs[index + 1],
      ys[index + 1],
    );
  }
}

function drawProgressChartBase(
  ctx: CanvasRenderingContext2D,
  model: ProgressLineChartModel,
  points: ProgressChartPoint[],
  options: ProgressLineChartOptions,
  colors: ProgressChartPalette,
  width: number,
  height: number,
): void {
  const count = points.length;
  const { min, max, xs, ys, slopes, padding, peakIndex } = model;
  const { left: padL, right: padR, top: padT, bottom: padB } = padding;
  const y = model.y;
  ctx.clearRect(0, 0, width, height);
  ctx.font = CHART_AXIS_FONT;
  // The series stays in stored pounds; `per` is pounds a shown unit, so kg gets its own round ticks.
  const per = options.per || 1;
  const shown = (value: number) => (per === 1 ? Math.round(value) : Math.round((value / per) * 10) / 10);
  let first = min;
  let step = (max - min) / 3;
  if (per !== 1) {
    const rough = (max - min) / 4 / per;
    const unit = 10 ** Math.floor(Math.log10(rough));
    step = unit * [1, 2, 2.5, 5, 10].find((m) => m * unit >= rough)! * per;
    first = Math.ceil(min / step) * step;
  }
  for (let value = first; value <= max + step / 100; value += step) {
    const yy = y(value);
    ctx.strokeStyle = withAlpha(colors.line2, 0.55);
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(padL, yy);
    ctx.lineTo(width - padR, yy);
    ctx.stroke();
    ctx.fillStyle = colors.label;
    ctx.textAlign = "right";
    ctx.fillText(String(shown(value)), padL - 7, yy + 3);
  }
  ctx.textAlign = "left";
  if (options.goal != null) {
    const goalY = y(Number(options.goal));
    ctx.save();
    ctx.strokeStyle = colors.sage;
    ctx.setLineDash([5, 5]);
    ctx.lineWidth = 1.5;
    ctx.beginPath();
    ctx.moveTo(padL, goalY);
    ctx.lineTo(width - padR, goalY);
    ctx.stroke();
    ctx.restore();
    ctx.fillStyle = colors.sage;
    ctx.font = CHART_AXIS_FONT;
    ctx.fillText(`GOAL ${shown(Number(options.goal))}`, padL + 3, goalY - 5);
  }
  if (count > 1) {
    progressChartTracePath(ctx, xs, ys, slopes, count);
    ctx.lineTo(xs[count - 1], height - padB);
    ctx.lineTo(xs[0], height - padB);
    ctx.closePath();
    const grad = ctx.createLinearGradient(0, padT, 0, height - padB);
    grad.addColorStop(0, withAlpha(colors.accent, 0.16));
    grad.addColorStop(1, withAlpha(colors.accent, 0));
    ctx.fillStyle = grad;
    ctx.fill();
    progressChartTracePath(ctx, xs, ys, slopes, count);
    ctx.strokeStyle = colors.accent;
    ctx.lineWidth = 2.25;
    ctx.lineJoin = "round";
    ctx.lineCap = "round";
    ctx.stroke();
    ctx.fillStyle = colors.accent;
    for (let index = 0; index < count - 1; index++) {
      // A day left out of the number is an open grey ring: shape as well as colour.
      const off = points[index].off;
      ctx.beginPath();
      ctx.arc(xs[index], ys[index], off ? 3 : 2, 0, 7);
      if (off) {
        ctx.fillStyle = colors.card;
        ctx.strokeStyle = colors.label;
        ctx.lineWidth = 1.4;
        ctx.fill();
        ctx.stroke();
        ctx.fillStyle = colors.accent;
      } else ctx.fill();
    }
  }
  if (options.peak && count > 1) {
    if (peakIndex !== count - 1) {
      ctx.fillStyle = colors.gold;
      ctx.font = CHART_AXIS_FONT;
      ctx.textAlign = "center";
      ctx.fillText("▲", xs[peakIndex], ys[peakIndex] - 9);
      ctx.textAlign = "left";
    }
  }
  ctx.fillStyle = colors.label;
  ctx.font = CHART_AXIS_FONT;
  ctx.textAlign = "left";
  ctx.fillText(fmtShortDate(points[0].date), padL, height - 8);
  if (count > 1) {
    ctx.textAlign = "right";
    ctx.fillText(fmtShortDate(points[count - 1].date), width - padR, height - 8);
  }
  ctx.textAlign = "left";
}

function drawProgressChartHighlight(ctx: CanvasRenderingContext2D, args: ProgressChartHighlightOptions): void {
  const { hx, hy, index, pop, withDate, model, points, colors, width, height, formatValue } = args;
  const { values: vals, padding } = model;
  const { left: padL, right: padR, top: padT, bottom: padB } = padding;
  const count = points.length;
  if (withDate && count > 1) {
    ctx.save();
    ctx.strokeStyle = withAlpha(colors.ink, 0.22);
    ctx.lineWidth = 1;
    ctx.setLineDash([3, 3]);
    ctx.beginPath();
    ctx.moveTo(hx, padT - 6);
    ctx.lineTo(hx, height - padB);
    ctx.stroke();
    ctx.restore();
  }
  const radius = 4.5 + 2.2 * pop;
  ctx.beginPath();
  ctx.arc(hx, hy, radius + 3.5, 0, 7);
  ctx.fillStyle = withAlpha(colors.accent, 0.16);
  ctx.fill();
  ctx.beginPath();
  ctx.arc(hx, hy, radius, 0, 7);
  const off = points[index].off;
  ctx.fillStyle = off ? colors.label : colors.accent;
  ctx.fill();
  ctx.beginPath();
  ctx.arc(hx, hy, radius, 0, 7);
  ctx.strokeStyle = colors.card;
  ctx.lineWidth = 1.6;
  ctx.stroke();
  const value = off ? `${formatValue(vals[index])} · ${off}` : formatValue(vals[index]);
  const badgeText = withDate ? `${value} · ${fmtShortDate(points[index].date)}` : value;
  ctx.font = "600 11px system-ui, sans-serif";
  const textWidth = ctx.measureText(badgeText).width;
  const badgeX = Math.min(Math.max(hx - textWidth / 2 - 8, padL), width - padR - textWidth - 16);
  let badgeY = hy - 32;
  if (badgeY < 4) badgeY = hy + 14;
  ctx.fillStyle = colors.ink;
  if (ctx.roundRect) {
    ctx.beginPath();
    ctx.roundRect(badgeX, badgeY, textWidth + 16, 20, 10);
    ctx.fill();
  } else {
    ctx.fillRect(badgeX, badgeY, textWidth + 16, 20);
  }
  ctx.fillStyle = colors.paper;
  ctx.fillText(badgeText, badgeX + 8, badgeY + 14);
}

const CAIRN_PROGRESS_CHART_DRAWING = {
  withAlpha,
  chartColors,
  tracePath: progressChartTracePath,
  drawBase: drawProgressChartBase,
  drawHighlight: drawProgressChartHighlight,
};

Object.assign(globalThis, {
  CairnProgressChartDrawing: CAIRN_PROGRESS_CHART_DRAWING,
});

if (typeof window !== "undefined") {
  Object.assign(window, {
    CairnProgressChartDrawing: CAIRN_PROGRESS_CHART_DRAWING,
  });
}
