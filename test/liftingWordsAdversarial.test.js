// Sentences ordinary lifters say that must never be read as "I don't lift" or as a pause.
// A miss costs one more sentence from them; a false hit costs their plan, so every table
// here leans to "say nothing".
import "./_seed.js";
import assert from "node:assert/strict";
import { test } from "node:test";

const { asksForFirstLiftingPlan, asksToClearLiftingDays, liftingOnHold, liftingStatement, liftingStatementInContext } = await import("../dist/repo/lifting-words.js");

function table(name, read, rows) {
  test(name, () => {
    const wrong = rows.filter(([text, want]) => read(text) !== want).map(([text, want]) => `${text} -> want ${want}, got ${read(text)}`);
    assert.deepEqual(wrong, []);
  });
}

table("reviewed: a narrower sentence is not a lasting statement", liftingStatement, [
  ["On days I don't lift, I walk.", null],
  ["I don't lift and run on the same day.", null],
  ["I don't lift just before bed.", null],
  ["I don't lift or run on Sundays.", null],
  ["I never do weights and cardio together.", null],
  ["Weeks where I don't lift, sleep is worse.", null],
  ["I don't like lifting but I do it 4x a week.", null],
  ["It looks like I don't lift.", null],
  ["I told my coach I don't lift.", null],
]);

table("fresh: not a statement that they never lift", liftingStatement, [
  ["Most mornings I don't lift until I've had coffee.", null],
  ["I don't lift as much as I used to.", null],
  ["I never lift alone.", null],
  ["I don't lift barefoot, my gym forbids it.", null],
  ["Honestly some months I don't lift, then I go hard.", null],
  ["I feel guilty whenever I don't lift.", null],
  ["My knees feel better since I don't lift to failure.", null],
  ["I hate that I don't lift, but mornings are chaos.", null],
  ["During race week I don't lift.", null],
  ["The day after a long run, I don't lift.", null],
  ["I don't do weights and then swim, my shoulders hate it.", null],
  ["I don't want to lift, legs are dead from yesterday.", null],
  ["I'm not into lifting to failure.", null],
  ["I have no interest in lifting more than three days.", null],
  ["I quit lifting early yesterday, got a call.", null],
  ["I don't lift, I just do kettlebells and pull-ups.", null],
  ["I only have twenty minutes, no lifting.", null],
  ["I'm not a lifter who tracks everything.", null],
  ["People assume I don't lift.", null],
  ["I don't lift Fridays.", null],
  ["Christmas week I don't lift, everything else is normal.", null],
  ["I don't just lift, I run as well.", null],
  ["I never do strength training two days in a row.", null],
  ["I don't lift anymore than twice a week.", null],
  ["Ramadan means I don't lift.", null],
  ["In the summer, I don't lift.", null],
  ["I don't plan to lift, so what should I eat tonight?", null],
  // …and plain ones that still read
  ["Hi! 41, desk job. I don't lift.", "none"],
  ["I play tennis twice a week and I don't lift.", "none"],
  ["I've never been to a gym. I don't lift weights.", "none"],
  ["Honestly, I don't lift.", "none"],
]);

table("reviewed: a limit, someone else, or a stated wish is not a pause", liftingOnHold, [
  ["I can't lift with a barbell, only dumbbells at home. Four days a week works.", false],
  ["I can't lift and run on the same day, so keep them apart.", false],
  ["I can't train for more than 45 minutes, so keep sessions short.", false],
  ["I can't train because of work on Tuesdays and Thursdays", false],
  ["My wife can't lift right now, she's pregnant, but I want a 3 day plan.", false],
  ["I want a 4 day upper/lower split. No lifting this weekend though, I'm travelling.", false],
  ["I can't lift since I have no gym, bodyweight only please.", false],
  ["Can't lift this month, sore shoulder", true],
]);

table("fresh: only a real pause holds the first week", liftingOnHold, [
  ["I can't train before 7 am on weekdays.", false],
  ["I can't lift until my kids are asleep, so evenings only.", false],
  ["I can't work out for 2 hours like I used to in college.", false],
  ["My brother can't lift for six weeks after surgery, I'm fine though.", false],
  ["I can't lift what I could at 25.", false],
  ["Can't train on Wednesdays, football practice.", false],
  ["I can't go to the gym this month, but I have dumbbells at home.", false],
  ["No strength work the day after my long run for now, please.", false],
  ["I can't lift and hold my breath, it hurts my head.", false],
  ["I can't lift today, start me tomorrow.", false],
  ["I couldn't lift for two months after surgery and I want to get back to it, 3 days a week.", false],
  ["No lifting on weekends for now.", false],
  ["I tore my hamstring and can't lift for the next month.", true],
  ["Physio told me I can't lift until March.", true],
  ["I normally train 5 days a week but I can't lift for now.", true],
  ["I can't lift this month. I want a 3 day plan once it heals.", true],
]);

const no = (coach) => String(liftingStatementInContext("No.", () => coach));
table("a bare no answers only a plain \"do you lift?\"", no, [
  ["Any lifting planned for tomorrow?", "null"],
  ["Any strength work today or are you resting?", "null"],
  ["Did the squat hurt? Any lifting pain since?", "null"],
  ["Do you lift before you run?", "null"],
  ["Do you do weights on Fridays too?", "null"],
  ["Do you lift? And did you sleep well?", "null"],
  ["Do you still want to lift tomorrow?", "null"],
  ["Do you lift at all?", "none"],
  ["Nice. Do you do any strength training?", "none"],
]);

