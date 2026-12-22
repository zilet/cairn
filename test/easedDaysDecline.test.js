import { test } from "node:test";
import { declineIsSeen } from "./_halfAYear.js";

test("a real decline is still seen: review_everything", () => declineIsSeen("review_everything"));
