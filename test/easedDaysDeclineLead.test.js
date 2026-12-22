import { test } from "node:test";
import { declineIsSeen } from "./_halfAYear.js";

test("a real decline is still seen: lead", () => declineIsSeen("lead"));