// Written after the patterns were settled, to see what they had missed.
table("second pass: not a statement that they never lift", liftingStatement, [
  ["I travel a lot and I don't lift in hotels.", null],
  ["I don't lift, my trainer just moved my sessions to next month.", null],
  ["I don't lift but my program has me starting Monday.", null],
  ["I don't lift and I miss it.", null],
  ["I hardly ever lift lower body.", null],
  ["I'm in a deload and I don't lift.", null],
  ["I work nights and I don't lift, only on my off days.", null],
  ["I was told not to lift, and I don't lift.", null],
  ["I run Tuesdays and I don't lift.", null],
  ["I don't lift, never two days running anyway.", null],
  ["I have a cold and I don't lift.", null],
  ["I never lift, unless you count groceries.", null],
  ["I don't do strength work, I do Olympic weightlifting.", null],
  ["I gave up lifting, then started again in May.", null],
  ["I don't lift (on deload).", null],
  ["I don't lift, not this block.", null],
  ["I'm on call and I don't lift.", null],
  ["I squat and press but I don't lift.", null],
  ["I hurt my wrist and I don't lift.", null],
  ["I don't lift; mornings only.", null],
  ["I don't lift - well, rarely.", null],
  ["I never lift, I mean never past 80 percent.", null],
  ["I'm not a lifter, yet.", null],
  ["I'm bulking and I don't lift, what gives", null],
  ["I don't lift. Kidding, four days a week.", null],
  ["I don't lift. Not on Mondays anyway.", null],
  ["I don't want to lift, it's Christmas.", null],
  ["I don't plan to lift, the gym's shut.", null],
]);

table("second pass: a limit is not a pause", liftingOnHold, [
  ["I can't lift this early, my back is stiff until noon.", false],
  ["I can't train for the next hour, but plan me three days.", false],
  ["I can't lift, my gym only has machines right now.", false],
  ["I can't lift this week, but start me Monday with three days.", false],
  ["I can't lift now, I'm at work.", false],
  ["I'm not lifting for size, just strength, shoulder is sore sometimes.", false],
  ["So I can't lift more than 100 lb right now.", false],
  ["No weights at home right now, just a pull-up bar.", false],
  ["I can't lift, currently between gyms, I've got a kettlebell.", false],
  ["I can't train, I have a newborn, until the evenings.", false],
  ["Broke my collarbone, can't lift for eight weeks.", true],
  ["I'm recovering from surgery and I can't lift.", true],
]);

// A third unseen batch, after the readers became a short list of what may surround the words.
table("third pass: not a statement that they never lift", liftingStatement, [
  ["I bike to work and I don't lift at lunch.", null],
  ["I run so much that I don't lift.", null],
  ["I run in the mornings and I don't lift, I mostly run the rest of deload.", null],
  ["I just run in race season, no lifting.", null],
  ["I don't lift, I just run this month.", null],
  ["I never lift, I only walk after surgery.", null],
  ["I don't lift, but I'm travelling so maybe that's why.", null],
  ["I started lifting in May but I don't lift, travel.", null],
  ["I've given up lifting for Lent.", null],
  ["I don't lift, I just need a break.", null],
  ["I don't lift, just want a rest day.", null],
  ["I don't care to lift that much.", null],
  ["I'm not interested in lifting right now.", null],
  ["I'm not a lifter by trade.", null],
  ["I run and I no longer lift on the same days.", null],
  ["I don't lift, I run on my lifting days.", null],
]);

table("third pass: a limit is not a pause", liftingOnHold, [
  ["I can't train this month on Tuesdays.", false],
  ["I can't lift this week before Thursday.", false],
  ["I can't lift right now without straps.", false],
  ["I can't lift, it hurts, when I skip breakfast.", false],
  ["My son can't lift for two weeks, sore elbow.", false],
  ["I can't lift this month as often as I'd like.", false],
  ["I can't lift for a while after eating.", false],
  ["I'm not lifting, I'm sore from yesterday.", false],
]);

table("asking to start, after \"I don't lift\", cancels it", liftingStatement, [
  ["I don't lift. I want a 3 day beginner program.", "lifts"],
  ["I don't lift. Teach me.", "lifts"],
  ["I don't lift. I want to start.", "lifts"],
  ["I'm 45 and I don't lift. Help me start, 3 days a week works.", "lifts"],
  ["I don't lift. Can you build me a beginner plan?", "lifts"],
  ["I don't lift, teach me.", "lifts"],
  ["I've never lifted. Where do I start?", "lifts"],
  // …but starting something else, or not wanting to, does not
  ["I don't lift. I want a walking plan.", "none"],
  ["I don't lift. I want to start running.", "none"],
  ["I don't lift. I want a beginner running plan.", "none"],
  ["I don't lift. I want a meal plan for 3 days.", "none"],
  ["I don't lift. Help me start eating better.", "none"],
  ["I don't lift. I don't want to start.", "none"],
  ["I don't lift. Maybe one day I'd like to start.", "none"],
  ["I don't lift. Help me start, how does this app work?", "none"],
]);

table("a first plan is asked for outright", asksForFirstLiftingPlan, [
  ["I don't lift. Can you build me a beginner plan?", true],
  ["I don't lift. Teach me.", false],
  ["I don't lift. I want a walking plan.", false],
  ["Can you build me a beginner plan?", false],
]);

table("clearing the standing lifting days", asksToClearLiftingDays, [
  ["cancel my lifting days", true],
  ["get rid of my lifting days", true],
  ["I don't have set lifting days anymore", true],
  ["no more fixed days", true],
  ["my lifting days aren't fixed anymore", true],
  ["I can lift any day, you choose", true],
  ["you pick the dinner", false],
  ["be flexible with my run", false],
  ["any day works for the long run", false],
  ["Cancel my lifting day tomorrow", false],
  ["Cancel my lifting days this week", false],
  ["forget my run days", false],
]);
